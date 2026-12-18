// M37 storage: an IDEAs run. The run is its estimate (source 'ideas'); idea_runs holds what belongs to no item
// (the phase, the step-2 list, the step-4 answers, the measured joining call); each document's answers wait in
// jobs (steps idea-topics, idea-check, estimate_id = run). Nothing reaches the IDEA tables before storeSuggestions,
// one transaction.
import type { PGlite, Transaction } from '@electric-sql/pglite';
import type { Principal } from '../core/model.js';
import { filterSql } from './items.js';
import { normIdeaName, touchIdeaDigests } from './ideas.js';

type Q = PGlite | Transaction;

export const IDEA_RUN_SOURCE = 'ideas';
export const IDEA_JOB_STEPS = ['idea-topics', 'idea-check'] as const;
export type IdeaJobStep = typeof IDEA_JOB_STEPS[number];
/** Every usage purpose of a run: its ceiling counts them all. */
export const IDEA_PURPOSES = ['idea-topics', 'idea-check', 'idea-join', 'idea-pairs'];
export type RunPhase = 'topics' | 'joining' | 'checking' | 'pairs' | 'storing' | 'done';

/** A place: a source, or a folder in it ("source:folder/"), matched on the item's path (or its key). */
export interface Place { source: string; prefix: string | null }
export const parsePlaces = (xs: string[]): Place[] => xs.map(x => x.trim()).filter(Boolean).map(x => {
  const i = x.indexOf(':');
  return i < 0 ? { source: x, prefix: null } : { source: x.slice(0, i), prefix: x.slice(i + 1) || null };
});
function placeSql(places: Place[], params: unknown[], alias = 'i'): string {
  if (!places.length) return 'false';
  return '(' + places.map(p => {
    params.push(p.source);
    const s = `${alias}.source = $${params.length}`;
    if (!p.prefix) return `(${s})`;
    params.push(p.prefix.replace(/[\\%_]/g, m => '\\' + m) + '%');
    return `(${s} and coalesce(${alias}.extra->>'path', ${alias}.source_key) like $${params.length})`;
  }).join(' or ') + ')';
}

/** Allowed for an external model: trusted, not held, external models on for the item and its source. */
const ALLOWED = (a = 'i') => `${a}.trust = 'trusted' and not ${a}.held and coalesce(${a}.extra #>> '{ingest,external_models}', 'true') <> 'false'
  and coalesce((select s.external_models from sources s where s.name = ${a}.source), true)`;

export interface RunRow {
  run: number; owner: string; started_by: string; principal: Principal; phase: RunPhase; items: number[]; own: number[];
  list: any; pairs: any; join_call: any; result: any; spent_usd: number | null; error: string | null; finished_at: string | null;
  state: string; cost_usd: number; calls: number; created_at: string; decided_at: string | null;
}

const ROW = `r.run::int run, r.owner, r.started_by, r.principal, r.phase, r.items::int[] items, r.own::int[] own, r.list, r.pairs, r.join_call,
  r.result, r.spent_usd, r.error, r.finished_at::text finished_at, e.state, e.cost_usd::float8 cost_usd, e.calls,
  e.created_at::text created_at, e.decided_at::text decided_at`;

export interface DocRow { id: number; kind: string; source_key: string; title: string; body: string; group: number; allowed: boolean }

export class IdeaRuns {
  constructor(private db: PGlite) {}

  /**
   * The documents of a run for this person: visible to them, route content, allowed for external models, not in
   * an excluded place; the rest counted by its first reason. Own notes: in an own place, never a model's report.
   */
  async eligible(p: Principal, exclude: Place[], ownPlaces: Place[]): Promise<{ ids: number[]; own: number[]; not_eligible: Record<string, number> }> {
    const params: unknown[] = [];
    const vis = filterSql(p, { includeJunk: true, includeNoindex: true }, params);
    const ex = placeSql(exclude, params), own = placeSql(ownPlaces, params);
    const r = await this.db.query<{ id: number; why: string | null; own: boolean }>(
      `select i.id::int id, case
         when i.noindex is not null then 'not indexed'
         when ${ex} then 'excluded place'
         when i.route is distinct from 'content' then 'not content'
         when coalesce(i.extra #>> '{ingest,external_models}', 'true') = 'false' or not coalesce((select s.external_models from sources s where s.name = i.source), true) then 'external models off'
         when i.held then 'held by the secret scan'
         when i.trust <> 'trusted' then 'not trusted'
         when (i.extra ? 'link') and coalesce(i.extra #>> '{link,state}', '') <> 'fetched' then 'link page not fetched'
         else null end why,
         (${own} and i.kind <> 'report') own
       from items i where ${vis} order by i.id`, params);
    const not_eligible: Record<string, number> = {};
    const ids: number[] = [], ownIds: number[] = [];
    for (const x of r.rows) {
      if (x.why) { not_eligible[x.why] = (not_eligible[x.why] ?? 0) + 1; continue; }
      ids.push(x.id);
      if (x.own) ownIds.push(x.id);
    }
    return { ids, own: ownIds, not_eligible };
  }

