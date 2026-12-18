// M11 acceptance audit (Access.md, H30, H54): principals, scopes and tokens, checked through the API
// door every surface uses. The admin-only list comes from the OPS table itself, so a new admin
// operation is covered without editing this file. Groups (M28) are tested with their own work.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { folderConnector } from '../connectors/folder';
import { Access, OPS, sha256 } from './access';
import { Api } from '../api/api';
import { adminPrincipal, ROLES, type Principal } from '../core/model';
import type { NewItem } from '../storage/items';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from '../web/gateway';
import { WebUi } from '../web/ui';

const enc = (s: string) => new TextEncoder().encode(s);
const item = (key: string, body: string, over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: key, contentHash: 'h-' + key, title: 'T ' + key, body, owner: 'owner', visibility: 'private',
  trust: 'trusted', original: { bytes: enc(body), truncated: false }, ...over,
});

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector, folderConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner');
  const embedQuery = async () => ({ model: 'toy', vector: [1, 0, 0] });
  const api = new Api({ store, owner: 'owner', access, connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20, embedQuery });
  const tokens = new Map<string, string>();
  const tokenOf = async (name: string, role: Parameters<Access['issue']>[1]) => {
    const { token } = await access.issue(name, role);
    tokens.set(name, token);
    return (await access.ofToken(token))!;
  };
  /** The principal of a token as memex reads it now (after a scope change). */
  const reread = async (name: string) => (await access.ofToken(tokens.get(name)))!;
  return { store, access, api, admin: adminPrincipal('owner'), tokenOf, reread };
}

const ADMIN_ONLY = Object.entries(OPS).filter(([, roles]) => roles.length === 1 && roles[0] === 'admin').map(([op]) => op);
const opsOf = (role: string) => Object.entries(OPS).filter(([, r]) => (r as string[]).includes(role)).map(([op]) => op).sort();

test('clause 1: a new AI-client token sees nothing private until its scope is widened', async () => {
  const { store, api, admin, tokenOf, reread } = await setup();
  const priv = (await store.items.store(item('p', 'oolong private plan'))).id;
  await store.vectors.putChunks(priv, 'toy', 'x', [{ ord: 0, text: 'oolong', vector: [1, 0, 0] }]);
  const c = await tokenOf('claude-code', 'client');
  expect(c).toMatchObject({ role: 'client', seesPrivate: false, mayResearch: false });
  const data = async (op: string, args: Record<string, unknown> = {}) => (await api.call(c, op, args)) as any;
  expect((await data('search', { q: 'oolong' })).data).toEqual([]);
  expect((await data('feed', {})).data).toEqual([]);
  expect((await data('feed', { order: 'important' })).data).toEqual([]);
  expect((await data('status')).data.items).toBe(0);
  expect((await data('facets')).data).toMatchObject({ sources: [], categories: [] });
  for (const op of ['get', 'original', 'similar', 'related', 'duplicates', 'runs', 'vote']) {
    expect(await data(op, { id: priv, value: 'up' })).toMatchObject({ ok: false, error: 'not-found' });
  }
  // widened on purpose by the admin, through the admin operation
  expect((await api.call(admin, 'scope', { name: 'claude-code', sees_private: true })).ok).toBe(true);
  const again = await reread('claude-code');
  expect(again).toMatchObject({ role: 'client', seesPrivate: true, mayResearch: false });
  expect(((await api.call(again, 'search', { q: 'oolong' })) as any).data.map((h: any) => h.id)).toEqual([priv]);
  expect(((await api.call(again, 'get', { id: priv })) as any).ok).toBe(true);
  await store.close();
});

