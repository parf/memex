// Search (Search.md): full text always; hybrid when a query vector is available: keyword and vector
// lists merged by reciprocal rank fusion, then the stored signals applied (H44). The visibility
// filter is inside both queries. Search returns evidence, not a written answer (H15).
import { searchRelevance } from '../enrichment/enrichers.js';
import { listOf, type CatEntry } from '../core/catlist.js';
import type { Principal } from '../core/model.js';
import { BUILTIN_SOURCE_TITLES } from '../core/sources.js';
import type { Store } from '../storage/db.js';
import type { ListOptions, ItemRow, KeywordWeights } from '../storage/items.js';
import { isDemoted, type Tally, type VoteValue } from '../storage/votes.js';
import { bodySnippet } from '../models/guard.js';

export interface QueryVector { model: string; vector: number[] }
export type WordsOnlyReason = 'daily budget used up' | 'the model call failed' | 'no embedder';
/** A query vector; `principal` names who searched, so its cost is shown per principal (D57). */
export type EmbedQuery = (q: string, principal?: string, onWordsOnly?: (reason: WordsOnlyReason) => void) => Promise<QueryVector | null>;

/**
 * `digestWeight` (M44): how much an item's digest counts beside its body; 0 reads the body alone, as before M44.
 * `kwWeights` (M47): the keyword half's field weights; absent, the store's (the settings'); all 0 = as before M47.
 */
export interface SearchWeights { rrfK: number; keyword: number; vector: number; importance: number; nearCopyPenalty: number; maxVectorDistance: number; digestWeight: number; kwWeights?: KeywordWeights; noOwnerDigest?: boolean }
export const DEFAULT_WEIGHTS: SearchWeights = { rrfK: 60, keyword: 1, vector: 1, importance: 0.004, nearCopyPenalty: 0.01, maxVectorDistance: 0.75, digestWeight: 0 };
/** The weights with the configured digest weight. */
export const weightsWith = (digestWeight = 0): SearchWeights => ({ ...DEFAULT_WEIGHTS, digestWeight: Math.max(0, digestWeight) });

/**
 * Votes in the rank (M29): each net effective upvote (ups minus downs, a star counting as its
 * person's up) adds `searchWeight` to a search score, about one importance point, and `importance`
 * to the "important" feed's score; at most `cap` of them count. An item with more downs than ups is
 * demoted: it comes after every item that is not, in search and in every feed order, but is found.
 */
export const VOTES = { searchWeight: 0.004, importance: 1, cap: 3 } as const;
const voteBonus = (t: Tally | undefined) => Math.min(Math.max((t?.up ?? 0) - (t?.down ?? 0), 0), VOTES.cap);

/**
 * M34 HN-style gravity score for the "Important" order:
 *   (points - demote) / (age_hours + 2)^1.8
 * where `points` = 1 + effective upvotes (explicit upvotes + reader stars without an explicit vote),
 * `demote` = explicit downvotes, and `age_hours` is quantised to whole minutes for deterministic reads.
 */
export function hnScore(createdAt: string, tally?: Pick<Tally, 'up' | 'down'>, nowMs = Date.now()): number {
  const ts = Date.parse(createdAt);
  const ageMin = Number.isFinite(ts) ? Math.floor(Math.max(0, nowMs - ts) / 60_000) : 0;
  const ageHours = ageMin / 60;
  const points = 1 + (tally?.up ?? 0);
  const demote = tally?.down ?? 0;
  return Math.round(((points - demote) / Math.pow(ageHours + 2, 1.8)) * 1e6) / 1e6;
}

/** M47 tune: why a hit ranks where it does (golden --explain): each half's rank and its RRF share, the stored signals. */
export interface HitWhy { kw: { rank: number; ts_rank: number; share?: number; ab?: boolean; counted?: boolean; exact?: boolean } | null; vec: { rank: number; distance: number } | null; rrf_kw: number; rrf_vec: number; signals: number; capped?: boolean }
export interface Hit {
  why?: HitWhy;
  id: number; kind: string; title: string; ai_title?: string | null; title_by_person?: boolean; url: string | null; source: string; source_title?: string | null; created_at: string;
  snippet: string; score: number; via: string[]; summary?: string | null; category?: string | null; categories?: CatEntry[];
  tags?: string[]; citations_count?: number;
  research_status?: { state: string; reason?: string | null };
  read?: boolean; starred?: boolean; archived?: boolean; held?: boolean;
  vote?: VoteValue | null;
  votes?: { up: number; down: number; mine: VoteValue | null }; demoted?: boolean;
}

