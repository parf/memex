// M51 batch B1 regression tests: R7 dark-mode login SVG, R9 plain-language error pages,
// R15 double-submit guard + Purge confirm popover + /add and /sources/:name error recovery,
// R16 375px overflow (incl. inline code + code block & login command) + Sources card stacking
// + phone "To confirm N" >=44px header link. (R6 card-head CSS left unchanged for w5.)
// + vote-overlap regression: mark read on open, 375px title/scrollWidth, AI popover bounds.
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

async function setup(relayWrap?: (base: Relay) => Relay) {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const baseRelay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const relay = relayWrap ? relayWrap(baseRelay) : baseRelay;
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'owner', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const client = JSON.parse((await core.command({ from: 'owner', body: 'token issue bot client', message_id: '2' }))!).token as string;
  const req = (path: string, init: RequestInit & { token?: string; host?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', init.host ?? 'localhost:7377');
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = async (token: string) => {
    const r = await req('/login', {
      method: 'POST',
      body: new URLSearchParams({ token }),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  return { core, h, req, admin, client, login };
}

function formToken(html: string, action?: string): string {
  if (action) {
    const idx = html.indexOf(`action="${action}"`);
    expect(idx).toBeGreaterThan(-1);
    const m = html.slice(idx).match(/name=_f value="([^"]+)"/);
    expect(m).toBeTruthy();
    return m![1];
  }
  const m = html.match(/name=_f value="([^"]+)"/);
  expect(m).toBeTruthy();
  return m![1];
}

test('R7 + R16 CSS contracts: dark login SVG, login cmd space-only wrap, 44px phone To confirm, sources card stacking, card head untouched', async () => {
  const { core, req } = await setup();
  const css = await (await req('/assets/memex.css')).text();
  // global 44px: combined media query covers phone + coarse
  expect(css).toContain('(hover: none) and (pointer: coarse)');
  // R7: dark-mode login hero SVG overrides
  expect(css).toContain('[data-bs-theme="dark"] .mmx-hero-bg');
  expect(css).toContain('[data-bs-theme="dark"] .mmx-hero-node');
  // R16: login cmd wraps at spaces only (never mid-flag), 44px mobile To confirm, overflow guards, sources cards
  expect(css).toContain('.mmx-mobile-confirm');
  expect(css).toContain('min-height: 44px');
  expect(css).toContain('.memex-login-cmd {\n  overflow-wrap: normal;\n  word-break: normal;');
  expect(css).toContain('.memex-md code');
  expect(css).toContain('.mmx-sources-table');

  const loginHtml = await (await req('/login')).text();
  expect(loginHtml).toContain('class="mmx-hero-bg"');
  expect(loginHtml).toContain('class="mmx-hero-node"');
  expect(loginHtml).toContain('class="mmx-hero-line-muted"');
  await core.close();
});

test('R9 plain-language error pages: 404 item, 403 denied, and 500 server error with alert-triangle, red edge, and Back/Retry', async () => {
  const { core, req, admin, client, login } = await setup(base => (th, surface, op, args) => {
    if (op === 'tags') {
      return Promise.resolve({ ok: false, error: 'failed', message: 'boom' });
    }
    return base(th, surface, op, args);
  });
  const adminCookie = await login(admin);
  const clientCookie = await login(client);

  // 404 item with same-origin Referer
  const r404 = await req('/item/999999', {
    headers: { ...adminCookie, referer: 'http://localhost:7377/?view=list' },
  });
  expect(r404.status).toBe(404);
  const html404 = await r404.text();
  expect(html404).toContain('data-mmx-error-page');
  expect(html404).toContain('mmx-edge-red');
  expect(html404).toContain('icon-tabler-alert-triangle');
  expect(html404).toContain('<h1 class="page-title">Item not found</h1>');
  expect(html404).toContain('We couldn&#39;t find item 999999.');
  expect(html404).toContain('href="/?view=list"');
  expect(html404).toContain('>Back</a>');

  // 403 denied with cross-origin Referer falls back to / and drops internal op text
  const r403 = await req('/sources', {
    headers: { ...clientCookie, referer: 'https://evil.example/phish' },
  });
  expect(r403.status).toBe(403);
  const html403 = await r403.text();
  expect(html403).toContain('data-mmx-error-page');
  expect(html403).toContain('<h1 class="page-title">Access denied</h1>');
  expect(html403).toContain('Your role can&#39;t open Sources.');
  expect(html403).not.toContain('is not allowed');
  expect(html403).toContain('href="/"');
  expect(html403).not.toContain('evil.example');

  // 500 server error shows plain-language copy + Retry + Back (without repeating heading)
  const r500 = await req('/tags', { headers: adminCookie });
  expect(r500.status).toBe(500);
  const html500 = await r500.text();
  expect(html500).toContain('data-mmx-error-page');
  expect(html500).toContain('<h1 class="page-title">Something went wrong</h1>');
  expect(html500).toContain('Try again in a moment.');
  expect(html500).toContain('href="/tags"');
  expect(html500).toContain('>Retry</a>');
  expect(html500).toContain('>Back</a>');

  await core.close();
});

test('R15 double-submit guard in memex.js + Purge confirm popover on /confirm + phone "To confirm N" link', async () => {
  const { core, req, admin, login } = await setup();
  const js = await (await req('/assets/memex.js')).text();
  expect(js).toContain('mmxSubmitting');
  expect(js).toContain('setTimeout');
  expect(js).toContain('pageshow');
  expect(js).toContain('[data-mmx-pop-close]');
  expect(js).toContain("e.key !== 'Escape'");

  const heldAdd = await req('/api/add', {
    method: 'POST',
    token: admin,
    body: JSON.stringify({ title: 'Secret key note', text: 'secret AKIA' + 'ABCDEFGHIJKLMNOP' }),
  });
  expect(heldAdd.status).toBe(200);
  const heldId = (await heldAdd.json()).data.id as number;

  const adminCookie = await login(admin);
  const confRes = await req('/confirm', { headers: adminCookie });
  expect(confRes.status).toBe(200);
  const confHtml = await confRes.text();

  // R15 Purge popover exact wording and button order
  expect(confHtml).toContain(`data-mmx-purge-confirm="${heldId}"`);
  expect(confHtml).toContain(`Delete item ${heldId} 'Secret key note' permanently? This cannot be undone.`);
  const delIdx = confHtml.indexOf('Delete permanently');
  const cancelIdx = confHtml.indexOf('data-mmx-pop-close>Cancel</button>');
  expect(delIdx).toBeGreaterThan(-1);
  expect(cancelIdx).toBeGreaterThan(delIdx);

  // R16 phone header link reads "To confirm 1" (not bare red "1")
  expect(confHtml).toContain('data-mmx-mobile-confirm><span>To confirm</span> <span class="badge bg-red text-red-fg">1</span></a>');

  // Submitting inner Purge form purges item and hides mobile badge
  const popStart = confHtml.indexOf(`data-mmx-purge-confirm="${heldId}"`);
  const tokenMatch = confHtml.slice(popStart).match(/name=_f value="([^"]+)"/);
  expect(tokenMatch).toBeTruthy();
  const purgeRes = await req('/confirm', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tokenMatch![1], item: String(heldId), action: 'purge' }),
  });
  expect(purgeRes.status).toBe(303);

  const feedAfter = await (await req('/', { headers: adminCookie })).text();
  expect(feedAfter).not.toContain('data-mmx-mobile-confirm');

  await core.close();
});

