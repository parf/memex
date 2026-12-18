// M31 part A: categorize again. A category-only step (no route, no research, no enrich), runs over a
// scope of eligible items held under an estimate (H24), a ceiling at the confirmed cost, status and stop,
// and renames or merges of categories that keep people's picks. Design: /var/tmp/mx-w1/m31-design.md.
import type { Store } from '../storage/db.js';
import { LOW_WEIGHT, type ScopeSql, type EstimateRow } from '../storage/categories.js';
import type { StepSpec } from '../enrichment/worker.js';
import { categoryList, CAT_UNSCORED, type CatEntry } from './catlist.js';
import { loadCategories, CATEGORIES_META_KEY, formatCategoriesYaml, parseCategoriesYaml } from './categories.js';
import { resolveSourceCategories } from './source-categories.js';
import { CATEGORIZE, ESTIMATE_USD, id as instrId } from '../models/instructions.js';
import { cut } from '../models/guard.js';

export const RECAT_SOURCE = 'recategorize';

/** Estimates are ceilings: "up to 0.0820 USD". */
export const upTo = (usd: number) => `up to ${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)} USD`;

let lock: Promise<unknown> = Promise.resolve();
/** One start at a time in this core: two clicks cannot both hold jobs and double the estimate. */
export function serially<T>(fn: () => Promise<T>): Promise<T> {
  const next = lock.then(fn, fn);
  lock = next.catch(() => undefined);
  return next;
}
/** Top weight below this (and not a person's pick) is "low" (CTO, 2026-12-09); the SQL lives in storage/categories.ts. */
export { LOW_WEIGHT };

export type RecatScope = { kind: 'all' | 'uncategorized' | 'low' } | { kind: 'source'; source: string } | { kind: 'category'; category: string }
  /** the first `limit` items of a feed query, in the feed's order (ids resolved by the API through the feed) */
  | { kind: 'filter'; filter: string; limit: number; ids: number[] };

export function scopeOf(text: string): RecatScope {
  const f = /^filter: (.*), (\d+) items$/.exec(text);
  if (f) return { kind: 'filter', filter: f[1] === '(none)' ? '' : f[1], limit: Number(f[2]), ids: [] };   // ids are not kept: status shows no breakdown
  if (text.startsWith('source:')) return { kind: 'source', source: text.slice(7) };
  if (text.startsWith('category:')) return { kind: 'category', category: text.slice(9) };
  return { kind: (['uncategorized', 'low'].includes(text) ? text : 'all') as 'all' | 'uncategorized' | 'low' };
}

export const scopeText = (s: RecatScope) => s.kind === 'source' ? `source:${s.source}` : s.kind === 'category' ? `category:${s.category}`
  : s.kind === 'filter' ? `filter: ${s.filter.slice(0, 300) || '(none)'}, ${s.limit} items` : s.kind;

/** A run's ceiling is at least this, so a tiny run does not stop on the noise of one call's cost. */
export const MIN_CEILING_USD = 0.01;
/**
 * A run's cost: n items at the estimate per item, never below MIN_CEILING_USD. One number for the stored
 * estimate, its "up to" label, the one-click check and the spend ceiling: what is shown is what may be spent.
 */
export const runCost = (n: number, perItem: number) => n > 0 ? Math.max(Number((n * perItem).toFixed(6)), MIN_CEILING_USD) : 0;

/** The storage form of a scope: a filter scope is its resolved ids. */
const sqlScope = (scope: RecatScope): ScopeSql => scope.kind === 'filter' ? { kind: 'filter', ids: scope.ids } : scope;

export async function scopeIds(store: Store, scope: RecatScope): Promise<number[]> {
  const ids = await store.categories.eligibleIds(sqlScope(scope));
  if (scope.kind !== 'filter') return ids;
  const keep = new Set(ids);
  return scope.ids.filter(id => keep.has(id));                       // the feed's order
}

/**
 * Why the rest of the scope is left out, counted by the first reason that applies, so the operator sees
 * it ("external models off", "research outputs follow their request", ...). Archived items are not counted.
 */
export async function notEligible(store: Store, scope: RecatScope): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const x of await store.categories.notEligible(sqlScope(scope))) if (x.r) out[x.r] = Number(x.n);
  return out;
}

/**
 * Cost per item, a ceiling: the mean actual triage-or-categorize cost per item of the last 7 days +20%,
 * never below the flat estimate (cheap triage calls must not make a categorize run cap at once).
 */
export async function costPerItem(store: Store, pack = 1): Promise<number> {
  // packed (bulk) runs: the packed calls' own mean, with their own floor (the spike: ~$0.063 per 1000)
  const packed = pack > 1;
  const { m, n } = await store.categories.meanCallCost(packed);
  const flat = packed ? ESTIMATE_USD.categorize_pack ?? 0.0001 : ESTIMATE_USD.categorize ?? 0.002;
  return m && Number(n) >= 5 ? Math.max(flat, Number((Number(m) * 1.2).toFixed(6))) : flat;
}

export type RunRow = EstimateRow;