const ex = (r: ItemRow) => (r.extra ?? {}) as Record<string, any>;

async function sourceTitleMap(store: Store): Promise<Map<string, string>> {
  const m = new Map<string, string>(Object.entries(BUILTIN_SOURCE_TITLES));
  for (const s of await store.sources.list()) {
    const t = typeof s.settings?.title === 'string' ? s.settings.title.trim() : '';
    if (t) m.set(s.name, t);
  }
  return m;
}

function researchStatusOf(
  r: ItemRow,
  job?: { state: string; wait_reason: string | null; error: string | null },
): { state: string; reason?: string | null } | undefined {
  if (job && (job.state === 'ready' || job.state === 'running' || job.state === 'waiting' || job.state === 'held' || job.state === 'failed')) {
    const reason = job.wait_reason || (job.error ? job.error.slice(0, 140) : null);
    return { state: job.state, ...(reason ? { reason } : {}) };
  }
  const er = ex(r).research as Record<string, any> | undefined;
  const st = typeof er?.state === 'string' ? er.state : '';
  if (st === 'queued' || st === 'waiting' || st === 'suggested' || st === 'failed' || st === 'not-allowed') {
    const reason = typeof er?.reason === 'string' && er.reason ? er.reason.slice(0, 140) : null;
    return { state: st, ...(reason ? { reason } : {}) };
  }
  return undefined;
}

function toHit(
  r: ItemRow, snippet: string, score: number, via: string[],
  state?: { read: boolean; starred: boolean }, tally?: Tally | null, sourceTitles?: Map<string, string>,
  researchJob?: { state: string; wait_reason: string | null; error: string | null },
): Hit {
  const extra = ex(r);
  const e = extra.enrich ?? {};
  const titleByPerson = Boolean(extra.title_by_person || extra.link?.title);
  const tags: string[] = Array.isArray(e.summarize?.tags) ? e.summarize.tags.filter((t: unknown): t is string => typeof t === 'string' && t.length > 0) : [];
  const citationsCount = r.kind === 'report' && Array.isArray(extra.citations) ? extra.citations.length : undefined;
  const sourceTitle = sourceTitles?.get(r.source);
  const researchStatus = researchStatusOf(r, researchJob);
  return {
    id: r.id, kind: r.kind, title: r.title, ai_title: e.summarize?.title ?? null, ...(titleByPerson ? { title_by_person: true } : {}), url: r.url, source: r.source,
    ...(sourceTitle ? { source_title: sourceTitle } : {}),
    created_at: r.created_at, snippet, score, via, summary: e.summarize?.summary || null, category: e.categorize?.category ?? null, categories: listOf(e.categorize),
    ...(tags.length ? { tags } : {}),
    ...(citationsCount !== undefined ? { citations_count: citationsCount } : {}),
    ...(researchStatus ? { research_status: researchStatus } : {}),
    read: state?.read ?? false, starred: state?.starred ?? false,
    ...(r.held ? { held: true } : {}),
    ...(r.archived_at ? { archived: true } : {}),
    ...(r.noindex ? { noindex: r.noindex } : {}),   // M43
    ...(tally !== null ? { vote: tally?.mine ?? null, votes: { up: tally?.up ?? 0, down: tally?.down ?? 0, mine: tally?.mine ?? null }, demoted: isDemoted(tally) } : {}),
  };
}

/** Demoted hits after the others, then by score, then newest. */
const byRank = (a: Hit, b: Hit) => Number(a.demoted ?? false) - Number(b.demoted ?? false) || b.score - a.score || b.id - a.id;
/** M47 tune 2: equal scores go to the item in both lists, then to the vector's, before the newer id. */
const byRankTie = (a: Hit, b: Hit) => Number(a.demoted ?? false) - Number(b.demoted ?? false) || b.score - a.score
  || b.via.length - a.via.length || Number(b.via.includes('vector')) - Number(a.via.includes('vector')) || b.id - a.id;

export interface HiddenCounts { downvoted: number; archived: number }
export interface SearchOptions extends ListOptions {
  order?: 'relevant' | 'newest' | 'important';
  includeDownvoted?: boolean;
  includeAll?: boolean;
  ignoreVotes?: boolean;
  /** M47 tune: each hit carries `why` (golden --explain). */
  explain?: boolean;
}
/** or_skipped (with explain, M47 round 3): orvec found the vector's best confident, so the OR fallback did not run. */
export interface SearchAnswer { hits: Hit[]; hidden: HiddenCounts; words_only?: WordsOnlyReason; or_skipped?: boolean }

