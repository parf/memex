// Search (Search.md): full text always; hybrid when a query vector is available: keyword and vector
// lists merged by reciprocal rank fusion, then the stored signals applied (H44). The visibility
// filter is inside both queries. Search returns evidence, not a written answer (H15).
import type { Principal } from '../core/model.js';
import type { Store } from '../storage/db.js';
import type { ListOptions, ItemRow } from '../storage/items.js';

export interface QueryVector { model: string; vector: number[] }
export type EmbedQuery = (q: string) => Promise<QueryVector | null>;

export interface SearchWeights { rrfK: number; keyword: number; vector: number; importance: number; nearCopyPenalty: number; maxVectorDistance: number }
export const DEFAULT_WEIGHTS: SearchWeights = { rrfK: 60, keyword: 1, vector: 1, importance: 0.004, nearCopyPenalty: 0.01, maxVectorDistance: 0.75 };

export interface Hit {
  id: number; kind: string; title: string; url: string | null; source: string; created_at: string;
  snippet: string; score: number; via: string[]; summary?: string | null; category?: string | null;
  read?: boolean; starred?: boolean;
}

const ex = (r: ItemRow) => (r.extra ?? {}) as Record<string, any>;

function toHit(r: ItemRow, snippet: string, score: number, via: string[], state?: { read: boolean; starred: boolean }): Hit {
  const e = ex(r).enrich ?? {};
  return {
    id: r.id, kind: r.kind, title: e.summarize?.title && r.kind !== 'file' ? `${r.title}` : r.title, url: r.url, source: r.source,
    created_at: r.created_at, snippet, score, via, summary: e.summarize?.summary ?? null, category: e.categorize?.category ?? null,
    read: state?.read ?? false, starred: state?.starred ?? false,
  };
}

export async function search(store: Store, p: Principal, q: string, o: ListOptions = {}, embed?: EmbedQuery | null, w: SearchWeights = DEFAULT_WEIGHTS): Promise<Hit[]> {
  const limit = Math.min(o.limit ?? 20, 100);
  const pool = { ...o, limit: limit * 3, offset: 0 };
  const kw = await store.items.searchText(p, q, pool);
  let vec: { id: number; distance: number; chunk: string }[] = [];
  if (embed) {
    const qv = await embed(q).catch(() => null);
    if (qv) vec = (await store.vectors.search(p, qv.model, qv.vector, pool, limit * 3)).filter(v => v.distance <= w.maxVectorDistance);
  }
  const scores = new Map<number, { score: number; via: string[]; snippet: string }>();
  kw.forEach((r, i) => scores.set(r.id, { score: w.keyword / (w.rrfK + i + 1), via: ['keyword'], snippet: r.snippet }));
  vec.forEach((v, i) => {
    const cur = scores.get(v.id) ?? { score: 0, via: [], snippet: v.chunk.slice(0, 240) };
    cur.score += w.vector / (w.rrfK + i + 1);
    cur.via.push('vector');
    scores.set(v.id, cur);
  });
  // rows for vector-only hits come through the read function (already filtered)
  const rows = new Map<number, ItemRow>(kw.map(r => [r.id, r]));
  for (const id of scores.keys()) if (!rows.has(id)) { const r = await store.items.get(p, id); if (r) rows.set(id, r); else scores.delete(id); }
  const states = await store.items.userStates(p.user, [...scores.keys()]);
  const hits: Hit[] = [];
  for (const [id, s] of scores) {
    const r = rows.get(id)!;
    const e = ex(r).enrich ?? {};
    let score = s.score + w.importance * Number(e.rank?.importance ?? 1);
    if (e.dedup?.near_copy_of) score -= w.nearCopyPenalty; // a duplicate ranks below its original
    if (r.route === 'ignore') score -= w.nearCopyPenalty;
    hits.push(toHit(r, s.snippet, Math.round(score * 1e6) / 1e6, s.via, states.get(id)));
  }
  hits.sort((a, b) => b.score - a.score || b.id - a.id);
  return hits.slice(o.offset ?? 0, (o.offset ?? 0) + limit);
}

/** The feed: the same filters with no query; newest or most important first (D26). */
export async function feed(store: Store, p: Principal, o: ListOptions & { order?: 'newest' | 'important' } = {}): Promise<Hit[]> {
  const limit = o.limit ?? 30;
  const offset = o.offset ?? 0;
  if (o.order === 'important') {
    const rows = await store.items.list(p, { ...o, offset: 0, limit: Math.min((offset + limit) * 3, 500) });
    const states = await store.items.userStates(p.user, rows.map(r => r.id));
    const hits = rows.map(r => toHit(r, (ex(r).enrich?.summarize?.summary ?? r.body ?? '').slice(0, 240), Number(ex(r).enrich?.rank?.importance ?? 1), [], states.get(r.id)));
    hits.sort((a, b) => b.score - a.score || b.id - a.id);
    return hits.slice(offset, offset + limit);
  }
  const rows = await store.items.list(p, { ...o, limit, offset });
  const states = await store.items.userStates(p.user, rows.map(r => r.id));
  return rows.map(r => toHit(r, (ex(r).enrich?.summarize?.summary ?? r.body ?? '').slice(0, 240), Number(ex(r).enrich?.rank?.importance ?? 1), [], states.get(r.id)));
}

export async function similar(store: Store, p: Principal, id: number, k = 10): Promise<Hit[]> {
  if (!(await store.items.get(p, id))) return [];
  const out: Hit[] = [];
  for (const n of await store.vectors.similar(p, id, k)) {
    const r = await store.items.get(p, n.id);
    if (r) out.push(toHit(r, (ex(r).enrich?.summarize?.summary ?? r.body).slice(0, 240), Math.round((1 - n.distance) * 1e4) / 1e4, ['vector']));
  }
  return out;
}

// ---- the golden set (H49): queries with their expected hits, scored on every change ----

export interface GoldenQuery { q: string; expect: string[] }   // expected: source keys (stable across databases)
export interface GoldenScore { queries: number; recallAt10: number; mrr: number; misses: string[] }

export async function scoreGolden(store: Store, p: Principal, set: GoldenQuery[], embed?: EmbedQuery | null): Promise<GoldenScore> {
  let recall = 0, mrr = 0;
  const misses: string[] = [];
  for (const g of set) {
    const hits = await search(store, p, g.q, { limit: 10 }, embed);
    const keys: string[] = [];
    for (const h of hits) keys.push((await store.items.internal(h.id))!.source_key);
    const found = g.expect.filter(k => keys.includes(k)).length;
    recall += g.expect.length ? found / g.expect.length : 1;
    const first = keys.findIndex(k => g.expect.includes(k));
    mrr += first >= 0 ? 1 / (first + 1) : 0;
    if (first < 0) misses.push(g.q);
  }
  const n = set.length || 1;
  return { queries: set.length, recallAt10: Math.round((recall / n) * 1000) / 1000, mrr: Math.round((mrr / n) * 1000) / 1000, misses };
}
