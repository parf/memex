// M30 acceptance (W5's design, approved): an item's category is a list with weights. Numbered as the
// design's acceptance tests 1-9.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../storage/db';
import { MIGRATIONS } from '../storage/schema';
import { categoryList, listOf, CAT_MIN } from './catlist';
import { researchSteps } from '../research/steps';
import { adminPrincipal, type Principal } from './model';
import { Api } from '../api/api';
import { Access } from '../access/access';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Budget } from '../models/budget';
import { search, feed } from '../search/search';
import { loadSettings } from './config';
import { Core, type CoreBus } from '../bus/core';
import { catChips, WebUi } from '../web/ui';
import { gateway, type Relay } from '../web/gateway';
import { McpServer } from '../mcp/server';
import type { NewItem } from '../storage/items';

const admin = adminPrincipal('owner');
const KNOWN = ['ai', 'software', 'business', 'health', 'home', 'science', 'news', 'other'];
const enc = (s: string) => new TextEncoder().encode(s);
const item = (k: string, over: Partial<NewItem> = {}): NewItem => ({ kind: 'note', source: 'note', sourceKey: k, contentHash: 'h' + k, title: 'T ' + k,
  body: 'tea ' + k, owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: enc(k), truncated: false }, ...over });
const cat = async (s: Store, id: number) => ((await s.items.internal(id))!.extra as any).enrich?.categorize;
const setCat = (s: Store, id: number, c: unknown) => s.db.query(`update items set extra = jsonb_set(coalesce(extra,'{}'), '{enrich}', jsonb_build_object('categorize', $2::jsonb)) where id=$1`, [id, JSON.stringify(c)]);

async function api(s: Store) {
  const connectors = new Connectors(s, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  return new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors, budget: new Budget(s, () => 1), maxOriginalBytes: 1e6 });
}
/** The triage step's apply, as the worker runs it on a Jev answer. */
async function triage(s: Store, id: number, scores: Record<string, number> | null, choice = 'software') {
  const t = researchSteps({ triageExecutor: '#t', researchExecutor: '#r', triageModel: 'jev', searchModel: 's', textModel: 't', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2 }).find(x => x.name === 'triage')!;
  await t.apply!({ store: s, item: (await s.items.internal(id))!, job: {} as any }, { route: 'note', category: choice, model: 'jev', scores: { route: { note: 0.9 }, category: scores } });
}

test('1. categoryList: normalised over the known labels, nothing under 0.30, at most three, sorted; unknown dropped; empty in, empty out', () => {
  // software 0.5, ai 0.25, other 0.2 (+ an unknown label) → over known: 0.526, 0.263, 0.21 → only software
  expect(categoryList({ software: 0.5, ai: 0.25, other: 0.2, bogus: 0.05 }, KNOWN)).toEqual([{ category: 'software', weight: 0.53 }]);
  expect(categoryList({ software: 0.4, ai: 0.35, news: 0.05 }, KNOWN)).toEqual([{ category: 'software', weight: 0.5 }, { category: 'ai', weight: 0.44 }]);
  expect(categoryList({ ai: 0.32, software: 0.32, news: 0.32, home: 0.04 }, KNOWN)).toEqual(
    [{ category: 'ai', weight: 0.32 }, { category: 'news', weight: 0.32 }, { category: 'software', weight: 0.32 }]);   // ties by name
  expect(categoryList({ a: 1 } as any, KNOWN)).toEqual([]);
  expect(categoryList({}, KNOWN)).toEqual([]);
  expect(categoryList(null, KNOWN)).toEqual([]);
  expect(categoryList({ ai: 0.25, software: 0.25, news: 0.25, home: 0.25 }, KNOWN)).toEqual([]);       // flat: uncategorized (owner's answer 1)
  // no renormalising after the cut (answer 4): a lone 0.35 stays 0.35
  expect(categoryList({ ai: 0.35, software: 0.2, news: 0.15, home: 0.15, other: 0.15 }, KNOWN)).toEqual([{ category: 'ai', weight: 0.35 }]);
  for (let i = 0; i < 300; i++) {
    const sc = Object.fromEntries(KNOWN.map(k => [k, Math.random() ** 3]));
    const l = categoryList(sc, KNOWN);
    expect(l.length).toBeLessThanOrEqual(3);
    for (const e of l) expect(e.weight).toBeGreaterThanOrEqual(CAT_MIN);
    expect([...l].sort((a, b) => b.weight - a.weight || a.category.localeCompare(b.category))).toEqual(l);
  }
  // a person's choice: first at 1.0, at most four entries
  expect(categoryList({ ai: 0.34, software: 0.33, news: 0.33 }, KNOWN, { category: 'home', by: 'owner' }).length).toBe(4);
});

