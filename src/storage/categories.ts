// Storage: the SQL of category work (M31 re-categorize runs, M31 suggestions, M30 settings changes).
// The rules (scopes, ceilings, merges) stay in core/recategorize.ts and core/suggest.ts; only the
// queries live here (M2: no subsystem other than storage touches the database).
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { turns } from '../core/turn.js';
import type { Principal } from '../core/model.js';
import { visibleSql } from './items.js';

type Q = PGlite | Transaction;

/** Top weight below this (and not a person's pick) is "low" (CTO, 2026-12-09). */
export const LOW_WEIGHT = 0.5;

const LIST = `(i.extra #> '{enrich,categorize,list}')`;
/** The feed's own "uncategorized" (items.ts buildWhere), so the counts agree. */
export const UNCATEGORIZED_SQL = `(jsonb_typeof(coalesce(${LIST}, 'null'::jsonb)) <> 'array' or ${LIST} = '[]'::jsonb)`;
const PERSON_SQL = `(i.extra #> '{enrich,categorize,by_person}') is not null`;
export const LOW_SQL = `(jsonb_typeof(${LIST}) = 'array' and ${LIST} <> '[]'::jsonb and coalesce((${LIST}->0->>'weight')::float8, 0) < ${LOW_WEIGHT} and not ${PERSON_SQL})`;

/**
 * Its own triage is about to run (ready or running). A triage held under a backlog estimate nobody
 * confirmed, or waiting for tomorrow's budget, does not block: it may never come. No triage job at all
 * (a link, a page or note whose route was set at arrival) does not block either.
 */
const TRIAGE_DUE = `select 1 from jobs t where t.item_id = i.id and t.step = 'triage' and t.state in ('ready','running')`;

/**
 * Items a model may categorize again: the worker's gate (trusted, not held, the item's external-models
 * flag) and the source's current flag (stricter wins), not archived, not research-made (they inherit),
 * a link only once its page is fetched; never a person's pick.
 */
export const ELIGIBLE_SQL = `i.trust = 'trusted' and not i.held and i.archived_at is null and i.source <> 'research'
  and coalesce(i.extra #>> '{ingest,external_models}', 'true') <> 'false' and coalesce(s.external_models, true)
  and (not (i.extra ? 'link') or (i.extra #>> '{link,state}') = 'fetched')
  and i.route is distinct from 'ignore'
  and i.noindex is null
  and not exists (${TRIAGE_DUE})
  and not ${PERSON_SQL}
  and not (jsonb_array_length(coalesce(s.settings->'categories', '[]'::jsonb)) > 0
           and coalesce(s.settings->>'category_mode', 'fixed') = 'fixed')`;

/** Job states of a run that are not finished (waiting = for the daily limit). */
const OPEN = `('held','ready','running','waiting')`;

/** The scope of a re-categorize run as storage sees it (core's RecatScope). */
export type ScopeSql = { kind: 'all' | 'uncategorized' | 'low' } | { kind: 'source'; source: string } | { kind: 'category'; category: string }
  | { kind: 'filter'; ids: number[] };

/** The scope's own condition, before eligibility. */
function scopeWhere(scope: ScopeSql, params: unknown[]): string {
  if (scope.kind === 'uncategorized') return UNCATEGORIZED_SQL;
  if (scope.kind === 'low') return LOW_SQL;
  if (scope.kind === 'source') { params.push(scope.source); return `i.source = $${params.length}`; }
  if (scope.kind === 'category') { params.push(scope.category); return `${LIST} @> jsonb_build_array(jsonb_build_object('category', $${params.length}::text))`; }
  if (scope.kind === 'filter') { params.push(scope.ids); return `i.id = any($${params.length}::bigint[])`; }
  return 'true';
}

export interface EstimateRow { id: number; reason: string; items: number; cost_usd: number; state: string; created_at: string; decided_at: string | null }

export class Categories {
  constructor(private db: PGlite) {}

  // ---- re-categorize runs (M31 part A) ----

  /** The eligible item ids of a scope, by id. */
  async eligibleIds(scope: ScopeSql): Promise<number[]> {
    const params: unknown[] = [];
    const r = await this.db.query<{ id: number }>(`select i.id from items i left join sources s on s.name = i.source where ${ELIGIBLE_SQL} and ${scopeWhere(scope, params)} order by i.id`, params);
    return r.rows.map(x => Number(x.id));
  }

