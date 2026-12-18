// M36 acceptance tests (D58, Plans/mvp/TODO.md#M36, src/core/ideas-api.ts).
// Written from the plan and contract: exercises API & bus-JSON paths with zero model calls.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { Access } from '../access/access';
import { LocalNames } from '../bus/names';
import { Api, type ApiResult } from '../api/api';
import { Budget } from '../models/budget';
import { adminPrincipal, type Principal } from '../core/model';
import { TIME_SCOPES } from './scope';
import type { IdeaBrief, IdeaDocument, IdeaPeriod, IdeaSuggestion } from './ideas-api';
import type { EmbedQuery } from '../search/search';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { enrichSteps, runDigestJob, DIGEST_STEP } from '../enrichment/enrichers';
import { queueDigest } from '../storage/items';
import type { Store } from '../storage/db';

// M44: a toy embedding for the digest checks: one axis for a private word, small text-derived noise beside it
const toyVec = (t: string) => {
  const l = t.toLowerCase();
  let h = 2166136261;
  const noise = Array.from({ length: 8 }, () => { for (const ch of l) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return ((h >>> 0) % 1000) / 1000 - 0.5; });
  return [l.includes('zeppelin') ? 2 : 0, ...noise.map(x => x * 0.6)];
};
const toyEmbed: EmbedQuery = async q => ({ model: 'toy', vector: toyVec(q) });

/** M44: run the queued digest jobs of the store with the toy embedding (both sets; nothing else is run). */
async function buildDigests(store: Store) {
  const sent: { topic: string; body: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; } };
  const steps = enrichSteps({ enrichExecutor: '#e', nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: 8000, textModel: 'text', embedModel: 'toy', digestWeight: 1.2 })
    .filter(x => x.name === DIGEST_STEP || x.name === 'link');
  const w = new Worker(store, new Budget(store, () => 1), t, { concurrency: 4, maxAttempts: 1, baseDelaySec: 0, log: () => {} }, steps);
  for (let i = 0; i < 8; i++) {
    await w.tick(); await Bun.sleep(5);
    const batch = sent.splice(0);
    if (!batch.length) break;
    for (const m of batch) {
      const out = await runDigestJob({ embed: async (model, input) => ({ vectors: input.map(toyVec), cost: 0, model, messageId: 'e' }) }, m.body.payload);
      await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...out }));
    }
  }
}

const db = sharedStore();
afterAll(() => db.close());

const enc = (s: string) => new TextEncoder().encode(s);

async function setup(o: { digestWeight?: number; embedQuery?: EmbedQuery } = {}) {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner', new LocalNames('t'));
  const api = new Api({
    store, owner: 'owner', access, connectors,
    budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20, ...o,
  });
  const owner = adminPrincipal('owner');
  const call = (p: Principal, op: string, args: Record<string, unknown> = {}) => api.call(p, op, args, 'api');
  const ok = async <T = any>(p: Principal, op: string, args: Record<string, unknown> = {}): Promise<T> => {
    const r = await call(p, op, args);
    if (!r.ok) throw new Error(`${op}(${JSON.stringify(args)}) failed: ${r.error}: ${r.message}`);
    return r.data as T;
  };
  let seq = 0;
  const addItem = async (
    body: string,
    opts: { title?: string; daysAgo?: number; visibility?: 'private' | 'public'; held?: boolean; archived?: boolean; category?: string; tags?: string[]; vector?: number[]; owner?: string } = {},
  ): Promise<number> => {
    const key = `k-${++seq}`;
    const stored = await store.items.store({
      kind: 'note', source: 'note', sourceKey: key, contentHash: `h-${key}`,
      title: opts.title ?? `Title ${seq}`, body,
      owner: opts.owner ?? 'owner', visibility: opts.visibility ?? 'private', trust: 'trusted',
      held: opts.held ?? false,
      original: { bytes: enc(body), truncated: false },
      extra: opts.tags ? { enrich: { summarize: { title: opts.title ?? `Title ${seq}`, summary: body.slice(0, 80), tags: opts.tags } } } : {},
    });
    if (opts.daysAgo !== undefined) {
      await store.db.query(`update items set created_at = now() - make_interval(days => $2) where id = $1`, [stored.id, opts.daysAgo]);
    }
    if (opts.category) {
      await ok(owner, 'category', { id: stored.id, category: opts.category });
    }
    if (opts.archived) {
      await store.items.archive(stored.id);
    }
    if (opts.vector) {
      await store.vectors.putChunks(stored.id, 'toy', `vh-${key}`, [{ ord: 0, text: body, vector: opts.vector }]);
    }
    return stored.id;
  };
  return { store, access, api, owner, call, ok, addItem };
}

// ---------------------------------------------------------------------------
// 1. Period & "Done when": two-year-old item across every period 1w..all
// ---------------------------------------------------------------------------

