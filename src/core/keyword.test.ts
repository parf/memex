// M47 (D70): keyword search with word forms and weights. One test per "Done when" line of the plan and per point of the
// order: word forms, exact words through 'simple', the weight order, weights 0 = the old keyword half exactly, flagged
// items out, facet counts on the same basis, an oversized body, no IDEA names, the migration, the reindex, the sweep.
import { test, expect, afterAll, afterEach } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sharedStore } from '../test/db';
import { Store } from '../storage/db';
import { MIGRATIONS } from '../storage/schema';
import { OLD_KEYWORD, type KeywordWeights } from '../storage/items';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal, type Principal, type SourcePolicy } from './model';
import { ingest } from '../ingest/ingest';
import { parseCommand } from '../bus/commands';
import { cliRequest, format as cliText } from '../cli/cli';
import { searchWithReason, weightsWith } from '../search/search';
import { runSearch, runSearchSweep, sweepKeyword } from './golden';
import { searchConfigs, unknownSearchLanguages } from './languages';

const db = sharedStore();
afterAll(() => db.close());
// the shared store outlives a test: its keyword weights go back to the default however the test ends
let last: Store | null = null;
afterEach(() => { if (last) last.items.keyword = OLD_KEYWORD; });

const admin = adminPrincipal('owner');
const client: Principal = { name: 'tok-client', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const FORMS: KeywordWeights = { a: 1, b: 0.4, d: 0.1 };

async function add(s: Store, key: string, title: string, text: string, sum?: { title?: string; summary: string; tags?: string[] }) {
  const r = await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title, text, original: enc(key + text), route: 'content' } as any, note, { maxOriginalBytes: 4 << 20 });
  if (sum) await s.items.mergeExtra(r.id!, { enrich: { summarize: { title: sum.title ?? '', summary: sum.summary, tags: sum.tags ?? [] } } });
  return r.id!;
}
async function store(configs = ['english', 'russian']) {
  const s = await db.open();
  await s.items.setKeywordConfigs(configs);
  s.items.keyword = OLD_KEYWORD;
  last = s;
  return s;
}
const ids = async (s: Store, q: string, k: KeywordWeights = FORMS, p: Principal = admin) => (await s.items.searchText(p, q, { limit: 50 }, k)).map(r => r.id);
const kwOf = async (s: Store, id: number) => (await s.db.query<{ kw: string | null; kw_cfg: string | null }>(`select kw::text kw, kw_cfg from items where id=$1`, [id])).rows[0];

test('done when: "кошки" finds an item that says "кошка", "researching" one that says "research", cats finds cat; not with weights 0', async () => {
  const s = await store();
  const cat = await add(s, 'k1', 'Заметка', 'Моя кошка спит на окне.');
  const res = await add(s, 'k2', 'Notes', 'A short research note about lakes.');
  const en = await add(s, 'k3', 'Pets', 'The cat sleeps on the window.');
  await add(s, 'k4', 'Other', 'Nothing related here at all.');
  expect(await ids(s, 'кошки')).toEqual([cat]);
  expect(await ids(s, 'researching')).toEqual([res]);
  expect(await ids(s, 'cats')).toEqual([en]);
  expect(await ids(s, 'кошкой окна')).toEqual([cat]);                         // every word in its form
  for (const q of ['кошки', 'researching', 'cats']) expect(await ids(s, q, OLD_KEYWORD)).toEqual([]);
  // through search itself (the feed box and every surface), with the store's weights
  s.items.keyword = FORMS;
  try {
    expect((await searchWithReason(s, admin, 'кошки', { ignoreVotes: true })).hits.map(h => h.id)).toEqual([cat]);
  } finally { s.items.keyword = OLD_KEYWORD; }
  await s.close();
});

