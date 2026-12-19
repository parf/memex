// API tests (M12): one door, the same rules on every surface; admin operations are audited and
// refused to others; error answers carry no content.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { Access } from '../access/access';
import { adminPrincipal, type Principal } from '../core/model';
import { Api } from './api';

const db = sharedStore();
afterAll(() => db.close());

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner');
  let limit = 1; let woke = 0;
  const api = new Api({ store, owner: 'owner', access, connectors, budget: new Budget(store, () => limit), maxOriginalBytes: 1 << 20,
    setDailyLimit: u => { limit = u; }, wake: () => { woke++; } });
  return { store, api, access, admin: adminPrincipal('owner'), woke: () => woke, limit: () => limit };
}

const client = (over: Partial<Principal> = {}): Principal => ({ name: 'claude-code', user: 'owner', role: 'client', seesPrivate: false, mayResearch: false, ...over });

test('add a note from a surface: stored once per add id, the surface recorded, the worker woken', async () => {
  const { api, admin, store, woke } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'green tea notes', add_id: 'a1' }, 'cli');
  expect(r).toMatchObject({ ok: true, data: { status: 'stored' } });
  const again: any = await api.call(admin, 'add', { text: 'green tea notes', add_id: 'a1' }, 'cli');
  expect(again.data.id).toBe(r.data.id);
  const it = await store.items.get(admin, r.data.id);
  expect(it).toMatchObject({ surface: 'cli', source: 'note', source_key: 'cli:a1' });
  expect(woke()).toBeGreaterThan(0);
  const g: any = await api.call(admin, 'get', { id: r.data.id });
  expect(g.data.originals.length).toBe(1);
  const o: any = await api.call(admin, 'original', { id: r.data.id });
  expect(o.data.text).toBe('green tea notes');
  await store.close();
});

test('a client sees nothing private and is refused admin operations; the refusal is audited without content', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'private plan' }, 'bus');
  const c = client();
  expect(await api.call(c, 'get', { id: r.data.id })).toMatchObject({ ok: false, error: 'not-found' });
  const s: any = await api.call(c, 'search', { q: 'plan' });
  expect(s.data.length).toBe(0);
  expect(await api.call(c, 'purge', { id: r.data.id })).toMatchObject({ ok: false, error: 'denied' });
  const log = await store.access.auditLog();
  expect(log[0]).toMatchObject({ principal: 'claude-code', op: 'denied', target: 'purge' });
  expect((await api.call(c, 'help')) as any).toMatchObject({ ok: true });
  expect(((await api.call(c, 'help')) as any).data.operations).not.toContain('purge');
  expect(await api.call(c, 'nope')).toMatchObject({ ok: false, error: 'bad-request' });
  await store.close();
});

test('research without the right leaves a suggestion (H25); the admin confirms it; audit has no text', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'quantum tea brewing secrets of the east' }, 'mcp');
  const c = client({ seesPrivate: true });
  const res: any = await api.call(c, 'research', { id: r.data.id });
  expect(res.data).toMatchObject({ research: 'suggested' });
  expect((await store.jobs.ofItem(r.data.id)).some(j => j.step === 'research')).toBe(false);
  const sug: any = await api.call(admin, 'suggestions');
  expect(sug.data.map((x: any) => x.id)).toContain(r.data.id);
  const conf: any = await api.call(admin, 'confirm', { suggestion: r.data.id });
  expect(conf.data).toMatchObject({ research: 'queued' });
  expect((await store.jobs.ofItem(r.data.id)).some(j => j.step === 'research')).toBe(true);
  const log = JSON.stringify(await store.access.auditLog());
  expect(log).toContain('"op":"research"');
  expect(log).not.toContain('quantum');
  await store.close();
});

test('mark, route (sticks), archive; bad arguments get short answers', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'a note' });
  expect(((await api.call(admin, 'mark', { id: r.data.id, starred: true })) as any).data).toMatchObject({ starred: true, read: false });
  expect(await api.call(admin, 'mark', { id: r.data.id })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(admin, 'route', { id: r.data.id, route: 'bogus' })).toMatchObject({ ok: false, error: 'bad-request' });
  await api.call(admin, 'route', { id: r.data.id, route: 'ignore' });
  expect(await store.items.setRoute(r.data.id, 'content', { by: 'model' }, false)).toBe(false);
  await api.call(admin, 'archive', { id: r.data.id });
  expect((await store.items.get(admin, r.data.id))!.archived_at).not.toBeNull();
  expect(await api.call(admin, 'get', { id: 'x' })).toMatchObject({ ok: false, error: 'bad-request', message: 'id must be a number' });
  await store.close();
});

test('sources: settings may not hold a secret; pause stops deliveries; limit is kept and applied', async () => {
  const { api, admin, store, limit } = await setup();
  const leak = 'sk-' + 'canary0123456789abcdefghij';
  const bad: any = await api.call(admin, 'source', { action: 'add', name: 'm2', connector: 'note', settings: { key: leak } });
  expect(bad).toMatchObject({ ok: false, error: 'bad-request' });
  expect(bad.message).not.toContain(leak);
  expect(JSON.stringify(await store.access.auditLog())).not.toContain(leak);
  await api.call(admin, 'source', { action: 'pause', name: 'note' });
  expect(await api.call(admin, 'add', { text: 'x' })).toMatchObject({ ok: false, error: 'bad-request' });
  await api.call(admin, 'source', { action: 'resume', name: 'note' });
  expect(await api.call(admin, 'add', { text: 'x' })).toMatchObject({ ok: true });
  await api.call(admin, 'source', { action: 'set', name: 'note', external_models: false });
  expect((await store.sources.get('note'))!.external_models).toBe(false);
  expect(await api.call(admin, 'source', { action: 'sync', name: 'note' })).toMatchObject({ ok: false, error: 'failed' });
  await api.call(admin, 'limit', { usd: 2.5 });
  expect(limit()).toBe(2.5);
  expect(await store.getMeta('daily_usd')).toBe('2.5');
  await store.close();
});

test('tokens: issued once, work for their principal, revocable; the token never reaches the audit log', async () => {
  const { api, admin, store, access } = await setup();
  const t: any = await api.call(admin, 'token', { action: 'issue', name: 'feeds', role: 'reader', label: 'rss' });
  const p = (await access.ofToken(t.data.token))!;
  expect(await api.call(p, 'feed', {})).toMatchObject({ ok: true });
  expect(await api.call(p, 'search', { q: 'x' })).toMatchObject({ ok: false, error: 'denied' });
  expect(JSON.stringify(await store.access.auditLog())).not.toContain(t.data.token);
  await api.call(admin, 'scope', { name: 'feeds', sees_private: true });
  expect((await access.ofToken(t.data.token))!.seesPrivate).toBe(true);
  await api.call(admin, 'token', { action: 'revoke', id: t.data.id });
  expect(await access.ofToken(t.data.token)).toBeNull();
  await store.close();
});

test('a link to research from a caller without the right: no research after the fetch, a suggestion instead (H25)', async () => {
  const { api, admin, store } = await setup();
  const c = client({ seesPrivate: true });
  for (const [op, args] of [['link', { url: 'https://a.example.org/x', research: true }], ['research', { url: 'https://b.example.org/y' }]] as const) {
    const r: any = await api.call(c, op, args, 'mcp');
    expect(r.data.research).toBe('suggested');
    const it = (await store.items.get(admin, r.data.id))!;
    expect((it.extra as any).link.research).toBe(false);
    expect((it.extra as any).research.state).toBe('suggested');
  }
  const r: any = await api.call(admin, 'link', { url: 'https://c.example.org/z', research: true });
  expect(r.data.research).toBe('after-fetch');
  expect(((await store.items.get(admin, r.data.id))!.extra as any).link.research).toBe(true);
  await store.close();
});

test('research on a link already stored is queued now; a finished run is not overwritten by a suggestion; held items are listed', async () => {
  const { api, admin, store } = await setup();
  const first: any = await api.call(admin, 'link', { url: 'https://d.example.org/page' });
  expect(first.data.status).toBe('stored');
  await store.items.mergeExtra(first.data.id, { link: { state: 'fetched' } });
  await store.db.query(`update items set title='Fetched title', body='fetched body' where id=$1`, [first.data.id]);
  const again: any = await api.call(admin, 'research', { url: 'https://d.example.org/page' });
  expect(again.data).toMatchObject({ id: first.data.id, research: 'queued' });
  expect((await store.jobs.ofItem(first.data.id)).some(j => j.step === 'research')).toBe(true);
  expect((await store.items.get(admin, first.data.id))).toMatchObject({ title: 'Fetched title', body: 'fetched body' });
  await store.items.mergeExtra(first.data.id, { research: { state: 'done', run: 1, report: 9 } });
  const c = client({ seesPrivate: true });
  expect(((await api.call(c, 'research', { id: first.data.id })) as any).data.research).toBe('done');
  expect(((await store.items.get(admin, first.data.id))!.extra as any).research).toMatchObject({ state: 'done', report: 9 });
  const leak: any = await api.call(admin, 'add', { text: 'deploy key AKIA' + 'ABCDEFGHIJKLMNOP here' });
  expect(leak.data.held).toBe(true);
  const held: any = await api.call(admin, 'held');
  expect(held.data.map((x: any) => x.id)).toEqual([leak.data.id]);
  expect(held.data[0].scan_hits).toContain('aws-key');
  expect(await api.call(c, 'held')).toMatchObject({ ok: false, error: 'denied' });
  await store.close();
});

