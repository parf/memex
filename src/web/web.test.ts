// Web tests (M15, M16 syndication, M12 local endpoint): host and origin checks, tokens in headers only,
// the feed token opens nothing else, sessions with one-time form tokens, inert item text.
// The gateway relays to a real core (fake bus, in-memory database).
import { test, expect } from 'bun:test';
import { Store } from '../storage/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await Store.open(':memory:'));
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const client = JSON.parse((await core.command({ from: 'parf', body: 'token issue claude-code client', message_id: '2' }))!).token as string;
  const reader = JSON.parse((await core.command({ from: 'parf', body: 'token issue feeds reader', message_id: '3' }))!).token as string;
  const req = (path: string, init: RequestInit & { token?: string; host?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', init.host ?? 'localhost:7377');
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  return { core, req, admin, client, reader };
}

test('host and origin are checked; health needs no token', async () => {
  const { core, req, admin } = await setup();
  expect((await req('/health')).status).toBe(200);
  expect((await req('/health', { host: 'evil.example' })).status).toBe(421);
  expect((await req('/api/status', { method: 'POST', token: admin, headers: { origin: 'https://evil.example' } })).status).toBe(421);
  expect((await req('/api/status', { method: 'POST', token: admin, headers: { origin: 'http://localhost:7377' } })).status).toBe(200);
  await core.close();
});

test('API: a token in the header, statuses for refusals; an MCP client cannot reach admin operations', async () => {
  const { core, req, client, admin } = await setup();
  expect((await req('/api/add', { method: 'POST', body: '{"text":"x"}' })).status).toBe(401);
  expect((await req('/api/add', { method: 'GET', token: client })).status).toBe(405);
  const add = await req('/api/add', { method: 'POST', token: client, body: JSON.stringify({ text: 'kombucha notes' }), headers: { 'x-memex-surface': 'mcp' } });
  expect(add.status).toBe(200);
  const id = (await add.json()).data.id;
  const it = await core.store.items.internal(id);
  expect(it).toBeTruthy();
  expect((await req('/api/purge', { method: 'POST', token: client, body: JSON.stringify({ id }) })).status).toBe(403);
  expect((await req('/api/get', { method: 'POST', token: admin, body: JSON.stringify({ id: 999 }) })).status).toBe(404);
  expect((await req('/api/get', { method: 'POST', token: admin, body: '[1]' })).status).toBe(400);
  await core.close();
});

test('syndication: the feed token reads the feed (after its scope allows) and opens nothing else; never in the address', async () => {
  const { core, req, reader } = await setup();
  await core.command({ from: 'parf', body: 'add matcha & <b>sencha</b> notes', message_id: '9' });
  const none = await req('/feed.xml');
  expect(none.status).toBe(401);
  expect(none.headers.get('www-authenticate')).toContain('Basic');
  expect((await req(`/feed.xml?token=${reader}`)).status).toBe(401);
  const basic = { authorization: 'Basic ' + btoa('me:' + reader) };
  const empty = await (await req('/feed.xml', { headers: basic })).text();
  expect(empty).not.toContain('<item>');
  await core.command({ from: 'parf', body: 'scope feeds private', message_id: '10' });
  const xml = await (await req('/feed.xml', { headers: basic })).text();
  expect(xml).toContain('<item><title>matcha &amp; &lt;b&gt;sencha&lt;/b&gt; notes</title>');
  expect(xml).toContain('http://localhost:7377/item/');
  expect((await req('/api/search', { method: 'POST', token: reader, body: '{"q":"matcha"}' })).status).toBe(403);
  await core.close();
});

test('web: sign in with a token; screens show inert text; every write needs a fresh one-time form token', async () => {
  const { core, req, admin } = await setup();
  expect((await req('/')).headers.get('location')).toBe('/login');
  const bad = new URLSearchParams({ token: 'mx_00000000_' + 'A'.repeat(30) });
  expect((await req('/login', { method: 'POST', body: bad, headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(401);
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  expect(login.status).toBe(303);
  const ck = login.headers.get('set-cookie')!;
  expect(ck).toContain('HttpOnly');
  expect(ck).toContain('SameSite=Strict');
  const cookie = { cookie: ck.split(';')[0] };
  const addPage = await (await req('/add', { headers: cookie })).text();
  const f = addPage.match(/name=_f value="([0-9a-f]+)"/)![1];
  const post = (form: string) => req('/add', { method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f: form, text: '<script>alert(1)</script> hojicha' }) });
  expect((await post('nope')).status).toBe(403);
  const ok = await post(f);
  expect(ok.status).toBe(303);
  expect((await post(f)).status).toBe(403);   // used once
  const feed = await req('/', { headers: cookie });
  expect(feed.headers.get('content-security-policy')).toContain("default-src 'none'");
  const html = await feed.text();
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; hojicha');
  expect(html).not.toContain('<script>');
  const item = await (await req(ok.headers.get('location')!, { headers: cookie })).text();
  expect(item).toContain('hojicha');
  for (const p of ['/confirm', '/sources', '/status', '/search?q=hojicha']) expect((await req(p, { headers: cookie })).status).toBe(200);
  await core.close();
});

test('pages keep the Origin on their own forms: referrer policy same-origin (no-referrer made browsers send Origin: null)', async () => {
  const { SECURITY_HEADERS } = await import('./gateway');
  expect(SECURITY_HEADERS['referrer-policy']).toBe('same-origin');
});

test('Origin null is refused unless the browser says the request is same-origin', async () => {
  const { hostAllowed } = await import('./gateway');
  const r = (h: Record<string, string>) => new Request('http://localhost:7377/login', { method: 'POST', headers: { host: 'localhost:7377', ...h } });
  expect(hostAllowed(r({ origin: 'null' }), ['localhost'])).toBe(false);
  expect(hostAllowed(r({ origin: 'null', 'sec-fetch-site': 'same-origin' }), ['localhost'])).toBe(true);
  expect(hostAllowed(r({ origin: 'null', 'sec-fetch-site': 'cross-site' }), ['localhost'])).toBe(false);
  expect(hostAllowed(r({ origin: 'http://evil.example' }), ['localhost'])).toBe(false);
});

test('runs op and web pages show the sum of a run\'s research and fetch usage entries', async () => {
  const { core, req, admin } = await setup();
  const { ingest } = await import('../ingest/ingest');
  const add = await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'research: oolong' }) });
  expect(add.status).toBe(200);
  const reqId = (await add.json()).data.id as number;
  const runId = await core.store.runs.start(reqId, 'parf', 'manual', 'oolong', 'link');
  await core.store.usage.record({ purpose: 'research-link', model: 'm', cost: 0.0007, itemId: reqId });
  await core.store.usage.record({ purpose: 'fetch', model: null, cost: 0.0004, itemId: reqId });
  await core.store.usage.record({ purpose: 'triage', model: 'm', cost: 0.005, itemId: reqId });
  const rep = await ingest(core.store, {
    kind: 'report', source: 'research', sourceKey: `run:${runId}:report`, title: 'Research: oolong', text: 'findings',
    original: new TextEncoder().encode('findings'), parentId: reqId, extra: { mode: 'link' },
  }, { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 });
  await core.store.runs.finish(runId, 'done', rep.id!, []);

  const runsRes = await req('/api/runs', { method: 'POST', token: admin, body: JSON.stringify({ id: reqId }) });
  expect(runsRes.status).toBe(200);
  const runs = (await runsRes.json()).data;
  expect(runs).toHaveLength(1);
  expect(runs[0].cost_usd).toBeCloseTo(0.0011, 6);

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const reqHtml = await (await req(`/item/${reqId}`, { headers: cookie })).text();
  expect(reqHtml).toContain(`run ${runId}: done, 0.0011 USD — <a href="/item/${rep.id}">report</a>`);
  const repHtml = await (await req(`/item/${rep.id}`, { headers: cookie })).text();
  expect(repHtml).toContain('cost: 0.0011 USD');
  await core.close();
});

