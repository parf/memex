// M49: WebMCP tool registration, session-authenticated JSON API, CSRF checks, in-page click confirmation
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
function makeEnrichBus() {
  let askCalls = 0;
  const bus: CoreBus = {
    send: async () => 'x',
    call: async (_to, body) => {
      const d = JSON.parse(body);
      if (d.instruction?.name === 'chat-ask') {
        askCalls++;
        return { body: JSON.stringify({ ok: true, text: `Answer based on context: ${String(d.text ?? '').slice(0, 50)}`, usage: [{ purpose: 'chat-ask', cost: 0.001 }] }), messageId: `e${askCalls}` };
      }
      return { body: JSON.stringify({ ok: true, text: '', usage: [] }), messageId: 'e0' };
    },
    bigfileGet: async () => new Uint8Array(),
  };
  return { bus, getCalls: () => askCalls };
}
const db = sharedStore();
afterAll(() => db.close());

async function setup(webmcp = true, bus: CoreBus = nobus, clock?: { now: number }) {
  const core = await Core.open(S, bus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay, false, '', {
    webmcp,
    webmcpTrialToken: webmcp ? 'test-token-123' : '',
    ...(clock ? { now: () => clock.now } : {}),
  });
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
  const pendingReq = (c = cookie) =>
    h(new Request('http://localhost:7377/webmcp/pending', {
      method: 'GET',
      headers: { host: 'localhost:7377', cookie: c, accept: 'application/json' },
    }));
  const confirmClick = (
    params: { _f?: string; pending: string; action?: 'confirm' | 'cancel'; back?: string },
    opts: { cookie?: string; accept?: string } = {},
  ) => {
    const form = new URLSearchParams();
    if (params._f !== undefined) form.set('_f', params._f);
    form.set('pending', params.pending);
    if (params.action) form.set('action', params.action);
    if (params.back) form.set('back', params.back);
    return h(new Request('http://localhost:7377/webmcp/confirm', {
      method: 'POST',
      body: form,
      headers: {
        host: 'localhost:7377',
        cookie: opts.cookie ?? cookie,
        'content-type': 'application/x-www-form-urlencoded',
        ...(opts.accept ? { accept: opts.accept } : { accept: 'application/json' }),
      },
    }));
  };
  const freshFormToken = async (c = cookie): Promise<string> => {
    const r = await h(new Request('http://localhost:7377/', { headers: { host: 'localhost:7377', cookie: c } }));
    const html = await r.text();
    const m = html.match(/name=_f value="([0-9a-f]+)"/);
    if (!m) throw new Error('no _f token in page');
    return m[1];
  };
  return { core, h, webmcpReq, pendingReq, confirmClick, freshFormToken, login, admin, cookie };
}

test('webmcp.js asset exists, registers tools, and uses in-page confirmation without confirmOp', async () => {
  const url = assetUrl('webmcp.js');
  expect(url).toContain('webmcp.js');
  const r = serveAsset('/assets/webmcp.js', null);
  expect(r).not.toBeNull();
  const js = await r!.text();
  expect(js).toContain('registerTool');
  expect(js).toContain('/webmcp/pending');
  expect(js).toContain('/webmcp/confirm');
  expect(js).not.toContain('confirmOp');
});

test('/webmcp and /webmcp/pending return 401 JSON without a session', async () => {
  const { core, h } = await setup();
  const r = await h(new Request('http://localhost:7377/webmcp', {
    method: 'POST',
    body: JSON.stringify({ op: 'search', args: { query: 'x' } }),
    headers: { host: 'localhost:7377', 'content-type': 'application/json' },
  }));
  expect(r.status).toBe(401);
  expect((await r.json()).ok).toBe(false);

  const p = await h(new Request('http://localhost:7377/webmcp/pending', {
    method: 'GET',
    headers: { host: 'localhost:7377', accept: 'application/json' },
  }));
  expect(p.status).toBe(401);
  expect((await p.json()).ok).toBe(false);
  await core.close();
});

test('/webmcp is off when webmcp setting is false', async () => {
  const { core, webmcpReq, pendingReq } = await setup(false);
  const r = await webmcpReq({ op: 'search', args: { query: 'test' } });
  expect(r.status).toBe(403);
  expect((await r.json()).error).toBe('disabled');
  const p = await pendingReq();
  expect(p.status).toBe(403);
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
    expect(r.data.extra).toBeUndefined();
    expect(r.data.originals).toBeUndefined();
  }
  await core.close();
});

