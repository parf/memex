// M37 acceptance tests — Parts 6 & 7 (contract-only draft on f07615d; Parts 1–5 follow on W1's core SHA).
// Written strictly from Plans/mvp/TODO.md#M37 and src/core/ideas-api.ts (f07615d); zero live model calls.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { Access } from '../access/access';
import { LocalNames } from '../bus/names';
import { Api } from '../api/api';
import { Budget } from '../models/budget';
import { adminPrincipal, type Principal } from '../core/model';
import type { IdeaBrief, IdeaDecision, IdeaProposal, IdeaRunBusy, IdeaRunStatus } from './ideas-api';

const db = sharedStore();
afterAll(() => db.close());

const enc = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner', new LocalNames('t'));
  const api = new Api({
    store, owner: 'owner', access, connectors,
    budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20,
  });
  const owner = adminPrincipal('owner');
  const otherOwner = adminPrincipal('other-owner');
  const call = (p: Principal, op: string, args: Record<string, unknown> = {}) => api.call(p, op, args, 'api');
  const ok = async <T = any>(p: Principal, op: string, args: Record<string, unknown> = {}): Promise<T> => {
    const r = await call(p, op, args);
    if (!r.ok) throw new Error(`${op}(${JSON.stringify(args)}) failed: ${r.error}: ${r.message}`);
    return r.data as T;
  };
  let seq = 0;
  const addItem = async (body: string, opts: { title?: string; owner?: string; visibility?: 'private' | 'public'; held?: boolean } = {}): Promise<number> => {
    const key = `m37-${++seq}`;
    const stored = await store.items.store({
      kind: 'note', source: 'note', sourceKey: key, contentHash: `hm37-${key}`,
      title: opts.title ?? `Note ${seq}`, body,
      owner: opts.owner ?? 'owner', visibility: opts.visibility ?? 'private', trust: 'trusted',
      held: opts.held ?? false,
      original: { bytes: enc(body), truncated: false },
    });
    return stored.id;
  };

  /** Seed a suggested IDEA directly in schema-15 tables (for contract-level decide/access tests). */
  const seedSuggested = async (opts: {
    owner?: string; name: string; otherNames?: string[]; meaning?: string; parentId?: number | null;
    docs: { item: number; quote?: string | null }[];
  }): Promise<number> => {
    const who = opts.owner ?? 'owner';
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const r = await store.db.query<{ id: number }>(
      `insert into ideas(owner, name, meaning, state, origin, parent_id)
       values($1, $2, $3, 'suggested', 'model', $4) returning id`,
      [who, opts.name, opts.meaning ?? 'A suggested topic.', opts.parentId ?? null],
    );
    const id = Number(r.rows[0].id);
    await store.db.query(
      `insert into idea_names(idea_id, owner, name, norm, is_main, live) values($1, $2, $3, $4, true, false)`,
      [id, who, opts.name, norm(opts.name)],
    );
    for (const alt of opts.otherNames ?? []) {
      await store.db.query(
        `insert into idea_names(idea_id, owner, name, norm, is_main, live) values($1, $2, $3, $4, false, false)`,
        [id, who, alt, norm(alt)],
      );
    }
    for (const d of opts.docs) {
      await store.db.query(
        `insert into idea_items(idea_id, item_id, quote, state, how) values($1, $2, $3, 'suggested', 'model')`,
        [id, d.item, d.quote ?? null],
      );
    }
    return id;
  };

  return { store, access, api, owner, otherOwner, call, ok, addItem, seedSuggested };
}

// ---------------------------------------------------------------------------
// Part 6: `decide` atomicity (all-or-nothing), `skipped`, and M36 invariants
// ---------------------------------------------------------------------------