test('category op: admin-only, audited, validated against knownCategories, sticks across triage re-run (H50)', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'TypeScript compiler notes' });
  const id = r.data.id as number;
  const c = client({ seesPrivate: true });
  expect(await api.call(c, 'category', { id, category: 'software' })).toMatchObject({ ok: false, error: 'denied' });
  expect(await api.call(admin, 'category', { id, category: 'not-a-category' })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(admin, 'category', { id, category: 'software' })).toMatchObject({ ok: true, data: { id, category: 'software' } });
  const it = (await store.items.get(admin, id))!;
  expect((it.extra as any).enrich.categorize).toMatchObject({ category: 'software', by_person: 'admin' });
  // Model/triage re-run must not overwrite a person's category choice (H50)
  expect(await store.items.setCategory(id, 'news', { model: 'jev' }, false)).toBe(false);
  const { researchSteps } = await import('../research/steps');
  const [step] = researchSteps({ triageExecutor: '#memex/triage@t', researchExecutor: '#memex/research@t', triageModel: 'jev', searchModel: 'm', textModel: 'm', maxModelChars: 4000, maxOriginalBytes: 1e6, refsCap: 5 });
  await step.apply!({ store, item: (await store.items.internal(id))!, job: { id: 1, item_id: id, step: 'triage', attempts: 1 } } as any, { route: 'note', category: 'news', model: 'jev', scores: { route: { note: 0.9 }, category: { news: 0.9 } } });
  const after = (await store.items.get(admin, id))!;
  expect((after.extra as any).enrich.categorize).toMatchObject({ category: 'software', by_person: 'admin' });
  // T3a add with category uses the same unified storage path and also survives model/triage re-run
  const addedWithCat: any = await api.call(admin, 'add', { text: 'Added with category', category: 'ai' });
  const addedId = addedWithCat.data.id as number;
  expect(((await store.items.get(admin, addedId))!.extra as any).enrich.categorize).toMatchObject({ category: 'ai', by_person: 'admin' });
  expect(await store.items.setCategory(addedId, 'news', { model: 'jev' }, false)).toBe(false);
  const log = await store.access.auditLog(5);
  expect(log.some(l => l.op === 'category' && l.target === `id:${id}` && (l.detail as any).category === 'software')).toBe(true);
  await store.close();
});

