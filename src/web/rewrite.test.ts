// M38-D web tests: Rewrite menu/form/pending/banners/hint/undo, feed visibility, and /me Languages settings.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { shouldRenderMarkdown } from './markdown';
import { ADD_TOC_HOW, improveRow } from './rewrite';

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

function csrfFrom(html: string, action: string): string {
  const idx = html.indexOf(`action="${action}"`);
  expect(idx).toBeGreaterThan(-1);
  const slice = html.slice(idx, idx + 400);
  const m = slice.match(/name=_f value="([^"]+)"/);
  expect(m).toBeTruthy();
  return m![1];
}

const MESSY_BODY = [
  'Menu', 'Pricing', 'Docs', 'Sign in', 'Start free', 'Menu', 'Pricing', 'Docs',
  'Sign in', 'Start free', 'Features', 'Enterprise', 'Blog', 'Contact', 'Login',
  'Book demo', 'Try now', 'Pricing', 'Features',
].join('\n');

test('M38-D: Rewrite menu visibility by role & eligibility, form, translate note, go/pending poll, and messy hint', async () => {
  const { core, req, adminCookie, clientCookie } = await setup();

  const clean = await core.store.items.store({
    kind: 'page', source: 'note', sourceKey: 'rw-clean', contentHash: 'h-rw-clean',
    title: 'Clean Russian article',
    body: 'Это подробная статья о системах памяти для агентов. Она содержит несколько полных предложений и описывает архитектуру хранения.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('ru'), truncated: false },
  });
  const messy = await core.store.items.store({
    kind: 'page', source: 'note', sourceKey: 'rw-messy', contentHash: 'h-rw-messy',
    title: 'Messy landing page', body: MESSY_BODY,
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('messy'), truncated: false },
  });
  const report = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'rw-rep', contentHash: 'h-rw-rep',
    title: 'Research report', body: 'A research report should not get Rewrite.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('rep'), truncated: false },
  });

  // 1. Admin on eligible clean item: menu has Rewrite…, NO messy hint
  const cleanAdmin = await (await req(`/item/${clean.id}`, { headers: adminCookie })).text();
  expect(cleanAdmin).toContain('data-mmx-item-menu');
  expect(cleanAdmin).toContain(`href="/item/${clean.id}?rewrite=1"`);
  expect(cleanAdmin).toContain('Rewrite…');
  expect(cleanAdmin).not.toContain('data-mmx-rewrite-hint');
  expect(cleanAdmin).not.toContain('data-mmx-rewrite-form');

  // 2. Non-admin client on same item: NO menu, NO hint, POST denied (403)
  const cleanClient = await (await req(`/item/${clean.id}`, { headers: clientCookie })).text();
  expect(cleanClient).not.toContain('data-mmx-item-menu');
  expect(cleanClient).not.toContain('Rewrite…');
  expect(cleanClient).not.toContain('data-mmx-rewrite-hint');
  const clientMe = await (await req('/me', { headers: clientCookie })).text();
  const clientCsrf = csrfFrom(clientMe, '/me/languages');
  const deniedPost = await req(`/item/${clean.id}/rewrite`, {
    method: 'POST',
    headers: { ...clientCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: clientCsrf, length: 'same', lang: 'en' }),
  });
  expect(deniedPost.status).toBe(403);

  // 3. Ineligible item (research report): NO menu entry (quietest)
  const repHtml = await (await req(`/item/${report.id}`, { headers: adminCookie })).text();
  expect(repHtml).not.toContain('data-mmx-rewrite-open');   // M43: the menu itself may hold "Leave out of the index"
  expect(repHtml).not.toContain('Rewrite…');

  // 4. Messy crawl item: quiet one-line hint shown ONLY when messy and eligible
  const messyHtml = await (await req(`/item/${messy.id}`, { headers: adminCookie })).text();
  expect(messyHtml).toContain('data-mmx-rewrite-hint');
  expect(messyHtml).toContain(`This page looks messy: <a href="/item/${messy.id}?rewrite=1">Rewrite…</a>`);

  // 5. Open rewrite form on Russian item (default user lang is English -> "translate from Russian")
  const formHtml = await (await req(`/item/${clean.id}?rewrite=1`, { headers: adminCookie })).text();
  expect(formHtml).toContain('data-mmx-rewrite-form');
  expect(formHtml).toContain('<option value="very-short">Very short</option>');
  expect(formHtml).toContain('<option value="shorter">Shorter</option>');
  expect(formHtml).toContain('<option value="same" selected>Same size</option>');
  expect(formHtml).toContain('<option value="elaborate">Elaborate</option>');
  expect(formHtml).toContain('translate from Russian');
  expect(formHtml).toContain('name="how"');
  expect(formHtml).not.toContain('data-mmx-rewrite-estimate');

  // 6. Submit go -> redirects to ?rewriting=1, shows pending banner + poll endpoint returns pending
  const origRewrites1 = core.store.rewrites;
  (core.store as any).rewrites = { create: async () => 999, replace: async () => 999, undo: async () => clean.id };
  try {
    const tok = csrfFrom(formHtml, `/item/${clean.id}/rewrite`);
    const goRes = await req(`/item/${clean.id}/rewrite`, {
      method: 'POST',
      headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _f: tok, length: 'shorter', lang: 'en', how: 'Focus on architecture' }),
    });
    expect(goRes.status).toBe(303);
    expect(goRes.headers.get('location')).toBe(`/item/${clean.id}?rewriting=1`);

    const pendingHtml = await (await req(`/item/${clean.id}?rewriting=1`, { headers: adminCookie })).text();
    expect(pendingHtml).toContain('data-mmx-rewrite-pending');
    expect(pendingHtml).toContain(`data-mmx-rewrite-poll="/item/${clean.id}/rewrite-status"`);

    const statusRes = await req(`/item/${clean.id}/rewrite-status`, { headers: adminCookie });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({ state: 'pending' });
  } finally {
    (core.store as any).rewrites = origRewrites1;
  }

  await core.close();
});