test('exact words, names and codes match through \'simple\': a stop word of every language still finds its item', async () => {
  const s = await store();
  const who = await add(s, 'e1', 'Concert', 'Tickets for The Who at the arena.');
  const code = await add(s, 'e2', 'Ticket', 'Fix ZQX-4417 before the release of v2.1.');
  await add(s, 'e3', 'Other', 'An unrelated line about gardens.');
  expect(await ids(s, 'who')).toEqual([who]);                                 // 'who' is an English stop word
  expect(await ids(s, 'ZQX-4417')).toEqual([code]);
  expect(await ids(s, 'v2.1')).toEqual([code]);
  // without 'simple' the stemmed configurations alone lose the stop word: 'simple' is what finds it
  expect((await s.db.query<{ m: boolean }>(`select kw @@ (websearch_to_tsquery('english','who') || websearch_to_tsquery('russian','who')) m from items where id=$1`, [who])).rows[0].m).toBe(false);
  await s.close();
});

test('done when: a word only in the summary or tags finds the item by keyword; a title hit ranks above a body hit, a summary hit between', async () => {
  const s = await store();
  const filler = 'lorem ipsum dolor sit amet '.repeat(200);
  const body = await add(s, 'w1', 'Hangar notes', `${filler} the zeppelin was there.`);
  const title = await add(s, 'w2', 'Zeppelin', `${filler} nothing else.`);
  const summary = await add(s, 'w3', 'Hangar visit', `${filler} a visit.`, { summary: 'A visit to an old zeppelin hangar.', tags: [] });
  const tag = await add(s, 'w4', 'Masts', 'Mooring masts of the twenties.', { summary: 'Masts for mooring.', tags: ['airships'] });
  const aiTitle = await add(s, 'w5', 'Untitled', `${filler} more.`, { title: 'The zeppelin era', summary: 'An era.' });
  expect(await ids(s, 'airship')).toEqual([tag]);                              // a tag, in its form
  const order = await ids(s, 'zeppelin');
  expect(order.slice(0, 2).sort()).toEqual([title, aiTitle].sort());           // the title and the AI title weigh A
  expect(order.slice(2)).toEqual([summary, body]);                             // the summary B, the body D
  expect(await ids(s, 'zeppelin', OLD_KEYWORD)).not.toContain(summary);        // before: the summary was not in it
  // a hit in another form is marked in the body's snippet (by the configuration that reads it), with no summary to fall to
  const cat = await add(s, 'w6', 'Заметка', `${filler} и вот кошка спит на окне.`);
  const sn = (await s.items.searchText(admin, 'кошки', {}, FORMS)).find(h => h.id === cat)!.snippet;
  expect(sn).toContain('<b>кошка</b>');
  // a summary-only hit shows its summary as the snippet, not the body's first words
  const hit = (await s.items.searchText(admin, 'airship', {}, FORMS))[0];
  expect(hit.snippet).toBe('Masts for mooring.');
  await s.close();
});

test('weights all 0 = the keyword half as before M47: the same ids, scores and snippets as the old SQL, in search too', async () => {
  const s = await store();
  await add(s, 'o1', 'Zeppelin notes', 'The zeppelin and the zeppelins of old.', { summary: 'Airships.', tags: ['zeppelin'] });
  await add(s, 'o2', 'Hangar', 'A zeppelin hangar, and cats.', { summary: 'A zeppelin hangar.' });
  await add(s, 'o3', 'Masts', 'Mooring masts; zeppelin.');
  await add(s, 'o4', 'Cats', 'кошки и кошка');
  for (const q of ['zeppelin', 'zeppelins', 'hangar cats', 'кошка', '"mooring masts"']) {
    const old = (await s.db.query<any>(
      `select i.id, ts_rank(i.tsv, websearch_to_tsquery('simple',$1)) score,
         ts_headline('simple', i.body, websearch_to_tsquery('simple',$1), 'MaxFragments=1,MaxWords=25,MinWords=8') snippet
       from items i where i.tsv @@ websearch_to_tsquery('simple',$1) order by score desc, i.id desc`, [q])).rows.map((r: any) => [Number(r.id), r.score, r.snippet]);
    const now = (await s.items.searchText(admin, q, { limit: 50 }, OLD_KEYWORD)).map(r => [r.id, r.score, r.snippet]);
    expect(now).toEqual(old);
    const a = await searchWithReason(s, admin, q, { ignoreVotes: true }, null, { ...weightsWith(0), kwWeights: OLD_KEYWORD });
    const b = await searchWithReason(s, admin, q, { ignoreVotes: true }, null, weightsWith(0));    // the store's default
    expect(a).toEqual(b);
  }
  expect(s.items.keyword).toEqual(OLD_KEYWORD);                                // the default until the sweep
  await s.close();
});

