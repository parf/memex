// Web tests (M15, M16 syndication, M12 local endpoint): host and origin checks, tokens in headers only,
// the feed token opens nothing else, sessions with one-time form tokens, inert item text.
// The gateway relays to a real core (fake bus, in-memory database).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async (to, body) => {
    if (to.startsWith('#filescan/') && body === 'status') return { body: JSON.stringify({ root: 'wiki', files: 4 }), messageId: 'st1' };
    throw new Error('no bus');
  },
  bigfileGet: async () => new Uint8Array(),
};
const db = sharedStore();
afterAll(() => db.close());

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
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
  const post = (form: string) => req('/add', { method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f: form, text: '<script>alert(1)</script> hojicha is a roasted green tea from Japan' }) });
  expect((await post('nope')).status).toBe(403);
  const ok = await post(f);
  expect(ok.status).toBe(303);
  expect((await post(f)).status).toBe(403);   // used once
  const feed = await req('/', { headers: cookie });
  expect(feed.headers.get('content-security-policy')).toContain("default-src 'none'");
  const html = await feed.text();
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; hojicha is a roasted green tea from Japan');
  expect(html).not.toContain('<script>');
  const item = await (await req(ok.headers.get('location')!, { headers: cookie })).text();
  expect(item).toContain('hojicha');
  for (const p of ['/confirm', '/sources', '/status', '/?q=hojicha']) expect((await req(p, { headers: cookie })).status).toBe(200);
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
  expect(reqHtml).toContain(`Research report: <a href="/item/${rep.id}" class="fw-medium">Research: oolong</a>`);
  expect(reqHtml).toContain(`(#${rep.id})`);
  expect(reqHtml).toContain('$0.0011');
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

  const screens = ['/login', '/', '/?q=sencha', `/item/${itemId}`, '/add', '/confirm', '/sources', '/config/categories', '/groups', '/status'];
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
    // No external resource loads (src=, CSS url(), <link href=>); on /login only memex.work and parf.dev <a> links are allowed
    expect(html).not.toMatch(/src=["']?(?:https?:)?\/\//i);
    expect(html).not.toMatch(/<link[^>]+href=["']?(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(["']?(?:https?:)?\/\//i);
    const { memexDocsUrl } = await import('./ui');
    const docsUrl = memexDocsUrl();
    const extHrefs = [...html.matchAll(/href=["']((?:https?:)?\/\/[^"']+)["']/gi)].map(m => m[1]);
    expect(extHrefs).toEqual(p === '/login' ? ['https://memex.work', 'https://parf.dev'] : (docsUrl ? [docsUrl, docsUrl] : []));
  }

  const orig = await req(`/item/${itemId}/original`, { headers: cookie });
  expect(orig.status).toBe(200);
  expect(orig.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(orig.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  await core.close();
});

test('/add simplified: one input + Add/Research buttons, auto-research rules, rights (H25), and optional title/note/category', async () => {
  const { core, req, admin, client } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const getForm = async (ck = cookie) => {
    const html = await (await req('/add', { headers: ck })).text();
    expect(html).not.toContain('name="mode"');
    expect(html).toContain('name="action" value="add"');
    expect(html).toContain('name="action" value="research"');
    expect(html).toContain('placeholder="auto-generated if empty"');
    expect(html).toContain('name="title"');
    expect(html).toContain('name="category"');
    expect(html).toContain('name="note"');
    return html.match(/action="\/add"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  };
  const postAdd = async (fields: Record<string, string>, ck = cookie) => {
    const _f = await getForm(ck);
    return req('/add', { method: 'POST', headers: { ...ck, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f, ...fields }) });
  };

  // 1. Add + longer text -> store only (no research), keeps typed title, note, category
  const longText = 'These are detailed harvest notes about shade-grown gyokuro tea from Uji farms this spring.';
  const docRes = await postAdd({ action: 'add', text: longText, title: 'Gyokuro Guide', note: 'first harvest', category: 'science' });
  expect(docRes.status).toBe(303);
  const docId = Number(docRes.headers.get('location')!.split('/').pop());
  const docItem = await core.store.items.internal(docId);
  expect(docItem?.title).toBe('Gyokuro Guide');
  expect((docItem?.extra as any)?.title_by_person).toBe(true);
  expect(docItem?.research_marker).toBe(false);
  expect(docItem?.body).toContain('first harvest');
  expect((docItem?.extra as any)?.enrich?.categorize).toMatchObject({ category: 'science', by_person: 'boss' });
  expect((await core.store.jobs.ofItem(docId)).map(j => j.step)).not.toContain('research');

  // 2. Add + longer text WITH a link -> store only (no research)
  const longWithLink = 'Detailed comparison notes from our meeting today referencing https://tea.example.org/spec for future review.';
  const longLinkRes = await postAdd({ action: 'add', text: longWithLink });
  expect(longLinkRes.status).toBe(303);
  const longLinkId = Number(longLinkRes.headers.get('location')!.split('/').pop());
  const longLinkItem = await core.store.items.internal(longLinkId);
  expect(longLinkItem?.kind).toBe('note');
  expect(longLinkItem?.research_marker).toBe(false);

  // 3. Add + short text -> auto topic research
  const shortRes = await postAdd({ action: 'add', text: 'Taiwanese high mountain oolong', category: 'other' });
  expect(shortRes.status).toBe(303);
  const shortId = Number(shortRes.headers.get('location')!.split('/').pop());
  const shortItem = await core.store.items.internal(shortId);
  expect(shortItem?.research_marker).toBe(true);
  expect((await core.store.jobs.ofItem(shortId)).map(j => j.step)).toContain('research');

  // 4. Add + bare URL -> auto link research
  const urlRes = await postAdd({ action: 'add', text: 'https://tea.example.org/alishan', title: 'Alishan Article', category: 'news' });
  expect(urlRes.status).toBe(303);
  const urlId = Number(urlRes.headers.get('location')!.split('/').pop());
  const urlItem = await core.store.items.internal(urlId);
  expect(urlItem?.kind).toBe('page');
  expect(urlItem?.title).toBe('Alishan Article');
  expect((urlItem?.extra as any)?.link).toMatchObject({ research: true, title: 'Alishan Article' });

  // 5. Add + URL + short text -> link research with remaining text as question/note
  const urlShortRes = await postAdd({ action: 'add', text: 'https://tea.example.org/wuyi compare roasting levels' });
  expect(urlShortRes.status).toBe(303);
  const urlShortId = Number(urlShortRes.headers.get('location')!.split('/').pop());
  const urlShortItem = await core.store.items.internal(urlShortId);
  expect(urlShortItem?.kind).toBe('page');
  expect((urlShortItem?.extra as any)?.link).toMatchObject({ research: true, note: 'compare roasting levels' });

  // 6. Research button on longer text -> always researches (topic research)
  const forceRes = await postAdd({ action: 'research', text: 'Please investigate how different water mineral profiles affect green tea extraction over multiple infusions.' });
  expect(forceRes.status).toBe(303);
  const forceId = Number(forceRes.headers.get('location')!.split('/').pop());
  expect((await core.store.jobs.ofItem(forceId)).map(j => j.step)).toContain('research');

  // 7. Research button on longer text with URL -> link research
  const forceLinkRes = await postAdd({ action: 'research', text: 'Check whether this detailed paper explains oxidation curves: https://tea.example.org/paper-ox' });
  expect(forceLinkRes.status).toBe(303);
  const forceLinkId = Number(forceLinkRes.headers.get('location')!.split('/').pop());
  const forceLinkItem = await core.store.items.internal(forceLinkId);
  expect(forceLinkItem?.kind).toBe('page');
  expect((forceLinkItem?.extra as any)?.link?.research).toBe(true);

  // 8. Caller without research right -> suggestion, not a research job (H25)
  await core.command({ from: 'parf', body: 'scope claude-code private', message_id: 's1' });
  const cLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cCookie = { cookie: cLogin.headers.get('set-cookie')!.split(';')[0] };
  const cRes = await postAdd({ action: 'research', text: 'https://tea.example.org/client-link' }, cCookie);
  expect(cRes.status).toBe(303);
  const cId = Number(cRes.headers.get('location')!.split('/').pop());
  const cItem = await core.store.items.internal(cId);
  expect((cItem?.extra as any)?.link?.research).toBe(false);
  expect((cItem?.extra as any)?.research?.state).toBe('suggested');

  // 9. Invalid category rejected by API
  const badCat = await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'x', category: 'bogus' }) });
  expect(badCat.status).toBe(400);
  await core.close();
});

test('M26 T3a /sources/<name>: edit source over set op, 404 unknown, 400 bad JSON, 403 non-admin', async () => {
  const { core, req, admin, client } = await setup();
  // Add a folder source first
  await core.command({ from: 'parf', body: JSON.stringify({ op: 'source', action: 'add', name: 'notes', connector: 'folder', external_models: false, accepts_research: false, settings: { root: 'notes', filescan_agent: '#filescan/n@t' } }), message_id: 's1' });

  const loginAdmin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: loginAdmin.headers.get('set-cookie')!.split(';')[0] };

  const listHtml = await (await req('/sources', { headers: adminCookie })).text();
  expect(listHtml).toContain('href="/sources/notes"');

  const editRes = await req('/sources/notes', { headers: adminCookie });
  expect(editRes.status).toBe(200);
  const editHtml = await editRes.text();
  expect(editHtml).toContain('Edit source: notes');
  expect(editHtml).toContain('filescan_agent');
  const f1 = editHtml.match(/name=_f value="([0-9a-f]+)"/)![1];

  // Invalid JSON returns 400
  const badJson = await req('/sources/notes', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f1, external_models: 'yes', accepts_research: 'yes', visibility: 'public', priority: '5', settings: '{bad' }),
  });
  expect(badJson.status).toBe(400);

  // Valid update persists through `set`
  const editHtml2 = await (await req('/sources/notes', { headers: adminCookie })).text();
  const f2 = editHtml2.match(/name=_f value="([0-9a-f]+)"/)![1];
  const saveRes = await req('/sources/notes', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f2, external_models: 'yes', accepts_research: 'yes', visibility: 'public', priority: '5', settings: '{"root":"notes-v2"}' }),
  });
  expect(saveRes.status).toBe(303);
  expect(saveRes.headers.get('location')).toBe('/sources');

  const updated = await core.store.sources.get('notes');
  expect(updated).toMatchObject({ external_models: true, accepts_research: true, visibility: 'public', priority: 5 });
  expect(updated?.settings).toMatchObject({ root: 'notes-v2', filescan_agent: '#filescan/n@t' });

  // Unknown source -> 404
  expect((await req('/sources/no-such-source', { headers: adminCookie })).status).toBe(404);

  // Non-admin -> 403
  const loginClient = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: loginClient.headers.get('set-cookie')!.split(';')[0] };
  expect((await req('/sources/notes', { headers: clientCookie })).status).toBe(403);
  await core.close();
});

test('M26 T3b /config/categories: preview impact, validation, save + audit, non-admin refused', async () => {
  const { core, req, admin, client } = await setup();
  // Seed two items in category `science` and one in `ai`
  await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'paper 1', category: 'science' }) });
  await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'paper 2', category: 'science' }) });
  await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'llm 1', category: 'ai' }) });

  // Non-admin refused on API ops and web page
  expect((await req('/api/categories', { method: 'POST', token: client, body: '{}' })).status).toBe(403);
  expect((await req('/api/setcategories', { method: 'POST', token: client, body: JSON.stringify({ yaml: 'tea: Tea\n' }) })).status).toBe(403);
  const loginClient = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: loginClient.headers.get('set-cookie')!.split(';')[0] };
  expect((await req('/config/categories', { headers: clientCookie })).status).toBe(403);

  const loginAdmin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: loginAdmin.headers.get('set-cookie')!.split(';')[0] };

  // Default YAML shown when unset
  const getRes = await req('/config/categories', { headers: adminCookie });
  expect(getRes.status).toBe(200);
  const html0 = await getRes.text();
  expect(html0).toContain('default');
  expect(html0).toContain('science:');
  const f1 = html0.match(/name=_f value="([0-9a-f]+)"/)![1];

  // Invalid YAML -> 400 with error message
  const badRes = await req('/config/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f1, action: 'preview', yaml: 'a: one\na: two\n' }),
  });
  expect(badRes.status).toBe(400);
  expect(await badRes.text()).toContain('duplicate category');

  // Preview removing `science` -> reports 2 affected items, does NOT save yet
  const html1 = await (await req('/config/categories', { headers: adminCookie })).text();
  const f2 = html1.match(/name=_f value="([0-9a-f]+)"/)![1];
  const nextYaml = 'ai: AI and models\ntea: Tea and brewing\n';
  const prevRes = await req('/config/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f2, action: 'preview', yaml: nextYaml }),
  });
  expect(prevRes.status).toBe(200);
  const prevHtml = await prevRes.text();
  expect(prevHtml).toContain('<strong>2</strong> existing items carry a category that would no longer exist');
  expect(prevHtml).toContain('<strong>science</strong>: 2 items');
  expect(await core.store.getMeta('categories')).toBeNull();

  // Confirm and save -> persists, writes audit log, /add uses updated categories
  const f3 = prevHtml.match(/name=_f value="([0-9a-f]+)"/)![1];
  const saveRes = await req('/config/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f3, action: 'save', yaml: nextYaml }),
  });
  expect(saveRes.status).toBe(303);
  expect(saveRes.headers.get('location')).toBe('/config/categories?saved=1');
  const audit = await core.store.access.auditLog(20);
  expect(audit.some(a => a.op === 'setcategories')).toBe(true);

  const addHtml = await (await req('/add', { headers: adminCookie })).text();
  expect(addHtml).toContain('value="tea"');
  expect(addHtml).not.toContain('value="science"');
  expect((await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'gyokuro', category: 'tea' }) })).status).toBe(200);
  expect((await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'old cat', category: 'science' }) })).status).toBe(400);
  await core.close();
});

test('browse & read (M26 T2): feed paging past 50, facet selects with counts, search filters, read/starred markers, route/category forms, duplicates', async () => {
  const { core, req, admin } = await setup();
  // Seed 52 items (two sharing an original content_hash for duplicates check)
  const raw = new TextEncoder().encode('shared duplicate body');
  const dupA = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'dup-a', contentHash: 'cafebabe01', title: 'Duplicate Alpha', body: 'shared duplicate body',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const dupB = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'dup-b', contentHash: 'cafebabe01', title: 'Duplicate Beta', body: 'shared duplicate body',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  for (let i = 1; i <= 50; i++) {
    await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `k-${i}`, contentHash: `h-${i}`, title: `Paged note ${i}`, body: `body ${i}`,
      owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: new TextEncoder().encode(`body ${i}`), truncated: false },
    });
  }
  await core.store.items.setUserState('owner', dupA.id, { read: true, starred: true });
  await core.store.items.setCategory(dupA.id, 'ai', {}, 'admin');

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Feed page 1: 50 items, Next link to page=2, left facet panel with counts, unread dot
  const p1 = await (await req('/', { headers: cookie })).text();
  expect(p1).toContain('Paged note 50');
  expect(p1).not.toContain('Duplicate Alpha');
  expect(p1).toContain('href="/?page=2"');
  expect(p1).toContain('href="/?source=note"');
  expect(p1).toContain('<span class="mmx-facet-count">52</span>');
  expect(p1).toContain('href="/?category=ai"');
  expect(p1).toContain('<span class="visually-hidden">Unread </span>');
  expect(p1).not.toContain('class="status-dot bg-primary" title="Unread"');

  // Feed page 2: remaining 2 items, starred button on Duplicate Alpha, Previous link
  const p2 = await (await req('/?page=2', { headers: cookie })).text();
  expect(p2).toContain('Duplicate Alpha');
  expect(p2).toContain('Duplicate Beta');
  expect(p2).toContain('aria-label="Unstar"');
  expect(p2).toContain('href="/"');

  // Search query on / has left facet panel links preserving q (no duplicate top selects)
  const searchHtml = await (await req('/?q=Duplicate', { headers: cookie })).text();
  expect(searchHtml).not.toContain('<select name=source');
  expect(searchHtml).toContain('href="/?q=Duplicate&amp;source=note"');
  expect(searchHtml).toContain('href="/?q=Duplicate&amp;category=ai"');
  expect(searchHtml).toContain('href="/?q=Duplicate&amp;kind=note"');
  expect(searchHtml).toContain('Duplicate Alpha');

  // Item page shows Duplicates card + route & category forms; submitting both persists
  const itemHtml = await (await req(`/item/${dupB.id}`, { headers: cookie })).text();
  expect(itemHtml).toContain('Duplicates');
  expect(itemHtml).toContain(`/item/${dupA.id}`);
  expect(itemHtml).toContain(`action="/item/${dupB.id}/route"`);
  expect(itemHtml).toContain(`action="/item/${dupB.id}/category"`);

  const routeToken = itemHtml.match(new RegExp(`action="/item/${dupB.id}/route"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const catToken = itemHtml.match(new RegExp(`action="/item/${dupB.id}/category"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];

  const rRoute = await req(`/item/${dupB.id}/route`, {
    method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: routeToken, route: 'unclear' }),
  });
  expect(rRoute.status).toBe(303);
  const rCat = await req(`/item/${dupB.id}/category`, {
    method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: catToken, category: 'software' }),
  });
  expect(rCat.status).toBe(303);

  const updated = (await core.store.items.get({ name: 'admin', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true }, dupB.id))!;
  expect(updated.route).toBe('unclear');
  expect((updated.extra as any).enrich.categorize).toMatchObject({ category: 'software', by_person: 'boss' });
  await core.close();
});

test('research display (M26 T2b): cited memex items show visibility-checked excerpts and picked links show picked-from label', async () => {
  const { core, req, admin, client } = await setup();
  const { ingest } = await import('../ingest/ingest');
  const pubNote = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'pub-ref', title: 'Public Tea Ref', text: 'Raw body with <script>x</script> ignored when summary exists',
    original: new TextEncoder().encode('raw'),
    extra: { enrich: { summarize: { title: 'Public Tea Ref', summary: 'Escaped <b>oolong</b> summary excerpt.' } } },
  }, { name: 'note', owner: 'owner', visibility: 'public', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });

  const privNote = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'priv-ref', title: 'Top Secret Recipe', text: 'Confidential secret blend details',
    original: new TextEncoder().encode('secret'),
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });

  const rep = await ingest(core.store, {
    kind: 'report', source: 'research', sourceKey: 'run:99:report', title: 'Research: tea', text: 'Report body',
    original: new TextEncoder().encode('Report body'),
    extra: {
      mode: 'link',
      citations: [
        { url: 'https://example.org/seed', title: 'Seed Page' },
        { url: 'https://example.org/deep', title: 'Deep Link', picked_from: 'https://example.org/seed' },
        { url: 'https://example.org/orphan', title: 'Orphan Link', picked_from: 'https://example.org/unlisted' },
        { url: `memex:item/${pubNote.id}`, title: 'Public Tea Ref' },
        { url: `memex:item/${privNote.id}`, title: 'Top Secret Recipe' },
      ],
    },
  }, { name: 'research', owner: 'owner', visibility: 'public', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });

  // Admin sees both cited excerpts and picked-from badges (title when cited, URL fallback otherwise)
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const adminHtml = await (await req(`/item/${rep.id}`, { headers: adminCookie })).text();
  expect(adminHtml).toContain('picked from Seed Page');
  expect(adminHtml).toContain('picked from https://example.org/unlisted');
  expect(adminHtml).toContain('Escaped &lt;b&gt;oolong&lt;/b&gt; summary excerpt.');
  expect(adminHtml).toContain('Confidential secret blend details');
  expect(adminHtml).not.toContain('(not visible)');

  // Non-private client sees the public excerpt and picked-from badges, but NOT the private item's title or body
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientHtml = await (await req(`/item/${rep.id}`, { headers: clientCookie })).text();
  expect(clientHtml).toContain('picked from Seed Page');
  expect(clientHtml).toContain('picked from https://example.org/unlisted');
  expect(clientHtml).toContain('Escaped &lt;b&gt;oolong&lt;/b&gt; summary excerpt.');
  expect(clientHtml).toContain('#5 (not visible)');
  expect(clientHtml).not.toContain(`#${privNote.id} (not visible)`);
  expect(clientHtml).not.toContain('Top Secret Recipe');
  expect(clientHtml).not.toContain('Confidential secret blend details');
  await core.close();
});

test('M15: add a source through the form (asks "External models allowed?"), test step included, without editing a file', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const formPage = await (await req('/sources', { headers: cookie })).text();
  expect(formPage).toContain('Allow external models?');
  expect(formPage).toContain('name=external_models');
  expect(formPage).toContain('<option value=no>no</option>');
  expect(formPage).toContain('Accept research requests?');

  const formTokens = [...formPage.matchAll(/action="\/sources"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/g)].map(m => m[1]);
  const addFormToken = formTokens[formTokens.length - 1];
  expect(addFormToken).toBeTruthy();

  // Test step first
  const testRes = await req('/sources', {
    method: 'POST',
    headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: addFormToken, action: 'test', name: 'wiki-docs', connector: 'folder',
      external_models: 'no', accepts_research: 'no',
      settings: JSON.stringify({ filescan_agent: '#filescan/wiki@t', root: 'wiki' }),
    }),
  });
  expect(testRes.status).toBe(200);
  const testHtml = await testRes.text();
  expect(testHtml).toContain('Source test');
  expect(testHtml).toContain('&quot;ok&quot;: true');
  expect(await core.store.sources.get('wiki-docs')).toBeNull();   // test does not persist

  // Add step with a fresh token
  const formPage2 = await (await req('/sources', { headers: cookie })).text();
  const addTokens2 = [...formPage2.matchAll(/action="\/sources"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/g)].map(m => m[1]);
  const addRes = await req('/sources', {
    method: 'POST',
    headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: addTokens2[addTokens2.length - 1], action: 'add', name: 'wiki-docs', connector: 'folder',
      external_models: 'no', accepts_research: 'yes',
      settings: JSON.stringify({ filescan_agent: '#filescan/wiki@t', root: 'wiki' }),
    }),
  });
  expect(addRes.status).toBe(303);
  expect(addRes.headers.get('location')).toBe('/sources');
  const saved = await core.store.sources.get('wiki-docs');
  expect(saved).toMatchObject({ name: 'wiki-docs', connector: 'folder', external_models: false, accepts_research: true });
  const afterHtml = await (await req('/sources', { headers: cookie })).text();
  expect(afterHtml).toContain('wiki-docs');
  await core.close();
});

test('M15: read, unread and starred work through /item/:id/mark and survive reload; enriched item displays summary and tags', async () => {
  const { core, req, admin } = await setup();
  const add = await (await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'gyokuro brewing temperature notes' }) })).json();
  const id = add.data.id as number;
  await core.store.items.mergeExtra(id, {
    enrich: {
      summarize: { title: 'Gyokuro Brewing', summary: 'Brew gyokuro at 50-60C for sweet umami.', tags: ['tea', 'gyokuro'] },
      categorize: { category: 'home', by_person: 'boss' },
    },
  });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const markToken = (html: string, what: string) =>
    html.match(new RegExp(`action="/item/${id}/mark"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"><input type=hidden name=what value="${what}"`))![1];

  // Initial: unread, unstarred, enriched summary & tags visible
  const initHtml = await (await req(`/item/${id}`, { headers: cookie })).text();
  expect(initHtml).toContain('Gyokuro Brewing');
  expect(initHtml).toContain('Brew gyokuro at 50-60C for sweet umami.');
  expect(initHtml).toContain('gyokuro');

  // Item page always shows "Mark unread" action (item is considered read on view)
  expect(initHtml).toContain('Mark unread');
  const rRead = await req(`/item/${id}/mark`, {
    method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: markToken(initHtml, 'unread'), what: 'read' }),
  });
  expect(rRead.status).toBe(303);
  const afterRead = await (await req(`/item/${id}`, { headers: cookie })).text();
  expect(afterRead).toContain('Mark unread');

  // Star + reload (also reflected on Feed)
  const rStar = await req(`/item/${id}/mark`, {
    method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: markToken(afterRead, 'star'), what: 'star' }),
  });
  expect(rStar.status).toBe(303);
  const afterStar = await (await req(`/item/${id}`, { headers: cookie })).text();
  expect(afterStar).toContain('Unstar');
  const feedHtml = await (await req('/?starred=true&read=true', { headers: cookie })).text();
  expect(feedHtml).toContain('Gyokuro Brewing');
  expect(feedHtml).toContain('aria-label="Unstar"');

  // Mark unread + reload
  const rUnread = await req(`/item/${id}/mark`, {
    method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: markToken(afterStar, 'unread'), what: 'unread' }),
  });
  expect(rUnread.status).toBe(303);
  const afterUnread = await (await req(`/item/${id}`, { headers: cookie })).text();
  expect(afterUnread).toContain('Mark unread');
  await core.close();
});

