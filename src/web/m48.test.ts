// M48 web tests: Sources page categories card (chips, add/create with description, fixed|add mode,
// folder prefix rules, dry-run count + Confirm), item card/page "by source" mark vs person's pick,
// and feed filter/facets for fixed-source categories.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { loadCategories } from '../core/categories';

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

test('M48 web: Sources page categories card (chips, create with desc, folder rules, dry-run -> Confirm, Clear, 403 non-admin)', async () => {
  const { core, req, adminCookie, clientCookie } = await setup();

  await core.store.sources.ensure({
    name: 'realty-doc', connector: 'folder', settings: { root: '/app/realty/doc' },
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });
  await core.store.sources.ensure({
    name: 'mail-in', connector: 'mail', settings: { folder: 'INBOX' },
    owner: 'owner', visibility: 'public', external_models: true, accepts_research: false, enrichers: null, priority: 0,
  });

  // 2 eligible items + 1 item with a person's pick (excluded from eligible count & preserved)
  const doc1 = await core.store.items.store({
    kind: 'file', source: 'realty-doc', sourceKey: 'overview.md', contentHash: 'hm48-1',
    title: 'Property Overview', body: 'Details on apartment building.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: { path: 'overview.md' },
    original: { bytes: new TextEncoder().encode('doc1'), truncated: false },
  });
  const doc2 = await core.store.items.store({
    kind: 'file', source: 'realty-doc', sourceKey: 'contracts/lease.md', contentHash: 'hm48-2',
    title: 'Commercial Lease', body: 'Lease terms and renewal clause.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: { path: 'contracts/lease.md' },
    original: { bytes: new TextEncoder().encode('doc2'), truncated: false },
  });
  const personDoc = await core.store.items.store({
    kind: 'file', source: 'realty-doc', sourceKey: 'picked.md', contentHash: 'hm48-3',
    title: 'Hand-picked Note', body: 'Manually filed under tech.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      path: 'picked.md',
      enrich: { categorize: { category: 'tech', list: [{ category: 'tech', weight: 1, by_person: 'owner' }], by_person: 'owner' } },
    },
    original: { bytes: new TextEncoder().encode('doc3'), truncated: false },
  });

  // 1. Folder source shows Categories card + prefix rules + known categories datalist
  const folderEdit = await (await req('/sources/realty-doc', { headers: adminCookie })).text();
  expect(folderEdit).toContain('data-mmx-source-categories');
  expect(folderEdit).toContain('data-mmx-cat-rules');
  expect(folderEdit).toContain('id="mmx-known-cats"');
  expect(folderEdit).toContain('None set (items use model categories).');

  // Non-folder source shows Categories card WITHOUT folder prefix rules
  const mailEdit = await (await req('/sources/mail-in', { headers: adminCookie })).text();
  expect(mailEdit).toContain('data-mmx-source-categories');
  expect(mailEdit).not.toContain('data-mmx-cat-rules');

  // Non-admin refused on GET and POST
  expect((await req('/sources/realty-doc', { headers: clientCookie })).status).toBe(403);
  expect((await req('/sources/realty-doc/categories', {
    method: 'POST',
    headers: { ...clientCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: 'bad', categories: 'real-estate' }),
  })).status).toBe(403);

  // 2. First Save (dry-run): creates new category 'real-estate' with custom description + folder prefix rule 'contracts/' -> 'legal'
  const tok1 = csrfFrom(folderEdit, '/sources/realty-doc/categories', 'data-mmx-source-categories');
  const dryBody = new URLSearchParams();
  dryBody.append('_f', tok1);
  dryBody.append('new_category_id', 'real-estate');
  dryBody.append('new_category_desc', 'Properties and leases');
  dryBody.append('category_mode', 'fixed');
  dryBody.append('rule_prefix', 'contracts/');
  dryBody.append('rule_categories', 'legal');
  const dryRes = await req('/sources/realty-doc/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: dryBody,
  });
  expect(dryRes.status).toBe(200);
  const dryHtml = await dryRes.text();
  expect(dryHtml).toContain('data-mmx-source-cats-confirm');
  expect(dryHtml).toContain('Applies to <strong>2</strong> items');
  expect(dryHtml).toContain('data-mmx-cat-chip="real-estate"');
  expect(dryHtml).toContain('value="contracts/"');
  // Categories metadata stores the custom description
  const catsMeta = await loadCategories(core.store);
  expect(catsMeta['real-estate']).toBe('Properties and leases');
  expect(catsMeta['legal']).toBeTruthy();
  // Items NOT yet modified before Confirm
  expect(((await core.store.items.internal(doc1.id))?.extra as any)?.enrich?.categorize).toBeUndefined();

  // 3. Confirm (= --yes): applies to the 2 eligible items, preserves person's pick on personDoc
  const confirmTok = csrfFrom(dryHtml, '/sources/realty-doc/categories', 'data-mmx-source-cats-confirm');
  const confirmBody = new URLSearchParams();
  confirmBody.append('_f', confirmTok);
  confirmBody.append('categories', 'real-estate');
  confirmBody.append('category_mode', 'fixed');
  confirmBody.append('rule_prefix', 'contracts/');
  confirmBody.append('rule_categories', 'legal');
  confirmBody.append('yes', 'true');
  const confirmRes = await req('/sources/realty-doc/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: confirmBody,
  });
  expect(confirmRes.status).toBe(303);
  expect(confirmRes.headers.get('location')).toBe('/sources/realty-doc?cats_applied=2');

  const afterConfirmHtml = await (await req('/sources/realty-doc?cats_applied=2', { headers: adminCookie })).text();
  expect(afterConfirmHtml).toContain('data-mmx-source-cats-applied');
  expect(afterConfirmHtml).toContain('Applied source categories to <strong>2</strong> items.');
  // Settings JSON textarea does not duplicate categories/category_mode/category_rules
  const jsonMatch = afterConfirmHtml.match(/id="edit-settings"[^>]*>([\s\S]*?)<\/textarea>/);
  expect(jsonMatch).toBeTruthy();
  expect(jsonMatch![1]).not.toContain('real-estate');

  // Verify items in DB
  expect(((await core.store.items.internal(doc1.id))?.extra as any)?.enrich?.categorize?.category).toBe('real-estate');
  expect(((await core.store.items.internal(doc2.id))?.extra as any)?.enrich?.categorize?.category).toBe('legal');
  expect(((await core.store.items.internal(personDoc.id))?.extra as any)?.enrich?.categorize?.category).toBe('tech');
  expect(((await core.store.items.internal(personDoc.id))?.extra as any)?.enrich?.categorize?.by_person).toBe('owner');

  // /sources list shows quiet category chip under realty-doc
  const listHtml = await (await req('/sources', { headers: adminCookie })).text();
  expect(listHtml).toContain('real-estate');

  // 4. Clear removes source categories cleanly
  const clearTok = csrfFrom(afterConfirmHtml, '/sources/realty-doc/categories', 'data-mmx-source-categories');
  const clearRes = await req('/sources/realty-doc/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: clearTok, clear_categories: '1' }),
  });
  expect(clearRes.status).toBe(303);
  expect(clearRes.headers.get('location')).toBe('/sources/realty-doc?cats_cleared=1');
  const clearedHtml = await (await req('/sources/realty-doc?cats_cleared=1', { headers: adminCookie })).text();
  expect(clearedHtml).toContain('data-mmx-source-cats-cleared');
  expect(clearedHtml).toContain('None set (items use model categories).');

  await core.close();
});

