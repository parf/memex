// The golden sets (H49; M9.1, M10, M18): made-up items with their expected route and category, scored
// through the real triage call without storing anything; search queries with their expected hits. Every
// run is recorded (storage/golden.ts). Search runs keep positions only: the owner's queries and pages stay
// in his file, never in the database, the audit or an answer.
import { createHash } from 'node:crypto';
import { yieldTurn } from './turn.js';   // M47 tune 2: a golden run gives the event loop a turn between queries
import type { Store } from '../storage/db.js';
import type { Principal } from './model.js';
import type { GoldenKind, GoldenRun } from '../storage/golden.js';
import { triagePayload, triageDecision } from '../research/steps.js';
import { loadCategories } from './categories.js';
import { DEFAULT_LABELS, ESTIMATE_USD, TRIAGE, id as instrId } from '../models/instructions.js';
import { search, searchWithReason, DEFAULT_WEIGHTS, type EmbedQuery, type SearchWeights, type HitWhy } from '../search/search.js';
import { OLD_KEYWORD, keywordForms, type KeywordWeights } from '../storage/items.js';

/** №Q103: search passes at recall@10 ≥ 0.90 and MRR ≥ 0.75. Route and category have no agreed threshold yet. */
export const SEARCH_THRESHOLDS = { recallAt10: 0.9, mrr: 0.75 };
export const NO_THRESHOLD = 'no threshold agreed';

/** Golden triage calls at a time: few, so normal triage jobs are not crowded out. */
export const GOLDEN_PARALLEL = 2;
export const MAX_CASES = 500;

/** kind is the kind an item is stored with (note, mail, page, message); a link is a page with link: true, scored for category only, as triage treats it. */
export interface GoldenItem { id: string; kind: string; link?: boolean; title: string; text: string; author?: string; route?: string | string[]; category?: string | string[] }
export interface GoldenItemSet { name: string; items: GoldenItem[] }
export interface GoldenQuery { q: string; expect: string[] }
export interface GoldenQuerySet { name: string; queries: GoldenQuery[] }

const ROUTES = ['content', 'research-suggested', 'ignore'];
const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const ratio = (n: number, d: number) => d ? Math.round((n / d) * 1000) / 1000 : null;
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim() !== '' && v.length <= max;

/** An items set as given (JSON), checked: a name, 1 to 500 items, each with an id, kind, title and text, a known route, a category. */
export function itemSet(v: unknown): GoldenItemSet {
  const s = v as any;
  if (!s || typeof s !== 'object' || !text(s.name, 80) || !Array.isArray(s.items)) throw new Error('an items set is {name, items: [{id, kind, title, text, route, category}]}');
  if (!s.items.length || s.items.length > MAX_CASES) throw new Error(`an items set has 1 to ${MAX_CASES} items`);
  const ids = new Set<string>();
  for (const [i, x] of s.items.entries()) {
    const at = `item ${i + 1}`;
    if (!x || !text(x.id, 80) || !text(x.kind, 20) || typeof x.title !== 'string' || !text(x.text, 20000)) throw new Error(`${at}: id, kind, title and text are required`);
    if (ids.has(x.id)) throw new Error(`${at}: id ${x.id} is used twice`);
    if (x.kind === 'link') throw new Error(`${at}: a link is stored as kind page: give "kind": "page", "link": true`);
    ids.add(x.id);
    const routes = Array.isArray(x.route) ? x.route : [x.route];
    if (!x.link && (!routes.length || !routes.every((r: unknown) => ROUTES.includes(r as string)))) throw new Error(`${at}: route is ${ROUTES.join(', ')} or a list of them`);
    const cats = Array.isArray(x.category) ? x.category : [x.category];
    if (!cats.length || !cats.every((c: unknown) => text(c, 40))) throw new Error(`${at}: category is a name or a list of accepted names`);
  }
  return { name: s.name, items: s.items };
}