test('flagged items stay out; facet and IDEA counts under a query are on the same basis as the keyword hits', async () => {
  const s = await store();
  s.items.keyword = FORMS;
  const a = await add(s, 'f1', 'Кошки', 'Про кошку.');
  const b = await add(s, 'f2', 'Notes', 'кошками и котами', { summary: 'Кошки.', tags: ['кошка'] });
  const c = await add(s, 'f3', 'Flagged', 'кошка тоже');
  await add(s, 'f4', 'Other', 'собаки');
  await s.items.setNoindex(c, 'manual', 'owner');
  expect((await ids(s, 'кошки')).sort()).toEqual([a, b].sort());
  const f = await s.items.facets(admin, { q: 'кошки' });
  expect(f.total).toBe(2);
  expect(f.sources).toEqual([expect.objectContaining({ name: 'note', count: 2 })]);
  // IDEA counts read the same condition
  const idea = await s.ideas.create({ owner: 'owner', name: 'Pets', state: 'final', origin: 'person', by: 'owner' });
  for (const id of [a, b, c]) await s.ideas.setPair({ idea, item: id, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, [noteConnector]), budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20, log: () => {} });
  const list = await api.call(admin, 'ideas', { q: 'кошки' });
  expect(list.ok).toBe(true);
  expect(((list as any).data.ideas as any[]).find(x => x.id === idea)?.count).toBe(2);
  s.items.keyword = OLD_KEYWORD;
  expect((await s.items.facets(admin, { q: 'кошки' })).total).toBe(1);        // before: the exact word, in the title
  await s.close();
});

test('an oversized body never fails a write: the stemmed blocks read less of it, the title and summary still match', async () => {
  const s = await store();
  // 60,000 distinct words, each with a stemmed form of its own: today's exact-word index takes it; three blocks would not
  const w = (i: number) => { let t = ''; do { t += String.fromCharCode(97 + i % 26); i = Math.floor(i / 26); } while (i); return 'q' + t + 'ings'; };
  const big = `${Array.from({ length: 60000 }, (_, i) => w(i)).join(' ')} deepword`;
  const t = s.db.query(`select length(mmx_kw_part('simple','','',$1) || mmx_kw_part('english','','',$1) || mmx_kw_part('russian','','',$1)) n`, [big]);
  await expect(t).rejects.toThrow('too long for tsvector');
  const id = await add(s, 'b1', 'Huge zeppelin dump', big, { summary: 'A dump of airships.', tags: [] });
  const r = await kwOf(s, id);
  expect(r.kw).not.toBeNull();
  expect(r.kw_cfg).toBe('english,russian');
  expect(await ids(s, 'zeppelins')).toEqual([id]);                             // the title, in its form
  expect(await ids(s, 'airship')).toEqual([id]);                               // the summary, in its form
  expect(await ids(s, 'deepword')).toEqual([id]);                              // the end of the body, as written
  expect(await ids(s, 'qaing')).toEqual([id]);                                 // the start of the body, in its form ("qaings")
  // past 100k characters of stemmed body even the first tiers overflow: the exact words stay whole, as today
  const huge = `${Array.from({ length: 72000 }, (_, i) => w(i)).join(' ')} lastword`;
  const h = await add(s, 'b2', 'Huger dump', huge);
  expect(await ids(s, 'lastword')).toEqual([h]);
  expect((await kwOf(s, h)).kw).not.toBeNull();
  await s.close();
});