test('M48 web: item card/page shows "by source" mark (person pick unchanged) and feed facets/filter work', async () => {
  const { core, req, adminCookie } = await setup();

  await core.store.sources.ensure({
    name: 'realty-doc', connector: 'folder', settings: { root: '/app/realty/doc', categories: ['real-estate'], category_mode: 'fixed' },
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });

  // 1. Source-set category item
  const srcItem = await core.store.items.store({
    kind: 'file', source: 'realty-doc', sourceKey: 'apt.md', contentHash: 'hm48-card-1',
    title: 'Downtown Apartment Spec', body: 'Two-bedroom downtown apartment.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      enrich: {
        categorize: {
          category: 'real-estate',
          list: [{ category: 'real-estate', weight: 1, by: 'source' }],
          by: 'source',
        },
      },
    },
    original: { bytes: new TextEncoder().encode('apt'), truncated: false },
  });

  // 2. Person-picked category item (must show as today, NO "by source")
  const personItem = await core.store.items.store({
    kind: 'file', source: 'realty-doc', sourceKey: 'manual.md', contentHash: 'hm48-card-2',
    title: 'Manual Pick Item', body: 'Categorized by owner.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      enrich: {
        categorize: {
          category: 'tech',
          list: [{ category: 'tech', weight: 1, by_person: 'owner' }],
          by_person: 'owner',
        },
      },
    },
    original: { bytes: new TextEncoder().encode('man'), truncated: false },
  });

  // 3. Model-categorized item (must show as today, NO "by source")
  const modelItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'model-1', contentHash: 'hm48-card-3',
    title: 'Model Categorized Note', body: 'Categorized by AI model.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      enrich: {
        categorize: {
          category: 'science',
          list: [{ category: 'science', weight: 0.85 }],
        },
      },
    },
    original: { bytes: new TextEncoder().encode('mod'), truncated: false },
  });

  // Feed (cards view): srcItem has "by source" with title="set by the source realty-doc"; personItem & modelItem do not
  const feedHtml = await (await req('/?since=all', { headers: adminCookie })).text();
  expect(feedHtml).toContain('title="set by the source realty-doc"');
  expect(feedHtml).toContain('<span class="mmx-cat-src-mark">by source</span>');
  expect(feedHtml).toContain('tech, chosen by a person');
  expect(feedHtml).toContain('science, 85% confidence');
  // Facets include real-estate
  expect(feedHtml).toContain('category=real-estate');

  // Feed (list view): shows "by source" mark next to primary category
  const listHtml = await (await req('/?since=all&view=list', { headers: adminCookie })).text();
  expect(listHtml).toContain('title="set by the source realty-doc">by source</span>');

  // Feed filter: ?category=real-estate returns only srcItem
  const filteredHtml = await (await req('/?since=all&category=real-estate', { headers: adminCookie })).text();
  expect(filteredHtml).toContain('Downtown Apartment Spec');
  expect(filteredHtml).not.toContain('Manual Pick Item');
  expect(filteredHtml).not.toContain('Model Categorized Note');

  // Item page: srcItem shows "by source" mark; personItem & modelItem do not
  const srcPage = await (await req(`/item/${srcItem.id}`, { headers: adminCookie })).text();
  expect(srcPage).toContain('title="set by the source realty-doc"');
  expect(srcPage).toContain('<span class="mmx-cat-src-mark">by source</span>');

  const personPage = await (await req(`/item/${personItem.id}`, { headers: adminCookie })).text();
  expect(personPage).toContain('tech, chosen by a person');
  expect(personPage).not.toContain('by source');

  const modelPage = await (await req(`/item/${modelItem.id}`, { headers: adminCookie })).text();
  expect(modelPage).toContain('science, 85% confidence');
  expect(modelPage).not.toContain('by source');

  await core.close();
});