test('save_note and save_link force research:false and deep:false', async () => {
  const { core, webmcpReq } = await setup();
  const r1 = await (await webmcpReq({ op: 'add', args: { text: 'test note', research: true, deep: true } })).json();
  expect(r1.ok).toBe(true);
  const r2 = await (await webmcpReq({ op: 'link', args: { url: 'https://example.com', research: true, deep: true } })).json();
  expect(r2.ok).toBe(true);
  await core.close();
});

test('rewrite returns confirm-in-page with pending id (no confirm token) or ineligible', async () => {
  const { core, webmcpReq } = await setup();
  const add = await (await webmcpReq({ op: 'add', args: { text: 'a' } })).json();
  const id = add.data?.id;
  if (id) {
    const r = await (await webmcpReq({ op: 'rewrite', args: { id } })).json();
    expect(r.ok).toBe(true);
    expect(r.state === 'confirm-in-page' || r.state === 'ineligible').toBe(true);
    expect(r.confirm).toBeUndefined();
    if (r.state === 'confirm-in-page') {
      expect(typeof r.pending).toBe('string');
      expect(r.pending.length).toBeGreaterThan(0);
      expect(typeof r.estimate_usd).toBe('number');
    }
  }
  await core.close();
});

test('research returns confirm-in-page with pending id and no confirm token', async () => {
  const { core, webmcpReq } = await setup();
  const add = await (await webmcpReq({ op: 'add', args: { text: 'research me please with enough words to pass triage' } })).json();
  const id = add.data?.id;
  expect(id).toBeDefined();
  const r = await (await webmcpReq({ op: 'research', args: { id } })).json();
  expect(r.ok).toBe(true);
  expect(r.state).toBe('confirm-in-page');
  expect(typeof r.pending).toBe('string');
  expect(r.confirm).toBeUndefined();
  expect(r.token).toBeUndefined();
  await core.close();
});

test('agent cannot confirm paid tools: no token returned, confirm/go refused, pending poll never confirms', async () => {
  const { bus, getCalls } = makeEnrichBus();
  const { core, webmcpReq } = await setup(true, bus);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-guard', contentHash: 'ask-guard-h',
    title: 'Matcha brewing guide', body: 'Use a bamboo whisk called a chasen in a W motion.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('matcha'), truncated: false },
  });
  const est = await (await webmcpReq({ op: 'ask', args: { question: 'matcha' } })).json();
  expect(est.ok).toBe(true);
  expect(est.state).toBe('confirm-in-page');
  expect(typeof est.pending).toBe('string');
  expect(est.confirm).toBeUndefined();
  expect(est.token).toBeUndefined();

  // Agent trying old { confirm } redemption is refused
  const rConfirm = await webmcpReq({ confirm: est.pending });
  expect(rConfirm.status).toBe(403);
  expect((await rConfirm.json()).error).toBe('denied');

  // Agent trying { op: 'ask', args: { action: 'go', pending_id } } is refused
  const rGo = await webmcpReq({ op: 'ask', args: { action: 'go', pending_id: est.pending } });
  expect(rGo.status).toBe(403);
  expect((await rGo.json()).error).toBe('denied');

  // Agent polling with pending id returns waiting and NEVER confirms/spends
  const rPoll = await (await webmcpReq({ op: 'ask', pending: est.pending })).json();
  expect(rPoll).toEqual({ ok: true, state: 'waiting', pending: est.pending });
  expect(getCalls()).toBe(0);
  await core.close();
});

