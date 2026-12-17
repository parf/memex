// D57: a bus agent may do only what an explicit grant allows. No grant: nothing (refused and audited);
// a grant reads through its groups only, adds with --add, starts research with --research, never admin;
// grants, revocations and the migration of the agents that used memex before are audited.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { Access, OPS } from './access';
import { Api } from '../api/api';
import { adminPrincipal } from '../core/model';
import { parseCommand } from '../bus/commands';
import { cliRequest } from '../cli/cli';
import type { NewItem } from '../storage/items';

const db = sharedStore();
afterAll(() => db.close());

const enc = (s: string) => new TextEncoder().encode(s);
const item = (key: string, body: string, over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: key, contentHash: 'h-' + key, title: 'T ' + key, body, owner: 'owner', visibility: 'private',
  trust: 'trusted', original: { bytes: enc(body), truncated: false }, ...over,
});

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner');
  const searchedBy: (string | undefined)[] = [];
  const embedQuery = async (_q: string, principal?: string) => { searchedBy.push(principal); return { model: 'toy', vector: [1, 0, 0] }; };
  const api = new Api({ store, owner: 'owner', access, connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20, embedQuery });
  const admin = adminPrincipal('owner');
  const call = async (p: any, op: string, args: Record<string, unknown> = {}) => (await api.call(p, op, args)) as any;
  const audit = async () => (await store.access.auditLog(500)).reverse();
  return { store, access, api, admin, call, audit, searchedBy };
}

test('no grant: every operation is refused with "needs a grant" and audited; a person is still the admin', async () => {
  const { access, call, audit } = await setup();
  const none = await access.ofBusSender('#stranger@t');
  expect(none.role).toBe('none');
  for (const op of Object.keys(OPS)) {
    const r = await call(none, op, { id: 1, q: 'x', text: 'x', url: 'https://a.example.org/' });
    expect(r).toMatchObject({ ok: false, error: 'denied' });
    expect(r.message).toStartWith(`${op} needs a grant: memex agent grant '#stranger@t'`);
  }
  const lines = (await audit()).filter(x => x.principal === '#stranger@t');
  expect(lines.map(x => x.target).sort()).toEqual(Object.keys(OPS).sort());
  expect(lines.every(x => x.op === 'denied')).toBe(true);
  expect((await access.ofBusSender('parf')).role).toBe('admin');
});

test('a grant: no flag = status only; a group = reads exactly what the group is shared (not public, not own); --add adds; --research starts research', async () => {
  const { store, access, call, admin, searchedBy } = await setup();
  const shared = (await store.items.store(item('s', 'oolong shared notes'))).id;
  const pub = (await store.items.store(item('p', 'oolong public notes', { visibility: 'public' }))).id;
  const priv = (await store.items.store(item('v', 'oolong private notes'))).id;
  for (const id of [shared, pub, priv]) await store.vectors.putChunks(id, 'toy', 'x', [{ ord: 0, text: 'oolong', vector: [1, 0, 0] }]);
  await call(admin, 'group', { action: 'create', name: 'tea' });
  await store.groups.shareItem(shared, 'tea', 'owner');

  // status only
  expect((await call(admin, 'agent', { action: 'grant', name: '#helper@t' })).ok).toBe(true);
  let p = await access.ofBusSender('#helper@t');
  expect(p).toMatchObject({ role: 'agent', grant: true, mayAdd: false, mayResearch: false, seesPrivate: false });
  expect((await call(p, 'status')).ok).toBe(true);
  expect((await call(p, 'search', { q: 'oolong' })).data).toEqual([]);
  expect(await call(p, 'add', { text: 'hello' })).toMatchObject({ ok: false, message: 'add needs a grant with --add' });
  expect(await call(p, 'link', { url: 'https://a.example.org/' })).toMatchObject({ ok: false, message: 'link needs a grant with --add' });
  expect(await call(p, 'research', { id: shared })).toMatchObject({ ok: false, message: 'research needs a grant with --add or --research' });

  // reads through the group only; its query vector is counted under its name
  await call(admin, 'agent', { action: 'grant', name: '#helper@t', groups: ['tea'] });
  p = await access.ofBusSender('#helper@t');
  expect((await call(p, 'search', { q: 'oolong' })).data.map((x: any) => x.id)).toEqual([shared]);
  expect(searchedBy.at(-1)).toBe('#helper@t');
  expect((await call(p, 'feed', {})).data.map((x: any) => x.id)).toEqual([shared]);
  expect(await call(p, 'get', { id: pub })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await call(p, 'get', { id: priv })).toMatchObject({ ok: false, error: 'not-found' });
  expect((await call(p, 'status')).data.items).toBe(1);

  // --add: adds, its research is a suggestion; --research starts it
  await call(admin, 'agent', { action: 'grant', name: '#helper@t', groups: ['tea'], add: true });
  p = await access.ofBusSender('#helper@t');
  const added = await call(p, 'add', { text: 'a note from the helper' });
  expect(added.data.status).toBe('stored');
  expect(((await store.items.internal(added.data.id))!.extra as any).ingest.by).toBe('#helper@t');
  expect((await call(p, 'research', { id: shared })).data.research).toBe('suggested');
  await call(admin, 'agent', { action: 'grant', name: '#helper@t', groups: ['tea'], research: true });
  p = await access.ofBusSender('#helper@t');
  expect((await call(p, 'research', { id: shared })).data.research).toBe('queued');

  // the listing shows rights, groups, last seen and spend (query vectors under its name, items it added)
  await store.usage.record({ purpose: 'embed', model: 'toy', cost: 0.0002, principal: '#helper@t' });
  const [g] = (await call(admin, 'agent', { action: 'list' })).data;
  expect(g).toMatchObject({ name: '#helper@t', may_add: false, may_research: true, groups: ['tea'], usage: { queries: 1, items_added: 1 } });
  expect(g.usage.query_usd).toBeCloseTo(0.0002, 6);
  expect(g.last_seen).not.toBeNull();
});