test('M36 Done-when & Period: two-year-old item across every period 1w..all, count equals feed list, 2y/5y ideasOnly', async () => {
  const { store, owner, ok, addItem } = await setup();

  // Scope metadata: 2y and 5y are marked ideasOnly; 1w..1y and all are not
  const byKey = new Map(TIME_SCOPES.map(s => [s.key, s]));
  expect(byKey.get('2y')?.ideasOnly).toBe(true);
  expect(byKey.get('5y')?.ideasOnly).toBe(true);
  for (const k of ['1w', '2w', '1m', '2m', '3m', '6m', '9m', '1y', 'all'] as const) {
    expect(Boolean(byKey.get(k)?.ideasOnly)).toBe(false);
  }

  // Before any IDEA exists: any_ideas is false
  const empty = await ok<{ any_ideas: boolean; ideas: IdeaBrief[]; total: number }>(owner, 'ideas', { since: 'all' });
  expect(empty.any_ideas).toBe(false);
  expect(empty.ideas).toEqual([]);

  // Create a 2-year-old item (700 days: > 1y=365d, < 2y=730d) and a 3-year-old item (1000 days: > 2y, < 5y=1825d)
  const item2y = await addItem('Old note about cold brew extraction curve from two years ago.', { title: 'Cold Brew 2y', daysAgo: 700 });
  const item3y = await addItem('Older note about siphon vacuum brewing from three years ago.', { title: 'Siphon 3y', daysAgo: 1000 });

  const created2y = await ok<{ idea: IdeaBrief }>(owner, 'idea', {
    action: 'create', name: 'cold brew', item: item2y, quote: 'cold brew extraction curve',
  });
  const id2y = created2y.idea.id;
  const created3y = await ok<{ idea: IdeaBrief }>(owner, 'idea', {
    action: 'create', name: 'siphon vacuum', item: item3y,
  });
  const id3y = created3y.idea.id;

  const periods: IdeaPeriod[] = ['1w', '2w', '1m', '2m', '3m', '6m', '9m', '1y', '2y', '5y', 'all'];
  for (const p of periods) {
    const expect2y = p === '2y' || p === '5y' || p === 'all' ? 1 : 0;
    const expect3y = p === '5y' || p === 'all' ? 1 : 0;

    const list = await ok<{ period: IdeaPeriod; ideas: IdeaBrief[]; total: number; any_ideas: boolean }>(owner, 'ideas', { since: p });
    expect(list.period).toBe(p);
    expect(list.any_ideas).toBe(true);

    const row2y = list.ideas.find(x => x.id === id2y);
    const get2y = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: id2y, since: p });
    const feed2y = await ok<any[]>(owner, 'feed', { idea: id2y, since: p });

    expect(get2y.idea.count).toBe(expect2y);
    expect(get2y.documents).toHaveLength(expect2y);
    expect(feed2y).toHaveLength(expect2y);
    expect(row2y?.count ?? 0).toBe(expect2y);
    if (expect2y === 1) {
      expect(row2y).toBeDefined();
      expect(row2y!.first_added).toBeTruthy();
      expect(row2y!.last_added).toBeTruthy();
      expect(feed2y[0].id).toBe(item2y);
    }

    const row3y = list.ideas.find(x => x.id === id3y);
    const get3y = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: id3y, since: p });
    const feed3y = await ok<any[]>(owner, 'feed', { idea: id3y, since: p });
    expect(get3y.idea.count).toBe(expect3y);
    expect(get3y.documents).toHaveLength(expect3y);
    expect(feed3y).toHaveLength(expect3y);
    expect(row3y?.count ?? 0).toBe(expect3y);
  }

  // made_since: IDEA decided now (within 3m) counts its 2-year-old document over all dates; clicking opens feed over all dates
  const made = await ok<{ ideas: IdeaBrief[]; any_ideas: boolean }>(owner, 'ideas', { made_since: '3m', sort: 'newest' });
  expect(made.any_ideas).toBe(true);
  expect(made.ideas.find(x => x.id === id2y)?.count).toBe(1);
  const feedAll = await ok<any[]>(owner, 'feed', { idea: id2y });
  expect(feedAll.map(x => x.id)).toEqual([item2y]);

  await store.close();
});

// ---------------------------------------------------------------------------
// 2. By hand, Filter, Quotes, Nest, Join/Unjoin, Archive, Audit privacy
// ---------------------------------------------------------------------------