test('R15 /add error recovery preserves typed text, title, note, category, and depth with inline alert-triangle', async () => {
  const { core, req, admin, login } = await setup(base => (th, surface, op, args) => {
    if (op === 'add') return Promise.resolve({ ok: false, error: 'failed', message: 'upstream timeout' });
    return base(th, surface, op, args);
  });
  const adminCookie = await login(admin);
  const addGet = await (await req('/add', { headers: adminCookie })).text();
  const f = formToken(addGet, '/add');

  const res = await req('/add', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: f,
      text: 'Important draft text that must not be lost',
      title: 'My Draft Title',
      note: 'Context note preserved',
      category: 'tech',
      depth: 'deep',
      action: 'research',
    }),
  });
  expect(res.status).toBe(500);
  const html = await res.text();
  expect(html).toContain('alert-danger');
  expect(html).toContain('icon-tabler-alert-triangle');
  expect(html).toContain('Couldn&#39;t connect. Your draft is here. Try again.');
  expect(html).not.toContain('upstream');
  expect(html).toContain('Important draft text that must not be lost');
  expect(html).toContain('value="My Draft Title"');
  expect(html).toContain('Context note preserved');
  expect(html).toContain('<option value="deep" selected>Deep</option>');

  await core.close();
});

test('R15 /sources/:name error recovery preserves edited fields & raw JSON; R16 /sources table has card stacking markup', async () => {
  const { core, req, admin, login } = await setup();
  await core.command({
    from: 'owner',
    body: JSON.stringify({
      op: 'source',
      action: 'add',
      name: 'notes',
      connector: 'folder',
      external_models: false,
      accepts_research: false,
      settings: { title: 'Original Title', root: 'notes', filescan_agent: '#filescan/n@t' },
    }),
    message_id: 's1',
  });
  const adminCookie = await login(admin);

  const listHtml = await (await req('/sources', { headers: adminCookie })).text();
  expect(listHtml).toContain('mmx-sources-table');
  expect(listHtml).toContain('data-label="Name"');
  expect(listHtml).toContain('mmx-src-acts');

  const editHtml = await (await req('/sources/notes', { headers: adminCookie })).text();
  const f1 = formToken(editHtml, '/sources/notes');
  const badJsonRes = await req('/sources/notes', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: f1,
      title: 'Edited Draft Title',
      external_models: 'yes',
      accepts_research: 'no',
      visibility: 'public',
      priority: '5',
      settings: '{"root": broken',
    }),
  });
  expect(badJsonRes.status).toBe(400);
  const badJsonHtml = await badJsonRes.text();
  expect(badJsonHtml).toContain('data-mmx-field-error="settings"');
  expect(badJsonHtml).toContain('mmx-edge-red');
  expect(badJsonHtml).toContain('icon-tabler-alert-triangle');
  expect(badJsonHtml).toContain('Enter valid JSON.');
  expect(badJsonHtml).toContain('id="edit-settings" name="settings" class="form-control font-monospace is-invalid" rows="5" autofocus aria-invalid="true"');
  expect(badJsonHtml).toContain('value="Edited Draft Title"');
  expect(badJsonHtml).toContain('{&quot;root&quot;: broken');
  expect(badJsonHtml).toContain('value="5"');

  const f2 = formToken(badJsonHtml, '/sources/notes');
  const badPriRes = await req('/sources/notes', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      _f: f2,
      title: 'Keep This Title',
      priority: 'not-a-num',
      settings: '{"root":"notes"}',
    }),
  });
  expect(badPriRes.status).toBe(400);
  const badPriHtml = await badPriRes.text();
  expect(badPriHtml).toContain('data-mmx-field-error="priority"');
  expect(badPriHtml).toContain('Enter a valid number.');
  expect(badPriHtml).toContain('value="Keep This Title"');
  expect(badPriHtml).toContain('value="not-a-num"');

  await core.close();
});