const runRow = (store: Store, id: number): Promise<RunRow | null> => store.categories.run(id, RECAT_SOURCE);

/** The run that is going: waiting for a confirm, or confirmed with jobs not finished. */
export async function activeRun(store: Store): Promise<RunRow | null> {
  const id = await store.categories.activeRunId(RECAT_SOURCE);
  return id !== null ? runRow(store, id) : null;
}

/** The newest run in any state; 0 when there is none. */
export const latestRunId = (store: Store): Promise<number> => store.categories.latestRunId(RECAT_SOURCE);

export async function runStatus(store: Store, id: number) {
  const run = await runRow(store, id);
  if (!run) return null;
  const counts: Record<string, number> = {};
  for (const j of await store.categories.runJobCounts(id)) counts[j.state] = Number(j.n);
  const left_out = await notEligible(store, scopeOf(run.reason.replace(/^recat:/, '')));
  const open = (counts.held ?? 0) + (counts.ready ?? 0) + (counts.running ?? 0) + (counts.waiting ?? 0);
  const state = run.state === 'confirmed' && !open ? 'done' : run.state;
  return { run: run.id, scope: run.reason.replace(/^recat:/, ''), state, cost_label: upTo(Number(run.cost_usd)), items: run.items, cost_usd: Number(run.cost_usd),
    spent_usd: Number((await runSpent(store, run)).toFixed(6)), jobs: counts, not_eligible: left_out, created_at: run.created_at, decided_at: run.decided_at };
}

async function runSpent(store: Store, run: { decided_at: string | null }): Promise<number> {
  if (!run.decided_at) return 0;
  return store.categories.categorizeSpentSince(run.decided_at);
}

/** Stop: held and ready jobs are dropped; running ones finish. */
export async function stopRun(store: Store, id: number, state: 'stopped' | 'capped' = 'stopped', by = 'memex'): Promise<number> {
  return store.categories.stopRun(id, RECAT_SOURCE, state, by);
}

/** The category list changed: a run made for the old list stops. */
export async function stopActiveRuns(store: Store, by: string): Promise<number | null> {
  const run = await activeRun(store);
  if (!run) return null;
  await stopRun(store, run.id, 'stopped', by);
  return run.id;
}

/**
 * The ceiling of the run a categorize job belongs to: its confirmed cost. Null when the job is not part
 * of a confirmed run (a re-categorize job always is).
 */
export async function runCeiling(store: Store, jobId: number): Promise<{ estimateId: number; state: string; usd: number; since: string; perItem: number } | null> {
  const x = await store.categories.runOfJob(jobId, RECAT_SOURCE);
  if (!x) return null;
  const since = x.decided_at ?? x.created_at ?? new Date().toISOString();
  // each call reserves the costliest call of the run so far (at least the estimate per item), so the calls
  // in flight cannot pass the ceiling unless one costs more than any before it
  const worst = x.decided_at ? await store.categories.categorizeWorstSince(x.decided_at) : 0;
  const per = Number(x.items) ? Number(x.cost_usd) / Number(x.items) : 0;
  return { estimateId: Number(x.id), state: String(x.state), usd: Math.max(Number(x.cost_usd), MIN_CEILING_USD), since, perItem: Math.max(per, worst) };
}

/** The category-only step, on the triage executor. */
export function categorizeStep(o: { executor: string; model: string; maxModelChars: number; labels?: Record<string, string>; pack?: number }): StepSpec {
  return {
    name: 'categorize', paid: true, executor: o.executor, leaseSec: 180, indexes: true,
    // bulk: up to `pack` items in one call (the spike's format A); 1 = one call per item
    ...((o.pack ?? 1) > 1 ? { pack: o.pack, packStep: 'categorize_pack' } : {}),
    async build(ctx) {
      // checked again at send time: a waiting run can sit for days
      // held and trust are the worker's paid gate too (mayCallModel, before build); checked here as well, so this
      // step never builds a model input for an item that may not go to a model
      if (ctx.item.held) return { skip: 'held back by the secret scan' };
      if (ctx.item.trust !== 'trusted') return { skip: 'item is not trusted' };
      if ((ctx.item.extra as any)?.enrich?.categorize?.by_person) return { skip: 'a person chose its category' };
      if (ctx.item.archived_at) return { skip: 'archived' };
      if (ctx.item.route === 'ignore') return { skip: 'routed to ignore' };
      // the source's switch when it has a row; an item with no source row (added through the web or the API
      // under a name no connector holds) goes by its own flag, as resummarize does
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) return { skip: 'external models are off for its source' };
      const sc = resolveSourceCategories(src?.settings as any, (ctx.item.extra as any)?.path);
      if (sc?.mode === 'fixed') return { skip: 'source has fixed categories' };
      const c = cut(`Kind: ${ctx.item.kind}\nFrom: ${ctx.item.author ?? ''}\nTitle: ${ctx.item.title}\n\n${ctx.item.body}`, Math.min(o.maxModelChars, 6000));
      return { text: c.text, cut: c.cut, model: o.model, instruction: CATEGORIZE, labels: { category: o.labels ?? await loadCategories(ctx.store) } };
    },
    async apply(ctx, r) {
      if (r?.skipped) return;
      const known = Object.keys(o.labels ?? await loadCategories(ctx.store));
      const scores: Record<string, number> | null = r.scores ?? null;
      if (!scores && !known.includes(r?.category)) throw new Error(`categorize: ${String(r?.category).slice(0, 40)} is not a stored category`);
      let list: CatEntry[] = scores ? categoryList(scores, known) : [{ category: r.category, weight: CAT_UNSCORED }];
      // M48: add-mode source categories are merged in front of the model's list
      const src = await ctx.store.sources.get(ctx.item.source);
      const sc = resolveSourceCategories(src?.settings as any, (ctx.item.extra as any)?.path);
      if (sc?.mode === 'add') {
        const { mergeSourceAndModel } = await import('./source-categories.js');
        list = mergeSourceAndModel(sc.categories, list);
      }
      const val = { category: list[0]?.category ?? null, list, scores, model: r.model, instruction: typeof r.instruction === 'string' ? r.instruction : instrId(CATEGORIZE), input_hash: ctx.item.content_hash,
        at: new Date().toISOString(), recategorized: ctx.job.id, ...(sc?.mode === 'add' ? { by: 'source' } : {}) };
      const w = await ctx.store.items.setCategorizeUnlessPerson(ctx.item.id, val);
      if (w) await ctx.store.items.inheritCategories(ctx.item.id, { refresh: true });
    },
  };
}