/** Format hidden search counts into one quiet line (e.g. "2 downvoted · 2 archived"); empty when both are 0. */
export function formatHiddenLine(hidden?: Partial<HiddenCounts> | null): string {
  if (!hidden) return '';
  const parts: string[] = [];
  if (hidden.downvoted && hidden.downvoted > 0) parts.push(`${hidden.downvoted} downvoted`);
  if (hidden.archived && hidden.archived > 0) parts.push(`${hidden.archived} archived`);
  return parts.join(' · ');
}

export async function searchWithReason(
  store: Store, p: Principal, q: string, o: SearchOptions = {},
  embed?: EmbedQuery | null, w: SearchWeights = DEFAULT_WEIGHTS,
): Promise<SearchAnswer> {
  const limit = Math.min(o.limit ?? 20, 100);
  const offset = o.offset ?? 0;
  const canSeeArchived = p.role === 'admin';
  const showArchived = canSeeArchived && Boolean(o.includeArchived || o.includeAll);
  const showDownvoted = Boolean(o.includeDownvoted || o.includeAll || o.ignoreVotes);
  const poolLimit = Math.min((offset + limit) * 3, 500);
  // Query archived items too (strictly inside visibleSql) when the viewer may see them so hidden.archived is exact.
  const pool = { ...o, includeArchived: !o.ignoreVotes && canSeeArchived, limit: poolLimit, offset: 0 };
  let kwW = w.kwWeights ?? store.items.keyword;
  // the vector list first (M47 round 3: how sure the vector's best is decides whether the OR fallback runs)
  let vec: { id: number; distance: number; chunk: string }[] = [];
  let wordsOnly: WordsOnlyReason | undefined;
  if (!embed) {
    wordsOnly = 'no embedder';
  } else {
    let reported: WordsOnlyReason | undefined;
    const qv = await embed(q, undefined, r => { reported = r; }).catch(() => null);
    if (qv) {
      vec = (await store.vectors.search(p, qv.model, qv.vector, pool, poolLimit, w.digestWeight ?? 0, w.noOwnerDigest)).filter(v => v.distance <= w.maxVectorDistance);
    } else {
      wordsOnly = reported ?? 'the model call failed';
    }
  }
  // M47 round 3, orvec: a confident vector answer (its best at most orvec away) needs no OR fallback beside it
  const sure = (x: number | undefined) => Number.isFinite(x) && x! > 0 && vec.length > 0 && vec[0].distance <= x!;
  const orSkipped = (kwW.or ?? 0) > 0 && sure(kwW.orvec);
  if (orSkipped) kwW = { ...kwW, or: 0 };
  const kw = await store.items.searchText(p, q, pool, kwW);
  // M47 tune: the keyword list's RRF share (rrf) and, with ab, only hits in the title, AI title, summary or tags count
  const kwShare = w.keyword * (Number.isFinite(kwW.rrf) ? Math.min(Math.max(kwW.rrf!, 0), 1) : 1);
  const scores = new Map<number, { score: number; via: string[]; snippet: string; why: HitWhy }>();
  // a hit's rank is its place in the whole keyword list (an uncounted ab hit keeps its place: none moves up into it);
  // the tail (hits the exact words did not find) counts at its share; an OR-fallback hit at the share of words it has
  const tail = Number.isFinite(kwW.tail) ? Math.min(Math.max(kwW.tail!, 0), 1) : 1;
  kw.forEach((r, i) => {
    const counts = !(kwW.ab && r.ab === false);
    const part = (r.exact === false ? tail : 1) * (r.share !== undefined ? r.share : 1);
    const rrf = counts ? (kwShare * part) / (w.rrfK + i + 1) : 0;
    if (rrf === 0 && (kwW.ab || part === 0)) return;   // it adds nothing: not a keyword hit at all (the vector half may still find it)
    scores.set(r.id, { score: rrf, via: ['keyword'], snippet: r.snippet,
      why: { kw: { rank: i + 1, ts_rank: r.score, ...(r.share !== undefined ? { share: r.share } : {}), ...(r.ab !== undefined ? { ab: r.ab, counted: counts } : {}), ...(r.exact !== undefined ? { exact: r.exact } : {}) }, vec: null, rrf_kw: rrf, rrf_vec: 0, signals: 0 } });
  });
  vec.forEach((v, i) => {
    const rrf = w.vector / (w.rrfK + i + 1);
    const cur = scores.get(v.id) ?? { score: 0, via: [], snippet: v.chunk.slice(0, 240), why: { kw: null, vec: null, rrf_kw: 0, rrf_vec: 0, signals: 0 } };
    cur.score += rrf;
    cur.via.push('vector');
    cur.why.vec = { rank: i + 1, distance: v.distance };
    cur.why.rrf_vec = rrf;
    scores.set(v.id, cur);
  });
  // rows for vector-only hits come through the read function (already filtered)
  const rows = new Map<number, ItemRow>(kw.map(r => [r.id, r]));
  for (const id of scores.keys()) if (!rows.has(id)) { const r = await store.items.get(p, id); if (r) rows.set(id, r); else scores.delete(id); }
  const ids = [...scores.keys()];
  const [states, tallies, sourceTitles, rJobs] = await Promise.all([
    o.ignoreVotes ? Promise.resolve(new Map<number, { read: boolean; starred: boolean }>()) : store.items.userStates(p.user, ids),
    o.ignoreVotes ? Promise.resolve(new Map<number, Tally>()) : store.votes.tallies(p.user, ids),
    sourceTitleMap(store),
    store.jobs.researchForItems(ids),
  ]);
  let hiddenDownvoted = 0;
  let hiddenArchived = 0;
  const hits: Hit[] = [];
  for (const [id, s] of scores) {
    const r = rows.get(id)!;
    const isArchived = Boolean(r.archived_at);
    const tally = o.ignoreVotes ? undefined : tallies.get(id);
    const isViewerDownvoted = !o.ignoreVotes && tally?.mine === 'down';
    if (isArchived && !showArchived) { hiddenArchived++; continue; }
    if (isViewerDownvoted && !showDownvoted) { hiddenDownvoted++; continue; }
    const e = ex(r).enrich ?? {};
    // relevance from the item as it is now (demotions only), never the stored importance with its bonuses
    const relevance = searchRelevance({ trusted: r.trust === 'trusted', nearCopy: Boolean(e.dedup?.near_copy_of), ignored: r.route === 'ignore' });
    let score = s.score + w.importance * relevance + (o.ignoreVotes ? 0 : VOTES.searchWeight * voteBonus(tally));
    if (e.dedup?.near_copy_of) score -= w.nearCopyPenalty; // a duplicate ranks below its original
    if (r.route === 'ignore') score -= w.nearCopyPenalty;
    const hit = toHit(r, s.snippet, Math.round(score * 1e6) / 1e6, s.via, states.get(id), o.ignoreVotes ? null : tally, sourceTitles, rJobs.get(id));
    if (o.explain) hit.why = { ...s.why, signals: Math.round((score - s.score) * 1e6) / 1e6 };
    hits.push(hit);
  }
  // M47 round 3, orcap: with a confident vector best (at most orcap away), no OR-fallback hit ranks above it
  if ((kwW.or ?? 0) > 0 && sure(kwW.orcap)) {
    const top = hits.find(h => h.id === vec[0].id);
    if (top) for (const h of hits) if (kw.find(r => r.id === h.id)?.share !== undefined && h.score >= top.score) {
      h.score = Math.round((top.score - 1e-6) * 1e6) / 1e6;
      if (h.why) h.why.capped = true;
    }
  }
  if (o.order === 'newest') {
    hits.sort((a, b) => Number(a.demoted ?? false) - Number(b.demoted ?? false) || b.id - a.id);
  } else if (o.order === 'important') {
    const nowMs = Date.now();
    const imp = (h: Hit) => hnScore(rows.get(h.id)!.created_at, tallies.get(h.id), nowMs);
    hits.sort((a, b) => Number(a.demoted ?? false) - Number(b.demoted ?? false) || imp(b) - imp(a) || b.id - a.id);
  } else {
    hits.sort(kwW.tie ? byRankTie : byRank);
  }
  return {
    hits: hits.slice(offset, offset + limit),
    hidden: { downvoted: hiddenDownvoted, archived: hiddenArchived },
    ...(wordsOnly ? { words_only: wordsOnly } : {}),
    ...(o.explain && orSkipped ? { or_skipped: true } : {}),
  };
}