test('2. triage stores the list and category = its first; a person\'s item is untouched; no scores is 0.5', async () => {
  const s = await db.open();
  const a = (await s.items.store(item('a'))).id; const b = (await s.items.store(item('b'))).id; const c = (await s.items.store(item('c'))).id;
  await triage(s, a, { software: 0.65, ai: 0.31, news: 0.04 });
  expect(await cat(s, a)).toMatchObject({ category: 'software', list: [{ category: 'software', weight: 0.65 }, { category: 'ai', weight: 0.31 }], scores: { software: 0.65 } });
  await triage(s, c, null, 'news');
  expect(await cat(s, c)).toMatchObject({ category: 'news', list: [{ category: 'news', weight: 0.5 }] });
  await triage(s, b, { ai: 0.25, software: 0.25, news: 0.25, home: 0.25 });
  expect(await cat(s, b)).toMatchObject({ category: null, list: [] });
  await s.items.setCategory(a, 'home', {}, 'owner');
  const before = await cat(s, a);
  await triage(s, a, { news: 0.9, ai: 0.1 });
  expect(await cat(s, a)).toEqual(before);
  await s.close();
});

test('3. a person\'s choice: 1.0 and first, the model\'s entries kept behind, survives re-triage; twice does not duplicate', async () => {
  const s = await db.open();
  const ap = await api(s);
  const a = (await s.items.store(item('a'))).id;
  await triage(s, a, { software: 0.65, ai: 0.31, news: 0.04 });
  const r: any = await ap.call(admin, 'category', { id: a, category: 'ai' });
  expect(r.data).toEqual({ id: a, category: 'ai', categories: [{ category: 'ai', weight: 1, by_person: 'admin' }, { category: 'software', weight: 0.65 }] });
  expect(await cat(s, a)).toMatchObject({ category: 'ai', by_person: 'admin', scores: { software: 0.65, ai: 0.31 } });   // scores kept
  await ap.call(admin, 'category', { id: a, category: 'ai' });
  await ap.call(admin, 'category', { id: a, category: 'ai' });
  expect((await cat(s, a)).list).toEqual([{ category: 'ai', weight: 1, by_person: 'admin' }, { category: 'software', weight: 0.65 }]);
  await ap.call(admin, 'category', { id: a, category: 'news' });                                             // changing one's mind brings ai back
  expect((await cat(s, a)).list).toEqual([{ category: 'news', weight: 1, by_person: 'admin' }, { category: 'software', weight: 0.65 }, { category: 'ai', weight: 0.31 }]);
  await triage(s, a, { health: 0.99 });
  expect((await cat(s, a)).list[0]).toEqual({ category: 'news', weight: 1, by_person: 'admin' });
  // a program's write never replaces a person's
  expect(await s.items.setCategory(a, 'other')).toBe(false);
  await s.close();
});

