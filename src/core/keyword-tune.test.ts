// M47 tune: why the weighted keyword rows scored lower, golden --explain, the OR fallback, cross-language matching and
// the start build's count. Made-up items and queries only.
import { test, expect, afterAll, afterEach } from 'bun:test';
import { sharedStore } from '../test/db';
import type { Store } from '../storage/db';
import { OLD_KEYWORD, KW_OR_CANDIDATES, type KeywordWeights } from '../storage/items';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal, type SourcePolicy } from './model';
import { ingest } from '../ingest/ingest';
import { cliRequest, format as cliText, explainText } from '../cli/cli';
import { searchWithReason, weightsWith, type EmbedQuery } from '../search/search';
import { runExplain, runSearch, sweepKeyword, keywordLabel } from './golden';
import { yieldTurn } from './turn';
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
  const one = await add(s, 'o4', 'Ремонт', 'Стоимость ремонта.');                                     // 1 of 5
  expect(await ids(s, q, { ...FORMS, or: 0.1 })).toEqual([all, most, one]);    // 0.1 of five words: one word does
  expect(await ids(s, q, { ...FORMS, or: 0.25 })).toEqual([all, most]);        // 0.25: two of them
  expect(await ids(s, q, OLD_KEYWORD)).toEqual([all]);                         // the old half has no fallback
  expect((await ids(s, 'облачные', or)).sort()).toEqual([all, few].sort());    // one word: nothing to fall back to
  void few;
  // the setting and the sweep entry
  expect(loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ search_keyword_or: 0.5 }) }).keywordWeights).toEqual({ a: 0, b: 0, d: 0, or: 0.5, rrf: 1, ab: false, exact: false, tail: 1, strict: false, tie: false, orvec: 0, orcap: 0 });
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
  expect(ab[1].why).toMatchObject({ kw: null, rrf_kw: 0, vec: { rank: 2 } });   // its body-only hit is no keyword hit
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
  expect(S({})).toEqual({ a: 0, b: 0, d: 0, or: 0, rrf: 1, ab: false, exact: false, tail: 1, strict: false, tie: false, orvec: 0, orcap: 0 });
  expect(S({ search_keyword_rrf: 0.25, search_keyword_ab: 'yes' })).toMatchObject({ rrf: 0.25, ab: true });
});

// ---- round 2 ----

test('why rrf=0.01 is not "old": it scales the exact-word hits too, so an item only the old keyword half found drops out of the top 10', async () => {
  const s = await store();
  const only = await add(s, 'k0', 'Inventory', 'The part number QX-77 is in the back room.');   // no vector chunk: keyword only
  for (let i = 0; i < 12; i++) await add(s, `v${i}`, `Note ${i}`, `Unrelated text ${i}.`, [1, i * 0.01, 0]);
  const embed: EmbedQuery = async () => ({ model: MODEL, vector: [1, 0, 0] });
  const at = async (k: KeywordWeights) => (await searchWithReason(s, admin, 'QX-77', { ignoreVotes: true, limit: 10 }, embed, { ...weightsWith(0), kwWeights: k })).hits.map(h => h.id);
  expect((await at(OLD_KEYWORD)).slice(0, 2)).toContain(only);                // old: kw 1 (1/61) ties the vector's 1
  expect(await at({ ...FORMS, rrf: 0.01 })).not.toContain(only);               // ten vector hits outrank 0.01/61
  expect(await at({ ...FORMS, exact: true, tail: 0 })).toEqual(await at(OLD_KEYWORD));   // exact first, full share: as old
  await s.close();
});

