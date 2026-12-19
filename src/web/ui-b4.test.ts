// M51 batch B4 + review additions (19)-(24) tests:
// - (19) Item Delete moved into ⋯ more menu; confirmation names exact target
// - R13 Primary-first button order on /config/categories ([Save][Preview]) and /sources ([Add][Test])
// - (20)-(21) /me: Languages first, Save button, ⓘ rules disclosure, Permissions (N) folded behind Show commands, updated account note
// - (22)-(24) Source edit: On/Paused beside title, connector only when informative, Display name (optional) with no placeholder, Save left / Cancel right, updated copy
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

test('(19) item page moves Delete into ⋯ more menu and confirmation names exact target', async () => {
  const { core, req, admin, client, login } = await setup();
  const enc = (s: string) => new TextEncoder().encode(s);
  const it = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'b4-del', contentHash: 'hb4-1',
    title: 'Architecture Decision Record 42',
    body: 'Body text',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    original: { bytes: enc('body'), truncated: false },
  });
  const adminCookie = await login(admin);
  const clientCookie = await login(client);

  const adminHtml = await (await req(`/item/${it.id}`, { headers: adminCookie })).text();
  // Bare red bin removed from item toolbar
  expect(adminHtml).not.toContain('class="btn btn-outline-danger btn-sm btn-icon" aria-label="Delete"');
  // Delete lives inside ⋯ more menu with word "Delete"
  expect(adminHtml).toContain('data-mmx-item-menu');
  expect(adminHtml).toContain('data-mmx-item-delete');
  expect(adminHtml).toContain(`href="/item/${it.id}/delete?back=%2F"`);
  expect(adminHtml).toContain('Delete</a>');

  // Non-admin does not see Delete in menu
  const clientHtml = await (await req(`/item/${it.id}`, { headers: clientCookie })).text();
  expect(clientHtml).not.toContain('data-mmx-item-delete');

  // Confirmation uses amber left edge, exact target, updated wording, Delete permanently left, Cancel right
  const delHtml = await (await req(`/item/${it.id}/delete?back=%2F`, { headers: adminCookie })).text();
  expect(delHtml).toContain('mmx-edge-amber');
  expect(delHtml).not.toContain('card-status-top bg-danger');
  expect(delHtml).toContain(`Delete item ${it.id} 'Architecture Decision Record 42' permanently?`);
  expect(delHtml).toContain("This permanently removes the text, original and search data. You can't undo this.");
  const delBtnIdx = delHtml.indexOf('Delete permanently');
  const cancelBtnIdx = delHtml.indexOf('>Cancel</a>');
  expect(delBtnIdx).toBeGreaterThan(-1);
  expect(cancelBtnIdx).toBeGreaterThan(delBtnIdx);
  expect(delHtml).toContain('justify-content-between');

  await core.close();
});

test('R13 primary-first button order on /config/categories and /sources', async () => {
  const { core, req, admin, login } = await setup();
  const adminCookie = await login(admin);

  const catHtml = await (await req('/config/categories', { headers: adminCookie })).text();
  expect(catHtml).toContain('Preview shows how many items would lose a category.');
  const saveIdx = catHtml.indexOf('value="save"');
  const prevIdx = catHtml.indexOf('value="preview"');
  expect(saveIdx).toBeGreaterThan(-1);
  expect(prevIdx).toBeGreaterThan(saveIdx);

  const srcHtml = await (await req('/sources', { headers: adminCookie })).text();
  expect(srcHtml).toContain('Display name (optional)');
  expect(srcHtml).toContain('Allow external models?');
  expect(srcHtml).toContain('Accept research requests?');
  expect(srcHtml).toContain('Never paste secrets.');
  const addIdx = srcHtml.indexOf('value=add');
  const testIdx = srcHtml.indexOf('value=test');
  expect(addIdx).toBeGreaterThan(-1);
  expect(testIdx).toBeGreaterThan(addIdx);

  await core.close();
});