export async function search(
  store: Store, p: Principal, q: string, o: SearchOptions = {},
  embed?: EmbedQuery | null, w: SearchWeights = DEFAULT_WEIGHTS,
): Promise<Hit[]> {
  return (await searchWithReason(store, p, q, o, embed, w)).hits;
}

/** The feed: the same filters with no query; newest or most important first (D26). */
export async function feed(store: Store, p: Principal, o: ListOptions & { order?: 'newest' | 'important' } = {}): Promise<Hit[]> {
  const limit = o.limit ?? 30;
  const offset = o.offset ?? 0;
  const summary = (r: ItemRow) => {
    const e = ex(r).enrich?.summarize;
    return (e?.summary || bodySnippet(r.body, e?.title || r.title, 240)).slice(0, 240);
  };
  const importance = (r: ItemRow) => Number(ex(r).enrich?.rank?.importance ?? 1);
  if (o.order === 'important') {
    // the pool comes newest first with demoted items last (storage), then is ranked here by HN gravity score
    const rows = await store.items.list(p, { ...o, offset: 0, limit: Math.min((offset + limit) * 3, 500) });
    const [states, tallies, sourceTitles, rJobs] = await Promise.all([
      store.items.userStates(p.user, rows.map(r => r.id)),
      store.votes.tallies(p.user, rows.map(r => r.id)),
      sourceTitleMap(store),
      store.jobs.researchForItems(rows.map(r => r.id)),
    ]);
    const nowMs = Date.now();
    const hits = rows.map(r => toHit(r, summary(r), hnScore(r.created_at, tallies.get(r.id), nowMs), [], states.get(r.id), tallies.get(r.id), sourceTitles, rJobs.get(r.id)));
    hits.sort(byRank);
    return hits.slice(offset, offset + limit);
  }
  // newest first, demoted items last: ordered in storage, so paging stays correct
  const rows = await store.items.list(p, { ...o, limit, offset });
  const [states, tallies, sourceTitles, rJobs] = await Promise.all([
    store.items.userStates(p.user, rows.map(r => r.id)),
    store.votes.tallies(p.user, rows.map(r => r.id)),
    sourceTitleMap(store),
    store.jobs.researchForItems(rows.map(r => r.id)),
  ]);
  return rows.map(r => toHit(r, summary(r), importance(r), [], states.get(r.id), tallies.get(r.id), sourceTitles, rJobs.get(r.id)));
}