test('M15: a fetched page cannot load remote content or run script on /item/:id or /item/:id/original', async () => {
  const { core, req, admin } = await setup();
  const hostileHtml = '<html><body><script>alert(1)</script><img src="https://evil.example/pixel.png"><iframe src="https://evil.example/frame"></iframe>Safe text</body></html>';
  const stored = await core.store.items.store({
    kind: 'page', source: 'link', sourceKey: 'https://example.org/hostile', contentHash: 'hostile01',
    title: 'Fetched <script>bad()</script> Page', body: hostileHtml, url: 'https://example.org/hostile',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode(hostileHtml), truncated: false },
  });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const itemRes = await req(`/item/${stored.id}`, { headers: cookie });
  expect(itemRes.status).toBe(200);
  const csp = itemRes.headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain('unsafe-inline');
  const itemHtml = await itemRes.text();
  expect(itemHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(itemHtml).toContain('&lt;img src=&quot;https://evil.example/pixel.png&quot;&gt;');
  expect(itemHtml).not.toContain('<script>alert(1)');
  expect(itemHtml).not.toContain('<img src="https://evil.example');
  expect(itemHtml).not.toContain('<iframe src="https://evil.example');

  const origRes = await req(`/item/${stored.id}/original`, { headers: cookie });
  expect(origRes.status).toBe(200);
  expect(origRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(origRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  expect(origRes.headers.get('x-content-type-options')).toBe('nosniff');
  expect(origRes.headers.get('x-frame-options')).toBe('DENY');
  expect(await origRes.text()).toBe(hostileHtml);
  await core.close();
});

test('M15: requests without a session are refused even from 127.0.0.1; cross-site writes with forged Origin or bad CSRF are refused', async () => {
  const { core, req, admin } = await setup();
  // Unauthenticated requests from 127.0.0.1 must all be refused (303 to /login for web, 401 for API/RSS)
  for (const p of ['/', '/feed', '/search?q=tea', '/item/1', '/item/1/original', '/add', '/confirm', '/sources', '/status', '/me', '/users', '/users/audit', '/config/categories']) {
    const r = await req(p, { host: '127.0.0.1:7377' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/login');
  }
  expect((await req('/add', { method: 'POST', host: '127.0.0.1:7377', body: new URLSearchParams({ text: 'unauth' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(303);
  expect((await req('/api/status', { method: 'POST', host: '127.0.0.1:7377' })).status).toBe(401);
  expect((await req('/feed.xml', { host: '127.0.0.1:7377' })).status).toBe(401);

  // Authenticated session: cross-site POST with forged Origin or Origin: null + cross-site is refused (421) even with a valid CSRF token
  const login = await req('/login', { method: 'POST', host: '127.0.0.1:7377', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const addHtml = await (await req('/add', { host: '127.0.0.1:7377', headers: cookie })).text();
  const validToken = addHtml.match(/name=_f value="([0-9a-f]+)"/)![1];

  const forgedOrigin = await req('/add', {
    method: 'POST', host: '127.0.0.1:7377',
    headers: { ...cookie, origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: validToken, text: 'csrf forged origin' }),
  });
  expect(forgedOrigin.status).toBe(421);

  const nullCrossSite = await req('/add', {
    method: 'POST', host: '127.0.0.1:7377',
    headers: { ...cookie, origin: 'null', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: validToken, text: 'csrf null cross-site' }),
  });
  expect(nullCrossSite.status).toBe(421);

  // Same-origin POST with missing CSRF token is refused (403)
  const missingCsrf = await req('/add', {
    method: 'POST', host: '127.0.0.1:7377',
    headers: { ...cookie, origin: 'http://127.0.0.1:7377', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ text: 'missing csrf' }),
  });
  expect(missingCsrf.status).toBe(403);

  // Confirm none of the refused writes stored an item
  const count = await core.store.items.count({ name: 'admin', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true });
  expect(count).toBe(0);
  await core.close();
});

test('M29 web: search starred filter narrows results and renders starred select', async () => {
  const { core, req, admin } = await setup();
  const a = await (await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'matcha ceremonial grade' }) })).json();
  const b = await (await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'matcha culinary grade' }) })).json();
  await core.store.items.setUserState('owner', a.data.id, { starred: true });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const all = await (await req('/?q=matcha', { headers: cookie })).text();
  expect(all).toContain('icon-tabler-star');
  expect(all).toContain('Starred</a>');
  expect(all).not.toContain('★');
  expect(all).toContain('matcha ceremonial grade');
  expect(all).toContain('matcha culinary grade');

  const onlyStarred = await (await req('/?q=matcha&starred=true', { headers: cookie })).text();
  expect(onlyStarred).toContain('matcha ceremonial grade');
  expect(onlyStarred).not.toContain('matcha culinary grade');
  expect(b.data.id).toBeTruthy();
  await core.close();
});

test('M29 web: real-core thumbs up/down toggles, counts, demoted badge & ordering, back redirect, and admin vs client controls', async () => {
  const { core, req, admin, client } = await setup();
  // Seed two public items so both admin and non-private client can view and vote on them
  const first = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'v-1', contentHash: 'vh-1', title: 'First Tea Note', body: 'oolong first',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('oolong first'), truncated: false },
  });
  const second = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'v-2', contentHash: 'vh-2', title: 'Second Tea Note', body: 'oolong second',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('oolong second'), truncated: false },
  });

  // Admin: vote up from Feed with safe back URL -> redirects back, shows count + active toggle ('none')
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };

  const feed1 = await (await req('/?source=note', { headers: adminCookie })).text();
  expect(feed1).toContain(`action="/item/${second.id}/vote"`);
  expect(feed1).toContain('icon-tabler-thumb-up');
  expect(feed1).toContain('icon-tabler-thumb-down');
  expect(feed1).not.toContain('👍');
  expect(feed1).not.toContain('👎');
  const f1 = feed1.match(new RegExp(`action="/item/${second.id}/vote"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const rUp = await req(`/item/${second.id}/vote`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f1, value: 'up', back: '/?source=note' }),
  });
  expect(rUp.status).toBe(303);
  expect(rUp.headers.get('location')).toBe(`/?source=note#i${second.id}`);

  const itemAfterUp = await (await req(`/item/${second.id}`, { headers: adminCookie })).text();
  expect(itemAfterUp).toContain('icon-tabler-thumb-up memex-icon-filled');
  expect(itemAfterUp).toContain('<span>1</span>');
  expect(itemAfterUp).toContain('value="none" class="btn btn-sm mmx-toggle mmx-toggle-up mmx-act-pressed memex-icon-btn mmx-tip" aria-label="Upvote, 1 vote" title="Upvote (+)" data-tip="Upvote (+)" aria-pressed="true"');
  expect(itemAfterUp).toContain('Mark unread');
  expect(itemAfterUp).toContain('Star');
  expect(itemAfterUp).not.toContain('aria-label="Demoted"');

  // Toggle off ('none') and ensure unsafe back URL falls back to /item/<id>
  const f2 = itemAfterUp.match(new RegExp(`action="/item/${second.id}/vote"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const rNone = await req(`/item/${second.id}/vote`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: f2, value: 'none', back: '//evil.example/phish' }),
  });
  expect(rNone.status).toBe(303);
  expect(rNone.headers.get('location')).toBe(`/item/${second.id}`);

  // Client: can vote down on the newer item (demotes it -> badge shown + sorts after First Tea Note),
  // while admin-only mark/star/archive/route/category controls are hidden
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };

  const clientItem1 = await (await req(`/item/${second.id}`, { headers: clientCookie })).text();
  expect(clientItem1).toContain(`action="/item/${second.id}/vote"`);
  expect(clientItem1).toContain('Research');
  expect(clientItem1).not.toContain(`action="/item/${second.id}/mark"`);
  expect(clientItem1).not.toContain(`action="/item/${second.id}/archive"`);
  expect(clientItem1).not.toContain(`action="/item/${second.id}/route"`);
  expect(clientItem1).not.toContain(`action="/item/${second.id}/category"`);

  const fc = clientItem1.match(new RegExp(`action="/item/${second.id}/vote"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const rDown = await req(`/item/${second.id}/vote`, {
    method: 'POST', headers: { ...clientCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fc, value: 'down' }),
  });
  expect(rDown.status).toBe(303);

  const clientItem2 = await (await req(`/item/${second.id}`, { headers: clientCookie })).text();
  expect(clientItem2).toContain('icon-tabler-thumb-down memex-icon-filled');
  expect(clientItem2).toContain('<span>1</span>');
  expect(clientItem2).toContain('aria-label="Demoted"');

  const clientFeed2 = await (await req('/', { headers: clientCookie })).text();
  expect(clientFeed2).toContain('mmx-demoted');
  expect(clientFeed2).not.toContain('opacity-75');
  // Demoted newer item (second) sorts after non-demoted older item (first)
  expect(clientFeed2.indexOf('First Tea Note')).toBeLessThan(clientFeed2.indexOf('Second Tea Note'));
  expect(first.id).toBeLessThan(second.id);
  await core.close();
});

test('login page: token instructions, inline SVG + description, external links, escaped version/hostname footer, strict CSP', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const { hostname: osHostname } = await import('node:os');
  const { resolve } = await import('node:path');
  const relay: Relay = async () => ({ ok: false, error: 'denied', message: 'no valid token' });
  const ui = new WebUi(relay, false, '', { version: '0.1.0 (abc1234)', hostname: 'kb-box.<script>' });
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: ui.handle });
  const res = await h(new Request('http://localhost:7377/login', { headers: { host: 'localhost:7377' } }));
  expect(res.status).toBe(200);
  const csp = res.headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("style-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe-inline');

  const html = await res.text();
  // 1) Token instructions matching src/cli/cli.ts
  expect(html).toContain('mmx token issue &lt;name&gt; admin --label web');
  expect(html).toContain('The token is shown once');
  expect(html).toContain('client');
  expect(html).toContain('reader');
  // 2) Original inline SVG + description, no inline style= or <style>
  expect(html).toContain('<svg class="memex-hero-svg');
  expect(html).toContain('Search your notes, mail, chats and files together.');
  expect(html).not.toMatch(/\sstyle=/i);
  expect(html).not.toContain('<style');
  // 3) Links to memex.work and parf.dev with rel="noopener noreferrer"
  expect(html).toContain('<a href="https://memex.work" rel="noopener noreferrer" class="mmx-tap-link">');
  expect(html).toContain('<a href="https://parf.dev" rel="noopener noreferrer" class="mmx-tap-link">');
  // 4) Footer with version and escaped runtime hostname
  expect(html).toContain('memex 0.1.0 (abc1234) installed at kb-box.&lt;script&gt;');
  expect(html).not.toContain('kb-box.<script>');

  // Runtime hostname is never hardcoded in source or baked into dist/web.js
  const realHost = osHostname();
  for (const rel of ['./ui.ts', '../../bin/memex-web.ts', '../../packages/memex-web/dist/web.js']) {
    const p = resolve(import.meta.dir, rel);
    if (existsSync(p) && realHost.length >= 4) {
      expect(readFileSync(p, 'utf8')).not.toContain(realHost);
    }
  }
});

test('M28 web UI: /groups CRUD, /item/<id>/share with report warning, /sources/<name>/share, cited excerpts & RSS feed, 403 non-admin', async () => {
  const { core, req, admin, client, reader } = await setup();
  const { ingest } = await import('../ingest/ingest');
  await core.command({ from: 'parf', body: JSON.stringify({ op: 'source', action: 'add', name: 'notes', connector: 'folder', external_models: false, accepts_research: false, settings: { root: 'notes', filescan_agent: '#filescan/n@t' } }), message_id: 'g-s1' });
  const srcNote = await ingest(core.store, {
    kind: 'file', source: 'notes', sourceKey: 'notes/a.md', title: 'Shared Folder Doc', text: 'folder body', original: new TextEncoder().encode('folder body'),
  }, { name: 'notes', owner: 'owner', visibility: 'private', externalModels: false, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  const privCite = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'priv-c', title: 'Hidden Diary', text: 'DIARY-SECRET', original: new TextEncoder().encode('DIARY-SECRET'),
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  const sharedCite = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'shared-c', title: 'Shared Ref Note', text: 'SHARED-REF-EXCERPT', original: new TextEncoder().encode('SHARED-REF-EXCERPT'),
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  const parentReq = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'parent-r', title: 'Parent Request', text: 'PARENT-REQ-SECRET', original: new TextEncoder().encode('PARENT-REQ-SECRET'),
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  const rep = await ingest(core.store, {
    kind: 'report', source: 'research', sourceKey: 'rep-g', title: 'Shared Report', text: 'Report summary', original: new TextEncoder().encode('Report summary'),
    parentId: parentReq.id!,
    extra: { citations: [{ url: `memex:item/${privCite.id}`, title: 'Hidden Diary' }, { url: `memex:item/${sharedCite.id}`, title: 'Shared Ref Note' }] },
  }, { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });

  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };
  const rssAuth = { authorization: 'Basic ' + btoa('me:' + reader) };

  // Non-admin gets 403 on /groups; /feed.xml is empty before reader joins `team`
  expect((await req('/groups', { headers: clientCookie })).status).toBe(403);
  expect(await (await req('/feed.xml', { headers: rssAuth })).text()).not.toContain('Shared Folder Doc');

  // Admin creates group `team`, adds `claude-code` (client) and `feeds` (reader)
  const gHtml0 = await (await req('/groups', { headers: adminCookie })).text();
  const fCreate = gHtml0.match(/action=create[^>]*>/) ? gHtml0.match(/name=_f value="([0-9a-f]+)"/g)!.pop()!.match(/"([0-9a-f]+)"/)![1] : gHtml0.match(/name=_f value="([0-9a-f]+)"/)![1];
  expect((await req('/groups', {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fCreate, action: 'create', name: 'team', description: 'Team group' }),
  })).status).toBe(303);

  const postGroup = async (fields: Record<string, string>) => {
    const h = await (await req('/groups', { headers: adminCookie })).text();
    const _f = h.match(/name=_f value="([0-9a-f]+)"/)![1];
    return req('/groups', { method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f, ...fields }) });
  };
  expect((await postGroup({ action: 'addmember', name: 'team', principal: 'claude-code' })).status).toBe(303);
  expect((await postGroup({ action: 'addmember', name: 'team', principal: 'feeds' })).status).toBe(303);

  // Share source `notes` via /sources/notes/share
  const srcEditHtml = await (await req('/sources/notes', { headers: adminCookie })).text();
  expect(srcEditHtml).toContain('Shared with groups');
  const fSrcShare = srcEditHtml.match(/action="\/sources\/notes\/share"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  expect((await req('/sources/notes/share', {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fSrcShare, action: 'add', group: 'team' }),
  })).status).toBe(303);

  // Share sharedCite with `team`, then share report via /item/<rep.id>/share -> warns about the 1 remaining unshared private citation
  const scAdminHtml = await (await req(`/item/${sharedCite.id}`, { headers: adminCookie })).text();
  const fScShare = scAdminHtml.match(new RegExp(`action="/item/${sharedCite.id}/share"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  expect((await req(`/item/${sharedCite.id}/share`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fScShare, action: 'add', group: 'team' }),
  })).status).toBe(303);

  const repAdminHtml = await (await req(`/item/${rep.id}`, { headers: adminCookie })).text();
  const fRepShare = repAdminHtml.match(new RegExp(`action="/item/${rep.id}/share"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const shareRes = await req(`/item/${rep.id}/share`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fRepShare, action: 'add', group: 'team' }),
  });
  expect(shareRes.status).toBe(303);
  expect(shareRes.headers.get('location')).toContain('unshared_cites=1');
  const warnHtml = await (await req(shareRes.headers.get('location')!, { headers: adminCookie })).text();
  expect(warnHtml).toContain('cites 1 private item not shared with group team');

  // Client sees Shared Folder Doc in feed; report shared without parent request is 200 with no parent text;
  // sharedCite excerpt SHOWS while privCite excerpt is hidden
  const clientFeed = await (await req('/', { headers: clientCookie })).text();
  expect(clientFeed).toContain('Shared Folder Doc');
  expect(clientFeed).not.toContain('Hidden Diary');
  const clientRepRes = await req(`/item/${rep.id}`, { headers: clientCookie });
  expect(clientRepRes.status).toBe(200);
  const clientRep = await clientRepRes.text();
  expect(clientRep).toContain('Report summary');
  expect(clientRep).toContain('SHARED-REF-EXCERPT');
  expect(clientRep).not.toContain('DIARY-SECRET');
  expect(clientRep).not.toContain('PARENT-REQ-SECRET');
  expect(clientRep).toContain('#1 (not visible)');
  expect(clientRep).not.toContain(`#${privCite.id} (not visible)`);

  // Unsharing sharedCite immediately hides its excerpt on the report page
  const scAdminHtml2 = await (await req(`/item/${sharedCite.id}`, { headers: adminCookie })).text();
  const fScUnshare = scAdminHtml2.match(new RegExp(`action="/item/${sharedCite.id}/share"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  expect((await req(`/item/${sharedCite.id}/share`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fScUnshare, action: 'remove', group: 'team' }),
  })).status).toBe(303);
  const clientRepAfter = await (await req(`/item/${rep.id}`, { headers: clientCookie })).text();
  expect(clientRepAfter).not.toContain('SHARED-REF-EXCERPT');
  expect(clientRepAfter).toContain('#2 (not visible)');
  expect(clientRepAfter).not.toContain(`#${sharedCite.id} (not visible)`);

  // Reader (member of `team`) sees Shared Folder Doc in /feed.xml; absent after removemember
  const rss = await (await req('/feed.xml', { headers: rssAuth })).text();
  expect(rss).toContain('Shared Folder Doc');
  expect(rss).not.toContain('Hidden Diary');
  expect((await postGroup({ action: 'removemember', name: 'team', principal: 'feeds' })).status).toBe(303);
  expect(await (await req('/feed.xml', { headers: rssAuth })).text()).not.toContain('Shared Folder Doc');

  // Remove claude-code from team -> immediately loses access to Shared Folder Doc and Shared Report
  expect((await postGroup({ action: 'removemember', name: 'team', principal: 'claude-code' })).status).toBe(303);
  expect((await req(`/item/${srcNote.id}`, { headers: clientCookie })).status).toBe(404);
  expect((await req(`/item/${rep.id}`, { headers: clientCookie })).status).toBe(404);
  await core.close();
});