test('M38-D: rewrite item banners (clean, check, stale, links both ways), Undo, Markdown render, and feed visibility', async () => {
  const { core, req, adminCookie, clientCookie } = await setup();

  // Create original (archived) + clean rewrite + check/stale rewrite
  const orig = await core.store.items.store({
    kind: 'mail', source: 'note', sourceKey: 'rw-orig', contentHash: 'h-orig',
    title: 'Original messy newsletter', body: MESSY_BODY,
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('orig'), truncated: false },
  });
  const rwClean = await core.store.items.store({
    kind: 'mail', source: 'note', sourceKey: 'rw-new', contentHash: 'h-new',
    title: 'Clean newsletter summary', body: '## Key points\n\n- Point one\n- Point two',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      rewrite: {
        of: orig.id, model: 'test-model', instruction: 'rewrite@1', lang: 'en',
        length: 'shorter', how: 'Keep dates', check: [], original_hash: 'h-orig',
      },
      enrich: { summarize: { title: 'Clean newsletter summary', summary: 'Two clean points.', tags: ['news'] } },
    },
    original: { bytes: new TextEncoder().encode('rw'), truncated: false },
  });
  await core.store.items.mergeExtra(orig.id, { replaced_by: rwClean.id, replaced_kind: 'rewrite' });
  await core.store.items.archive(orig.id);

  // Markdown rendering applies to rewrite items even when kind === 'mail'
  expect(shouldRenderMarkdown({ kind: 'mail', extra: { rewrite: { of: orig.id } } })).toBe(true);
  expect(shouldRenderMarkdown({ kind: 'mail', extra: {} })).toBe(false);

  // 1. Rewrite item: "Rewritten from:" link, quiet detail, Undo confirm, Markdown body, no check/stale/hint
  const rwHtml = await (await req(`/item/${rwClean.id}`, { headers: adminCookie })).text();
  expect(rwHtml).toContain('data-mmx-rewrite-info');
  expect(rwHtml).toContain(`Rewritten from: <a href="/item/${orig.id}" class="fw-medium">Original messy newsletter</a>`);
  expect(rwHtml).toContain('Shorter · English · test-model · rewrite@1');
  expect(rwHtml).toContain('Instructions: Keep dates');
  expect(rwHtml).toContain('data-mmx-rewrite-undo');
  expect(rwHtml).toContain('Confirm undo');
  expect(rwHtml).toContain('<div class="memex-md"><h2>Key points</h2>');
  expect(rwHtml).not.toContain('data-mmx-rewrite-check');
  expect(rwHtml).not.toContain('data-mmx-rewrite-stale');
  expect(rwHtml).not.toContain('data-mmx-rewrite-hint');

  // Non-admin sees link & detail, NO Undo
  const rwClientHtml = await (await req(`/item/${rwClean.id}`, { headers: clientCookie })).text();
  expect(rwClientHtml).toContain(`Rewritten from: <a href="/item/${orig.id}"`);
  expect(rwClientHtml).not.toContain('data-mmx-rewrite-undo');

  // 2. Archived original: "Rewritten as:" link to rewrite item
  const origHtml = await (await req(`/item/${orig.id}`, { headers: adminCookie })).text();
  expect(origHtml).toContain('data-mmx-rewritten-as');
  expect(origHtml).toContain(`<strong>Rewritten as:</strong> <a href="/item/${rwClean.id}" class="alert-link">Clean newsletter summary</a>`);

  // 3. Feed & search show the rewrite item, NOT the archived original
  const feedHtml = await (await req('/', { headers: adminCookie })).text();
  expect(feedHtml).toContain('Clean newsletter summary');
  expect(feedHtml).not.toContain('Original messy newsletter');
  const searchHtml = await (await req('/?q=newsletter', { headers: adminCookie })).text();
  expect(searchHtml).toContain('Clean newsletter summary');
  expect(searchHtml).not.toContain('Original messy newsletter');

  // 4. Rewrite with check findings + stale flag: shows both warnings and Run again button
  await core.store.items.mergeExtra(rwClean.id, {
    rewrite: {
      of: orig.id, model: 'test-model', instruction: 'rewrite@1', lang: 'en',
      length: 'shorter', how: null, check: ['number 499', 'name Acme'], original_hash: 'h-orig', stale: true,
    },
  });
  const staleHtml = await (await req(`/item/${rwClean.id}`, { headers: adminCookie })).text();
  expect(staleHtml).toContain('data-mmx-rewrite-check');
  expect(staleHtml).toContain('<strong>Check this:</strong> new facts not in the original: <code>number 499</code>, <code>name Acme</code>');
  expect(staleHtml).toContain('data-mmx-rewrite-stale');
  expect(staleHtml).toContain('The original changed.');
  expect(staleHtml).toContain('>Run again</button>');

  // 5. Undo POST calls store.rewrites.undo and redirects to original
  let undoneId = 0;
  const origRewrites2 = core.store.rewrites;
  (core.store as any).rewrites = {
    undo: async (id: number) => { undoneId = id; return orig.id; },
  };
  try {
    const undoTok = csrfFrom(staleHtml, `/item/${rwClean.id}/rewrite/undo`);
    const undoRes = await req(`/item/${rwClean.id}/rewrite/undo`, {
      method: 'POST',
      headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _f: undoTok }),
    });
    expect(undoRes.status).toBe(303);
    expect(undoRes.headers.get('location')).toBe(`/item/${orig.id}`);
    expect(undoneId).toBe(rwClean.id);
  } finally {
    (core.store as any).rewrites = origRewrites2;
  }

  await core.close();
});