/** A search set: a name and [{q, expect: [source keys]}] (the input `golden` took before, under `queries`). */
export function querySet(v: unknown): GoldenQuerySet {
  const s = v as any;
  const queries = Array.isArray(s) ? s : s?.queries;
  const name = Array.isArray(s) ? 'search' : s?.name;
  if (!text(name, 80) || !Array.isArray(queries) || !queries.length || queries.length > MAX_CASES
    || !queries.every((g: any) => g && text(g.q, 2000) && Array.isArray(g.expect) && g.expect.every((k: unknown) => text(k, 2000))))
    throw new Error(`a search set is {name, queries: [{q, expect: [source keys]}]}, 1 to ${MAX_CASES} queries`);
  return { name, queries };
}

// ---- items: route and category through the triage call ----

export interface TriageDoor {
  /** One triage call on a payload, nothing stored; its cost is recorded as usage by the door. A failed call may
   *  carry what it still cost as the error's `cost`. */
  call(payload: ReturnType<typeof triagePayload>): Promise<{ result: any; cost: number }>;
  triageModel: string; maxModelChars: number; unclearBelow: number;
}

interface ItemOutcome { id: string; route?: { expected: string[]; actual: string; label: string }; category?: { expected: string[]; actual: string | null } }

/** The scores of the item outcomes so far, and every miss (ids and labels: the set is made up, nothing private). */
export function scoreItems(set: GoldenItemSet, outcomes: ItemOutcome[], missingCategories: string[]) {
  const routed = outcomes.filter(o => o.route);
  const routeMisses = routed.filter(o => !o.route!.expected.includes(o.route!.actual));
  const catd = outcomes.filter(o => o.category);
  const catMisses = catd.filter(o => !o.category!.actual || !o.category!.expected.includes(o.category!.actual));
  const links = set.items.filter(i => i.link).length;
  const scores = {
    route: { correct: ratio(routed.length - routeMisses.length, routed.length), cases: routed.length, unclear: routeMisses.filter(o => o.route!.actual === 'unclear').length,
      threshold: NO_THRESHOLD, note: links ? `${links} link items are scored for category only (triage sets no route on a link)` : undefined },
    category: { correct: ratio(catd.length - catMisses.length, catd.length), cases: catd.length, threshold: NO_THRESHOLD,
      ...(missingCategories.length ? { left_out: `not in the installed categories: ${missingCategories.join(', ')}; their items are left out of this score` } : {}) },
  };
  const misses = [
    ...routeMisses.map(o => ({ id: o.id, score: 'route', expected: o.route!.expected, actual: o.route!.actual, label: o.route!.label })),
    ...catMisses.map(o => ({ id: o.id, score: 'category', expected: o.category!.expected, actual: o.category!.actual })),
  ];
  return { scores, misses };
}

export function itemsEstimate(set: GoldenItemSet) {
  const calls = set.items.length;
  return { calls, estimate_usd: Number((calls * (ESTIMATE_USD.triage ?? 0.002)).toFixed(6)) };
}

/**
 * Score an items set through the triage door, GOLDEN_PARALLEL calls at a time, checking the daily limit before
 * each call. Writes the result to the run as it goes; ends complete, or incomplete when the limit is reached or a
 * call fails (a failed call is an error, never a miss).
 */