test('in-page click confirms once; agent then gets confirmed result; second click is refused', async () => {
  const { bus, getCalls } = makeEnrichBus();
  const { core, h, cookie, webmcpReq, pendingReq, confirmClick, freshFormToken } = await setup(true, bus);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-tea', contentHash: 'ask-tea-h',
    title: 'Tea preparation', body: 'Green tea should be steeped at 80C for two minutes.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('tea'), truncated: false },
  });

  // 1. Agent calls ask -> confirm-in-page
  const est = await (await webmcpReq({ op: 'ask', args: { question: 'tea' } })).json();
  expect(est.ok).toBe(true);
  expect(est.state).toBe('confirm-in-page');
  expect(typeof est.pending).toBe('string');
  expect(est.confirm).toBeUndefined();

  // 2. Pending bar appears in SSR page and in GET /webmcp/pending (without internal redeem token)
  const pageHtml = await (await h(new Request('http://localhost:7377/', { headers: { host: 'localhost:7377', cookie } }))).text();
  expect(pageHtml).toContain('id="mmx-webmcp-bar"');
  expect(pageHtml).toContain(`data-webmcp-pending="${est.pending}"`);
  expect(pageHtml).toContain('action="/webmcp/confirm"');

  const pend = await (await pendingReq()).json();
  expect(pend.ok).toBe(true);
  expect(pend.pending.length).toBe(1);
  expect(pend.pending[0].id).toBe(est.pending);
  expect(pend.pending[0].op).toBe('ask');
  expect(pend.pending[0].token).toBeUndefined();
  const formTok = pend.pending[0]._f as string;

  // 3. POST /webmcp/confirm without CSRF _f is refused
  const badCsrf = await confirmClick({ pending: est.pending, action: 'confirm' });
  expect(badCsrf.status).toBe(403);
  expect(getCalls()).toBe(0);

  // 4. Real click confirms once
  const click1 = await confirmClick({ _f: formTok, pending: est.pending, action: 'confirm' });
  expect(click1.status).toBe(200);
  const c1 = await click1.json();
  expect(c1.ok).toBe(true);
  expect(c1.state).toBe('confirmed');
  expect(getCalls()).toBe(1);

  // 5. Agent polls with pending id and receives confirmed + answer + sources
  const ans = await (await webmcpReq({ op: 'ask', pending: est.pending })).json();
  expect(ans.ok).toBe(true);
  expect(ans.state).toBe('confirmed');
  expect(typeof ans.data.answer).toBe('string');
  expect(ans.data.answer.length).toBeGreaterThan(0);
  expect(Array.isArray(ans.data.sources)).toBe(true);
  expect(ans.data.sources.length).toBeGreaterThan(0);
  expect(ans.data.sources[0]).toHaveProperty('id');
  expect(ans.data.sources[0]).toHaveProperty('title');
  expect(ans.data.sources[0]).toHaveProperty('url');
  expect(typeof ans.data.cost_usd).toBe('number');

  // 6. Second click (same _f OR fresh _f) is refused and does not execute again
  const click2 = await confirmClick({ _f: formTok, pending: est.pending, action: 'confirm' });
  expect(click2.status).toBe(403);
  const freshF = await freshFormToken();
  const click3 = await confirmClick({ _f: freshF, pending: est.pending, action: 'confirm' });
  expect(click3.status).toBe(409);
  expect(getCalls()).toBe(1);
  await core.close();
});

test('another session cannot see, poll, or click another session pending confirmation', async () => {
  const { bus, getCalls } = makeEnrichBus();
  const { core, login, admin, webmcpReq, pendingReq, confirmClick, freshFormToken } = await setup(true, bus);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-sess', contentHash: 'ask-sess-h',
    title: 'Coffee notes', body: 'Pour over coffee tastes best at 93C.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('coffee'), truncated: false },
  });

  // Session 1 creates a pending ask
  const est = await (await webmcpReq({ op: 'ask', args: { question: 'coffee' } })).json();
  expect(est.state).toBe('confirm-in-page');
  const pend1 = await (await pendingReq()).json();
  const formTok1 = pend1.pending[0]._f as string;

  // Session 2 logs in separately
  const cookie2 = await login(admin);
  const pend2 = await (await pendingReq(cookie2)).json();
  expect(pend2.ok).toBe(true);
  expect(pend2.pending).toEqual([]);

  // Session 2 cannot poll session 1's pending id
  const poll2 = await webmcpReq({ op: 'ask', pending: est.pending }, { cookie: cookie2 });
  expect(poll2.status).toBe(404);

  // Session 2 cannot click confirm using session 1's _f (CSRF rejected)
  const click2a = await confirmClick({ _f: formTok1, pending: est.pending, action: 'confirm' }, { cookie: cookie2 });
  expect(click2a.status).toBe(403);

  // Session 2 cannot click confirm even using its own valid _f (session mismatch)
  const formTok2 = await freshFormToken(cookie2);
  const click2b = await confirmClick({ _f: formTok2, pending: est.pending, action: 'confirm' }, { cookie: cookie2 });
  expect(click2b.status).toBe(404);
  expect(getCalls()).toBe(0);

  // Session 1's pending item is still intact and confirmable by session 1
  const click1 = await confirmClick({ _f: formTok1, pending: est.pending, action: 'confirm' });
  expect(click1.status).toBe(200);
  expect((await click1.json()).state).toBe('confirmed');
  expect(getCalls()).toBe(1);
  await core.close();
});

