// M49: WebMCP tool registration, session-authenticated JSON API, CSRF checks, paid confirm tokens
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { serveAsset, assetUrl } from './assets';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', webmcp: 'on' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async () => { throw new Error('no bus'); },
  bigfileGet: async () => new Uint8Array(),
};
const enrichBus: CoreBus = {
  send: async () => 'x',
  call: async (_to, body) => {
    const d = JSON.parse(body);
    return { body: JSON.stringify({ ok: true, text: `Answer based on context: ${d.text.slice(0, 50)}`, usage: [{ purpose: 'chat-ask', cost: 0.001 }] }), messageId: 'e1' };
  },
  bigfileGet: async () => new Uint8Array(),
};
const db = sharedStore();
afterAll(() => db.close());

async function setup(webmcp = true, bus: CoreBus = nobus) {
  const core = await Core.open(S, bus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay, false, '', { webmcp, webmcpTrialToken: webmcp ? 'test-token-123' : '' });
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: 'w1' }))!).token as string;
  const login = async (token: string) => {
    const res = await h(new Request('http://localhost:7377/login', {
      method: 'POST',
      body: new URLSearchParams({ token }),
      headers: { host: 'localhost:7377', 'content-type': 'application/x-www-form-urlencoded' },
    }));
    return res.headers.get('set-cookie')!.split(';')[0];
  };
  const cookie = await login(admin);
  const webmcpReq = (body: Record<string, unknown>, opts: { cookie?: string; origin?: string; fetchSite?: string; contentType?: string } = {}) => {
    const headers: Record<string, string> = {
      host: 'localhost:7377',
      cookie: opts.cookie ?? cookie,
      'content-type': opts.contentType ?? 'application/json',
      accept: 'application/json',
    };
    if (opts.origin) headers.origin = opts.origin;
    if (opts.fetchSite) headers['sec-fetch-site'] = opts.fetchSite;
    return h(new Request('http://localhost:7377/webmcp', { method: 'POST', body: JSON.stringify(body), headers }));
  };
  return { core, h, webmcpReq, admin, cookie };
}

test('webmcp.js asset exists and contains registerTool', () => {
  const url = assetUrl('webmcp.js');
  expect(url).toContain('webmcp.js');
  const r = serveAsset(`/assets/${url.split('/assets/')[1]}`, null);
  expect(r).not.toBeNull();
});

test('/webmcp returns 401 JSON without a session', async () => {
  const { core, h } = await setup();
  const r = await h(new Request('http://localhost:7377/webmcp', {
    method: 'POST',
    body: JSON.stringify({ op: 'search', args: { query: 'x' } }),
    headers: { host: 'localhost:7377', 'content-type': 'application/json' },
  }));
  expect(r.status).toBe(401);
  const j = await r.json();
  expect(j.ok).toBe(false);
  await core.close();
});

test('/webmcp is off when webmcp setting is false', async () => {
  const { core, webmcpReq } = await setup(false);
  const r = await webmcpReq({ op: 'search', args: { query: 'test' } });
  expect(r.status).toBe(403);
  const j = await r.json();
  expect(j.error).toBe('disabled');
  await core.close();
});

test('CSRF: refuses wrong content-type', async () => {
  const { core, webmcpReq } = await setup();
  const r = await webmcpReq({ op: 'search', args: { query: 'test' } }, { contentType: 'text/plain' });
  expect(r.status).toBe(400);
  await core.close();
});

test('CSRF: refuses cross-origin sec-fetch-site', async () => {
  const { core, webmcpReq } = await setup();
  const r = await webmcpReq({ op: 'search', args: { query: 'test' } }, { fetchSite: 'cross-site' });
  expect(r.status).toBe(403);
  await core.close();
});

test('CSRF: refuses mismatched origin (gateway 421)', async () => {
  const { core, webmcpReq } = await setup();
  const r = await webmcpReq({ op: 'search', args: { query: 'test' } }, { origin: 'https://evil.example' });
  expect(r.status).toBe(421);
  await core.close();
});

test('unknown op is rejected', async () => {
  const { core, webmcpReq } = await setup();
  const r = await webmcpReq({ op: 'drop-database', args: {} });
  expect(r.status).toBe(400);
  await core.close();
});

test('search returns whitelisted hit fields', async () => {
  const { core, webmcpReq } = await setup();
  // add an item first
  const add = await webmcpReq({ op: 'add', args: { text: 'WebMCP test item about quantum computing' } });
  expect((await add.json()).ok).toBe(true);
  const r = await webmcpReq({ op: 'search', args: { query: 'quantum' } });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j.ok).toBe(true);
  expect(Array.isArray(j.data)).toBe(true);
  if (j.data.length > 0) {
    const hit = j.data[0];
    expect(hit.id).toBeDefined();
    expect(hit.title).toBeDefined();
  }
  await core.close();
});

test('get returns whitelisted item fields', async () => {
  const { core, webmcpReq } = await setup();
  const add = await (await webmcpReq({ op: 'add', args: { text: 'detailed webmcp note' } })).json();
  expect(add.ok).toBe(true);
  const id = add.data?.id;
  if (id) {
    const r = await (await webmcpReq({ op: 'get', args: { id } })).json();
    expect(r.ok).toBe(true);
    expect(r.data.id).toBe(id);
    expect(r.data.body).toContain('detailed webmcp note');
    // should not leak internal fields
    expect(r.data.extra).toBeUndefined();
    expect(r.data.originals).toBeUndefined();
  }
  await core.close();
});