test('browser E2E (375px): scrollWidth <= clientWidth with inline code + code block, double-submit sends 1 POST + pageshow re-enables, Purge Cancel/Esc deletes nothing', async () => {
  const chrome = Bun.which('google-chrome') || Bun.which('chromium') || Bun.which('chromium-browser');
  if (!chrome) return;

  const { core, h, admin, req } = await setup();
  const enc = (s: string) => new TextEncoder().encode(s);
  const codeItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'code-375', contentHash: 'hc-375',
    title: 'Code wrapping check',
    body: [
      'Inline code: `super_long_unbroken_identifier_that_must_wrap_inside_375px_mobile_viewport_without_horizontal_scroll`',
      '',
      '```ts',
      'export const veryLongConstantNameInFencedCodeBlock = "https://example.org/a/very/long/unbroken/path/segment/inside/fenced/pre/code/block";',
      '```',
    ].join('\n'),
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    original: { bytes: enc('code'), truncated: false },
  });
  const heldAdd = await req('/api/add', {
    method: 'POST',
    token: admin,
    body: JSON.stringify({
      title: 'Very Long Held Item Title With Multiple Words For 375px Purge Popover Verification',
      text: 'secret AKIA' + 'ABCDEFGHIJKLMNOP',
    }),
  });
  const heldId = (await heldAdd.json()).data.id as number;

  const loginRes = await h(new Request('http://127.0.0.1/login', {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: admin }),
  }));
  const sessionCookie = loginRes.headers.get('set-cookie')!.split(';')[0];

  let postCount = 0;
  let authed = true;
  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(r) {
      const u = new URL(r.url);
      if (r.method === 'POST' && u.pathname === '/__double_test') {
        postCount++;
        return new Response('ok');
      }
      if (r.method === 'POST' && u.pathname === '/confirm') {
        postCount++;
      }
      const hdrs = new Headers(r.headers);
      hdrs.set('cookie', authed ? `${sessionCookie}; mx_theme=dark` : 'mx_theme=dark');
      return h(new Request(r.url, { method: r.method, headers: hdrs, body: r.body }));
    },
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const cdpPort = 19422 + Math.floor(Math.random() * 500);
  const chromeProc = Bun.spawn([
    chrome, '--headless=new', '--no-sandbox', '--disable-gpu',
    `--remote-debugging-port=${cdpPort}`,
    '--window-size=375,812',
    'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' });

  let wsUrl = '';
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as any[];
      if (list[0]?.webSocketDebuggerUrl) { wsUrl = list[0].webSocketDebuggerUrl; break; }
    } catch {}
    await Bun.sleep(100);
  }
  expect(wsUrl).toBeTruthy();

  const ws = new WebSocket(wsUrl);
  let seq = 1;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const cdp = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((res) => {
    const id = seq++;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  try {
    let wsTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = rej; }),
        new Promise<never>((_, rej) => { wsTimer = setTimeout(() => rej(new Error('CDP WebSocket open timed out after 5s')), 5000); }),
      ]);
    } finally {
      if (wsTimer) clearTimeout(wsTimer);
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await cdp('Page.enable');

    // 1. Item page with inline code + fenced code block has scrollWidth <= clientWidth at 375px
    await cdp('Page.navigate', { url: `${base}/item/${codeItem.id}` });
    await Bun.sleep(400);
    const codeMetrics = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, hasPre: Boolean(document.querySelector('.memex-md pre code')), hasInline: Boolean(document.querySelector('.memex-md :not(pre) > code')) })`,
      returnByValue: true,
    })).result.result.value);
    expect(codeMetrics.hasPre).toBe(true);
    expect(codeMetrics.hasInline).toBe(true);
    expect(codeMetrics.sw).toBeLessThanOrEqual(codeMetrics.cw);

    // 2. Purge popover: Cancel and Escape close it and delete nothing; mobile To confirm link >= 44px high
    await cdp('Page.navigate', { url: `${base}/confirm` });
    await Bun.sleep(400);
    const confirmCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        const badge = document.querySelector('[data-mmx-mobile-confirm]');
        const badgeH = badge ? Math.round(badge.getBoundingClientRect().height) : 0;
        const det = document.querySelector('[data-mmx-purge-confirm="${heldId}"]');
        if (!det) return JSON.stringify({ ok: false });
        det.setAttribute('open', '');
        const popRect = det.querySelector('.mmx-purge-pop').getBoundingClientRect();
        const rowRect = det.closest('.list-group-item').getBoundingClientRect();
        det.querySelector('[data-mmx-pop-close]').click();
        const afterCancel = det.hasAttribute('open');
        det.setAttribute('open', '');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const afterEsc = det.hasAttribute('open');
        return JSON.stringify({
          ok: true,
          badgeH,
          popLeft: Math.round(popRect.left),
          popRight: Math.round(popRect.right),
          insideRow: popRect.top >= rowRect.top - 1 && popRect.bottom <= rowRect.bottom + 1,
          afterCancel,
          afterEsc,
        });
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(confirmCheck.ok).toBe(true);
    expect(confirmCheck.badgeH).toBeGreaterThanOrEqual(44);
    expect(confirmCheck.popLeft).toBeGreaterThanOrEqual(0);
    expect(confirmCheck.popRight).toBeLessThanOrEqual(375);
    expect(confirmCheck.insideRow).toBe(true);
    expect(confirmCheck.afterCancel).toBe(false);
    expect(confirmCheck.afterEsc).toBe(false);
    expect(postCount).toBe(0);
    expect(await core.store.items.internal(heldId)).toBeTruthy();

    // 3. Double-submit guard: two submit events on a POST form -> 1 submission, button disabled, pageshow re-enables
    const dblRes = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `new Promise(resolve => {
        const f = document.createElement('form');
        f.method = 'post';
        f.action = '/__double_test';
        const b = document.createElement('button');
        b.type = 'submit';
        b.textContent = 'Go';
        f.appendChild(b);
        document.body.appendChild(f);
        let allowed = 0;
        // Intercept final default after delegated submit guard runs on document
        const e1 = new Event('submit', { bubbles: true, cancelable: true });
        f.dispatchEvent(e1);
        if (!e1.defaultPrevented) allowed++;
        const e2 = new Event('submit', { bubbles: true, cancelable: true });
        f.dispatchEvent(e2);
        if (!e2.defaultPrevented) allowed++;
        setTimeout(() => {
          const disabledAfterSubmit = b.disabled;
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          const disabledAfterBack = b.disabled;
          const e3 = new Event('submit', { bubbles: true, cancelable: true });
          f.dispatchEvent(e3);
          const allowedAfterBack = !e3.defaultPrevented;
          resolve(JSON.stringify({ allowed, disabledAfterSubmit, disabledAfterBack, allowedAfterBack }));
        }, 20);
      })`,
      awaitPromise: true,
      returnByValue: true,
    })).result.result.value);
    expect(dblRes.allowed).toBe(1);
    expect(dblRes.disabledAfterSubmit).toBe(true);
    expect(dblRes.disabledAfterBack).toBe(false);
    expect(dblRes.allowedAfterBack).toBe(true);

    // 4. Login page at 375px: scrollWidth <= 375 and --label is not split across lines
    authed = false;
    await cdp('Page.navigate', { url: `${base}/login` });
    await Bun.sleep(400);
    const loginCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        const cmd = document.querySelector('.memex-login-cmd');
        const txt = cmd ? cmd.textContent : '';
        const idx = txt.indexOf('--label');
        let sameLine = false;
        if (cmd && cmd.firstChild && idx >= 0) {
          const r1 = document.createRange();
          r1.setStart(cmd.firstChild, idx);
          r1.setEnd(cmd.firstChild, idx + 2);
          const r2 = document.createRange();
          r2.setStart(cmd.firstChild, idx + 2);
          r2.setEnd(cmd.firstChild, idx + 7);
          sameLine = Math.abs(r1.getBoundingClientRect().top - r2.getBoundingClientRect().top) < 2;
        }
        return JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, sameLine, txt: txt.trim() });
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(loginCheck.sw).toBeLessThanOrEqual(loginCheck.cw);
    expect(loginCheck.sameLine).toBe(true);
    expect(loginCheck.txt).toBe('mmx token issue <name> admin --label web');
  } finally {
    ws.close();
    chromeProc.kill();
    await chromeProc.exited;
    srv.stop(true);
    await core.close();
  }
});

test('mark read on open: item GET marks unread item read, page shows "Mark unread", click toggles back', async () => {
  const { core, req, admin, login } = await setup();
  const enc = (s: string) => new TextEncoder().encode(s);
  const item = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'read-test', contentHash: 'hrt',
    title: 'Read state test', body: 'Body',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    original: { bytes: enc('x'), truncated: false },
  });
  const adminCookie = await login(admin);

  const stateBefore = await core.store.items.userStates('owner', [item.id]);
  expect(stateBefore.get(item.id)?.read).toBeFalsy();

  const html1 = await (await req(`/item/${item.id}`, { headers: adminCookie })).text();
  expect(html1).toContain('Mark unread');
  expect(html1).not.toContain('Mark read');

  const stateAfterOpen = await core.store.items.userStates('owner', [item.id]);
  expect(stateAfterOpen.get(item.id)?.read).toBe(true);

  const f1 = html1.match(/action="\/item\/\d+\/mark"[^>]*>([^]*?)<\/form>/);
  expect(f1).toBeTruthy();
  const tokenMatch = f1![0].match(/name=_f value="([^"]+)"/);
  expect(tokenMatch).toBeTruthy();
  const unreadRes = await req(`/item/${item.id}/mark`, {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tokenMatch![1], what: 'unread' }),
  });
  expect(unreadRes.status).toBe(303);

  const stateAfterUnread = await core.store.items.userStates('owner', [item.id]);
  expect(stateAfterUnread.get(item.id)?.read).toBe(false);

  const html2 = await (await req(`/item/${item.id}`, { headers: adminCookie })).text();
  expect(html2).toContain('Mark unread');

  const stateAfterReopen = await core.store.items.userStates('owner', [item.id]);
  expect(stateAfterReopen.get(item.id)?.read).toBe(true);

  await core.close();
});

test('browser E2E (375px): feed card title visible, scrollWidth <= clientWidth on feed+item, AI popover within viewport', async () => {
  const chrome = Bun.which('google-chrome') || Bun.which('chromium') || Bun.which('chromium-browser');
  if (!chrome) return;

  const { core, h, admin } = await setup();
  const enc = (s: string) => new TextEncoder().encode(s);
  await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'title-375', contentHash: 'ht375',
    title: 'A reasonably long title to verify wrapping at narrow viewport width',
    body: 'Some body content for the card.',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    original: { bytes: enc('body'), truncated: false },
  });

  const loginRes = await h(new Request('http://127.0.0.1/login', {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: admin }),
  }));
  const sessionCookie = loginRes.headers.get('set-cookie')!.split(';')[0];

  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(r) {
      const hdrs = new Headers(r.headers);
      hdrs.set('cookie', sessionCookie);
      return h(new Request(r.url, { method: r.method, headers: hdrs, body: r.body }));
    },
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const cdpPort = 19922 + Math.floor(Math.random() * 500);
  const chromeProc = Bun.spawn([
    chrome, '--headless=new', '--no-sandbox', '--disable-gpu',
    `--remote-debugging-port=${cdpPort}`,
    '--window-size=375,812',
    'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' });

  let wsUrl = '';
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as any[];
      if (list[0]?.webSocketDebuggerUrl) { wsUrl = list[0].webSocketDebuggerUrl; break; }
    } catch {}
    await Bun.sleep(100);
  }
  expect(wsUrl).toBeTruthy();

  const ws = new WebSocket(wsUrl);
  let wsTimer: ReturnType<typeof setTimeout>;
  await Promise.race([
    new Promise<void>((res) => { ws.onopen = () => res(); }),
    new Promise<never>((_, rej) => { wsTimer = setTimeout(() => rej(new Error('CDP WebSocket open timed out after 5s')), 5000); }),
  ]);
  clearTimeout(wsTimer!);
  let seq = 1;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const cdp = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((res) => {
    const id = seq++;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  try {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.enable');

    // 1. Feed page at 375px: title visible (width > 0), scrollWidth <= clientWidth
    await cdp('Page.navigate', { url: `${base}/` });
    await Bun.sleep(400);
    const feedCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var title = document.querySelector('.mmx-title');
        var r = title ? title.getBoundingClientRect() : { width: 0, height: 0 };
        return JSON.stringify({
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
          titleW: Math.round(r.width),
          titleH: Math.round(r.height),
        });
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(feedCheck.titleW).toBeGreaterThan(0);
    expect(feedCheck.titleH).toBeGreaterThan(0);
    expect(feedCheck.sw).toBeLessThanOrEqual(feedCheck.cw);

    // 2. Item page at 375px: scrollWidth <= clientWidth
    const itemLink = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var a = document.querySelector('.mmx-title a[data-shortcut-open]');
        return JSON.stringify({ href: a ? a.getAttribute('href') : null });
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(itemLink.href).toBeTruthy();
    await cdp('Page.navigate', { url: `${base}${itemLink.href}` });
    await Bun.sleep(400);
    const itemCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`,
      returnByValue: true,
    })).result.result.value);
    expect(itemCheck.sw).toBeLessThanOrEqual(itemCheck.cw);

    // 2b. Item page at 375px: vote toggles, star, AI opener all >= 44x44
    const itemTargets = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var selectors = [
          ['upvote', '[data-shortcut-action="up"]'],
          ['downvote', '[data-shortcut-action="down"]'],
          ['star', '[data-shortcut-action="star"]'],
          ['ai-opener', '[data-mmx-chat-pop] > summary'],
        ];
        var results = [];
        for (var s of selectors) {
          var el = document.querySelector('[data-shortcut-item] ' + s[1]);
          if (!el) { results.push({ name: s[0], found: false }); continue; }
          var r = el.getBoundingClientRect();
          results.push({ name: s[0], found: true, w: Math.round(r.width), h: Math.round(r.height) });
        }
        return JSON.stringify(results);
      })()`,
      returnByValue: true,
    })).result.result.value) as { name: string; found: boolean; w?: number; h?: number }[];
    for (const t of itemTargets) {
      expect(t.found).toBe(true);
      expect(t.w).toBeGreaterThanOrEqual(44);
      expect(t.h).toBeGreaterThanOrEqual(44);
    }

    // 3. AI popover at 375px: within viewport when opened
    const popCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var det = document.querySelector('details.mmx-more-menu:has(.mmx-chat-pop)');
        if (!det) return JSON.stringify({ ok: false, reason: 'no chat popover' });
        det.setAttribute('open', '');
        var panel = det.querySelector('.mmx-chat-pop');
        var rect = panel.getBoundingClientRect();
        det.removeAttribute('open');
        return JSON.stringify({
          ok: true,
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          cw: document.documentElement.clientWidth,
          ch: window.innerHeight,
        });
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(popCheck.ok).toBe(true);
    expect(popCheck.left).toBeGreaterThanOrEqual(0);
    expect(popCheck.right).toBeLessThanOrEqual(popCheck.cw);
    expect(popCheck.top).toBeGreaterThanOrEqual(0);
    expect(popCheck.bottom).toBeLessThanOrEqual(popCheck.ch + 1);
  } finally {
    ws.close();
    chromeProc.kill();
    await chromeProc.exited;
    srv.stop(true);
    await core.close();
  }
});

test('browser E2E (375px): last card and last list row ⋯ menus flip above and fit inside viewport', async () => {
  const chrome = Bun.which('google-chrome') || Bun.which('chromium') || Bun.which('chromium-browser');
  if (!chrome) return;

  const { core, h, admin } = await setup();
  const enc = (s: string) => new TextEncoder().encode(s);
  for (let i = 0; i < 3; i++) {
    await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `menu-flip-${i}`, contentHash: `hmf-${i}`,
      title: `Menu flip test item ${i} with enough text to push cards down`,
      body: `Body content ${i}`,
      owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
      original: { bytes: enc(`body${i}`), truncated: false },
    });
  }

  const loginRes = await h(new Request('http://127.0.0.1/login', {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: admin }),
  }));
  const sessionCookie = loginRes.headers.get('set-cookie')!.split(';')[0];

  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(r) {
      const hdrs = new Headers(r.headers);
      hdrs.set('cookie', sessionCookie);
      return h(new Request(r.url, { method: r.method, headers: hdrs, body: r.body }));
    },
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const cdpPort = 19722 + Math.floor(Math.random() * 500);
  const chromeProc = Bun.spawn([
    chrome, '--headless=new', '--no-sandbox', '--disable-gpu',
    `--remote-debugging-port=${cdpPort}`,
    '--window-size=375,812',
    'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' });

  let wsUrl = '';
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as any[];
      if (list[0]?.webSocketDebuggerUrl) { wsUrl = list[0].webSocketDebuggerUrl; break; }
    } catch {}
    await Bun.sleep(100);
  }
  expect(wsUrl).toBeTruthy();

  const ws = new WebSocket(wsUrl);
  let wsTimer: ReturnType<typeof setTimeout>;
  await Promise.race([
    new Promise<void>((res) => { ws.onopen = () => res(); }),
    new Promise<never>((_, rej) => { wsTimer = setTimeout(() => rej(new Error('CDP WebSocket open timed out after 5s')), 5000); }),
  ]);
  clearTimeout(wsTimer!);
  let seq = 1;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const cdp = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((res) => {
    const id = seq++;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  try {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await cdp('Page.enable');

    // Feed: scroll to last card, open its ⋯ menu via click (triggers async toggle event), check it fits
    await cdp('Page.navigate', { url: `${base}/` });
    await Bun.sleep(500);
    await cdp('Runtime.evaluate', {
      expression: `(() => {
        var cards = document.querySelectorAll('.mmx-card details.mmx-more-menu');
        var last = cards[cards.length - 1];
        if (last) { last.closest('.mmx-card').scrollIntoView({ block: 'end' }); last.querySelector('summary').click(); }
      })()`,
    });
    await Bun.sleep(200);
    const feedMenuCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var cards = document.querySelectorAll('.mmx-card details.mmx-more-menu');
        var last = cards[cards.length - 1];
        if (!last || !last.hasAttribute('open')) return JSON.stringify({ ok: false, reason: 'no open card menu' });
        var dd = last.querySelector('.mmx-more-dropdown');
        var r = dd.getBoundingClientRect();
        var result = { ok: true, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight };
        last.removeAttribute('open');
        last.classList.remove('mmx-menu-up');
        return JSON.stringify(result);
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(feedMenuCheck.ok).toBe(true);
    expect(feedMenuCheck.top).toBeGreaterThanOrEqual(0);
    expect(feedMenuCheck.bottom).toBeLessThanOrEqual(feedMenuCheck.vh + 1);

    // List: scroll to last row, open its ⋯ menu via click (async toggle), check it fits
    await cdp('Page.navigate', { url: `${base}/?view=list` });
    await Bun.sleep(500);
    await cdp('Runtime.evaluate', {
      expression: `(() => {
        var rows = document.querySelectorAll('.mmx-list-row .mmx-list-more');
        var last = rows[rows.length - 1];
        if (last) { last.closest('.mmx-list-row').scrollIntoView({ block: 'end' }); last.querySelector('summary').click(); }
      })()`,
    });
    await Bun.sleep(100);
    const listMenuCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var rows = document.querySelectorAll('.mmx-list-row .mmx-list-more');
        var last = rows[rows.length - 1];
        if (!last || !last.hasAttribute('open')) return JSON.stringify({ ok: false, reason: 'no open list menu' });
        var dd = last.querySelector('.mmx-more-dropdown');
        var r = dd.getBoundingClientRect();
        var result = { ok: true, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight };
        last.removeAttribute('open');
        last.classList.remove('mmx-menu-up');
        return JSON.stringify(result);
      })()`,
      returnByValue: true,
    })).result.result.value);
    expect(listMenuCheck.ok).toBe(true);
    expect(listMenuCheck.top).toBeGreaterThanOrEqual(0);
    expect(listMenuCheck.bottom).toBeLessThanOrEqual(listMenuCheck.vh + 1);
  } finally {
    ws.close();
    chromeProc.kill();
    await chromeProc.exited;
    srv.stop(true);
    await core.close();
  }
});

