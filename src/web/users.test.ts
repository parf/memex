// M26 T4 tests: who is signed in, /users (tokens shown once, revoke, scope), /users/audit (paged),
// /status (readable, daily limit). A non-admin session is refused by the API's roles on each admin
// page and action, with a valid form token, and nothing changes. The relay round-trips through JSON,
// as the bus does.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { sha256 } from '../access/access';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => JSON.parse(JSON.stringify(await core.relay(JSON.stringify({ token_hash, surface, op, args }))));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const issue = async (name: string, role: string) => JSON.parse((await core.command({ from: 'parf', body: `token issue ${name} ${role}`, message_id: name }))!) as { token: string; id: string };
  const admin = await issue('boss', 'admin');
  const client = await issue('claude-code', 'client');
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const signIn = async (token: string) => {
    const r = await req('/login', { method: 'POST', body: new URLSearchParams({ token }), headers: FORM });
    expect(r.status).toBe(303);
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const get = async (path: string) => { const x = await req(path, { headers: { cookie } }); return { status: x.status, html: await x.text(), headers: x.headers }; };
    const formOf = async (path = '/status') => (await get(path)).html.match(/name=_f value="([0-9a-f]+)"/)![1];
    const post = async (path: string, fields: Record<string, string>) => {
      const x = await req(path, { method: 'POST', headers: { cookie, ...FORM }, body: new URLSearchParams({ _f: await formOf(), ...fields }) });
      return { status: x.status, html: await x.text(), headers: x.headers };
    };
    return { get, post };
  };
  return { core, admin, client, req, signIn, call: async (token: string, op: string, args: Record<string, unknown> = {}): Promise<any> => relay(sha256(token), 'api', op, args) };
}

test('help says who is asking, only the caller; principals list tokens for the admin only, never their hash', async () => {
  const { core, admin, client, call } = await setup();
  expect((await call(client.token, 'help')).data.you).toEqual({ name: 'claude-code', role: 'client', sees_private: false, may_research: false });
  expect((await call(admin.token, 'help')).data.you).toMatchObject({ name: 'boss', role: 'admin' });
  expect(await call(client.token, 'principals')).toMatchObject({ ok: false, error: 'denied' });
  const list = (await call(admin.token, 'principals')).data as any[];
  expect(list.find(p => p.name === 'claude-code').token_list).toEqual([expect.objectContaining({ id: client.id, label: '' })]);
  const raw = JSON.stringify(list);
  for (const t of [admin, client]) { expect(raw).not.toContain(t.token); expect(raw).not.toContain(sha256(t.token)); }
  expect(raw).not.toContain('"hash"');
  await core.close();
});

test('audit pages back by id; status has arrivals and cost per item for the admin only', async () => {
  const { core, admin, client, call } = await setup();
  for (let i = 0; i < 7; i++) await call(admin.token, 'limit', { usd: i + 1 });
  const first = (await call(admin.token, 'audit', { limit: 5 })).data as any[];
  expect(first.length).toBe(5);
  const next = (await call(admin.token, 'audit', { limit: 5, before: first[4].id })).data as any[];
  expect(next[0].id).toBeLessThan(first[4].id);
  expect([...first, ...next].map(x => x.id)).toEqual([...new Set([...first, ...next].map(x => x.id))]);
  await call(admin.token, 'add', { text: 'genmaicha notes' });
  const st = (await call(admin.token, 'status')).data;
  expect(st.arrivals).toEqual([expect.objectContaining({ source: 'note', items: 1 })]);
  expect(st.cost_per_item_usd).toBe(0);
  const cst = (await call(client.token, 'status')).data;
  expect(cst.arrivals).toBeUndefined();
  expect(cst.sources).toBeUndefined();
  await core.close();
});