test('clause 1: a client token is refused every admin operation, before any argument is read', async () => {
  const { store, api, tokenOf } = await setup();
  const c = await tokenOf('claude-code', 'client');
  const wide = { ...c, seesPrivate: true, mayResearch: true };   // even a widened scope opens no admin operation
  expect(ADMIN_ONLY.length).toBeGreaterThan(20);
  for (const op of ADMIN_ONLY) {
    for (const p of [c, wide]) expect(await api.call(p, op, { id: 1, name: 'x', usd: 999, action: 'issue', role: 'admin' })).toEqual({ ok: false, error: 'denied', message: `${op} is not allowed for client` });
  }
  expect(opsOf('client')).toEqual(['add', 'chatclear', 'chathistory', 'chatitem', 'chatsave', 'duplicates', 'facets', 'feed', 'get', 'help', 'index', 'link', 'noindex', 'original', 'related', 'research', 'research-runs', 'runs', 'search', 'settings', 'similar', 'status', 'tags', 'vote']);
  // nothing changed: no token, no principal, no limit
  expect((await store.access.principals()).map(p => p.name)).toEqual(['claude-code']);
  await store.close();
});

test('clause 2: a syndication token reads its feed and nothing else', async () => {
  const { store, api, tokenOf } = await setup();
  const pub = (await store.items.store(item('pub', 'oolong public', { visibility: 'public' }))).id;
  await store.items.store(item('priv', 'oolong private'));
  const r = await tokenOf('feeds', 'reader');
  expect(opsOf('reader')).toEqual(['feed', 'help']);
  for (const op of Object.keys(OPS).filter(o => o !== 'feed' && o !== 'help')) expect(await api.call(r, op, { id: pub, q: 'oolong', text: 'x', url: 'https://example.org/', value: 'up' })).toMatchObject({ ok: false, error: 'denied' });
  expect(((await api.call(r, 'feed', {})) as any).data.map((h: any) => h.id)).toEqual([pub]);   // nothing private by default
  await store.close();
});

test('clause 2 over HTTP: /feed.xml opens with the reader token; /api routes are refused', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => JSON.parse(JSON.stringify(await core.relay(JSON.stringify({ token_hash, surface, op, args }))));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const { token } = JSON.parse((await core.command({ from: 'parf', body: 'token issue feeds reader', message_id: '1' }))!);
  const req = (path: string, init: RequestInit = {}) => { const headers = new Headers(init.headers); headers.set('host', 'localhost:7377'); headers.set('authorization', `Bearer ${token}`); return h(new Request(`http://localhost:7377${path}`, { ...init, headers })); };
  expect((await req('/feed.xml')).status).toBe(200);
  for (const op of ['search', 'get', 'add', 'status', 'vote', 'principals', 'purge']) expect((await req(`/api/${op}`, { method: 'POST', body: '{"q":"x","id":1,"text":"x"}' })).status).toBe(403);
  expect(sha256(token)).toMatch(/^[0-9a-f]{64}$/);
  await core.close();
});

test('clause 3: an upstream agent delivers to its own source and nothing else', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, nobus, () => {}, await db.open());
  await core.connectors.ensureSource('notes', 'folder', 'owner', { filescan_agent: '#filescan/notes@t', root: 'notes' });
  await core.connectors.ensureSource('work', 'folder', 'owner', { filescan_agent: '#filescan/work@t', root: 'work' });
  const change = (path: string) => JSON.stringify({ change: 'created', path, size: 10, text: `# ${path}\noolong` });
  const msg = (from: string, body: string) => ({ from, body, topic: 'filescan', message_id: 'm' + Math.random() });
  await core.inbox('folder', msg('#filescan/notes@t', change('a.md')));
  const rows = async () => (await core.store.db.query<{ source: string; source_key: string }>(`select source, source_key from items order by id`)).rows;
  expect((await rows()).map(r => r.source)).toEqual(['notes']);          // into its own source only
  expect(await core.inbox('folder', msg('#filescan/other@t', change('b.md')))).toMatch(/^error: no folder source/);
  expect((await rows()).length).toBe(1);
  // the upstream role is refused every API operation
  const up: Principal = { name: '#filescan/notes@t', user: 'owner', role: 'upstream', seesPrivate: false, mayResearch: false };
  expect(opsOf('upstream')).toEqual([]);
  for (const op of Object.keys(OPS)) expect(await core.api.call(up, op, {})).toMatchObject({ ok: false, error: 'denied' });
  expect(ROLES).toContain('upstream');
  await core.close();
});