test('M36 By hand & Filter: create, quotes, held/edited quote, rename/names, nest, join/unjoin, archive, filter combos, audit privacy', async () => {
  const { store, owner, call, ok, addItem } = await setup();

  const i1 = await addItem('We discussed ceramic burrs and flat burr alignment in detail.', {
    title: 'Grinder Notes', category: 'science', tags: ['coffee'],
  });
  const i2 = await addItem('Another note mentioning flat burr alignment and espresso extraction.', {
    title: 'Espresso Notes', category: 'ai', tags: ['coffee', 'dial'],
  });
  const secretCanary = 'sk-' + 'secretIdeaCanary0123456789xyz';
  const iHeld = await addItem('Masked body with [redacted] only.', { title: 'Secret Note', held: true });
  // Put raw secret in original bytes only (body is masked)
  await store.db.query(`update originals set bytes = $2 where item_id = $1`, [iHeld, enc(`raw ${secretCanary} text`)]);

  // 1. Create with a name in 0 documents -> succeeds, documents_with_name = 0, final at once, optional meaning
  const zero = await ok<{ idea: IdeaBrief; documents_with_name: number }>(owner, 'idea', {
    action: 'create', name: 'unmentioned topic',
  });
  expect(zero.idea.state).toBe('final');
  expect(zero.idea.meaning).toBeNull();
  expect(zero.documents_with_name).toBe(0);

  // 2. Quote validation: missing text -> bad-request; raw secret in original (not in masked body) -> bad-request
  expect(await call(owner, 'idea', { action: 'create', name: 'bad quote', item: i1, quote: 'not present in body' }))
    .toMatchObject({ ok: false, error: 'bad-request' });
  expect(await call(owner, 'idea', { action: 'create', name: 'secret quote', item: iHeld, quote: secretCanary }))
    .toMatchObject({ ok: false, error: 'bad-request' });

  // 3. Create with whitespace/case-tolerant quote; duplicate live name error carries id only (never name/meaning)
  const secretMeaning = 'UniquePrivateMeaningMarker99';
  const flat = await ok<{ idea: IdeaBrief; documents_with_name: number }>(owner, 'idea', {
    action: 'create', name: 'flat burr', meaning: secretMeaning, item: i1, quote: '  FLAT   burr alignment ',
  });
  expect(flat.idea.state).toBe('final');
  expect(flat.idea.meaning).toBe(secretMeaning);
  expect(flat.documents_with_name).toBe(2);

  const dupErr = await call(owner, 'idea', { action: 'create', name: '  Flat  Burr ' });
  expect(dupErr).toMatchObject({ ok: false, error: 'bad-request' });
  if (!dupErr.ok) {
    expect(dupErr.message).toContain(String(flat.idea.id));
    expect(dupErr.message.toLowerCase()).not.toContain('flat burr');
    expect(dupErr.message).not.toContain(secretMeaning);
  }

  // 4. Held item on idea get: title null and quote null (both when added while held and when held after quoting)
  await ok(owner, 'idea', { action: 'add-item', id: flat.idea.id, item: iHeld });
  const withHeld = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: flat.idea.id });
  const heldDoc = withHeld.documents.find(d => d.item === iHeld);
  expect(heldDoc).toBeDefined();
  expect(heldDoc!.title).toBeNull();
  expect(heldDoc!.quote).toBeNull();
  await ok(owner, 'idea', { action: 'remove-item', id: flat.idea.id, item: iHeld });

  // 5. Quote changed detection when item text changes
  await store.db.query(`update items set body = 'Completely rewritten grinder article.' where id = $1`, [i1]);
  const afterEdit = await ok<{ documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: flat.idea.id });
  const d1 = afterEdit.documents.find(d => d.item === i1)!;
  expect(d1.quote).toBeNull();
  expect(d1.quote_changed).toBe(true);

  // 6. Rename (keep_old), add-name, remove-name (refuse main), meaning(null)
  const renamed = await ok<IdeaBrief>(owner, 'idea', { action: 'rename', id: flat.idea.id, name: 'burr geometry', keep_old: true });
  expect(renamed.name).toBe('burr geometry');
  expect(renamed.other_names).toContain('flat burr');
  await ok(owner, 'idea', { action: 'add-name', id: flat.idea.id, name: 'conical vs flat' });
  expect(await call(owner, 'idea', { action: 'remove-name', id: flat.idea.id, name: 'burr geometry' }))
    .toMatchObject({ ok: false, error: 'bad-request' });
  const remName = await ok<IdeaBrief>(owner, 'idea', { action: 'remove-name', id: flat.idea.id, name: 'conical vs flat' });
  expect(remName.other_names).not.toContain('conical vs flat');
  const cleared = await ok<IdeaBrief>(owner, 'idea', { action: 'meaning', id: flat.idea.id, meaning: null });
  expect(cleared.meaning).toBeNull();

  // 7. Nest (1 level only): wider counts both, shared doc counted once, child doc cannot be removed from parent
  const parent = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'coffee gear', item: i1 })).idea;
  const child = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'espresso shots', item: i2 })).idea;
  await ok(owner, 'idea', { action: 'add-item', id: child.id, item: i1 }); // i1 in both parent and child
  await ok(owner, 'idea', { action: 'nest', id: child.id, parent: parent.id });

  const parentGet = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: parent.id });
  expect(parentGet.idea.count).toBe(2); // i1 counted once + i2 via child
  expect(parentGet.documents.find(d => d.item === i2)?.via).toEqual({ id: child.id, name: 'espresso shots', kind: 'child' });
  const rmViaChild = await call(owner, 'idea', { action: 'remove-item', id: parent.id, item: i2 });
  expect(rmViaChild).toMatchObject({ ok: false, error: 'bad-request' });
  if (!rmViaChild.ok) expect(rmViaChild.message).toContain(String(child.id));

  // Second level refused: grandchild under child, or parent under another
  const grand = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'grandchild idea' })).idea;
  expect(await call(owner, 'idea', { action: 'nest', id: grand.id, parent: child.id })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await call(owner, 'idea', { action: 'nest', id: parent.id, parent: grand.id })).toMatchObject({ ok: false, error: 'bad-request' });
  // Join between parent and child refused
  expect(await call(owner, 'idea', { action: 'join', into: parent.id, from: child.id })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await call(owner, 'idea', { action: 'join', into: child.id, from: parent.id })).toMatchObject({ ok: false, error: 'bad-request' });

  // 8. Join & Unjoin: joined IDEA's rows stay its own; remove on `into` doesn't mutate `from`; edits on `from` refused; names reserved
  const jInto = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'roasting', item: i1 })).idea;
  const jFrom = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'bean roast', item: i2 })).idea;
  await ok(owner, 'idea', { action: 'join', into: jInto.id, from: jFrom.id });

  const intoAfter = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: jInto.id });
  expect(intoAfter.idea.count).toBe(2);
  expect(intoAfter.idea.joined.map(j => j.id)).toContain(jFrom.id);
  expect(intoAfter.documents.find(d => d.item === i2)?.via).toEqual({ id: jFrom.id, name: 'bean roast', kind: 'joined' });

  // Joined IDEA answers get, refuses edits, reserves its name
  const fromGet = await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: jFrom.id });
  expect(fromGet.idea.merged_into).toEqual({ id: jInto.id, name: 'roasting' });
  expect(await call(owner, 'idea', { action: 'rename', id: jFrom.id, name: 'other' })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await call(owner, 'idea', { action: 'create', name: 'bean roast' })).toMatchObject({ ok: false, error: 'bad-request' });

  // Removing i2 on jInto hides it from jInto, but unjoin restores jFrom with i2 intact!
  await ok(owner, 'idea', { action: 'remove-item', id: jInto.id, item: i2 });
  expect((await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: jInto.id })).idea.count).toBe(1);
  const unjoined = await ok<{ restored: IdeaBrief; from: IdeaBrief }>(owner, 'idea', { action: 'unjoin', id: jFrom.id });
  expect(unjoined.restored.id).toBe(jFrom.id);
  expect(unjoined.restored.count).toBe(1);
  expect((await ok<{ documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: jFrom.id })).documents.map(d => d.item)).toEqual([i2]);

  // 9. Archive frees names; child of archived parent stays final with parent=null; unarchive refuses if name taken
  await ok(owner, 'idea', { action: 'archive', id: parent.id });
  const childAfterParentArch = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: child.id })).idea;
  expect(childAfterParentArch.state).toBe('final');
  expect(childAfterParentArch.parent).toBeNull();
  const reusedName = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'coffee gear' })).idea;
  const unarchConflict = await call(owner, 'idea', { action: 'unarchive', id: parent.id });
  expect(unarchConflict).toMatchObject({ ok: false, error: 'bad-request' });
  if (!unarchConflict.ok) expect(unarchConflict.message).toContain(String(reusedName.id));

  // 10. Filter combinations: feed, search, facets, ideas(category/tag/idea), item get shows `ideas` apart from `tags`
  const feedCat = await ok<any[]>(owner, 'feed', { idea: flat.idea.id, category: 'science' });
  expect(feedCat.map(x => x.id)).toEqual([i1]);
  expect(feedCat[0].ideas.map((x: any) => x.id)).toContain(flat.idea.id);
  const ideasCat = await ok<{ ideas: IdeaBrief[] }>(owner, 'ideas', { category: 'science' });
  expect(ideasCat.ideas.find(x => x.id === flat.idea.id)?.count).toBe(1);
  expect(ideasCat.ideas.find(x => x.id === zero.idea.id)).toBeUndefined(); // narrowed list omits 0-doc IDEAs
  const itemGet = await ok<any>(owner, 'get', { id: i1 });
  expect(itemGet.ideas.map((x: any) => x.id)).toContain(flat.idea.id);
  expect(await call(owner, 'feed', { idea: 999999 })).toMatchObject({ ok: false, error: 'not-found' });

  // 11. Audit log privacy: never stores IDEA name, meaning, or quote
  const audits = await store.access.auditLog(100, null);
  const ideaAudits = audits.filter(a => a.op === 'idea');
  expect(ideaAudits.length).toBeGreaterThan(0);
  const auditBlob = JSON.stringify(ideaAudits);
  expect(auditBlob).not.toContain('flat burr');
  expect(auditBlob).not.toContain('burr geometry');
  expect(auditBlob).not.toContain(secretMeaning);

  await store.close();
});