test('the candidate pool: word forms can push the old exact-word hit out of the keyword list; exact first keeps it at the head', async () => {
  const s = await store();
  const exact = await add(s, 'p0', 'Hangar log', 'An old zeppelin was seen here.');               // the exact word, in the body (D)
  for (let i = 0; i < 35; i++) await add(s, `p${i + 1}`, `Zeppelins ${i}`, `Notes ${i}.`);         // its form, in titles (A)
  const kw = async (k: KeywordWeights) => (await searchWithReason(s, admin, 'zeppelin', { ignoreVotes: true, limit: 10 }, null, { ...weightsWith(0), kwWeights: k })).hits.map(h => h.id);
  expect((await kw(OLD_KEYWORD))[0]).toBe(exact);
  const forms = await s.items.searchText(admin, 'zeppelin', { limit: 30 }, FORMS);              // search's pool for 10 hits
  expect(forms.map(r => r.id)).not.toContain(exact);                           // 35 title hits rank above it, the pool ends at 30
  expect(await kw(FORMS)).not.toContain(exact);
  expect((await kw({ ...FORMS, exact: true }))[0]).toBe(exact);
  const ex = await s.items.searchText(admin, 'zeppelin', { limit: 30 }, { ...FORMS, exact: true });
  expect(ex[0]).toMatchObject({ id: exact, exact: true });
  expect(ex[1].exact).toBe(false);
  await s.close();
});

test('exact first with tail 0 = the old ranking exactly; tail in between counts the word-form hits at its share', async () => {
  const s = await store();
  const { right, wrong, embed, set } = await droppingCase(s);
  await add(s, 'z1', 'Zeppelin notes', 'The zeppelin and the zeppelins of old.', [0, 1, 0]);
  await add(s, 'z2', 'Hangar', 'A zeppelin hangar, and cats.', [0.5, 0.5, 0]);
  const run = async (q: string, k: KeywordWeights) => searchWithReason(s, admin, q, { ignoreVotes: true }, embed, { ...weightsWith(0), kwWeights: k });
  for (const q of [set.queries[0].q, 'zeppelin', 'zeppelins hangar', 'cats']) {
    const old = await run(q, OLD_KEYWORD), now = await run(q, { ...FORMS, exact: true, tail: 0 });
    expect(now.hits.map(h => [h.id, h.score, h.snippet, h.via])).toEqual(old.hits.map(h => [h.id, h.score, h.snippet, h.via]));
  }
  // the wrong-AND-hit case: its word-form hit counts at the tail's share
  const tailAt = async (t: number) => (await searchWithReason(s, admin, set.queries[0].q, { ignoreVotes: true, explain: true }, embed, { ...weightsWith(0), kwWeights: { ...FORMS, exact: true, tail: t } })).hits;
  const w = await tailAt(0.25);
  expect(w.find(h => h.id === wrong)!.why).toMatchObject({ kw: { rank: 1, exact: false }, rrf_kw: expect.closeTo(0.25 / 61, 8) });
  expect(w[0].id).toBe(wrong);                                                 // 0.25/61 + 1/62 = 0.0202 > 1/61: in both lists still wins
  expect((await tailAt(0.01))[0].id).toBe(right);                              // below 0.016 the vector's order stands
  await s.close();
});

test('ties: by default the newer id; with tie, the item in both lists, then the vector\'s', async () => {
  const s = await store();
  const vecOnly = await add(s, 't1', 'Mushrooms', 'Подосиновики.', [1, 0, 0]);
  const kwOnly = await add(s, 't2', 'Codes', 'Code QZ-1 here.');                // a newer id, keyword only
  const embed: EmbedQuery = async () => ({ model: MODEL, vector: [1, 0, 0] });
  const at = async (k: KeywordWeights) => (await searchWithReason(s, admin, 'QZ-1', { ignoreVotes: true }, embed, { ...weightsWith(0), kwWeights: k })).hits;
  const def = await at(FORMS);
  expect(def[0].score).toBe(def[1].score);                                     // 1/61 each: a tie
  expect(def.map(h => h.id)).toEqual([kwOnly, vecOnly]);
  expect((await at({ ...FORMS, tie: true })).map(h => h.id)).toEqual([vecOnly, kwOnly]);
  await s.close();
});