  /** Not-archived items of a scope counted by the first reason they are not eligible (null = eligible). */
  async notEligible(scope: ScopeSql): Promise<{ r: string | null; n: number }[]> {
    const params: unknown[] = [];
    const r = await this.db.query<{ r: string | null; n: number }>(
      `select case
         when i.source = 'research' then 'research outputs follow their request'
         when coalesce(i.extra #>> '{ingest,external_models}', 'true') = 'false' or not coalesce(s.external_models, true) then 'external models off'
         when i.held then 'held by the secret scan'
         when i.trust <> 'trusted' then 'not trusted'
         when i.route = 'ignore' then 'routed to ignore'
         when i.noindex is not null then 'not indexed'
         when (i.extra ? 'link') and coalesce(i.extra #>> '{link,state}', '') <> 'fetched' then 'link page not fetched'
         when exists (${TRIAGE_DUE}) then 'its own triage is about to run'
         when ${PERSON_SQL} then 'a person chose its category'
         when jsonb_array_length(coalesce(s.settings->'categories', '[]'::jsonb)) > 0
              and coalesce(s.settings->>'category_mode', 'fixed') = 'fixed' then 'source has fixed categories'
         else null end r, count(*)::int n
       from items i left join sources s on s.name = i.source
       where i.archived_at is null and ${scopeWhere(scope, params)}
       group by 1`, params);
    return r.rows;
  }

  /** The mean cost per item and minute of the last 7 days' triage-or-categorize calls (packed: the packed calls only), and how many. */
  async meanCallCost(packed: boolean): Promise<{ m: number | null; n: number }> {
    const r = await this.db.query<{ m: number | null; n: number }>(
      `select avg(c)::float8 m, count(*)::int n from (select item_id, sum(cost_usd) c from usage
         where ${packed ? `purpose = 'categorize' and instruction like '%+pack%'` : `purpose in ('triage','categorize')`}
           and item_id is not null and cost_usd > 0 and at > now() - interval '7 days' group by item_id, date_trunc('minute', at)) x`);
    return r.rows[0] ?? { m: null, n: 0 };
  }

  /** A run's estimate row (estimates of the given source). */
  async run(id: number, source: string): Promise<EstimateRow | null> {
    const r = await this.db.query<any>(`select id, reason, items, cost_usd, state, created_at, decided_at from estimates where id=$1 and source=$2`, [id, source]);
    return r.rows[0] ? { ...r.rows[0], id: Number(r.rows[0].id) } : null;
  }