/** Returns null when `signal` stopped it (a shutdown): then nothing more is written, and the next start marks the run interrupted. */
export async function runItems(store: Store, run: number, set: GoldenItemSet, door: TriageDoor, leftUsd: () => Promise<number>, signal?: AbortSignal): Promise<GoldenRun | null> {
  const installed = await loadCategories(store);
  const known = new Set(Object.keys(installed));
  const missing = [...new Set(set.items.flatMap(i => [i.category!].flat()).filter(c => !known.has(c)))].sort();
  const perCall = ESTIMATE_USD.triage ?? 0.002;
  const outcomes: ItemOutcome[] = [];
  let cost = 0, stop: string | null = null, next = 0, inFlight = 0;
  const save = async () => { if (signal?.aborted) return; const { scores, misses } = scoreItems(set, outcomes, missing); await store.golden.progress(run, scores, misses, Number(cost.toFixed(6))); };
  const worker = async () => {
    while (!stop && !signal?.aborted && next < set.items.length) {
      const it = set.items[next++];
      // the calls still going are not in the record yet: count them against what is left, so two never pass the limit together
      const others = inFlight++;     // counted before the await, so the other worker sees this call too
      const left = await leftUsd();
      if (stop || signal?.aborted) { inFlight--; break; }
      if (left - others * perCall < perCall) { inFlight--; stop = 'the daily limit is reached'; break; }
      let r;
      try { r = await door.call(triagePayload({ kind: it.kind, author: it.author ?? '', title: it.title, body: it.text }, { maxModelChars: door.maxModelChars, triageModel: door.triageModel }, installed)); }
      catch (e) { cost += Number((e as { cost?: unknown })?.cost ?? 0); stop = `a triage call failed (item ${it.id}): ${String((e as Error).message).slice(0, 160)}`; break; }
      finally { inFlight--; }
      cost += Number(r.cost ?? 0);
      let d;
      try { d = triageDecision(r.result, DEFAULT_LABELS.route, installed, door.unclearBelow); }
      catch (e) { stop = `a triage answer was refused (item ${it.id}): ${String((e as Error).message).slice(0, 160)}`; break; }
      const accepted = [it.category!].flat().filter(c => known.has(c));
      outcomes.push({ id: it.id,
        ...(!it.link ? { route: { expected: [it.route!].flat(), actual: d.route, label: d.label } } : {}),
        ...(accepted.length ? { category: { expected: accepted, actual: d.category } } : {}) });
      await save();
    }
  };
  await Promise.all(Array.from({ length: Math.min(GOLDEN_PARALLEL, set.items.length) }, worker));
  if (signal?.aborted) return null;
  await save();
  await store.golden.finish(run, stop ? 'incomplete' : 'complete', stop);
  return (await store.golden.get(run))!;
}

// ---- search: recall@10 and MRR, positions only ----

export function searchEstimate(set: GoldenQuerySet) {
  // a query with no expected key is not scored and costs nothing: it makes no call
  const calls = set.queries.filter(g => g.expect.length).length;
  return { calls, estimate_usd: Number((calls * (ESTIMATE_USD.embed_query ?? 0.0001)).toFixed(6)) };
}

/**
 * Score a search set as the asking principal. A query whose vector could not be made (no embedder, the daily
 * limit, a failed call) ran on words only: its position is listed, as such a score is not comparable.
 */
export interface PerQueryRow {
  position: number; rank: number | null;
  above?: { id: number; kind: string; source: string; created: string }[];
}