test('never admin: a grant cannot touch an admin row, a granted agent is refused every admin op, only the admin grants', async () => {
  const { store, access, call, admin } = await setup();
  await store.access.upsertPrincipal({ name: '#ops@t', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  expect(await call(admin, 'agent', { action: 'grant', name: '#ops@t', add: true })).toMatchObject({ ok: false, error: 'denied' });
  expect(await call(admin, 'agent', { action: 'revoke', name: '#ops@t' })).toMatchObject({ ok: false, error: 'denied' });
  expect((await access.ofBusSender('#ops@t')).role).toBe('admin');          // the hand-made admin row is kept (switch)
  await call(admin, 'agent', { action: 'grant', name: '#bot@t', add: true, research: true });
  const p = await access.ofBusSender('#bot@t');
  for (const op of Object.keys(OPS).filter(op => OPS[op].length === 1 && OPS[op][0] === 'admin'))
    expect(await call(p, op, { action: 'grant', name: '#bot@t' })).toMatchObject({ ok: false, error: 'denied' });
  expect((await access.ofBusSender('#bot@t')).role).toBe('agent');
  expect(await call(admin, 'agent', { action: 'grant', name: 'bot' })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await call(admin, 'agent', { action: 'grant', name: '#bot@t', groups: ['nope'] })).toMatchObject({ ok: false, error: 'not-found' });
});

test('revoke: back to nothing; grant and revoke are audited with what was there before', async () => {
  const { access, call, admin, audit } = await setup();
  await call(admin, 'group', { action: 'create', name: 'g1' });
  await call(admin, 'agent', { action: 'grant', name: '#tmp@t', groups: ['g1'] });
  await call(admin, 'agent', { action: 'grant', name: '#tmp@t', add: true });
  expect((await call(admin, 'agent', { action: 'revoke', name: '#tmp@t' })).data).toEqual({ revoked: '#tmp@t' });
  expect((await access.ofBusSender('#tmp@t')).role).toBe('none');
  expect(await call(admin, 'agent', { action: 'revoke', name: '#tmp@t' })).toMatchObject({ ok: false, error: 'not-found' });
  const lines = (await audit()).filter(x => x.op === 'agent' && x.target === '#tmp@t').map(x => x.detail as any);
  expect(lines.map(d => d.action)).toEqual(['grant', 'grant', 'revoke']);
  expect(lines[0].before).toBeNull();
  expect(lines[1].before).toMatchObject({ groups: ['g1'], may_add: false });
  expect(lines[1].after).toEqual({ groups: [], add: true, research: false });
  expect(lines[2].before).toMatchObject({ may_add: true });
});

test('migrate: proposes --add for an agent that added, lists one only refused, makes the grants once (idempotent, evidence per line)', async () => {
  const { store, call, admin, audit } = await setup();
  await store.items.store(item('ceo-note', 'a bus note', { extra: { ingest: { by: '#team/lead' } } } as any));
  await store.access.audit('#claude/wiki@t', 'denied', 'search', {});
  const dry = (await call(admin, 'agent', { action: 'migrate' })).data;
  expect(dry.go).toBe(false);
  const by = Object.fromEntries(dry.agents.map((x: any) => [x.name, x]));
  expect(by['#team/lead']).toMatchObject({ state: 'proposed', grant: { groups: [], add: true, research: false }, evidence: { adds: 1 } });
  expect(by['#claude/wiki@t']).toMatchObject({ state: 'seen, refused, no grant proposed', evidence: { refused: 1 } });
  expect(by['#claude/wiki@t'].grant).toBeUndefined();
  const go = (await call(admin, 'agent', { action: 'migrate', go: true })).data;
  expect(go.created).toBe(1);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(0);
  const again = (await call(admin, 'agent', { action: 'migrate' })).data.agents.find((x: any) => x.name === '#team/lead');
  expect(again.state).toBe('granted');
  const lines = (await audit()).filter(x => x.op === 'agent' && x.target === '#team/lead').map(x => x.detail as any);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ action: 'grant', migrated: true, grant: { add: true }, evidence: { adds: 1 } });
  expect((await store.access.agentGrants('#team/lead'))[0]).toMatchObject({ may_add: true, may_research: false, granted_by: 'admin' });
});