  /** Is this estimate an IDEAs run? (the generic confirm refuses it) */
  async isRun(estimate: number): Promise<boolean> {
    return (await this.db.query(`select 1 from idea_runs where run=$1`, [estimate])).rows.length > 0;
  }

  /** The run a job of the run's steps belongs to. */
  async runOfJob(jobId: number): Promise<number | null> {
    const r = await this.db.query<{ e: number | null }>(`select estimate_id::int e from jobs where id=$1 and step = any($2::text[])`, [jobId, IDEA_JOB_STEPS]);
    return r.rows[0]?.e ?? null;
  }

  async get(run: number): Promise<RunRow | null> {
    return (await this.db.query<RunRow>(`select ${ROW} from idea_runs r join estimates e on e.id = r.run where r.run = $1`, [run])).rows[0] ?? null;
  }

  /** The run that is going (waiting for its go, or confirmed), of any owner: one at a time. */
  async going(): Promise<RunRow | null> {
    return (await this.db.query<RunRow>(`select ${ROW} from idea_runs r join estimates e on e.id = r.run
      where r.phase <> 'done' and e.state in ('waiting','confirmed') order by r.run desc limit 1`)).rows[0] ?? null;
  }

  /** The owner's run that stopped before its end (stopped, capped, failed): offered again until it is ended. */
  async unfinished(owner: string): Promise<RunRow | null> {
    return (await this.db.query<RunRow>(`select ${ROW} from idea_runs r join estimates e on e.id = r.run
      where r.owner = $1 and r.phase <> 'done' and e.state in ('stopped','capped','failed') order by r.run desc limit 1`, [owner])).rows[0] ?? null;
  }