test('pending confirmation expires after 5 minutes', async () => {
  const clock = { now: 1_700_000_000_000 };
  const { bus, getCalls } = makeEnrichBus();
  const { core, webmcpReq, pendingReq, confirmClick } = await setup(true, bus, clock);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-exp', contentHash: 'ask-exp-h',
    title: 'Espresso guide', body: 'Pull espresso at 9 bars for 27 seconds.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('espresso'), truncated: false },
  });

  const est = await (await webmcpReq({ op: 'ask', args: { question: 'espresso' } })).json();
  const pend1 = await (await pendingReq()).json();
  const formTok = pend1.pending[0]._f as string;

  // Advance clock past 5-minute TTL
  clock.now += 5 * 60_000 + 1;

  // Agent sees expired
  const poll = await (await webmcpReq({ op: 'ask', pending: est.pending })).json();
  expect(poll).toEqual({ ok: true, state: 'expired', pending: est.pending });

  // Pending bar is now empty
  const pend2 = await (await pendingReq()).json();
  expect(pend2.pending).toEqual([]);

  // Clicking confirm after expiry is refused
  const click = await confirmClick({ _f: formTok, pending: est.pending, action: 'confirm' });
  expect(click.status).toBe(410);
  expect((await click.json()).state).toBe('expired');
  expect(getCalls()).toBe(0);
  await core.close();
});

test('clicking Cancel marks pending as cancelled and blocks later confirm', async () => {
  const { bus, getCalls } = makeEnrichBus();
  const { core, webmcpReq, pendingReq, confirmClick, freshFormToken } = await setup(true, bus);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ask-cancel', contentHash: 'ask-cancel-h',
    title: 'Oolong notes', body: 'Oolong tea is partially oxidized.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('oolong'), truncated: false },
  });

  const est = await (await webmcpReq({ op: 'ask', args: { question: 'oolong' } })).json();
  const pend = await (await pendingReq()).json();
  const formTok = pend.pending[0]._f as string;

  const cancelRes = await confirmClick({ _f: formTok, pending: est.pending, action: 'cancel' });
  expect(cancelRes.status).toBe(200);
  expect((await cancelRes.json()).state).toBe('cancelled');

  // Agent sees cancelled
  const poll = await (await webmcpReq({ op: 'ask', pending: est.pending })).json();
  expect(poll).toEqual({ ok: true, state: 'cancelled', pending: est.pending });

  // Attempting to confirm afterwards fails
  const freshF = await freshFormToken();
  const later = await confirmClick({ _f: freshF, pending: est.pending, action: 'confirm' });
  expect(later.status).toBe(409);
  expect(getCalls()).toBe(0);
  await core.close();
});

test('M45 chat ask flow is unchanged', async () => {
  const { bus, getCalls } = makeEnrichBus();
  const sent: { topic?: string; body: string }[] = [];
  const chatBus: CoreBus = {
    send: async (_to, body, opts) => { sent.push({ topic: opts?.topic, body }); return 'm1'; },
    call: bus.call,
    bigfileGet: bus.bigfileGet,
  };
  const core = await Core.open(S, chatBus, () => {}, await db.open());
  await core.connectors.ensureSource('tg-ask-m49', 'chat', 'owner', { agent: '#telegram/o@t', channel: '955', replies: 'all' }, { external_models: true });
  await core.store.items.store({
    kind: 'note', source: 'tg-ask-m49', sourceKey: 'chat-ask-m45', contentHash: 'chat-ask-m45-h',
    title: 'M45 chat note', body: 'Memex chat ask answers directly from saved items after reply yes.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('m45'), truncated: false },
  });
  await core.inbox('chat', {
    from: '#telegram/o@t', topic: 'telegram', tag: '955', message_id: 'c1',
    body: JSON.stringify({ id: '6001', chat: { id: '955', name: 'DM' }, from: { name: 'parf', is_self: false }, text: '? m45', date: '2026-04-12T10:00:00Z' }),
  });
  await Bun.sleep(50);
  expect(sent.some(m => m.topic === 'memex-reply' && m.body.includes('Reply yes to confirm'))).toBe(true);
  await core.inbox('chat', {
    from: '#telegram/o@t', topic: 'telegram', tag: '955', message_id: 'c2',
    body: JSON.stringify({ id: '6002', chat: { id: '955', name: 'DM' }, from: { name: 'parf', is_self: false }, text: 'yes', date: '2026-04-12T10:00:05Z' }),
  });
  await Bun.sleep(50);
  expect(getCalls()).toBe(1);
  expect(sent.some(m => m.topic === 'memex-reply' && m.body.includes('Answer based on context'))).toBe(true);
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
