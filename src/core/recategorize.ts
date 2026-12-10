// M31 part A: categorize again. A category-only step (no route, no research, no enrich), runs over a
// scope of eligible items held under an estimate (H24), a ceiling at the confirmed cost, status and stop,
// and renames or merges of categories that keep people's picks. Design: /var/tmp/mx-w1/m31-design.md.
import type { Store } from '../storage/db.js';
import type { StepSpec } from '../enrichment/worker.js';
import { categoryList, CAT_UNSCORED, type CatEntry } from './catlist.js';
import { loadCategories, CATEGORIES_META_KEY, formatCategoriesYaml, parseCategoriesYaml } from './categories.js';
import { CATEGORIZE, ESTIMATE_USD, id as instrId } from '../models/instructions.js';
import { cut } from '../models/guard.js';

export const RECAT_SOURCE = 'recategorize';

let lock: Promise<unknown> = Promise.resolve();
/** One start at a time in this core: two clicks cannot both hold jobs and double the estimate. */
export function serially<T>(fn: () => Promise<T>): Promise<T> {
  const next = lock.then(fn, fn);
  lock = next.catch(() => undefined);
  return next;
}
/** Top weight below this (and not a person's pick) is "low" (CTO, 2026-12-09). */
export const LOW_WEIGHT = 0.5;

export type RecatScope = { kind: 'all' | 'uncategorized' | 'low' } | { kind: 'source'; source: string } | { kind: 'category'; category: string };

export const scopeText = (s: RecatScope) => s.kind === 'source' ? `source:${s.source}` : s.kind === 'category' ? `category:${s.category}` : s.kind;

const LIST = `(i.extra #> '{enrich,categorize,list}')`;
/** The feed's own "uncategorized" (items.ts buildWhere), so the counts agree. */
export const UNCATEGORIZED_SQL = `(jsonb_typeof(coalesce(${LIST}, 'null'::jsonb)) <> 'array' or ${LIST} = '[]'::jsonb)`;
const PERSON_SQL = `(i.extra #> '{enrich,categorize,by_person}') is not null`;
export const LOW_SQL = `(jsonb_typeof(${LIST}) = 'array' and ${LIST} <> '[]'::jsonb and coalesce((${LIST}->0->>'weight')::float8, 0) < ${LOW_WEIGHT} and not ${PERSON_SQL})`;

/**
 * Items a model may categorize again: the worker's gate (trusted, not held, the item's external-models
 * flag) and the source's current flag (stricter wins), not archived, not research-made (they inherit),
 * a link only once its page is fetched; never a person's pick.
 */
export const ELIGIBLE_SQL = `i.trust = 'trusted' and not i.held and i.archived_at is null and i.source <> 'research'
  and (i.extra #>> '{ingest,external_models}') = 'true' and s.external_models
  and (not (i.extra ? 'link') or (i.extra #>> '{link,state}') = 'fetched')
  and i.route is distinct from 'ignore'
  and not exists (select 1 from jobs t where t.item_id = i.id and t.step = 'triage' and t.state in ('held','ready','running','waiting'))
  and not ${PERSON_SQL}`;

/** Job states of a run that are not finished (waiting = for the daily limit). */
const OPEN = `('held','ready','running','waiting')`;

export async function scopeIds(store: Store, scope: RecatScope): Promise<number[]> {
  const params: unknown[] = [];
  let extra = '';
  if (scope.kind === 'uncategorized') extra = `and ${UNCATEGORIZED_SQL}`;
  else if (scope.kind === 'low') extra = `and ${LOW_SQL}`;
  else if (scope.kind === 'source') { params.push(scope.source); extra = `and i.source = $1`; }
  else if (scope.kind === 'category') { params.push(scope.category); extra = `and ${LIST} @> jsonb_build_array(jsonb_build_object('category', $1::text))`; }
  const r = await store.db.query<{ id: number }>(`select i.id from items i join sources s on s.name = i.source where ${ELIGIBLE_SQL} ${extra} order by i.id`, params);
  return r.rows.map(x => Number(x.id));
}