test('local Tabler assets are served with exact content types and security headers; unknown assets 404', async () => {
  const { core, req } = await setup();
  const css = await req('/assets/tabler.min.css');
  expect(css.status).toBe(200);
  expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
  expect(css.headers.get('x-content-type-options')).toBe('nosniff');
  expect(css.headers.get('x-frame-options')).toBe('DENY');
  expect(css.headers.get('referrer-policy')).toBe('same-origin');
  expect((await css.text()).length).toBeGreaterThan(10000);

  const js = await req('/assets/tabler.min.js');
  expect(js.status).toBe(200);
  expect(js.headers.get('content-type')).toBe('application/javascript; charset=utf-8');

  const custom = await req('/assets/memex.css');
  expect(custom.status).toBe(200);
  expect(custom.headers.get('content-type')).toBe('text/css; charset=utf-8');

  expect((await req('/assets/missing.css')).status).toBe(404);
  expect((await req('/assets/..%2Fpackage.json')).status).toBe(404);
  expect((await req('/assets/../package.json')).status).toBe(303);
  expect((await req('/assets/tabler.min.css', { method: 'POST' })).status).toBe(405);
  expect((await req('/assets/tabler.min.css', { host: 'evil.example' })).status).toBe(421);
  await core.close();
});

test('no web screen references an external host, CSP forbids inline style/script, and /original stays sandboxed', async () => {
  const { core, req, admin } = await setup();
  const add = await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'sencha notes' }) });
  const itemId = (await add.json()).data.id as number;
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const screens = ['/login', '/', '/search', '/search?q=sencha', `/item/${itemId}`, '/add', '/confirm', '/sources', '/status'];
  for (const p of screens) {
    const res = await req(p, { headers: p === '/login' ? {} : cookie });
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    const html = await res.text();
    expect(html).toContain('/assets/tabler.min.css');
    // No external host references in href, src, or CSS url()
    expect(html).not.toMatch(/(?:href|src)=["']?(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(["']?(?:https?:)?\/\//i);
  }

  const orig = await req(`/item/${itemId}/original`, { headers: cookie });
  expect(orig.status).toBe(200);
  expect(orig.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(orig.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  await core.close();
});
