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
import { LocalNames } from '../bus/names';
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

async function setup(realm = '') {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner', new LocalNames(realm));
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

// ---- TRIAGE 2026-12-15: one identity per agent across its two local spellings (M27), and what migrate keeps ----

const added = (store: any, key: string, by: string) => store.items.store(item(key, 'a bus note ' + key, { extra: { ingest: { by } } } as any));

test('H1: migrate makes one grant for an agent seen under both spellings; revoke leaves none under either', async () => {
  const { store, access, call, admin } = await setup('t');
  await added(store, 'l1', '#lead@t');
  await added(store, 'l2', '#lead');
  const dry = (await call(admin, 'agent', { action: 'migrate' })).data;
  expect(dry.agents.filter((x: any) => x.state === 'proposed')).toHaveLength(1);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(1);
  expect((await store.access.agentGrants()).map((g: any) => g.name).filter((n: string) => n.startsWith('#lead'))).toHaveLength(1);
  expect((await call(admin, 'agent', { action: 'revoke', name: '#lead' })).ok).toBe(true);
  expect((await access.ofBusSender('#lead')).role).toBe('none');
  expect((await access.ofBusSender('#lead@t')).role).toBe('none');
});

test('H1: rows already saved under both spellings: revoke removes both; a grant leaves one row', async () => {
  const { store, access, call, admin } = await setup('t');
  await store.access.setGrant('#two', 'owner', { groups: [], add: true, research: false }, 'owner');
  await store.access.setGrant('#two@t', 'owner', { groups: [], add: true, research: true }, 'owner');
  await call(admin, 'agent', { action: 'grant', name: '#two@t', add: false });
  expect((await store.access.agentGrants()).filter((g: any) => g.name.startsWith('#two'))).toHaveLength(1);
  expect((await access.ofBusSender('#two')).mayAdd).toBe(false);
  expect((await access.ofBusSender('#two@t')).mayAdd).toBe(false);
  await store.access.setGrant('#two', 'owner', { groups: [], add: true, research: false }, 'owner');
  expect((await call(admin, 'agent', { action: 'revoke', name: '#two' })).ok).toBe(true);
  expect((await access.ofBusSender('#two')).role).toBe('none');
  expect((await access.ofBusSender('#two@t')).role).toBe('none');
});

test('B5: an admin row under one spelling is never shadowed by a migrated grant under the other', async () => {
  const { store, access, call, admin } = await setup('t');
  await store.access.upsertPrincipal({ name: '#ops', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  await added(store, 'o1', '#ops@t');
  const dry = (await call(admin, 'agent', { action: 'migrate' })).data;
  expect(dry.agents.filter((x: any) => x.name.startsWith('#ops')).map((x: any) => x.state)).toEqual(['admin row, kept (not a grant)']);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(0);
  expect((await access.ofBusSender('#ops@t')).role).toBe('admin');
  expect((await access.ofBusSender('#ops')).role).toBe('admin');
  expect(await call(admin, 'agent', { action: 'grant', name: '#ops@t', add: true })).toMatchObject({ ok: false, error: 'denied' });
  expect((await access.ofBusSender('#ops@t')).role).toBe('admin');
});

test('M4: migrate keeps a hand-made row of another role as it is and says so', async () => {
  const { store, access, call, admin } = await setup('t');
  await store.access.upsertPrincipal({ name: '#cap@t', user_name: 'owner', role: 'client', sees_private: true, may_research: true });
  const dry = (await call(admin, 'agent', { action: 'migrate' })).data;
  const line = dry.agents.find((x: any) => x.name === '#cap@t');
  expect(line.state).toMatch(/^kept/);
  expect(line.grant).toBeUndefined();
  await call(admin, 'agent', { action: 'migrate', go: true });
  const p = await access.ofBusSender('#cap@t');
  expect(p).toMatchObject({ role: 'client', seesPrivate: true, mayResearch: true });
});

test('M3: a second migrate go does not grant again an agent that was revoked', async () => {
  const { store, access, call, admin } = await setup('t');
  await added(store, 'r1', '#gone@t');
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(1);
  await call(admin, 'agent', { action: 'revoke', name: '#gone' });
  const dry = (await call(admin, 'agent', { action: 'migrate' })).data.agents.find((x: any) => x.name.startsWith('#gone'));
  expect(dry.state).toMatch(/revoked/);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(0);
  expect((await access.ofBusSender('#gone@t')).role).toBe('none');
});

test('M5: a name typed with capitals is the lower-case name the bus delivers', async () => {
  const { access, call, admin } = await setup('t');
  const r = await call(admin, 'agent', { action: 'grant', name: '#Team/Helper', add: true });
  expect(r.data.name).toBe('#team/helper');
  expect((await access.ofBusSender('#team/helper')).role).toBe('agent');
  expect((await call(admin, 'agent', { action: 'revoke', name: '#TEAM/helper@T' })).ok).toBe(true);
  expect((await access.ofBusSender('#team/helper')).role).toBe('none');
});

test('live shape: a granted agent stays as it is, a refused one gets nothing', async () => {
  const { store, access, call, admin } = await setup('t');
  await call(admin, 'agent', { action: 'grant', name: '#mx/ceo', add: true });
  await added(store, 'c1', '#mx/ceo');
  await store.access.audit('#claude/wiki.3@t', 'denied', 'search', {});
  const before = (await store.access.agentGrants('#mx/ceo'))[0];
  const go = (await call(admin, 'agent', { action: 'migrate', go: true })).data;
  expect(go.created).toBe(0);
  expect(go.agents.find((x: any) => x.name === '#mx/ceo').state).toBe('granted');
  expect(go.agents.find((x: any) => x.name === '#claude/wiki.3@t').state).toBe('seen, refused, no grant proposed');
  expect((await store.access.agentGrants('#mx/ceo'))[0]).toMatchObject({ may_add: true, may_research: false, groups: [], granted_at: before.granted_at });
  expect((await access.ofBusSender('#claude/wiki.3@t')).role).toBe('none');
});

// ---- review of 4afe478 (CTO, W2): capitals, same-time decisions, an admin beside an agent row, two hand-made rows ----

test('capitals: migrate go writes lower case; revoke finds rows that already hold capitals; an admin row in capitals is never granted over', async () => {
  const { store, access, call, admin } = await setup('t');
  await added(store, 'g1', '#Gone@t');
  await call(admin, 'agent', { action: 'migrate', go: true });
  expect((await store.access.agentGrants()).map((g: any) => g.name).filter((n: string) => n.toLowerCase().startsWith('#gone'))).toEqual(['#gone@t']);
  await store.access.setGrant('#Old@t', 'owner', { groups: [], add: true, research: false }, 'owner');   // a row saved in capitals before
  expect((await access.ofBusSender('#old@t')).role).toBe('agent');
  expect((await call(admin, 'agent', { action: 'revoke', name: '#old' })).ok).toBe(true);
  expect((await access.ofBusSender('#Old@t')).role).toBe('none');
  expect((await access.ofBusSender('#old@t')).role).toBe('none');
  await store.access.upsertPrincipal({ name: '#Ops', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  expect(await call(admin, 'agent', { action: 'grant', name: '#Ops', add: true })).toMatchObject({ ok: false, error: 'denied' });
  expect((await access.ofBusSender('#ops')).role).toBe('admin');
  expect((await store.access.agentGrants()).some((g: any) => g.name === '#ops')).toBe(false);
});

test('capitals: a sender whose name has capitals is the agent granted in lower case', async () => {
  const { access, call, admin } = await setup('t');
  expect(new LocalNames('t').spellings('#Team/Helper')).toContain('#team/helper');
  await call(admin, 'agent', { action: 'grant', name: '#team/helper', add: true });
  expect((await access.ofBusSender('#Team/Helper')).role).toBe('agent');
  expect((await access.ofBusSender('#team/helper@t')).role).toBe('agent');
  expect((await access.ofBusSender('#team/helper@other')).role).toBe('none');   // another realm is another agent
});

test('a revoke and a grant written at the same moment: the later audit line wins, so go does not grant again', async () => {
  const { store, call, admin } = await setup('t');
  await added(store, 's1', '#same@t');
  // the grant first (lower id) under '#same@t', the revoke after it under '#same': same time, the names sort the other way
  await store.db.query(`insert into audit(principal,op,target,detail,at) values('owner','agent','#same@t','{"action":"grant"}', '2026-12-01T10:00:00Z')`);
  await store.db.query(`insert into audit(principal,op,target,detail,at) values('owner','agent','#same','{"action":"revoke"}', '2026-12-01T10:00:00Z')`);
  const line = (await call(admin, 'agent', { action: 'migrate' })).data.agents.find((x: any) => x.name.startsWith('#same'));
  expect(line.state).toMatch(/revoked/);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(0);
});

test('an admin row beside an agent row of the same agent: the admin row wins under either spelling', async () => {
  const { store, access } = await setup('t');
  await store.access.upsertPrincipal({ name: '#both', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  await store.access.setGrant('#both@t', 'owner', { groups: [], add: true, research: false }, 'owner');
  expect((await access.ofBusSender('#both@t')).role).toBe('admin');
  expect((await access.ofBusSender('#both')).role).toBe('admin');
});

test('two hand-made, not yet granted rows of one agent: migrate proposes nothing, shows both rows, and go leaves them as they are', async () => {
  const { store, call, admin } = await setup('t');
  await call(admin, 'group', { action: 'create', name: 'g1' });
  await call(admin, 'group', { action: 'create', name: 'g2' });
  for (const [n, g] of [['#hm', 'g1'], ['#hm@t', 'g2']]) {
    await store.access.upsertPrincipal({ name: n, user_name: 'owner', role: 'agent', sees_private: false, may_research: false });
    await store.groups.addMember(g, n, 'owner');
  }
  await added(store, 'h1', '#hm@t');
  const line = (await call(admin, 'agent', { action: 'migrate' })).data.agents.find((x: any) => x.name.startsWith('#hm'));
  expect(line.state).toMatch(/^two rows/);
  expect(line.grant).toBeUndefined();
  expect(line.rows).toEqual([{ name: '#hm', groups: ['g1'], add: false, research: false }, { name: '#hm@t', groups: ['g2'], add: false, research: false }]);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(0);
  expect((await store.access.agentGrants()).filter((g: any) => g.name.startsWith('#hm')).map((g: any) => g.groups)).toEqual([['g1'], ['g2']]);
});

test('capitals: migrate go turns a hand-made agent row saved in capitals into one lower-case grant, keeping its groups', async () => {
  const { store, access, call, admin } = await setup('t');
  await call(admin, 'group', { action: 'create', name: 'g1' });
  await store.access.upsertPrincipal({ name: '#Caps@t', user_name: 'owner', role: 'agent', sees_private: false, may_research: false });
  await store.groups.addMember('g1', '#Caps@t', 'owner');
  await added(store, 'c9', '#Caps@t');
  const go = (await call(admin, 'agent', { action: 'migrate', go: true })).data;
  expect(go.agents.find((x: any) => x.name === '#caps@t')).toMatchObject({ state: 'granted now', replaces: ['#Caps@t'], grant: { groups: ['g1'], add: true } });
  expect((await store.access.agentGrants()).filter((g: any) => g.name.toLowerCase() === '#caps@t').map((g: any) => [g.name, g.groups])).toEqual([['#caps@t', ['g1']]]);
  expect((await access.ofBusSender('#caps')).role).toBe('agent');
});

// ---- review of 0414575 (#mx/review): a revoke, a grant and each migrate line with its audit line are one step ----

/** A test-only trigger: the given write throws, as a stop in the middle would. */
async function failOn(store: any, sql: string) {
  await store.db.query(`create or replace function stop_fail() returns trigger language plpgsql as $$ begin raise exception 'stopped in the middle'; end $$`);
  await store.db.query(sql);
}
const snapshot = async (store: any) => JSON.stringify([
  (await store.db.query(`select name, role, may_add, may_research from principals order by name`)).rows,
  (await store.db.query(`select group_name, principal from group_members order by 1, 2`)).rows,
  (await store.db.query(`select principal, op, target, detail from audit where op = 'agent' order by id`)).rows,
]);

test('a revoke stopped in the middle (the second drop, or the audit line) changes nothing: rows, memberships and audit as before', async () => {
  for (const where of ['drop', 'audit'] as const) {
    const { store, access, call, admin } = await setup('t');
    await call(admin, 'group', { action: 'create', name: 'g1' });
    await store.access.setGrant('#two', 'owner', { groups: ['g1'], add: true, research: false }, 'owner');
    await store.access.setGrant('#two@t', 'owner', { groups: ['g1'], add: false, research: false }, 'owner');
    await failOn(store, where === 'drop'
      ? `create trigger stop_mid before delete on principals for each row when (old.name = '#two@t') execute function stop_fail()`
      : `create trigger stop_mid before insert on audit for each row when (new.op = 'agent') execute function stop_fail()`);
    const before = await snapshot(store);
    expect((await call(admin, 'agent', { action: 'revoke', name: '#two' })).ok).toBe(false);
    expect(await snapshot(store)).toBe(before);
    expect((await access.ofBusSender('#two@t')).role).toBe('agent');
    await store.db.query(`drop trigger stop_mid on ${where === 'drop' ? 'principals' : 'audit'}`);
  }
});

test('a grant stopped at its audit line changes nothing; a migrate line likewise, so the last decision is always recorded', async () => {
  const { store, call, admin } = await setup('t');
  await call(admin, 'group', { action: 'create', name: 'g1' });
  await store.access.setGrant('#old@t', 'owner', { groups: [], add: true, research: false }, 'owner');
  await added(store, 'm1', '#mig@t');
  await failOn(store, `create trigger stop_mid before insert on audit for each row when (new.op = 'agent') execute function stop_fail()`);
  const before = await snapshot(store);
  expect((await call(admin, 'agent', { action: 'grant', name: '#old', groups: ['g1'], add: true })).ok).toBe(false);
  expect(await snapshot(store)).toBe(before);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).ok).toBe(false);
  expect(await snapshot(store)).toBe(before);
  await store.db.query(`drop trigger stop_mid on audit`);
  expect((await call(admin, 'agent', { action: 'migrate', go: true })).data.created).toBe(1);
  expect((await store.access.agentDecisions()).find((d: any) => d.name === '#mig@t')).toMatchObject({ action: 'grant' });
});