test('browser E2E (375px): global 44px — no interactive control < 44px, no overflow on all pages', { timeout: 30_000 }, async () => {
  const chrome = Bun.which('google-chrome') || Bun.which('chromium') || Bun.which('chromium-browser');
  if (!chrome) return;

  const { core, h, admin } = await setup();
  const enc = (s: string) => new TextEncoder().encode(s);
  const items = [];
  for (let i = 0; i < 2; i++) {
    items.push(await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: `g44-${i}`, contentHash: `hg44-${i}`,
      title: `Global 44px test item ${i}`, body: `Body ${i}`,
      owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
      original: { bytes: enc(`body${i}`), truncated: false },
    }));
  }
  await core.store.votes.set('owner', items[0].id, 'up');
  await core.store.sources.update('note', { settings: { categories: ['tech', 'finance'] } });
  await core.store.jobs.add(items[1].id, 'enrich', 0);
  const job = (await core.store.jobs.ofItem(items[1].id)).find(j => j.step === 'enrich')!;
  await core.store.db.query(`update jobs set state='failed', error='boom' where id=$1`, [job.id]);

  const loginRes = await h(new Request('http://127.0.0.1/login', {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: admin }),
  }));
  const sessionCookie = loginRes.headers.get('set-cookie')!.split(';')[0];

  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(r) {
      const hdrs = new Headers(r.headers);
      hdrs.set('cookie', sessionCookie);
      return h(new Request(r.url, { method: r.method, headers: hdrs, body: r.body }));
    },
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const cdpPort = 19622 + Math.floor(Math.random() * 500);
  const chromeProc = Bun.spawn([
    chrome, '--headless=new', '--no-sandbox', '--disable-gpu',
    `--remote-debugging-port=${cdpPort}`,
    '--window-size=375,812',
    'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' });

  let wsUrl = '';
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as any[];
      if (list[0]?.webSocketDebuggerUrl) { wsUrl = list[0].webSocketDebuggerUrl; break; }
    } catch {}
    await Bun.sleep(100);
  }
  expect(wsUrl).toBeTruthy();

  const ws = new WebSocket(wsUrl);
  let wsTimer: ReturnType<typeof setTimeout>;
  await Promise.race([
    new Promise<void>((res) => { ws.onopen = () => res(); }),
    new Promise<never>((_, rej) => { wsTimer = setTimeout(() => rej(new Error('CDP WebSocket open timed out after 5s')), 5000); }),
  ]);
  clearTimeout(wsTimer!);
  let seq = 1;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const cdp = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((res) => {
    const id = seq++;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  const checkJS = `(() => {
    var sels = 'a[href], button, summary, input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])';
    var els = document.querySelectorAll(sels);
    var under44 = [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.offsetParent === null && !el.closest('[open]')) continue;
      if (el.getAttribute('aria-hidden') === 'true' && !el.hasAttribute('tabindex')) continue;
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      // For inputs inside a label, measure the label
      var measure = el;
      if ((el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') && el.closest('label')) {
        var lbl = el.closest('label');
        r = lbl.getBoundingClientRect();
        measure = lbl;
      }
      var needW = r.width < 43.5;
      var needH = r.height < 43.5;
      if (needH || needW) {
        var before = getComputedStyle(measure, '::before');
        if (before.position === 'absolute' && before.content !== 'none' &&
            parseFloat(before.width) >= 43.5 && parseFloat(before.height) >= 43.5) continue;
        // Inline text links in sentences are exempt (WCAG 2.5.8): display inline, not a button
        if (el.tagName === 'A' && !el.classList.contains('btn') && cs.display === 'inline') continue;
        // Standalone links with >=44px height: width varies with text content
        if (!needH && needW && el.tagName === 'A' && !el.classList.contains('btn')) continue;
        under44.push({ tag: el.tagName, cls: el.className.slice(0, 50), w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent || '').trim().slice(0, 20) });
      }
    }
    return JSON.stringify({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
      total: els.length,
      under44: under44,
    });
  })()`;

  try {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await cdp('Page.enable');

    const pages = ['/', '/?view=list', '/confirm', '/status', '/sources', '/ideas', '/me', '/login'];
    for (const path of pages) {
      await cdp('Page.navigate', { url: `${base}${path}` });
      await Bun.sleep(400);
      const result = JSON.parse((await cdp('Runtime.evaluate', {
        expression: checkJS,
        returnByValue: true,
      })).result.result.value);
      expect(result.sw).toBeLessThanOrEqual(result.cw);
      if (result.under44.length > 0) {
        throw new Error(`${path}: ${result.under44.length} controls < 44px: ${JSON.stringify(result.under44)}`);
      }
    }

    // Also check item page
    await cdp('Page.navigate', { url: `${base}/` });
    await Bun.sleep(400);
    const itemLink = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var a = document.querySelector('a[href^="/item/"]');
        return JSON.stringify({ href: a ? a.getAttribute('href') : null });
      })()`,
      returnByValue: true,
    })).result.result.value);
    if (itemLink.href) {
      for (const sub of [itemLink.href, `${itemLink.href}/delete?back=%2F`]) {
        await cdp('Page.navigate', { url: `${base}${sub}` });
        await Bun.sleep(400);
        const result = JSON.parse((await cdp('Runtime.evaluate', {
          expression: checkJS,
          returnByValue: true,
        })).result.result.value);
        expect(result.sw).toBeLessThanOrEqual(result.cw);
        if (result.under44.length > 0) {
          throw new Error(`${sub}: ${result.under44.length} controls < 44px: ${JSON.stringify(result.under44)}`);
        }
      }
    }

    // Check source edit page
    await cdp('Page.navigate', { url: `${base}/sources` });
    await Bun.sleep(400);
    const editLink = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var a = document.querySelector('a[href*="/source/"][href*="/edit"]');
        return JSON.stringify({ href: a ? a.getAttribute('href') : null });
      })()`,
      returnByValue: true,
    })).result.result.value);
    if (editLink.href) {
      await cdp('Page.navigate', { url: `${base}${editLink.href}` });
      await Bun.sleep(400);
      const result = JSON.parse((await cdp('Runtime.evaluate', {
        expression: checkJS,
        returnByValue: true,
      })).result.result.value);
      expect(result.sw).toBeLessThanOrEqual(result.cw);
      if (result.under44.length > 0) {
        throw new Error(`${editLink.href}: ${result.under44.length} controls < 44px: ${JSON.stringify(result.under44)}`);
      }
    }

    // Inline sentence links must stay display:inline and not inflate line height
    // (WCAG 2.5.8 exempts inline links in running text)
    await cdp('Page.navigate', { url: `${base}/confirm` });
    await Bun.sleep(400);
    const inlineCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var results = [];
        // Parked job row: "Enrichment of <a>item N</a> failed..."
        var parkedLink = document.querySelector('.list-group-item a[href^="/item/"]');
        if (parkedLink) {
          var cs = getComputedStyle(parkedLink);
          var r = parkedLink.getBoundingClientRect();
          var parent = parkedLink.parentElement;
          var parentH = parent ? parent.getBoundingClientRect().height : 0;
          results.push({ ctx: 'parked-row', display: cs.display, minH: cs.minHeight, h: Math.round(r.height*10)/10, parentH: Math.round(parentH*10)/10 });
        }
        return JSON.stringify(results);
      })()`,
      returnByValue: true,
    })).result.result.value);
    for (const r of inlineCheck) {
      expect(r.display).toBe('inline');
      expect(parseFloat(r.minH) || 0).toBe(0);
    }

    // Also check /status for the same parked row inline links
    await cdp('Page.navigate', { url: `${base}/status` });
    await Bun.sleep(400);
    const statusInlineCheck = JSON.parse((await cdp('Runtime.evaluate', {
      expression: `(() => {
        var results = [];
        // Alert links if present
        var alertLinks = document.querySelectorAll('.alert a');
        alertLinks.forEach(a => {
          var cs = getComputedStyle(a);
          results.push({ ctx: 'alert', display: cs.display, minH: cs.minHeight, text: a.textContent.trim().slice(0, 30) });
        });
        // List-group-item inline links (parked job sentences)
        var lgLinks = document.querySelectorAll('.list-group-item a[href^="/item/"]');
        lgLinks.forEach(a => {
          var cs = getComputedStyle(a);
          results.push({ ctx: 'list-group-item', display: cs.display, minH: cs.minHeight, text: a.textContent.trim().slice(0, 30) });
        });
        return JSON.stringify(results);
      })()`,
      returnByValue: true,
    })).result.result.value);
    for (const r of statusInlineCheck) {
      expect(r.display).toBe('inline');
      expect(parseFloat(r.minH) || 0).toBe(0);
    }
  } finally {
    ws.close();
    chromeProc.kill();
    await chromeProc.exited;
    srv.stop(true);
    await core.close();
  }
});