/** Cost per item: the mean actual categorizing cost per item of the last 7 days, +20%; else the flat estimate. */
export async function costPerItem(store: Store): Promise<number> {
  const r = await store.db.query<{ m: number | null; n: number }>(
    `select avg(c)::float8 m, count(*)::int n from (select item_id, sum(cost_usd) c from usage
       where purpose in ('triage','categorize') and item_id is not null and cost_usd > 0 and at > now() - interval '7 days' group by item_id, date_trunc('minute', at)) x`);
  const m = r.rows[0]?.m;
  return m && Number(r.rows[0].n) >= 5 ? Number((Number(m) * 1.2).toFixed(6)) : (ESTIMATE_USD.categorize ?? 0.002);
}

export interface RunRow { id: number; reason: string; items: number; cost_usd: number; state: string; created_at: string; decided_at: string | null }

async function runRow(store: Store, id: number): Promise<RunRow | null> {
  const r = await store.db.query<any>(`select id, reason, items, cost_usd, state, created_at, decided_at from estimates where id=$1 and source=$2`, [id, RECAT_SOURCE]);
  return r.rows[0] ? { ...r.rows[0], id: Number(r.rows[0].id) } : null;
}

/** The run that is going: waiting for a confirm, or confirmed with jobs not finished. */
export async function activeRun(store: Store): Promise<RunRow | null> {
  const r = await store.db.query<{ id: number }>(
    `select e.id from estimates e where e.source=$1 and (e.state='waiting' or (e.state='confirmed' and exists (
       select 1 from jobs j where j.estimate_id=e.id and j.step='categorize' and j.state in ${OPEN})))
     order by e.id desc limit 1`, [RECAT_SOURCE]);
  return r.rows[0] ? runRow(store, Number(r.rows[0].id)) : null;
}

export async function runStatus(store: Store, id: number) {
  const run = await runRow(store, id);
  if (!run) return null;
  const jobs = await store.db.query<{ state: string; n: number }>(`select state, count(*)::int n from jobs where estimate_id=$1 and step='categorize' group by state`, [id]);
  const counts: Record<string, number> = {};
  for (const j of jobs.rows) counts[j.state] = Number(j.n);
  const open = (counts.held ?? 0) + (counts.ready ?? 0) + (counts.running ?? 0) + (counts.waiting ?? 0);
  const state = run.state === 'confirmed' && !open ? 'done' : run.state;
  return { run: run.id, scope: run.reason.replace(/^recat:/, ''), state, items: run.items, cost_usd: Number(run.cost_usd),
    spent_usd: Number((await runSpent(store, run)).toFixed(6)), jobs: counts, created_at: run.created_at, decided_at: run.decided_at };
}

