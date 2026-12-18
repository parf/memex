// M47 tune: why the weighted keyword rows scored lower, golden --explain, the OR fallback, cross-language matching and
// the start build's count. Made-up items and queries only.
import { test, expect, afterAll, afterEach } from 'bun:test';
import { sharedStore } from '../test/db';
import type { Store } from '../storage/db';
import { OLD_KEYWORD, type KeywordWeights } from '../storage/items';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal, type SourcePolicy } from './model';
import { ingest } from '../ingest/ingest';
import { cliRequest, format as cliText, explainText } from '../cli/cli';
import { searchWithReason, weightsWith, type EmbedQuery } from '../search/search';
import { runExplain, sweepKeyword, keywordLabel } from './golden';
import { loadSettings } from './config';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const db = sharedStore();
afterAll(() => db.close());
let last: Store | null = null;
afterEach(() => { if (last) last.items.keyword = OLD_KEYWORD; });

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const FORMS: KeywordWeights = { a: 1, b: 0.4, d: 0.1 };
const MODEL = 'emb';

async function store() {
  const s = await db.open();
  await s.items.setKeywordConfigs(['english', 'russian']);
  s.items.keyword = OLD_KEYWORD;
  last = s;
  return s;
}
async function add(s: Store, key: string, title: string, text: string, vector?: number[]) {
  const r = await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title, text, original: enc(key + text), route: 'content' } as any, note, { maxOriginalBytes: 1 << 20 });
  if (vector) await s.vectors.putChunks(r.id!, MODEL, 'h' + key, [{ ord: 0, text: text.slice(0, 200), vector }], 'body');
  return r.id!;
}
const ids = async (s: Store, q: string, k: KeywordWeights) => (await s.items.searchText(admin, q, { limit: 50 }, k)).map(r => r.id);

/** The case the live sweep showed: no item has every query word as written, so the old keyword half is empty and the
 *  vector order stands; with word forms a WRONG item has them all, and being in both lists beats the right item's
 *  vector rank 1 (1/61 + 1/62 > 1/61). */
async function droppingCase(s: Store) {
  const right = await add(s, 'right', 'Подосиновики и белые', 'Где растут подосиновики и белые в нашем лесу.', [1, 0, 0]);
  const wrong = await add(s, 'wrong', 'Ягоды', 'Статья про сбор ягод; о грибах ни слова.', [0.8, 0.6, 0]);
  await add(s, 'other', 'Машины', 'Ремонт машин.', [0, 0, 1]);
  const embed: EmbedQuery = async () => ({ model: MODEL, vector: [1, 0, 0] });
  return { right, wrong, embed, set: { name: 'forms', queries: [{ q: 'статьи про сбор грибов', expect: ['right'] }] } };
}

test('why a weighted row drops: a wrong item gets an AND hit in word forms, and being in both lists outranks the right item\'s vector rank 1', async () => {
  const s = await store();
  const { right, wrong, embed } = await droppingCase(s);
  const q = 'статьи про сбор грибов';
  expect(await ids(s, q, OLD_KEYWORD)).toEqual([]);                            // no item has the words as written
  expect(await ids(s, q, FORMS)).toEqual([wrong]);                             // statья/про/сбор/гриб in their forms
  const at = async (k: KeywordWeights) => (await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, embed, { ...weightsWith(0), kwWeights: k })).hits;
  const old = await at(OLD_KEYWORD), now = await at(FORMS);
  expect(old.map(h => h.id).slice(0, 2)).toEqual([right, wrong]);
  expect(now.map(h => h.id).slice(0, 2)).toEqual([wrong, right]);
  expect(now[0].why).toMatchObject({ kw: { rank: 1 }, vec: { rank: 2 } });
  expect(now[1].why).toMatchObject({ kw: null, vec: { rank: 1 } });
  expect(now[0].why!.rrf_kw + now[0].why!.rrf_vec).toBeGreaterThan(now[1].why!.rrf_vec);
  await s.close();
});