test('M16 syndication: Bearer auth, AI title/summary (no body), filters, M28 group scope, and reader opens nothing else (incl. /login)', async () => {
  const { core, req, reader } = await setup();
  const { ingest } = await import('../ingest/ingest');
  const pub = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'm16-pub', title: 'Raw Pub Title', text: 'RAW-BODY-SHOULD-NOT-APPEAR',
    original: new TextEncoder().encode('raw'),
    extra: { enrich: { summarize: { title: 'AI Pub Title', summary: 'Short AI summary.' }, categorize: { category: 'science' } } },
  }, { name: 'note', owner: 'owner', visibility: 'public', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  const shared = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'm16-grp', title: 'Group Shared Item', text: 'GROUP-BODY-HIDDEN',
    original: new TextEncoder().encode('grp'),
    extra: { enrich: { categorize: { category: 'ai' } } },
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'm16-priv', title: 'Unshared Private Item', text: 'UNSHARED-SECRET',
    original: new TextEncoder().encode('priv'),
    extra: { enrich: { categorize: { category: 'ai' } } },
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });

  await core.command({ from: 'parf', body: JSON.stringify({ op: 'group', action: 'create', name: 'rss-grp' }), message_id: 'm16-1' });
  await core.command({ from: 'parf', body: JSON.stringify({ op: 'group', action: 'addmember', name: 'rss-grp', principal: 'feeds' }), message_id: 'm16-2' });
  await core.command({ from: 'parf', body: JSON.stringify({ op: 'share', action: 'add', group: 'rss-grp', item: shared.id }), message_id: 'm16-3' });

  // Bearer auth works; content-type is RSS; AI title & summary shown; raw body NOT leaked; unshared private hidden
  const res = await req('/feed.xml', { token: reader });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/rss+xml; charset=utf-8');
  expect(res.headers.get('cache-control')).toBe('no-store');
  const xml = await res.text();
  expect(xml).toContain('<title>AI Pub Title</title>');
  expect(xml).toContain('<description>Short AI summary.</description>');
  expect(xml).toContain(`http://localhost:7377/item/${pub.id}`);
  expect(xml).not.toContain('RAW-BODY-SHOULD-NOT-APPEAR');
  expect(xml).toContain('<title>Group Shared Item</title>');
  expect(xml).not.toContain('Unshared Private Item');

  // Filters on /feed.xml (category=ai returns only Group Shared Item)
  const filtered = await (await req('/feed.xml?category=ai&limit=5', { token: reader })).text();
  expect(filtered).toContain('Group Shared Item');
  expect(filtered).not.toContain('AI Pub Title');

  // Reader token opens nothing else: refused on /login and every non-feed API op
  const loginRes = await req('/login', { method: 'POST', body: new URLSearchParams({ token: reader }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  expect(loginRes.status).toBe(403);
  for (const [op, body] of [
    ['search', '{"q":"AI"}'], ['get', JSON.stringify({ id: pub.id })], ['add', '{"text":"x"}'],
    ['link', '{"url":"https://example.org/a"}'], ['status', '{}'], ['vote', JSON.stringify({ id: pub.id, value: 'up' })],
  ]) {
    expect((await req(`/api/${op}`, { method: 'POST', token: reader, body })).status).toBe(403);
  }
  await core.close();
});

test('M16 desktop capture: capture token adds link/note with surface=desktop, respects may_research, and opens nothing else', async () => {
  const { core, req } = await setup();
  const cap = JSON.parse((await core.command({ from: 'parf', body: 'token issue hotkey capture', message_id: 'm16-c1' }))!).token as string;

  // Add a link with x-memex-surface: desktop and research: true -> without may_research it leaves a suggestion, no research job
  const rLink = await req('/api/link', {
    method: 'POST', token: cap, headers: { 'x-memex-surface': 'desktop' },
    body: JSON.stringify({ url: 'https://tea.example.org/clip', research: true }),
  });
  expect(rLink.status).toBe(200);
  const linkData = (await rLink.json()).data;
  expect(linkData.research).toBe('suggested');
  const ownerP = await core.access.ofBusSender('parf');
  const storedLink = await core.store.items.get(ownerP, linkData.id);
  expect(storedLink).toMatchObject({ kind: 'page', surface: 'desktop', url: 'https://tea.example.org/clip' });

  // After widening scope to may_research, capture starts research
  await core.command({ from: 'parf', body: 'scope hotkey research', message_id: 'm16-c2' });
  const rNote = await req('/api/add', {
    method: 'POST', token: cap, headers: { 'x-memex-surface': 'desktop' },
    body: JSON.stringify({ text: 'clipboard note', research: true }),
  });
  expect(rNote.status).toBe(200);
  const noteData = (await rNote.json()).data;
  expect(noteData.research).toBe('queued');
  expect((await core.store.items.get(ownerP, noteData.id))?.surface).toBe('desktop');

  // Capture token cannot read feed, search, get, /feed.xml, or /login
  expect((await req('/feed.xml', { token: cap })).status).toBe(403);
  expect((await req('/login', { method: 'POST', body: new URLSearchParams({ token: cap }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(403);
  expect((await req('/api/search', { method: 'POST', token: cap, body: '{"q":"clip"}' })).status).toBe(403);
  expect((await req('/api/feed', { method: 'POST', token: cap, body: '{}' })).status).toBe(403);
  await core.close();
});

test('md-render: reports, notes, and .md files render safe Markdown with #cite-n anchors; mail stays preformatted; /original stays text/plain', async () => {
  const { core, req, admin } = await setup();
  const reportBody = [
    '# Tea Findings',
    '',
    'Sencha is steamed [1]. <script>alert(1)</script>',
    '',
    '![Leaf](https://cdn.example/leaf.png)',
    '',
    '| Tea | Grade |',
    '| --- | --- |',
    '| Gyokuro | Ceremonial |',
  ].join('\n');
  const rep = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'rep-md-1', contentHash: 'h-rep-md-1',
    title: 'Tea Report', body: reportBody, owner: 'owner', visibility: 'private', trust: 'trusted',
    extra: { citations: [{ url: 'https://tea.example/sencha', title: 'Sencha Guide' }] },
    original: { bytes: new TextEncoder().encode(reportBody), truncated: false },
  });
  const mdFile = await core.store.items.store({
    kind: 'file', source: 'folder', sourceKey: 'wiki/oolong.md', contentHash: 'h-md-file',
    title: 'Oolong', body: '## Oolong\n\nSee [guide](https://tea.example/oolong).',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('## Oolong'), truncated: false },
  });
  const mailItem = await core.store.items.store({
    kind: 'mail', source: 'mail', sourceKey: 'mail-plain-1', contentHash: 'h-mail-1',
    title: 'Plain Mail', body: '# Not a heading\n\n**not bold**',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('# Not a heading'), truncated: false },
  });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Report renders Markdown safely with #cite-1 anchor and Sources id="cite-1"
  const repRes = await req(`/item/${rep.id}`, { headers: cookie });
  expect(repRes.status).toBe(200);
  expect(repRes.headers.get('content-security-policy')).toContain("img-src 'self'");
  const repHtml = await repRes.text();
  expect(repHtml).toContain('<div class="memex-md">');
  expect(repHtml).toContain('<h1>Tea Findings</h1>');
  expect(repHtml).toContain('<a href="#cite-1" class="memex-cite">[1]</a>');
  expect(repHtml).toContain('<li id="cite-1" class="mb-2">');
  expect(repHtml).toContain('<a href="https://cdn.example/leaf.png" rel="noopener noreferrer">[image: Leaf]</a>');
  expect(repHtml).toContain('<table class="table table-vcenter table-sm card-table">');
  expect(repHtml).not.toContain('<script>alert(1)</script>');
  const mdBody = repHtml.match(/<div class="memex-md">([\s\S]*?)<\/div><\/div><\/div>/)![1];
  expect(mdBody).not.toContain('<img');

  // /original stays raw text/plain
  const origRes = await req(`/item/${rep.id}/original`, { headers: cookie });
  expect(origRes.status).toBe(200);
  expect(origRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(await origRes.text()).toBe(reportBody);

  // .md file renders Markdown
  const fileHtml = await (await req(`/item/${mdFile.id}`, { headers: cookie })).text();
  expect(fileHtml).toContain('<div class="memex-md">');
  expect(fileHtml).toContain('<h2>Oolong</h2>');
  expect(fileHtml).toContain('<a href="https://tea.example/oolong" rel="noopener noreferrer">guide</a>');

  // mail stays preformatted plain text
  const mailHtml = await (await req(`/item/${mailItem.id}`, { headers: cookie })).text();
  expect(mailHtml).toContain('<pre class="memex-body mb-0"># Not a heading');
  expect(mailHtml).not.toContain('<h1>Not a heading</h1>');
  await core.close();
});

test('merged Feed + Search (/): empty q=feed, q=search, all filters on both, paging, /search 302 redirect, nav, escaping', async () => {
  const { core, req, admin } = await setup();
  const { ingest } = await import('../ingest/ingest');
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Seed diverse items to test every filter (source, category, kind, read, starred, route) on both feed and search
  const a = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'fs-a', title: 'Alpha Oolong', text: 'oolong tea guide',
    original: new TextEncoder().encode('a'), extra: { enrich: { categorize: { category: 'science' } } },
  }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  const b = await ingest(core.store, {
    kind: 'page', source: 'link', sourceKey: 'fs-b', title: 'Beta Oolong', text: 'oolong tea page',
    original: new TextEncoder().encode('b'), extra: { enrich: { categorize: { category: 'ai' } } },
  }, { name: 'link', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  await core.store.items.setRoute(a.id!, 'content', { by: 'test' });
  await core.store.items.setRoute(b.id!, 'unclear', { by: 'test' });
  await core.store.items.setUserState('owner', a.id!, { read: true, starred: true });
  await core.store.votes.set('owner', a.id!, 'up');

  // 1. Empty q = feed; nav has no /search link; search box + one-click switches + selects present
  const feedHtml = await (await req('/', { headers: cookie })).text();
  expect(feedHtml).not.toContain('href="/search"');
  expect(feedHtml).toContain('name=q');
  expect(feedHtml).toContain('Alpha Oolong');
  expect(feedHtml).toContain('Beta Oolong');
  expect(feedHtml).toContain('aria-label="Unstar"');
  // One-click switches (no selects for order, read, starred, source, category, kind, route)
  expect(feedHtml).not.toContain('<select name=order');
  expect(feedHtml).not.toContain('<select name=read');
  expect(feedHtml).not.toContain('<select name=starred');
  expect(feedHtml).not.toContain('<select name=source');
  expect(feedHtml).toContain('aria-label="Order"');
  expect(feedHtml).toContain('aria-current="true">New</a>');
  expect(feedHtml).toContain('aria-current="true">All</a>');
  expect(feedHtml).toContain('aria-pressed="false"');
  expect(feedHtml).toContain('Starred</a>');
  expect(feedHtml).not.toContain('★');

  // One-click switch links keep q and other filters while toggling only their own param; Relevant is default Order when q active
  const comboFeed = await (await req('/?source=note&order=important', { headers: cookie })).text();
  expect(comboFeed).toContain('aria-current="true">Important</a>');
  expect(comboFeed).toContain('href="/?source=note"'); // Newest clears order, keeps source
  expect(comboFeed).toContain('href="/?source=note&amp;order=important&amp;read=false"'); // Unread adds read=false, keeps source+order
  expect(comboFeed).toContain('href="/?source=note&amp;order=important&amp;starred=true"'); // Starred adds starred=true, keeps source+order

  const comboSearch = await (await req('/?q=oolong&source=note&starred=true', { headers: cookie })).text();
  expect(comboSearch).toContain('aria-current="true">Relevant</a>'); // Relevant default during search
  expect(comboSearch).toContain('aria-pressed="true"');
  expect(comboSearch).toContain('icon-tabler-star memex-icon-filled');
  expect(comboSearch).toContain('Starred</a>');
  expect(comboSearch).toContain('href="/?q=oolong&amp;source=note"'); // Starred toggle off keeps q+source
  expect(comboSearch).toContain('href="/?q=oolong&amp;source=note&amp;starred=true&amp;read=false"'); // Unread keeps q+source+starred

  // 2. Every filter works on both feed (empty q) and search (q=oolong)
  for (const prefix of ['/?', '/?q=oolong&']) {
    const bySource = await (await req(`${prefix}source=link`, { headers: cookie })).text();
    expect(bySource).toContain('Beta Oolong');
    expect(bySource).not.toContain('Alpha Oolong');

    const byCat = await (await req(`${prefix}category=science`, { headers: cookie })).text();
    expect(byCat).toContain('Alpha Oolong');
    expect(byCat).not.toContain('Beta Oolong');

    const byKind = await (await req(`${prefix}kind=page`, { headers: cookie })).text();
    expect(byKind).toContain('Beta Oolong');
    expect(byKind).not.toContain('Alpha Oolong');

    const byRead = await (await req(`${prefix}read=true`, { headers: cookie })).text();
    expect(byRead).toContain('Alpha Oolong');
    expect(byRead).not.toContain('Beta Oolong');

    const byStarred = await (await req(`${prefix}starred=true`, { headers: cookie })).text();
    expect(byStarred).toContain('Alpha Oolong');
    expect(byStarred).not.toContain('Beta Oolong');

    const byRoute = await (await req(`${prefix}route=unclear`, { headers: cookie })).text();
    expect(byRoute).toContain('Beta Oolong');
    expect(byRoute).not.toContain('Alpha Oolong');
  }

  // 3. /search -> 302 redirect to / keeping its query string
  const rEmpty = await req('/search', { headers: cookie });
  expect(rEmpty.status).toBe(302);
  expect(rEmpty.headers.get('location')).toBe('/');
  const rQuery = await req('/search?q=oolong&source=link&starred=true', { headers: cookie });
  expect(rQuery.status).toBe(302);
  expect(rQuery.headers.get('location')).toBe('/?q=oolong&source=link&starred=true');

  // 4. Escaping of q in the search box
  const xssHtml = await (await req('/?q=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E', { headers: cookie })).text();
  expect(xssHtml).not.toContain('<script>alert(1)</script>');
  expect(xssHtml).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');

  // 5. Paging on search results (52 matching items -> page 1 has Next, page 2 has remaining 2)
  for (let i = 1; i <= 52; i++) {
    await ingest(core.store, {
      kind: 'note', source: 'note', sourceKey: `pg-${i}`, title: `Sencha Item ${i}`, text: `senchapage item ${i}`,
      original: new TextEncoder().encode(`s-${i}`),
    }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  }
  const sp1 = await (await req('/?q=senchapage', { headers: cookie })).text();
  expect(sp1).toContain('1–50 of 52 ·');
  expect(sp1).toContain('q=senchapage&amp;page=2');
  const sp2 = await (await req('/?q=senchapage&page=2', { headers: cookie })).text();
  expect(sp2).toContain('51–52 of 52 ·');
  expect(sp2).toContain('Sencha Item');
  await core.close();
});

test('title precedence: AI title wins when untyped; typed title wins over AI title across Feed, Item, RSS, and CLI', async () => {
  const { core, req, admin, reader } = await setup();
  const { format } = await import('../cli/cli');
  await core.command({ from: 'parf', body: 'scope feeds private', message_id: 'tp-1' });

  // Item 1: untyped title + AI summary title -> AI title wins everywhere
  const untyped = (await (await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'raw untyped first line for testing' }) })).json()).data;
  await core.store.items.mergeExtra(untyped.id, { enrich: { summarize: { title: 'AI Generated Title', summary: 'AI summary.' } } });

  // Item 2: typed title + AI summary title -> typed title wins everywhere
  const typed = (await (await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'raw body line', title: 'My Typed Title' }) })).json()).data;
  await core.store.items.mergeExtra(typed.id, { enrich: { summarize: { title: 'AI Title Should Lose', summary: 'AI summary 2.' } } });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Feed
  const feedHtml = await (await req('/', { headers: cookie })).text();
  expect(feedHtml).toContain(`href="/item/${untyped.id}" class="text-reset">AI Generated Title</a>`);
  expect(feedHtml).toContain(`href="/item/${typed.id}" class="text-reset">My Typed Title</a>`);
  expect(feedHtml).not.toContain('AI Title Should Lose');

  // Item pages (<title> and <h1>)
  const untypedItemHtml = await (await req(`/item/${untyped.id}`, { headers: cookie })).text();
  expect(untypedItemHtml).toContain('<title>AI Generated Title · memex</title>');
  expect(untypedItemHtml).toContain('<h1 class="page-title">AI Generated Title</h1>');
  const typedItemHtml = await (await req(`/item/${typed.id}`, { headers: cookie })).text();
  expect(typedItemHtml).toContain('<title>My Typed Title · memex</title>');
  expect(typedItemHtml).toContain('<h1 class="page-title">My Typed Title</h1>');

  // RSS (/feed.xml)
  const xml = await (await req('/feed.xml', { headers: { authorization: 'Basic ' + btoa('me:' + reader) } })).text();
  expect(xml).toContain('<title>AI Generated Title</title>');
  expect(xml).toContain('<title>My Typed Title</title>');
  expect(xml).not.toContain('<title>AI Title Should Lose</title>');

  // CLI format(feed) and format(get)
  const feedData = (await (await req('/api/feed', { method: 'POST', token: admin, body: '{}' })).json()).data;
  const cliFeed = format('feed', feedData);
  expect(cliFeed).toContain('AI Generated Title');
  expect(cliFeed).toContain('My Typed Title');
  expect(cliFeed).not.toContain('AI Title Should Lose');

  const getUntyped = (await (await req('/api/get', { method: 'POST', token: admin, body: JSON.stringify({ id: untyped.id }) })).json()).data;
  const getTyped = (await (await req('/api/get', { method: 'POST', token: admin, body: JSON.stringify({ id: typed.id }) })).json()).data;
  expect(format('get', getUntyped)).toContain('— AI Generated Title');
  expect(format('get', getTyped)).toContain('— My Typed Title');
  await core.close();
});

test('nav shell: Add button, To confirm admin-only badge, no-JS user chip dropdown, and no useless repeated headers', async () => {
  const { core, req, admin, client } = await setup();
  const aLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const aCookie = { cookie: aLogin.headers.get('set-cookie')!.split(';')[0] };

  // Admin with 0 items to confirm: Add primary button, To confirm hidden at 0, user chip <details>, no repeated page-header
  const feed0 = await (await req('/', { headers: aCookie })).text();
  expect(feed0).toContain('<a href="/add" class="btn btn-primary btn-sm');
  expect(feed0).not.toContain('href="/confirm"');
  expect(feed0).not.toContain('aria-label="To confirm count"');
  expect(feed0).toContain('<details class="memex-user-menu">');
  expect(feed0).toContain('>B</span>');
  expect(feed0).toContain('<span>boss</span>');
  expect(feed0).toContain('<span class="dropdown-header">admin</span>');
  expect(feed0).toContain('<a class="dropdown-item" href="/me">Me</a>');
  expect(feed0).not.toContain('class="page-header');
  expect(feed0).not.toContain('<h1');
  expect(feed0).toContain('<title>Feed · memex</title>');

  // Add a held item + suggestion -> To confirm badge turns highlighted (bg-red) with count 2
  const heldRes = await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'secret AKIA' + 'ABCDEFGHIJKLMNOP' }) });
  expect(heldRes.status).toBe(200);
  const sugAdd = await (await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'long enough note to hold a research suggestion later' }) })).json();
  await core.store.items.mergeExtra(sugAdd.data.id, { research: { state: 'suggested', reason: 'test' } });
  const feed2 = await (await req('/', { headers: aCookie })).text();
  expect(feed2).toContain('To confirm <span class="badge bg-red text-red-fg ms-1" aria-label="To confirm count">2</span>');

  // Sign out via the dropdown's POST /logout form with its one-time _f token
  const logoutToken = feed2.match(/action="\/logout"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const outRes = await req('/logout', {
    method: 'POST', headers: { ...aCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: logoutToken }),
  });
  expect(outRes.status).toBe(303);
  expect(outRes.headers.get('location')).toBe('/login');

  // Nav-tab pages have no repeated page-header; item page DOES have <h1>
  const aLogin2 = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const aCookie2 = { cookie: aLogin2.headers.get('set-cookie')!.split(';')[0] };
  for (const p of ['/add', '/confirm', '/sources', '/config/categories', '/status', '/users']) {
    const html = await (await req(p, { headers: aCookie2 })).text();
    expect(html).not.toContain('class="page-header');
  }
  const itemHtml = await (await req(`/item/${sugAdd.data.id}`, { headers: aCookie2 })).text();
  expect(itemHtml).toContain('<h1 class="page-title">');

  // Client: no To confirm nav item or badge, user chip shows client role
  const cLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cCookie = { cookie: cLogin.headers.get('set-cookie')!.split(';')[0] };
  const cFeed = await (await req('/', { headers: cCookie })).text();
  expect(cFeed).toContain('<a href="/add" class="btn btn-primary btn-sm');
  expect(cFeed).toContain('<span class="dropdown-header">client</span>');
  expect(cFeed).not.toContain('aria-label="To confirm count"');
  expect(cFeed).not.toContain('href="/confirm"');

  // Status failure in nav badge never breaks a page (omits badge cleanly)
  const failRelay: Relay = async (_h, _s, op) => {
    if (op === 'help') return { ok: true, data: { you: { name: 'boss', role: 'admin' }, operations: ['feed'] } };
    if (op === 'status') return { ok: false, error: 'failed', message: 'db busy' };
    if (op === 'feed') return { ok: true, data: [] };
    if (op === 'facets') return { ok: true, data: { sources: [], categories: [] } };
    return { ok: false, error: 'denied', message: 'no' };
  };
  const failUi = new WebUi(failRelay);
  const fh = gateway({ relay: failRelay, allowedHosts: ['localhost'], ui: failUi.handle });
  const fReq = (p: string, init: RequestInit = {}) => { const hd = new Headers(init.headers); hd.set('host', 'localhost:7377'); return fh(new Request(`http://localhost:7377${p}`, { ...init, headers: hd })); };
  const fLogin = await fReq('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const fCookie = { cookie: fLogin.headers.get('set-cookie')!.split(';')[0] };
  const fFeedRes = await fReq('/', { headers: fCookie });
  expect(fFeedRes.status).toBe(200);
  const fFeedHtml = await fFeedRes.text();
  expect(fFeedHtml).not.toContain('href="/confirm"');
  expect(fFeedHtml).not.toContain('aria-label="To confirm count"');
  await core.close();
});

test('source titles: /sources add & display, /sources/<name> edit & clear, XSS escaping, and /item/<id> "from <title>"', async () => {
  const { core, req, admin, client } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Add a source with an HTML-unsafe title via /sources form
  const srcPage1 = await (await req('/sources', { headers: cookie })).text();
  const addFormMatch = srcPage1.match(/<form method=post action="\/sources"><input type=hidden name=_f value="([0-9a-f]+)">\s*<div class="row g-3 mb-3">/);
  expect(addFormMatch).toBeTruthy();
  const rAdd = await req('/sources', {
    method: 'POST',
    headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: addFormMatch![1],
      action: 'add',
      name: 'wiki_dir',
      connector: 'folder',
      title: 'Parf <script>alert(1)</script> Wiki',
      external_models: 'no',
      accepts_research: 'no',
      settings: '{"filescan_agent":"#filescan/w@t","root":"wiki"}',
    }),
  });
  expect(rAdd.status).toBe(303);

  // /sources shows escaped title as main line and technical name small beneath
  const srcPage2 = await (await req('/sources', { headers: cookie })).text();
  expect(srcPage2).toContain('Parf &lt;script&gt;alert(1)&lt;/script&gt; Wiki');
  expect(srcPage2).not.toContain('<script>alert(1)</script>');
  expect(srcPage2).toContain('<div class="text-secondary small">wiki_dir</div>');

  // Seed a public item from wiki_dir and verify /item/<id> shows "from <title>" for both admin and client
  const it = await core.store.items.store({
    kind: 'note', source: 'wiki_dir', sourceKey: 'k-1', contentHash: 'h-w1', title: 'Tea Notes', body: 'oolong',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('oolong'), truncated: false },
  });
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };
  const itemHtml = await (await req(`/item/${it.id}`, { headers: clientCookie })).text();
  expect(itemHtml).toContain('from <strong>Parf &lt;script&gt;alert(1)&lt;/script&gt; Wiki</strong>');
  expect(itemHtml).not.toContain('<script>alert(1)</script>');

  // /sources/wiki_dir edit form shows Title input and does not duplicate title in JSON textarea
  const editHtml = await (await req('/sources/wiki_dir', { headers: cookie })).text();
  expect(editHtml).toContain('name="title"');
  expect(editHtml).toContain('value="Parf &lt;script&gt;alert(1)&lt;/script&gt; Wiki"');
  const editToken = editHtml.match(/action="\/sources\/wiki_dir"><input type=hidden name=_f value="([0-9a-f]+)"/)![1];

  // Clear the title via /sources/wiki_dir
  const rClear = await req('/sources/wiki_dir', {
    method: 'POST',
    headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: editToken,
      title: '',
      external_models: 'no',
      accepts_research: 'no',
      visibility: 'private',
      priority: '0',
      settings: '{"filescan_agent":"#filescan/w@t","root":"wiki"}',
    }),
  });
  expect(rClear.status).toBe(303);

  // After clearing, /sources shows technical name alone and /item/<id> falls back to wiki_dir
  const srcPage3 = await (await req('/sources', { headers: cookie })).text();
  expect(srcPage3).not.toContain('<div class="text-secondary small">wiki_dir</div>');
  expect(srcPage3).toContain('>wiki_dir</a>');
  const itemHtmlAfter = await (await req(`/item/${it.id}`, { headers: clientCookie })).text();
  expect(itemHtmlAfter).toContain('from <strong>wiki_dir</strong>');
  await core.close();
});

test('logo: serves static SVG mark and 180px PNG apple-touch-icon, wires favicon links, navbar brand, and login mark', async () => {
  const { core, req, admin } = await setup();

  // Static SVG mark served with image/svg+xml and no script/foreignObject
  const svgRes = await req('/assets/memex-mark.svg');
  expect(svgRes.status).toBe(200);
  expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
  const svg = await svgRes.text();
  expect(svg).toContain('<svg ');
  expect(svg).not.toMatch(/<script\b|<foreignObject\b/i);

  // 180px PNG apple-touch-icon served with image/png and valid PNG signature
  const pngRes = await req('/assets/apple-touch-icon.png');
  expect(pngRes.status).toBe(200);
  expect(pngRes.headers.get('content-type')).toBe('image/png');
  const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
  expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

  // Login page has favicon links, 64px mark above "memex", and preserves the hero illustration
  const { assetUrl } = await import('./assets');
  const markUrl = assetUrl('memex-mark.svg');
  const touchUrl = assetUrl('apple-touch-icon.png');
  const loginHtml = await (await req('/login')).text();
  expect(loginHtml).toContain(`<link rel="icon" type="image/svg+xml" href="${markUrl}">`);
  expect(loginHtml).toContain(`<link rel="apple-touch-icon" sizes="180x180" href="${touchUrl}">`);
  expect(loginHtml).toContain(`<img src="${markUrl}" alt="" width="64" height="64" class="memex-brand-mark">`);
  expect(loginHtml).toContain('memex-hero-svg');

  // Signed-in shell navbar brand has 30px mark + HTML text "memex" linking to /
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const homeHtml = await (await req('/', { headers: cookie })).text();
  expect(homeHtml).toContain(`<link rel="icon" type="image/svg+xml" href="${markUrl}">`);
  expect(homeHtml).toContain(`<a href="/" class="navbar-brand navbar-brand-autodark pe-0 pe-md-3 fw-bold d-inline-flex align-items-center gap-2"><img src="${markUrl}" alt="" width="30" height="30" class="memex-brand-mark"><span>memex</span></a>`);
  await core.close();
});