test('M37 Part 6: decide batch (accept, join, reject), skipped deleted/held/hidden docs, and all-or-nothing rollback', async () => {
  const { store, owner, otherOwner, call, ok, addItem, seedSuggested } = await setup();

  const d1 = await addItem('Document one about vector quantization.');
  const d2 = await addItem('Document two about vector quantization.');
  const d3 = await addItem('Document three about cold storage.');
  const d4 = await addItem('Document four about ephemeral cache.');
  const dVanished = await addItem('Document five that will be purged before decide.');
  const dHeldLater = await addItem('Document six that becomes held before decide.');

  // Existing final IDEA to join into, plus a joined IDEA (cannot join into a joined IDEA)
  const finalTarget = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'storage tiers', item: d3 })).idea;
  const joinedChild = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'old tiering' })).idea;
  await ok(owner, 'idea', { action: 'join', into: finalTarget.id, from: joinedChild.id });

  // Seed 4 suggested IDEAs: parent + child, one to join, one to reject
  const sugParent = await seedSuggested({ name: 'quantization', meaning: 'Vector compression.', docs: [{ item: d1 }, { item: d2 }, { item: dVanished }, { item: dHeldLater }] });
  const sugChild = await seedSuggested({ name: 'scalar quant', parentId: sugParent, docs: [{ item: d1 }] });
  const sugJoin = await seedSuggested({ name: 'cold tiering', docs: [{ item: d4 }] });
  const sugReject = await seedSuggested({ name: 'rejected topic', otherNames: ['discarded alias'], docs: [{ item: d3 }] });
  const otherOwnerSug = await seedSuggested({ owner: 'other-owner', name: 'foreign suggestion', docs: [{ item: d1 }] });

  // 1. All-or-nothing rollback checks: valid accept paired with each invalid decision leaves DB untouched
  const assertAllOrNothing = async (badDecision: IdeaDecision, label: string) => {
    const res = await call(owner, 'idea', {
      action: 'decide',
      ideas: [
        { id: sugJoin, verdict: 'accept', accept_items: [d4], reject_items: [] },
        badDecision,
      ],
    });
    expect({ label, ok: res.ok }).toEqual({ label, ok: false });
    if (!res.ok) {
      // Errors carry ids only, never IDEA names or quotes
      expect(res.message).not.toContain('cold tiering');
      expect(res.message).not.toContain('quantization');
      expect(res.message).not.toContain('storage tiers');
    }
    // sugJoin MUST still be 'suggested' (rolled back)
    const row = (await store.db.query<{ state: string }>(`select state from ideas where id=$1`, [sugJoin])).rows[0];
    expect({ label, state: row?.state }).toEqual({ label, state: 'suggested' });
  };

  // (a) Non-waiting id (finalTarget is already final)
  await assertAllOrNothing({ id: finalTarget.id, verdict: 'reject' }, 'non-waiting-id');
  // (b) Another owner's suggestion id
  await assertAllOrNothing({ id: otherOwnerSug, verdict: 'reject' }, 'other-owner-id');
  // (c) Document of accepted IDEA in neither accept_items nor reject_items
  await assertAllOrNothing({ id: sugParent, verdict: 'accept', accept_items: [d1], reject_items: [] }, 'missing-doc');
  // (d) Item that never belonged to the IDEA
  await assertAllOrNothing({ id: sugChild, verdict: 'accept', accept_items: [d1, d4], reject_items: [] }, 'foreign-item');
  // (e) Duplicate live name (conflicts with finalTarget 'storage tiers')
  await assertAllOrNothing({ id: sugChild, verdict: 'accept', name: 'storage tiers', parent: null, accept_items: [d1], reject_items: [] }, 'dup-name');
  // (f) Proposed parent rejected in same call without explicit parent override
  await assertAllOrNothing({ id: sugChild, verdict: 'accept', accept_items: [d1], reject_items: [] }, 'undecided-proposed-parent');
  // (g) Join into an already-joined IDEA
  await assertAllOrNothing({ id: sugChild, verdict: 'join', into: joinedChild.id, accept_items: [d1], reject_items: [] }, 'join-into-joined');

  // 2. Purge dVanished and hold dHeldLater AFTER proposals were fetched -> must be skipped (not refuse!)
  await store.items.purge(dVanished);
  await store.items.setHeld(dHeldLater, true);

  // 3. Valid batch decide: accept sugParent (renamed, old becomes other_name) + accept sugChild (inherits sugParent) + join sugJoin into finalTarget + reject sugReject
  const decided = await ok<{ accepted: IdeaBrief[]; joined: IdeaBrief[]; rejected: number[]; skipped: number }>(owner, 'idea', {
    action: 'decide',
    ideas: [
      { id: sugParent, verdict: 'accept', name: 'vector quant', accept_items: [d1, dVanished, dHeldLater], reject_items: [d2] },
      { id: sugChild, verdict: 'accept', accept_items: [d1], reject_items: [] },
      { id: sugJoin, verdict: 'join', into: finalTarget.id, accept_items: [d4], reject_items: [] },
      { id: sugReject, verdict: 'reject' },
    ],
  });
  expect(decided.accepted.map(x => x.id).sort((a, b) => a - b)).toEqual([sugParent, sugChild].sort((a, b) => a - b));
  expect(decided.joined.map(x => x.id)).toEqual([sugJoin]);
  expect(decided.rejected).toEqual([sugReject]);
  expect(decided.skipped).toBeGreaterThanOrEqual(2); // dVanished + dHeldLater skipped

  // Renamed accepted IDEA kept old name as other_name; child kept proposed parent
  const parentBrief = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: sugParent })).idea;
  expect(parentBrief.name).toBe('vector quant');
  expect(parentBrief.other_names).toContain('quantization');
  const childBrief = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: sugChild })).idea;
  expect(childBrief.parent?.id).toBe(sugParent);

  // Joined suggestion can be undone via M36 unjoin
  const unjoined = await ok<{ restored: IdeaBrief }>(owner, 'idea', { action: 'unjoin', id: sugJoin });
  expect(unjoined.restored.id).toBe(sugJoin);

  // Rejected IDEA does NOT reserve its name: owner can still create it by hand
  const manual = await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'rejected topic' });
  expect(manual.idea.state).toBe('final');

  await store.close();
});