export async function runSearch(store: Store, p: Principal, set: GoldenQuerySet, embed: EmbedQuery | null | undefined, leftUsd?: () => Promise<number>, w: SearchWeights = DEFAULT_WEIGHTS, opts?: { perQuery?: boolean }) {
  let recall = 0, mrr = 0, stop: string | null = null, ran = 0;
  const perCall = ESTIMATE_USD.embed_query ?? 0.0001;
  const misses: { position: number; found: number; of: number }[] = [];
  const wordsOnly: number[] = [];
  const unscored: number[] = [];
  const perQuery: PerQueryRow[] = [];
  let model: string | null = null;
  for (const [i, g] of set.queries.entries()) {
    // nothing expected, nothing to score: named by its position, no call made (it would count as a free hit)
    if (!g.expect.length) { unscored.push(i + 1); continue; }
    // the daily limit is checked before each query: past it a query would run on words only, so the run stops
    if (embed && leftUsd && (await leftUsd()) < perCall) { stop = 'the daily limit is reached'; break; }
    await yieldTurn();
    ran++;
    let vector = false;
    const wrapped: EmbedQuery | null = embed ? async (q, who) => { const v = await embed(q, who); if (v) { vector = true; model = v.model; } return v; } : null;
    const hits = await search(store, p, g.q, { limit: 10, ignoreVotes: true }, wrapped, w);
    if (!vector) wordsOnly.push(i + 1);
    const keys: string[] = [];
    for (const h of hits) keys.push((await store.items.internal(h.id))!.source_key);
    const found = g.expect.filter(k => keys.includes(k)).length;
    recall += found / g.expect.length;
    const first = keys.findIndex(k => g.expect.includes(k));
    mrr += first >= 0 ? 1 / (first + 1) : 0;
    if (found < g.expect.length) misses.push({ position: i + 1, found, of: g.expect.length });
    if (opts?.perQuery) {
      const rank = first >= 0 ? first + 1 : null;
      const row: PerQueryRow = { position: i + 1, rank };
      if (rank !== null && rank > 1) {
        row.above = [];
        for (let j = 0; j < first; j++) {
          const item = await store.items.internal(hits[j].id);
          if (item) row.above.push({ id: hits[j].id, kind: item.kind, source: item.source, created: new Date(item.created_at).toISOString().slice(0, 10) });
        }
      }
      perQuery.push(row);
    }
  }
  const round = (x: number) => Math.round((x / ran) * 1000) / 1000;
  const recallAt10 = ran ? round(recall) : null, mrrV = ran ? round(mrr) : null;
  const notes = [
    ...(wordsOnly.length ? [`${wordsOnly.length} of ${ran} queries ran on words only (no query vector): this score is not comparable with a full one`] : []),
    ...(unscored.length ? [`${unscored.length} queries expect nothing and are not scored (positions ${unscored.join(', ')})`] : []),
  ];
  const scores = {
    queries: ran, recallAt10, mrr: mrrV, words_only: wordsOnly, unscored,
    ...(notes.length ? { note: notes.join('; ') } : {}),
    threshold: SEARCH_THRESHOLDS,
    pass: !stop && !wordsOnly.length && recallAt10 !== null && mrrV !== null ? recallAt10 >= SEARCH_THRESHOLDS.recallAt10 && mrrV >= SEARCH_THRESHOLDS.mrr : null,
  };
  return { scores, misses, model, stop, ...(perQuery.length ? { per_query: perQuery } : {}) };
}

export const searchWeights = (w: SearchWeights = DEFAULT_WEIGHTS) => ({ ...w });

/** M44: digest weights a sweep may try (0 = the body alone); at most 8, each 0..5. */
export function sweepWeights(v: unknown): number[] {
  const list = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(x => String(x).trim()).filter(Boolean).map(Number);
  if (!list.length || list.length > 8 || list.some(x => !Number.isFinite(x) || x < 0 || x > 5)) throw new Error('digest_weights: 1 to 8 numbers from 0 to 5, e.g. 0,1,1.2,1.5');
  return [...new Set(list)];
}

/**
 * M47: keyword weights a sweep may try: `a:b:d` (each 0..1) or 0 (the keyword half as before M47); at most 12.
 * M47 tune: named keys after it, `/or=x` (the OR fallback's least share of words), `/rrf=x` (the keyword list's RRF
 * share) and `/ab` (only title and summary hits count); `a:b:d:or` is the same as `a:b:d/or=x`.
 */