test('the vector holds only what every viewer may see: an accepted IDEA\'s name is not in it and does not change it', async () => {
  const s = await store();
  s.items.keyword = FORMS;
  const id = await add(s, 'i1', 'Grandfather', 'Grandfather and the airship.', { summary: 'A family story.', tags: ['family'] });
  const before = await kwOf(s, id);
  const idea = await s.ideas.create({ owner: 'owner', name: 'Teapot secrets', state: 'final', origin: 'person', by: 'owner' });
  await s.ideas.setPair({ idea, item: id, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });
  await s.vectors.putChunks(id, 'emb', 'h', [{ ord: 0, text: 'Grandfather\nIDEAs: Teapot secrets', vector: [1, 0, 0] }], 'digest_owner');
  expect(await kwOf(s, id)).toEqual(before);
  expect(before.kw).not.toContain('teapot');
  for (const p of [admin, client]) expect(await ids(s, 'teapot', FORMS, p)).toEqual([]);
  s.items.keyword = OLD_KEYWORD;
  await s.close();
});

test('the trigger: a summary or tag change builds the vector again; another update leaves it; a languages change marks every item stale', async () => {
  const s = await store();
  const id = await add(s, 't1', 'Hangar', 'A hangar.', { summary: 'One.', tags: [] });
  expect(await ids(s, 'mooring')).toEqual([]);
  await s.items.mergeExtra(id, { enrich: { summarize: { title: '', summary: 'One.', tags: ['mooring'] } } });
  expect(await ids(s, 'mooring')).toEqual([id]);
  const kw = await kwOf(s, id);
  await s.items.setRoute(id, 'content', { by: 'owner' }, true);
  await s.items.mergeExtra(id, { other: { x: 1 } });
  expect(await kwOf(s, id)).toEqual(kw);
  expect(await s.items.keywordStale()).toMatchObject({ items: 1, stale: 0, configs: ['english', 'russian'] });
  expect(await s.items.setKeywordConfigs(['russian', 'english', 'nonsense'])).toBe(true);
  expect(await s.items.keywordConfigs()).toEqual(['russian', 'english']);      // only configurations that exist
  expect(await s.items.setKeywordConfigs(['russian', 'english'])).toBe(false);
  expect(await s.items.keywordStale()).toMatchObject({ stale: 1 });
  expect(await s.items.keywordRebuild(0, 10)).toEqual({ last: id, done: 1 });
  expect(await s.items.keywordRebuild(id, 10)).toEqual({ last: null, done: 0 });
  expect((await kwOf(s, id)).kw_cfg).toBe('russian,english');
  await s.close();
});

test('the languages: search_languages when set, else the owner\'s M38 list, else English and Russian; codes without a configuration left out', () => {
  expect(searchConfigs('', [])).toEqual(['english', 'russian']);
  expect(searchConfigs('', ['de', 'ru'])).toEqual(['german', 'russian']);
  expect(searchConfigs('', ['ja'])).toEqual(['english', 'russian']);           // nothing to stem with: the default
  expect(searchConfigs('ru, english,xx', ['de'])).toEqual(['russian', 'english']);
  expect(searchConfigs('simple', ['de'])).toEqual([]);                         // exact words only
  expect(unknownSearchLanguages('ru, xx,simple, klingon,german')).toEqual(['xx', 'klingon']);
});