test('facets op: visibility-filtered source and category counts never leak hidden sources or categories', async () => {
  const { api, admin, store } = await setup();
  const { ingest } = await import('../ingest/ingest');
  const pub = await ingest(store, {
    kind: 'note', source: 'pub-src', sourceKey: 'p1', title: 'Public AI note', text: 'public ai note',
    original: new TextEncoder().encode('public ai note'),
  }, { name: 'pub-src', owner: 'owner', visibility: 'public', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  await api.call(admin, 'category', { id: pub.id!, category: 'ai' });

  const priv = await ingest(store, {
    kind: 'note', source: 'secret-src', sourceKey: 's1', title: 'Private finance note', text: 'private finance note',
    original: new TextEncoder().encode('private finance note'),
  }, { name: 'secret-src', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  await api.call(admin, 'category', { id: priv.id!, category: 'business' });

  // Archived and junk items must be excluded just like feed/search
  const junk = await ingest(store, {
    kind: 'note', source: 'junk-src', sourceKey: 'j1', title: 'Spam', text: 'spam',
    original: new TextEncoder().encode('spam'), route: 'ignore',
  }, { name: 'junk-src', owner: 'owner', visibility: 'public', externalModels: false, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
  expect(junk.id).toBeTruthy();

  const adminFacets: any = await api.call(admin, 'facets');
  expect(adminFacets.ok).toBe(true);
  expect(adminFacets.data.sources).toEqual([
    { name: 'pub-src', count: 1 },
    { name: 'secret-src', count: 1 },
  ]);
  expect(adminFacets.data.categories).toEqual([
    { name: 'ai', count: 1 },
    { name: 'business', count: 1 },
  ]);

  // Non-private client must see neither the private item in counts nor the hidden source/category names
  const c = client({ seesPrivate: false });
  const clientFacets: any = await api.call(c, 'facets');
  expect(clientFacets.ok).toBe(true);
  expect(clientFacets.data.sources).toEqual([{ name: 'pub-src', count: 1 }]);
  expect(clientFacets.data.categories).toEqual([{ name: 'ai', count: 1 }]);
  expect(JSON.stringify(clientFacets.data)).not.toContain('secret-src');
  expect(JSON.stringify(clientFacets.data)).not.toContain('business');
  await store.close();
});

test('duplicates op: finds exact-hash duplicates respecting visibility (D40)', async () => {
  const { api, admin, store } = await setup();
  const raw = new TextEncoder().encode('identical payload for duplicate check');
  const first = await store.items.store({
    kind: 'note', source: 'src-a', sourceKey: 'k1', contentHash: 'deadbeef01', title: 'First copy', body: 'identical payload',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const second = await store.items.store({
    kind: 'note', source: 'src-b', sourceKey: 'k2', contentHash: 'deadbeef01', title: 'Public copy', body: 'identical payload',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const privCopy = await store.items.store({
    kind: 'note', source: 'src-c', sourceKey: 'k3', contentHash: 'deadbeef01', title: 'Private copy', body: 'identical payload',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });

  const adminDups: any = await api.call(admin, 'duplicates', { id: first.id });
  expect(adminDups.ok).toBe(true);
  expect(adminDups.data.map((d: any) => d.id)).toEqual([privCopy.id, second.id]);
  expect(adminDups.data.every((d: any) => d.how === 'exact')).toBe(true);

  const c = client({ seesPrivate: false });
  const clientDups: any = await api.call(c, 'duplicates', { id: first.id });
  expect(clientDups.ok).toBe(true);
  expect(clientDups.data.map((d: any) => d.id)).toEqual([second.id]);
  await store.close();
});

test('runs op: hides unviewable report_item and refs from callers without private access', async () => {
  const { api, admin, store } = await setup();
  const raw = new TextEncoder().encode('x');
  const req = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'pub-req', contentHash: 'h-req', title: 'Public request', body: 'research: tea',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const privRep = await store.items.store({
    kind: 'report', source: 'research', sourceKey: 'priv-rep', contentHash: 'h-rep', title: 'Private report', body: 'secret findings',
    owner: 'owner', visibility: 'private', trust: 'trusted', parentId: req.id, original: { bytes: raw, truncated: false },
  });
  const privRef = await store.items.store({
    kind: 'page', source: 'research', sourceKey: 'priv-ref', contentHash: 'h-pref', title: 'Private ref', body: 'secret page',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const pubRef = await store.items.store({
    kind: 'page', source: 'research', sourceKey: 'pub-ref', contentHash: 'h-pubref', title: 'Public ref', body: 'public page',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const runId = await store.runs.start(req.id, 'owner', 'manual', 'tea', 'link');
  await store.runs.finish(runId, 'done', privRep.id, [
    { item_id: privRef.id, url: 'https://priv.example/a' },
    { item_id: pubRef.id, url: 'https://pub.example/b' },
  ]);

  const c = client({ seesPrivate: false });
  const clientRuns: any = await api.call(c, 'runs', { id: req.id });
  expect(clientRuns.ok).toBe(true);
  expect(clientRuns.data).toHaveLength(1);
  expect(clientRuns.data[0].report_item).toBeNull();
  expect(clientRuns.data[0].report_title).toBeNull();
  expect(clientRuns.data[0].refs).toEqual([{ item_id: pubRef.id, url: 'https://pub.example/b', title: 'Public ref' }]);

  const adminRuns: any = await api.call(admin, 'runs', { id: req.id });
  expect(adminRuns.ok).toBe(true);
  expect(adminRuns.data[0].report_item).toBe(privRep.id);
  expect(adminRuns.data[0].report_title).toBe('Private report');
  expect(adminRuns.data[0].refs.map((r: any) => r.item_id)).toEqual([privRef.id, pubRef.id]);
  await store.close();
});

test('source titles: add, set, clear, length/control validation, admin-only, audited, and get.source_title', async () => {
  const { api, admin, store } = await setup();
  const c = client({ seesPrivate: false });

  // Add source with title (trimmed)
  const added: any = await api.call(admin, 'source', {
    action: 'add', name: 'wiki', connector: 'note',
    title: "  Parf's wiki folder  ",
    external_models: false, accepts_research: false,
    settings: { root: 'wiki' },
  });
  expect(added.ok).toBe(true);
  expect(added.data.settings.title).toBe("Parf's wiki folder");
  expect(added.data.settings.root).toBe('wiki');

  // Non-admin cannot set title
  const denied: any = await api.call(c, 'source', { action: 'set', name: 'wiki', title: 'Hijack' });
  expect(denied.ok).toBe(false);
  expect(denied.error).toBe('denied');

  // >80 chars rejected; control chars rejected
  const tooLong: any = await api.call(admin, 'source', { action: 'set', name: 'wiki', title: 'a'.repeat(81) });
  expect(tooLong.ok).toBe(false);
  expect(tooLong.error).toBe('bad-request');
  const newline: any = await api.call(admin, 'source', { action: 'set', name: 'wiki', title: 'line1\nline2' });
  expect(newline.ok).toBe(false);
  expect(newline.error).toBe('bad-request');

  // Update title via source set (preserving other settings)
  const updated: any = await api.call(admin, 'source', { action: 'set', name: 'wiki', title: 'Team Wiki' });
  expect(updated.ok).toBe(true);
  expect(updated.data.settings.title).toBe('Team Wiki');
  expect(updated.data.settings.root).toBe('wiki');

  // get returns source_title even for non-admin clients
  const raw = new TextEncoder().encode('hello wiki');
  const it = await store.items.store({
    kind: 'note', source: 'wiki', sourceKey: 'w-1', contentHash: 'wh-1', title: 'Wiki page', body: 'hello wiki',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const gotClient: any = await api.call(c, 'get', { id: it.id });
  expect(gotClient.ok).toBe(true);
  expect(gotClient.data.source_title).toBe('Team Wiki');

  // Clear title with empty string
  const cleared: any = await api.call(admin, 'source', { action: 'set', name: 'wiki', title: '   ' });
  expect(cleared.ok).toBe(true);
  expect(cleared.data.settings.title).toBeUndefined();
  expect(cleared.data.settings.root).toBe('wiki');
  const gotAfterClear: any = await api.call(c, 'get', { id: it.id });
  expect(gotAfterClear.data.source_title).toBeNull();

  // Audited
  const audit: any = await api.call(admin, 'audit', { limit: 20 });
  expect(audit.ok).toBe(true);
  expect(audit.data.filter((a: any) => a.op === 'source' && a.target === 'name:wiki').length).toBeGreaterThanOrEqual(3);
  await store.close();
});

test('feed-redesign backend: cross-filtered facets under q/filters/visibility, uncategorized, and batch mark ids[]', async () => {
  const { api, admin, store } = await setup();
  const raw = new TextEncoder().encode('x');
  await api.call(admin, 'source', { action: 'set', name: 'note', title: 'Quick Notes' });
  const a = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'fr-1', contentHash: 'h-fr-1', title: 'Sencha Guide', body: 'matcha sencha tea',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    extra: {
      enrich: {
        categorize: { category: 'ai', list: [{ category: 'ai', weight: 0.9 }, { category: 'science', weight: 0.55 }] },
        summarize: { title: 'Sencha Guide', summary: 'Steep at 70C.', tags: ['tea', 'green', 'japan'] },
      },
    },
    original: { bytes: raw, truncated: false },
  });
  const b = await store.items.store({
    kind: 'report', source: 'link', sourceKey: 'fr-2', contentHash: 'h-fr-2', title: 'Oolong Report', body: 'oolong tea study',
    owner: 'owner', visibility: 'private', trust: 'trusted', route: 'content',
    extra: { citations: [{ url: 'https://a.example' }, { url: 'https://b.example' }], enrich: { categorize: { category: null, list: [] } } },
    original: { bytes: raw, truncated: false },
  });

  // Admin facets with no filter: sees both, multi-category item overlaps across ai & science, empty list counts as uncategorized
  const fAll: any = await api.call(admin, 'facets', {});
  expect(fAll.ok).toBe(true);
  expect(fAll.data.total).toBe(2);
  expect(fAll.data.uncategorized).toBe(1);
  expect(fAll.data.categories).toEqual([{ name: 'ai', count: 1 }, { name: 'science', count: 1 }]);
  expect(fAll.data.sources).toContainEqual({ name: 'note', title: 'Quick Notes', count: 1 });
  expect(fAll.data.kinds).toEqual(expect.arrayContaining([{ name: 'note', count: 1 }, { name: 'report', count: 1 }]));

  // Secondary category filter uses M30 list membership (@>)
  const sciFeed: any = await api.call(admin, 'feed', { category: 'science' });
  expect(sciFeed.ok).toBe(true);
  expect(sciFeed.data.map((x: any) => x.id)).toEqual([a.id]);

  // Cross-filtering: selecting source=note keeps other sources in sources[], narrows categories/kinds/total
  const fNote: any = await api.call(admin, 'facets', { source: 'note' });
  expect(fNote.data.total).toBe(1);
  expect(fNote.data.sources).toHaveLength(2);
  expect(fNote.data.uncategorized).toBe(0);
  expect(fNote.data.kinds).toEqual([{ name: 'note', count: 1 }]);

  // Uncategorized filter works in feed
  const uncatFeed: any = await api.call(admin, 'feed', { category: '__uncategorized__' });
  expect(uncatFeed.ok).toBe(true);
  expect(uncatFeed.data.map((x: any) => x.id)).toEqual([b.id]);
  expect(uncatFeed.data[0].citations_count).toBe(2);

  // Keyword q narrows facets and respects M28 visibility
  const fQ: any = await api.call(admin, 'facets', { q: 'tea' });
  expect(fQ.data.total).toBe(2);
  const c = client({ seesPrivate: false });
  const fClientQ: any = await api.call(c, 'facets', { q: 'tea' });
  expect(fClientQ.data.total).toBe(1);
  expect(fClientQ.data.uncategorized).toBe(0);

  // Batch mark ids[] marks only visible existing ids, skips missing silently, rejects >100
  const mBatch: any = await api.call(admin, 'mark', { ids: [a.id, 999999], read: true });
  expect(mBatch.ok).toBe(true);
  expect(mBatch.data).toMatchObject({ marked: 1, ids: [a.id], read: true });
  expect((await store.items.userState('owner', a.id)).read).toBe(true);
  expect((await store.items.userState('owner', b.id)).read).toBe(false);
  const mTooMany: any = await api.call(admin, 'mark', { ids: Array.from({ length: 101 }, (_, i) => i + 1), read: true });
  expect(mTooMany.ok).toBe(false);
  expect(mTooMany.error).toBe('bad-request');
  await store.close();
});

test('unarchive op + Archive soft-delete: hidden everywhere when off, shown+marked when admin archived=true, ignored for non-admin, clears removed_upstream', async () => {
  const { api, admin, store } = await setup();
  const a = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ar-1', contentHash: 'arh-1', title: 'Archived Oolong Note', body: 'special oolong brewing guide',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('special oolong brewing guide'), truncated: false },
  });
  const b = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ar-2', contentHash: 'arh-2', title: 'Live Oolong Note', body: 'live oolong brewing guide',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('live oolong brewing guide'), truncated: false },
  });
  await api.call(admin, 'category', { id: a.id, category: 'science' });
  await api.call(admin, 'category', { id: b.id, category: 'science' });

  // Seed vectors & related link between a and b
  await store.vectors.putChunks(a.id, 'emb', 'h1', [{ ord: 0, text: 'oolong', vector: [1, 0, 0] }]);
  await store.vectors.putChunks(b.id, 'emb', 'h2', [{ ord: 0, text: 'oolong', vector: [0.99, 0.01, 0] }]);
  await store.vectors.setRelated(b.id, 'link', [{ id: a.id, score: 0.9 }]);

  // Simulate upstream removal (sets archived_at + extra.removed_upstream)
  await store.items.removeKey('note', 'ar-1');
  const archivedRow = (await store.items.get(admin, a.id))!;
  expect(archivedRow.archived_at).not.toBeNull();
  expect((archivedRow.extra as any).removed_upstream).toBeTruthy();

  // Hidden everywhere when archived is off: feed, search, facets, related, similar, research personal-knowledge build
  expect(((await api.call(admin, 'feed')) as any).data.map((x: any) => x.id)).toEqual([b.id]);
  expect(((await api.call(admin, 'search', { q: 'oolong' })) as any).data.map((x: any) => x.id)).toEqual([b.id]);
  expect(((await api.call(admin, 'facets')) as any).data.categories).toEqual([{ name: 'science', count: 1 }]);
  expect(((await api.call(admin, 'related', { id: b.id })) as any).data).toEqual([]);
  expect(((await api.call(admin, 'similar', { id: b.id })) as any).data).toEqual([]);

  // Research personal-knowledge search (known) excludes archived item
  const { researchSteps } = await import('../research/steps');
  const [, resStep] = researchSteps({ triageExecutor: '#t', researchExecutor: '#r', triageModel: 'm', searchModel: 'm', textModel: 'm', maxModelChars: 4000, maxOriginalBytes: 1e6, refsCap: 5 });
  const reqItem = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'ar-req', contentHash: 'arh-req', title: 'oolong brewing', body: 'oolong brewing',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('oolong brewing'), truncated: false },
  });
  const built: any = await resStep.build!({ store, item: (await store.items.internal(reqItem.id))!, job: { id: 1, item_id: reqItem.id, step: 'research', attempts: 1 } } as any);
  expect(built.known.map((k: any) => k.id)).toContain(b.id);
  expect(built.known.map((k: any) => k.id)).not.toContain(a.id);

  // Admin with archived=true sees archived item marked archived: true in feed, search, and facets
  const adminFeedArch: any = await api.call(admin, 'feed', { archived: true });
  const archHit = adminFeedArch.data.find((x: any) => x.id === a.id);
  expect(archHit).toBeTruthy();
  expect(archHit.archived).toBe(true);
  const adminSearchArch: any = await api.call(admin, 'search', { q: 'oolong', archived: true });
  expect(adminSearchArch.data.map((x: any) => x.id)).toContain(a.id);
  expect(((await api.call(admin, 'facets', { archived: true })) as any).data.categories).toEqual([{ name: 'science', count: 2 }]);

  // Non-admin client: archived=true is silently ignored on feed, search, facets; unarchive is denied
  const c = client({ seesPrivate: true });
  expect(((await api.call(c, 'feed', { archived: true })) as any).data.map((x: any) => x.id)).not.toContain(a.id);
  expect(((await api.call(c, 'search', { q: 'oolong', archived: true })) as any).data.map((x: any) => x.id)).not.toContain(a.id);
  expect(((await api.call(c, 'facets', { archived: true })) as any).data.categories).toEqual([{ name: 'science', count: 1 }]);
  expect(await api.call(c, 'unarchive', { id: a.id })).toMatchObject({ ok: false, error: 'denied' });

  // Admin unarchive clears archived_at AND extra.removed_upstream
  expect(await api.call(admin, 'unarchive', { id: a.id })).toEqual({ ok: true, data: { id: a.id, archived: false } });
  const restored = (await store.items.get(admin, a.id))!;
  expect(restored.archived_at).toBeNull();
  expect((restored.extra as any).removed_upstream).toBeUndefined();
  expect(((await api.call(admin, 'feed')) as any).data.map((x: any) => x.id)).toContain(a.id);

  // Both archive and unarchive write audit rows
  expect(await api.call(admin, 'archive', { id: a.id })).toEqual({ ok: true, data: { id: a.id, archived: true } });
  expect(await api.call(admin, 'unarchive', { id: a.id })).toEqual({ ok: true, data: { id: a.id, archived: false } });
  const log = await store.access.auditLog(20);
  expect(log.some(l => l.op === 'archive' && l.target === `id:${a.id}`)).toBe(true);
  expect(log.some(l => l.op === 'unarchive' && l.target === `id:${a.id}`)).toBe(true);

  await store.close();
});

test('M32 resummarize: selects stale v1 items, holds jobs behind estimate until confirmed, and sample mode stores nothing', async () => {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner', {}, { external_models: true });
  await connectors.ensureSource('priv', 'note', 'owner', {}, { external_models: false });
  const access = new Access(store, 'owner');
  let sampleCalls = 0;
  const api = new Api({
    store, owner: 'owner', access, connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20,
    sampleSummarize: async item => {
      sampleCalls++;
      return {
        title: item.title,
        summary: 'Cuts latency by 40% in benchmarks. Verified across three nodes.',
        tags: ['perf'],
        model: 'test-model',
      };
    },
  });
  const admin = adminPrincipal('owner');
  const c = client({ seesPrivate: true });
  const raw = new TextEncoder().encode('body');

  // 1a) Stale v1 item (should be selected)
  const stale = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'st-1', contentHash: 'h-st-1', title: 'Cache Tuning', body: 'Cuts latency 40%',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { enrich: { summarize: { title: 'Cache Tuning', summary: 'Notes on cache tuning.', tags: ['cache'], instruction: 'summarize@1' } } },
  });
  // 1b) Stale v2 item (should ALSO be selected now that current is summarize@3)
  const staleV2 = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'st-1b', contentHash: 'h-st-1b', title: 'Tool Benchmark', body: 'Single binary toolkit.',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { enrich: { summarize: { title: 'Tool Benchmark', summary: 'Benchmarks report 0.42 s.', tags: ['tools'], instruction: 'summarize@2' } } },
  });
  // 2) Already v4 (skipped)
  await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'st-2', contentHash: 'h-st-2', title: 'Fresh Item', body: 'Fresh body',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { enrich: { summarize: { title: 'Fresh Item', summary: 'Already updated.', tags: [], instruction: 'summarize@4' } } },
  });
  // 3) Person-edited v1 summary (skipped)
  await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'st-3', contentHash: 'h-st-3', title: 'Human Edited', body: 'Body',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { enrich: { summarize: { title: 'Human Edited', summary: 'Handwritten.', tags: [], instruction: 'summarize@1', by_person: true } } },
  });
  // 4) Source with external_models=false (skipped)
  await store.items.store({
    kind: 'note', source: 'priv', sourceKey: 'st-4', contentHash: 'h-st-4', title: 'Local Only', body: 'Secret',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { enrich: { summarize: { title: 'Local Only', summary: 'Old.', tags: [], instruction: 'summarize@1' } } },
  });

  // Non-admin refused
  const denied: any = await api.call(c, 'resummarize', { stale: true });
  expect(denied.ok).toBe(false);
  expect(denied.error).toBe('denied');

  // Sample mode previews without storing anything
  const sampleRes: any = await api.call(admin, 'resummarize', { sample: 20 });
  expect(sampleRes.ok).toBe(true);
  expect(sampleRes.data.mode).toBe('sample');
  expect(sampleRes.data.stored).toBe(false);
  expect(sampleRes.data.count).toBe(2);
  expect(sampleCalls).toBe(2);
  expect(sampleRes.data.samples.map((x: any) => x.id).sort()).toEqual([stale.id, staleV2.id].sort());
  const sampleV1 = sampleRes.data.samples.find((x: any) => x.id === stale.id);
  expect(sampleV1).toMatchObject({
    id: stale.id,
    old_instruction: 'summarize@1',
    old_summary: 'Notes on cache tuning.',
    new_first_sentence: 'Cuts latency by 40% in benchmarks.',
  });
  const sampleV2 = sampleRes.data.samples.find((x: any) => x.id === staleV2.id);
  expect(sampleV2).toMatchObject({
    id: staleV2.id,
    old_instruction: 'summarize@2',
    old_summary: 'Benchmarks report 0.42 s.',
  });
  // Verify DB completely unchanged after sample mode
  const afterSample = await store.items.get(admin, stale.id);
  expect((afterSample!.extra as any).enrich.summarize.instruction).toBe('summarize@1');
  expect(await store.jobs.ofItem(stale.id)).toHaveLength(0);
  expect(await store.sources.estimates('waiting')).toHaveLength(0);

  // Queue mode creates an estimate and holds jobs (zero ready jobs before confirm)
  const qRes: any = await api.call(admin, 'resummarize', { stale: true });
  expect(qRes.ok).toBe(true);
  expect(qRes.data).toMatchObject({ items: 2, calls: 2, state: 'waiting', instruction: 'summarize@4' });
  expect(qRes.data.estimate).toBeGreaterThan(0);
  const jobsBefore = await store.jobs.ofItem(stale.id);
  expect(jobsBefore).toHaveLength(1);
  expect(jobsBefore[0]).toMatchObject({ step: 'enrich', state: 'held' });
  expect((await store.jobs.counts()).ready).toBe(0);

  // Confirming the estimate releases the held job to ready
  const conf: any = await api.call(admin, 'confirm', { estimate: qRes.data.estimate, yes: true });
  expect(conf.ok).toBe(true);
  expect(conf.data).toMatchObject({ jobs: 2, state: 'confirmed' });
  expect((await store.jobs.ofItem(stale.id))[0].state).toBe('ready');
  expect((await store.jobs.ofItem(staleV2.id))[0].state).toBe('ready');

  // Bad sample arguments -> 400 bad-request (never fall through to queue mode)
  for (const bad of ['abc', 0, -3, 21, 1.5]) {
    const rBad: any = await api.call(admin, 'resummarize', { sample: bad });
    expect(rBad.ok).toBe(false);
    expect(rBad.error).toBe('bad-request');
  }
  await store.close();
});