// ---------------------------------------------------------------------------
// 3. Suggestions & Free Matching (whole-phrase names, other_names, vectors, reject sticks)
// ---------------------------------------------------------------------------

test('M36 Suggestions & Matching: whole-phrase name & other_name, no word-form/substring match, vectors, reject sticks, nothing leaks before accept', async () => {
  const { store, owner, ok, addItem } = await setup();

  const seed = await addItem('We use rust for systems work.', { title: 'Seed', vector: [1, 0, 0] });
  const exactMain = await addItem('Building CLI tools in Rust is fast.', { title: 'Exact Main', vector: [0, 1, 0] });
  const exactAlias = await addItem('Checking Cargo workspace build times.', { title: 'Exact Alias', vector: [0, 1, 0] });
  const substrTrap = await addItem('We trust rustic crustacean rusting tools.', { title: 'Substring Trap', vector: [0, 1, 0] });
  const vecMatch = await addItem('Memory safety without garbage collection.', { title: 'Vector Match', vector: [0.99, 0.1, 0] });

  const created = await ok<{ idea: IdeaBrief; suggested: number }>(owner, 'idea', {
    action: 'create', name: 'rust', other_names: ['cargo workspace'], item: seed,
  });
  const ideaId = created.idea.id;

  // Before accepting: ONLY seed is in feed / idea count / item get; suggested items do NOT appear
  expect((await ok<any[]>(owner, 'feed', { idea: ideaId })).map(x => x.id)).toEqual([seed]);
  expect((await ok<any>(owner, 'get', { id: exactMain })).ideas ?? []).toEqual([]);

  // Suggestions list contains exactMain (name), exactAlias (name), vecMatch (vector), and NOT substrTrap!
  const sug = await ok<{ suggestions: IdeaSuggestion[]; total: number }>(owner, 'idea', { action: 'suggestions', id: ideaId });
  const byItem = new Map(sug.suggestions.map(s => [s.item, s]));
  expect(byItem.has(exactMain)).toBe(true);
  expect(byItem.get(exactMain)!.how).toBe('name');
  expect(byItem.get(exactMain)!.quote).toBeTruthy();
  expect(byItem.has(exactAlias)).toBe(true);
  expect(byItem.get(exactAlias)!.how).toBe('name');
  expect(byItem.get(exactAlias)!.quote).toBeTruthy();
  expect(byItem.has(vecMatch)).toBe(true);
  expect(byItem.get(vecMatch)!.how).toBe('vector');
  expect(byItem.get(vecMatch)!.quote).toBeNull();
  expect(byItem.has(substrTrap)).toBe(false);

  // Best matches first (non-increasing score)
  for (let i = 1; i < sug.suggestions.length; i++) {
    expect(sug.suggestions[i - 1].score).toBeGreaterThanOrEqual(sug.suggestions[i].score);
  }

  // status reports idea_suggestions for owner person (and NOT in confirm_count)
  const st = await ok<any>(owner, 'status');
  expect(st.idea_suggestions).toBe(sug.total);

  // Accept exactMain, reject exactAlias & vecMatch
  const acc = await ok<{ accepted: number; skipped: number }>(owner, 'idea', {
    action: 'accept', pairs: [{ idea: ideaId, item: exactMain }],
  });
  expect(acc).toEqual({ accepted: 1, skipped: 0 });
  const rej = await ok<{ rejected: number; skipped: number }>(owner, 'idea', {
    action: 'reject', pairs: [{ idea: ideaId, item: exactAlias }, { idea: ideaId, item: vecMatch }],
  });
  expect(rej).toEqual({ rejected: 2, skipped: 0 });

  // Re-running match NEVER brings back rejected suggestions
  await ok(owner, 'idea', { action: 'match', id: ideaId });
  const sugAfter = await ok<{ suggestions: IdeaSuggestion[] }>(owner, 'idea', { action: 'suggestions', id: ideaId });
  expect(sugAfter.suggestions.map(s => s.item)).not.toContain(exactAlias);
  expect(sugAfter.suggestions.map(s => s.item)).not.toContain(vecMatch);

  // Removing an accepted item keeps it rejected so match does not suggest it again; add-item re-accepts it
  await ok(owner, 'idea', { action: 'remove-item', id: ideaId, item: exactMain });
  await ok(owner, 'idea', { action: 'match', id: ideaId });
  const sugAfterRm = await ok<{ suggestions: IdeaSuggestion[] }>(owner, 'idea', { action: 'suggestions', id: ideaId });
  expect(sugAfterRm.suggestions.map(s => s.item)).not.toContain(exactMain);
  await ok(owner, 'idea', { action: 'add-item', id: ideaId, item: exactMain });
  expect((await ok<any[]>(owner, 'feed', { idea: ideaId })).map(x => x.id).sort((a, b) => a - b)).toEqual([seed, exactMain].sort((a, b) => a - b));

  await store.close();
});