test('the OR fallback, strict: only when no item has every word; its hits keep their places and count at their share of words (the ab/or bug)', async () => {
  const s = await store();
  const all = await add(s, 'o1', 'Notes', 'Сравнение стоимости облачных моделей Bedrock и OpenRouter.');
  const most = await add(s, 'o2', 'Цены', 'Стоимость моделей в OpenRouter за месяц.', [1, 0, 0]);
  const q = 'сравнение стоимости моделей Bedrock OpenRouter';
  expect(await ids(s, q, { ...FORMS, or: 0.5, strict: true })).toEqual([all]);  // the AND query found one: no fallback
  expect(await ids(s, q + ' Azure', { ...FORMS, or: 0.5, strict: true })).toEqual([all, most]);   // none has all six
  // ab with or: the AND hit is body-only (uncounted); the OR hit must not move up into its place at full share
  const embed: EmbedQuery = async () => ({ model: MODEL, vector: [1, 0, 0] });
  await s.items.mergeExtra(most, { enrich: { summarize: { title: '', summary: 'Стоимость моделей OpenRouter.', tags: [] } } });
  const h = (await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, embed, { ...weightsWith(0), kwWeights: { ...FORMS, or: 0.5, ab: true } })).hits;
  const m = h.find(x => x.id === most)!;
  expect(m.why).toMatchObject({ kw: { rank: 2, share: 0.6, ab: true, counted: true } });
  expect(m.why!.rrf_kw).toBeCloseTo(0.6 / 62, 8);                             // its place (2) and its share (0.6)
  await s.close();
});

test('round 2 settings and sweep keys: exact, tail, strict, tie; labels', () => {
  expect(sweepKeyword('1:0.4:0.1/exact,1:0.4:0.1/exact/tail=0.25,1:0.4:0.1/or=0.25/strict,1:0.4:0.1/tie,0/tie,1:0.4:0.1/tail=0.5').map(keywordLabel))
    .toEqual(['1:0.4:0.1/exact', '1:0.4:0.1/exact/tail=0.25', '1:0.4:0.1/or=0.25/strict', '1:0.4:0.1/tie', 'old/tie', '1:0.4:0.1']);
  for (const bad of ['1:0.4:0.1/exact=2', '1:0.4:0.1/tail', '1:0.4:0.1/tail=3']) expect(() => sweepKeyword(bad)).toThrow('kw_weights');
  const S = (c: object) => loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify(c) }).keywordWeights;
  expect(S({ search_keyword_exact: 'yes', search_keyword_tail: 0.25, search_keyword_or_strict: true, search_tie_vector: 'yes' })).toMatchObject({ exact: true, tail: 0.25, strict: true, tie: true });
});

// ---- round 2, the live stall ----

async function crowd(s: Store, n: number) {
  const words = 'система анализ данные проект статья и в на про search the and of model'.split(' ');
  let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const text = (len: number) => { let t = ''; while (t.length < len) t += words[Math.floor(rnd() * words.length)] + ' '; return t; };
  for (let i = 0; i < n; i++) await add(s, `crowd${i}`, text(40), text(4000));
}

test('bounded: snippets are made only for the rows returned (in batches), the query\'s tsqueries once, the OR candidates capped', async () => {
  const s = await store();
  await crowd(s, 60);
  const seen: { sql: string; ids?: number }[] = [];
  const q0 = s.db.query.bind(s.db);
  (s.db as any).query = (sql: string, params?: unknown[]) => { seen.push({ sql, ids: Array.isArray(params?.[1]) ? (params![1] as unknown[]).length : undefined }); return q0(sql, params as any); };
  try {
    const rows = await s.items.searchText(admin, 'анализ данные проект Bedrock OpenRouter', { limit: 15 }, { ...FORMS, or: 0.25 });
    expect(rows.length).toBe(15);
    const heads = seen.filter(x => x.sql.includes('mmx_kwheadline(body') || x.sql.includes("ts_headline('simple', body"));
    expect(heads.reduce((n, x) => n + (x.ids ?? 0), 0)).toBe(15);               // 15 rows, not every candidate
    expect(heads.every(x => (x.ids ?? 0) <= 10)).toBe(true);
    expect(seen.filter(x => /mmx_kwq\(\$1\)/.test(x.sql) && !x.sql.includes('::text q')).length).toBe(0);   // never per row
    expect(seen.some(x => x.sql.includes(`limit ${KW_OR_CANDIDATES})`))).toBe(true);
    seen.length = 0;
    const bare = await s.items.searchText(admin, 'анализ данные', { limit: 50 }, FORMS, { snippets: false });
    expect(bare.every(r => r.snippet === '')).toBe(true);
    expect(seen.some(x => x.sql.includes('headline'))).toBe(false);
  } finally { (s.db as any).query = q0; }
  await s.close();
});