test('M48 web N-4: rules-only save on folder source with no categories dry-runs and Confirm applies', async () => {
  const { core, req, adminCookie } = await setup();

  await core.store.sources.ensure({
    name: 'realty-rules', connector: 'folder', settings: { root: '/app/realty/doc' },
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });
  const lease = await core.store.items.store({
    kind: 'file', source: 'realty-rules', sourceKey: 'contracts/lease.md', contentHash: 'hm48-n4-1',
    title: 'Lease Contract', body: 'Commercial lease.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: { path: 'contracts/lease.md' },
    original: { bytes: new TextEncoder().encode('lease'), truncated: false },
  });
  const other = await core.store.items.store({
    kind: 'file', source: 'realty-rules', sourceKey: 'readme.md', contentHash: 'hm48-n4-2',
    title: 'Readme', body: 'General info.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: { path: 'readme.md' },
    original: { bytes: new TextEncoder().encode('readme'), truncated: false },
  });

  // 1. Save rules-only (no categories) -> dry-run banner with Confirm button
  const editHtml = await (await req('/sources/realty-rules', { headers: adminCookie })).text();
  const tok1 = csrfFrom(editHtml, '/sources/realty-rules/categories', 'data-mmx-source-categories');
  const dryBody = new URLSearchParams();
  dryBody.append('_f', tok1);
  dryBody.append('category_mode', 'fixed');
  dryBody.append('rule_prefix', 'contracts/');
  dryBody.append('rule_categories', 'legal');
  const dryRes = await req('/sources/realty-rules/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: dryBody,
  });
  expect(dryRes.status).toBe(200);
  const dryHtml = await dryRes.text();
  expect(dryHtml).toContain('data-mmx-source-cats-confirm');
  expect(dryHtml).toContain('Applies to <strong>2</strong> items');
  expect(dryHtml).toContain('value="contracts/"');
  expect(((await core.store.items.internal(lease.id))?.extra as any)?.enrich?.categorize).toBeUndefined();

  // 2. Confirm (= --yes) -> applies rule to matching item only
  const confirmTok = csrfFrom(dryHtml, '/sources/realty-rules/categories', 'data-mmx-source-cats-confirm');
  const confirmBody = new URLSearchParams();
  confirmBody.append('_f', confirmTok);
  confirmBody.append('category_mode', 'fixed');
  confirmBody.append('rule_prefix', 'contracts/');
  confirmBody.append('rule_categories', 'legal');
  confirmBody.append('yes', 'true');
  const confirmRes = await req('/sources/realty-rules/categories', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: confirmBody,
  });
  expect(confirmRes.status).toBe(303);
  expect(confirmRes.headers.get('location')).toBe('/sources/realty-rules?cats_applied=2');

  expect(((await core.store.items.internal(lease.id))?.extra as any)?.enrich?.categorize?.category).toBe('legal');
  expect(((await core.store.items.internal(other.id))?.extra as any)?.enrich?.categorize).toBeUndefined();

  await core.close();
});