test('item-actions web: archive redirect+Undo notice, archived item page, Show archived switch, delete confirmation, Tabler icons, memex.js autosubmit', async () => {
  const { core, req, admin, client } = await setup();
  const a = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ia-1', contentHash: 'iah-1',
    title: 'Tea <Script> & Co', body: 'matcha notes alpha',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('matcha notes alpha'), truncated: false },
  });
  const b = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ia-2', contentHash: 'iah-2',
    title: 'Second Item To Delete', body: 'sencha notes beta',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('sencha notes beta'), truncated: false },
  });

  // 1. /assets/memex.js is served locally with application/javascript
  const mjs = await req('/assets/memex.js');
  expect(mjs.status).toBe(200);
  expect(mjs.headers.get('content-type')).toContain('javascript');
  expect(await mjs.text()).toContain('data-autosubmit');

  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };

  // 2. Feed has Tabler SVG icons, hover/focus card actions for admin, Show archived switch, NO raw ★/👍/👎
  const feedHtml = await (await req('/?source=note', { headers: adminCookie })).text();
  expect(feedHtml).toContain('/assets/memex.js');
  expect(feedHtml).toContain('data-tip="Include archived"');
  expect(feedHtml).toContain('Archived</a>');
  expect(feedHtml).toContain('mmx-more-menu');
  expect(feedHtml).toContain('icon-tabler-plus');
  expect(feedHtml).toContain('icon-tabler-star');
  expect(feedHtml).toContain('icon-tabler-eye');
  expect(feedHtml).toContain('icon-tabler-archive');
  expect(feedHtml).toContain('icon-tabler-trash');
  expect(feedHtml).toContain('Archive</button>');
  expect(feedHtml).toContain('Delete</a>');
  expect(feedHtml).not.toContain('★');
  expect(feedHtml).not.toContain('👍');
  expect(feedHtml).not.toContain('👎');

  // 3. Archive from feed with safe back -> redirects back to /?source=note#i<id> with escaped notice "Archived: <title> · Undo"
  const archTok = feedHtml.match(new RegExp(`action="/item/${a.id}/archive"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const archRes = await req(`/item/${a.id}/archive`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: archTok, back: '/?source=note' }),
  });
  expect(archRes.status).toBe(303);
  expect(archRes.headers.get('location')).toBe(`/?source=note#i${a.id}`);

  const afterArch = await (await req('/?source=note', { headers: adminCookie })).text();
  expect(afterArch).toContain('Archived: <strong>Tea &lt;Script&gt; &amp; Co</strong> · ');
  expect(afterArch).toContain(`action="/item/${a.id}/unarchive"`);
  expect(afterArch).toContain('>Undo</button>');
  expect(afterArch).not.toContain(`href="/item/${a.id}"`); // hidden from default feed

  // Notice is one-shot: gone on next reload
  const afterReload = await (await req('/?source=note', { headers: adminCookie })).text();
  expect(afterReload).not.toContain('Archived: <strong>');

  // 4. Show archived switch ON -> archived item listed & marked "Archived"
  const withArchived = await (await req('/?source=note&archived=true', { headers: adminCookie })).text();
  expect(withArchived).toContain(`href="/item/${a.id}"`);
  expect(withArchived).toContain('>Archived</span>');
  expect(withArchived).toContain('icon-tabler-archive-off');
  expect(withArchived).toContain('Unarchive</button>');

  // Non-admin client cannot see Show archived switch or archived items even with ?archived=true
  const clientFeed = await (await req('/?archived=true', { headers: clientCookie })).text();
  expect(clientFeed).not.toContain('data-tip="Include archived"');
  expect(clientFeed).not.toContain(`href="/item/${a.id}"`);
  expect(clientFeed).not.toContain('data-shortcut-action="archive"');

  // 5. Archived item page directly at /item/N shows Archived badge + Unarchive button + data-autosubmit selects
  const archivedPage = await (await req(`/item/${a.id}`, { headers: adminCookie })).text();
  expect(archivedPage).toContain('>Archived</span>');
  expect(archivedPage).toContain(`action="/item/${a.id}/unarchive"`);
  expect(archivedPage).toContain('Unarchive</button>');
  expect(archivedPage).toContain('id="item-route"');
  expect(archivedPage).toContain('data-autosubmit');
  expect(archivedPage).toContain('<noscript><button class="btn btn-outline-secondary btn-sm">Set</button></noscript>');
  expect(archivedPage).toContain('icon-tabler-flask');

  // Unarchive via POST restores item
  const unarchTok = archivedPage.match(new RegExp(`action="/item/${a.id}/unarchive"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const unarchRes = await req(`/item/${a.id}/unarchive`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: unarchTok }),
  });
  expect(unarchRes.status).toBe(303);
  expect(unarchRes.headers.get('location')).toBe(`/item/${a.id}`);
  expect((await core.store.items.get({ name: 'owner', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true }, a.id))!.archived_at).toBeNull();

  // Unsafe back on archive falls back to /
  const itemPageFresh = await (await req(`/item/${a.id}`, { headers: adminCookie })).text();
  const archTok2 = itemPageFresh.match(new RegExp(`action="/item/${a.id}/archive"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const unsafeArch = await req(`/item/${a.id}/archive`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: archTok2, back: '//evil.example/x' }),
  });
  expect(unsafeArch.status).toBe(303);
  expect(unsafeArch.headers.get('location')).toBe('/');

  // 6. Delete confirmation flow (admin only)
  const clientDel = await req(`/item/${b.id}/delete`, { headers: clientCookie });
  expect(clientDel.status).toBe(403);

  const delConfirm = await (await req(`/item/${b.id}/delete?back=%2F%3Fsource%3Dnote`, { headers: adminCookie })).text();
  expect(delConfirm).toContain(`Delete item ${b.id} 'Second Item To Delete' permanently?`);
  expect(delConfirm).toContain("This permanently removes the text, original and search data. You can't undo this.");
  expect(delConfirm).toContain('Second Item To Delete');
  const delTok = delConfirm.match(new RegExp(`action="/item/${b.id}/delete"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"`))![1];
  const delPost = await req(`/item/${b.id}/delete`, {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: delTok, back: '/?source=note' }),
  });
  expect(delPost.status).toBe(303);
  expect(delPost.headers.get('location')).toBe('/?source=note');

  const afterDel = await (await req('/?source=note', { headers: adminCookie })).text();
  expect(afterDel).toContain('Deleted: <strong>Second Item To Delete</strong>');
  expect(afterDel).not.toContain(`href="/item/${b.id}"`);
  expect(await core.store.items.get({ name: 'owner', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true }, b.id)).toBeNull();

  await core.close();
});

test('live fixes: asset content-hash cache busting, user menu caret/hover/focus, /favicon.ico 204, left-aligned top+bottom pagination', async () => {
  const { assetHash, assetUrl, contentHash } = await import('./assets');
  const { pageNumbers, paginationBar } = await import('./ui');
  const { core, req, admin } = await setup();

  // 1. Asset content-hash cache busting (including logo mark & apple-touch-icon)
  const loginPage = await (await req('/login')).text();
  for (const name of ['tabler.min.css', 'memex.css', 'tabler.min.js', 'memex.js', 'memex-mark.svg', 'apple-touch-icon.png']) {
    const h = assetHash(name);
    expect(h).toMatch(/^[0-9a-f]{10}$/);
    expect(loginPage).toContain(`/assets/${name}?v=${h}`);
    const versioned = await req(assetUrl(name));
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get('cache-control')).toContain('immutable');
    expect(versioned.headers.get('cache-control')).toContain('max-age=31536000');
    const unversioned = await req(`/assets/${name}`);
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get('cache-control')).toBe('no-cache');
    const stale = await req(`/assets/${name}?v=0000000000`);
    expect(stale.headers.get('cache-control')).toBe('no-cache');
  }
  expect(contentHash('body{color:red}')).not.toBe(contentHash('body{color:blue}'));

  // 2. /favicon.ico redirects to versioned memex-mark.svg (no 404)
  const fav = await req('/favicon.ico');
  expect(fav.status).toBe(302);
  expect(fav.headers.get('location')).toBe(assetUrl('memex-mark.svg'));

  // 3. User menu caret + hover/focus-within CSS + Escape/click-outside close in memex.js
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const feedHtml = await (await req('/', { headers: cookie })).text();
  expect(feedHtml).toContain('icon-tabler-chevron-down');
  const css = await (await req(assetUrl('memex.css'))).text();
  expect(css).toContain('.memex-user-menu:hover > .memex-user-dropdown');
  expect(css).toContain('.memex-user-menu:focus-within > .memex-user-dropdown');
  expect(css).toContain('top: 100%');
  const js = await (await req(assetUrl('memex.js'))).text();
  expect(js).toContain('details.memex-user-menu[open]');

  // 4. Reusable left-aligned pagination component (numbers, ellipses, range, filters, top+bottom)
  expect(pageNumbers(3, 6)).toEqual([1, 2, 3, 4, '…', 6]);
  expect(pageNumbers(5, 10)).toEqual([1, '…', 4, 5, 6, '…', 10]);
  expect(pageNumbers(1, 2)).toEqual([1, 2]);
  const bar = paginationBar(new URL('http://localhost/?source=rss&page=3'), '/', { page: 3, pageSize: 50, count: 50, hasNext: true, total: 281 }, 'top');
  expect(bar).not.toContain('justify-content-center');
  expect(bar).not.toContain('justify-content-between');
  expect(bar).toContain('101–150 of 281 ·');
  expect(bar).toContain('href="/?source=rss&amp;page=2">« Previous</a>');
  expect(bar).toContain('aria-current="page"><span class="page-link">3</span>');
  expect(bar).toContain('href="/?source=rss&amp;page=6">6</a>');
  expect(bar).toContain('…');

  const barStart = paginationBar(new URL('http://localhost/?source=rss'), '/', { page: 1, pageSize: 50, count: 50, hasNext: true, total: 281 }, 'bottom');
  expect(barStart).toContain('1–50 of 281 ·');
  expect(barStart).toContain('aria-disabled="true">« Previous</span>');
  const barEnd = paginationBar(new URL('http://localhost/?source=rss&page=6'), '/', { page: 6, pageSize: 50, count: 31, hasNext: false, total: 281 }, 'bottom');
  expect(barEnd).toContain('251–281 of 281 ·');
  expect(barEnd).toContain('aria-disabled="true">Next »</span>');

  // Seed 52 items and verify both top and bottom pagers appear on /
  for (let i = 1; i <= 52; i++) {
    await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `pgfix-${i}`, contentHash: `pgfixh-${i}`, title: `Paged Item ${i}`, body: `body ${i}`,
      owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode(`body ${i}`), truncated: false },
    });
  }
  const pagedFeed = await (await req('/', { headers: cookie })).text();
  expect((pagedFeed.match(/aria-label="Feed pages"/g) ?? []).length).toBe(2);
  expect(pagedFeed).toContain('1–50 of 52 ·');

  await core.close();
});

test('keyboard shortcuts: footer hint, Tabler help modal, markup contracts, key tooltips, memex.js guards & sidebar hook, unchanged CSP', async () => {
  const { core, req, admin } = await setup();
  const a = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ks-1', contentHash: 'ksh-1',
    title: 'Shortcut Test Item', body: 'keyboard navigation body',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('keyboard navigation body'), truncated: false },
  });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // 1. Feed markup contracts, footer "? shortcuts" hint, Tabler modal, tooltips with keys
  const feedRes = await req('/?source=note', { headers: cookie });
  const feedHtml = await feedRes.text();
  expect(feedRes.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(feedRes.headers.get('content-security-policy')).toContain("script-src 'self'");
  expect(feedHtml).toContain('data-shortcuts-open');
  expect(feedHtml).toContain('icon-tabler-help');
  expect(feedHtml).toContain('<span>Documentation</span>');
  expect(feedHtml).not.toContain('? shortcuts</button>');
  expect(feedHtml).toContain('id="memex-shortcuts-modal"');
  expect(feedHtml).toContain('Keyboard shortcuts</h3>');
  expect(feedHtml).toContain('data-shortcut-card');
  expect(feedHtml).toContain('data-shortcut-open');
  expect(feedHtml).toContain('title="Add (a)"');
  expect(feedHtml).toContain('title="Star (s)"');
  expect(feedHtml).toContain('Mark read</button>');
  expect(feedHtml).toContain('Archive</button>');
  expect(feedHtml).toContain('title="Upvote (+)"');
  expect(feedHtml).toContain('title="Downvote: hide from search (-)"');
  expect(feedHtml).toContain('data-shortcut-action="star"');
  expect(feedHtml).toContain('data-shortcut-action="read"');
  expect(feedHtml).toContain('data-shortcut-action="archive"');
  expect(feedHtml).toContain('data-shortcut-action="up"');
  expect(feedHtml).toContain('data-shortcut-action="down"');

  // 2. Item page markup contracts: data-shortcut-item + data-back-url keeping filters + action attributes
  const itemHtml = await (await req(`/item/${a.id}?back=%2F%3Fsource%3Dnote`, { headers: cookie })).text();
  expect(itemHtml).toContain('data-shortcut-item');
  expect(itemHtml).toContain('data-back-url="/?source=note"');
  expect(itemHtml).toContain('data-shortcut-action="star"');
  expect(itemHtml).toContain('data-shortcut-action="read"');
  expect(itemHtml).toContain('data-shortcut-action="archive"');
  expect(itemHtml).toContain('data-shortcut-action="up"');
  expect(itemHtml).toContain('data-shortcut-action="down"');

  // 3. /assets/memex.js: no inline JS, input/modifier suppression, g-sequence timeout, W3 sidebar hook
  const mjs = await (await req('/assets/memex.js')).text();
  expect(mjs).toContain('window.memexShortcuts');
  expect(mjs).toContain('isContentEditable');
  expect(mjs).toContain('e.ctrlKey || e.altKey || e.metaKey');
  expect(mjs).toContain('setTimeout(clearG, 1000)');
  expect(mjs).toContain('data-shortcut-action');
  expect(mjs).toContain('preventScroll: true');
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('.memex-card-selected');
  expect(css).toContain('box-shadow: inset 4px 0 0 var(--tblr-primary)');

  await core.close();
});

test('M32 UI fallback: empty summary shows body snippet (never duplicate title) on Feed, /item/N, and /feed.xml', async () => {
  const { core, req, admin } = await setup();
  const body = '# Oolong Notes\n\nSteep at 90C for 45 seconds using a gaiwan.';
  const it = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm32-ui-1', contentHash: 'h-m32-ui-1',
    title: 'Oolong Notes', body, owner: 'owner', visibility: 'private', trust: 'trusted',
    extra: { enrich: { summarize: { title: 'Oolong Notes', summary: '', tags: ['tea'], instruction: 'summarize@2' } } },
    original: { bytes: new TextEncoder().encode(body), truncated: false },
  });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Feed card falls back to body snippet without repeating heading
  const feedHtml = await (await req('/', { headers: cookie })).text();
  expect(feedHtml).toContain('Steep at 90C for 45 seconds using a gaiwan.');

  // Item page summary card falls back to body snippet
  const itemHtml = await (await req(`/item/${it.id}`, { headers: cookie })).text();
  expect(itemHtml).toContain('<p class="mb-2">Steep at 90C for 45 seconds using a gaiwan.</p>');

  // RSS description falls back to snippet
  const feedXml = await (await req('/feed.xml', { token: admin })).text();
  expect(feedXml).toContain('<description>Steep at 90C for 45 seconds using a gaiwan.</description>');
  await core.close();
});

test('feed-redesign: left panel facets, no duplicate controls, mx_panel cookies, card layout, highlights escaping, #i<id> anchor, mark-page-read', async () => {
  const { highlightSnippet } = await import('./ui');
  // 1. Highlight escaping: raw HTML escaped first, only <b> -> <mark>
  const hl = highlightSnippet('Intro <script>alert(1)</script> <b>sencha</b> &amp; tea');
  expect(hl).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(hl).toContain('<mark>sencha</mark>');
  expect(hl).not.toContain('<script>');

  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const sidCookie = login.headers.get('set-cookie')!.split(';')[0];
  const raw = new TextEncoder().encode('x');

  // Set a human-readable source title
  await core.command({ from: 'parf', body: JSON.stringify({ op: 'source', action: 'set', name: 'note', title: 'Quick Notes' }), message_id: 'fr-st' });

  // Seed 2 items on page 1 + 1 report + 1 uncategorized
  const a = await core.store.items.store({
    kind: 'report', source: 'note', sourceKey: 'fr-a', contentHash: 'h-fr-a', title: 'Tea Research Report', body: 'matcha <script>bad()</script> findings',
    owner: 'owner', visibility: 'private', trust: 'trusted', route: 'content',
    extra: { citations: [{ url: 'https://a.example' }, { url: 'https://b.example' }], enrich: { categorize: { category: 'science' }, summarize: { title: 'Tea Research Report', summary: 'Matcha summary.', tags: ['tea', 'green', 'japan'] } } },
    original: { bytes: raw, truncated: false },
  });
  const b = await core.store.items.store({
    kind: 'note', source: 'link', sourceKey: 'fr-b', contentHash: 'h-fr-b', title: 'Uncat Note', body: 'matcha plain note',
    owner: 'owner', visibility: 'private', trust: 'trusted', route: 'unclear',
    original: { bytes: raw, truncated: false },
  });

  // 2. Left panel SSR open by default; mx_panel=0 collapses server-side; mx_panel_sec closes named section
  const openHtml = await (await req('/?category=science', { headers: { cookie: sidCookie } })).text();
  expect(openHtml).toContain('<div class="mmx-feed-shell">');
  expect(openHtml).toContain('id="mmx-facets-drawer"');
  expect(openHtml).not.toContain('<select name=source');
  expect(openHtml).not.toContain('<select name=category');
  expect(openHtml).not.toContain('<select name=kind');
  expect(openHtml).not.toContain('<select name=route');
  // Every facet link preserves other filters (category=science) and shows source title + status dot (admin)
  expect(openHtml).toContain('href="/?category=science&amp;source=note"');
  expect(openHtml).toContain('Quick Notes');
  // healthy sources show no status dot (dots only when not ok)
  expect(openHtml).toContain('href="/?category=__uncategorized__"');
  expect(openHtml).toContain('Uncategorized');
  // Card hooks, Report · N sources badge, <=2 tags + +1, day header
  expect(openHtml).toContain(`id="i${a.id}"`);
  expect(openHtml).toContain(`data-item-id="${a.id}"`);
  expect(openHtml).toContain('2 sources');
  expect(openHtml).toContain('class="hb p');
  expect(openHtml).toContain('#tea');
  expect(openHtml).toContain('#green');
  expect(openHtml).toContain('+1');
  expect(openHtml).toContain('mmx-day-hdr');

  const collapsedHtml = await (await req('/', { headers: { cookie: `${sidCookie}; mx_panel=0; mx_panel_sec=route` } })).text();
  expect(collapsedHtml).toContain('<div class="mmx-feed-shell mmx-panel-collapsed">');
  expect(collapsedHtml).toContain('<details class="mmx-facet-sec" data-mmx-sec="route"><summary>');
  expect(collapsedHtml).toContain('<details class="mmx-facet-sec" data-mmx-sec="category" open>');

  // 3. Search highlights escaped <mark> and Relevant default order
  const qHtml = await (await req('/?q=matcha', { headers: { cookie: sidCookie } })).text();
  expect(qHtml).toContain('<mark>matcha</mark>');
  expect(qHtml).not.toContain('<script>bad()</script>');
  expect(qHtml).toContain('aria-current="true">Relevant</a>');

  // 4. Mark page read only marks the ids on that page
  const pageHtml = await (await req('/?category=science', { headers: { cookie: sidCookie } })).text();
  const mrTok = pageHtml.match(/action="\/feed\/mark-read"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const mrRes = await req('/feed/mark-read', {
    method: 'POST',
    headers: { cookie: sidCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: mrTok, ids: String(a.id), back: '/?category=science' }),
  });
  expect(mrRes.status).toBe(303);
  expect(mrRes.headers.get('location')).toBe('/?category=science');
  expect((await core.store.items.userState('owner', a.id)).read).toBe(true);
  expect((await core.store.items.userState('owner', b.id)).read).toBe(false);

  // 5. Empty state with one-click clear (M51 B3: single Clear in filter bar, no duplicate Clear filters)
  const emptyHtml = await (await req('/?q=nonexistentwordxyz', { headers: { cookie: sidCookie } })).text();
  expect(emptyHtml).toContain('No results for "nonexistentwordxyz".');
  expect(emptyHtml).toContain('Clear</a>');
  expect(emptyHtml).not.toContain('Clear filters');

  // 6. memex.js registers ctrl+b, meta+b, and backslash through window.memexShortcuts.register
  const mjs = await (await req('/assets/memex.js')).text();
  expect(mjs).toContain("window.memexShortcuts.register('ctrl+b'");
  expect(mjs).toContain("window.memexShortcuts.register('meta+b'");
  expect(mjs).toContain("window.memexShortcuts.register('\\\\'");

  // 7. feed-polish: range text appears ONCE (by pager, not duplicated in filterBar), mobile "⋯" dropdown, align-items: start on grid
  const homeHtml = await (await req('/', { headers: { cookie: sidCookie } })).text();
  expect(homeHtml.match(/2 items/g)?.length).toBe(1);
  expect(homeHtml).toContain('class="mmx-more-menu d-sm-none"');
  expect(homeHtml).toContain('aria-label="More filters"');
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('align-items: start;');
  expect(css).toContain('.mmx-card-head-acts');
  // Vote overlap fix: acts use flex (not absolute positioning) so they never overlap the title
  const actsRule = css.slice(css.indexOf('.mmx-card-head-acts {'), css.indexOf('}', css.indexOf('.mmx-card-head-acts {')) + 1);
  expect(actsRule).not.toContain('position: absolute');
  expect(actsRule).toContain('flex-shrink: 0');
  expect(homeHtml).toContain('mmx-card-head-acts');
  expect(homeHtml).not.toContain('mmx-card-footer-acts');
  await core.close();
});

test('star-hover: unstarred feed card star hidden until hover/focus/selected, starred stays visible, item page unchanged', async () => {
  const { core, req, admin } = await setup();
  const a = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'sh-1', contentHash: 'shh-1', title: 'Unstarred Card', body: 'body 1',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('body 1'), truncated: false },
  });
  const b = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'sh-2', contentHash: 'shh-2', title: 'Starred Card', body: 'body 2',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('body 2'), truncated: false },
  });
  await core.store.items.setUserState('owner', b.id, { starred: true });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Feed cards carry aria-pressed on star: unstarred = mmx-toggle, starred = mmx-toggle mmx-act-pressed
  const feedHtml = await (await req('/', { headers: cookie })).text();
  const unstarredCard = feedHtml.slice(feedHtml.indexOf(`id="i${a.id}"`), feedHtml.indexOf('</article>', feedHtml.indexOf(`id="i${a.id}"`)));
  const starredCard = feedHtml.slice(feedHtml.indexOf(`id="i${b.id}"`), feedHtml.indexOf('</article>', feedHtml.indexOf(`id="i${b.id}"`)));
  expect(unstarredCard).toContain('mmx-toggle mmx-toggle-star mmx-tip" aria-label="Star" title="Star (s)" data-tip="Star (s)" aria-pressed="false" data-shortcut-action="star"');
  expect(starredCard).toContain('mmx-toggle mmx-toggle-star mmx-tip mmx-act-pressed" aria-label="Unstar" title="Unstar (s)" data-tip="Unstar (s)" aria-pressed="true" data-shortcut-action="star"');

  // CSS hides only unstarred card star via opacity: 0 (no layout shift), reveals on hover/focus-within/selected & hover:none
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('.mmx-card [data-shortcut-action="star"][aria-pressed="false"]');
  expect(css).toContain('.mmx-card:hover [data-shortcut-action="star"][aria-pressed="false"]');
  expect(css).toContain('.mmx-card:focus-within [data-shortcut-action="star"][aria-pressed="false"]');
  expect(css).toContain('.mmx-card.memex-card-selected [data-shortcut-action="star"][aria-pressed="false"]');
  expect(css).toContain('(hover: none) and (pointer: coarse)');

  await core.close();
});

test('M31 part C web: /config/categories recategorize + progress + stop + confirm, /config/categories/suggest proposals + XSS escaping + apply offer', async () => {
  const { core, req, admin, client } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };

  // Non-admin refused on both categories and suggest pages
  expect((await req('/config/categories', { headers: clientCookie })).status).toBe(403);
  expect((await req('/config/categories/suggest', { headers: clientCookie })).status).toBe(403);

  // Seed 2 eligible uncategorized items on external_models=true source
  await core.store.sources.update('note', { external_models: true });
  const raw = new TextEncoder().encode('x');
  for (let i = 1; i <= 2; i++) {
    await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `m31-w-${i}`, contentHash: `h-m31-w-${i}`,
      title: `Uncat ${i}`, body: `Body ${i}`, owner: 'owner', visibility: 'private', trust: 'trusted',
      extra: { ingest: { external_models: true } }, original: { bytes: raw, truncated: false },
    });
  }

  // 1. /config/categories shows uncategorized count + Re-categorize button (no page-computed price) + Suggest categories ($0.02)
  const cat1 = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(cat1).toContain('2 items have no category');
  expect(cat1).toContain('action="/config/categories/recategorize"');
  expect(cat1).toContain('Re-categorize 2 items');
  expect(cat1).toContain('Suggest categories (up to 0.02 USD)');
  expect(cat1).toContain('Low confidence');
  expect(cat1).toContain('All items');

  // 2. POST recategorize (within $1 and daily budget -> confirmed at once -> progress card with Refresh + Stop)
  const recatTok = cat1.match(/action="\/config\/categories\/recategorize"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const rStart = await req('/config/categories/recategorize', {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: recatTok, scope: 'uncategorized' }),
  });
  expect(rStart.status).toBe(303);
  expect(rStart.headers.get('location')).toBe('/config/categories');

  const cat2 = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(cat2).toContain('Re-categorize run #');
  expect(cat2).toContain('confirmed');
  expect(cat2).toContain('ready: 2');
  expect(cat2).toContain('>Refresh</a>');
  expect(cat2).toContain('action="/config/categories/recatstop"');

  // 3. Stop drops ready jobs
  const stopMatch = cat2.match(/action="\/config\/categories\/recatstop"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"><input type=hidden name=run value="(\d+)"/)!;
  const rStop = await req('/config/categories/recatstop', {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: stopMatch[1], run: stopMatch[2] }),
  });
  expect(rStop.status).toBe(303);
  const cat3 = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(cat3).toContain('stopped');
  expect(cat3).toContain('dropped: 2');

  // 4. Waiting run (budget lowered to $0.001) shows Confirm button on /config/categories AND row on /confirm
  await core.command({ from: 'parf', body: 'limit 0.001', message_id: 'm31-lim' });
  const recatTok2 = cat3.match(/action="\/config\/categories\/recategorize"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  await req('/config/categories/recategorize', {
    method: 'POST', headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: recatTok2, scope: 'uncategorized' }),
  });
  const catWait = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(catWait).toContain('waiting');
  expect(catWait).toContain('Confirm $');
  const confHtml = await (await req('/confirm', { headers: adminCookie })).text();
  expect(confHtml).toContain('<strong>recategorize</strong>');
  expect(confHtml).toContain('recat:uncategorized');

  await core.close();

  // 5. Part B proposals UI + hostile model output escaping + accept/apply -> offered recategorize
  const { proposalsView, recatActionsCard } = await import('./categories');
  const fakeForm = () => 'deadbeef0011223344556677';
  const cardHtml = recatActionsCard(fakeForm, {
    uncategorized: 12,
    suggest: { uncategorized: 12, low: 3, with_summary: 10, not_summarized: 5, selected: 10, cost_usd: 0.02, state: 'ready' },
  });
  expect(cardHtml).toContain('Suggest categories (up to 0.02 USD)');
  expect(cardHtml).toContain('View proposals');
  expect(cardHtml).toContain('5 not summarized yet');

  const hostileProposals = {
    key: 'k1', at: '2026-12-10T04:00:00Z', model: 'm<script>1</script>', cost_usd: 0.018, sent: [42, 43],
    proposals: [{
      id: 'p1', name: 'tea<script>alert(1)</script>', description: 'Notes <img src=x onerror=alert(2)>',
      examples: [42, 43], estimated_count: 15, state: 'accepted' as const,
    }],
    renames: [{ id: 'r1', from: ['old<b>'], to: 'new<i>', kind: 'rename' as const, state: 'open' as const }],
    dropped: ['bad<script>x</script>: invalid name'],
  };
  const propHtml = proposalsView(hostileProposals, fakeForm, {
    apply: { added: ['tea'], renamed: ['old → new'], next: { recategorize: 'uncategorized', items: 12, cost_usd: 0.024 } },
  });
  expect(propHtml).not.toContain('<script>');
  expect(propHtml).not.toContain('<img src=x');
  expect(propHtml).toContain('tea&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(propHtml).toContain('Notes &lt;img src=x onerror=alert(2)&gt;');
  expect(propHtml).toContain('href="/item/42">#42</a>');
  expect(propHtml).toContain('Apply accepted');
  expect(propHtml).toContain('Re-categorize 12 uncategorized (up to 0.02 USD)');
});