test('(20)+(21) /me puts Languages first with Save + ⓘ rules, folds Permissions behind Show commands, updates account note', async () => {
  const { core, req, admin, login } = await setup();
  const adminCookie = await login(admin);

  const meHtml = await (await req('/me', { headers: adminCookie })).text();
  expect(meHtml).toContain('<h1 class="page-title">Account</h1>');
  expect(meHtml).not.toContain('<h3 class="card-title">Signed in</h3>');
  const langIdx = meHtml.indexOf('data-mmx-languages-card');
  const dlIdx = meHtml.indexOf('<dt class="col-sm-3">name</dt>');
  const permsIdx = meHtml.indexOf('data-mmx-me-perms');
  expect(langIdx).toBeGreaterThan(-1);
  expect(dlIdx).toBeGreaterThan(langIdx);
  expect(permsIdx).toBeGreaterThan(dlIdx);

  // (21) Languages card copy & Save button & ⓘ disclosure
  expect(meHtml).toContain('Choose up to 3 languages. The first is preferred. Leave all blank for English.');
  expect(meHtml).toContain('data-mmx-lang-info');
  expect(meHtml).toContain('icon-tabler-info-circle');
  expect(meHtml).toContain('Rewrites keep a listed language and translate others into your preferred language; new research reports use your preferred language.');
  expect(meHtml).toContain('<button class="btn btn-primary btn-sm">Save</button>');
  expect(meHtml).not.toContain('Save languages');

  // (20) Account note & Permissions (N) folded behind Show commands
  expect(meHtml).toContain('Your name and role refresh at sign-in and when you open this page. Memex checks permissions on every request.');
  expect(meHtml).not.toContain('<h3 class="card-title">May do</h3>');
  expect(meHtml).toMatch(/<h3 class="card-title">Permissions \(\d+\)<\/h3>/);
  expect(meHtml).toContain('<details data-mmx-me-perms><summary class="small text-secondary">Show commands</summary>');

  await core.close();
});

test('(22)-(24) source edit header, Display name (optional) without placeholder, copy lines, Save left / Cancel right', async () => {
  const { core, req, admin, login } = await setup();
  await core.store.sources.ensure({
    name: 'realty-doc', connector: 'folder',
    settings: { title: 'Realty Documents Folder', root: '/app/realty' },
    owner: 'owner', visibility: 'public', external_models: true, accepts_research: false, enrichers: null, priority: 0,
  });
  await core.store.sources.ensure({
    name: 'wiki', connector: 'folder',
    settings: { title: 'Team Wiki', root: '/app/wiki' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });
  const adminCookie = await login(admin);

  // When title already mentions "Folder", connector type is omitted from header
  const htmlWithFolder = await (await req('/sources/realty-doc', { headers: adminCookie })).text();
  expect(htmlWithFolder).toContain('>On</span>');
  expect(htmlWithFolder).not.toContain('<span class="badge bg-azure-lt">folder</span>');
  const h3Match1 = htmlWithFolder.match(/<h3 class="card-title[^"]*">[\s\S]*?<\/h3>/);
  expect(h3Match1).toBeTruthy();
  expect(h3Match1![0]).toContain('>On</span>');
  expect(h3Match1![0]).not.toContain('>folder</span>');

  // Source name appears once (in heading), not repeated in card header
  expect(h3Match1![0]).not.toContain('realty-doc');
  // When title/name does not mention connector, connector type is shown quietly beside On
  const htmlNoFolder = await (await req('/sources/wiki', { headers: adminCookie })).text();
  const h3Match2 = htmlNoFolder.match(/<h3 class="card-title[^"]*">[\s\S]*?<\/h3>/);
  expect(h3Match2).toBeTruthy();
  expect(h3Match2![0]).toContain('>On</span>');
  expect(h3Match2![0]).toContain('>folder</span>');

  // (23) Display name (optional), help text, no placeholder on #edit-title
  expect(htmlWithFolder).toContain('<label class="form-label" for="edit-title">Display name (optional)</label>');
  expect(htmlWithFolder).toContain('Up to 80 characters. Leave blank to use the source name.');
  const titleInput = htmlWithFolder.match(/<input id="edit-title"[^>]*>/)?.[0] ?? '';
  expect(titleInput).toBeTruthy();
  expect(titleInput).not.toContain('placeholder=');

  // (24) Copy lines and Save left / Cancel right
  expect(htmlWithFolder).toContain('Allow external models?');
  expect(htmlWithFolder).toContain('Accept research requests?');
  expect(htmlWithFolder).toContain('Changes merge with existing settings. Enter names only. Never paste secrets.');
  expect(htmlWithFolder).toContain('<div class="d-flex align-items-center justify-content-between gap-2"><button class="btn btn-primary">Save</button><a href="/sources" class="btn btn-outline-secondary">Cancel</a></div>');

  await core.close();
});