test('the words: over the bus and from the terminal', () => {
  expect(parseCommand("agent grant '#team/lead' group:a,b --add")).toEqual({ op: 'agent', args: { action: 'grant', name: '#team/lead', groups: ['a', 'b'], add: true } });
  expect(parseCommand('agent revoke #team/lead')).toEqual({ op: 'agent', args: { action: 'revoke', name: '#team/lead' } });
  expect(parseCommand('agent migrate go')).toEqual({ op: 'agent', args: { action: 'migrate', go: true } });
  expect(parseCommand('agents')).toEqual({ op: 'agent', args: { action: 'list' } });
  expect(() => parseCommand('agent grant mx/ceo')).toThrow('usage: agent grant');
  expect(cliRequest(['agent', 'grant', '#team/lead', 'group:tea', '--add', '--research']).cmd)
    .toEqual({ op: 'agent', args: { action: 'grant', name: '#team/lead', groups: ['tea'], add: true, research: true } });
  expect(() => cliRequest(['add', 'x', '--add'])).toThrow('--add is for agent grant');
});

test('TRIAGE M2: an add or link of an item the caller cannot see names no id and sets no category; a new item does', async () => {
  const { store, access, call, admin } = await setup();
  const note = (await call(admin, 'add', { text: 'the owner private plan for oolong' })).data;
  const link = (await call(admin, 'link', { url: 'https://private.example.org/plan' })).data;
  await call(admin, 'agent', { action: 'grant', name: '#bot@t', add: true });
  const bot = await access.ofBusSender('#bot@t');
  const catOf = async (id: number) => ((await store.items.internal(id))!.extra as any)?.enrich?.categorize ?? null;
  const before = [await catOf(note.id), await catOf(link.id)];

  const dupNote = (await call(bot, 'add', { text: 'the owner private plan for oolong', category: 'ai' })).data;
  expect(dupNote).toMatchObject({ status: 'duplicate', id: null });
  const sameLink = (await call(bot, 'link', { url: 'https://private.example.org/plan', category: 'ai' })).data;
  expect(sameLink).toMatchObject({ status: 'unchanged', id: null });
  expect([await catOf(note.id), await catOf(link.id)]).toEqual(before);

  const fresh = (await call(bot, 'add', { text: 'a new bus note about sencha', category: 'ai' })).data;
  expect(fresh.status).toBe('stored');
  expect(fresh.id).toBeGreaterThan(0);
  expect((await catOf(fresh.id))?.category).toBe('ai');

  // the admin, who sees everything, is still told which item it is
  expect((await call(admin, 'link', { url: 'https://private.example.org/plan' })).data).toMatchObject({ status: 'unchanged', id: link.id });
});

test('TRIAGE M2: a capture token (write-only) is told no id and changes no category of an item already there, even a public one; research by URL still records', async () => {
  const { store, call, admin } = await setup();
  const note = (await call(admin, 'add', { text: 'a public note about genmaicha' })).data;
  const link = (await call(admin, 'link', { url: 'https://public.example.org/tea' })).data;
  await store.db.query(`update items set visibility='public' where id = any($1::bigint[])`, [[note.id, link.id]]);
  const cap = { name: 'tok-cap', user: 'owner', role: 'capture' as const, seesPrivate: false, mayResearch: false };
  const catOf = async (id: number) => ((await store.items.internal(id))!.extra as any)?.enrich?.categorize ?? null;
  const before = [await catOf(note.id), await catOf(link.id)];

  expect((await call(cap, 'add', { text: 'a public note about genmaicha', category: 'ai' })).data).toMatchObject({ status: 'duplicate', id: null });
  expect((await call(cap, 'link', { url: 'https://public.example.org/tea', category: 'ai' })).data).toMatchObject({ status: 'unchanged', id: null });
  expect([await catOf(note.id), await catOf(link.id)]).toEqual(before);

  // desktop capture --research on a public link already there: the suggestion is recorded, the id is not given
  const r = (await call(cap, 'research', { url: 'https://public.example.org/tea' })).data;
  expect(r).toMatchObject({ status: 'unchanged', id: null, research: 'suggested' });
  expect(((await store.items.internal(link.id))!.extra as any).research).toMatchObject({ state: 'suggested', by: 'tok-cap' });

  // a new item is its own: id and category, for capture too
  const fresh = (await call(cap, 'add', { text: 'a new captured note about hojicha', category: 'ai' })).data;
  expect(fresh).toMatchObject({ status: 'stored' });
  expect(fresh.id).toBeGreaterThan(0);
  expect((await catOf(fresh.id))?.category).toBe('ai');
});