test('tag filter: repeatable AND semantics, normalised case/trim matching, parameterized, visibility enforced', async () => {
  const { api, admin, store } = await setup();
  const a = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'tg-1', contentHash: 'tgh-1', title: 'Oolong AI', body: 'matcha neural tea',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('matcha neural tea'), truncated: false },
  });
  const b = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'tg-2', contentHash: 'tgh-2', title: 'Oolong Only', body: 'matcha leaf tea',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('matcha leaf tea'), truncated: false },
  });
  const priv = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'tg-3', contentHash: 'tgh-3', title: 'Private AI', body: 'matcha secret tea',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: new TextEncoder().encode('matcha secret tea'), truncated: false },
  });
  await store.items.mergeExtra(a.id, { enrich: { summarize: { title: 'Oolong AI', summary: 's', tags: ['Machine Learning', ' #Tea '] } } });
  await store.items.mergeExtra(b.id, { enrich: { summarize: { title: 'Oolong Only', summary: 's', tags: ['tea'] } } });
  await store.items.mergeExtra(priv.id, { enrich: { summarize: { title: 'Private AI', summary: 's', tags: ['machine-learning'] } } });

  // Single tag (case/whitespace/normalised) on feed & search
  const f1: any = await api.call(admin, 'feed', { tag: '  TEA ' });
  expect(f1.ok).toBe(true);
  expect(f1.data.map((x: any) => x.id).sort()).toEqual([a.id, b.id].sort());

  const s1: any = await api.call(admin, 'search', { q: 'matcha', tag: 'Machine_Learning' });
  expect(s1.ok).toBe(true);
  expect(s1.data.map((x: any) => x.id).sort()).toEqual([a.id, priv.id].sort());

  // Repeatable AND semantics
  const both: any = await api.call(admin, 'feed', { tag: ['tea', 'machine-learning'] });
  expect(both.ok).toBe(true);
  expect(both.data.map((x: any) => x.id)).toEqual([a.id]);

  // Parameterized SQL safety
  const sqli: any = await api.call(admin, 'feed', { tag: "tea' or '1'='1" });
  expect(sqli.ok).toBe(true);
  expect(sqli.data).toEqual([]);

  // Visibility enforced for non-private client
  const c = client({ seesPrivate: false });
  const cf: any = await api.call(c, 'feed', { tag: 'machine-learning' });
  expect(cf.ok).toBe(true);
  expect(cf.data.map((x: any) => x.id)).toEqual([a.id]);

  // Non-string tag rejected
  expect(await api.call(admin, 'feed', { tag: [123] })).toMatchObject({ ok: false, error: 'bad-request' });

  await store.close();
});