async function runSpent(store: Store, run: { decided_at: string | null }): Promise<number> {
  if (!run.decided_at) return 0;
  const r = await store.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where purpose='categorize' and at >= $1`, [run.decided_at]);
  return Number(r.rows[0].s);
}

/** Stop: held and ready jobs are dropped; running ones finish. */
export async function stopRun(store: Store, id: number, state: 'stopped' | 'capped' = 'stopped', by = 'memex'): Promise<number> {
  return store.db.transaction(async tx => {
    const e = await tx.query(`update estimates set state=$2, decided_at=coalesce(decided_at, now()), decided_by=coalesce(decided_by, $3) where id=$1 and source=$4 and state in ('waiting','confirmed')`, [id, state, by, RECAT_SOURCE]);
    if (!(e.affectedRows ?? 0)) return 0;
    const j = await tx.query(`update jobs set state='dropped', updated_at=now() where estimate_id=$1 and step='categorize' and state in ('held','ready','waiting')`, [id]);
    return j.affectedRows ?? 0;
  });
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
  const r = await store.db.query<any>(`select e.id, e.state, e.cost_usd, e.items, e.decided_at from jobs j join estimates e on e.id = j.estimate_id
    where j.id=$1 and j.step='categorize' and e.source=$2`, [jobId, RECAT_SOURCE]);
  const x = r.rows[0];
  if (!x) return null;
  const since = x.decided_at ?? x.created_at ?? new Date().toISOString();
  // each call reserves the costliest call of the run so far (at least the estimate per item), so the calls
  // in flight cannot pass the ceiling unless one costs more than any before it
  const worst = x.decided_at ? Number((await store.db.query<{ m: number }>(`select coalesce(max(cost_usd),0)::float8 m from usage where purpose='categorize' and at >= $1`, [x.decided_at])).rows[0].m) : 0;
  const per = Number(x.items) ? Number(x.cost_usd) / Number(x.items) : 0;
  return { estimateId: Number(x.id), state: String(x.state), usd: Number(x.cost_usd), since, perItem: Math.max(per, worst) };
}

/** The category-only step, on the triage executor. */
export function categorizeStep(o: { executor: string; model: string; maxModelChars: number; labels?: Record<string, string> }): StepSpec {
  return {
    name: 'categorize', paid: true, executor: o.executor, leaseSec: 180,
    async build(ctx) {
      // checked again at send time: a waiting run can sit for days
      // held and trust are the worker's paid gate too (mayCallModel, before build); checked here as well, so this
      // step never builds a model input for an item that may not go to a model
      if (ctx.item.held) return { skip: 'held back by the secret scan' };
      if (ctx.item.trust !== 'trusted') return { skip: 'item is not trusted' };
      if ((ctx.item.extra as any)?.enrich?.categorize?.by_person) return { skip: 'a person chose its category' };
      if (ctx.item.archived_at) return { skip: 'archived' };
      if (ctx.item.route === 'ignore') return { skip: 'routed to ignore' };
      const src = await ctx.store.db.query<{ x: boolean }>(`select external_models x from sources where name=$1`, [ctx.item.source]);
      if (!src.rows[0]?.x) return { skip: 'external models are off for its source' };
      const c = cut(`Kind: ${ctx.item.kind}\nFrom: ${ctx.item.author ?? ''}\nTitle: ${ctx.item.title}\n\n${ctx.item.body}`, Math.min(o.maxModelChars, 6000));
      return { text: c.text, cut: c.cut, model: o.model, instruction: CATEGORIZE, labels: { category: o.labels ?? await loadCategories(ctx.store) } };
    },
    async apply(ctx, r) {
      if (r?.skipped) return;
      const known = Object.keys(o.labels ?? await loadCategories(ctx.store));
      const scores: Record<string, number> | null = r.scores ?? null;
      // an answer outside the list with no scores is refused (the job retries), never stored as "no category"
      if (!scores && !known.includes(r?.category)) throw new Error(`categorize: ${String(r?.category).slice(0, 40)} is not a stored category`);
      const list: CatEntry[] = scores ? categoryList(scores, known) : [{ category: r.category, weight: CAT_UNSCORED }];
      const val = { category: list[0]?.category ?? null, list, scores, model: r.model, instruction: instrId(CATEGORIZE), input_hash: ctx.item.content_hash,
        at: new Date().toISOString(), recategorized: ctx.job.id };
      // a person's pick that landed while the job was queued wins: the write is guarded
      const w = await ctx.store.db.query(
        `update items set extra = jsonb_set(jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true), '{enrich,categorize}', $2::jsonb, true), updated_at=now()
         where id=$1 and (extra #> '{enrich,categorize,by_person}') is null`, [ctx.item.id, JSON.stringify(val)]);
      if (w.affectedRows) await ctx.store.items.inheritCategories(ctx.item.id, { refresh: true });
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
  let items = 0;
  await store.tx(async tx => {
    await tx.query(`insert into meta(key,value) values($1,$2) on conflict(key) do update set value=excluded.value`, [CATEGORIES_META_KEY, JSON.stringify(parsed.categories)]);
    const rows = (await tx.query<{ id: number; c: any }>(
      `select id, extra #> '{enrich,categorize}' c from items where jsonb_typeof(extra #> '{enrich,categorize}') = 'object'
         and (exists (select 1 from jsonb_array_elements(case when jsonb_typeof(extra #> '{enrich,categorize,list}')='array' then extra #> '{enrich,categorize,list}' else '[]'::jsonb end) e where e->>'category' = any($1))
              or (jsonb_typeof(extra #> '{enrich,categorize,scores}') = 'object' and (extra #> '{enrich,categorize,scores}') ?| $1)
              or (extra #>> '{enrich,categorize,category}') = any($1))`, [from])).rows;
    for (const row of rows) {
      const c = row.c;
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
      await tx.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb), updated_at=now() where id=$1`, [row.id, JSON.stringify({ ...c, category, list, scores })]);
      items++;
    }
  });
  return { categories: parsed.categories, items };
}