export function sweepKeyword(v: unknown): KeywordWeights[] {
  const bad = () => new Error('kw_weights: 1 to 12 entries, each 0 or a:b:d (0 to 1 each), with /or=x, /strict, /orvec=x, /orcap=x, /rrf=x, /ab, /exact, /tail=x, /tie after it, e.g. 0,1:0.4:0.1/exact/tail=0.25,1:0.4:0.1/or=0.25/strict/orvec=0.5/tie');
  const list = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(x => String(x).trim()).filter(Boolean);
  if (!list.length || list.length > 12) throw bad();
  const unit = (s: string) => { const n = Number(s); if (s.trim() === '' || !Number.isFinite(n) || n < 0 || n > 1) throw bad(); return n; };
  const out = list.map(x => {
    const [head, ...keys] = x.split('/').map(y => y.trim());
    let k: KeywordWeights;
    if (head !== '' && Number(head) === 0 && !head.includes(':')) k = { ...OLD_KEYWORD };
    else {
      const n = head.split(':');
      if (n.length !== 3 && n.length !== 4) throw bad();
      k = { a: unit(n[0]), b: unit(n[1]), d: unit(n[2]), ...(n[3] !== undefined && unit(n[3]) ? { or: unit(n[3]) } : {}) };
    }
    for (const key of keys) {
      const [name, val] = key.split('=');
      if (name === 'ab' && (val === undefined || val === '1')) k.ab = true;
      else if (name === 'or' && val !== undefined) { const n = unit(val); if (n) k.or = n; else delete k.or; }
      else if (name === 'rrf' && val !== undefined) { const n = unit(val); if (n !== 1) k.rrf = n; }
      else if (name === 'tail' && val !== undefined) { const n = unit(val); if (n !== 1) k.tail = n; }
      else if ((name === 'orvec' || name === 'orcap') && val !== undefined) { const n = unit(val); if (n) k[name] = n; else delete k[name]; }
      else if ((name === 'exact' || name === 'strict' || name === 'tie') && (val === undefined || val === '1')) k[name] = true;
      else throw bad();
    }
    return k;
  });
  return [...new Map(out.map(k => [keywordLabel(k), k])).values()];
}
/** M47: a keyword weight as the sweep table shows it (the tune's keys after it, only when not at their defaults). */
export const keywordLabel = (k: KeywordWeights) =>
  (keywordForms(k) ? `${k.a}:${k.b}:${k.d}` : 'old')
  + (keywordForms(k) && k.or ? `/or=${k.or}` : '') + (keywordForms(k) && k.or && k.strict ? '/strict' : '')
  + (keywordForms(k) && k.or && k.orvec ? `/orvec=${k.orvec}` : '') + (keywordForms(k) && k.or && k.orcap ? `/orcap=${k.orcap}` : '')
  + (k.rrf !== undefined && k.rrf !== 1 ? `/rrf=${k.rrf}` : '') + (keywordForms(k) && k.ab ? '/ab' : '')
  + (keywordForms(k) && k.exact ? '/exact' : '') + (keywordForms(k) && k.exact && k.tail !== undefined && k.tail !== 1 ? `/tail=${k.tail}` : '')
  + (k.tie ? '/tie' : '');

export interface ExplainRow {
  position: number; old_rank: number | null; new_rank: number | null; kw_hits: [number, number];
  expected?: { old: HitWhy | null; new: HitWhy | null };
  above?: { id: number; old_rank: number | null; why: HitWhy }[];
}

/**
 * M47 tune, `golden search --explain`: every query at the configured weights (old) and at `alt` (new), each embedded
 * once: the first expected item's rank in each and, where it moved, why: its own and every item now above it with
 * each half's rank and RRF share. Item ids and positions only (the queries and pages stay in the owner's file).
 */