test('source title defaults on creation + built-in pseudo-source titles (research, web)', async () => {
  const { defaultSourceTitle, displaySourceTitle } = await import('../core/sources');
  expect(defaultSourceTitle('chat', { agent: '#telegram/bot' })).toBe('Telegram');
  expect(defaultSourceTitle('chat', { agent: '#slack/workspace' })).toBe('Slack');
  expect(defaultSourceTitle('folder', { root: 'work/notes/' })).toBe('Notes');
  expect(defaultSourceTitle('mail', {})).toBe('Mail');
  expect(displaySourceTitle('research')).toBe('Research');
  expect(displaySourceTitle('web')).toBe('Added on web');

  const { api, admin, store } = await setup();
  const resItem = await store.items.store({
    kind: 'report', source: 'research', sourceKey: 'r-1', contentHash: 'rh-1', title: 'Report', body: 'body',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('body'), truncated: false },
  });
  const got: any = await api.call(admin, 'get', { id: resItem.id });
  expect(got.data.source_title).toBe('Research');
  const feedRes: any = await api.call(admin, 'feed', {});
  expect(feedRes.data.find((x: any) => x.id === resItem.id).source_title).toBe('Research');
  const fac: any = await api.call(admin, 'facets', {});
  expect(fac.data.sources.find((x: any) => x.name === 'research').title).toBe('Research');
  await store.close();
});

test('since relative time scope (1w..1y, all): feed, search, facets follow it; topTags/newTags keep fixed windows; API default stays all', async () => {
  const { api, admin, store } = await setup();
  const recent = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'sc-1', contentHash: 'sch-1', title: 'Recent Oolong', body: 'oolong recent note',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('oolong recent note'), truncated: false },
  });
  const old = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'sc-2', contentHash: 'sch-2', title: 'Old Oolong', body: 'oolong old note',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('oolong old note'), truncated: false },
  });
  await store.items.mergeExtra(recent.id, { enrich: { summarize: { title: 'Recent Oolong', summary: 's', tags: ['fresh-tag', 'vintage-tag'] } } });
  await store.items.mergeExtra(old.id, { enrich: { summarize: { title: 'Old Oolong', summary: 's', tags: ['vintage-tag'] } } });
  // Push `old` back 45 days (outside 2w/1m, inside 2m/3m)
  await store.db.query(`update items set created_at = now() - interval '45 days' where id = $1`, [old.id]);

  // API default (no since) returns all items
  expect(((await api.call(admin, 'feed', {})) as any).data.map((x: any) => x.id).sort()).toEqual([recent.id, old.id].sort());
  expect(((await api.call(admin, 'feed', { since: 'all' })) as any).data.map((x: any) => x.id).sort()).toEqual([recent.id, old.id].sort());

  // since=2w filters feed, search, and facet total/sources/kinds, while topTags keeps its 3-month window
  expect(((await api.call(admin, 'feed', { since: '2w' })) as any).data.map((x: any) => x.id)).toEqual([recent.id]);
  expect(((await api.call(admin, 'search', { q: 'oolong', since: '2w' })) as any).data.map((x: any) => x.id)).toEqual([recent.id]);
  const f2w: any = await api.call(admin, 'facets', { since: '2w' });
  expect(f2w.data.total).toBe(1);
  expect(f2w.data.sources).toEqual([{ name: 'note', count: 1 }]);
  expect(f2w.data.topTags.map((t: any) => t.name)).toContain('vintage-tag');

  // since=2m includes both
  expect(((await api.call(admin, 'feed', { since: '2m' })) as any).data.map((x: any) => x.id).sort()).toEqual([recent.id, old.id].sort());
  const f2m: any = await api.call(admin, 'facets', { since: '2m' });
  expect(f2m.data.total).toBe(2);

  // Invalid since rejected with 400 bad-request
  expect(await api.call(admin, 'feed', { since: 'bogus-scope' })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(admin, 'feed', { since: '2026-01-01T00:00:00Z' })).toMatchObject({ ok: true });

  await store.close();
});

test('M4 & M12: source reset clears saved state (H58 state_version kept); confirm job retry|drop and not-found', async () => {
  const { api, admin, store, woke } = await setup();
  await store.sources.saveState('note', { cursor: 42 }, 2);
  const before = await store.sources.get('note');
  expect(before?.state).toEqual({ cursor: 42 });
  expect(before?.state_version).toBe(2);

  const rst: any = await api.call(admin, 'source', { action: 'reset', name: 'note' });
  expect(rst).toMatchObject({ ok: true });
  const after = await store.sources.get('note');
  expect(after?.state).toEqual({});

  const added: any = await api.call(admin, 'add', { text: 'job confirm test' });
  const jobs = await store.jobs.ofItem(added.data.id);
  const jid = jobs[0].id;
  const leased = await store.jobs.lease(60);
  expect(leased?.id).toBe(jid);
  await store.jobs.fail(jid, 'boom', 1, 0);
  expect((await store.jobs.get(jid))?.state).toBe('failed');

  const wakesBefore = woke();
  const retried: any = await api.call(admin, 'confirm', { job: jid, action: 'retry' });
  expect(retried).toMatchObject({ ok: true });
  expect((await store.jobs.get(jid))?.state).toBe('ready');
  expect(woke()).toBeGreaterThan(wakesBefore);

  // Park again so drop applies to a parked job
  const leased2 = await store.jobs.lease(60);
  expect(leased2?.id).toBe(jid);
  await store.jobs.fail(jid, 'boom2', 1, 0);
  const dropped: any = await api.call(admin, 'confirm', { job: jid, action: 'drop' });
  expect(dropped).toMatchObject({ ok: true });
  expect((await store.jobs.get(jid))?.state).toBe('dropped');

  const missing: any = await api.call(admin, 'confirm', { job: 999999, action: 'retry' });
  expect(missing).toMatchObject({ ok: false, error: 'not-found' });

  await store.close();
});