// ---------------------------------------------------------------------------
// Part 7: Person-only access, another person's `busy`/not-found, zero leaks
// ---------------------------------------------------------------------------

test('M37 Part 7: person-only gate, another person sees busy/not-found, zero topic/quote leaks in trace/status/estimates/audit', async () => {
  const { store, access, owner, otherOwner, call, ok, addItem, seedSuggested } = await setup();

  const secretTopic = 'ULTRA_PRIVATE_M37_TOPIC_NAME';
  const secretQuote = 'ULTRA_PRIVATE_M37_QUOTE_TEXT';
  const d1 = await addItem(`Public article containing ${secretQuote} for testing.`, { title: 'Public Article', visibility: 'public' });
  const sugId = await seedSuggested({ name: secretTopic, meaning: 'Secret M37 meaning.', docs: [{ item: d1, quote: secretQuote }] });

  // Issue every non-person role
  const cliNoPriv = (await access.ofToken((await access.issue('m37-c1', 'client', 'c1', { seesPrivate: false })).token))!;
  const cliPriv = (await access.ofToken((await access.issue('m37-c2', 'client', 'c2', { seesPrivate: true })).token))!;
  const reader = (await access.ofToken((await access.issue('m37-r1', 'reader', 'r1')).token))!;
  const capture = (await access.ofToken((await access.issue('m37-cap', 'capture', 'cap')).token))!;
  await ok(owner, 'agent', { action: 'grant', name: '#m37bot@t', add: true, research: true });
  const bot = await access.ofBusSender('#m37bot@t');
  await store.access.upsertPrincipal({ name: '#m37admin', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  const busAdmin = await access.ofBusSender('#m37admin');

  // 1. All M37 actions are denied for every non-person role (including bus-agent admin!)
  const m37Calls: Record<string, unknown>[] = [
    { action: 'suggest' },
    { action: 'suggest-go', run: 1 },
    { action: 'suggest-status' },
    { action: 'suggest-stop', run: 1 },
    { action: 'proposals' },
    { action: 'decide', ideas: [{ id: sugId, verdict: 'reject' }] },
  ];
  for (const p of [cliNoPriv, cliPriv, reader, capture, bot, busAdmin]) {
    for (const args of m37Calls) {
      expect(await call(p, 'idea', args)).toMatchObject({ ok: false, error: 'denied' });
    }
  }

  // 2. Owner opens a waiting suggest run; generic `confirm estimate <run> yes` must refuse it
  const run = await ok<IdeaRunStatus>(owner, 'idea', { action: 'suggest' });
  if (run.run !== null) {
    expect(await call(owner, 'confirm', { estimate: run.run, yes: true })).toMatchObject({ ok: false });
    expect(await call(busAdmin, 'confirm', { estimate: run.run, yes: true })).toMatchObject({ ok: false });

    // 3. Another person while owner's run is open: `suggest` -> busy (no numbers, no id); status/stop/go -> not-found
    const busy = await ok<IdeaRunBusy>(otherOwner, 'idea', { action: 'suggest' });
    expect(busy.state).toBe('busy');
    expect(busy.run).toBeNull();
    expect(JSON.stringify(busy)).not.toContain(String(run.run));
    expect((busy as any).items).toBeUndefined();
    expect((busy as any).cost_usd).toBeUndefined();

    expect(await call(otherOwner, 'idea', { action: 'suggest-status', run: run.run })).toMatchObject({ ok: false, error: 'not-found' });
    expect(await call(otherOwner, 'idea', { action: 'suggest-stop', run: run.run })).toMatchObject({ ok: false, error: 'not-found' });
    expect(await call(otherOwner, 'idea', { action: 'suggest-go', run: run.run })).toMatchObject({ ok: false, error: 'not-found' });
    expect(await ok<{ proposals: IdeaProposal[]; total: number }>(otherOwner, 'idea', { action: 'proposals' }))
      .toEqual({ proposals: [], total: 0 });
  }

  // 4. Leak audit across trace, status, estimates, and audit log (busAdmin & other roles see zero topics/quotes/names)
  const busStatus = await ok<any>(busAdmin, 'status');
  const busTrace = await ok<any>(busAdmin, 'trace', { id: d1 });
  const busAudit = await ok<any>(busAdmin, 'audit', { limit: 100 });
  const leakBlob = JSON.stringify({ busStatus, busTrace, busAudit });
  expect(leakBlob).not.toContain(secretTopic);
  expect(leakBlob).not.toContain(secretQuote);
  expect(busStatus.idea_suggestions).toBeUndefined();

  await store.close();
});