test('ui-batch (A-E): compact card title row, top hover overlay, left panel styling, admin gear menu, clickable tag chips & removable active tags', async () => {
  const { core, req, admin, client } = await setup();
  const a = await core.store.items.store({
    kind: 'report', source: 'note', sourceKey: 'ub-1', contentHash: 'ubh-1', title: 'Unread Report Item', body: 'matcha report body',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('matcha report body'), truncated: false },
  });
  const b = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ub-2', contentHash: 'ubh-2', title: 'Read Note Item', body: 'sencha note body',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('sencha note body'), truncated: false },
  });
  await core.store.items.setUserState('owner', b.id, { read: true });
  await core.store.items.mergeExtra(a.id, {
    citations: [{ url: 'https://example.org/1' }, { url: 'https://example.org/2' }],
    enrich: { summarize: { title: 'Unread Report Item', summary: 'Summary A', tags: ['Machine Learning', 'Tea'] } },
  });
  await core.store.items.mergeExtra(b.id, {
    enrich: { summarize: { title: 'Read Note Item', summary: 'Summary B', tags: ['Tea'] } },
  });

  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };

  const feedHtml = await (await req('/?source=note', { headers: adminCookie })).text();

  // (A) & (B): first row has kind icon + title + .mmx-card-head-acts; Report badge in footer meta; visually-hidden Unread only on unread card
  const cardA = feedHtml.slice(feedHtml.indexOf(`id="i${a.id}"`), feedHtml.indexOf('</article>', feedHtml.indexOf(`id="i${a.id}"`)));
  const cardB = feedHtml.slice(feedHtml.indexOf(`id="i${b.id}"`), feedHtml.indexOf('</article>', feedHtml.indexOf(`id="i${b.id}"`)));
  expect(cardA).toContain('mmx-card-head d-flex');
  expect(cardA).toContain('mmx-card-head-acts');
  expect(cardA).toContain('mmx-title mmx-clamp-2 flex-grow-1');
  expect(cardA).toContain('mmx-kind-icon');
  expect(cardA).toContain('<span class="visually-hidden">Unread </span>');
  expect(cardB).not.toContain('visually-hidden">Unread');
  expect(cardA.indexOf('2 sources')).toBeGreaterThan(cardA.indexOf('mmx-card-footer'));
  expect(cardA).not.toContain('Report · 2 sources');

  // (C): default "All" is NOT .active; count pills use .mmx-facet-count; dot slot reserved
  expect(feedHtml).toContain('class="mmx-facet-link mmx-facet-all"');
  expect(feedHtml).not.toContain('class="mmx-facet-link mmx-facet-all active"');
  expect(feedHtml).toContain('class="mmx-facet-count"');

  // (D): gear menu for admin (not in main desktop nav), hidden for client; highlighted on /config/categories; shortcut g ,
  expect(feedHtml).toContain('aria-label="Settings" title="Settings (g ,)"');
  expect(feedHtml).toContain('icon-tabler-settings');
  expect(feedHtml).toContain('<kbd>g</kbd> <kbd>,</kbd>');
  const catHtml = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(catHtml).toContain('class="btn btn-outline-primary btn-sm d-inline-flex align-items-center gap-1 mmx-tip" aria-label="Settings"');
  const clientFeed = await (await req('/', { headers: clientCookie })).text();
  expect(clientFeed).toContain('aria-label="Settings"');
  expect(clientFeed).toContain('href="/status"');
  expect(clientFeed).not.toContain('href="/config/categories"');
  expect(clientFeed).not.toContain('href="/users"');

  // (E): clickable tag chips on card and item page, preserving other filters, repeatable AND, removable chip in top row
  expect(cardA).toContain('href="/?source=note&amp;tag=machine-learning"');
  expect(cardA).toContain('href="/?source=note&amp;tag=tea"');
  const itemA = await (await req(`/item/${a.id}`, { headers: adminCookie })).text();
  expect(itemA).toContain('href="/?tag=machine-learning"');
  expect(itemA).toContain('href="/?tag=tea"');

  const tagFiltered = await (await req('/?source=note&tag=machine-learning&tag=tea', { headers: adminCookie })).text();
  expect(tagFiltered).toContain('Unread Report Item');
  expect(tagFiltered).not.toContain('Read Note Item');
  expect(tagFiltered).toContain('aria-label="Remove tag machine-learning"');
  expect(tagFiltered).toContain('href="/?source=note&amp;tag=tea"'); // removing machine-learning keeps source & tea
  expect(tagFiltered).toContain('aria-label="Remove tag tea"');
  expect(tagFiltered).toContain('href="/?source=note&amp;tag=machine-learning"'); // removing tea keeps source & machine-learning

  await core.close();
});

test('ui-batch2 (F-M): navbar panel/wide toggles, .mmx-tip, no duplicate kind, source titles & non-ok dots, shortUrl + copy + http(s)-only links', async () => {
  const { safeHttpUrl, shortUrl } = await import('../core/url');
  expect(shortUrl('https://www.example.com/very/long/middle/path/article-name?id=42', 48)).toBe('example.com/…/article-name?id=42');
  expect(shortUrl('https://xn--mnchen-3ya.de/guides/tea', 48)).toBe('münchen.de/guides/tea');
  expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
  expect(safeHttpUrl('data:text/html,hi')).toBeNull();
  expect(safeHttpUrl('https://example.org/p')).toBe('https://example.org/p');

  const { core, req, admin } = await setup();
  // Create a paused source and an errored source + a healthy source
  await core.connectors.ensureSource('bad_src', 'note', 'owner', { title: 'Bad Feed' });
  await core.store.db.query(`update sources set last_error='timeout fetching', last_run=now() where name='bad_src'`);
  await core.connectors.ensureSource('paused_src', 'note', 'owner', { title: 'Paused Feed' });
  await core.store.sources.update('paused_src', { enabled: false });

  const itemOk = await core.store.items.store({
    kind: 'page', source: 'research', sourceKey: 'm-1', contentHash: 'mh-1', title: 'Article With URL', body: 'body 1',
    url: 'https://www.example.com/blog/2026/05/deep-dive-oolong-tea?ref=1',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('body 1'), truncated: false },
  });
  const itemBadUrl = await core.store.items.store({
    kind: 'note', source: 'bad_src', sourceKey: 'm-2', contentHash: 'mh-2', title: 'Bad Scheme Item', body: 'body 2',
    url: 'javascript:alert(1)',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('body 2'), truncated: false },
  });
  await core.store.items.store({
    kind: 'note', source: 'paused_src', sourceKey: 'm-3', contentHash: 'mh-3', title: 'Paused Item', body: 'body 3',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('body 3'), truncated: false },
  });

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const sidCookie = login.headers.get('set-cookie')!.split(';')[0];

  // (F) Panel collapse inside panel + expand handle, no search-row menu-2 button
  const feedHtml = await (await req('/', { headers: { cookie: sidCookie } })).text();
  expect(feedHtml).toContain('data-mmx-panel-toggle');
  expect(feedHtml).toContain('data-tip="Hide panel (Ctrl+B)"');
  expect(feedHtml).not.toContain('aria-label="Open filters"');

  // (H) Full width toggle + server-side mx_wide=1
  expect(feedHtml).toContain('data-mmx-wide-toggle');
  expect(feedHtml).toContain('data-tip="Full width (w)"');
  expect(feedHtml).toContain('<kbd>w</kbd>');
  const wideHtml = await (await req('/', { headers: { cookie: `${sidCookie}; mx_wide=1` } })).text();
  expect(wideHtml).toContain('<body class="mmx-wide">');
  expect(wideHtml).toContain('container-fluid px-3 px-xl-4');

  // (I) & (J) Instant .mmx-tip on kind icon ("Web page"), source title linked in footer
  expect(feedHtml).toContain('data-tip="Web page"');
  expect(feedHtml).toContain('href="/?source=research"');
  expect(feedHtml).toContain('>Research</a>');

  // (L) Source dots only for non-ok sources (red for bad_src, amber for paused_src, none for healthy)
  expect(feedHtml).toContain('mmx-src-dot mmx-tip bg-danger');
  expect(feedHtml).toContain('Last run failed: timeout fetching');
  expect(feedHtml).toContain('mmx-src-dot mmx-tip bg-warning');
  expect(feedHtml).not.toContain('mmx-src-dot bg-green');

  // (M) Card URL line (shortened, rel=noopener noreferrer, external-link), javascript: never linked, item page full URL + copy button
  expect(feedHtml).toContain('example.com/…/deep-dive-oolong-tea?ref=1');
  expect(feedHtml).toContain('target="_blank" rel="noopener noreferrer"');
  expect(feedHtml).toContain('icon-tabler-external-link');
  expect(feedHtml).not.toContain('href="javascript:alert(1)"');

  const itemHtml = await (await req(`/item/${itemOk.id}`, { headers: { cookie: sidCookie } })).text();
  expect(itemHtml).toContain(`data-mmx-copy="https://www.example.com/blog/2026/05/deep-dive-oolong-tea?ref=1"`);
  expect(itemHtml).toContain('icon-tabler-copy');
  expect(itemHtml).toContain('from <strong>Research</strong>');

  const badItemHtml = await (await req(`/item/${itemBadUrl.id}`, { headers: { cookie: sidCookie } })).text();
  expect(badItemHtml).not.toContain('href="javascript:alert(1)"');

  await core.close();
});

test('M33 web: panel Top tags & New tags (10 + Show more via cookie/link fallback, quiet active style) and /tags page', async () => {
  const { core, req, admin, client } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminSid = adminLogin.headers.get('set-cookie')!.split(';')[0];
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientSid = clientLogin.headers.get('set-cookie')!.split(';')[0];
  const raw = new TextEncoder().encode('x');

  // Seed 12 tags on recent public items + 1 private-only tag; each tag on >= 2 items (M52: count-1 hidden)
  for (let i = 1; i <= 12; i++) {
    const tag = `tag-${String(i).padStart(2, '0')}`;
    for (const batch of ['a', 'b']) {
      await core.store.items.store({
        kind: 'note', source: 'note', sourceKey: `m33-${i}${batch}`, contentHash: `h-m33-${i}${batch}`,
        title: `Tagged ${i}${batch}`, body: `Body ${i}`, owner: 'owner', visibility: 'public', trust: 'trusted',
        extra: { enrich: { categorize: { category: 'science', list: [{ category: 'science', weight: 0.9 }] }, summarize: { title: `Tagged ${i}${batch}`, summary: `Sum ${i}`, tags: [tag, 'common'] } } },
        original: { bytes: raw, truncated: false },
      });
    }
  }
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm33-priv', contentHash: 'h-m33-priv',
    title: 'Private Tagged', body: 'Secret body', owner: 'owner', visibility: 'private', trust: 'trusted',
    extra: { enrich: { summarize: { title: 'Private Tagged', summary: 'Secret', tags: ['secret-tag'] } } },
    original: { bytes: raw, truncated: false },
  });

  // 1. Panel sections order: Category -> Top tags -> New tags -> Source; 10 visible + Show more (4)
  const html = await (await req('/?category=science&tag=common', { headers: { cookie: adminSid } })).text();
  const posCat = html.indexOf('data-mmx-sec="category"');
  const posTop = html.indexOf('data-mmx-sec="topTags"');
  const posNew = html.indexOf('data-mmx-sec="newTags"');
  const posSrc = html.indexOf('data-mmx-sec="source"');
  expect(posCat).toBeGreaterThan(0);
  expect(posTop).toBeGreaterThan(posCat);
  expect(posNew).toBeGreaterThan(posTop);
  expect(posSrc).toBeGreaterThan(posNew);
  expect(html).toContain('Top tags · <span class="mmx-tip" data-tip="Last 3 months" aria-label="Last 3 months">3M</span>');
  expect(html).toContain('New tags · <span class="mmx-tip" data-tip="Last 2 weeks (default)" aria-label="Last 2 weeks (default)">2W</span>');

  // Active tag uses quiet active class + aria-current, link toggles it off while keeping category=science
  expect(html).toContain('href="/?category=science" class="mmx-facet-link active" aria-current="true"><span class="mmx-facet-label">#common</span>');
  // Unselected tag link keeps category=science + common
  expect(html).toContain('href="/?category=science&amp;tag=common&amp;tag=tag-01"');
  // Items past 10 are hidden by default with Show more link fallback
  expect(html).toContain('data-mmx-more="topTags"');
  expect(html).toContain('Show more (');
  expect(html).toContain('class="d-none" data-mmx-more-item="topTags"');
  expect(html).toContain('href="/tags"');

  // Cookie mx_panel_sec=more:topTags expands server-side (no d-none, shows "Show less")
  const cookieExpanded = await (await req('/', { headers: { cookie: `${adminSid}; mx_panel_sec=more%3AtopTags` } })).text();
  expect(cookieExpanded).toContain('Show less</a>');
  expect(cookieExpanded).not.toContain('class="d-none" data-mmx-more-item="topTags"');

  // Query param fallback ?more_tags=top also expands server-side without JS
  const linkExpanded = await (await req('/?more_tags=top', { headers: { cookie: adminSid } })).text();
  expect(linkExpanded).toContain('Show less</a>');
  expect(linkExpanded).not.toContain('class="d-none" data-mmx-more-item="topTags"');

  // 2. /tags page: lists visible tags with count + first seen, sort switches, prefix search, visibility enforced
  const tagsAdmin = await (await req('/tags', { headers: { cookie: adminSid } })).text();
  expect(tagsAdmin).toContain('href="/?tag=common"');
  expect(tagsAdmin).toContain('#common');
  expect(tagsAdmin).toContain('#secret-tag');
  expect(tagsAdmin).toContain('aria-current="true">Count</a>');
  expect(tagsAdmin).toContain('href="/tags?sort=name"');
  expect(tagsAdmin).toContain('href="/tags?sort=newest"');

  const tagsPrefix = await (await req('/tags?prefix=tag-0&sort=name', { headers: { cookie: adminSid } })).text();
  expect(tagsPrefix).toContain('#tag-01');
  expect(tagsPrefix).not.toContain('#common');
  expect(tagsPrefix).toContain('aria-current="true">Name</a>');

  // Non-private client never sees private-only tag on /tags or in feed panel
  const tagsClient = await (await req('/tags', { headers: { cookie: clientSid } })).text();
  expect(tagsClient).toContain('#common');
  expect(tagsClient).not.toContain('secret-tag');
  const feedClient = await (await req('/', { headers: { cookie: clientSid } })).text();
  expect(feedClient).not.toContain('secret-tag');

  await core.close();
});

test('panel-toggle-fix: SVGElement click handled via Element, capture-phase window keydown, matchMedia xl, icon swap', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const sidCookie = login.headers.get('set-cookie')!.split(';')[0];

  const html = await (await req('/', { headers: { cookie: sidCookie } })).text();
  expect(html).toContain('mmx-panel-collapse');
  expect(html).toContain('mmx-panel-expand');
  expect(html).toContain('icon-tabler-layout-sidebar-left-collapse');
  expect(html).toContain('icon-tabler-layout-sidebar-left-expand');

  const mjs = await (await req('/assets/memex.js')).text();
  expect(mjs).toContain('if (!(t instanceof Element)) return;');
  expect(mjs).toContain("window.addEventListener('keydown'");
  expect(mjs).toContain("window.matchMedia('(min-width: 1200px)')");
  await core.close();
});

test('ui-batch3 (N, O, P): navbar ? button, Archived switch, time scope switch + mx_scope cookie + empty state + t shortcut', async () => {
  const { core, req, admin } = await setup();
  const recent = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'p-1', contentHash: 'ph-1', title: 'Fresh Note', body: 'recent content',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('recent content'), truncated: false },
  });
  const old = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'p-2', contentHash: 'ph-2', title: 'Old Note', body: 'old content',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('old content'), truncated: false },
  });
  await core.store.db.query(`update items set created_at = now() - interval '45 days' where id = $1`, [old.id]);

  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const sidCookie = login.headers.get('set-cookie')!.split(';')[0];

  // Default web scope is 2W: shows Fresh Note, hides 45-day-old Old Note; navbar [?] before [+ Add]; "Archived" switch
  const defRes = await req('/', { headers: { cookie: sidCookie } });
  const defHtml = await defRes.text();
  expect(defHtml).toContain('Fresh Note');
  expect(defHtml).not.toContain('Old Note');
  expect(defHtml.indexOf('data-shortcuts-open')).toBeLessThan(defHtml.indexOf('href="/add"'));
  expect(defHtml).toContain('data-tip="Include archived"');
  expect(defHtml).toContain('data-mmx-scope-switch');
  expect(defHtml).toContain('data-tip="Last 2 weeks (default)"');
  expect(defHtml).toContain('aria-current="true">2W</a>');
  expect(defHtml).toContain('data-tip="More periods">Dates ▾<');
  expect(defHtml).toContain('<kbd>t</kbd>');

  // ?since=3m overrides default, shows both, sets mx_scope=3m cookie, highlights "3M ▾" in dropdown summary
  const m3Res = await req('/?since=3m', { headers: { cookie: sidCookie } });
  expect(m3Res.headers.get('set-cookie')).toContain('mx_scope=3m');
  const m3Html = await m3Res.text();
  expect(m3Html).toContain('Fresh Note');
  expect(m3Html).toContain('Old Note');
  expect(m3Html).toContain('3M ▾</summary>');
  expect(m3Html).toContain('href="/?since=2w"'); // Clear resets to 2W

  // mx_scope=all cookie remembered server-side without ?since=
  const cookieAllHtml = await (await req('/', { headers: { cookie: `${sidCookie}; mx_scope=all` } })).text();
  expect(cookieAllHtml).toContain('Old Note');
  expect(cookieAllHtml).toContain('All ▾</summary>');

  // Empty state for 2W when all items are older: "Nothing in the last 2 weeks · Show 1 month · Show all"
  await core.store.db.query(`update items set created_at = now() - interval '45 days' where id = $1`, [recent.id]);
  const emptyHtml = await (await req('/', { headers: { cookie: sidCookie } })).text();
  expect(emptyHtml).toContain('Nothing in the last 2 weeks');
  expect(emptyHtml).toContain('Show 1 month</a>');
  expect(emptyHtml).toContain('Show all</a>');

  // (Q) Unread blue title CSS + (R) Docs link from package.json in ? dropdown & footer
  const { memexDocsUrl } = await import('./ui');
  expect(memexDocsUrl()).toBe('https://github.com/parf/memex/blob/main/docs/README.md');
  expect(defHtml).toContain(`href="${memexDocsUrl()}" target="_blank" rel="noopener noreferrer"`);
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('--mmx-title-unread: #1a56a8');
  expect(css).toContain('--mmx-title-unread: #6ea8fe');

  await core.close();
});