export async function runExplain(store: Store, p: Principal, set: GoldenQuerySet, embed: EmbedQuery | null | undefined,
  leftUsd: (() => Promise<number>) | undefined, base: SearchWeights, alt: SearchWeights) {
  const cache = new Map<string, Awaited<ReturnType<EmbedQuery>>>();
  let model: string | null = null;
  const cached: EmbedQuery | null = embed ? async (q, who, onReason) => {
    if (cache.has(q)) return cache.get(q)!;
    const v = await embed(q, who, onReason);
    if (v) { cache.set(q, v); model = v.model; }
    return v;
  } : null;
  const perCall = ESTIMATE_USD.embed_query ?? 0.0001;
  const rows: ExplainRow[] = [];
  let stop: string | null = null, mrrOld = 0, mrrNew = 0, ran = 0;
  const kwOf = (w: SearchWeights) => w.kwWeights ?? store.items.keyword;
  for (const [i, g] of set.queries.entries()) {
    if (!g.expect.length) continue;
    if (embed && leftUsd && (await leftUsd()) < perCall) { stop = 'the daily limit is reached'; break; }
    ran++;
    const o = { limit: 10, ignoreVotes: true, explain: true };
    await yieldTurn();
    const ra = await searchWithReason(store, p, g.q, o, cached, base), a = ra.hits;
    await yieldTurn();
    const rb = await searchWithReason(store, p, g.q, o, cached, alt), b = rb.hits;
    const keyOf = async (id: number) => (await store.items.internal(id))!.source_key;
    const first = async (hits: typeof a) => { for (const [j, h] of hits.entries()) if (g.expect.includes(await keyOf(h.id))) return j; return -1; };
    const ia = await first(a), ib = await first(b);
    mrrOld += ia >= 0 ? 1 / (ia + 1) : 0;
    mrrNew += ib >= 0 ? 1 / (ib + 1) : 0;
    await yieldTurn();
    // the keyword list as the search used it: without the OR fallback when orvec skipped it there
    const used = (w: SearchWeights, skipped?: boolean) => skipped ? { ...kwOf(w), or: 0 } : kwOf(w);
    const kwHits = [(await store.items.searchText(p, g.q, { limit: 200 }, used(base, ra.or_skipped), { snippets: false })).length, (await store.items.searchText(p, g.q, { limit: 200 }, used(alt, rb.or_skipped), { snippets: false })).length] as [number, number];
    const row: ExplainRow = { position: i + 1, old_rank: ia >= 0 ? ia + 1 : null, new_rank: ib >= 0 ? ib + 1 : null, kw_hits: kwHits };
    if (ia !== ib) {
      row.expected = { old: ia >= 0 ? a[ia].why ?? null : null, new: ib >= 0 ? b[ib].why ?? null : null };
      row.above = b.slice(0, ib >= 0 ? ib : b.length).map(h => {
        const j = a.findIndex(x => x.id === h.id);
        return { id: h.id, old_rank: j >= 0 ? j + 1 : null, why: h.why! };
      });
    }
    rows.push(row);
  }
  const round = (x: number) => ran ? Math.round((x / ran) * 1000) / 1000 : null;
  return { rows, mrr: { old: round(mrrOld), new: round(mrrNew) }, model, stop };
}

/**
 * M44: the set scored once per digest weight, each query embedded once (its vector reused for every weight), so a
 * sweep costs what one run costs. `main` is the run at `base` (the configured weight); `sweep` one row per weight.
 * Run as the owner it measures the owner's digest (with IDEA names); `viewer`, if given, scores each weight again as
 * a non-owner (every viewer's digest), from the same vectors.
 */
export async function runSearchSweep(store: Store, p: Principal, set: GoldenQuerySet, embed: EmbedQuery | null | undefined,
  leftUsd: (() => Promise<number>) | undefined, base: SearchWeights, weights: number[], viewer?: Principal, keywords?: KeywordWeights[]) {
  const cache = new Map<string, Awaited<ReturnType<EmbedQuery>>>();
  const cached: EmbedQuery | null = embed ? async (q, who, onReason) => {
    if (cache.has(q)) return cache.get(q)!;
    const v = await embed(q, who, onReason);
    if (v) cache.set(q, v);
    return v;
  } : null;
  const main = await runSearch(store, p, set, cached, leftUsd, base);
  const sweep: { digest_weight: number; keyword?: string; recallAt10: number | null; mrr: number | null; pass: boolean | null; words_only: number; viewer?: { recallAt10: number | null; mrr: number | null } }[] = [];
  // M47: crossed with the keyword weights when given (each query is still embedded once)
  for (const dw of weights) for (const kw of keywords?.length ? keywords : [undefined]) {
    const w = { ...base, digestWeight: dw, ...(kw ? { kwWeights: kw } : {}) };
    const r = dw === base.digestWeight && !kw ? main : await runSearch(store, p, set, cached, undefined, w);
    const v = viewer ? await runSearch(store, viewer, set, cached, undefined, w) : null;
    sweep.push({ digest_weight: dw, ...(kw ? { keyword: keywordLabel(kw) } : {}), recallAt10: r.scores.recallAt10, mrr: r.scores.mrr, pass: r.scores.pass, words_only: r.scores.words_only.length,
      ...(v ? { viewer: { recallAt10: v.scores.recallAt10, mrr: v.scores.mrr } } : {}) });
  }
  return { ...main, sweep };
}
export const triageInstruction = () => instrId(TRIAGE);
export const setHash = hashOf;
export type { GoldenKind };