test('M4 source remove: admin-only, explicit confirm with item count, keeps items/originals/votes, cleans estimates/jobs/shares, tombstones restart, source add clears tombstone, later deliveries fail visibly', async () => {
  const { api, admin, store } = await setup();
  const { Core } = await import('../bus/core');
  const { loadSettings } = await import('../core/config');

  // Add a mail source with 2 items, a vote, a share, an open estimate and a held job
  const mailCfg = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', imap_agent: '#imap/a@t', mail_folder: 'memex' }) });
  const nobus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core1 = await Core.open(mailCfg, nobus, () => {}, store);
  expect(await store.sources.get('mail')).toBeTruthy();

  const raw = new TextEncoder().encode('original mail text');
  const estId = await store.sources.openEstimate('mail', 'backlog');
  const a = await store.items.store({
    kind: 'mail', source: 'mail', sourceKey: 'm-1', contentHash: 'hm-1', title: 'Kept Mail 1', body: 'mail body one',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  }, [{ step: 'enrich', heldBy: estId }]);
  const b = await store.items.store({
    kind: 'mail', source: 'mail', sourceKey: 'm-2', contentHash: 'hm-2', title: 'Kept Mail 2', body: 'mail body two',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  await store.votes.set('owner', a.id, 'up');
  await store.groups.create('team', 'Team', 'owner');
  await store.groups.shareSource('mail', 'team', 'owner');

  // 1. Non-admin refused
  expect(await api.call(client({ seesPrivate: true }), 'source', { action: 'remove', name: 'mail', confirm: true })).toMatchObject({ ok: false, error: 'denied' });

  // 2. Without explicit confirm: tells caller how many items stay and does NOT remove
  const preview: any = await api.call(admin, 'source', { action: 'remove', name: 'mail' });
  expect(preview).toMatchObject({ ok: true, data: { name: 'mail', removed: false, confirm_required: true, items: 2 } });
  expect(preview.data.message).toContain('2 stored items');
  expect(await store.sources.get('mail')).toBeTruthy();

  // 3. With confirm=true: removes source, cascades shares, declines open estimate, drops held jobs, audits
  const rm: any = await api.call(admin, 'source', { action: 'remove', name: 'mail', confirm: true });
  expect(rm).toMatchObject({ ok: true, data: { name: 'mail', removed: true, items: 2, estimates_closed: 1, jobs_dropped: 1 } });
  expect(await store.sources.get('mail')).toBeNull();
  expect(await store.groups.groupsOfSource('mail')).toEqual([]);
  expect(await store.sources.estimates('waiting')).toEqual([]);
  expect((await store.jobs.ofItem(a.id)).every(j => j.state === 'dropped')).toBe(true);
  expect((await store.access.auditLog(5)).some(e => e.op === 'source')).toBe(true);

  // 4. Stored items, originals, and votes stay readable under their existing visibility
  expect((await store.items.get(admin, a.id))?.title).toBe('Kept Mail 1');
  expect((await store.items.get(client(), a.id))).toBeNull();
  expect((await store.items.get(client(), b.id))?.title).toBe('Kept Mail 2');
  expect((await store.items.originals(admin, a.id)).length).toBe(1);
  expect((await store.votes.tally('owner', a.id)).up).toBe(1);

  // 5. Next start does NOT resurrect the removed mail source (tombstone holds)
  const core2 = await Core.open(mailCfg, nobus, () => {}, store);
  expect(await store.sources.get('mail')).toBeNull();

  // 6. Later deliveries to the removed source leave a could-not-ingest record
  await core2.connectors.deliver('mail', { body: 'hello', from: '#imap/a@t', topic: 'mail', messageId: 'late-1' }, { maxOriginalBytes: 1e6 });
  const failed = (await store.db.query<{ n: number }>(`select count(*)::int n from failed_ingest where source='mail'`)).rows[0].n;
  expect(failed).toBeGreaterThanOrEqual(1);

  // 7. Explicit `source add` clears the tombstone and creates the source again
  const readd: any = await core2.api.call(admin, 'source', {
    action: 'add', name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/a@t', folder: 'memex' },
  });
  expect(readd).toMatchObject({ ok: true, data: { name: 'mail', connector: 'mail' } });
  expect(await store.sources.isRemoved('mail')).toBe(false);

  void core1;
  await core2.close();
});

test('M4 source remove invariants: preserves group visibility via item_shares, preserves external_models=false privacy, refuses built-ins note/link, leaves waiting/running jobs intact', async () => {
  const { api, admin, store } = await setup();
  const { scopeIds } = await import('../core/recategorize');
  const raw = new TextEncoder().encode('body');

  // Built-in sources note and link cannot be removed
  expect(await api.call(admin, 'source', { action: 'remove', name: 'note', confirm: true })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(admin, 'source', { action: 'remove', name: 'link', confirm: true })).toMatchObject({ ok: false, error: 'bad-request' });

  // Setup source `s1` initially external_models=true, store item1, then flip s1 to external_models=false
  await store.sources.ensure({ name: 's1', connector: 'mail', settings: {}, owner: 'owner', visibility: 'private', external_models: true, accepts_research: false, enrichers: null, priority: 0 });
  const item1 = await store.items.store({
    kind: 'mail', source: 's1', sourceKey: 'k1', contentHash: 'hk1', title: 'Shared Private Mail', body: 'secret team memo',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { ingest: { external_models: true } },
  });
  await store.sources.update('s1', { external_models: false });

  // Share source `s1` with group `team` containing `alice` (not `bob`)
  await store.access.upsertPrincipal({ name: 'alice', user_name: 'alice', role: 'client', sees_private: false, may_research: false });
  await store.access.upsertPrincipal({ name: 'bob', user_name: 'bob', role: 'client', sees_private: false, may_research: false });
  await store.groups.create('team', 'Team', 'owner');
  await store.groups.addMember('team', 'alice', 'owner');
  await store.groups.shareSource('s1', 'team', 'owner');
  const alice: Principal = { name: 'alice', user: 'alice', role: 'client', seesPrivate: false, mayResearch: false };
  const bob: Principal = { name: 'bob', user: 'bob', role: 'client', seesPrivate: false, mayResearch: false };
  expect((await store.items.get(alice, item1.id))?.id).toBe(item1.id);
  expect(await store.items.get(bob, item1.id)).toBeNull();

  // Add a waiting job (budget) and a running job on item1 (plus a held job on an estimate)
  const estId = await store.sources.openEstimate('s1', 'backlog');
  await store.items.store({
    kind: 'mail', source: 's1', sourceKey: 'k2', contentHash: 'hk2', title: 'Held Mail', body: 'held body',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  }, [{ step: 'enrich', heldBy: estId }]);
  await store.jobs.add(item1.id, 'free');
  const runningJob = (await store.jobs.lease(60, ['free']))!;
  expect(runningJob.item_id).toBe(item1.id);
  await store.jobs.add(item1.id, 'triage');
  const waitJob = (await store.jobs.lease(60, ['triage']))!;
  await store.jobs.wait(waitJob.id, 'daily limit');

  // Remove s1
  const rm: any = await api.call(admin, 'source', { action: 'remove', name: 's1', confirm: true });
  expect(rm).toMatchObject({ ok: true, data: { removed: true, items: 2, estimates_closed: 1, jobs_dropped: 1 } });

  // 1. Visibility preserved: alice STILL sees item1 via materialized item_shares; bob STILL cannot
  expect((await store.items.get(alice, item1.id))?.id).toBe(item1.id);
  expect(await store.items.get(bob, item1.id)).toBeNull();
  expect(await store.groups.groupsOfItem(item1.id)).toContain('team');

  // 2. External models stays OFF: stamped extra.ingest.external_models=false so recategorize/paid work excludes item1
  expect(((await store.items.internal(item1.id))?.extra as any)?.ingest?.external_models).toBe(false);
  expect(await scopeIds(store, { kind: 'all' })).not.toContain(item1.id);

  // 3. Waiting job stayed waiting; running job finishes cleanly after source removal
  expect((await store.jobs.get(waitJob.id))?.state).toBe('waiting');
  expect(await store.jobs.finish(runningJob.id, { ok: true })).toBe(true);
  expect((await store.jobs.get(runningJob.id))?.state).toBe('done');

  // 4. Removing a source with external_models=true never flips an item's own false to true
  await store.sources.ensure({ name: 's2', connector: 'mail', settings: {}, owner: 'owner', visibility: 'private', external_models: true, accepts_research: false, enrichers: null, priority: 0 });
  const itemOff = await store.items.store({
    kind: 'mail', source: 's2', sourceKey: 'k3', contentHash: 'hk3', title: 'Own Off', body: 'own off',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
    extra: { ingest: { external_models: false } },
  });
  await api.call(admin, 'source', { action: 'remove', name: 's2', confirm: true });
  expect(((await store.items.internal(itemOff.id))?.extra as any)?.ingest?.external_models).toBe(false);

  await store.close();
});

test('M6 + M4: source remove reports held-message loss only when > 0, deletes held rows via cascade, and stops an active drain cleanly', async () => {
  const { store, api, admin } = await setup();
  await store.sources.ensure({
    name: 'team', connector: 'chat', settings: { agent: '#telegram/o@t', channel: '-900' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: false, enrichers: null, priority: 0, enabled: false,
  });

  // 1. With 0 held messages: confirm answer has no held_deliveries field and no held-loss wording
  const ask0: any = await api.call(admin, 'source', { action: 'remove', name: 'team' });
  expect(ask0).toMatchObject({ ok: true, data: { name: 'team', removed: false, confirm_required: true, items: 0 } });
  expect(ask0.data.held_deliveries).toBeUndefined();
  expect(ask0.data.message).not.toContain('held message');

  // 2. With 2 held messages: confirm answer reports held_deliveries: 2 and loss wording; confirm=true deletes via cascade
  const tg = (id: number, text: string, busId: string) => ({
    body: JSON.stringify({ chat: '-900', user_name: 'alice', message_id: id, text }),
    from: '#telegram/o@t', topic: 'telegram', tag: '-900', messageId: busId,
  });
  await store.sources.holdDelivery('team', tg(1, 'held one', 'm6-rm-1'));
  await store.sources.holdDelivery('team', tg(2, 'held two', 'm6-rm-2'));
  const ask2: any = await api.call(admin, 'source', { action: 'remove', name: 'team' });
  expect(ask2).toMatchObject({ ok: true, data: { name: 'team', removed: false, confirm_required: true, items: 0, held_deliveries: 2 } });
  expect(ask2.data.message).toContain('2 held messages will be lost');

  const rm: any = await api.call(admin, 'source', { action: 'remove', name: 'team', confirm: true });
  expect(rm).toMatchObject({ ok: true, data: { name: 'team', removed: true } });
  expect(await store.sources.heldCount('team')).toBe(0);
  expect((await store.db.query<{ n: number }>(`select count(*)::int n from held_deliveries where source='team'`)).rows[0].n).toBe(0);

  await store.close();
});

test('M6 + M4: removing a chat source while a background drain is in flight stores nothing and leaves no error', async () => {
  const store = await db.open();
  let onParseStarted: (() => void) | null = null;
  let releaseParse: (() => void) | null = null;
  const { chatConnector } = await import('../connectors/chat');
  const gatedChat = {
    ...chatConnector,
    async parse(src: any, d: any, io: any) {
      if (d.messageId === 'm6-race-1' && onParseStarted) {
        onParseStarted();
        onParseStarted = null;
        await new Promise<void>(r => { releaseParse = r; });
      }
      return chatConnector.parse(src, d, io);
    },
  };
  const connectors = new Connectors(store, [noteConnector, linkConnector, gatedChat]);
  const access = new Access(store, 'owner');
  const logs: string[] = [];
  const api = new Api({
    store, owner: 'owner', access, connectors, budget: new Budget(store, () => 1),
    maxOriginalBytes: 1 << 20, log: m => logs.push(m),
  });
  const admin = adminPrincipal('owner');
  await store.sources.ensure({
    name: 'livechat', connector: 'chat', settings: { agent: '#telegram/o@t', channel: '-901' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: false, enrichers: null, priority: 0, enabled: false,
  });
  const tg = (id: number, text: string, busId: string) => ({
    body: JSON.stringify({ chat: '-901', user_name: 'bob', message_id: id, text }),
    from: '#telegram/o@t', topic: 'telegram', tag: '-901', messageId: busId,
  });
  await connectors.deliver('livechat', tg(1, 'in-flight row', 'm6-race-1'), { maxOriginalBytes: 1e6 });
  await connectors.deliver('livechat', tg(2, 'queued row', 'm6-race-2'), { maxOriginalBytes: 1e6 });

  const parseStarted = new Promise<void>(r => { onParseStarted = r; });
  const resumed: any = await api.call(admin, 'source', { action: 'resume', name: 'livechat' });
  expect(resumed).toMatchObject({ ok: true, data: { name: 'livechat', enabled: true, draining: 2 } });
  await parseStarted;

  // Remove the source while row 1 is in-flight inside parse(); release parse once stopDrain is waiting
  const origStop = connectors.stopDrain.bind(connectors);
  connectors.stopDrain = async (name: string) => {
    const p = origStop(name);
    releaseParse!();
    return p;
  };
  const rm: any = await api.call(admin, 'source', { action: 'remove', name: 'livechat', confirm: true });
  expect(rm).toMatchObject({ ok: true, data: { name: 'livechat', removed: true, items: 0 } });
  await connectors.whenDrained('livechat');

  // Nothing stored for the removed source, no held rows left, no failed_ingest error left behind
  expect((await store.db.query<{ n: number }>(`select count(*)::int n from items where source='livechat'`)).rows[0].n).toBe(0);
  expect(await store.sources.heldCount('livechat')).toBe(0);
  expect((await store.db.query<{ n: number }>(`select count(*)::int n from failed_ingest where source='livechat'`)).rows[0].n).toBe(0);
  expect(logs).toEqual([]);

  await store.close();
});

// ---- M38: settings operation (languages) ----

test('settings languages: round trip, validation, empty-set clears to default', async () => {
  const { store, api, admin } = await setup();
  const r1 = await api.call(admin, 'settings', { action: 'languages' });
  expect(r1).toMatchObject({ ok: true, data: { languages: ['en'] } });

  const r2 = await api.call(admin, 'settings', { action: 'languages', set: ['ru', 'en'] });
  expect(r2).toMatchObject({ ok: true, data: { languages: ['ru', 'en'] } });

  const r3 = await api.call(admin, 'settings', { action: 'languages' });
  expect(r3).toMatchObject({ ok: true, data: { languages: ['ru', 'en'] } });

  const r4 = await api.call(admin, 'settings', { action: 'languages', set: [] });
  expect(r4).toMatchObject({ ok: true, data: { languages: [] } });
  const r5 = await api.call(admin, 'settings', { action: 'languages' });
  expect(r5).toMatchObject({ ok: true, data: { languages: ['en'] } });

  await store.close();
});

test('settings languages: rejects 4 codes, bad codes, non-array', async () => {
  const { store, api, admin } = await setup();

  const r1 = await api.call(admin, 'settings', { action: 'languages', set: ['en', 'ru', 'de', 'fr'] });
  expect(r1).toMatchObject({ ok: false, error: 'bad-request' });

  const r2 = await api.call(admin, 'settings', { action: 'languages', set: ['zz'] });
  expect(r2).toMatchObject({ ok: false, error: 'bad-request' });

  const r3 = await api.call(admin, 'settings', { action: 'languages', set: 'en' });
  expect(r3).toMatchObject({ ok: false, error: 'bad-request' });

  await store.close();
});

test('settings languages: CLI admin and web token share the owner list', async () => {
  const { store, api, admin } = await setup();
  await api.call(admin, 'settings', { action: 'languages', set: ['ru', 'en'] });

  const webToken: Principal = { name: 'web-client', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
  await store.access.upsertPrincipal({ name: 'web-client', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  const r = await api.call(webToken, 'settings', { action: 'languages' });
  expect(r).toMatchObject({ ok: true, data: { languages: ['ru', 'en'] } });

  await api.call(webToken, 'settings', { action: 'languages', set: ['de'] });
  const r2 = await api.call(admin, 'settings', { action: 'languages' });
  expect(r2).toMatchObject({ ok: true, data: { languages: ['de'] } });

  await store.close();
});

test('settings languages: a client token keeps its own list separate', async () => {
  const { store, api, admin } = await setup();
  await store.access.upsertPrincipal({ name: 'claude-code', user_name: 'owner', role: 'client', sees_private: false, may_research: false });

  const c = client();
  await api.call(admin, 'settings', { action: 'languages', set: ['ru'] });
  await api.call(c, 'settings', { action: 'languages', set: ['de'] });

  const r1 = await api.call(admin, 'settings', { action: 'languages' });
  expect(r1).toMatchObject({ ok: true, data: { languages: ['ru'] } });

  const r2 = await api.call(c, 'settings', { action: 'languages' });
  expect(r2).toMatchObject({ ok: true, data: { languages: ['de'] } });

  await store.close();
});

test('settings languages: #agent with admin row is keyed to its own row, not the owner', async () => {
  const { store, api, admin } = await setup();
  await store.access.upsertPrincipal({ name: '#bot/test', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });

  await api.call(admin, 'settings', { action: 'languages', set: ['ru'] });
  const agentAdmin: Principal = { name: '#bot/test', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
  // agent admin reads its own row, not the owner's
  const r1 = await api.call(agentAdmin, 'settings', { action: 'languages' });
  expect(r1).toMatchObject({ ok: true, data: { languages: ['en'] } });
  // agent admin write is denied
  const r2 = await api.call(agentAdmin, 'settings', { action: 'languages', set: ['de'] });
  expect(r2).toMatchObject({ ok: false, error: 'denied' });

  await store.close();
});

test('settings languages: roles agent/reader/capture are denied', async () => {
  const { store, api } = await setup();
  const roles = [
    { name: '#bot/agent', role: 'agent', seesPrivate: false, mayResearch: true },
    { name: 'reader1', role: 'reader', seesPrivate: false, mayResearch: false },
    { name: 'capture1', role: 'capture', seesPrivate: false, mayResearch: false },
  ];
  for (const r of roles) {
    await store.access.upsertPrincipal({ name: r.name, user_name: 'owner', role: r.role, sees_private: r.seesPrivate, may_research: r.mayResearch });
    const p: Principal = { name: r.name, user: 'owner', role: r.role as any, seesPrivate: r.seesPrivate, mayResearch: r.mayResearch };
    const result = await api.call(p, 'settings', { action: 'languages' });
    expect(result).toMatchObject({ ok: false, error: 'denied' });
  }

  await store.close();
});

// ---- M39: research-runs E2E, owner dismiss/retry ----

test('M39: research-runs op returns active requests through api.call', async () => {
  const { store, api, admin } = await setup();
  const client: Principal = { name: 'client-rr', user: 'owner', role: 'client', seesPrivate: false, mayResearch: true };
  await store.access.upsertPrincipal({ name: 'client-rr', user_name: 'owner', role: 'client', sees_private: false, may_research: true });

  const r = await api.call(admin, 'add', { text: 'research: whales for api test', research: true }, 'cli');
  expect(r).toMatchObject({ ok: true });
  const id = (r as any).data.id;
  expect(id).toBeGreaterThan(0);

  const runs: any = await api.call(admin, 'research-runs', {});
  expect(runs).toMatchObject({ ok: true });
  expect((runs as any).data.map((x: any) => x.id)).toContain(id);

  const clientRuns: any = await api.call(client, 'research-runs', {});
  expect(clientRuns).toMatchObject({ ok: true });
  expect((clientRuns as any).data.map((x: any) => x.id)).toContain(id);
  await store.close();
});

test('M39: owner (client role) can dismiss and retry a failed request', async () => {
  const { store, api, admin } = await setup();
  const client: Principal = { name: 'client-dr', user: 'owner', role: 'client', seesPrivate: true, mayResearch: true };
  await store.access.upsertPrincipal({ name: 'client-dr', user_name: 'owner', role: 'client', sees_private: true, may_research: true });

  const r = await api.call(admin, 'add', { text: 'research: failing topic', research: true }, 'cli');
  const id = (r as any).data.id;
  await store.items.mergeExtra(id, { research: { state: 'failed', reason: 'timeout' } });

  const dismiss = await api.call(client, 'confirm', { item: id, action: 'dismiss' });
  expect(dismiss).toMatchObject({ ok: true, data: { item: id, research: 'dismissed' } });

  await store.items.mergeExtra(id, { research: { state: 'failed', reason: 'timeout again' } });
  const retry = await api.call(client, 'confirm', { item: id, action: 'retry' });
  expect(retry).toMatchObject({ ok: true, data: { item: id, research: 'queued' } });
  await store.close();
});

test('M39: non-owner client cannot dismiss another user\'s request', async () => {
  const { store, api, admin } = await setup();
  const other: Principal = { name: 'other-dr', user: 'other-user', role: 'client', seesPrivate: false, mayResearch: true };
  await store.access.upsertPrincipal({ name: 'other-dr', user_name: 'other-user', role: 'client', sees_private: false, may_research: true });

  const r = await api.call(admin, 'add', { text: 'research: private topic', research: true }, 'cli');
  const id = (r as any).data.id;
  await store.items.mergeExtra(id, { research: { state: 'failed', reason: 'timeout' } });

  const dismiss = await api.call(other, 'confirm', { item: id, action: 'dismiss' });
  expect(dismiss).toMatchObject({ ok: false });
  await store.close();
});

test('M42: API get masks references by caller visibility (maskReferences)', async () => {
  const { store, api, admin } = await setup();
  const raw = new TextEncoder().encode('body');
  const reqItem = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm42-api-req', contentHash: 'hm42-api-req',
    title: 'Request', body: 'Research topic', owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: raw, truncated: false },
  });
  const pubSaved = await store.items.store({
    kind: 'page', source: 'link', sourceKey: 'm42-api-pub', contentHash: 'hm42-api-pub',
    title: 'Public link', body: 'Public body', url: 'https://example.org/pub',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const privSaved = await store.items.store({
    kind: 'page', source: 'link', sourceKey: 'm42-api-priv', contentHash: 'hm42-api-priv',
    title: 'My Private Saved Title', body: 'Secret body', url: 'https://example.org/priv',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const sharedSaved = await store.items.store({
    kind: 'page', source: 'link', sourceKey: 'm42-api-shared', contentHash: 'hm42-api-shared',
    title: 'Team Custom Title', body: 'Team body', url: 'https://example.org/team',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const privNote = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm42-api-priv-note', contentHash: 'hm42-api-priv-note',
    title: 'Secret Private Note', body: 'Top secret memo',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const sharedNote = await store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm42-api-shared-note', contentHash: 'hm42-api-shared-note',
    title: 'Team Shared Note', body: 'Shared team memo',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: raw, truncated: false },
  });
  const report = await store.items.store({
    kind: 'report', source: 'research', sourceKey: 'm42-api-rep', contentHash: 'hm42-api-rep',
    title: 'Public report', body: 'Findings [1][2][3][4][5].', parentId: reqItem.id,
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: raw, truncated: false },
  });

  await store.access.upsertPrincipal({ name: 'alice', user_name: 'alice', role: 'client', sees_private: false, may_research: false });
  await store.access.upsertPrincipal({ name: 'bob', user_name: 'bob', role: 'client', sees_private: false, may_research: false });
  await store.groups.create('team', 'Team', 'owner');
  await store.groups.addMember('team', 'alice', 'owner');
  await store.groups.shareItem(sharedSaved.id, 'team', 'owner');
  await store.groups.shareItem(sharedNote.id, 'team', 'owner');
  const alice: Principal = { name: 'alice', user: 'alice', role: 'client', seesPrivate: false, mayResearch: false };
  const bob: Principal = { name: 'bob', user: 'bob', role: 'client', seesPrivate: false, mayResearch: false };

  const runRow = await store.db.query<{ id: number }>(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','API refs','standard','done',$2,now(),now()) returning id`,
    [reqItem.id, report.id],
  );
  await store.references.save(Number(runRow.rows[0].id), report.id, [
    { n: 1, url: 'https://example.org/pub', title: 'Public', read_at: '2026-12-17T00:00:00.000Z', passages: ['p1'], item_id: pubSaved.id },
    { n: 2, url: 'https://example.org/priv', title: 'My Private Saved Title', read_at: '2026-12-16T12:00:00.000Z', passages: ['public page excerpt'], item_id: privSaved.id },
    { n: 3, url: 'https://example.org/team', title: 'Team Custom Title', read_at: null, passages: ['team excerpt'], item_id: sharedSaved.id },
    { n: 4, url: `memex:item/${privNote.id}`, title: 'Secret Private Note', read_at: '2026-12-15T00:00:00.000Z', passages: ['Confidential passage'], item_id: null },
    { n: 5, url: `memex:item/${sharedNote.id}`, title: 'Team Shared Note', read_at: null, passages: ['Team shared passage'], item_id: null },
  ]);

  // Owner sees everything unmasked
  const adminRes: any = await api.call(admin, 'get', { id: report.id });
  expect(adminRes.ok).toBe(true);
  expect(adminRes.data.references).toEqual([
    { n: 1, url: 'https://example.org/pub', title: 'Public', read_at: '2026-12-17T00:00:00.000Z', passages: ['p1'], item_id: pubSaved.id },
    { n: 2, url: 'https://example.org/priv', title: 'My Private Saved Title', read_at: '2026-12-16T12:00:00.000Z', passages: ['public page excerpt'], item_id: privSaved.id },
    { n: 3, url: 'https://example.org/team', title: 'Team Custom Title', read_at: null, passages: ['team excerpt'], item_id: sharedSaved.id },
    { n: 4, url: `memex:item/${privNote.id}`, title: 'Secret Private Note', read_at: '2026-12-15T00:00:00.000Z', passages: ['Confidential passage'], item_id: null },
    { n: 5, url: `memex:item/${sharedNote.id}`, title: 'Team Shared Note', read_at: null, passages: ['Team shared passage'], item_id: null },
  ]);

  // Group client (alice): sees public + team-shared; private real-URL keeps url/read_at/passages but drops item_id and title->url; private memex:item/N is fully masked
  const aliceRes: any = await api.call(alice, 'get', { id: report.id });
  expect(aliceRes.ok).toBe(true);
  expect(aliceRes.data.references).toEqual([
    { n: 1, url: 'https://example.org/pub', title: 'Public', read_at: '2026-12-17T00:00:00.000Z', passages: ['p1'], item_id: pubSaved.id },
    { n: 2, url: 'https://example.org/priv', title: 'https://example.org/priv', read_at: '2026-12-16T12:00:00.000Z', passages: ['public page excerpt'], item_id: null },
    { n: 3, url: 'https://example.org/team', title: 'Team Custom Title', read_at: null, passages: ['team excerpt'], item_id: sharedSaved.id },
    { n: 4, url: null, title: null, read_at: null, passages: [], item_id: null, hidden: true },
    { n: 5, url: `memex:item/${sharedNote.id}`, title: 'Team Shared Note', read_at: null, passages: ['Team shared passage'], item_id: null },
  ]);
  const aliceJson = JSON.stringify(aliceRes.data.references);
  expect(aliceJson).not.toContain('My Private Saved Title');
  expect(aliceJson).not.toContain('Secret Private Note');
  expect(aliceJson).not.toContain('Confidential passage');
  expect(aliceJson).not.toContain(`memex:item/${privNote.id}`);

  // Non-member client (bob): team-shared items are also masked
  const bobRes: any = await api.call(bob, 'get', { id: report.id });
  expect(bobRes.ok).toBe(true);
  expect(bobRes.data.references).toEqual([
    { n: 1, url: 'https://example.org/pub', title: 'Public', read_at: '2026-12-17T00:00:00.000Z', passages: ['p1'], item_id: pubSaved.id },
    { n: 2, url: 'https://example.org/priv', title: 'https://example.org/priv', read_at: '2026-12-16T12:00:00.000Z', passages: ['public page excerpt'], item_id: null },
    { n: 3, url: 'https://example.org/team', title: 'https://example.org/team', read_at: null, passages: ['team excerpt'], item_id: null },
    { n: 4, url: null, title: null, read_at: null, passages: [], item_id: null, hidden: true },
    { n: 5, url: null, title: null, read_at: null, passages: [], item_id: null, hidden: true },
  ]);

  await store.close();
});