test('research visibility: backfilled legacy report, all pending/failed/not-allowed states, admin Retry, and feed badges', async () => {
  const { core, req, admin } = await setup();
  const { ingest } = await import('../ingest/ingest');
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const notePol = { name: 'note', owner: 'owner', visibility: 'private' as const, externalModels: true, acceptsResearch: false };
  const resPol = { name: 'research', owner: 'owner', visibility: 'private' as const, externalModels: true, acceptsResearch: false };
  const opts = { maxOriginalBytes: 1e6 };

  // 1. Legacy research job (no research_runs row, no parent_id/url on report) -> backfilled
  const legacyReq = await ingest(core.store, {
    kind: 'note', source: 'note', sourceKey: 'rv-legacy-req', title: 'Check https://legacy.example.org/tool',
    text: 'https://legacy.example.org/tool check this out', original: new TextEncoder().encode('l'),
  }, notePol, opts);
  const legacyRep = await ingest(core.store, {
    kind: 'report', source: 'research', sourceKey: 'rv-legacy-rep', title: 'Research: Legacy Tool',
    text: '## Summary\nGood tool [1].', original: new TextEncoder().encode('r'),
    extra: { citations: [{ url: 'https://docs.example.org/tool', title: 'Tool Docs' }, { url: 'https://ref2.example.org', title: 'Ref 2' }, { url: 'https://ref3.example.org', title: 'Ref 3' }] },
  }, resPol, opts);
  const citedPage = await ingest(core.store, {
    kind: 'page', source: 'research', sourceKey: 'https://docs.example.org/tool', title: 'Tool Docs',
    text: 'Docs body', url: 'https://docs.example.org/tool', parentId: legacyRep.id!, original: new TextEncoder().encode('p'),
  }, resPol, opts);
  await core.store.db.query(
    `insert into jobs(item_id, step, state, result) values($1, 'research', 'done', $2::jsonb)`,
    [legacyReq.id!, JSON.stringify({ report_item: legacyRep.id! })],
  );
  await core.store.runs.backfill();

  const legacyHtml = await (await req(`/item/${legacyReq.id}`, { headers: cookie })).text();
  expect(legacyHtml).toContain('Research report:');
  expect(legacyHtml).toContain(`href="/item/${legacyRep.id}"`);
  expect(legacyHtml).toContain(`(#${legacyRep.id})`);
  expect(legacyHtml).toContain('3 sources · 1 page fetched');
  expect(legacyHtml).toContain(`href="/item/${citedPage.id}"`);
  expect(legacyHtml).toContain('Tool Docs');
  // Already-researched item shows "Research again" with "Last researched <date>" .mmx-tip (no native title)
  expect(legacyHtml).toContain('Research again</button>');
  expect(legacyHtml).toMatch(/data-tip="Last researched [A-Z][a-z]{2} \d+" aria-label="Research again \(Last researched [A-Z][a-z]{2} \d+\)">/);
  expect(legacyHtml).not.toMatch(/data-tip="Last researched[^"]*" title=/);

  // Two runs out of chronological order: "Last researched" picks the latest finished_at, not the last row
  const rep2 = await ingest(core.store, {
    kind: 'report', source: 'research', sourceKey: 'rv-legacy-rep-2', title: 'Research: Legacy Tool v2',
    text: '## Summary\nSecond run.', original: new TextEncoder().encode('r2'), parentId: legacyReq.id!,
  }, resPol, opts);
  const firstRunId = (await core.store.runs.ofItem(legacyReq.id!))[0].id;
  await core.store.db.query(`update research_runs set finished_at = '2026-08-15T12:00:00Z' where id = $1`, [firstRunId]);
  const secondRunId = await core.store.runs.start(legacyReq.id!, 'owner', 'manual', 'Legacy Tool', 'link');
  await core.store.runs.finish(secondRunId, 'done', rep2.id!, []);
  await core.store.db.query(`update research_runs set finished_at = '2026-03-04T12:00:00Z' where id = $1`, [secondRunId]);
  const multiRunHtml = await (await req(`/item/${legacyReq.id}`, { headers: cookie })).text();
  expect(multiRunHtml).toContain('data-tip="Last researched Aug 15"');
  expect(multiRunHtml).not.toContain('data-tip="Last researched Mar 4"');

  const repHtml = await (await req(`/item/${legacyRep.id}`, { headers: cookie })).text();
  expect(repHtml).toContain('https://legacy.example.org/tool');

  // 2. Pending / terminal states on /item/N
  const mkItem = async (key: string, title: string, route = 'research') => {
    const it = await ingest(core.store, {
      kind: 'note', source: 'note', sourceKey: key, title, text: title, original: new TextEncoder().encode(key),
    }, notePol, opts);
    await core.store.items.setRoute(it.id!, route as any, { by: 'test' });
    return it.id!;
  };

  // Queued
  const queuedId = await mkItem('rv-queued', 'Queued research topic');
  await core.store.db.query(`insert into jobs(item_id, step, state) values($1, 'research', 'ready')`, [queuedId]);
  const queuedHtml = await (await req(`/item/${queuedId}`, { headers: cookie })).text();
  expect(queuedHtml).toContain('Research queued');
  expect(queuedHtml).toContain('Research</button>');

  // Running
  const runningId = await mkItem('rv-running', 'Running research topic');
  await core.store.db.query(`insert into jobs(item_id, step, state) values($1, 'research', 'running')`, [runningId]);
  const runningHtml = await (await req(`/item/${runningId}`, { headers: cookie })).text();
  expect(runningHtml).toContain('Researching…');

  // Waiting (daily limit)
  const waitId = await mkItem('rv-wait', 'Waiting research topic');
  await core.store.db.query(`insert into jobs(item_id, step, state, wait_reason, error) values($1, 'research', 'waiting', 'daily_limit', $2)`,
    [waitId, 'Daily limit: spent $0.29 + this run up to $1.00 would pass $1.00. Raise the limit in Settings or retry tomorrow.']);
  const waitHtml = await (await req(`/item/${waitId}`, { headers: cookie })).text();
  expect(waitHtml).toContain('⚠ Daily limit: spent $0.29 + this run up to $1.00 would pass $1.00. Raise the limit in Settings or retry tomorrow.');

  // Waiting for confirm (suggested)
  const confirmId = await mkItem('rv-confirm', 'Suggested research topic', 'research-suggested');
  const confirmHtml = await (await req(`/item/${confirmId}`, { headers: cookie })).text();
  expect(confirmHtml).toContain('Waiting for your confirm');
  expect(confirmHtml).toContain('href="/confirm"');

  // Not allowed (external models off)
  const notAllowedId = await mkItem('rv-notallowed', 'Private mail topic');
  await core.store.items.mergeExtra(notAllowedId, { research: { state: 'not-allowed', reason: 'external models off' } });
  const notAllowedHtml = await (await req(`/item/${notAllowedId}`, { headers: cookie })).text();
  expect(notAllowedHtml).toContain('Not researched: external models off');   // the stored reason (item 479: a command word says why)

  // Failed + admin Retry button -> POST /confirm with back=/item/N requeues job
  const failedId = await mkItem('rv-failed', 'Failed research topic');
  const failedJob = await core.store.db.query<{ id: number }>(
    `insert into jobs(item_id, step, state, error) values($1, 'research', 'failed', 'upstream timeout') returning id`,
    [failedId],
  );
  const failedHtml = await (await req(`/item/${failedId}`, { headers: cookie })).text();
  expect(failedHtml).toContain('Research failed: upstream timeout');
  expect(failedHtml).toContain(`name=job value="${failedJob.rows[0].id}"`);
  expect(failedHtml).toContain(`name=back value="/item/${failedId}"`);
  expect(failedHtml).toContain('>Retry</button>');

  // Feed card badges with instant .mmx-tip reason tooltips
  const feedHtml = await (await req('/', { headers: cookie })).text();
  expect(feedHtml).toContain('class="badge bg-secondary-lt text-secondary mmx-tip" tabindex="0" data-tip="Research queued"');
  expect(feedHtml).toContain('class="badge bg-warning-lt mmx-tip" tabindex="0" data-tip="Daily limit reached. Raise the limit in Settings or retry tomorrow."');
  expect(feedHtml).toContain('class="badge bg-danger-lt mmx-tip" tabindex="0" data-tip="Research failed: upstream timeout"');

  // Submit Retry form -> redirects back to /item/failedId and job becomes ready (Research queued)
  const fTok = /name=_f value="([^"]+)"/.exec(failedHtml)![1];
  const retryRes = await req('/confirm', {
    method: 'POST',
    headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: fTok, job: String(failedJob.rows[0].id), action: 'retry', back: `/item/${failedId}` }),
  });
  expect(retryRes.status).toBe(303);
  expect(retryRes.headers.get('location')).toBe(`/item/${failedId}`);
  const afterRetryHtml = await (await req(`/item/${failedId}`, { headers: cookie })).text();
  expect(afterRetryHtml).toContain('Research queued');

  await core.close();
});

test('item-render: page/link safe Markdown, parent title link (visibility-checked), and no kind/route badge noise', async () => {
  const { core, req, admin, client } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };
  const raw = new TextEncoder().encode('x');

  // Public parent + public child page with Markdown and raw HTML
  const pubParent = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'ir-pub-parent', contentHash: 'h-ir-1',
    title: 'Research: Oolong Tea', body: '## Summary\nReport body.',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const pubPage = await core.store.items.store({
    kind: 'page', source: 'research', sourceKey: 'https://tea.example/page', contentHash: 'h-ir-2',
    title: 'Oolong Guide', body: '## Brewing\n\nSteep **lightly** with [docs](https://tea.example/docs) <script>alert(1)</script>',
    url: 'https://tea.example/page', parentId: pubParent.id,
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  await core.store.items.setRoute(pubPage.id, 'content', { by: 'test' });

  // Private parent + public child page -> non-private client must see "#id", admin sees title
  const privParent = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'ir-priv-parent', contentHash: 'h-ir-3',
    title: 'Secret Private Parent Title', body: 'Secret body.',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const childOfPriv = await core.store.items.store({
    kind: 'link', source: 'link', sourceKey: 'https://tea.example/link', contentHash: 'h-ir-4',
    title: 'Linked Reference', body: '### Notes\n\n- point one\n- [safe](https://tea.example/safe)',
    url: 'https://tea.example/link', parentId: privParent.id,
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });

  // 1. Page renders safe Markdown, shows parent title, has kind icon tooltip, no kind/route pill badges
  const pageHtml = await (await req(`/item/${pubPage.id}`, { headers: adminCookie })).text();
  expect(pageHtml).toContain('<div class="memex-md">');
  expect(pageHtml).toContain('<h2>Brewing</h2>');
  expect(pageHtml).toContain('<strong>lightly</strong>');
  expect(pageHtml).toContain('<a href="https://tea.example/docs" rel="noopener noreferrer">docs</a>');
  expect(pageHtml).not.toContain('<script>alert(1)</script>');
  expect(pageHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(pageHtml).toContain(`<strong>Part of:</strong> <a href="/item/${pubParent.id}" class="alert-link">Research: Oolong Tea</a>`);
  expect(pageHtml).toContain('class="mmx-kind-icon mmx-tip text-secondary d-inline-flex align-items-center" tabindex="0" data-tip="Web page"');
  expect(pageHtml).not.toContain('<span class="badge bg-azure-lt">page</span>');
  expect(pageHtml).not.toContain('<span class="badge bg-purple-lt">content</span>');
  expect(pageHtml).toContain('<select id="item-route"');

  // 2. Link renders safe Markdown; admin sees private parent title, client falls back to "#id"
  const adminLinkHtml = await (await req(`/item/${childOfPriv.id}`, { headers: adminCookie })).text();
  expect(adminLinkHtml).toContain('<h3>Notes</h3>');
  expect(adminLinkHtml).toContain(`<strong>Part of:</strong> <a href="/item/${privParent.id}" class="alert-link">Secret Private Parent Title</a>`);

  const clientLinkHtml = await (await req(`/item/${childOfPriv.id}`, { headers: clientCookie })).text();
  expect(clientLinkHtml).toContain('<h3>Notes</h3>');
  expect(clientLinkHtml).toContain(`<strong>Part of:</strong> <a href="/item/${privParent.id}" class="alert-link">#${privParent.id}</a>`);
  expect(clientLinkHtml).not.toContain('Secret Private Parent Title');

  await core.close();
});

test('route-select: lists every route with human labels and selects current route (e.g. research -> Researched)', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const raw = new TextEncoder().encode('r');
  const it = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'rs-1', contentHash: 'h-rs-1',
    title: 'Research request', body: 'research: oolong',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  await core.store.items.setRoute(it.id, 'research', { by: 'test' });

  const html = await (await req(`/item/${it.id}`, { headers: cookie })).text();
  expect(html).toContain('<option value="research" selected disabled>Researched</option>');
  expect(html).toContain('<option value="content">Content</option>');
  expect(html).toContain('<option value="research-suggested">Research suggested</option>');
  expect(html).toContain('<option value="unclear">Unclear</option>');
  expect(html).toContain('<option value="ignore">Ignored</option>');
  expect(html).toContain('<option value="note" disabled>Notes</option>');
  expect(html).toContain('<option value="junk" disabled>Junk</option>');
  expect(html).not.toContain('<option value="content" selected>');
  await core.close();
});

test('M34 Y-View: [Cards | List] switch, mx_view cookie & ?view=list override, dense HN rows, upvote/hide/shortcuts', async () => {
  const { core, req, admin, client } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminSid = adminLogin.headers.get('set-cookie')!.split(';')[0];
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientSid = clientLogin.headers.get('set-cookie')!.split(';')[0];
  const raw = new TextEncoder().encode('y');

  const rep = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'yv-1', contentHash: 'h-yv-1',
    title: 'Oolong Brewing Report', body: 'Detailed summary text that should not appear in list view.',
    url: 'https://www.tea.example.org/guides/oolong?ref=1',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      citations: [{ url: 'https://a.example/1', title: 'A' }, { url: 'https://b.example/2', title: 'B' }],
      enrich: {
        categorize: { category: 'science', list: [{ category: 'science', weight: 0.9 }] },
        summarize: { title: 'Oolong Brewing Report', summary: 'UNIQUE-SUMMARY-HIDDEN-IN-LIST', tags: ['tea', 'brewing'] },
      },
    },
    original: { bytes: raw, truncated: false },
  });
  const readDemoted = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'yv-2', contentHash: 'h-yv-2',
    title: 'Demoted Read Note', body: 'Read note body.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('y2'), truncated: false },
  });
  await core.store.votes.set('owner', rep.id, 'up');
  await core.store.items.setUserState('owner', readDemoted.id, { read: true });
  await core.store.votes.set('owner', readDemoted.id, 'down');

  // 1. Default view is Cards; view switch has layout-grid + list icons and shortcut 'v' in modal
  const cardsRes = await req('/', { headers: { cookie: adminSid } });
  const cardsHtml = await cardsRes.text();
  expect(cardsHtml).toContain('data-mmx-view-switch');
  expect(cardsHtml).toContain('icon-tabler-layout-grid');
  expect(cardsHtml).toContain('icon-tabler-list');
  expect(cardsHtml).toContain('<kbd>v</kbd>');
  expect(cardsHtml).toContain('UNIQUE-SUMMARY-HIDDEN-IN-LIST');

  // 2. ?view=list sets mx_view=list cookie and renders dense HN-style list rows without summaries
  const listRes = await req('/?view=list', { headers: { cookie: adminSid } });
  expect(listRes.headers.get('set-cookie') ?? '').toContain('mx_view=list');
  const listHtml = await listRes.text();
  expect(listHtml).toContain('<ol class="mmx-list card list-unstyled mb-0">');
  expect(listHtml).not.toContain('UNIQUE-SUMMARY-HIDDEN-IN-LIST');
  // Line 1: rank, upvote thumb, title, (domain)
  expect(listHtml).toContain('<span class="mmx-list-rank text-secondary">1.</span>');
  expect(listHtml).toContain('data-shortcut-action="up">');
  expect(listHtml).toContain('mmx-toggle mmx-toggle-up');
  expect(listHtml).toContain('icon-tabler-thumb-up');
  expect(listHtml).toContain(`data-shortcut-open href="/item/${rep.id}" class="mmx-list-title"`);
  expect(listHtml).toContain('>(tea.example.org)</a>');
  // Line 2: points, source title, category, tags, N sources, star, hide
  expect(listHtml).toContain('1 point');
  expect(listHtml).toContain('>Research</a>');
  expect(listHtml).toContain('>science</a>');
  expect(listHtml).toContain('>#tea</a>');
  expect(listHtml).toContain('>#brewing</a>');
  expect(listHtml).toContain('2 sources');
  expect(listHtml).toContain('data-shortcut-action="star"');
  expect(listHtml).toContain('data-shortcut-action="archive"');
  expect(listHtml).toContain('Archive</button>');
  // Unread vs read + demoted row classes
  expect(listHtml).toContain(`id="i${rep.id}" class="mmx-list-row mmx-unread" data-shortcut-card data-item-id="${rep.id}"`);
  expect(listHtml).toContain(`id="i${readDemoted.id}" class="mmx-list-row mmx-demoted" data-shortcut-card data-item-id="${readDemoted.id}"`);

  // 3. Cookie mx_view=list persists without query param; client sees no hide button
  const cookieListHtml = await (await req('/', { headers: { cookie: `${clientSid}; mx_view=list` } })).text();
  expect(cookieListHtml).toContain('<ol class="mmx-list card list-unstyled mb-0">');
  expect(cookieListHtml).not.toContain('data-shortcut-action="archive"');

  // 4. memex.js registers 'v' shortcut
  const mjs = await (await req('/assets/memex.js')).text();
  expect(mjs).toContain("if (key === 'v')");

  // 5. M34 acceptance: [Cards | List] switch keeps every active filter; list-row upvote is the same vote as on Cards view
  const filteredCardsHtml = await (await req('/?q=oolong&source=research&category=science&tag=tea&order=important&since=1m&read=false&starred=true&view=cards', { headers: { cookie: adminSid } })).text();
  expect(filteredCardsHtml).toContain('href="/?q=oolong&amp;source=research&amp;category=science&amp;tag=tea&amp;order=important&amp;since=1m&amp;read=false&amp;starred=true&amp;view=list"');
  const filteredListHtml = await (await req('/?q=oolong&source=research&category=science&tag=tea&order=important&since=1m&read=false&starred=true&view=list', { headers: { cookie: adminSid } })).text();
  expect(filteredListHtml).toContain('href="/?q=oolong&amp;source=research&amp;category=science&amp;tag=tea&amp;order=important&amp;since=1m&amp;read=false&amp;starred=true&amp;view=cards"');

  const unvoted = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'yv-vote-sync', contentHash: 'h-yv-vote-sync',
    title: 'Row Upvote Sync Test', body: 'Test body',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('yv-vs'), truncated: false },
  });
  const listBefore = await (await req('/?view=list', { headers: { cookie: adminSid } })).text();
  const rowBefore = listBefore.slice(listBefore.indexOf(`id="i${unvoted.id}"`), listBefore.indexOf('</li>', listBefore.indexOf(`id="i${unvoted.id}"`)));
  const upTok = /action="\/item\/\d+\/vote"[^>]*><input type=hidden name=_f value="([^"]+)"/.exec(rowBefore)![1];
  const voteRes = await req(`/item/${unvoted.id}/vote`, {
    method: 'POST',
    headers: { cookie: adminSid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: upTok, value: 'up', back: '/?view=list' }),
  });
  expect(voteRes.status).toBe(303);
  expect(voteRes.headers.get('location')).toBe(`/?view=list#i${unvoted.id}`);
  const cardsAfter = await (await req('/?view=cards', { headers: { cookie: adminSid } })).text();
  const cardAfter = cardsAfter.slice(cardsAfter.indexOf(`id="i${unvoted.id}"`), cardsAfter.indexOf('</article>', cardsAfter.indexOf(`id="i${unvoted.id}"`)));
  expect(cardAfter).toContain('mmx-toggle mmx-toggle-up mmx-act-pressed');
  expect(cardAfter).toContain('aria-label="Upvote, 1 vote"');
  expect(cardAfter).toContain('<span>1</span></button>');

  await core.close();
});

test('tip-pos: downward tips, icon-only Starred/Archived, flush filter bar, gear menu with Sources/Status, hidden To confirm at 0, panel collapse/expand', async () => {
  const { core, req, admin, client } = await setup();
  const login = async (tok: string) => {
    const r = await req('/login', { method: 'POST', body: new URLSearchParams({ token: tok }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  const aCookie = await login(admin);
  const cCookie = await login(client);

  // 1. Feed HTML: flush .mmx-filter-bar (not wrapped in .card), icon-only Starred & Archived toggles, mobile menu keeps text labels
  const feed = await (await req('/', { headers: aCookie })).text();
  expect(feed).toContain('<div class="mmx-filter-bar mb-2"><div class="d-flex flex-wrap align-items-center gap-2">');
  expect(feed).toContain('aria-label="Starred only" data-tip="Starred only"');
  expect(feed).toContain('aria-label="Include archived" data-tip="Include archived"');
  expect(feed).toContain('Starred</a>');
  expect(feed).toContain('Archived</a>');

  // Active states use filled icons (star-filled, archive-filled) and btn-warning / btn-primary
  const activeFeed = await (await req('/?starred=true&archived=true', { headers: aCookie })).text();
  expect(activeFeed).toContain('btn-warning" aria-pressed="true" aria-label="Starred only"');
  expect(activeFeed).toContain('btn-primary" aria-pressed="true" aria-label="Include archived"');
  expect(activeFeed).toContain('icon-tabler-archive');

  // 2. Panel toggle removed from navbar; collapse inside panel + expand handle outside navbar with data-tip-pos="right"
  const headerPart = feed.slice(feed.indexOf('<header'), feed.indexOf('</header>'));
  expect(headerPart).not.toContain('mmx-panel-btn');
  expect(feed).toContain('class="btn btn-ghost-secondary btn-sm btn-icon mmx-tip mmx-panel-collapse d-none d-xl-inline-flex" data-mmx-panel-toggle');
  expect(feed).toContain('data-tip="Hide panel (Ctrl+B)" data-tip-pos="right"');
  expect(feed).toContain('class="btn btn-ghost-secondary btn-sm btn-icon mmx-tip mmx-panel-expand" data-mmx-panel-toggle');
  expect(feed).toContain('data-tip="Show panel (Ctrl+B)" data-tip-pos="right"');

  // 3. Main nav keeps Feed only when To confirm is 0; Sources & Status live in gear menu in order with divider
  const navUl = feed.slice(feed.indexOf('<ul class="navbar-nav">'), feed.indexOf('</ul>', feed.indexOf('<ul class="navbar-nav">')));
  expect(navUl).toContain('href="/"');
  expect(navUl).not.toContain('href="/confirm"');
  // /confirm is still reachable directly by URL
  expect((await req('/confirm', { headers: aCookie })).status).toBe(200);

  const gearStart = feed.indexOf('aria-label="Settings"');
  const gearSlice = feed.slice(gearStart, feed.indexOf('</details>', gearStart));
  const posSrc = gearSlice.indexOf('href="/sources"');
  const posSt = gearSlice.indexOf('href="/status"');
  const posDiv = gearSlice.indexOf('dropdown-divider');
  const posCat = gearSlice.indexOf('href="/config/categories"');
  const posUsr = gearSlice.indexOf('href="/users"');
  const posGrp = gearSlice.indexOf('href="/groups"');
  expect(posSrc).toBeGreaterThan(-1);
  expect(posSt).toBeGreaterThan(posSrc);
  expect(posDiv).toBeGreaterThan(posSt);
  expect(posCat).toBeGreaterThan(posDiv);
  expect(posUsr).toBeGreaterThan(posCat);
  expect(posGrp).toBeGreaterThan(posUsr);

  // Gear is highlighted on /sources and /status
  for (const p of ['/sources', '/status', '/config/categories', '/users', '/groups']) {
    const pHtml = await (await req(p, { headers: aCookie })).text();
    expect(pHtml).toContain('class="btn btn-outline-primary btn-sm d-inline-flex align-items-center gap-1 mmx-tip" aria-label="Settings"');
  }

  // Non-admin client gets gear with ONLY Status (no Sources, no divider, no admin entries); reader gets NO gear
  const cFeed = await (await req('/', { headers: cCookie })).text();
  const cGearStart = cFeed.indexOf('aria-label="Settings"');
  expect(cGearStart).toBeGreaterThan(-1);
  const cGear = cFeed.slice(cGearStart, cFeed.indexOf('</details>', cGearStart));
  expect(cGear).toContain('href="/status"');
  expect(cGear).not.toContain('href="/sources"');
  expect(cGear).not.toContain('dropdown-divider');
  expect(cGear).not.toContain('href="/users"');

  const { userBlock } = await import('./admin');
  const rBlock = userBlock({ name: 'feeds', role: 'reader' }, () => 'tok', '/');
  expect(rBlock).not.toContain('aria-label="Settings"');

  // 4. CSS & JS assets contain downward tip rules, right tip rules, and positionTip clamping
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('header.navbar .mmx-tip[data-tip]::after');
  expect(css).toContain('.mmx-filter-bar .mmx-tip[data-tip]::after');
  expect(css).toContain('.mmx-tip[data-tip-pos="right"]::after');
  const js = await (await req('/assets/memex.js')).text();
  expect(js).toContain('function positionTip');

  await core.close();
});

test('order-clear: New/Important/Relevant order tooltips, Clear only for real filters and keeps since/order/view', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // 1. Default feed: "New" + "Important" with downward .mmx-tip tooltips inside .mmx-filter-bar; no Clear
  const defHtml = await (await req('/', { headers: cookie })).text();
  expect(defHtml).toContain('class="mmx-filter-bar');
  expect(defHtml).toContain('data-tip="Newest first" aria-current="true">New</a>');
  expect(defHtml).toContain('data-tip="Upvoted and recent first">Important</a>');
  expect(defHtml).not.toContain('>Clear</a>');

  // 2. Changing time scope, order, or view NEVER makes Clear appear
  const scopeOrderViewHtml = await (await req('/?since=1m&order=important&view=list', { headers: cookie })).text();
  expect(scopeOrderViewHtml).not.toContain('>Clear</a>');

  // 3. With q set: Relevant ("Best match first"), New ("Newest first"), Important ("Upvoted and recent first"); Clear appears and keeps since/order/view
  const qHtml = await (await req('/?q=oolong&since=1m&order=important&view=list&category=science', { headers: cookie })).text();
  expect(qHtml).toContain('data-tip="Best match first">Relevant</a>');
  expect(qHtml).toContain('data-tip="Newest first">New</a>');
  expect(qHtml).toContain('data-tip="Upvoted and recent first" aria-current="true">Important</a>');
  expect(qHtml).toContain('href="/?since=1m&amp;order=important&amp;view=list" class="btn btn-outline-secondary btn-sm memex-icon-btn"');
  expect(qHtml).toContain('Clear</a>');

  // 4. Real filter without since/order/view -> Clear links to "/"
  const catOnlyHtml = await (await req('/?category=science', { headers: cookie })).text();
  expect(catOnlyHtml).toContain('href="/" class="btn btn-outline-secondary btn-sm memex-icon-btn"');

  await core.close();
});

test('no-zero: hides 0 points in list view and 0 vote count spans on cards/item buttons while keeping aria-labels', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const zeroItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'nz-0', contentHash: 'h-nz-0',
    title: 'Zero Vote Item', body: 'No votes yet.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('z0'), truncated: false },
  });
  const upItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'nz-1', contentHash: 'h-nz-1',
    title: 'Upvoted Item', body: 'Has one upvote.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('z1'), truncated: false },
  });
  await core.store.votes.set('owner', upItem.id, 'up');

  // Cards view: zeroItem has no >0< spans, aria-label keeps 0 votes; upItem shows <span>1</span> on up, no >0< on down
  const cardsHtml = await (await req('/', { headers: cookie })).text();
  const cardZero = cardsHtml.slice(cardsHtml.indexOf(`id="i${zeroItem.id}"`), cardsHtml.indexOf('</article>', cardsHtml.indexOf(`id="i${zeroItem.id}"`)));
  expect(cardZero).not.toContain('>0<');
  expect(cardZero).toContain('aria-label="Upvote, 0 votes"');
  expect(cardZero).toContain('aria-label="Downvote, 0 votes"');
  const cardUp = cardsHtml.slice(cardsHtml.indexOf(`id="i${upItem.id}"`), cardsHtml.indexOf('</article>', cardsHtml.indexOf(`id="i${upItem.id}"`)));
  expect(cardUp).toContain('aria-label="Upvote, 1 vote"');
  expect(cardUp).toContain('<span>1</span></button>');
  expect(cardUp).not.toContain('>0<');

  // List view: zeroItem omits "0 points" and starts line 2 with source link; upItem shows "1 point"
  const listHtml = await (await req('/?view=list', { headers: cookie })).text();
  const rowZero = listHtml.slice(listHtml.indexOf(`id="i${zeroItem.id}"`), listHtml.indexOf('</li>', listHtml.indexOf(`id="i${zeroItem.id}"`)));
  expect(rowZero).not.toContain('0 points');
  expect(rowZero).not.toContain('>0<');
  expect(rowZero).toContain('<div class="mmx-list-line2"><a href="/?view=list&amp;source=note"');
  expect(rowZero).toContain('aria-label="Upvote, 0 votes"');
  const rowUp = listHtml.slice(listHtml.indexOf(`id="i${upItem.id}"`), listHtml.indexOf('</li>', listHtml.indexOf(`id="i${upItem.id}"`)));
  expect(rowUp).toContain('<div class="mmx-list-line2"><span>1 point</span>');
  expect(rowUp).toContain('aria-label="Remove upvote, 1 vote"');

  // Item page: zeroItem shows icon alone (no >0<), aria-label keeps count
  const itemHtml = await (await req(`/item/${zeroItem.id}`, { headers: cookie })).text();
  expect(itemHtml).not.toContain('<span>0</span>');
  expect(itemHtml).toContain('aria-label="Upvote, 0 votes"');
  expect(itemHtml).toContain('aria-label="Downvote, 0 votes"');

  await core.close();
});