test('4. the filter is list membership: software 0.72 / ai 0.31 found under both; ai 0.29 not; visibility unchanged', async () => {
  const s = await db.open();
  const both = (await s.items.store(item('both'))).id;
  const low = (await s.items.store(item('low'))).id;
  await setCat(s, both, { category: 'software', list: [{ category: 'software', weight: 0.72 }, { category: 'ai', weight: 0.31 }] });
  await triage(s, low, { software: 0.71, ai: 0.29 });                                         // ai cut at 0.30
  const theirs = (await s.items.store(item('theirs', { owner: 'test-hidden' }))).id;
  const pub = (await s.items.store(item('pub', { owner: 'test-hidden', visibility: 'public' }))).id;
  const shared = (await s.items.store(item('shared', { owner: 'test-hidden' }))).id;
  for (const id of [theirs, pub, shared]) await setCat(s, id, { category: 'ai', list: [{ category: 'ai', weight: 0.9 }] });
  const ids = async (p: Principal, c: string) => (await s.items.list(p, { category: c })).map(i => i.id).sort((x, y) => x - y);
  expect(await ids(admin, 'software')).toEqual([both, low]);
  expect(await ids(admin, 'ai')).toEqual([both, pub]);                                         // not low; not their private items
  expect((await search(s, admin, 'tea', { category: 'ai' })).map(h => h.id).sort((x, y) => x - y)).toEqual([both, pub]);
  expect((await feed(s, admin, { category: 'ai' })).map(h => h.id).sort((x, y) => x - y)).toEqual([both, pub]);
  // M28: a client of another user sees the shared item through its group, not the owner's private ones
  await s.access.upsertPrincipal({ name: 'mcp-x', user_name: 'someone', role: 'client', sees_private: false, may_research: false });
  await s.groups.create('g', '', 'owner'); await s.groups.addMember('g', 'mcp-x', 'owner'); await s.groups.shareItem(shared, 'g', 'owner');
  const x: Principal = { name: 'mcp-x', user: 'someone', role: 'client', seesPrivate: false, mayResearch: false };
  expect(await ids(x, 'ai')).toEqual([pub, shared]);
  expect(await ids(x, 'software')).toEqual([]);
  // the membership test uses the GIN index
  await s.db.exec(`set enable_seqscan = off`);
  const plan = (await s.db.query<any>(`explain select id from items where extra #> '{enrich,categorize,list}' @> jsonb_build_array(jsonb_build_object('category', 'ai'::text))`)).rows.map(r => r['QUERY PLAN']).join('\n');
  expect(plan).toContain('items_cat_list');
  await s.close();
});

test('5. facets use the same rule and count an item under each of its categories', async () => {
  const s = await db.open();
  const both = (await s.items.store(item('both'))).id; const low = (await s.items.store(item('low'))).id;
  await triage(s, both, { software: 0.69, ai: 0.31 });
  await triage(s, low, { software: 0.71, ai: 0.29 });
  const hid = (await s.items.store(item('h', { owner: 'test-hidden' }))).id;
  await setCat(s, hid, { category: 'health', list: [{ category: 'health', weight: 1 }] });
  const f = await s.items.facets(admin);
  expect(f.categories).toEqual([{ name: 'software', count: 2 }, { name: 'ai', count: 1 }]);
  await s.close();
});

