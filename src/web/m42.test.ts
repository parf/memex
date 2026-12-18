// M42 part 3 web tests: Standard/Deep choice on /add and item page, Deep estimate Confirm/Decline,
// report references list (url, read_at, folded passages, item_id, memex items), and quiet run detail.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async () => { throw new Error('no bus'); },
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
  const client = JSON.parse((await core.command({ from: 'parf', body: 'token issue guest client', message_id: '2' }))!).token as string;
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = async (tok: string) => {
    const r = await req('/login', {
      method: 'POST',
      body: new URLSearchParams({ token: tok }),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  return { core, req, adminCookie: await login(admin), clientCookie: await login(client) };
}

function csrfFrom(html: string, action: string, marker?: string): string {
  const start = marker ? html.indexOf(marker) : 0;
  expect(start).toBeGreaterThan(-1);
  const idx = html.indexOf(`action="${action}"`, start);
  expect(idx).toBeGreaterThan(-1);
  const m = html.slice(idx, idx + 450).match(/name=_f value="([^"]+)"/);
  expect(m).toBeTruthy();
  return m![1];
}

test('M42 web: /add and item Research Standard/Deep choice, Deep estimate confirm & decline', async () => {
  const { core, req, adminCookie } = await setup();

  // 1. /add shows quiet Standard (default) | Deep selector
  const addHtml = await (await req('/add', { headers: adminCookie })).text();
  expect(addHtml).toContain('data-mmx-research-depth');
  expect(addHtml).toContain('<option value="standard" selected>Standard</option>');
  expect(addHtml).toContain('<option value="deep">Deep</option>');

  // 2. /add with depth=standard starts research immediately (no deep_est redirect)
  const tokStd = csrfFrom(addHtml, '/add');
  const resStd = await req('/add', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tokStd, text: 'kernel TLS performance', action: 'research', depth: 'standard' }),
  });
  expect(resStd.status).toBe(303);
  const stdLoc = resStd.headers.get('location')!;
  expect(stdLoc).toMatch(/^\/item\/\d+$/);
  const stdItemHtml = await (await req(stdLoc, { headers: adminCookie })).text();
  expect(stdItemHtml).not.toContain('data-mmx-deep-confirm');

  // 3. /add with depth=deep opens a waiting estimate, redirects with deep_est, and shows inline Confirm + cost
  const addHtml2 = await (await req('/add', { headers: adminCookie })).text();
  const tokDeep = csrfFrom(addHtml2, '/add');
  const resDeep = await req('/add', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tokDeep, text: 'local PGlite vacuum internals', action: 'research', depth: 'deep' }),
  });
  expect(resDeep.status).toBe(303);
  const deepLoc = resDeep.headers.get('location')!;
  expect(deepLoc).toMatch(/^\/item\/(\d+)\?deep_est=(\d+)/);
  const deepItemId = Number(deepLoc.match(/^\/item\/(\d+)/)![1]);
  const deepEstId = Number(deepLoc.match(/deep_est=(\d+)/)![1]);

  const waitHtml = await (await req(`/item/${deepItemId}`, { headers: adminCookie })).text();
  expect(waitHtml).toContain('data-mmx-deep-confirm');
  expect(waitHtml).toContain('data-mmx-deep-cost');
  expect(waitHtml).toMatch(/up to \d+\.\d+ USD/);
  expect(waitHtml).toContain(`name=estimate value="${deepEstId}"`);

  // 4. Confirming starts the deep run and clears the waiting confirm banner
  const confirmTok = csrfFrom(waitHtml, '/confirm', 'data-mmx-deep-confirm');
  const confirmRes = await req('/confirm', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: confirmTok, estimate: String(deepEstId), yes: 'true', back: `/item/${deepItemId}` }),
  });
  expect(confirmRes.status).toBe(303);
  expect(confirmRes.headers.get('location')).toBe(`/item/${deepItemId}`);
  const afterConfirm = await (await req(`/item/${deepItemId}`, { headers: adminCookie })).text();
  expect(afterConfirm).not.toContain('data-mmx-deep-confirm');
  expect(afterConfirm).toContain('Deep research queued');

  // 5. Item page Research split dropdown: choosing Deep on an existing note opens confirm, Decline cancels it
  const note = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm42-n1', contentHash: 'hm42-n1',
    title: 'WebAssembly GC overview', body: 'Notes on WasmGC runtime overhead.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('wasm'), truncated: false },
  });
  const noteHtml = await (await req(`/item/${note.id}`, { headers: adminCookie })).text();
  expect(noteHtml).toContain('data-mmx-research-control');
  expect(noteHtml).toContain('data-mmx-research-depth-menu');
  expect(noteHtml).toContain('Deep (asks to confirm)');

  const itemDeepTok = csrfFrom(noteHtml, `/item/${note.id}/research`, 'data-mmx-research-depth-menu');
  const itemDeepRes = await req(`/item/${note.id}/research`, {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: itemDeepTok, depth: 'deep' }),
  });
  expect(itemDeepRes.status).toBe(303);
  const itemDeepLoc = itemDeepRes.headers.get('location')!;
  expect(itemDeepLoc).toMatch(new RegExp(`^/item/${note.id}\\?deep_est=\\d+`));
  const noteEstId = Number(itemDeepLoc.match(/deep_est=(\d+)/)![1]);

  const noteWait = await (await req(`/item/${note.id}`, { headers: adminCookie })).text();
  expect(noteWait).toContain('data-mmx-deep-confirm');
  const declIdx = noteWait.indexOf('name=yes value="false"');
  expect(declIdx).toBeGreaterThan(-1);
  const declFormStart = noteWait.lastIndexOf('<form', declIdx);
  const declCsrf = noteWait.slice(declFormStart, declIdx).match(/name=_f value="([^"]+)"/)![1];
  expect(declCsrf).toBeTruthy();
  const declRes = await req('/confirm', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: declCsrf, estimate: String(noteEstId), yes: 'false', back: `/item/${note.id}` }),
  });
  expect(declRes.status).toBe(303);
  const afterDecline = await (await req(`/item/${note.id}`, { headers: adminCookie })).text();
  expect(afterDecline).not.toContain('data-mmx-deep-confirm');

  await core.close();
});