test('M38-D: /me Languages settings card reads, saves ordered up to 3, and clears to English', async () => {
  const { core, req, adminCookie, clientCookie } = await setup();

  // 1. Default /me shows Languages card with 3 selects
  const me0 = await (await req('/me', { headers: adminCookie })).text();
  expect(me0).toContain('data-mmx-languages-card');
  expect(me0).toContain('1. Preferred');
  expect(me0).toContain('2. Second');
  expect(me0).toContain('3. Third');

  // 2. Save ordered list [ru, en, de]
  const tok1 = csrfFrom(me0, '/me/languages');
  const save1 = await req('/me/languages', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tok1, lang1: 'ru', lang2: 'en', lang3: 'de' }),
  });
  expect(save1.status).toBe(303);
  expect(save1.headers.get('location')).toBe('/me?saved=languages');

  const me1 = await (await req('/me?saved=languages', { headers: adminCookie })).text();
  expect(me1).toContain('Languages saved.');
  expect(me1).toContain('name="lang1" class="form-select form-select-sm"><option value="">— none —</option><option value="en">English (en)</option><option value="ru" selected>Russian (ru)</option>');

  // 3. Clear all -> defaults back to English (['en']) and page shows English selected
  const tok2 = csrfFrom(me1, '/me/languages');
  const save2 = await req('/me/languages', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: tok2, lang1: '', lang2: '', lang3: '' }),
  });
  expect(save2.status).toBe(303);
  expect(await core.store.access.languages('boss')).toEqual(['en']);
  const me2 = await (await req('/me', { headers: adminCookie })).text();
  expect(me2).toContain('name="lang1" class="form-select form-select-sm"><option value="">— none —</option><option value="en" selected>English (en)</option>');

  // 4. Non-admin client can also set their own languages on /me
  const cMe = await (await req('/me', { headers: clientCookie })).text();
  expect(cMe).toContain('data-mmx-languages-card');
  const cTok = csrfFrom(cMe, '/me/languages');
  const cSave = await req('/me/languages', {
    method: 'POST',
    headers: { ...clientCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: cTok, lang1: 'uk', lang2: '', lang3: '' }),
  });
  expect(cSave.status).toBe(303);
  expect(await core.store.access.languages('guest')).toEqual(['uk']);

  await core.close();
});