  /** End a stopped, capped or failed run for good: it is not offered again; its paid answers stay valid for a new run. */
  async end(run: number, by: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const r = await tx.query(`update estimates set state='ended', decided_by=coalesce(decided_by, $2) where id=$1 and source=$3 and state in ('stopped','capped','failed')`,
        [run, by, IDEA_RUN_SOURCE]);
      if (!(r.affectedRows ?? 0)) return false;
      // finished: the list and pairs (topics) go, step-3 answers keep only their count; step-1 answers stay for a next run
      await tx.query(`update idea_runs set list=null, pairs=null, finished_at=now(), updated_at=now() where run=$1`, [run]);
      await tx.query(`update jobs set result = jsonb_build_object('count', coalesce(jsonb_array_length(result->'topics'), 0))
        where estimate_id=$1 and step='idea-check' and result ? 'topics'`, [run]);
      await tx.query(`delete from jobs where estimate_id=$1 and step='idea-check' and state in ('held','ready','waiting')`, [run]);
      return true;
    });
  }

  async latest(owner: string): Promise<RunRow | null> {
    return (await this.db.query<RunRow>(`select ${ROW} from idea_runs r join estimates e on e.id = r.run where r.owner = $1 order by r.run desc limit 1`, [owner])).rows[0] ?? null;
  }

  /** A new run, waiting for the go: its estimate, its row and its documents' step-1 jobs held (an answer that is
   *  still valid for the document, `key`, is taken over without a call). */
  async create(p: Principal, items: number[], own: number[], calls: number, cost: number, key: string): Promise<number> {
    return this.db.transaction(async tx => {
      const e = await tx.query<{ id: number }>(`insert into estimates(source,reason,items,calls,cost_usd) values($1,'ideas',$2,$3,$4) returning id::int id`,
        [IDEA_RUN_SOURCE, items.length, calls, cost]);
      const run = e.rows[0].id;
      const pr = { name: p.name, user: p.user, role: p.role, seesPrivate: p.seesPrivate, mayResearch: p.mayResearch };
      await tx.query(`insert into idea_runs(run,owner,started_by,principal,items,own) values($1,$2,$3,$4,$5,$6)`, [run, p.user, p.name, JSON.stringify(pr), items, own]);
      await this.hold(tx, run, 'idea-topics', items, key);
      return run;
    });
  }

  /**
   * Jobs of a step for the run, held until the go. A done job whose answer is still valid (same instruction,
   * model, text, and for step 3 the same list: `key` + md5 of the text) joins the run as it is: no call again.
   */
  private async hold(q: Q, run: number, step: IdeaJobStep, items: number[], key: string) {
    if (!items.length) return;
    await q.query(`update jobs j set estimate_id = $1, updated_at = now() from items i
      where j.item_id = i.id and j.item_id = any($2::bigint[]) and j.step = $3 and j.state = 'done'
        and j.result->>'key' = $4 || md5(i.title || E'\\n' || i.body)`, [run, items, step, key]);
    await q.query(`insert into jobs(item_id,step,priority,state,estimate_id)
      select x, $3, -1, 'held', $1 from unnest($2::bigint[]) x
      on conflict (item_id, step) do update set state = case when jobs.state = 'running' then jobs.state else 'held' end,
        estimate_id = $1, attempts = case when jobs.state = 'running' then jobs.attempts else 0 end, run_after = now(),
        error = null, wait_reason = null, updated_at = now(),
        result = case when jobs.state = 'running' then jsonb_build_object('rerun', true) else null end
      where not (jobs.estimate_id is not distinct from $1 and jobs.state = 'done'
        and coalesce(jobs.result->>'key' = $4 || (select md5(i.title || E'\n' || i.body) from items i where i.id = jobs.item_id), false))`, [run, items, step, key]);
  }

  /**
   * A write after a call in flight: only if the run is still as it was when the call went out (its phase and its
   * documents, and a state allowed here), checked and locked in the write's own transaction. Else the answer is
   * thrown away; its cost stays recorded. Returns the run's state, or null.
   */
  private async still(tx: Q, run: number, phases: RunPhase[], items: number[], states: string[]): Promise<string | null> {
    const r = await tx.query<{ state: string }>(`select e.state from idea_runs r join estimates e on e.id = r.run
      where r.run = $1 and r.phase = any($2::text[]) and r.items = $3::bigint[] and e.state = any($4::text[]) for update of r`, [run, phases, items, states]);
    return r.rows[0]?.state ?? null;
  }

  /** After the joining call: the list kept (a plain stop meanwhile keeps it too: it is paid), step 3 held and, if
   *  the run is going, ready. False when the run changed meanwhile (a purge, an end): nothing written. */
  async storeList(run: number, items: number[], list: unknown, joinCall: unknown, checkItems: number[], key: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const state = await this.still(tx, run, ['joining'], items, ['confirmed', 'stopped', 'capped']);
      if (!state) return false;
      await tx.query(`update idea_runs set phase='checking', list=$2, join_call=$3, updated_at=now() where run=$1`, [run, JSON.stringify(list), JSON.stringify(joinCall)]);
      await this.hold(tx, run, 'idea-check', checkItems, key);
      if (state === 'confirmed') await tx.query(`update jobs set state='ready', updated_at=now() where estimate_id=$1 and step='idea-check' and state='held'`, [run]);
      return true;
    });
  }

  /** After the pairs call: kept only if the run is still going with the same documents. */
  async storePairs(run: number, items: number[], pairs: unknown): Promise<boolean> {
    return this.db.transaction(async tx => {
      if (!(await this.still(tx, run, ['pairs'], items, ['confirmed']))) return false;
      await tx.query(`update idea_runs set phase='storing', pairs=$2, updated_at=now() where run=$1`, [run, JSON.stringify(pairs)]);
      return true;
    });
  }

  /** A stopped, capped or failed run offered again: what is left held, the ceiling = spent + the rest; waiting. */
  async offerAgain(run: number, step: IdeaJobStep | null, items: number[], key: string, cost: number, calls: number): Promise<void> {
    await this.db.transaction(async tx => {
      if (step) await this.hold(tx, run, step, items, key);
      await tx.query(`update estimates set state='waiting', cost_usd=$2, calls=$3 where id=$1`, [run, cost, calls]);
      await tx.query(`update idea_runs set error=null, updated_at=now() where run=$1`, [run]);
    });
  }

  /** The go: waiting → confirmed (the first go's time stays: the ceiling counts from it), held jobs ready. */
  async go(run: number, by: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const e = await tx.query(`update estimates set state='confirmed', decided_at=coalesce(decided_at, now()), decided_by=$2
        where id=$1 and source=$3 and state='waiting'`, [run, by, IDEA_RUN_SOURCE]);
      if (!(e.affectedRows ?? 0)) return false;
      await tx.query(`update jobs set state='ready', updated_at=now() where estimate_id=$1 and step = any($2::text[]) and state='held'`, [run, IDEA_JOB_STEPS]);
      return true;
    });
  }

  /** Stop (or cap): held, ready and waiting jobs dropped; a call in flight finishes and its answer is kept. */
  async stop(run: number, state: 'stopped' | 'capped' | 'failed', by: string, error?: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const e = await tx.query(`update estimates set state=$2, decided_by=coalesce(decided_by, $3) where id=$1 and source=$4 and state in ('waiting','confirmed')`,
        [run, state, by, IDEA_RUN_SOURCE]);
      if (!(e.affectedRows ?? 0)) return false;
      await tx.query(`update jobs set state='dropped', updated_at=now() where estimate_id=$1 and step = any($2::text[]) and state in ('held','ready','waiting')`, [run, IDEA_JOB_STEPS]);
      if (error) await tx.query(`update idea_runs set error=$2, updated_at=now() where run=$1`, [run, error]);
      return true;
    });
  }

  async setPhase(run: number, phase: RunPhase, patch: { list?: unknown; pairs?: unknown; join_call?: unknown } = {}): Promise<void> {
    await this.db.query(`update idea_runs set phase=$2, list=case when $3 then $4::jsonb else list end, pairs=case when $5 then $6::jsonb else pairs end,
      join_call=coalesce($7::jsonb, join_call), updated_at=now() where run=$1`,
      [run, phase, 'list' in patch, JSON.stringify(patch.list ?? null), 'pairs' in patch, JSON.stringify(patch.pairs ?? null), patch.join_call ? JSON.stringify(patch.join_call) : null]);
  }

  /** Jobs of the run by step and state. */
  async jobCounts(run: number): Promise<{ step: string; state: string; n: number }[]> {
    return (await this.db.query<any>(`select step, state, count(*)::int n from jobs where estimate_id=$1 and step = any($2::text[]) group by 1,2`, [run, IDEA_JOB_STEPS])).rows;
  }

  /** The valid answers of a step for the run, by item. */
  /**
   * Answers of the run. With `now` (an offer again): only those valid now, for this instruction, model (and list)
   * and the document's text as it is now; the rest is asked anew. Without it (a going run, also across a deploy
   * that changed the model or the instruction): every answer of this run, for step 3 only with the list `list`.
   */
  async answers(run: number, step: IdeaJobStep, o: { now?: string; list?: string } = {}): Promise<Map<number, any>> {
    const r = await this.db.query<{ item: number; result: any }>(`select j.item_id::int item, j.result from jobs j join items i on i.id = j.item_id
      where j.estimate_id=$1 and j.step=$2 and j.state='done' and j.result ? 'key'
        and ($3::text is null or j.result->>'key' = $3 || md5(i.title || E'\n' || i.body))
        and ($4::text is null or position('|' || $4 || '|' in j.result->>'key') > 0)`, [run, step, o.now ?? null, o.list ?? null]);
    return new Map(r.rows.map(x => [x.item, x.result]));
  }

  /** What the run has spent: every step's calls since its first go (one IDEAs run at a time). */
  async spent(run: RunRow): Promise<number> {
    if (!run.decided_at) return 0;
    if (run.spent_usd !== null) return Number(run.spent_usd);
    return Number((await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where purpose = any($1::text[]) and at >= $2`,
      [IDEA_PURPOSES, run.decided_at])).rows[0].s);
  }

  /** The documents as the owner sees them now (masked body), with their source group: items of one parent and
   *  copies (the same text) count as one source. Only those still visible and allowed for external models. */
  async docs(p: Principal, ids: number[]): Promise<DocRow[]> {
    if (!ids.length) return [];
    const params: unknown[] = [ids];
    const vis = filterSql(p, { includeJunk: true }, params);
    const r = await this.db.query<DocRow & { parent: number | null; hash: string }>(
      `select i.id::int id, i.kind, i.source_key, i.title, i.body, i.parent_id::int parent, md5(i.body) hash, (${ALLOWED()}) allowed
       from items i where i.id = any($1::bigint[]) and ${vis}`, params);
    const byHash = new Map<string, number>();
    return r.rows.map(x => {
      const g = x.parent ?? x.id;
      const first = byHash.get(x.hash);
      if (first === undefined) byHash.set(x.hash, g);
      return { id: x.id, kind: x.kind, source_key: x.source_key, title: x.title, body: x.body, group: first ?? g, allowed: x.allowed };
    });
  }

  /**
   * The owner's IDEAs a run compares with: final, waiting suggestions and rejected, with all their names. `out`:
   * may go to an external model (no documents, or at least one allowed); else compared by code only (#3).
   */
  async known(owner: string): Promise<{ id: number; state: 'final' | 'suggested' | 'rejected'; name: string; others: string[]; meaning: string | null; out: boolean; docs: number[] }[]> {
    const r = await this.db.query<any>(`select d.id::int id, d.state, d.name, d.meaning,
        coalesce((select array_agg(n.name order by n.name) from idea_names n where n.idea_id = d.id and not n.main), '{}') others,
        coalesce((select array_agg(ii.item_id::int) from idea_items ii where ii.idea_id = d.id and ii.state <> 'rejected'), '{}') docs,
        (not exists (select 1 from idea_items ii where ii.idea_id = d.id and ii.state <> 'rejected')
          or exists (select 1 from idea_items ii join items i on i.id = ii.item_id where ii.idea_id = d.id and ii.state <> 'rejected' and ${ALLOWED()})) out
      from ideas d where d.owner = $1 and d.state in ('final','suggested','rejected') and d.merged_into is null order by d.id`, [owner]);
    return r.rows;
  }

  /** Pairs decided by a person (accepted or rejected), as "idea:item", also those of IDEAs joined into a head. */
  async decided(owner: string): Promise<Set<string>> {
    const r = await this.db.query<{ h: number; item: number }>(`with recursive mx(h, id) as (
        select id, id from ideas where owner = $1 and merged_into is null
        union all select mx.h, i.id from ideas i join mx on i.merged_into = mx.id)
      select mx.h::int h, ii.item_id::int item from mx join idea_items ii on ii.idea_id = mx.id where ii.state in ('accepted','rejected')`, [owner]);
    return new Set(r.rows.map(x => `${x.h}:${x.item}`));
  }

  /** Step 5, all in one transaction; then the run is done and its list and pairs are emptied. */
  async storeSuggestions(run: RunRow, s: {
    proposals: { name: string; other_names: string[]; meaning: string; docs: { item: number; quote: string | null }[]; parent: { kind: 'new'; index: number } | { kind: 'idea'; id: number } | null; why: 'sources' | 'own-note' }[];
    add: { idea: number; item: number; quote: string | null }[];
  }, result: Record<string, unknown>, spent: number): Promise<{ suggested: number; added: number; taken: number } | null> {
    return this.db.transaction(async tx => {
      if (!(await this.still(tx, run.run, ['joining', 'pairs', 'storing'], run.items, ['confirmed']))) return null;
      const ids: (number | null)[] = [];
      let taken = 0;
      for (const p of s.proposals) {
        const names = [p.name, ...p.other_names].filter((n, i, a) => a.findIndex(x => normIdeaName(x) === normIdeaName(n)) === i);
        const busy = await tx.query(`select 1 from idea_names where owner=$1 and norm = any($2::text[]) and live limit 1`, [run.owner, names.map(normIdeaName)]);
        if (busy.rows.length) { ids.push(null); taken++; continue; }          // a name the owner has now: not a second IDEA
        const r = await tx.query<{ id: number }>(`insert into ideas(owner,name,meaning,state,origin,made_by,run,why)
          values($1,$2,$3,'suggested','model',$4,$5,$6) returning id::int id`, [run.owner, p.name, p.meaning || null, run.started_by, run.run, p.why]);
        const id = r.rows[0].id;
        ids.push(id);
        for (const [k, n] of names.entries()) await tx.query(`insert into idea_names(idea_id,owner,name,norm,main,live) values($1,$2,$3,$4,$5,true)`,
          [id, run.owner, n, normIdeaName(n), k === 0]);
        for (const d of p.docs) await tx.query(`insert into idea_items(idea_id,item_id,quote,state,origin,how) values($1,$2,$3,'suggested','model','model')
          on conflict (idea_id, item_id) do nothing`, [id, d.item, d.quote]);
      }
      for (const [k, p] of s.proposals.entries()) {
        const id = ids[k];
        if (!id || !p.parent) continue;
        const parent = p.parent.kind === 'idea' ? p.parent.id : ids[p.parent.index];
        if (parent) await tx.query(`update ideas set parent=$2 where id=$1`, [id, parent]);
      }
      let added = 0;
      for (const a of s.add) {
        const r = await tx.query(`insert into idea_items(idea_id,item_id,quote,state,origin,how) values($1,$2,$3,'suggested','model','model')
          on conflict (idea_id, item_id) do nothing`, [a.idea, a.item, a.quote]);
        added += r.affectedRows ?? 0;
      }
      const suggested = ids.filter(Boolean).length;
      // the step-3 answers (quotes) are not kept past the run: only how many
      await tx.query(`update jobs set result = jsonb_build_object('count', coalesce(jsonb_array_length(result->'topics'), 0))
        where estimate_id=$1 and step='idea-check' and result ? 'topics'`, [run.run]);
      await tx.query(`update idea_runs set phase='done', list=null, pairs=null, result=$2, spent_usd=$3, finished_at=now(), updated_at=now() where run=$1`,
        [run.run, JSON.stringify({ ...result, suggested, added_to_final: added, name_taken: taken }), spent]);
      return { suggested, added, taken };
    });
  }

  /** The suggested IDEAs waiting for review, with their documents (the API checks visibility on reading). */
  async proposals(owner: string): Promise<{ id: number; name: string; meaning: string | null; parent: number | null; run: number | null; why: string | null; created_at: string; others: string[]; docs: { item: number; quote: string | null }[] }[]> {
    return (await this.db.query<any>(`select d.id::int id, d.name, d.meaning, d.parent::int parent, d.run::int run, d.why, d.created_at::text created_at,
        coalesce((select array_agg(n.name order by n.name) from idea_names n where n.idea_id = d.id and not n.main), '{}') others,
        coalesce((select jsonb_agg(jsonb_build_object('item', ii.item_id::int, 'quote', ii.quote) order by ii.item_id) from idea_items ii
          where ii.idea_id = d.id and ii.state = 'suggested'), '[]') docs
      from ideas d where d.owner = $1 and d.state = 'suggested' and d.merged_into is null order by d.id`, [owner])).rows;
  }
}

/**
 * Purge (Secrets.md) reaches a run that is not done: the item leaves its documents; if its topics already went into
 * the run's list (step 2 done), the list may carry its words: the list and the run's step-3 answers are dropped,
 * the run goes back to the joining step and stops, and `suggest` offers it again.
 */
export async function purgeFromRuns(tx: Q, itemId: number): Promise<void> {
  // a waiting suggestion whose last document this is goes with it (its names with it; children lose it as parent)
  await tx.query(`delete from ideas d where d.state = 'suggested'
    and exists (select 1 from idea_items ii where ii.idea_id = d.id and ii.item_id = $1)
    and not exists (select 1 from idea_items ii where ii.idea_id = d.id and ii.item_id <> $1)`, [itemId]);
  const r = await tx.query<{ run: number; listed: boolean }>(`update idea_runs set items = array_remove(items, $1::bigint), own = array_remove(own, $1::bigint), updated_at = now()
    where phase <> 'done' and $1::bigint = any(items) returning run::int run, (list is not null) listed`, [itemId]);
  for (const x of r.rows) {
    if (!x.listed) continue;
    await tx.query(`update idea_runs set list=null, pairs=null, join_call=null, phase='joining', updated_at=now() where run=$1`, [x.run]);
    await tx.query(`delete from jobs where estimate_id=$1 and step='idea-check'`, [x.run]);
    await tx.query(`update jobs set state='dropped', updated_at=now() where estimate_id=$1 and step='idea-topics' and state in ('held','ready','waiting')`, [x.run]);
    await tx.query(`update estimates set state='stopped' where id=$1 and state in ('waiting','confirmed')`, [x.run]);
  }
}

/** One decided suggestion, validated by the core; written by decideAll with the others in one transaction. */
export interface DecidePlan {
  id: number; verdict: 'accept' | 'join' | 'reject';
  name?: string; meaning?: string | null; parent?: number | null; into?: number;
  accept: number[]; reject: number[];
}

export class IdeaRunsReview {
  constructor(private db: PGlite) {}

  /** The items of `ids` the person sees now and that are not held: the others are skipped by decide. */
  async seen(p: Principal, ids: number[]): Promise<Map<number, { title: string; kind: string; created_at: string; held: boolean; source_key: string; body: string }>> {
    if (!ids.length) return new Map();
    const params: unknown[] = [ids];
    const vis = filterSql(p, { includeJunk: true }, params);
    const r = await this.db.query<any>(`select i.id::int id, i.title, i.kind, i.created_at::text created_at, i.held, i.source_key, i.body
      from items i where i.id = any($1::bigint[]) and ${vis}`, params);
    return new Map(r.rows.map((x: any) => [x.id, x]));
  }

  /** The IDEA that holds a name now (a live name), other than `self`; null when the name is free. */
  async nameHolder(owner: string, norm: string, self: number): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(`select idea_id::int id from idea_names where owner=$1 and norm=$2 and live and idea_id <> $3 limit 1`, [owner, norm, self]);
    return r.rows[0]?.id ?? null;
  }

  async ownOfRuns(runs: number[]): Promise<Set<number>> {
    if (!runs.length) return new Set();
    const r = await this.db.query<{ x: number }>(`select unnest(own)::int x from idea_runs where run = any($1::bigint[])`, [runs]);
    return new Set(r.rows.map(x => x.x));
  }

  /** Everything at once; a name taken at the last moment (the unique index) refuses the whole call. */
  async decideAll(owner: string, by: string, plans: DecidePlan[]): Promise<void> {
    await this.db.transaction(async tx => {
      for (const d of plans) {
        if (d.verdict === 'reject') {
          await tx.query(`update ideas set state='rejected', decided_at=now(), decided_by=$3 where id=$1 and owner=$2 and state='suggested'`, [d.id, owner, by]);
          await tx.query(`update idea_names set live=false where idea_id=$1`, [d.id]);
          // its undecided children lose it as their proposed parent: they stand on the top level
          await tx.query(`update ideas set parent=null where parent=$1 and state='suggested'`, [d.id]);
          continue;
        }
        if (d.verdict === 'join') {
          // undecided children follow it into `into` when that is on the top level; else they stand on the top level
          await tx.query(`update ideas set parent = (select case when i.parent is null then i.id end from ideas i where i.id=$2)
            where parent=$1 and state='suggested'`, [d.id, d.into]);
        }
        if (d.name !== undefined) {
          await tx.query(`update idea_names set main=false where idea_id=$1`, [d.id]);
          await tx.query(`insert into idea_names(idea_id,owner,name,norm,main,live) values($1,$2,$3,$4,true,true)
            on conflict (idea_id, norm) do update set name=excluded.name, main=true`, [d.id, owner, d.name, normIdeaName(d.name)]);
          await tx.query(`update ideas set name=$2 where id=$1`, [d.id, d.name]);
        }
        await tx.query(`update ideas set state='final', decided_at=now(), decided_by=$3,
            meaning = case when $4 then $5 else meaning end, parent = case when $6 then $7::bigint else parent end, merged_into = $8
          where id=$1 and owner=$2 and state='suggested'`,
          [d.id, owner, by, d.meaning !== undefined, d.meaning ?? null, d.parent !== undefined, d.parent ?? null, d.verdict === 'join' ? d.into : null]);
        for (const [items, state] of [[d.accept, 'accepted'], [d.reject, 'rejected']] as const) if (items.length)
          await tx.query(`update idea_items set state=$3, decided_at=now(), decided_by=$4 where idea_id=$1 and item_id = any($2::bigint[]) and state='suggested'`, [d.id, items, state, by]);
        await touchIdeaDigests(tx, [d.id, ...(d.verdict === 'join' && d.into ? [d.into] : [])]);   // M44: a final IDEA names its documents now
      }
    });
  }
}
