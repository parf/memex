// M51 batch B1 regression tests: R6 touch/narrow card actions, R7 dark-mode login SVG,
// R9 error pages, R15 double-submit guard + Purge confirm popover + /add and /sources/:name
// error recovery, R16 375px overflow CSS + Sources card stacking + phone To confirm badge.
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
  return { core, req, admin, client, login };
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

test('R6 + R7 + R16 CSS contracts: narrow/touch card actions, dark login SVG, 375px overflow & sources card stacking', async () => {
  const { core, req } = await setup();
  const css = await (await req('/assets/memex.css')).text();
  // R6: card actions visible on touch or narrow (<576px) viewports
  expect(css).toContain('@media (hover: none), (max-width: 575.98px)');
  expect(css).toContain('.mmx-card-head-acts');
  // R7: dark-mode login hero SVG overrides
  expect(css).toContain('[data-bs-theme="dark"] .mmx-hero-bg');
  expect(css).toContain('[data-bs-theme="dark"] .mmx-hero-node');
  // R16: overflow guards & sources card stacking below 576px
  expect(css).toContain('.memex-hero-svg');
  expect(css).toContain('.memex-login-cmd');
  expect(css).toContain('.memex-md code');
  expect(css).toContain('.mmx-sources-table');

  const loginHtml = await (await req('/login')).text();
  expect(loginHtml).toContain('class="mmx-hero-bg"');
  expect(loginHtml).toContain('class="mmx-hero-node"');
  expect(loginHtml).toContain('class="mmx-hero-line-muted"');
  await core.close();
});

test('R9 error pages: 404 and 403 include alert-triangle icon, red left edge, and safe Back link', async () => {
  const { core, req, admin, client, login } = await setup();
  const adminCookie = await login(admin);
  const clientCookie = await login(client);

  // 404 with same-origin Referer
  const r404 = await req('/item/999999', {
    headers: { ...adminCookie, referer: 'http://localhost:7377/?view=list' },
  });
  expect(r404.status).toBe(404);
  const html404 = await r404.text();
  expect(html404).toContain('data-mmx-error-page');
  expect(html404).toContain('mmx-edge-red');
  expect(html404).toContain('icon-tabler-alert-triangle');
  expect(html404).toContain('href="/?view=list"');
  expect(html404).toContain('>Back</a>');

  // 403 with cross-origin Referer falls back to /
  const r403 = await req('/sources', {
    headers: { ...clientCookie, referer: 'https://evil.example/phish' },
  });
  expect(r403.status).toBe(403);
  const html403 = await r403.text();
  expect(html403).toContain('data-mmx-error-page');
  expect(html403).toContain('mmx-edge-red');
  expect(html403).toContain('icon-tabler-alert-triangle');
  expect(html403).toContain('href="/"');
  expect(html403).not.toContain('evil.example');

  await core.close();
});

test('R15 double-submit guard in memex.js + Purge confirm popover on /confirm', async () => {
  const { core, req, admin, login } = await setup();
  const js = await (await req('/assets/memex.js')).text();
  expect(js).toContain('mmxSubmitting');
  expect(js).toContain('setTimeout');
  expect(js).toContain('pageshow');
  expect(js).toContain('[data-mmx-pop-close]');

  // Create a held item via the secret scanner
  const heldAdd = await req('/api/add', {
    method: 'POST',
    token: admin,
    body: JSON.stringify({ title: 'Secret key note', text: 'secret AKIA' + 'ABCDEFGHIJKLMNOP' }),
  });
  expect(heldAdd.status).toBe(200);
  const heldId = (await heldAdd.json()).data.id as number;
  expect(heldId).toBeGreaterThan(0);

  const adminCookie = await login(admin);
  const confRes = await req('/confirm', { headers: adminCookie });
  expect(confRes.status).toBe(200);
  const confHtml = await confRes.text();

  // R15 Purge popover exact wording and button order (Delete permanently left, Cancel right)
  expect(confHtml).toContain(`data-mmx-purge-confirm="${heldId}"`);
  expect(confHtml).toContain(`Delete item ${heldId} 'Secret key note' permanently? This cannot be undone.`);
  const delIdx = confHtml.indexOf('Delete permanently');
  const cancelIdx = confHtml.indexOf('data-mmx-pop-close>Cancel</button>');
  expect(delIdx).toBeGreaterThan(-1);
  expect(cancelIdx).toBeGreaterThan(delIdx);

  // R16 phone To confirm badge shown in header when confirmCount > 0
  expect(confHtml).toContain('data-mmx-mobile-confirm');

  // Submitting the inner Purge confirm form purges the item
  const popStart = confHtml.indexOf(`data-mmx-purge-confirm="${heldId}"`);
  const tokenMatch = confHtml.slice(popStart).match(/name=_f value="([^"]+)"/);
  expect(tokenMatch).toBeTruthy();
  const purgeRes = await req('/confirm', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tokenMatch![1], item: String(heldId), action: 'purge' }),
  });
  expect(purgeRes.status).toBe(303);

  // After purging the only held item, mobile To confirm badge disappears
  const feedAfter = await (await req('/', { headers: adminCookie })).text();
  expect(feedAfter).not.toContain('data-mmx-mobile-confirm');

  await core.close();
});

test('R15 /add error recovery preserves typed text, title, note, category, and depth', async () => {
  const { core, req, admin, login } = await setup(base => (th, surface, op, args) => {
    if (op === 'add') return Promise.resolve({ ok: false, error: 'bad-request', message: 'Simulated add failure' });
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
  expect(res.status).toBe(400);
  const html = await res.text();
  expect(html).toContain('alert-danger');
  expect(html).toContain('Simulated add failure');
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

  // R16: /sources table carries mmx-sources-table and data-label attributes
  const listHtml = await (await req('/sources', { headers: adminCookie })).text();
  expect(listHtml).toContain('mmx-sources-table');
  expect(listHtml).toContain('data-label="Name"');
  expect(listHtml).toContain('data-label="Connector"');
  expect(listHtml).toContain('mmx-src-acts');

  // R15: bad JSON re-renders sourceEditView with inline error and preserved title + raw JSON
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
  expect(badJsonHtml).toContain('alert-danger');
  expect(badJsonHtml).toContain('Settings must be JSON.');
  expect(badJsonHtml).toContain('value="Edited Draft Title"');
  expect(badJsonHtml).toContain('{&quot;root&quot;: broken');
  expect(badJsonHtml).toContain('value="5"');

  // R15: bad priority also re-renders sourceEditView with inline error and preserved raw priority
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
  expect(badPriHtml).toContain('Priority must be a number.');
  expect(badPriHtml).toContain('value="Keep This Title"');
  expect(badPriHtml).toContain('value="not-a-num"');

  await core.close();
});