test('migration 22 on a populated v21 base: every item gets the weighted exact words at once (no gap); the reindex adds the forms', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const d = mkdtempSync(join(tmpdir(), 'mmx-kw-'));
  try {
    const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
    for (let v = 0; v < 21; v++) {
      await old.exec(MIGRATIONS[v]);
      await old.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
    }
    await old.query(`insert into items(source, source_key, kind, title, body, content_hash, route, extra) values ('note','m1','note','Кошки','Моя кошка спит.','h1','content', '{"enrich":{"summarize":{"summary":"A cat story.","tags":["pets"]}}}')`);
    await old.close();
    const s = await Store.open(d);
    try {
      expect(await kwOf(s, 1)).toMatchObject({ kw_cfg: '' });
      expect(await ids(s, 'кошки')).toEqual([1]);                              // the exact title word, through the new index
      expect(await ids(s, 'pets')).toEqual([1]);                               // a tag, weighted
      expect(await ids(s, 'кошка спит')).toEqual([1]);
      expect(await ids(s, 'кошку')).toEqual([]);                               // no forms yet
      await s.items.setKeywordConfigs(['english', 'russian']);
      expect(await s.items.keywordStale()).toMatchObject({ items: 1, stale: 1 });
      await s.items.keywordRebuild(0, 50);
      expect(await ids(s, 'кошку')).toEqual([1]);
    } finally { await s.close(); }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('admin reindex: the counts first (a read); --yes builds every item again; admin only; the words from the bus and a shell', async () => {
  const s = await store();
  const a = await add(s, 'r1', 'One', 'кошка');
  await add(s, 'r2', 'Two', 'cats');
  await s.db.query(`alter table items disable trigger items_kw`);
  await s.db.query(`update items set kw = null, kw_cfg = null where id = $1`, [a]);
  await s.db.query(`alter table items enable trigger items_kw`);
  expect(await ids(s, 'кошка')).toEqual([a]);                                  // not indexed yet: found on its old words
  expect(await ids(s, 'кошки')).toEqual([]);                                   // but not in other forms until rebuilt
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, [noteConnector]), budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20, log: () => {} });
  expect(await api.call(admin, 'reindex', {})).toEqual({ ok: true, data: { items: 2, stale: 1, languages: ['english', 'russian'], weights: 'old' } });
  const audits = async () => (await s.db.query<{ n: number }>(`select count(*)::int n from audit where op='reindex'`)).rows[0].n;
  expect(await audits()).toBe(0);                                              // a dry run is a read
  const run = await api.call(admin, 'reindex', { yes: true });
  expect(run).toMatchObject({ ok: true, data: { items: 2, stale: 0, rebuilt: 2 } });
  expect(await audits()).toBe(1);
  expect((await kwOf(s, a)).kw).toContain('кошк');
  expect(await api.call(client, 'reindex', {})).toMatchObject({ ok: false, error: 'denied' });
  expect(parseCommand('admin reindex')).toEqual({ op: 'reindex', args: {} });
  expect(parseCommand('admin reindex yes')).toEqual({ op: 'reindex', args: { yes: true } });
  expect(() => parseCommand('admin reindex now')).toThrow('admin reindex [--yes]');
  expect(cliRequest(['admin', 'reindex', '--yes']).cmd).toEqual({ op: 'reindex', args: { yes: true } });
  expect(cliRequest(['admin', 'reindex']).cmd).toEqual({ op: 'reindex', args: {} });
  expect(cliText('reindex', { items: 2, stale: 1, languages: ['english', 'russian'], weights: 'old' }))
    .toBe('2 items, 1 with a stale keyword index (languages: english, russian, and exact words; weights old) — run "mmx admin reindex --yes" to build it again for every item');
  expect(cliText('reindex', { items: 2, stale: 0, languages: ['english'], weights: '1:0.4:0.1', rebuilt: 2, ms: 1500 })).toContain('2 items indexed again in 1.5 s');
  await s.close();
});