// ---------------------------------------------------------------------------
// 4. Access: every other role sees ZERO trace before vs after IDEAs exist
// ---------------------------------------------------------------------------

test('M36 Access: every other role (client, reader, capture, granted agent, bus-agent admin, other owner) sees no trace', async () => {
  // M44: at a digest weight above 0, with the digests built: an IDEA's private name must not move anyone else's search
  const { store, access, owner, call, ok, addItem } = await setup({ digestWeight: 1.2, embedQuery: toyEmbed });

  // Items readable by various non-owner roles
  const pubItem = await addItem('Public discussion about distributed consensus and raft.', {
    title: 'Raft Consensus', visibility: 'public', category: 'science', tags: ['dist'],
  });
  const sharedItem = await addItem('Team note about distributed consensus benchmarks.', {
    title: 'Raft Benchmarks', visibility: 'private', category: 'science', tags: ['dist'],
  });
  const privItem = await addItem('Owner private note about distributed consensus secrets.', {
    title: 'Private Raft', visibility: 'private',
  });

  await store.groups.create('team', 'Team', 'owner');
  await store.groups.shareItem(sharedItem, 'team', 'owner');

  const { token: tCliNoPriv } = await access.issue('cli-nopriv', 'client', 'c1', { seesPrivate: false });
  const { token: tCliPriv } = await access.issue('cli-priv', 'client', 'c2', { seesPrivate: true });
  const { token: tReader } = await access.issue('rss-reader', 'reader', 'r1');
  const { token: tCapture } = await access.issue('desk-cap', 'capture', 'cap1');
  const cliNoPriv = (await access.ofToken(tCliNoPriv))!;
  const cliPriv = (await access.ofToken(tCliPriv))!;
  const reader = (await access.ofToken(tReader))!;
  const capture = (await access.ofToken(tCapture))!;

  await ok(owner, 'agent', { action: 'grant', name: '#bot@t', groups: ['team'], add: true, research: false });
  const bot = await access.ofBusSender('#bot@t');

  await store.access.upsertPrincipal({ name: '#ops-admin', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  const busAdmin = await access.ofBusSender('#ops-admin');
  expect(busAdmin.role).toBe('admin');

  const otherOwner = adminPrincipal('other-owner');

  const snapshot = async (p: Principal, ops: ('feed' | 'search' | 'facets' | 'getPub' | 'getShared' | 'status' | 'similar')[]) => {
    const out: Record<string, ApiResult> = {};
    if (ops.includes('feed')) out.feed = await call(p, 'feed', {});
    if (ops.includes('search')) out.search = await call(p, 'search', { q: 'consensus' });
    if (ops.includes('search')) out.searchPrivateName = await call(p, 'search', { q: 'zeppelin' });   // M44: a word only in an IDEA's name
    if (ops.includes('similar')) out.similar = await call(p, 'similar', { id: pubItem });
    if (ops.includes('facets')) out.facets = await call(p, 'facets', {});
    if (ops.includes('getPub')) out.getPub = await call(p, 'get', { id: pubItem });
    if (ops.includes('getShared')) out.getShared = await call(p, 'get', { id: sharedItem });
    if (ops.includes('status')) out.status = await call(p, 'status', {});
    return out;
  };

  const roles: { label: string; p: Principal; ops: ('feed' | 'search' | 'facets' | 'getPub' | 'getShared' | 'status' | 'similar')[] }[] = [
    { label: 'client(no-private)', p: cliNoPriv, ops: ['feed', 'search', 'facets', 'getPub', 'status', 'similar'] },
    { label: 'client(sees-private)', p: cliPriv, ops: ['feed', 'search', 'facets', 'getPub', 'getShared', 'status', 'similar'] },
    { label: 'reader', p: reader, ops: ['feed'] },
    { label: 'capture', p: capture, ops: ['feed'] },
    { label: 'granted-agent', p: bot, ops: ['feed', 'search', 'facets', 'getShared', 'status'] },
    { label: 'bus-agent-admin', p: busAdmin, ops: ['feed', 'search', 'facets', 'getPub', 'getShared', 'status'] },
    { label: 'other-owner', p: otherOwner, ops: ['feed', 'search', 'facets', 'getPub', 'status'] },
  ];

  // M44: every summarized item has its digests before the IDEAs exist
  await queueDigest(store.db, [pubItem, sharedItem, privItem]);
  await buildDigests(store);
  expect((await store.db.query<{ n: number }>(`select count(*)::int n from chunks where vset like 'digest%'`)).rows[0].n).toBeGreaterThanOrEqual(4);
  const ownerZeppelin = async () => ((await ok<{ id: number }[]>(owner, 'search', { q: 'zeppelin' })) ?? []).map(h => h.id);
  expect(await ownerZeppelin()).not.toContain(pubItem);

  const before = new Map<string, Record<string, ApiResult>>();
  for (const r of roles) before.set(r.label, await snapshot(r.p, r.ops));

  // Now owner creates IDEAs on pubItem, sharedItem, privItem (plus suggestions!)
  const idea = (await ok<{ idea: IdeaBrief }>(owner, 'idea', {
    action: 'create', name: 'distributed consensus', item: pubItem, quote: 'distributed consensus',
  })).idea;
  await ok(owner, 'idea', { action: 'add-item', id: idea.id, item: sharedItem });
  await ok(owner, 'idea', { action: 'add-item', id: idea.id, item: privItem });
  // M44: an IDEA whose name has a word found nowhere else; the owner's digests are made again with it
  await ok(owner, 'idea', { action: 'create', name: 'zeppelin vault', item: pubItem, quote: 'distributed consensus' });
  await buildDigests(store);
  expect(await ownerZeppelin()).toContain(pubItem);                              // the owner's own search finds it by the name

  // Compare every role's answers AFTER vs BEFORE: must be identical (no `ideas` field, no `idea_suggestions`, no trace)
  for (const r of roles) {
    const after = await snapshot(r.p, r.ops);
    expect({ role: r.label, after }).toEqual({ role: r.label, after: before.get(r.label)! });
  }

  // Non-person roles are denied `ideas`, `idea`, and `idea=` filter
  for (const p of [cliNoPriv, cliPriv, reader, capture, bot, busAdmin]) {
    expect(await call(p, 'ideas', {})).toMatchObject({ ok: false, error: 'denied' });
    expect(await call(p, 'idea', { action: 'get', id: idea.id })).toMatchObject({ ok: false, error: 'denied' });
    expect(await call(p, 'idea', { action: 'create', name: 'nope' })).toMatchObject({ ok: false, error: 'denied' });
    const fRes = await call(p, 'feed', { idea: idea.id });
    expect(fRes.ok).toBe(false);
  }

  // Another person owner sees `not-found` (same as wrong id 999999) and `any_ideas: false`
  expect(await call(otherOwner, 'idea', { action: 'get', id: idea.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await call(otherOwner, 'feed', { idea: idea.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await call(otherOwner, 'search', { q: 'consensus', idea: idea.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await call(otherOwner, 'facets', { idea: idea.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await ok(otherOwner, 'ideas', {})).toMatchObject({ ideas: [], total: 0, any_ideas: false });

  await store.close();
});

// ---------------------------------------------------------------------------
// 5. Randomized stateful property test (fixed seeds)
// ---------------------------------------------------------------------------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

for (const seed of [101, 202, 303]) {
  test(`M36 stateful invariants (seed ${seed}): no 2nd level, no cycle, unique live names, count == docs == feed, undo restores joined IDEA`, async () => {
    const { store, owner, call, ok, addItem } = await setup();
    const rng = mulberry32(seed);
    const pick = <T>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

    // Create 6 items with distinctive words so free matching produces suggestions too
    const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
    const itemIds: number[] = [];
    for (let i = 0; i < 6; i++) {
      itemIds.push(await addItem(`Document ${i} covers ${words[i]} and ${words[(i + 1) % 6]} topics.`, { title: `Doc ${i}` }));
    }

    const allIds: number[] = [];
    // Track pre-join snapshots so whenever we unjoin, we verify exact restoration
    const preJoinSnap = new Map<number, { name: string; other_names: string[]; items: number[] }>();
    let nameSeq = 0;
    const freshName = () => `${words[nameSeq % words.length]}-idea-${++nameSeq}`;

    // Start with 3 IDEAs
    for (let k = 0; k < 3; k++) {
      const r = await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: freshName(), item: itemIds[k] });
      allIds.push(r.idea.id);
    }

    const checkInvariants = async (stepLabel: string) => {
      const briefs = new Map<number, IdeaBrief>();
      for (const id of allIds) {
        const g = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id });
        briefs.set(id, g.idea);
        // Count equals documents on get
        expect({ step: stepLabel, id, count: g.idea.count, docs: g.documents.length })
          .toEqual({ step: stepLabel, id, count: g.documents.length, docs: g.documents.length });
        if (g.idea.state === 'final' && !g.idea.merged_into) {
          const feedHits = await ok<any[]>(owner, 'feed', { idea: id, limit: 200 });
          expect({ step: stepLabel, id, count: g.idea.count, feed: feedHits.length })
            .toEqual({ step: stepLabel, id, count: feedHits.length, feed: feedHits.length });
        }
      }

      // 1. No second level & 2. No cycle (parent or merged_into)
      for (const [id, b] of briefs) {
        if (b.parent) {
          const par = briefs.get(b.parent.id);
          expect({ step: stepLabel, id, parentHasParent: par?.parent ?? null })
            .toEqual({ step: stepLabel, id, parentHasParent: null });
          expect({ step: stepLabel, id, childHasChildren: b.children.length })
            .toEqual({ step: stepLabel, id, childHasChildren: 0 });
        }
        // Walk parent chain
        const seenP = new Set<number>([id]);
        let curP = b.parent?.id ?? null;
        while (curP !== null) {
          expect(seenP.has(curP)).toBe(false);
          seenP.add(curP);
          curP = briefs.get(curP)?.parent?.id ?? null;
        }
        // Walk merged_into chain
        const seenM = new Set<number>([id]);
        let curM = b.merged_into?.id ?? null;
        while (curM !== null) {
          expect(seenM.has(curM)).toBe(false);
          seenM.add(curM);
          curM = briefs.get(curM)?.merged_into?.id ?? null;
        }
      }

      // 3. Unique live names across all non-archived IDEAs
      const liveNames = new Map<string, number>();
      for (const [id, b] of briefs) {
        if (b.state === 'archived') continue;
        // If merged into an archived IDEA, its names were freed by archiving
        let root: IdeaBrief | undefined = b;
        while (root?.merged_into) root = briefs.get(root.merged_into.id);
        if (root?.state === 'archived') continue;
        for (const nm of [b.name, ...b.other_names]) {
          const norm = nm.trim().toLowerCase().replace(/\s+/g, ' ');
          expect({ step: stepLabel, norm, existing: liveNames.get(norm) ?? null, id })
            .toEqual({ step: stepLabel, norm, existing: null, id });
          liveNames.set(norm, id);
        }
      }
    };

    const actions = ['create', 'nest', 'unnest', 'join', 'unjoin', 'archive', 'unarchive', 'add-item', 'remove-item', 'accept', 'reject', 'rename'] as const;

    for (let step = 0; step < 60; step++) {
      const act = pick([...actions]);
      if (act === 'create' && allIds.length < 10) {
        const res = await call(owner, 'idea', { action: 'create', name: freshName(), item: rng() < 0.7 ? pick(itemIds) : undefined });
        if (res.ok) allIds.push((res.data as any).idea.id);
      } else if (act === 'nest' && allIds.length >= 2) {
        await call(owner, 'idea', { action: 'nest', id: pick(allIds), parent: pick(allIds) });
      } else if (act === 'unnest' && allIds.length >= 1) {
        await call(owner, 'idea', { action: 'nest', id: pick(allIds), parent: null });
      } else if (act === 'join' && allIds.length >= 2) {
        const into = pick(allIds);
        const from = pick(allIds);
        // Snapshot `from` before attempting join
        const beforeFrom = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: from });
        const jr = await call(owner, 'idea', { action: 'join', into, from });
        if (jr.ok && !preJoinSnap.has(from)) {
          preJoinSnap.set(from, {
            name: beforeFrom.idea.name,
            other_names: [...beforeFrom.idea.other_names].sort(),
            items: beforeFrom.documents.map(d => d.item).sort((a, b) => a - b),
          });
        }
      } else if (act === 'unjoin' && preJoinSnap.size > 0) {
        const fromId = pick([...preJoinSnap.keys()]);
        const snap = preJoinSnap.get(fromId)!;
        const ur = await call(owner, 'idea', { action: 'unjoin', id: fromId });
        if (ur.ok) {
          preJoinSnap.delete(fromId);
          const restored = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: fromId });
          expect(restored.idea.name).toBe(snap.name);
          expect([...restored.idea.other_names].sort()).toEqual(snap.other_names);
          expect(restored.documents.map(d => d.item).sort((a, b) => a - b)).toEqual(snap.items);
        }
      } else if (act === 'archive' && allIds.length >= 1) {
        await call(owner, 'idea', { action: 'archive', id: pick(allIds) });
      } else if (act === 'unarchive' && allIds.length >= 1) {
        await call(owner, 'idea', { action: 'unarchive', id: pick(allIds) });
      } else if (act === 'add-item' && allIds.length >= 1) {
        await call(owner, 'idea', { action: 'add-item', id: pick(allIds), item: pick(itemIds) });
      } else if (act === 'remove-item' && allIds.length >= 1) {
        await call(owner, 'idea', { action: 'remove-item', id: pick(allIds), item: pick(itemIds) });
      } else if (act === 'accept' || act === 'reject') {
        const sug = await ok<{ suggestions: IdeaSuggestion[] }>(owner, 'idea', { action: 'suggestions', limit: 5 });
        if (sug.suggestions.length) {
          const s = pick(sug.suggestions);
          await call(owner, 'idea', { action: act, pairs: [{ idea: s.idea.id, item: s.item }] });
        }
      } else if (act === 'rename' && allIds.length >= 1) {
        await call(owner, 'idea', { action: 'rename', id: pick(allIds), name: freshName(), keep_old: rng() < 0.5 });
      }

      await checkInvariants(`seed=${seed} step=${step} act=${act}`);
    }

    await store.close();
  });
}

// ---------------------------------------------------------------------------
// 6. Contract edge cases: nest through join, unarchive joined-name conflict,
//    co-occurring ideas(idea=), facets(idea=), search(idea=), and bus JSON
// ---------------------------------------------------------------------------

test('M36 edge cases: nest counts children through join, unarchive checks joined names, co-occurring ideas & facets & search', async () => {
  const { store, owner, call, ok, addItem } = await setup();
  const d1 = await addItem('Alpha consensus protocol notes.', { title: 'Doc 1', category: 'science', tags: ['net'] });
  const d2 = await addItem('Beta consensus storage notes.', { title: 'Doc 2', category: 'science', tags: ['db'] });

  // 1. `nest` counts children read through a join too (no 2nd level via join)
  const into = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'into-root', item: d1 })).idea;
  const from = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'from-parent', item: d2 })).idea;
  const childOfFrom = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'child-of-from' })).idea;
  const top = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'top-level' })).idea;
  await ok(owner, 'idea', { action: 'nest', id: childOfFrom.id, parent: from.id });
  await ok(owner, 'idea', { action: 'join', into: into.id, from: from.id });
  // Now `into` has `childOfFrom` through the join -> nesting `into` under `top` must be refused!
  expect(await call(owner, 'idea', { action: 'nest', id: into.id, parent: top.id })).toMatchObject({ ok: false, error: 'bad-request' });

  // 2. Archiving frees names of BOTH the IDEA and all IDEAs joined into it;
  //    taking the joined IDEA's name blocks unarchive (naming the conflicting IDEA id)
  await ok(owner, 'idea', { action: 'archive', id: into.id });
  const taker = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'from-parent' })).idea;
  const unarch = await call(owner, 'idea', { action: 'unarchive', id: into.id });
  expect(unarch).toMatchObject({ ok: false, error: 'bad-request' });
  if (!unarch.ok) expect(unarch.message).toContain(String(taker.id));

  // 3. Co-occurring `ideas({ idea })`, `facets({ idea })`, `search({ q, idea })`
  const a = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'topic-a', item: d1 })).idea;
  await ok(owner, 'idea', { action: 'add-item', id: a.id, item: d2 });
  const b = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'topic-b', item: d1 })).idea;

  const co = await ok<{ ideas: IdeaBrief[] }>(owner, 'ideas', { idea: a.id });
  expect(co.ideas.find(x => x.id === b.id)?.count).toBe(1); // d1 is in both a and b
  const fac = await ok<any>(owner, 'facets', { idea: b.id });
  expect(fac.total).toBe(1);
  const srch = await ok<any[]>(owner, 'search', { q: 'consensus', idea: b.id });
  expect(srch.map(x => x.id)).toEqual([d1]);
  expect(srch[0].ideas.map((x: any) => x.id)).toContain(b.id);

  // 4. Archived item is excluded from default count/documents/feed (matches feed!)
  await store.items.archive(d2);
  const aAfterArch = await ok<{ idea: IdeaBrief; documents: IdeaDocument[] }>(owner, 'idea', { action: 'get', id: a.id });
  const aFeed = await ok<any[]>(owner, 'feed', { idea: a.id });
  expect(aAfterArch.idea.count).toBe(aFeed.length);
  expect(aAfterArch.documents).toHaveLength(aFeed.length);
  expect(aFeed.map(x => x.id)).toEqual([d1]);

  // 5. Unjoin after `into` was archived and `from`'s name was taken -> must refuse naming the taker
  const iA = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'arch-into' })).idea;
  const iB = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'arch-from' })).idea;
  await ok(owner, 'idea', { action: 'join', into: iA.id, from: iB.id });
  await ok(owner, 'idea', { action: 'archive', id: iA.id });
  const iTaker = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'arch-from' })).idea;
  const ujConflict = await call(owner, 'idea', { action: 'unjoin', id: iB.id });
  expect(ujConflict).toMatchObject({ ok: false, error: 'bad-request' });
  if (!ujConflict.ok) expect(ujConflict.message).toContain(String(iTaker.id));

  // 6. Unjoin level invariant: `from` has parent P -> join `from` into `into` -> nest P under G -> unjoin `from` must NOT create 2 levels (G -> P -> from)
  const gP = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'lvl-grand' })).idea;
  const pNode = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'lvl-parent' })).idea;
  const fNode = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'lvl-from' })).idea;
  const intoNode = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'create', name: 'lvl-into' })).idea;
  await ok(owner, 'idea', { action: 'nest', id: fNode.id, parent: pNode.id });
  await ok(owner, 'idea', { action: 'join', into: intoNode.id, from: fNode.id });
  const nestP = await call(owner, 'idea', { action: 'nest', id: pNode.id, parent: gP.id });
  if (nestP.ok) {
    // If nesting P under G was allowed while fNode was joined away, then unjoining fNode must either refuse or clear parent — never leave G -> P -> fNode!
    const uj = await call(owner, 'idea', { action: 'unjoin', id: fNode.id });
    if (uj.ok) {
      const fAfter = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: fNode.id })).idea;
      const pAfter = (await ok<{ idea: IdeaBrief }>(owner, 'idea', { action: 'get', id: pNode.id })).idea;
      // Cannot have BOTH fAfter.parent === pNode.id AND pAfter.parent !== null!
      expect(Boolean(fAfter.parent && pAfter.parent)).toBe(false);
    }
  }

  await store.close();
});