test('M11 clause 3: upstream cross-source refusal for mail and chat inboxes', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, nobus, () => {}, await db.open());
  await core.connectors.ensureSource('mail', 'mail', 'owner', { imap_agent: '#imap/a@t', folder: 'memex' });
  await core.connectors.ensureSource('team', 'chat', 'owner', { agent: '#telegram/o@t', channel: '-100' });

  // Mail inbox refuses/ignores a stranger IMAP agent (stores nothing)
  const rawMail = 'Message-ID: <x1@ex.test>\r\nFrom: A <a@ex.test>\r\nSubject: Hi\r\n\r\nhello';
  const mailBad = await core.inbox('mail', { from: '#imap/other@t', body: rawMail, topic: 'mail', message_id: 'm1' });
  expect(mailBad).toBeNull();

  // Chat inbox refuses/ignores a stranger chat agent (stores nothing)
  const chatBad = await core.inbox('chat', { from: '#telegram/other@t', body: '[bob (TG)] hi there', topic: '-100', message_id: 'c1' });
  expect(chatBad).toBeNull();

  const count = (await core.store.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n;
  expect(count).toBe(0);
  await core.close();
});

test('clause 3: a command from an upstream agent to #memex itself is refused; a grant wins; owner replies through the ask agent still decide', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', ask_agent: '#telegram/o@t', ask_chat: '-100' }) });
  const sent: string[] = [];
  const bus: CoreBus = { send: async () => { sent.push('m'); return `m${sent.length}`; }, call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, bus, () => {}, await db.open());
  await core.connectors.ensureSource('notes', 'folder', 'owner', { filescan_agent: '#filescan/notes@t', root: 'notes' });
  await core.connectors.ensureSource('team', 'chat', 'owner', { agent: '#telegram/o', channel: '-100' });
  const cmd = (from: string, body: string, extra: Record<string, unknown> = {}) => core.command({ from, body, message_id: 'c' + Math.random(), ...extra });
  const items = async () => (await core.store.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n;
  // both local spellings of an upstream: every command refused, nothing stored
  for (const from of ['#filescan/notes@t', '#filescan/notes']) {
    for (const body of ['add hello', 'search hello', 'status', 'research a topic']) expect(await cmd(from, body)).toMatch(/^error: \w+ is not allowed for upstream/);
    expect(await cmd(from, '', { ask: 'status' })).toMatch(/not allowed for upstream/);
  }
  // the chat agent is also the ask agent: its plain messages are only ever replies (nothing runs), its status ask is refused
  for (const from of ['#telegram/o@t', '#telegram/o']) {
    for (const body of ['add hello', 'research a topic']) expect(await cmd(from, body)).toBeNull();
    expect(await cmd(from, '', { ask: 'status' })).toMatch(/not allowed for upstream/);
  }
  const chatOnly = '#slack@t';
  await core.connectors.ensureSource('slack', 'chat', 'owner', { agent: chatOnly, channel: 'C1' });
  expect(await cmd(chatOnly, 'add hello')).toMatch(/^error: add is not allowed for upstream/);
  expect(await items()).toBe(0);
  // another realm's agent of the same name is not our upstream: an ordinary agent, which needs a grant (D57)
  expect(await cmd('#filescan/notes@elsewhere.example', 'add hello')).toMatch(/^error: add needs a grant/);
  // an explicit grant with --add still wins over being an upstream
  await core.store.access.setGrant('#filescan/notes@t', 'owner', { groups: [], add: true, research: false }, 'owner');
  expect(await cmd('#filescan/notes', 'add granted')).toContain('"status":"stored"');
  // the owner's reply through the ask agent (also the chat source's upstream) still decides
  const id = JSON.parse((await cmd('parf', 'add an odd line'))!).id as number;
  await core.store.items.setRoute(id, 'unclear', { label: 'note' });
  expect(await core.askUnclear()).toBe(1);
  expect(await core.onReply({ from: '#telegram/o@t', body: '[parf (TG)] junk', re: `m${sent.length}`, message_id: 'r1' })).toEqual({ answer: `✅ #${id} → junk`, ignored: false });
  await core.close();
});