/**
 * Rename or merge: `from` names become `to` in the settings, in every list (weights summed, capped at
 * 1.0; a person's entry stays a person's) and in every `scores` (summed), in one transaction.
 */
export async function renameCategories(store: Store, from: string[], to: string, description?: string): Promise<{ categories: Record<string, string>; items: number }> {
  const cats = await loadCategories(store);
  const unknown = from.filter(f => !(f in cats));
  if (!from.length || unknown.length) throw new Error(`not a stored category: ${unknown.join(', ') || '(none given)'}`);
  if (from.includes(to) && from.length === 1) throw new Error('the new name is the same');
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(cats)) if (!from.includes(k)) next[k] = v;
  next[to] = description ?? cats[to] ?? cats[from[0]];
  const parsed = parseCategoriesYaml(formatCategoriesYaml(next));          // the same name rules as a saved list
  if (!parsed.ok) throw new Error(parsed.error);
  const moved = new Set(from);
  const items = await store.categories.renameInItems(CATEGORIES_META_KEY, JSON.stringify(parsed.categories), from, (c: any) => {
    const byName = new Map<string, CatEntry>();
    for (const e of (Array.isArray(c.list) ? c.list : []) as CatEntry[]) {
      const name = moved.has(e.category) ? to : e.category;
      const cur = byName.get(name);
      if (!cur) byName.set(name, { ...e, category: name });
      else byName.set(name, { ...cur, weight: Math.min(1, Number((cur.weight + e.weight).toFixed(2))), ...(cur.by_person || e.by_person ? { by_person: cur.by_person ?? e.by_person } : {}) });
    }
    const list = [...byName.values()].sort((a, b) => Number(Boolean(b.by_person)) - Number(Boolean(a.by_person)) || b.weight - a.weight || a.category.localeCompare(b.category));
    let scores = c.scores;
    if (scores && typeof scores === 'object') {
      const s2: Record<string, number> = {};
      for (const [k, v] of Object.entries(scores as Record<string, number>)) { const n = moved.has(k) ? to : k; s2[n] = (s2[n] ?? 0) + Number(v); }
      scores = s2;
    }
    const category = list[0]?.category ?? (moved.has(c.category) ? to : c.category ?? null);
    return { ...c, category, list, scores };
  });
  // M48: rewrite source settings that name the renamed categories
  await rewriteSourceCategorySettings(store, from, to);
  return { categories: parsed.categories, items };
}

/** M48: rewrite renamed category ids in every source's settings.categories and category_rules. */
async function rewriteSourceCategorySettings(store: Store, from: string[], to: string): Promise<void> {
  const moved = new Set(from);
  const sources = await store.sources.list();
  for (const src of sources) {
    const s = src.settings as Record<string, unknown> | null;
    if (!s) continue;
    let changed = false;
    if (Array.isArray(s.categories)) {
      const cats = (s.categories as string[]).map(c => moved.has(c) ? to : c);
      const deduped = [...new Set(cats)];
      if (JSON.stringify(deduped) !== JSON.stringify(s.categories)) { s.categories = deduped; changed = true; }
    }
    if (s.category_rules && typeof s.category_rules === 'object') {
      for (const [prefix, cats] of Object.entries(s.category_rules as Record<string, string[]>)) {
        if (!Array.isArray(cats)) continue;
        const updated = [...new Set(cats.map(c => moved.has(c) ? to : c))];
        if (JSON.stringify(updated) !== JSON.stringify(cats)) { (s.category_rules as Record<string, string[]>)[prefix] = updated; changed = true; }
      }
    }
    if (changed) await store.sources.update(src.name, { settings: s });
  }
}