test('golden --explain: each query\'s rank old -> new, keyword hit counts, and why for the moved ones (ids only); the words and the text', async () => {
  const s = await store();
  const { right, wrong, embed, set } = await droppingCase(s);
  const r = await runExplain(s, admin, set, embed, undefined, weightsWith(0), { ...weightsWith(0), kwWeights: FORMS });
  expect(r.mrr).toEqual({ old: 1, new: 0.5 });
  expect(r.rows).toHaveLength(1);
  expect(r.rows[0]).toMatchObject({ position: 1, old_rank: 1, new_rank: 2, kw_hits: [0, 1], expected: { old: { kw: null, vec: { rank: 1 } }, new: { kw: null, vec: { rank: 1 } } } });
  expect(r.rows[0].above).toEqual([{ id: wrong, old_rank: 2, why: expect.objectContaining({ kw: expect.objectContaining({ rank: 1 }), vec: expect.objectContaining({ rank: 2 }) }) }]);
  expect(JSON.stringify(r)).not.toContain('грибов');                          // no query text in the answer
  // through the API: needs --go like any run; nothing is recorded
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, [noteConnector]), budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20, log: () => {}, embedQuery: embed } as any);
  const dry = await api.call(admin, 'golden', { kind: 'search', set, explain: '1:0.4:0.1' });
  expect(dry).toMatchObject({ ok: true, data: { go: false } });
  const go = await api.call(admin, 'golden', { kind: 'search', set, explain: '1:0.4:0.1', go: true });
  expect(go).toMatchObject({ ok: true, data: { explain: true, old: 'old', new: '1:0.4:0.1', rows: [{ old_rank: expect.anything() }] } });
  expect((await s.golden.history(10)).length).toBe(0);
  expect(await api.call(admin, 'golden', { kind: 'search', set, explain: '0,1:1:1', go: true })).toMatchObject({ ok: false, error: 'bad-request' });
  const dir = mkdtempSync(join(tmpdir(), 'mmx-ex-'));
  try {
    writeFileSync(join(dir, 'set.json'), JSON.stringify(set.queries));
    expect(cliRequest(['golden', 'search', join(dir, 'set.json'), '--explain', '1:0.4:0.1']).cmd.args).toMatchObject({ explain: '1:0.4:0.1' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  expect(() => cliRequest(['search', 'x', '--explain', '1:0.4:0.1'])).toThrow('--explain is for golden search');
  const text = explainText({ explain: true, set: 'forms', old: 'old', new: '1:0.4:0.1', digest_weight: 1.1, ...r });
  expect(text).toContain('explain forms: keyword old -> 1:0.4:0.1 (digest weight 1.1); MRR 1 -> 0.5');
  expect(text).toContain('  query 1: rank 1 -> 2; keyword hits 0 -> 1');
  expect(text).toContain(`    above it: item ${wrong} (was 2): kw 1 (ts `);
  expect(text).toContain(`    expected, new: kw - vec 1 (0.000) rrf 0.0164`);
  expect(cliText('golden', { explain: true, set: 'forms', old: 'old', new: '1:0.4:0.1', digest_weight: 0, rows: [], mrr: { old: null, new: null } })).toStartWith('explain forms');
  void right;
  await s.close();
});

test('the OR fallback (off by default): a long query finds an item with most of its words, after every item with all of them, by the share', async () => {
  const s = await store();
  const all = await add(s, 'o1', 'Сравнение', 'Сравнение стоимости облачных моделей Bedrock и OpenRouter.');
  const most = await add(s, 'o2', 'Цены', 'Стоимость моделей в OpenRouter за месяц.');                  // 3 of 5 words
  const few = await add(s, 'o3', 'Облако', 'Облачные заметки.');                                       // 1 of 5
  const q = 'сравнение стоимости моделей Bedrock OpenRouter';
  expect(await ids(s, q, FORMS)).toEqual([all]);
  const or = { ...FORMS, or: 0.5 };
  const hits = await s.items.searchText(admin, q, { limit: 50 }, or);
  expect(hits.map(h => h.id)).toEqual([all, most]);                            // `few` has less than half
  expect(hits[1].share).toBe(0.6);
  expect(hits[0].share).toBeUndefined();
  expect(await ids(s, q, { ...FORMS, or: 0.1 })).toEqual([all, most]);         // more than two words: at least two of them
  expect(await ids(s, q, OLD_KEYWORD)).toEqual([all]);                         // the old half has no fallback
  expect((await ids(s, 'облачные', or)).sort()).toEqual([all, few].sort());    // one word: nothing to fall back to
  void few;
  // the setting and the sweep entry
  expect(loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ search_keyword_or: 0.5 }) }).keywordWeights).toEqual({ a: 0, b: 0, d: 0, or: 0.5, rrf: 1, ab: false });
  expect(sweepKeyword('1:0.4:0.1:0.5,1:0.4:0.1:0')).toEqual([{ ...FORMS, or: 0.5 }, FORMS]);
  expect(keywordLabel({ ...FORMS, or: 0.5 })).toBe('1:0.4:0.1/or=0.5');
  expect(() => sweepKeyword('1:0.4:0.1:2')).toThrow('kw_weights');
  await s.close();
});

test('cross-language: a Russian query on English+Russian text, an English word inside a Russian query, the stems the same both ways', async () => {
  const s = await store();
  const csv = await add(s, 'x1', 'DuckDB', 'Ускорение анализа больших CSV файлов в DuckDB.');
  const mix = await add(s, 'x2', 'Mixed', 'A research note: наши кошки и their researchers.');
  expect(await ids(s, 'ускорение анализов больших CSV файлов', FORMS)).toEqual([csv]);
  expect(await ids(s, 'researching кошками', FORMS)).toEqual([mix]);
  expect(await ids(s, 'исследования кошек research', FORMS)).toEqual([]);     // 'исследования' is nowhere
  // the russian configuration stems ASCII words with english_stem: one stem for a word in either block
  const st = (await s.db.query<{ r: string; e: string }>(`select websearch_to_tsquery('russian','researching файлов')::text r, websearch_to_tsquery('english','researching файлов')::text e`)).rows[0];
  expect(st).toEqual({ r: "'research' & 'файл'", e: "'research' & 'файлов'" });
  await s.close();
});