test('a golden run yields between queries: a concurrent timer (standing for chat, mail, the folders) is never held a second', async () => {
  const s = await store();
  await crowd(s, 80);
  const set = { name: 'x', queries: Array.from({ length: 24 }, (_, i) => ({ q: ['анализ данные проект Bedrock', 'search model of the system', 'статья про данные Azure'][i % 3], expect: ['crowd1'] })) };
  let maxGap = 0, last = performance.now(), ticks = 0;
  const iv = setInterval(() => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; ticks++; }, 5);
  const t = performance.now();
  try {
    await runSearch(s, admin, set, null, undefined, { ...weightsWith(0), kwWeights: { ...FORMS, or: 0.25 } });
  } finally { clearInterval(iv); }
  maxGap = Math.max(maxGap, performance.now() - last);
  expect(ticks).toBeGreaterThan(5);                                            // before: 0 ticks for the whole run
  expect(maxGap).toBeLessThan(1000);
  expect(yieldTurn).toBeDefined();
  void t;
  await s.close();
});

// ---- round 3, the OR guard (the third live sweep, query 27) ----

/** Query 27's shape: no item has every word; the right one is the vector's confident best (no words); an item with two
 *  of three words and a weaker vector, in both lists, outranks it ((2/3)/61 + 1/62 > 1/61). */
async function query27(s: Store) {
  const right = await add(s, 'q27right', 'Notes', 'Something about it in other words.', [1, 0, 0]);
  const some = await add(s, 'q27some', 'Alpha and beta', 'Alpha beta, nothing else.', [0.3, 0.954, 0]);
  await add(s, 'q27far', 'Far', 'Unrelated.', [0, 0, 1]);
  const sure: EmbedQuery = async () => ({ model: MODEL, vector: [1, 0, 0] });          // the vector's best at distance 0
  const weak: EmbedQuery = async () => ({ model: MODEL, vector: [0.5, -0.2, -0.84] });  // its best (right) 0.5 away
  return { right, some, sure, weak, q: 'alpha beta gamma' };
}