test('the admin: signed in as, /me, /users issue shown once, revoke, scope; /users/audit paged; /status readable with the limit', async () => {
  const { core, admin, client, signIn, call } = await setup();
  const a = await signIn(admin.token);
  const feed = await a.get('/');
  expect(feed.html).toContain('<details class="memex-user-menu">');
  expect(feed.html).toContain('<span>boss</span>');
  expect(feed.html).toContain('<span class="dropdown-header">admin</span>');
  expect(feed.html).toContain('href="/users"');
  expect(feed.html).toContain('action="/logout"');
  expect((await a.get('/me')).html).toContain('>purge<');
  // a role read at sign-in is refreshed when /me opens
  const c = await signIn(client.token);
  await core.store.access.upsertPrincipal({ name: 'claude-code', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  expect((await c.get('/')).html).toContain('<span class="dropdown-header">client</span>');
  await c.get('/me');
  expect((await c.get('/')).html).toContain('<span class="dropdown-header">admin</span>');
  await core.store.access.upsertPrincipal({ name: 'claude-code', user_name: 'owner', role: 'client', sees_private: false, may_research: false });

  const users = await a.get('/users');
  expect(users.status).toBe(200);
  expect(users.html).toContain('claude-code');
  expect(users.html).toContain(client.id);
  // issue: the token is on the answer page itself, not a redirect, not stored for later
  const issued = await a.post('/users', { action: 'issue', name: 'laptop-<b>', role: 'client', label: 'x' });
  expect(issued.status).toBe(400);                                   // the API refuses the name; nothing issued
  const ok = await a.post('/users', { action: 'issue', name: 'laptop', role: 'client', label: 'my <laptop>' });
  expect(ok.status).toBe(200);
  expect(ok.headers.get('cache-control')).toBe('no-store');
  const token = ok.html.match(/mmx_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}/)![0];
  expect((await call(token, 'help')).ok).toBe(true);
  const again = await a.get('/users');
  expect(again.html).not.toContain(token);
  expect(again.html).toContain('my &lt;laptop&gt;');
  expect((await a.get('/users/audit')).html).not.toContain(token);
  // scope, then revoke
  expect((await a.post('/users', { action: 'scope', name: 'laptop', sees_private: 'yes' })).status).toBe(303);
  expect((await call(token, 'help')).data.you.sees_private).toBe(true);
  const id = token.split('_')[1];
  expect((await a.post('/users', { action: 'revoke', id })).status).toBe(303);
  expect((await call(token, 'help')).ok).toBe(false);

  // audit, paged by 50
  for (let i = 0; i < 52; i++) await call(admin.token, 'limit', { usd: 5 });
  const audit = await a.get('/users/audit');
  expect(audit.html.match(/>limit</g)!.length).toBe(50);           // the newest 50
  const older = audit.html.match(/\/users\/audit\?before=(\d+)/)!;
  const page2 = await a.get(older[0]);
  expect(page2.status).toBe(200);
  for (const op of ['>scope<', '>token<']) expect(page2.html).toContain(op);

  // status: readable sections and the limit
  await call(admin.token, 'add', { text: 'sencha notes' });
  const st = await a.get('/status');
  for (const s of ['Arrivals and spending', 'external models allowed', 'Last backup check', 'Daily spending limit']) expect(st.html).toContain(s);
  expect(st.html).not.toContain('Parked jobs');
  expect(st.html).not.toContain('memex-pre');
  expect((await a.post('/status', { action: 'limit', usd: '2.5' })).status).toBe(303);
  expect((await core.budget.state()).daily_limit_usd).toBe(2.5);
  await core.close();
});

test('/users puts the two spellings of one local identity together and marks them; another realm is an ordinary row; nothing is merged', async () => {
  const { core } = await setup();
  const { groupSpellings, usersView } = await import('./admin');
  const { LocalNames } = await import('../bus/names');
  for (const [name, role] of [['#claude/x@example', 'agent'], ['#aaa', 'agent'], ['#claude/x', 'admin'], ['#claude/x@elsewhere.example', 'agent'], ['#other@example', 'agent']] as const)
    await core.store.access.upsertPrincipal({ name, user_name: 'owner', role, sees_private: false, may_research: false });
  const list = await core.store.access.principals();
  const order = (realm: string) => groupSpellings(list, new LocalNames(realm)).map(x => `${x.row.name}${x.pair ? ' *' : ''}`);
  expect(order('example')).toEqual(['#aaa', '#claude/x *', '#claude/x@example *', '#claude/x@elsewhere.example', '#other@example', 'boss', 'claude-code']);
  // with the realm unknown nothing is paired: a bare name never equals a qualified one
  expect(order('').filter(x => x.endsWith('*'))).toEqual([]);
  expect(usersView(list, () => 'f', new LocalNames('example')).match(/same local identity, two spellings/g)!.length).toBe(2);
  expect((await core.store.access.principals()).length).toBe(7);
  await core.close();
});

test('the web endpoint marks pairs by the local realm it was started with', async () => {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => JSON.parse(JSON.stringify(await core.relay(JSON.stringify({ token_hash, surface, op, args }))));
  for (const name of ['#claude/x', '#claude/x@t', '#claude/x@elsewhere.example'])
    await core.store.access.upsertPrincipal({ name, user_name: 'owner', role: 'agent', sees_private: false, may_research: false });
  const { token } = JSON.parse((await core.command({ from: 'parf', body: 'token issue root admin', message_id: 'r' }))!);
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay, false, 't').handle });
  const req = (path: string, init: RequestInit = {}) => { const headers = new Headers(init.headers); headers.set('host', 'localhost:7377'); return h(new Request(`http://localhost:7377${path}`, { ...init, headers })); };
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token }), headers: FORM });
  const html = await (await req('/users', { headers: { cookie: login.headers.get('set-cookie')!.split(';')[0] } })).text();
  expect(html.match(/same local identity, two spellings/g)!.length).toBe(2);
  const foreign = html.slice(html.indexOf('#claude/x@elsewhere.example'), html.indexOf('</tr>', html.indexOf('#claude/x@elsewhere.example')));
  expect(foreign).not.toContain('two spellings');
  await core.close();
});