export async function similar(store: Store, p: Principal, id: number, k = 10, digestWeight = 0): Promise<Hit[]> {
  if (!(await store.items.get(p, id))) return [];
  const out: Hit[] = [];
  for (const n of await store.vectors.similar(p, id, k, { digest: digestWeight > 0 })) {
    const r = await store.items.get(p, n.id);
    if (r) {
      const e = ex(r).enrich?.summarize;
      const snip = (e?.summary || bodySnippet(r.body, e?.title || r.title, 240)).slice(0, 240);
      out.push(toHit(r, snip, Math.round((1 - n.distance) * 1e4) / 1e4, ['vector'], undefined, null));
    }
  }
  return out;
}

/** Related items with the same card metadata as feed(), preserving store.vectors.related order and `how`. */
export async function related(store: Store, p: Principal, id: number, k = 10): Promise<(Hit & { how: string })[]> {
  const rels = await store.vectors.related(p, id, k);
  if (!rels.length) return [];
  const fetched = await Promise.all(rels.map(rel => store.items.get(p, rel.id)));
  const pairs = rels
    .map((rel, i) => ({ rel, row: fetched[i] }))
    .filter((x): x is { rel: typeof rels[number]; row: ItemRow } => Boolean(x.row));
  if (!pairs.length) return [];
  const ids = pairs.map(x => x.row.id);
  const [states, tallies, sourceTitles, rJobs] = await Promise.all([
    store.items.userStates(p.user, ids),
    store.votes.tallies(p.user, ids),
    sourceTitleMap(store),
    store.jobs.researchForItems(ids),
  ]);
  return pairs.map(({ rel, row }) => {
    const e = ex(row).enrich?.summarize;
    const snip = (e?.summary || bodySnippet(row.body, e?.title || row.title, 240)).slice(0, 240);
    return {
      ...toHit(row, snip, rel.score, [rel.how], states.get(row.id), tallies.get(row.id), sourceTitles, rJobs.get(row.id)),
      how: rel.how,
    };
  });
}

// the golden set (H49) is scored in core/golden.ts through search() below