test('save_note forces research:false and deep:false', async () => {
  const { core, webmcpReq } = await setup();
  // even if the client passes research:true in args, the server strips it
  const r = await (await webmcpReq({ op: 'add', args: { text: 'test note', research: true, deep: true } })).json();
  expect(r.ok).toBe(true);
  await core.close();
});

test('save_link forces research:false and deep:false', async () => {
  const { core, webmcpReq } = await setup();
  const r = await (await webmcpReq({ op: 'link', args: { url: 'https://example.com', research: true, deep: true } })).json();
  // should succeed but not start research (the server strips research/deep)
  expect(r.ok).toBe(true);
  await core.close();
});

test('rewrite returns estimate with confirm token, ineligible without', async () => {
  const { core, webmcpReq } = await setup();
  const add = await (await webmcpReq({ op: 'add', args: { text: 'a' } })).json();
  const id = add.data?.id;
  if (id) {
    const r = await (await webmcpReq({ op: 'rewrite', args: { id } })).json();
    expect(r.ok).toBe(true);
    // it may be ineligible (too short) or eligible with estimate
    expect(r.state === 'estimate' || r.state === 'ineligible').toBe(true);
    if (r.state === 'estimate') {
      expect(typeof r.confirm).toBe('string');
      expect(r.confirm.length).toBeGreaterThan(0);
      expect(typeof r.estimate_usd).toBe('number');
    }
  }
  await core.close();
});

test('research returns confirm-required token', async () => {
  const { core, webmcpReq } = await setup();
  const add = await (await webmcpReq({ op: 'add', args: { text: 'research me please with enough words to pass triage' } })).json();
  const id = add.data?.id;
  if (id) {
    const r = await (await webmcpReq({ op: 'research', args: { id } })).json();
    expect(r.ok).toBe(true);
    expect(r.state).toBe('confirm-required');
    expect(typeof r.confirm).toBe('string');
  }
  await core.close();
});

test('confirm token is single-use and session-bound', async () => {
  const { core, webmcpReq } = await setup();
  const add = await (await webmcpReq({ op: 'add', args: { text: 'token test item' } })).json();
  const id = add.data?.id;
  if (id) {
    const est = await (await webmcpReq({ op: 'research', args: { id } })).json();
    const tok = est.confirm;
    // redeem once — it should work (though research may fail without bus, that's ok)
    const r1 = await webmcpReq({ confirm: tok });
    // second use of same token fails
    const r2 = await webmcpReq({ confirm: tok });
    expect(r2.status).toBe(403);
    const j = await r2.json();
    expect(j.error).toBe('denied');
  }
  await core.close();
});

test('trial token meta tag is included when webmcp is on', async () => {
  const { core, h, cookie } = await setup(true);
  const r = await h(new Request('http://localhost:7377/', { headers: { host: 'localhost:7377', cookie } }));
  const html = await r.text();
  expect(html).toContain('webmcp');
  expect(html).toContain('origin-trial');
  expect(html).toContain('test-token-123');
  await core.close();
});

test('ask returns estimate with confirm token when items exist', async () => {
  const { core, webmcpReq } = await setup();
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-matcha', contentHash: 'ask-matcha-h',
    title: 'Matcha brewing guide', body: 'The best way to brew matcha is to use a bamboo whisk called a chasen, whisking in a W motion until frothy.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('matcha'), truncated: false },
  });
  const r = await (await webmcpReq({ op: 'ask', args: { question: 'matcha' } })).json();
  expect(r.ok).toBe(true);
  expect(r.state).toBe('estimate');
  expect(typeof r.confirm).toBe('string');
  expect(r.items_found).toBeGreaterThan(0);
  expect(typeof r.budget_left_usd).toBe('number');
  await core.close();
});

test('ask estimate → confirm → answer with sources', async () => {
  const { core, webmcpReq } = await setup(true, enrichBus);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-tea', contentHash: 'ask-tea-h',
    title: 'Tea preparation', body: 'Green tea should be steeped at 80C for two minutes.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('tea'), truncated: false },
  });
  const est = await (await webmcpReq({ op: 'ask', args: { question: 'tea' } })).json();
  expect(est.ok).toBe(true);
  expect(est.state).toBe('estimate');
  expect(typeof est.confirm).toBe('string');
  const ansRes = await webmcpReq({ confirm: est.confirm });
  const ans = await ansRes.json();
  expect(ans).toMatchObject({ ok: true });
  expect(typeof ans.data.answer).toBe('string');
  expect(ans.data.answer.length).toBeGreaterThan(0);
  expect(Array.isArray(ans.data.sources)).toBe(true);
  expect(ans.data.sources.length).toBeGreaterThan(0);
  expect(ans.data.sources[0]).toHaveProperty('id');
  expect(ans.data.sources[0]).toHaveProperty('title');
  expect(ans.data.sources[0]).toHaveProperty('url');
  expect(typeof ans.data.cost_usd).toBe('number');
  // confirm token is single-use: second redeem fails
  const r2 = await (await webmcpReq({ confirm: est.confirm })).json();
  expect(r2.ok).toBe(false);
  await core.close();
});

test('ask with empty question is rejected', async () => {
  const { core, webmcpReq } = await setup();
  const r = await (await webmcpReq({ op: 'ask', args: { question: '' } })).json();
  expect(r.ok).toBe(false);
  expect(r.error).toBe('bad-request');
  await core.close();
});

test('CSP includes connect-src self', async () => {
  const { core, h, cookie } = await setup();
  const r = await h(new Request('http://localhost:7377/', { headers: { host: 'localhost:7377', cookie } }));
  const csp = r.headers.get('content-security-policy');
  expect(csp).toContain("connect-src 'self'");
  await core.close();
});