test('a client session is refused on every admin page and action by the API, with a valid form token, and nothing changes', async () => {
  const { core, client, signIn } = await setup();
  const c = await signIn(client.token);
  const feed = await c.get('/');
  expect(feed.html).toContain('<details class="memex-user-menu">');
  expect(feed.html).toContain('<span>claude-code</span>');
  expect(feed.html).toContain('<span class="dropdown-header">client</span>');
  expect(feed.html).not.toContain('href="/users"');
  expect(feed.html).not.toContain('href="/confirm"');
  for (const p of ['/users', '/users/audit', '/users/audit?before=10']) {
    const r = await c.get(p);
    expect(r.status).toBe(403);
    expect(r.html).toContain('data-mmx-error-page');
    expect(r.html).toContain('Access denied');
  }
  const st = await c.get('/status');
  expect(st.status).toBe(200);
  expect(st.html).not.toContain('Daily spending limit');
  const grants = async () => JSON.stringify((await core.store.access.principals()).map(p => [p.name, p.role, p.sees_private, p.may_research, p.token_list.map(t => t.id)]));
  const before = { principals: await grants(), limit: (await core.budget.state()).daily_limit_usd };
  for (const [path, fields, op] of [
    ['/users', { action: 'issue', name: 'sneaky', role: 'admin' }, 'token'],
    ['/users', { action: 'revoke', id: client.id }, 'token'],
    ['/users', { action: 'scope', name: 'claude-code', sees_private: 'yes' }, 'scope'],
    ['/status', { action: 'limit', usd: '999' }, 'limit'],
  ] as const) {
    const r = await c.post(path, fields);
    expect(r.status).toBe(403);
    expect(r.html).toContain('data-mmx-error-page');              // the API's refusal, not an expired form
    expect(r.html).toContain('Access denied');
  }
  expect(await grants()).toBe(before.principals);
  expect((await core.budget.state()).daily_limit_usd).toBe(before.limit);
  await core.close();
});

test('legacy mx_ token logs in on the web and works over HTTP; revoked mx_ and mmx_ tokens are refused', async () => {
  const { core, req, signIn } = await setup();
  const legacyId = '11223344';
  const legacy = `mx_${legacyId}_${'X'.repeat(32)}`;
  await core.store.access.upsertPrincipal({ name: 'old-web', user_name: 'owner', role: 'client', sees_private: false, may_research: false });
  await core.store.access.addToken(legacyId, sha256(legacy), 'old-web', 'old');

  // Legacy mx_ token works on web /login and over HTTP /api/status
  const sess = await signIn(legacy);
  expect((await sess.get('/')).status).toBe(200);
  const httpOk = await req('/api/status', { method: 'POST', headers: { authorization: `Bearer ${legacy}`, 'content-type': 'application/json' }, body: '{}' });
  expect(httpOk.status).toBe(200);

  // Revoke legacy mx_ token -> refused on both /login and HTTP /api/status
  await core.store.access.revoke(legacyId);
  const loginRevoked = await req('/login', { method: 'POST', body: new URLSearchParams({ token: legacy }), headers: FORM });
  expect(loginRevoked.status).toBe(401);
  const httpRevoked = await req('/api/status', { method: 'POST', headers: { authorization: `Bearer ${legacy}`, 'content-type': 'application/json' }, body: '{}' });
  expect(httpRevoked.status).toBe(401);

  await core.close();
});