test('M42 web: report page references list (url, read_at, folded passages, item_id, memex items) and quiet run detail', async () => {
  const { core, req, adminCookie, clientCookie } = await setup();

  const reqItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm42-req', contentHash: 'hm42-req',
    title: 'Research kTLS', body: 'Research kTLS',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('ktls'), truncated: false },
  });
  const savedItem = await core.store.items.store({
    kind: 'page', source: 'link', sourceKey: 'm42-saved', contentHash: 'hm42-saved',
    title: 'Kernel TLS docs', body: 'Official Linux kernel TLS documentation.',
    url: 'https://docs.kernel.org/networking/tls.html',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('kdocs'), truncated: false },
  });
  const privItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm42-priv', contentHash: 'hm42-priv',
    title: 'Private benchmark', body: 'Secret internal numbers.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('priv'), truncated: false },
  });
  const report = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'm42-rep', contentHash: 'hm42-rep',
    title: 'kTLS Research Report', body: 'kTLS offloads encryption [1] and [2] and [3].',
    parentId: reqItem.id,
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      depth: 'deep',
      spent_usd: 0.42,
      research_settings: {
        depth: 'deep', plan_model: 'claude-haiku-5.5', search_model: 'sonar-pro', write_model: 'claude-opus-5.5',
        refs: 20, rounds: 3, ceiling_usd: 1.0,
      },
      citations: [
        {
          url: 'https://docs.kernel.org/networking/tls.html',
          title: 'Linux Kernel TLS',
          read_at: '2026-12-17T20:15:00Z',
          passages: ['kTLS allows symmetric encryption in the kernel.', 'Supports AES-GCM and ChaCha20.'],
          item_id: savedItem.id,
        },
        {
          url: `memex:item/${savedItem.id}`,
          title: 'Kernel TLS docs',
          passages: ['Cited passage from memex item.'],
        },
        {
          url: `memex:item/${privItem.id}`,
          title: 'Private benchmark',
        },
      ],
    },
    original: { bytes: new TextEncoder().encode('rep'), truncated: false },
  });

  // 1. Admin sees quiet run detail (depth, spent, models) + full references with read_at, folded passages, saved item link, and private item
  const adminHtml = await (await req(`/item/${report.id}`, { headers: adminCookie })).text();
  expect(adminHtml).toContain('data-mmx-run-detail');
  expect(adminHtml).toContain('<span class="badge bg-azure-lt ms-1">deep</span>');
  expect(adminHtml).toContain('cost: $0.42');
  expect(adminHtml).toContain('<code>claude-haiku-5.5</code>');
  expect(adminHtml).toContain('<code>sonar-pro</code>');
  expect(adminHtml).toContain('<code>claude-opus-5.5</code>');
  expect(adminHtml).toContain('data-mmx-sources');
  expect(adminHtml).toContain('href="https://docs.kernel.org/networking/tls.html"');
  expect(adminHtml).toContain(`href="/item/${savedItem.id}" class="badge bg-secondary-lt text-reset text-decoration-none">in memex</a>`);
  expect(adminHtml).toContain('read Dec 17');
  expect(adminHtml).toContain('2 quoted passages');
  expect(adminHtml).toContain('kTLS allows symmetric encryption in the kernel.');
  expect(adminHtml).toContain('1 quoted passage');
  expect(adminHtml).toContain(`href="/item/${privItem.id}"`);

  // 2. Non-admin client without private scope: private citation stays hidden ("(not visible)")
  const clientHtml = await (await req(`/item/${report.id}`, { headers: clientCookie })).text();
  expect(clientHtml).toContain(`#${privItem.id} (not visible)`);
  expect(clientHtml).not.toContain('Secret internal numbers.');

  await core.close();
});