test('the start build\'s count: items another write rebuilt first are not counted, and none is left stale', async () => {
  const s = await store();
  const a = await add(s, 'c1', 'One', 'кошка'), b = await add(s, 'c2', 'Two', 'cats'), c = await add(s, 'c3', 'Three', 'dogs');
  await s.items.setKeywordConfigs(['russian']);                                // every item now stale
  expect(await s.items.keywordStale()).toMatchObject({ items: 3, stale: 3 });
  await s.items.mergeExtra(b, { rank: { importance: 1 } });                    // a start pass or the worker writes one item
  expect(await s.items.keywordStale()).toMatchObject({ stale: 2 });            // the trigger built it on that write
  let after = 0, done = 0;
  for (;;) { const r = await s.items.keywordRebuild(after, 50); if (r.last === null) break; after = r.last; done += r.done; }
  expect(done).toBe(2);                                                        // "2 of 3 built" in the log
  expect(await s.items.keywordStale()).toMatchObject({ stale: 0 });            // yet all are built
  void a; void c;
  await s.close();
});

test('the keyword RRF share (rrf) and title-and-summary hits only (ab): each flips the wrong-AND-hit case back; the defaults rank as today', async () => {
  const s = await store();
  const { right, wrong, embed, set } = await droppingCase(s);
  const q = set.queries[0].q;
  const top = async (k: KeywordWeights) => (await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, embed, { ...weightsWith(0), kwWeights: k })).hits;
  expect((await top(FORMS))[0].id).toBe(wrong);
  // rrf: at 0.5 the wrong item still wins (0.0082 + 0.0161 > 0.0164); low enough, the vector order stands
  expect((await top({ ...FORMS, rrf: 0.5 }))[0].id).toBe(wrong);
  const low = await top({ ...FORMS, rrf: 0.01 });                             // below 61 x (1/61 - 1/62) = 0.016
  expect(low[0].id).toBe(right);
  expect(low[1].why!.rrf_kw).toBeCloseTo(0.01 / 61, 8);
  // ab: the wrong item's words are all in its body, none in its title or summary: its keyword hit adds nothing
  const ab = await top({ ...FORMS, ab: true });
  expect(ab.map(h => h.id).slice(0, 2)).toEqual([right, wrong]);
  expect(ab[1].why).toMatchObject({ kw: { rank: 1, ab: false, counted: false }, rrf_kw: 0 });
  // a hit in the summary still counts under ab
  await s.items.mergeExtra(wrong, { enrich: { summarize: { title: '', summary: 'Статьи про сбор грибов.', tags: [] } } });
  const ab2 = await top({ ...FORMS, ab: true });
  expect(ab2[0].id).toBe(wrong);
  expect(ab2[0].why).toMatchObject({ kw: { ab: true, counted: true } });
  // the defaults (rrf 1, ab off) are today's ranking exactly, in both modes
  for (const k of [FORMS, OLD_KEYWORD]) expect(await top({ ...k, rrf: 1, ab: false })).toEqual(await top(k));
  expect(await top({ ...OLD_KEYWORD, ab: true })).toEqual(await top(OLD_KEYWORD));   // ab needs word forms
  // the OR fallback's rows carry ab too
  const or = await s.items.searchText(admin, 'грибов сбор лесу машины', { limit: 20 }, { ...FORMS, or: 0.5, ab: true });
  expect(or.every(r => typeof r.ab === 'boolean')).toBe(true);
  await s.close();
});

test('the sweep syntax: named keys after a:b:d, labels only for keys off their defaults; the settings', () => {
  expect(sweepKeyword('0,1:0.4:0.1,1:0.4:0.1/rrf=0.5,1:0.4:0.1/ab,1:0.4:0.1/ab/or=0.5,1:0.4:0.1:0.5,1:0.4:0.1/rrf=1,0/rrf=0.25').map(keywordLabel))
    .toEqual(['old', '1:0.4:0.1', '1:0.4:0.1/rrf=0.5', '1:0.4:0.1/ab', '1:0.4:0.1/or=0.5/ab', '1:0.4:0.1/or=0.5', 'old/rrf=0.25']);
  expect(sweepKeyword('1:0.4:0.1/or=0.5')).toEqual(sweepKeyword('1:0.4:0.1:0.5'));
  for (const bad of ['1:0.4:0.1/rrf=2', '1:0.4:0.1/x=1', '1:0.4:0.1/rrf', '1:0.4:0.1/ab=2', '1:0.4/ab', '/ab']) expect(() => sweepKeyword(bad)).toThrow('kw_weights');
  const S = (c: object) => loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify(c) }).keywordWeights;
  expect(S({})).toEqual({ a: 0, b: 0, d: 0, or: 0, rrf: 1, ab: false });
  expect(S({ search_keyword_rrf: 0.25, search_keyword_ab: 'yes' })).toMatchObject({ rrf: 0.25, ab: true });
});