  /** The newest run that is going: waiting for a confirm, or confirmed with categorize jobs not finished. */
  async activeRunId(source: string): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(
      `select e.id from estimates e where e.source=$1 and (e.state='waiting' or (e.state='confirmed' and exists (
         select 1 from jobs j where j.estimate_id=e.id and j.step='categorize' and j.state in ${OPEN})))
       order by e.id desc limit 1`, [source]);
    return r.rows[0] ? Number(r.rows[0].id) : null;
  }

  /** The newest run of the source, in any state; 0 when there is none. */
  async latestRunId(source: string): Promise<number> {
    return Number((await this.db.query<{ id: number }>(`select id from estimates where source=$1 order by id desc limit 1`, [source])).rows[0]?.id ?? 0);
  }

  /** A run's categorize jobs counted by state. */
  async runJobCounts(id: number): Promise<{ state: string; n: number }[]> {
    return (await this.db.query<{ state: string; n: number }>(`select state, count(*)::int n from jobs where estimate_id=$1 and step='categorize' group by state`, [id])).rows;
  }

  /** What categorize calls cost since a time. */
  async categorizeSpentSince(at: string): Promise<number> {
    return Number((await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where purpose='categorize' and at >= $1`, [at])).rows[0].s);
  }

  /** The costliest categorize call since a time. */
  async categorizeWorstSince(at: string): Promise<number> {
    return Number((await this.db.query<{ m: number }>(`select coalesce(max(cost_usd),0)::float8 m from usage where purpose='categorize' and at >= $1`, [at])).rows[0].m);
  }

  /** Stop a waiting or confirmed run and drop its held, ready and waiting jobs, in one transaction; the jobs dropped (0 when the run was not stoppable). */
  async stopRun(id: number, source: string, state: string, by: string): Promise<number> {
    return this.db.transaction(async tx => {
      const e = await tx.query(`update estimates set state=$2, decided_at=coalesce(decided_at, now()), decided_by=coalesce(decided_by, $3) where id=$1 and source=$4 and state in ('waiting','confirmed')`, [id, state, by, source]);
      if (!(e.affectedRows ?? 0)) return 0;
      const j = await tx.query(`update jobs set state='dropped', updated_at=now() where estimate_id=$1 and step='categorize' and state in ('held','ready','waiting')`, [id]);
      return j.affectedRows ?? 0;
    });
  }

  /** The run (estimate) a categorize job belongs to. */
  async runOfJob(jobId: number, source: string): Promise<{ id: number; state: string; cost_usd: number; items: number; decided_at: string | null; created_at?: string } | null> {
    const r = await this.db.query<any>(`select e.id, e.state, e.cost_usd, e.items, e.decided_at from jobs j join estimates e on e.id = j.estimate_id
      where j.id=$1 and j.step='categorize' and e.source=$2`, [jobId, source]);
    return r.rows[0] ?? null;
  }

  // ---- category settings (M30, M31 rename) ----

  /**
   * Save the category settings and rewrite every item whose categorize record names one of `from`, in one
   * transaction: `rewrite` gets each record and returns the new one.
   */
  async renameInItems(metaKey: string, settings: string, from: string[], rewrite: (c: any) => unknown): Promise<number> {
    let items = 0;
    const turn = turns();   // one transaction (the list and the items agree); turns inside it for the other surfaces
    await this.db.transaction(async tx => {
      await setMeta(tx, metaKey, settings);
      const rows = (await tx.query<{ id: number; c: any }>(
        `select id, extra #> '{enrich,categorize}' c from items where jsonb_typeof(extra #> '{enrich,categorize}') = 'object'
           and (exists (select 1 from jsonb_array_elements(case when jsonb_typeof(extra #> '{enrich,categorize,list}')='array' then extra #> '{enrich,categorize,list}' else '[]'::jsonb end) e where e->>'category' = any($1))
                or (jsonb_typeof(extra #> '{enrich,categorize,scores}') = 'object' and (extra #> '{enrich,categorize,scores}') ?| $1)
                or (extra #>> '{enrich,categorize,category}') = any($1))`, [from])).rows;
      for (const row of rows) {
        await tx.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb), updated_at=now() where id=$1`, [row.id, JSON.stringify(rewrite(row.c))]);
        await turn();
        items++;
      }
    });
    return items;
  }

  /** Every category entry of the non-archived items the caller may see: one row per (item, listed category). */
  async listedEntries(p: Principal): Promise<{ id: number; cat: string }[]> {
    const params: unknown[] = [];
    const vis = visibleSql(p, params, 'i');
    return (await this.db.query<{ id: number; cat: string }>(
      `select i.id, e->>'category' as cat
       from items i, jsonb_array_elements(case when jsonb_typeof(i.extra #> '{enrich,categorize,list}') = 'array' then i.extra #> '{enrich,categorize,list}' else '[]'::jsonb end) e
       where ${vis} and i.archived_at is null and i.noindex is null and coalesce(i.route, '') <> 'ignore' and coalesce(e->>'category', '') <> ''`,
      params,
    )).rows;
  }

  // ---- suggestions (M31) ----

  /** Not-archived items counted by their main (first) category, with the total of all of them on every row. */
  async mainCategoryCounts(): Promise<{ name: string; n: number; total: number }[]> {
    return (await this.db.query<{ name: string; n: number; total: number }>(
      `select i.extra #> '{enrich,categorize,list}' -> 0 ->> 'category' name, count(*)::int n, sum(count(*)) over ()::int total
       from items i where i.archived_at is null and i.noindex is null group by 1`)).rows;
  }

  /**
   * The eligible items a suggestion is made from: by ids (in that order), by main category (newest first),
   * or uncategorized-or-low (newest first). The counts cover every match; the rows only those with a summary.
   */
  async suggestSelection(o: { ids?: number[]; mainIn?: string[] }, limit: number): Promise<{
    counts: { u: number; l: number; s: number; n: number };
    rows: { id: number; t: string | null; s: string; c: string | null }[];
  }> {
    const params: unknown[] = [];
    let where: string, order: string;
    if (o.ids) { params.push(o.ids); where = `i.id = any($1::bigint[])`; order = `array_position($1::bigint[], i.id)`; }
    else if (o.mainIn) { params.push(o.mainIn); where = `(i.extra #> '{enrich,categorize,list}' -> 0 ->> 'category') = any($1::text[])`; order = 'i.id desc'; }
    else { where = `(${UNCATEGORIZED_SQL} or ${LOW_SQL})`; order = 'i.id desc'; }
    const counts = (await this.db.query<{ u: number; l: number; s: number; n: number }>(
      `select count(*) filter (where ${UNCATEGORIZED_SQL})::int u, count(*) filter (where ${LOW_SQL})::int l,
              count(*) filter (where coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> '')::int s, count(*)::int n
       from items i left join sources s on s.name = i.source where ${ELIGIBLE_SQL} and ${where}`, params)).rows[0];
    const rows = (await this.db.query<{ id: number; t: string | null; s: string; c: string | null }>(
      `select i.id, i.extra #>> '{enrich,summarize,title}' t, i.extra #>> '{enrich,summarize,summary}' s, i.extra #> '{enrich,categorize,list}' -> 0 ->> 'category' c
       from items i left join sources s on s.name = i.source
       where ${ELIGIBLE_SQL} and ${where} and coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> ''
       order by ${order} limit ${limit}`, params)).rows;
    return { counts, rows };
  }
}

/** Write one meta setting through q (the database or a transaction). */
export async function setMeta(q: Q, key: string, value: string): Promise<void> {
  await q.query(`insert into meta(key,value) values($1,$2) on conflict(key) do update set value=excluded.value`, [key, value]);
}