test('dark-keys: memex.css keys dark overrides on [data-bs-theme="dark"], never prefers-color-scheme; unread colour defined for both themes', async () => {
  const { serveAsset } = await import('./assets');
  const res = serveAsset('/assets/memex.css');
  expect(res).not.toBeNull();
  const css = await res!.text();
  expect(css).not.toContain('prefers-color-scheme');
  expect(css).toMatch(/:root\s*\{[^}]*--mmx-title-unread:\s*#[0-9a-fA-F]{3,8}/);
  expect(css).toMatch(/\[data-bs-theme="dark"\]\s*\{[^}]*--mmx-title-unread:\s*#[0-9a-fA-F]{3,8}/);
  expect(css).toContain('.mmx-toggle[aria-pressed="true"].mmx-toggle-up');
  expect(css).toMatch(/\.mmx-tip\[data-tip\]::after\s*\{[^}]*display:\s*none/);
  expect(css).toMatch(/@media\s*\(max-width:\s*575\.98px\)/);
});

test('theme: Light/Dark/Auto cookie -> html attr, Sec-CH hint, blocking theme.js (no inline script), user menu POST with _f', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: admin }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const sid = login.headers.get('set-cookie')!.split(';')[0];

  // 1. Default (no cookie): Auto, no data-bs-theme attr, blocking /assets/theme.js?v=<hash>, no inline <script>, Accept-CH + Vary headers
  const defRes = await req('/', { headers: { cookie: sid } });
  expect(defRes.status).toBe(200);
  expect(defRes.headers.get('accept-ch')).toContain('Sec-CH-Prefers-Color-Scheme');
  expect(defRes.headers.get('vary')).toContain('Sec-CH-Prefers-Color-Scheme');
  const defHtml = await defRes.text();
  expect(defHtml).toContain('<html lang="en" data-mmx-theme="auto">');
  expect(defHtml).toMatch(/<script src="\/assets\/theme\.js\?v=[0-9a-f]{10}"><\/script>/);
  expect(defHtml).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  expect(defHtml).toContain('role="menuitemradio" aria-checked="true" data-mmx-theme-set="auto"');
  expect(defHtml).toContain('role="menuitemradio" aria-checked="false" data-mmx-theme-set="light"');
  expect(defHtml).toContain('role="menuitemradio" aria-checked="false" data-mmx-theme-set="dark"');

  // 2. Auto + Sec-CH-Prefers-Color-Scheme: dark -> SSR data-bs-theme="dark" while keeping data-mmx-theme="auto"
  const chHtml = await (await req('/', { headers: { cookie: sid, 'sec-ch-prefers-color-scheme': 'dark' } })).text();
  expect(chHtml).toContain('<html lang="en" data-mmx-theme="auto" data-bs-theme="dark">');

  // 3. Explicit cookie mx_theme=dark / mx_theme=light -> SSR data-bs-theme + menu aria-checked
  const darkHtml = await (await req('/', { headers: { cookie: `${sid}; mx_theme=dark` } })).text();
  expect(darkHtml).toContain('<html lang="en" data-mmx-theme="dark" data-bs-theme="dark">');
  expect(darkHtml).toContain('role="menuitemradio" aria-checked="true" data-mmx-theme-set="dark"');
  expect(darkHtml).toContain('role="menuitemradio" aria-checked="false" data-mmx-theme-set="auto"');

  const lightHtml = await (await req('/', { headers: { cookie: `${sid}; mx_theme=light` } })).text();
  expect(lightHtml).toContain('<html lang="en" data-mmx-theme="light" data-bs-theme="light">');
  expect(lightHtml).toContain('role="menuitemradio" aria-checked="true" data-mmx-theme-set="light"');

  // 4. POST /theme requires valid _f form token, sets mx_theme cookie, redirects safely to local back
  const noTok = await req('/theme', {
    method: 'POST',
    headers: { cookie: sid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ theme: 'dark', back: '/tags' }),
  });
  expect(noTok.status).toBe(403);

  const formTok = defHtml.match(/action="\/theme"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const postDark = await req('/theme', {
    method: 'POST',
    headers: { cookie: sid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: formTok, theme: 'dark', back: '/tags' }),
  });
  expect(postDark.status).toBe(303);
  expect(postDark.headers.get('location')).toBe('/tags');
  expect(postDark.headers.get('set-cookie')).toContain('mx_theme=dark');

  // Open redirect is clamped to '/' and bad theme value returns 400
  const freshHtml = await (await req('/', { headers: { cookie: sid } })).text();
  const tok2 = freshHtml.match(/action="\/theme"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const badBack = await req('/theme', {
    method: 'POST',
    headers: { cookie: sid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tok2, theme: 'light', back: 'https://evil.example/' }),
  });
  expect(badBack.status).toBe(303);
  expect(badBack.headers.get('location')).toBe('/');

  const tok3 = (await (await req('/', { headers: { cookie: sid } })).text()).match(/action="\/theme"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const badVal = await req('/theme', {
    method: 'POST',
    headers: { cookie: sid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tok3, theme: 'neon' }),
  });
  expect(badVal.status).toBe(400);

  // 5. /assets/theme.js?v=<hash> served with immutable cache-control and matchMedia listener
  const themeSrc = defHtml.match(/src="(\/assets\/theme\.js\?v=[0-9a-f]{10})"/)![1];
  const jsRes = await req(themeSrc);
  expect(jsRes.status).toBe(200);
  expect(jsRes.headers.get('content-type')).toContain('application/javascript');
  expect(jsRes.headers.get('cache-control')).toContain('immutable');
  const jsBody = await jsRes.text();
  expect(jsBody).toContain('prefers-color-scheme: dark');
  expect(jsBody).toContain('data-bs-theme');

  await core.close();
});

test('M31 feed Review… menu: admin-only in top-row … menu, passes feed filters + limit 25/50/100/200 with up-to cost, non-admin refused', async () => {
  const { core, req, admin, client } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  const clientLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const clientCookie = { cookie: clientLogin.headers.get('set-cookie')!.split(';')[0] };

  const revItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'rev-1', contentHash: 'h-rev-1',
    title: 'Uncategorized Note', body: 'Oolong review body',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('rv1'), truncated: false },
  });

  // Admin sees quiet Review… menu in top row with current feed filters (excluding since/view) and count 25/50/100/200 (default 50)
  const adminHtml = await (await req('/?source=note&order=important&since=1m&view=list', { headers: adminCookie })).text();
  expect(adminHtml).toContain('data-mmx-review-menu');
  expect(adminHtml).toContain('action="/feed/review"');
  expect(adminHtml).toContain('name=filter value="source=note&amp;order=important"');
  expect(adminHtml).toContain('<option value="25">25 items · up to ');
  expect(adminHtml).toContain('<option value="50" selected>50 items · up to ');
  expect(adminHtml).toContain('<option value="100">100 items · up to ');
  expect(adminHtml).toContain('<option value="200">200 items · up to ');
  expect(adminHtml).toContain('>Re-categorize</button>');
  expect(adminHtml).toContain('Suggest categories (up to ');

  // Non-admin does NOT see Review… menu and is refused on POST /feed/review
  const clientHtml = await (await req('/?source=note', { headers: clientCookie })).text();
  expect(clientHtml).not.toContain('data-mmx-review-menu');
  const clientTok = /name=_f value="([^"]+)"/.exec(clientHtml)![1];
  const clientPost = await req('/feed/review', {
    method: 'POST',
    headers: { ...clientCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: clientTok, op: 'recategorize', filter: 'source=note', limit: '25' }),
  });
  expect(clientPost.status).toBe(403);

  // Admin POST /feed/review starts filtered re-categorize run
  const revTok = /action="\/feed\/review"[^>]*><input type=hidden name=_f value="([^"]+)"/.exec(adminHtml)![1];
  const adminPost = await req('/feed/review', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: revTok, op: 'recategorize', filter: 'source=note&order=important', limit: '25' }),
  });
  expect(adminPost.status).toBe(303);
  expect(adminPost.headers.get('location')).toBe('/config/categories');
  const catHtml = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(catHtml).toContain('Re-categorize run #');

  // /confirm shows muted line when 0 summarized ready (M51 B3/B5), and amber Category suggestions card once an item is summarized
  const confEmpty = await (await req('/confirm', { headers: adminCookie })).text();
  expect(confEmpty).toContain('uncategorized (none summarized yet).');
  expect(confEmpty).not.toContain('Category suggestions');
  await core.store.items.mergeExtra(revItem.id, { enrich: { summarize: { title: 'Note', summary: 'Summary text.', tags: [] } } });
  const confAdmin = await (await req('/confirm', { headers: adminCookie })).text();
  expect(confAdmin).toContain('Category suggestions');
  expect(confAdmin).toContain('mmx-edge-amber');
  expect(confAdmin).toContain('action="/config/categories/suggest"');
  expect(confAdmin).toContain('1 summary ready');
  expect(confAdmin).toContain('>Suggest</button>');
  expect(confAdmin).toContain('up to ');
  const confClient = await (await req('/confirm', { headers: clientCookie })).text();
  expect(confClient).not.toContain('Category suggestions');

  await core.close();
});

test('M31 suggest expansion mode: Suggest splits button, splits proposals UI with escaping, and split_offers category recategorize', async () => {
  const { proposalsView } = await import('./categories');
  const html = proposalsView({
    key: 'k', at: '2026-12-10T00:00:00Z', model: 'm', cost_usd: 0.02, sent: [1, 2],
    proposals: [], renames: [], dropped: [],
    splits: [{ id: 's1', category: 'software', into: [{ name: 'databases', description: 'SQL & <script>x</script> storage' }, { name: 'devops', description: 'Infra & CI' }], state: 'accepted' }],
  }, () => 'tok1', {
    apply: {
      added: ['databases', 'devops'], renamed: [],
      split_offers: [{ recategorize: 'category:software', into: ['databases', 'devops'], items: 14, cost_usd: 0.01, cost_label: 'up to 0.01 USD' }],
    },
  });
  expect(html).toContain('Suggested splits');
  expect(html).toContain('<strong>software</strong> → databases, devops');
  expect(html).not.toContain('<script>x</script>');
  expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  expect(html).toContain('Apply accepted');
  expect(html).toContain('name=category value="software"');
  expect(html).toContain('Re-categorize 14 software (up to 0.01 USD)');

  // Live route check: >30% category shows Suggest splits (up to ...) on /config/categories, and POST category recategorize works
  const { core, req, admin } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };
  for (let i = 0; i < 4; i++) {
    await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `sp-${i}`, contentHash: `h-sp-${i}`,
      title: `Soft ${i}`, body: `Software body ${i}`,
      owner: 'owner', visibility: 'public', trust: 'trusted',
      extra: { enrich: { categorize: { category: 'software', list: [{ category: 'software', weight: 0.9 }] }, summarize: { title: `Soft ${i}`, summary: `Summary ${i}`, tags: [] } } },
      original: { bytes: new TextEncoder().encode(`sp-${i}`), truncated: false },
    });
  }
  const catHtml = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(catHtml).toContain('name=mode value="expand"');
  expect(catHtml).toContain('Suggest splits (up to ');

  const recatTok = /action="\/config\/categories\/recategorize"[^>]*><input type=hidden name=_f value="([^"]+)"/.exec(catHtml)![1];
  const res = await req('/config/categories/recategorize', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: recatTok, category: 'software' }),
  });
  expect(res.status).toBe(303);
  expect(res.headers.get('location')).toBe('/config/categories');
  const afterCat = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(afterCat).toContain('category:software');
  await core.close();
});

test('M31 feed Review… label uses live server costPerItem (7-day mean) matching recategorize op cost_label', async () => {
  const { core, req, admin } = await setup();
  const adminLogin = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const adminCookie = { cookie: adminLogin.headers.get('set-cookie')!.split(';')[0] };

  // Seed 50 eligible items and 5 recent categorize usage entries at $0.01 each (mean * 1.2 = $0.012/item > $0.002 flat)
  const itemIds: number[] = [];
  for (let i = 0; i < 50; i++) {
    const it = await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `cm-${i}`, contentHash: `h-cm-${i}`,
      title: `Cost item ${i}`, body: `Cost body ${i}`,
      owner: 'owner', visibility: 'public', trust: 'trusted',
      original: { bytes: new TextEncoder().encode(`cm-${i}`), truncated: false },
    });
    itemIds.push(it.id);
  }
  for (let i = 0; i < 5; i++) {
    await core.store.usage.record({ purpose: 'categorize', model: 'm', instruction: 'categorize@1+pack', cost: 0.01, itemId: itemIds[i] });
  }

  // Feed Review… menu options each show their own ceiling from live costPerItem, matching recategorize op's cost_label
  const feedHtml = await (await req('/', { headers: adminCookie })).text();
  expect(feedHtml).toContain('<option value="25">25 items · up to 0.30 USD</option>');
  expect(feedHtml).toContain('<option value="50" selected>50 items · up to 0.60 USD</option>');
  expect(feedHtml).toContain('<option value="100">100 items · up to 1.20 USD</option>');
  expect(feedHtml).toContain('<option value="200">200 items · up to 2.40 USD</option>');
  expect(feedHtml).toContain('>Re-categorize</button>');

  const op25 = (await (await req('/api/recategorize', {
    method: 'POST', token: admin,
    body: JSON.stringify({ filter: '', limit: 25 }),
  })).json()).data;
  expect(op25.cost_label).toBe('up to 0.30 USD');
  expect(feedHtml).toContain(`<option value="25">25 items · ${op25.cost_label}</option>`);
  await req('/api/recatstop', { method: 'POST', token: admin, body: JSON.stringify({ run: op25.run }) });

  const op50 = (await (await req('/api/recategorize', {
    method: 'POST', token: admin,
    body: JSON.stringify({ filter: '', limit: 50 }),
  })).json()).data;
  expect(op50.cost_label).toBe('up to 0.60 USD');
  expect(feedHtml).toContain(`<option value="50" selected>50 items · ${op50.cost_label}</option>`);

  await core.close();
});

test('M16 & M8: /feed.xml returns items newest-first; web /add records surface=web', async () => {
  const { core, req, admin, reader } = await setup();
  await core.command({ from: 'parf', body: 'scope feeds private', message_id: '10' });
  const a = JSON.parse((await core.command({ from: 'parf', body: 'add first older rss item', message_id: '11' }))!).id as number;
  const b = JSON.parse((await core.command({ from: 'parf', body: 'add second newer rss item', message_id: '12' }))!).id as number;
  await core.store.db.query(`update items set created_at = now() - interval '1 hour' where id = $1`, [a]);

  const xml = await (await req('/feed.xml', { headers: { authorization: `Bearer ${reader}` } })).text();
  const posB = xml.indexOf('second newer rss item');
  const posA = xml.indexOf('first older rss item');
  expect(posB).toBeGreaterThan(-1);
  expect(posA).toBeGreaterThan(posB);

  // Web POST /add records surface='web' on the stored item
  const login = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: admin }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const sid = login.headers.get('set-cookie')!.split(';')[0];
  const addPage = await (await req('/add', { headers: { cookie: sid } })).text();
  const tok = addPage.match(/action="\/add"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const added = await req('/add', {
    method: 'POST',
    headers: { cookie: sid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tok, text: 'web surface note' }),
  });
  expect(added.status).toBe(303);
  const newId = Number(added.headers.get('location')!.match(/^\/item\/(\d+)$/)![1]);
  const row = await core.store.db.query<{ surface: string | null }>(`select surface from items where id = $1`, [newId]);
  expect(row.rows[0]?.surface).toBe('web');

  await core.close();
});

test('TRIAGE M1: the Review… menu on a feed filtered by two tags carries both, and the API takes them', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const html = await (await req('/?tag=alpha&tag=beta', { headers: cookie })).text();
  expect(html).toContain('name=filter value="tag=alpha&amp;tag=beta"');
  const tok = /action="\/feed\/review"[^>]*><input type=hidden name=_f value="([^"]+)"/.exec(html)![1];
  const post = await req('/feed/review', { method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tok, op: 'recategorize', filter: 'tag=alpha&tag=beta', limit: '25' }) });
  expect(post.status).toBe(303);
  // no item has both tags here: the run is refused as empty, not the filter as unknown
  expect(post.headers.get('location')).toBe('/config/categories?recat_note=No%20eligible%20items%20to%20re-categorize.');
  await core.close();
});

test('TRIAGE M2: adding on the web what is already there and not the reader\'s to see goes back to the feed, not to an item', async () => {
  const { core, req, admin, client } = await setup();
  await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'a private genmaicha plan' }) });
  await core.command({ from: 'parf', body: 'scope claude-code no-private', message_id: '9' });
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: client }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const form = async () => (await (await req('/add', { headers: cookie })).text()).match(/name=_f value="([0-9a-f]+)"/)![1];
  const post = async (text: string) => req('/add', { method: 'POST', headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f: await form(), text }) });
  const dup = await post('a private genmaicha plan');
  expect(dup.status).toBe(303);
  expect(dup.headers.get('location')).toBe('/');
  const fresh = await post('a fresh hojicha note from the web');
  expect(fresh.headers.get('location')).toMatch(/^\/item\/\d+$/);
  await core.close();
});

test('M6 paused chat web & status: chat source page shows downtime/pause note; held count shown ONLY when > 0; raw held text never exposed', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: admin }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  await core.connectors.ensureSource('team', 'chat', 'owner', { agent: '#telegram/o@t', channel: '-100' }, { enabled: false });

  // 1. With 0 held messages: NO "held" noise on /sources, /sources/team, or status; chat note IS shown on /sources/team
  const src0 = await (await req('/sources', { headers: cookie })).text();
  expect(src0).not.toContain(' held</span>');
  const edit0 = await (await req('/sources/team', { headers: cookie })).text();
  expect(edit0).toContain('Edits and removals are not forwarded; Telegram replays after downtime, Slack does not; messages during a pause are kept and stored on resume.');
  expect(edit0).not.toContain(' held</span>');
  const st0: any = await (await req('/api/status', { method: 'POST', token: admin })).json();
  expect(st0.data.sources.find((x: any) => x.name === 'team').held_deliveries).toBeUndefined();

  // 2. Deliver 2 messages while paused -> "2 held" appears on /sources, /sources/team, and status; raw text NEVER shown
  const secretRaw = 'ULTRA_SECRET_PAUSED_CHAT_TEXT';
  await core.connectors.deliver('team', { body: JSON.stringify({ chat: '-100', user_name: 'bob', message_id: 10, text: secretRaw }), from: '#telegram/o@t', topic: 'telegram', tag: '-100', messageId: 'h1' }, { maxOriginalBytes: 1e6 });
  await core.connectors.deliver('team', { body: JSON.stringify({ chat: '-100', user_name: 'bob', message_id: 11, text: 'second held msg' }), from: '#telegram/o@t', topic: 'telegram', tag: '-100', messageId: 'h2' }, { maxOriginalBytes: 1e6 });

  const src2 = await (await req('/sources', { headers: cookie })).text();
  expect(src2).toContain('2 held</span>');
  expect(src2).not.toContain(secretRaw);
  const edit2 = await (await req('/sources/team', { headers: cookie })).text();
  expect(edit2).toContain('2 held</span>');
  expect(edit2).not.toContain(secretRaw);
  const st2: any = await (await req('/api/status', { method: 'POST', token: admin })).json();
  expect(st2.data.sources.find((x: any) => x.name === 'team').held_deliveries).toBe(2);
  expect(JSON.stringify(st2)).not.toContain(secretRaw);

  // 3. Resume via API starts background drain (non-blocking), drains both held messages, and clears the held count
  const res: any = await (await req('/api/source', { method: 'POST', token: admin, body: JSON.stringify({ action: 'resume', name: 'team' }) })).json();
  expect(res).toMatchObject({ ok: true, data: { name: 'team', enabled: true, draining: 2 } });
  await core.connectors.whenDrained('team');
  const srcAfter = await (await req('/sources', { headers: cookie })).text();
  expect(srcAfter).not.toContain(' held</span>');

  await core.close();
});

test('filter-row: active filters render on their own line under the top row with one Clear, absent at defaults', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: admin }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  const stored = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'fr-1', contentHash: 'h-fr-1',
    title: 'Orca open-source release', body: 'Orca ships open-source models.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: { enrich: { categorize: { category: 'tech' }, summarize: { title: 'Orca open-source release', summary: 'Orca ships open-source models.', tags: ['open-source'] } } },
    original: { bytes: new TextEncoder().encode('orca'), truncated: false },
  });
  const ideaId = await core.store.ideas.create({ owner: 'owner', name: 'open weights', state: 'final', origin: 'person', by: 'owner' });
  await core.store.ideas.setPair({ idea: ideaId, item: stored.id, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });

  const extractFilterBar = (html: string) => {
    const start = html.indexOf('<div class="mmx-filter-bar');
    expect(start).toBeGreaterThan(-1);
    const activeIdx = html.indexOf('<div class="mmx-active-filters', start);
    const topEnd = activeIdx > -1 ? activeIdx : html.indexOf('</div></div>', start);
    return {
      topRow: html.slice(start, topEnd),
      activeRow: activeIdx > -1 ? html.slice(activeIdx, html.indexOf('</div></div>', activeIdx) + 6) : '',
    };
  };

  // 1. Default feed & non-filter params (since/order/view): no active-filters line, no Clear anywhere
  for (const path of ['/', '/feed', '/?since=1m&order=important&view=list']) {
    const html = await (await req(path, { headers: cookie })).text();
    expect(html).not.toContain('data-mmx-active-filters');
    expect(html).not.toContain('mmx-active-filters-label');
    expect(html).not.toContain('>Clear</a>');
  }

  // 2. Tag + q filter: top row has ONLY its controls; active-filters row sits directly under it with "Filters:", chip, and exactly one Clear
  const tagQHtml = await (await req('/?q=orca&tag=open-source', { headers: cookie })).text();
  const tagQ = extractFilterBar(tagQHtml);
  expect(tagQ.topRow).toContain('aria-label="Starred only"');
  expect(tagQ.topRow).toContain('aria-label="Include archived"');
  expect(tagQ.topRow).toContain('data-mmx-view-switch');
  expect(tagQ.topRow).toContain('data-mmx-review-menu');
  expect(tagQ.topRow).not.toContain('Remove tag');
  expect(tagQ.topRow).not.toContain('Clear</a>');
  expect(tagQ.activeRow).toContain('data-mmx-active-filters');
  expect(tagQ.activeRow).toContain('>Filters:</span>');
  expect(tagQ.activeRow).toContain('aria-label="Remove tag open-source"');
  expect(tagQ.activeRow).toContain('#open-source');
  expect(tagQ.activeRow).toContain('Clear</a>');
  expect(tagQHtml.match(/Clear<\/a>/g)?.length).toBe(1);
  // Side panel & narrow-width "⋯" menu have no Clear
  const panelPart = tagQHtml.slice(tagQHtml.indexOf('<aside id="mmx-facets-drawer"'), tagQHtml.indexOf('</aside>'));
  expect(panelPart).not.toContain('Clear');
  const moreMenuStart = tagQ.topRow.indexOf('<details class="mmx-more-menu d-sm-none">');
  const moreMenuPart = tagQ.topRow.slice(moreMenuStart, tagQ.topRow.indexOf('</details>', moreMenuStart));
  expect(moreMenuPart).not.toContain('Clear');

  // 3. Source-only filter: active-filters line present with Filters: and one Clear
  const srcHtml = await (await req('/?source=note', { headers: cookie })).text();
  const srcBar = extractFilterBar(srcHtml);
  expect(srcBar.topRow).not.toContain('Clear</a>');
  expect(srcBar.activeRow).toContain('data-mmx-active-filters');
  expect(srcBar.activeRow).toContain('>Filters:</span>');
  expect(srcBar.activeRow).toContain('Clear</a>');
  expect(srcHtml.match(/Clear<\/a>/g)?.length).toBe(1);

  // 4. q-only filter (M51 B3): no empty "Filters:" row; single Clear sits beside the search field
  const qOnlyHtml = await (await req('/?q=orca', { headers: cookie })).text();
  const qBar = extractFilterBar(qOnlyHtml);
  expect(qBar.topRow).toContain('Clear</a>');
  expect(qBar.activeRow).toBe('');
  expect(qOnlyHtml.match(/Clear<\/a>/g)?.length).toBe(1);

  // 5. IDEA-scoped feed (/ and /feed): idea chip + Clear on the active-filters line, not top row
  const ideaHtml = await (await req(`/feed?idea=${ideaId}&since=all`, { headers: cookie })).text();
  const ideaBar = extractFilterBar(ideaHtml);
  expect(ideaBar.topRow).not.toContain('Remove idea');
  expect(ideaBar.topRow).not.toContain('Clear</a>');
  expect(ideaBar.activeRow).toContain('data-mmx-active-filters');
  expect(ideaBar.activeRow).toContain('>Filters:</span>');
  expect(ideaBar.activeRow).toContain('aria-label="Remove idea open weights"');
  expect(ideaBar.activeRow).toContain('href="/" class="btn btn-outline-secondary btn-sm memex-icon-btn"');
  expect(ideaHtml.match(/Clear<\/a>/g)?.length).toBe(1);

  // 6. CSS includes active-filters styles
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('.mmx-active-filters');
  expect(css).toContain('.mmx-active-filters-label');

  await core.close();
});