test('clause 4: "research this" from a client without the right leaves a suggestion and opens no run', async () => {
  const { store, api, admin, tokenOf } = await setup();
  const c = { ...(await tokenOf('claude-code', 'client')), seesPrivate: true };
  const runs = async () => (await store.db.query<{ n: number }>(`select count(*)::int n from research_runs`)).rows[0].n;
  const jobs = async () => (await store.db.query<{ n: number }>(`select count(*)::int n from jobs where step = 'research'`)).rows[0].n;
  const mine: any = await api.call(admin, 'add', { text: 'oolong origins' });
  expect(((await api.call(c, 'research', { id: mine.data.id })) as any).data).toMatchObject({ research: 'suggested' });
  expect(((await api.call(c, 'add', { text: 'research: oolong vs sencha', research: true })) as any).data).toMatchObject({ research: 'suggested' });
  // (a link to research is the same rule after its fetch: api.test.ts "a link to research from a caller without the right")
  expect(await runs()).toBe(0);
  expect(await jobs()).toBe(0);
  // the same request with the right queues it
  const allowed = { ...c, mayResearch: true };
  expect(((await api.call(allowed, 'research', { id: mine.data.id })) as any).data).toMatchObject({ research: 'queued' });
  expect(await jobs()).toBe(1);
  await store.close();
});

test('clause 5: the hidden-item test of M1 holds on search, feed, counts, similar, related, facets, duplicates and votes', async () => {
  const { store, api, admin } = await setup();
  const mine = (await store.items.store(item('mine', 'oolong tasting notes', { contentHash: 'same' }))).id;
  const hidden = (await store.items.store(item('theirs', 'oolong tasting notes', { contentHash: 'same', owner: 'test-hidden', source: 'hidden-src',
    extra: { enrich: { categorize: { category: 'hiddencat' } } } }))).id;
  for (const id of [mine, hidden]) await store.vectors.putChunks(id, 'toy', 'x', [{ ord: 0, text: 'oolong', vector: [1, 0, 0] }]);
  await store.db.query(`insert into related(item_id, other_id, score, how) values($1,$2,0.9,'vector'),($2,$1,0.9,'vector')`, [mine, hidden]);
  await store.votes.set('test-hidden', hidden, 'up');
  await store.items.setUserState('test-hidden', hidden, { starred: true });
  const d = async (op: string, args: Record<string, unknown> = {}) => ((await api.call(admin, op, args)) as any);
  const ids = (x: any[]) => x.map(h => h.id);
  expect(ids((await d('search', { q: 'oolong' })).data)).toEqual([mine]);                       // hybrid: keyword and vector
  expect(ids((await d('feed')).data)).toEqual([mine]);
  expect(ids((await d('feed', { order: 'important' })).data)).toEqual([mine]);
  expect(ids((await d('feed', { starred: true })).data)).toEqual([]);                          // another user's star is not mine
  expect((await d('status')).data.items).toBe(1);
  expect(ids((await d('similar', { id: mine })).data)).not.toContain(hidden);
  expect((await d('related', { id: mine })).data).toEqual([]);
  expect((await d('duplicates', { id: mine })).data).toEqual([]);
  const f = (await d('facets')).data;
  expect(JSON.stringify(f)).not.toContain('hidden-src');
  expect(JSON.stringify(f)).not.toContain('hiddencat');
  for (const op of ['get', 'original', 'runs', 'related', 'similar', 'duplicates', 'vote', 'mark', 'route', 'archive', 'purge']) {
    expect(await d(op, { id: hidden, value: 'up', starred: true, route: 'content' })).toMatchObject({ ok: false, error: 'not-found' });
  }
  // the hidden user's vote and star do not reach the admin's view of the admin's own item, and nothing leaked into theirs
  expect((await d('get', { id: mine })).data).toMatchObject({ votes: { up: 0, down: 0, mine: null }, state: { starred: false } });
  expect(await store.votes.tally('test-hidden', hidden)).toEqual({ up: 1, down: 0, mine: 'up' });
  await store.close();
});