test('M50 Improve row: 5 buttons (incl. Add ToC) send right length/how, nothing runs before click, hidden on disallowed kinds, undo works after run', async () => {
  const { core, req, adminCookie, clientCookie } = await setup();

  await core.store.sources.ensure({
    name: 'off-src', connector: 'folder', settings: {},
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });

  const makeItem = (key: string, over: Record<string, unknown> = {}) => core.store.items.store({
    kind: 'page', source: 'note', sourceKey: key, contentHash: 'h-' + key,
    title: `Article ${key}`,
    body: 'A clear article with enough text to be rewritten into shorter or more elaborate versions.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode(key), truncated: false },
    ...over,
  } as any);

  const it1 = await makeItem('imp-1');
  const it2 = await makeItem('imp-2');
  const it3 = await makeItem('imp-3');
  const it4 = await makeItem('imp-4');
  const it5 = await makeItem('imp-5');
  const offItem = await makeItem('imp-off', { source: 'off-src' });
  const reqItem = await makeItem('imp-req', { kind: 'note', researchMarker: true, noindex: 'request' });
  const junkItem = await makeItem('imp-junk', { noindex: 'junk' });
  const manualNoindex = await makeItem('imp-noix', { noindex: 'manual' });

  // 1. Eligible item shows Improve buttons: 4 one-click POST buttons + Rewrite popover, NO inline cost/estimate, and Rewrite… menu entry stays
  const html1 = await (await req(`/item/${it1.id}`, { headers: adminCookie })).text();
  expect(html1).toContain('<form method=post action="/item/' + it1.id + '/rewrite" class="memex-inline" data-mmx-improve="very-short">');
  expect(html1).toContain('title="Rewrite much shorter"');
  expect(html1).toContain('>Much smaller</button>');
  expect(html1).toContain('data-mmx-improve="shorter"');
  expect(html1).toContain('title="Rewrite shorter"');
  expect(html1).toContain('>Smaller</button>');
  expect(html1).toContain('data-mmx-improve="elaborate"');
  expect(html1).toContain('title="Expand with more detail"');
  expect(html1).toContain('>Elaborate</button>');
  expect(html1).toContain('data-mmx-improve="add-toc"');
  expect(html1).toContain('title="Add a table of contents and main ideas at the top"');
  expect(html1).toContain('>Add ToC</button>');
  expect(html1).toContain('name=preset value="add-toc"');
  expect(html1).toContain('<details class="mmx-more-menu d-inline-block" data-mmx-improve="rewrite">');
  expect(html1).toContain('title="Rewrite with your own instructions"');
  expect(html1).toContain('>Rewrite</summary>');
  expect(html1).toContain('name="how"');
  expect(html1).not.toContain('data-mmx-improve-est');
  expect(html1).not.toContain('data-mmx-rewrite-estimate');
  expect(html1).toContain('Rewrite…');

  // GET/render never runs a rewrite
  const jobsBefore = (await core.store.db.query<{ cnt: string }>(`select count(*)::text cnt from jobs where step='rewrite'`)).rows[0].cnt;
  expect(Number(jobsBefore)).toBe(0);

  // 2. Hidden on the three disallowed kinds (off-source, research request, noindex/junk) + non-admin client
  for (const disallowed of [offItem, reqItem, junkItem, manualNoindex]) {
    const h = await (await req(`/item/${disallowed.id}`, { headers: adminCookie })).text();
    expect(h).not.toContain('data-mmx-improve="very-short"');
  }
  const clientHtml = await (await req(`/item/${it1.id}`, { headers: clientCookie })).text();
  expect(clientHtml).not.toContain('data-mmx-improve="very-short"');

  // Helper: extract csrf + hidden length/lang/preset from a specific Improve popover
  const submitImprove = async (itemId: number, key: string, how?: string) => {
    const h = await (await req(`/item/${itemId}`, { headers: adminCookie })).text();
    const start = h.indexOf(`data-mmx-improve="${key}"`);
    expect(start).toBeGreaterThan(-1);
    const end = h.indexOf('</form>', start);
    const slice = h.slice(start, end);
    const tok = slice.match(/name=_f value="([^"]+)"/)![1];
    const length = slice.match(/name=length value="([^"]+)"/)![1];
    const lang = slice.match(/name=lang value="([^"]+)"/)![1];
    const preset = slice.match(/name=preset value="([^"]+)"/)?.[1];
    const body = new URLSearchParams({ _f: tok, length, lang, ...(preset ? { preset } : {}), ...(how ? { how } : {}) });
    const res = await req(`/item/${itemId}/rewrite`, {
      method: 'POST',
      headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/item/${itemId}?rewriting=1`);
    return { length, lang, preset };
  };

  // 3. Each button sends the right length / how (Add ToC resolves server-side constant, ignoring tampered client how)
  const r1 = await submitImprove(it1.id, 'very-short');
  expect(r1.length).toBe('very-short');
  expect(((await core.store.items.internal(it1.id))?.extra as any)?.rewrite_request?.length).toBe('very-short');

  const r2 = await submitImprove(it2.id, 'shorter');
  expect(r2.length).toBe('shorter');
  expect(((await core.store.items.internal(it2.id))?.extra as any)?.rewrite_request?.length).toBe('shorter');

  const r3 = await submitImprove(it3.id, 'elaborate');
  expect(r3.length).toBe('elaborate');
  expect(((await core.store.items.internal(it3.id))?.extra as any)?.rewrite_request?.length).toBe('elaborate');

  const r4 = await submitImprove(it4.id, 'rewrite', 'Bullet points only');
  expect(r4.length).toBe('same');
  expect(((await core.store.items.internal(it4.id))?.extra as any)?.rewrite_request).toMatchObject({ length: 'same', how: 'Bullet points only' });

  const r5 = await submitImprove(it5.id, 'add-toc', 'Tampered client text must be ignored');
  expect(r5.preset).toBe('add-toc');
  expect(r5.length).toBe('same');
  expect(((await core.store.items.internal(it5.id))?.extra as any)?.rewrite_request).toMatchObject({ length: 'same', how: ADD_TOC_HOW });

  // While rewrite is pending, Improve row is hidden on that item
  const pendingPage = await (await req(`/item/${it1.id}?rewriting=1`, { headers: adminCookie })).text();
  expect(pendingPage).not.toContain('data-mmx-improve="');   // no enabled Improve action while a rewrite is pending
  expect(pendingPage).toContain('data-mmx-rewrite-pending');

  // 4. After rewrite completes (original archived & linked), Undo works from the rewrite page
  const rwItem = await core.store.items.store({
    kind: 'page', source: 'note', sourceKey: 'imp-1-rw', contentHash: 'h-imp-1-rw',
    title: 'Short Article', body: 'Short version.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    extra: {
      rewrite: { of: it1.id, model: 'test-m', instruction: 'rewrite@1', lang: 'en', length: 'very-short', how: null, check: [], original_hash: 'h-imp-1' },
    },
    original: { bytes: new TextEncoder().encode('short'), truncated: false },
  });
  await core.store.replacements.takePlace(it1.id, rwItem.id, 'rewrite');
  const rwPage = await (await req(`/item/${rwItem.id}`, { headers: adminCookie })).text();
  expect(rwPage).toContain(`Rewritten from: <a href="/item/${it1.id}"`);
  expect(rwPage).toContain('data-mmx-rewrite-undo');
  const undoTok = csrfFrom(rwPage, `/item/${rwItem.id}/rewrite/undo`);
  const undoRes = await req(`/item/${rwItem.id}/rewrite/undo`, {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: undoTok }),
  });
  expect(undoRes.status).toBe(303);
  expect(undoRes.headers.get('location')).toBe(`/item/${it1.id}`);

  // 5. Daily limit exhausted: one-click POST refuses in numbers, with the way out, and queues nothing
  const itBudget = await makeItem('imp-budget');
  await core.store.usage.record({ purpose: 'test', model: 'test-m', cost: 100 });
  const bHtml = await (await req(`/item/${itBudget.id}`, { headers: adminCookie })).text();
  const bStart = bHtml.indexOf('data-mmx-improve="shorter"');
  const bSlice = bHtml.slice(bStart, bStart + 600);
  const bTok = bSlice.match(/name=_f value="([^"]+)"/)![1];
  const bRes = await req(`/item/${itBudget.id}/rewrite`, {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: bTok, length: 'shorter', lang: 'en' }),
  });
  expect(bRes.status).toBe(303);
  const bLoc = bRes.headers.get('location')!;
  expect(bLoc).toContain('rewrite_err=');
  const bErrPage = await (await req(bLoc, { headers: adminCookie })).text();
  expect(bErrPage).toContain('data-mmx-rewrite-err');
  expect(bErrPage).toContain('Daily limit: spent $100.00 + this rewrite up to $');
  expect(bErrPage).toContain('Raise the limit in Settings or retry tomorrow.');
  const budgetJobs = (await core.store.db.query<{ cnt: string }>(`select count(*)::text cnt from jobs where item_id=$1 and step='rewrite'`, [itBudget.id])).rows[0].cnt;
  expect(Number(budgetJobs)).toBe(0);

  await core.close();
});

test('rewrite-again web: Improve on a rewrite redirects to original polling URL, never 404s, lands on new rewrite, and works from either id', async () => {
  const { core, req, adminCookie } = await setup();

  const orig = await core.store.items.store({
    kind: 'page', source: 'note', sourceKey: 'ra-orig', contentHash: 'h-ra-orig',
    title: 'Original Guide',
    body: 'A detailed original guide with several paragraphs of technical explanation to rewrite.',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('orig'), truncated: false },
  });

  // Create initial rewrite rw1 using real store.rewrites.create
  const rw1Id = await core.store.rewrites.create(orig.id, {
    title: 'Elaborated Guide',
    body: 'An elaborated first rewrite with extra context and detail for readers.',
    rewrite: {
      of: orig.id, model: 'test-model', instruction: 'rewrite@1', lang: 'en',
      length: 'elaborate', how: null, check: [], original_hash: 'h-ra-orig',
    },
  });

  // 1. Improve row is visible on BOTH the rewrite page and the original page
  const rw1Page = await (await req(`/item/${rw1Id}`, { headers: adminCookie })).text();
  expect(rw1Page).toContain('data-mmx-improve="shorter"');
  expect(rw1Page).toContain(`action="/item/${rw1Id}/rewrite"`);
  const origPage = await (await req(`/item/${orig.id}`, { headers: adminCookie })).text();
  expect(origPage).toContain('data-mmx-improve="shorter"');
  expect(origPage).toContain(`action="/item/${orig.id}/rewrite"`);

  // 2. One-click Improve ("shorter") posted from the rewrite's page redirects to the ORIGINAL's polling URL
  const impStart = rw1Page.indexOf('data-mmx-improve="shorter"');
  expect(impStart).toBeGreaterThan(-1);
  const impTok = rw1Page.slice(impStart, impStart + 600).match(/name=_f value="([^"]+)"/)![1];
  const goRes = await req(`/item/${rw1Id}/rewrite`, {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: impTok, length: 'shorter', lang: 'en' }),
  });
  expect(goRes.status).toBe(303);
  expect(goRes.headers.get('location')).toBe(`/item/${orig.id}?rewriting=1`);

  // 3. Original's polling page and rewrite page (while still alive) both poll /item/<orig>/rewrite-status
  const origPending = await req(`/item/${orig.id}?rewriting=1`, { headers: adminCookie });
  expect(origPending.status).toBe(200);
  const origPendingHtml = await origPending.text();
  expect(origPendingHtml).toContain('data-mmx-rewrite-pending');
  expect(origPendingHtml).toContain(`data-mmx-rewrite-poll="/item/${orig.id}/rewrite-status"`);
  expect(origPendingHtml).toContain(`href="/item/${orig.id}?rewriting=1"`);

  const rw1PendingHtml = await (await req(`/item/${rw1Id}`, { headers: adminCookie })).text();
  expect(rw1PendingHtml).toContain(`data-mmx-rewrite-poll="/item/${orig.id}/rewrite-status"`);

  // 4. Polling /item/<orig>/rewrite-status while job is open returns pending
  const stPending = await req(`/item/${orig.id}/rewrite-status`, { headers: adminCookie });
  expect(stPending.status).toBe(200);
  expect(await stPending.json()).toEqual({ state: 'pending', jobState: 'ready' });

  // 5. Simulate the worker replacing rw1 with rw2 (rw1 is deleted) and finishing the job
  const rw1Item = (await core.store.items.internal(rw1Id))!;
  const rw2Id = await core.store.rewrites.replace(rw1Id, {
    title: 'Shortened Guide',
    body: 'Concise second rewrite made from the first rewrite.',
    rewrite: {
      of: orig.id, model: 'test-model', instruction: 'rewrite@1', lang: 'en',
      length: 'shorter', how: null, check: [], original_hash: 'h-ra-orig',
    },
  }, [], { again: { fromHash: rw1Item.content_hash } });
  const leased = await core.store.jobs.lease(60, ['rewrite']);
  expect(leased).toBeTruthy();
  await core.store.jobs.finish(leased!.id, { rewrite_id: rw2Id });

  // 6. Polling /item/<orig>/rewrite-status now returns done -> rw2Id (no 404!)
  const stDone = await req(`/item/${orig.id}/rewrite-status`, { headers: adminCookie });
  expect(stDone.status).toBe(200);
  expect(await stDone.json()).toEqual({ state: 'done', rewrite_id: rw2Id });

  // 7. No-JS Refresh on /item/<orig>?rewriting=1 redirects cleanly to /item/<rw2Id> (no 404!)
  const refreshRes = await req(`/item/${orig.id}?rewriting=1`, { headers: adminCookie });
  expect(refreshRes.status).toBe(303);
  expect(refreshRes.headers.get('location')).toBe(`/item/${rw2Id}`);

  // 8. Landing on /item/<rw2Id> renders the new rewrite with Improve row ready
  const rw2Res = await req(`/item/${rw2Id}`, { headers: adminCookie });
  expect(rw2Res.status).toBe(200);
  const rw2Html = await rw2Res.text();
  expect(rw2Html).toContain('Shortened Guide');
  expect(rw2Html).toContain('data-mmx-improve="shorter"');

  // 9. Improving from the original's id also works and redirects to /item/<orig>?rewriting=1
  const origPage2 = await (await req(`/item/${orig.id}`, { headers: adminCookie })).text();
  const origImpStart = origPage2.indexOf('data-mmx-improve="very-short"');
  expect(origImpStart).toBeGreaterThan(-1);
  const origImpTok = origPage2.slice(origImpStart, origImpStart + 600).match(/name=_f value="([^"]+)"/)![1];
  const origGoRes = await req(`/item/${orig.id}/rewrite`, {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: origImpTok, length: 'very-short', lang: 'en' }),
  });
  expect(origGoRes.status).toBe(303);
  expect(origGoRes.headers.get('location')).toBe(`/item/${orig.id}?rewriting=1`);

  await core.close();
});

test('improveRow shows visible reason text when disabled', () => {
  const est = { id: 1, eligible: false, reason: 'No content yet', lang: 'en', source_lang: null, translated: false, length: 'same' as const, chars: 0, chunks: 0, cost_usd: 0, cost_label: '', max_tokens: 0 };
  const html = improveRow(1, est, () => '');
  expect(html).toContain('<span class="text-secondary small ms-1">No content yet</span>');
  expect(html).toContain('disabled');
});