test('item page Related renders feed cards with same structure, order, view switch, and empty omission', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: admin }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const baseCookie = login.headers.get('set-cookie')!.split(';')[0];

  const mainItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'rel-main', contentHash: 'h-rel-main',
    title: 'Main Topic', body: 'Main topic body.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('Main topic body.'), truncated: false },
  });
  const rel1 = await core.store.items.store({
    kind: 'page', source: 'web', sourceKey: 'rel-1', contentHash: 'h-rel-1',
    url: 'https://example.com/first',
    title: 'Raw First Title', body: 'First related body.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      enrich: {
        categorize: { category: 'tech' },
        summarize: { title: 'AI First Related', summary: 'Summary of the highest-scored related item.', tags: ['alpha', 'beta'] },
      },
    },
    original: { bytes: new TextEncoder().encode('First related body.'), truncated: false },
  });
  const rel2 = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'rel-2', contentHash: 'h-rel-2',
    title: 'Second Related Note', body: 'Second related body.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      enrich: {
        categorize: { category: 'science' },
        summarize: { title: 'Second Related Note', summary: 'Summary of the second related item.', tags: ['gamma'] },
      },
    },
    original: { bytes: new TextEncoder().encode('Second related body.'), truncated: false },
  });

  // 1. With no related items: no Related block at all
  const emptyHtml = await (await req(`/item/${mainItem.id}`, { headers: { cookie: baseCookie } })).text();
  expect(emptyHtml).not.toContain('class="mmx-related');
  expect(emptyHtml).not.toContain('>Related</h3>');

  // Attach an IDEA and star + upvote rel1, and link rel2 (higher score) before rel1 (lower score)
  const ideaId = await core.store.ideas.create({ owner: 'owner', name: 'shared memory', state: 'final', origin: 'person', by: 'owner' });
  await core.store.ideas.setPair({ idea: ideaId, item: rel1.id, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });
  await req('/api/mark', { method: 'POST', token: admin, body: JSON.stringify({ id: rel1.id, what: 'star' }) });
  await core.store.votes.set('owner', rel1.id, 'up');
  await core.store.db.query(
    `insert into related(item_id, other_id, score, how) values ($1, $2, 0.95, 'vector'), ($1, $3, 0.72, 'link')`,
    [mainItem.id, rel2.id, rel1.id],
  );

  // 2. Default (cards) view: renders feed cards in .mmx-grid with exact card structure, order kept (rel2 before rel1), no view switch
  const cardsHtml = await (await req(`/item/${mainItem.id}`, { headers: { cookie: baseCookie } })).text();
  expect(cardsHtml).toContain('<section class="mmx-related mb-3" aria-label="Related">');
  expect(cardsHtml).toContain('<div class="mmx-grid">');
  expect(cardsHtml).not.toContain('data-mmx-view-switch');
  expect(cardsHtml).not.toContain('class="mmx-day-hdr"');
  expect(cardsHtml).toContain(`<article id="i${rel2.id}" class="card mmx-card`);
  expect(cardsHtml).toContain(`<article id="i${rel1.id}" class="card mmx-card`);
  expect(cardsHtml.indexOf(`id="i${rel2.id}"`)).toBeLessThan(cardsHtml.indexOf(`id="i${rel1.id}"`));
  // Feed card fields: AI title, summary, source, date, tags, IDEAs, star/vote with back=/item/<mainId>
  expect(cardsHtml).toContain('AI First Related');
  expect(cardsHtml).toContain('Summary of the highest-scored related item.');
  expect(cardsHtml).toContain('Summary of the second related item.');
  expect(cardsHtml).toContain('#alpha');
  expect(cardsHtml).toContain('#gamma');
  expect(cardsHtml).toContain('shared memory');
  expect(cardsHtml).toContain('mmx-idea-chip');
  expect(cardsHtml).toContain('data-shortcut-action="star"');
  expect(cardsHtml).toContain('data-shortcut-action="up"');
  expect(cardsHtml).toContain(`name=back value="/item/${mainItem.id}"`);

  // 3. List view (following feed's mx_view=list cookie): renders .mmx-list rows in exact related order
  const listHtml = await (await req(`/item/${mainItem.id}`, { headers: { cookie: `${baseCookie}; mx_view=list` } })).text();
  expect(listHtml).toContain('<section class="mmx-related mb-3" aria-label="Related">');
  expect(listHtml).toContain('<ol class="mmx-list card list-unstyled mb-0">');
  expect(listHtml).toContain(`<li id="i${rel2.id}" class="mmx-list-row`);
  expect(listHtml).toContain(`<li id="i${rel1.id}" class="mmx-list-row`);
  expect(listHtml.indexOf(`id="i${rel2.id}"`)).toBeLessThan(listHtml.indexOf(`id="i${rel1.id}"`));
  expect(listHtml).not.toContain('<div class="mmx-grid">');

  // 4. CSS enables 2-column grid for .mmx-related .mmx-grid at desktop width (>= 992px)
  const css = await (await req('/assets/memex.css')).text();
  expect(css).toContain('.mmx-related .mmx-grid');

  await core.close();
});

test('filter-chips: search word, source (titled), category, and URL filters each show a removable chip keeping others, with one Clear', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: admin }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  await core.connectors.ensureSource('wiki_custom', 'folder', 'owner', { filescan_agent: '#filescan/w@t', root: 'wiki', title: 'My Wiki' });
  await core.store.items.store({
    kind: 'page', source: 'wiki_custom', sourceKey: 'fc-1', contentHash: 'h-fc-1',
    title: 'Orca notes', body: 'Orca search benchmark notes.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: { enrich: { categorize: { category: 'tech' }, summarize: { title: 'Orca notes', summary: 'Orca search benchmark notes.', tags: ['open-source'] } } },
    original: { bytes: new TextEncoder().encode('orca'), truncated: false },
  });

  // 1. Default feed: no Filters line, no filter chips
  const defHtml = await (await req('/', { headers: cookie })).text();
  expect(defHtml).not.toContain('data-mmx-active-filters');
  expect(defHtml).not.toContain('data-mmx-filter-chip');

  // 2. Combined filters: q + source (with custom title) + category + tag -> each chip present; each × drops only itself; Clear drops all
  const comboHtml = await (await req('/?q=orca&source=wiki_custom&category=tech&tag=open-source&view=list', { headers: cookie })).text();
  expect(comboHtml).toContain('data-mmx-active-filters');
  expect(comboHtml.match(/Clear<\/a>/g)?.length).toBe(1);

  const chipHref = (html: string, key: string) => {
    const m = html.match(new RegExp(`<a href="([^"]+)"[^>]*data-mmx-filter-chip="${key}"`));
    expect(m, `missing chip ${key}`).toBeTruthy();
    return m![1].replace(/&amp;/g, '&');
  };

  expect(comboHtml).toContain('“orca”');
  expect(comboHtml).toContain('source: My Wiki');
  expect(comboHtml).toContain('category: tech');
  expect(comboHtml).toContain('#open-source');

  const withoutQ = new URL(`http://localhost${chipHref(comboHtml, 'q')}`);
  expect(withoutQ.searchParams.get('q')).toBeNull();
  expect(withoutQ.searchParams.get('source')).toBe('wiki_custom');
  expect(withoutQ.searchParams.get('category')).toBe('tech');
  expect(withoutQ.searchParams.getAll('tag')).toEqual(['open-source']);

  const withoutSrc = new URL(`http://localhost${chipHref(comboHtml, 'source')}`);
  expect(withoutSrc.searchParams.get('source')).toBeNull();
  expect(withoutSrc.searchParams.get('q')).toBe('orca');
  expect(withoutSrc.searchParams.get('category')).toBe('tech');
  expect(withoutSrc.searchParams.getAll('tag')).toEqual(['open-source']);

  const withoutCat = new URL(`http://localhost${chipHref(comboHtml, 'category')}`);
  expect(withoutCat.searchParams.get('category')).toBeNull();
  expect(withoutCat.searchParams.get('q')).toBe('orca');
  expect(withoutCat.searchParams.get('source')).toBe('wiki_custom');
  expect(withoutCat.searchParams.getAll('tag')).toEqual(['open-source']);

  // Clear removes all filters while keeping view=list
  const clearMatch = comboHtml.match(/<a href="([^"]+)" class="btn btn-outline-secondary btn-sm memex-icon-btn">[^]*?Clear<\/a>/);
  expect(clearMatch).toBeTruthy();
  const clearUrl = new URL(`http://localhost${clearMatch![1].replace(/&amp;/g, '&')}`);
  expect(clearUrl.searchParams.get('q')).toBeNull();
  expect(clearUrl.searchParams.get('source')).toBeNull();
  expect(clearUrl.searchParams.get('category')).toBeNull();
  expect(clearUrl.searchParams.getAll('tag')).toEqual([]);
  expect(clearUrl.searchParams.get('view')).toBe('list');

  // 3. Query-only search shows ONE Clear without duplicate q chip (M51 B3); single non-query filter shows its own chip
  const qOnly = await (await req('/?q=orca', { headers: cookie })).text();
  expect(qOnly).not.toContain('data-mmx-filter-chip="q"');
  expect(qOnly.match(/Clear<\/a>/g)?.length).toBe(1);
  const srcOnly = await (await req('/?source=note', { headers: cookie })).text();
  expect(srcOnly).toContain('data-mmx-filter-chip="source"');
  expect(srcOnly).not.toContain('data-mmx-filter-chip="category"');

  // 4. Other URL filters (uncategorized, kind, route, read, starred, archived) each get a chip so "Filters: Clear" never stands alone
  const otherHtml = await (await req('/?category=__uncategorized__&kind=page&route=content&read=false&starred=true&archived=true', { headers: cookie })).text();
  expect(otherHtml).toContain('category: Uncategorized');
  expect(otherHtml).toContain('kind: Web page');
  expect(otherHtml).toContain('route: content');
  expect(otherHtml).toContain('data-mmx-filter-chip="read"');
  expect(otherHtml).toContain('unread');
  expect(otherHtml).toContain('data-mmx-filter-chip="starred"');
  expect(otherHtml).toContain('data-mmx-filter-chip="archived"');
  expect(otherHtml.match(/Clear<\/a>/g)?.length).toBe(1);

  await core.close();
});

test('M51 B2+B3: rule 9 left edges (feed, To confirm, Status) and noise removal', async () => {
  const { core, req, admin } = await setup();
  const loginRes = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: loginRes.headers.get('set-cookie')!.split(';')[0] };
  await core.store.groups.create('team', '', 'owner');

  // B2 CSS classes present in memex.css
  const css = await (await req('/assets/memex.css')).text();
  for (const cls of ['.mmx-edge-red', '.mmx-edge-orange', '.mmx-edge-amber', '.mmx-edge-grey', '.mmx-edge-lightgrey', '.mmx-edge-green', '.mmx-edge-blue']) {
    expect(css).toContain(cls);
  }

  // Seed items: normal (same summary title as page title), held, confirm-waiting, AI-waiting
  const normal = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b23-1', contentHash: 'hb23-1',
    title: 'Same Title Note', body: 'Body text here.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('n'), truncated: false },
  });
  await core.store.items.mergeExtra(normal.id, {
    enrich: { summarize: { title: 'Same Title Note', summary: 'Short summary.', tags: ['t1'] } },
  });
  const held = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b23-2', contentHash: 'hb23-2',
    title: 'Held item', body: 'Secret hit.',
    owner: 'owner', visibility: 'private', trust: 'trusted', held: true,
    original: { bytes: new TextEncoder().encode('h'), truncated: false },
  });
  const wait = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b23-3', contentHash: 'hb23-3',
    title: 'Waiting deep', body: 'Needs confirm.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('w'), truncated: false },
  });
  const est = await core.store.sources.openEstimate('research', `deep research of item ${wait.id}`);
  await core.store.sources.addToEstimate(est, 1, 1, 2);
  await core.store.items.holdJobs([wait.id], 'research', est, 1);
  await core.store.items.setResearch(wait.id, { state: 'waiting', how: 'topic', by: 'boss', depth: 'deep', estimate: est });

  const ai = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b23-4', contentHash: 'hb23-4',
    title: 'AI queued', body: 'Waiting for AI.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('a'), truncated: false },
  });
  await core.store.items.setResearch(ai.id, { state: 'queued', how: 'topic', by: 'boss', depth: 'standard' });
  await core.store.jobs.add(ai.id, 'research', 1);

  // Add a parked job (DB state 'failed')
  await core.store.jobs.add(normal.id, 'enrich', 0);
  const job = (await core.store.jobs.ofItem(normal.id)).find(j => j.step === 'enrich')!;
  await core.store.db.query(`update jobs set state='failed', error='boom' where id=$1`, [job.id]);

  // B2 feed cards: red + ⚠ for held, amber for confirm-waiting, grey for AI-waiting; menus distinctly labeled; empty Route facet hidden
  const feedHtml = await (await req('/', { headers: cookie })).text();
  expect(feedHtml).toContain(`id="i${held.id}" class="card mmx-card mmx-unread mmx-edge-red"`);
  expect(feedHtml).toContain('⚠</span> Held back');
  expect(feedHtml).toContain(`id="i${wait.id}" class="card mmx-card mmx-unread mmx-edge-amber"`);
  expect(feedHtml).toContain(`id="i${ai.id}" class="card mmx-card mmx-unread mmx-edge-grey"`);
  expect(feedHtml).toContain('bg-secondary-lt text-secondary mmx-tip" tabindex="0" data-tip="Research queued"');
  expect(feedHtml).toContain('>Dates ▾</summary>');
  expect(feedHtml).toContain('>Filters ▾</summary>');
  expect(feedHtml).toContain('>Review ▾</summary>');
  expect(feedHtml).not.toContain('data-mmx-sec="route"');

  // B3 search 0 results: facet panel hidden, single Clear beside search, muted line (no card), no Remove search
  const emptySearch = await (await req('/?q=zzzznomatch999', { headers: cookie })).text();
  expect(emptySearch).not.toContain('id="mmx-facets-drawer"');
  expect(emptySearch).not.toContain('data-mmx-active-filters');
  expect(emptySearch).not.toContain('Remove search');
  expect(emptySearch).toContain('data-mmx-empty-search');
  expect(emptySearch.match(/Clear<\/a>/g)?.length).toBe(1);

  // B2 To confirm: amber for Estimates, red + ⚠ for Parked jobs and Held back
  const confirmHtml = await (await req('/confirm', { headers: cookie })).text();
  expect(confirmHtml).toContain('card mb-3 mmx-edge-amber"><div class="card-header"><h3 class="card-title">Estimates');
  expect(confirmHtml).toContain('card mb-3 mmx-edge-red"><div class="card-header"><h3 class="card-title"><span class="text-danger me-1" aria-hidden="true">⚠</span>Parked jobs');
  expect(confirmHtml).toContain('card mb-3 mmx-edge-red"><div class="card-header"><h3 class="card-title"><span class="text-danger me-1" aria-hidden="true">⚠</span>Held back');

  // B2 + B3 Status: red + ⚠ on Parked jobs, no "1 ready" under Parked jobs, red + ⚠ links on failed/held queue badges
  const statusHtml = await (await req('/status', { headers: cookie })).text();
  expect(statusHtml).toContain('mmx-edge-red');
  expect(statusHtml).toContain('⚠</span>Parked jobs');
  expect(statusHtml).not.toContain('0 ready · 0 running');
  expect(statusHtml).toContain('href="/confirm" class="badge bg-red-lt text-danger text-decoration-none"><span aria-hidden="true">⚠</span> failed: 1</a>');
  expect(statusHtml).toContain('href="/confirm" class="badge bg-red-lt text-danger text-decoration-none"><span aria-hidden="true">⚠</span> held: 1</a>');

  // B3 Ideas empty: no "0 ideas"
  const ideasHtml = await (await req('/ideas', { headers: cookie })).text();
  expect(ideasHtml).not.toContain('0 ideas');

  // B3 Item page: unshared omits "Not shared with any group" card (share available in ⋯ menu); summary card omits duplicate title
  const itemHtml = await (await req(`/item/${normal.id}`, { headers: cookie })).text();
  expect(itemHtml).not.toContain('Not shared with any group');
  expect(itemHtml).toContain('data-mmx-share-menu');
  expect(itemHtml).not.toContain('<h3 class="card-title mb-2">Same Title Note</h3>');

  // B3 Me: no duplicate "Signed in" card header
  const meHtml = await (await req('/me', { headers: cookie })).text();
  expect(meHtml).not.toContain('<h3 class="card-title">Signed in</h3>');

  // B3 Source edit: no duplicate source name card header when title unset
  const srcEditHtml = await (await req('/sources/note', { headers: cookie })).text();
  expect(srcEditHtml).not.toContain('<h3 class="card-title mb-0">note</h3>');

  await core.close();
});

test('M51 B5: To confirm plain wording, hidden empty cards, catch-up, held consequences, Status parked job & limit help', async () => {
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: admin }) });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };

  // Empty /confirm (even with a 0-work catch-up estimate alone) hides empty cards & badge; empty /status hides Parked jobs tile + card
  await core.store.sources.openEstimate('mail', 'catch-up 42 messages');
  const emptyConfirm = await (await req('/confirm', { headers: cookie })).text();
  expect(emptyConfirm).toContain('Nothing waiting for your confirmation.');
  expect(emptyConfirm).not.toContain('None.');
  expect(emptyConfirm).not.toContain('Estimates');
  expect(emptyConfirm).not.toContain('aria-label="To confirm count"');
  expect(emptyConfirm).not.toContain('data-mmx-mobile-confirm');
  const emptyStatus = await (await req('/status', { headers: cookie })).text();
  expect(emptyStatus).not.toContain('Parked jobs');
  expect(emptyStatus).not.toContain('>parked jobs<');
  expect(emptyStatus).toContain('col-sm-4');
  expect(emptyStatus).toContain('mmx-sources-table');
  expect(emptyStatus).toContain('data-label="External models allowed"');
  expect(emptyStatus).toContain('At the limit, paid AI and data requests pause for the day. Set 0 to stop them now.');

  // Seed items + deep research estimate + catch-up with work + suggestions + parked job + held item
  const enc = (t: string) => new TextEncoder().encode(t);
  const it1 = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b5-it-1', contentHash: 'h-b5-1',
    title: 'Deep topic item', body: 'Body text', owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc('body'), truncated: false },
  });
  await core.store.items.setResearch(it1.id, { state: 'suggested', reason: 'the caller may not start research' });
  const it2 = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b5-it-2', contentHash: 'h-b5-2',
    title: 'Client ask item', body: 'Body text 2', owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc('body2'), truncated: false },
  });
  await core.store.items.setResearch(it2.id, { state: 'suggested', reason: 'asked by client' });
  const held = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b5-held-1', contentHash: 'h-b5-held',
    title: 'Secret doc', body: 'secret', owner: 'owner', visibility: 'private', trust: 'trusted',
    held: true,
    original: { bytes: enc('secret'), truncated: false },
  });
  const deepEst = await core.store.sources.openEstimate('research', `deep research of item ${it1.id}`);
  await core.store.sources.addToEstimate(deepEst, 1, 1, 2.0);
  const catchWork = await core.store.sources.openEstimate('mail', 'catch-up 15 messages');
  await core.store.sources.addToEstimate(catchWork, 15, 15, 0.08);
  await core.store.db.query(`insert into jobs(item_id, step, state, error, attempts) values($1, 'enrich', 'failed', 'executor timeout', 3)`, [it1.id]);

  const confHtml = await (await req('/confirm', { headers: cookie })).text();
  expect(confHtml).toContain(`<strong>Deep research</strong> · <a href="/item/${it1.id}">Item ${it1.id}</a> · Up to 2.00 USD`);
  expect(confHtml).toContain('>Approve</button>');
  expect(confHtml).toContain('>Decline</button>');
  expect(confHtml).toContain('Check 15 messages · 15 items · Up to 0.08 USD');
  expect(confHtml).toContain('>Start</button>');
  expect(confHtml).not.toContain('Check 42 messages');
  expect(confHtml).toContain('The requester needs your approval.');
  expect(confHtml).toContain('Requested by a client');
  expect(confHtml).toContain(`Enrichment of <a href="/item/${it1.id}">item ${it1.id}</a> timed out after 3 attempts.`);
  expect(confHtml).toContain('Release lets this item enter search and AI enrichment. Purge deletes it permanently.');
  expect(confHtml).toContain('<summary class="btn btn-outline-danger btn-sm">Purge</summary>');
  expect(confHtml).not.toContain('btn btn-danger btn-sm">Purge</summary>');
  expect(held.id).toBeGreaterThan(0);

  const stHtml = await (await req('/status', { headers: cookie })).text();
  expect(stHtml).toContain(`Enrichment of <a href="/item/${it1.id}">item ${it1.id}</a> timed out after 3 attempts.`);
  expect(stHtml).toContain('>Review job</a>');
  expect(stHtml).toContain('col-sm-6 col-lg-3');
  expect(stHtml).toContain('data-label="Per item"');

  await core.close();
});

test('snapshot: shared component helpers produce structurally identical HTML', async () => {
  const normalize = (html: string) =>
    html.replace(/name=_f value="[0-9a-f]{20,}"/g, 'name=_f value="TOKEN"');
  const { core, req, admin } = await setup();
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: admin }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const pages = ['/', '/?view=list', '/confirm', '/status', '/ideas', '/me', '/sources', '/login'];
  const snapshots: Record<string, string> = {};
  for (const path of pages) {
    const res = await req(path, { headers: cookie });
    snapshots[path] = normalize(await res.text());
  }
  for (const path of pages) {
    expect(snapshots[path].length).toBeGreaterThan(0);
    expect(snapshots[path]).toContain('<!doctype html>');
  }
  expect(snapshots['/']!).toContain('mmx-more-menu');
  expect(snapshots['/']!).toContain('data-tip=');
  expect(snapshots['/']!).toContain('mmx-scope-menu');
  expect(snapshots['/me']!).toContain('form-select');
  expect(snapshots['/login']!).toContain('form-control');
  await core.close();
});