test('6. backfill: scores, a person\'s, no scores, already done, default labels; twice is a no-op; resumes; no model door', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'memex-m30-'));
  try {
    // a v9 database with the old single categories
    const db = await PGlite.create(join(dir, 'pg'), { extensions: { vector } });
    for (const sql of MIGRATIONS.slice(0, 9)) await db.exec(sql);
    await db.query(`insert into meta(key,value) values('schema','9')`);
    await db.close();
    const s = await Store.open(dir);
    expect(await s.schemaVersion()).toBe(MIGRATIONS.length);
    const ids: number[] = [];
    for (const k of ['scored', 'person', 'unscored', 'done', 'none', 'flat']) ids.push((await s.items.store(item(k))).id);
    const [scored, person, unscored, done, none, flat] = ids;
    await setCat(s, scored, { category: 'software', scores: { software: 0.6, ai: 0.35, mystery: 0.05 }, model: 'jev' });
    await setCat(s, person, { category: 'home', by_person: 'owner', at: 'x' });
    await setCat(s, unscored, { category: 'news', scores: null, model: 'jev' });
    await setCat(s, done, { category: 'ai', list: [{ category: 'ai', weight: 0.77 }] });
    await setCat(s, flat, { category: 'news', scores: { ai: 0.25, software: 0.25, news: 0.25, home: 0.25 } });
    await s.items.archive(unscored);                                                                // archived too
    const calls: string[] = [];
    const bus: CoreBus = { send: async to => { calls.push(to); return 'x'; }, call: async to => { calls.push(to); throw new Error('no'); }, bigfileGet: async () => new Uint8Array() };
    const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
    // stopped half-way: one batch of two done, then a start finishes the rest
    expect(await s.items.backfillCategoryLists(KNOWN, 2)).toEqual({ done: 4, empty: 1 });   // "done" has its list already; "flat" comes out empty
    await setCat(s, scored, { category: 'software', scores: { software: 0.6, ai: 0.35, mystery: 0.05 }, model: 'jev' });   // as if not reached
    const core = await Core.open(S, bus, () => {}, s);                                              // first start: no stored settings, defaults apply
    expect(await cat(s, scored)).toMatchObject({ category: 'software', list: [{ category: 'software', weight: 0.63 }, { category: 'ai', weight: 0.37 }], model: 'jev' });
    expect((await cat(s, person)).list).toEqual([{ category: 'home', weight: 1, by_person: 'owner' }]);
    expect((await cat(s, unscored)).list).toEqual([{ category: 'news', weight: 0.5 }]);
    expect((await cat(s, done)).list).toEqual([{ category: 'ai', weight: 0.77 }]);
    expect(await cat(s, none)).toBeUndefined();
    expect(await cat(s, flat)).toMatchObject({ category: null, list: [] });
    const snap = JSON.stringify((await s.db.query(`select id, extra, updated_at from items order by id`)).rows);
    expect(await s.items.backfillCategoryLists(KNOWN)).toEqual({ done: 0, empty: 0 });
    await core.init();                                                                                // a second start
    expect(JSON.stringify((await s.db.query(`select id, extra, updated_at from items order by id`)).rows)).toBe(snap);
    expect(calls).toEqual([]);
    await core.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('7. a settings change that removes a category: the preview counts list entries; after saving no item lists it', async () => {
  const s = await db.open();
  const ap = await api(s);
  const a = (await s.items.store(item('a'))).id; const b = (await s.items.store(item('b'))).id; const c = (await s.items.store(item('c'))).id;
  await triage(s, a, { software: 0.6, news: 0.4 });            // news second
  await triage(s, b, { news: 0.9, ai: 0.1 });                  // news first
  await triage(s, c, { ai: 0.9, home: 0.1 });
  await ap.call(admin, 'category', { id: b, category: 'news' });
  const d = (await s.items.store(item('d'))).id;                // a name left by an earlier settings change: in neither
  await setCat(s, d, { category: 'tea', by_person: 'owner', list: [{ category: 'tea', weight: 1, by_person: 'owner' }] });
  const yaml = KNOWN.filter(k => k !== 'news').map(k => `${k}: ${k} things`).join('\n');
  const pre: any = await ap.call(admin, 'categories', { preview: yaml });
  expect(pre.data.preview).toMatchObject({ removed: ['news', 'tea'], affected_items: 3, by_category: { news: 2, tea: 1 } });
  expect((await ap.call(admin, 'setcategories', { yaml })).ok).toBe(true);
  // no list names it (the model's raw probabilities are kept as they were given)
  const lists = (await s.db.query<{ e: string }>(`select (extra #> '{enrich,categorize,list}')::text e from items`)).rows.map(r => r.e).join(' ');
  expect(lists).not.toContain('"news"');
  expect(lists).not.toContain('"tea"');
  expect((await s.db.query(`select 1 from items where extra #>> '{enrich,categorize,category}' = 'news'`)).rows).toEqual([]);
  expect(await cat(s, a)).toMatchObject({ category: 'software', list: [{ category: 'software', weight: 0.6 }] });
  expect(await cat(s, b)).toMatchObject({ category: null, list: [] });
  expect((await cat(s, b)).by_person).toBeUndefined();         // no longer pinned: triage may set one again
  expect((await s.items.list(admin, { category: 'news' })).length).toBe(0);
  await s.close();
});

test('8b. the pages: chips on the feed and the item page, every ball class in memex.css, no inline style', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const req = (path: string, init: RequestInit = {}, sid = '') => { const headers = new Headers(init.headers); headers.set('host', 'localhost:7377'); if (sid) headers.set('cookie', `mx_s=${sid}`); return h(new Request(`http://localhost:7377${path}`, { ...init, headers })); };
  const token = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token;
  const sid = (await req('/login', { method: 'POST', body: new URLSearchParams({ token }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).headers.get('set-cookie')!.match(/^mx_s=([^;]+)/)![1];
  const a = (await core.store.items.store(item('a'))).id;
  await triage(core.store, a, { software: 0.69, ai: 0.31 });
  await core.api.call(admin, 'category', { id: a, category: 'home' });
  for (const page of ['/', `/item/${a}`]) {
    const html = await (await req(page, {}, sid)).text();
    expect(html).toContain('<span class="hb p100" aria-hidden="true"></span>home');
    expect(html).toContain('data-tip="software, 69% confidence"');
    expect(html).toContain('class="hb p70"');
    expect(html).toContain('class="hb p30"');
    expect(html).not.toMatch(/\sstyle=/);
  }
  const css = await (await req('/assets/memex.css')).text();
  for (let p = 30; p <= 100; p += 5) expect(css).toContain(`.hb.p${p} { --p: ${p}%; }`);
  await core.close();
});

test('8. web chips: a ball class per weight, labels for screen readers, no inline style; a person\'s choice is full', () => {
  const html = catChips([{ category: 'software', weight: 1, by_person: 'owner' }, { category: 'ai', weight: 0.72 }, { category: '<b>x</b>', weight: 0.31 }]);
  expect(html).toContain('class="hb p100"');
  expect(html).toContain('aria-label="software, chosen by a person"');
  expect(html).toContain('class="hb p70"');
  expect(html).toContain('data-tip="ai, 72% confidence"');
  expect(html).toContain('class="hb p30"');
  expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  expect(html).not.toContain('style=');
  expect(catChips([])).toBe('');
});

test('9. compatibility: `category` stays on hits and get, `categories` added; MCP output unchanged', async () => {
  const s = await db.open();
  const ap = await api(s);
  const a = (await s.items.store(item('a'))).id;
  await triage(s, a, { software: 0.69, ai: 0.31 });
  const h = (await search(s, admin, 'tea'))[0];
  expect(h).toMatchObject({ category: 'software', categories: [{ category: 'software', weight: 0.69 }, { category: 'ai', weight: 0.31 }] });
  expect((await feed(s, admin, {}))[0]).toMatchObject({ category: 'software' });
  const g: any = await ap.call(admin, 'get', { id: a });
  expect(g.data).toMatchObject({ categories: [{ category: 'software', weight: 0.69 }, { category: 'ai', weight: 0.31 }] });
  expect(g.data.extra.enrich.categorize.category).toBe('software');
  expect(listOf({ category: 'x' })).toEqual([{ category: 'x', weight: 0.5 }]);
  // MCP builds its own views from chosen fields: neither the item nor a hit gains anything
  const mcp = new McpServer(async (op, args) => ({ status: 200, body: await ap.call(admin, op, args as any) }) as any);
  const out = async (name: string, args: Record<string, unknown>) => (await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) as any).result.content[0].text as string;
  const got = await out('memex_get', { id: a }); const found = await out('memex_search', { query: 'tea' });
  expect(got).toContain('"title": "T a"');
  expect(found).toContain('"title": "T a"');
  for (const t of [got, found]) { expect(t).not.toContain('categories'); expect(t).not.toContain('weight'); }
  await s.close();
});