test('orvec: the OR fallback runs only when the vector\'s best is weak; off at 0 (as before)', async () => {
  const s = await store();
  const { right, some, sure, weak, q } = await query27(s);
  const at = async (k: KeywordWeights, e: EmbedQuery) => (await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, e, { ...weightsWith(0), kwWeights: k })).hits;
  const OR = { ...FORMS, or: 0.5 };
  expect((await at(OR, sure)).map(h => h.id).slice(0, 2)).toEqual([some, right]);      // the drop the sweep saw
  const guarded = await at({ ...OR, orvec: 0.45 }, sure);
  expect(guarded[0].id).toBe(right);
  expect(guarded.find(h => h.id === some)!.why!.kw).toBeNull();                       // no OR hit: the fallback did not run
  const w = await at({ ...OR, orvec: 0.45 }, weak);                                   // a weak vector answer: it runs
  expect(w.find(h => h.id === some)!.why!.kw).toMatchObject({ share: expect.closeTo(2 / 3, 3) });
  expect((await at({ ...OR, orvec: 0 }, sure)).map(h => [h.id, h.score])).toEqual((await at(OR, sure)).map(h => [h.id, h.score]));
  // words only (no embedder): no vector answer to trust, the fallback runs
  const none = (await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, null, { ...weightsWith(0), kwWeights: { ...OR, orvec: 0.45 } })).hits;
  expect(none.map(h => h.id)).toContain(some);
  // the answer says so (with explain), and golden --explain counts the keyword hits the search used
  expect((await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, sure, { ...weightsWith(0), kwWeights: { ...OR, orvec: 0.45 } })).or_skipped).toBe(true);
  expect((await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, weak, { ...weightsWith(0), kwWeights: { ...OR, orvec: 0.45 } })).or_skipped).toBeUndefined();
  const set = { name: 'q27', queries: [{ q, expect: ['q27right'] }] };
  const ex = await runExplain(s, admin, set, sure, undefined, { ...weightsWith(0), kwWeights: OR }, { ...weightsWith(0), kwWeights: { ...OR, orvec: 0.45 } });
  expect(ex.rows[0]).toMatchObject({ old_rank: 2, new_rank: 1, kw_hits: [1, 0] });
  await s.close();
});

test('orcap: OR hits stay below a confident vector best but stay listed; a weak best is not protected; off at 0', async () => {
  const s = await store();
  const { right, some, sure, weak, q } = await query27(s);
  const at = async (k: KeywordWeights, e: EmbedQuery) => (await searchWithReason(s, admin, q, { ignoreVotes: true, explain: true }, e, { ...weightsWith(0), kwWeights: k })).hits;
  const OR = { ...FORMS, or: 0.5 };
  const capped = await at({ ...OR, orcap: 0.45 }, sure);
  expect(capped.map(h => h.id).slice(0, 2)).toEqual([right, some]);
  expect(capped[1].score).toBeLessThan(capped[0].score);
  expect(capped[1].why).toMatchObject({ capped: true, kw: { share: expect.closeTo(2 / 3, 3) } });
  expect(capped[0].why!.capped).toBeUndefined();
  expect((await at({ ...OR, orcap: 0.45 }, weak)).every(h => !h.why!.capped)).toBe(true);
  expect((await at({ ...OR, orcap: 0 }, sure)).map(h => [h.id, h.score])).toEqual((await at(OR, sure)).map(h => [h.id, h.score]));
  await s.close();
});

test('orvec, orcap: sweep keys, labels and settings', () => {
  const [a, b] = sweepKeyword('1:0.4:0.1/or=0.25/strict/exact/tail=0.1/tie/orvec=0.5,1:0.4:0.1/or=0.5/orcap=0.45/orvec=0');
  expect(a).toMatchObject({ or: 0.25, orvec: 0.5 });
  expect(b.orcap).toBe(0.45);
  expect(b.orvec).toBeUndefined();
  expect(keywordLabel(a)).toBe('1:0.4:0.1/or=0.25/strict/orvec=0.5/exact/tail=0.1/tie');
  expect(keywordLabel(b)).toBe('1:0.4:0.1/or=0.5/orcap=0.45');
  expect(keywordLabel({ ...FORMS, orvec: 0.5 })).toBe('1:0.4:0.1');              // without or it does nothing
  expect(() => sweepKeyword('1:0.4:0.1/orvec=2')).toThrow('kw_weights');
  expect(() => sweepKeyword('1:0.4:0.1/orvec')).toThrow('kw_weights');
  const S = (c: object) => loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify(c) } as any).keywordWeights;
  expect(S({ search_keyword_or_vec_min: 0.5, search_keyword_or_vec_cap: '0.45' })).toMatchObject({ orvec: 0.5, orcap: 0.45 });
  expect(S({ search_keyword_or_vec_min: 3, search_keyword_or_vec_cap: -1 })).toMatchObject({ orvec: 1, orcap: 0 });   // clamped to 0..1
});