test('golden --kw-weights: one row per keyword weight (crossed with the digest weights); "old" scores as a plain run; the words', async () => {
  const s = await store();
  await add(s, 'g1', 'Моя кошка', 'Про кошку и окно.');
  await add(s, 'g2', 'Research log', 'We research the lakes.');
  await add(s, 'g3', 'Other', 'Nothing.');
  const set = { name: 'forms', queries: [{ q: 'кошки', expect: ['g1'] }, { q: 'researching lakes', expect: ['g2'] }] };
  const plain = await runSearch(s, admin, set, null);
  const r = await runSearchSweep(s, admin, set, null, undefined, weightsWith(0), [0], undefined, sweepKeyword('0,1:0.4:0.1'));
  expect(r.sweep.map(x => [x.digest_weight, x.keyword])).toEqual([[0, 'old'], [0, '1:0.4:0.1']]);
  expect(r.sweep[0]).toMatchObject({ recallAt10: plain.scores.recallAt10, mrr: plain.scores.mrr });
  expect(plain.scores.recallAt10).toBe(0);
  expect(r.sweep[1]).toMatchObject({ recallAt10: 1, mrr: 1 });
  const crossed = await runSearchSweep(s, admin, set, null, undefined, weightsWith(0), [0, 1], undefined, sweepKeyword('0,1:1:0.1'));
  expect(crossed.sweep.map(x => [x.digest_weight, x.keyword])).toEqual([[0, 'old'], [0, '1:1:0.1'], [1, 'old'], [1, '1:1:0.1']]);
  expect(sweepKeyword('0, 1:0.4:0.1 ,0')).toEqual([OLD_KEYWORD, FORMS]);
  for (const bad of ['', '1:2:0', '1:1', 'x', '0,0:0:0:0:0']) expect(() => sweepKeyword(bad)).toThrow('kw_weights');
  expect(() => cliRequest(['search', 'x', '--kw-weights', '0'])).toThrow('--kw-weights is for golden search');
  expect(cliText('golden', { id: 5, state: 'complete', kind: 'search', scores: { queries: 2, recallAt10: 1, mrr: 1, threshold: { recallAt10: 0.9, mrr: 0.75 }, pass: true, sweep: [{ digest_weight: 0, keyword: 'old', recallAt10: 0, mrr: 0 }, { digest_weight: 0, keyword: '1:0.4:0.1', recallAt10: 1, mrr: 1 }] } }))
    .toContain('digest and keyword weight sweep (as the owner):\n    0     old           recall@10 0, MRR 0\n    0     1:0.4:0.1     recall@10 1, MRR 1');
  await s.close();
});

test('the core at start: the languages from the owner\'s list, the weights from the settings, stale items built in the background', async () => {
  const { loadSettings } = await import('./config');
  const { Core } = await import('../bus/core');
  const s = await store([]);                                                   // built with exact words only so far
  for (let i = 0; i < 120; i++) await add(s, `c${i}`, `Note ${i}`, i === 7 ? 'Die Katzen schlafen.' : `plain words ${i}`);
  await s.access.upsertPrincipal({ name: 'owner', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  await s.access.setLanguages('owner', ['de', 'ru']);
  const logs: string[] = [];
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', workers: 1, search_weight_a: 1, search_weight_b: 0.4, search_weight_d: 0.1 }) });
  const bus = { async send() { return 'm'; }, async call() { throw new Error('no'); }, async bigfileGet() { return new Uint8Array(); } };
  const core = await Core.open(S, bus as any, (m: string) => logs.push(m), s);
  try {
    expect(await s.items.keywordConfigs()).toEqual(['german', 'russian']);
    expect(s.items.keyword).toEqual({ ...FORMS, or: 0, rrf: 1, ab: false, exact: false, tail: 1, strict: false, tie: false, orvec: 0, orcap: 0 });
    await (core as any).keywordBuild;
    expect(await s.items.keywordStale()).toMatchObject({ items: 120, stale: 0 });
    expect(await ids(s, 'katze')).toHaveLength(1);                             // German forms, from the owner's list
    expect(logs.filter(l => l.startsWith('search:'))).toEqual([
      'search: keyword languages none -> german,russian (and exact words)',
      'search: building the keyword index of 120 of 120 items, 50 at a time',
      expect.stringMatching(/^search: keyword index of 120 items built in [\d.]+ s$/),
    ]);
  } finally { await core.close(); }
});
