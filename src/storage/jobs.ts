// Storage: the job queue (Enrichment.md, H42). One row per item and step; finished attempts are kept
// as the item's history (H55).
import type { PGlite } from '@electric-sql/pglite';
import { requeue, WAITING_ESTIMATE } from './items.js';

export interface Job { id: number; item_id: number; step: string; attempts: number }

/**
 * M37: the answers of an IDEAs run (topics, quotes, names) are the run owner's alone, shown only through
 * `idea proposals`. Wherever a job appears (trace, runs, status, history) such a job shows only how many.
 */
export const PRIVATE_RESULT = new Set(['idea-topics', 'idea-check']);
export function shownResult(step: string, result: any): unknown {
  if (!PRIVATE_RESULT.has(step)) return result;
  if (!result || typeof result !== 'object') return null;
  if ('skipped' in result) return { skipped: true };
  return { count: Array.isArray(result.topics) ? result.topics.length : Number(result.count ?? 0) };
}

export class Jobs {
  constructor(private db: PGlite) {}

  async add(itemId: number, step: string, priority = 0): Promise<void> { await requeue(this.db, itemId, step, priority); }

  /** Lease the next ready job: adds before backfills (priority), then oldest. */
  async lease(seconds: number, steps?: string[]): Promise<Job | null> {
    const params: unknown[] = [seconds];
    let only = '';
    if (steps?.length) { params.push(steps); only = `and step = any($2)`; }
    const r = await this.db.query<Job>(
      `update jobs set state='running', attempts=attempts+1, lease_until=now()+make_interval(secs=>$1), updated_at=now()
       where id=(select id from jobs where state='ready' and run_after <= now() ${only} order by priority desc, id for update skip locked limit 1)
       returning id, item_id, step, attempts`, params);
    const j = r.rows[0];
    return j ? { id: Number(j.id), item_id: Number(j.item_id), step: j.step, attempts: j.attempts } : null;
  }

  async get(id: number): Promise<(Job & { state: string; lease_until: string | null }) | null> {
    const r = await this.db.query<any>(`select id,item_id,step,attempts,state,lease_until from jobs where id=$1`, [id]);
    return r.rows[0] ? { ...r.rows[0], id: Number(r.rows[0].id), item_id: Number(r.rows[0].item_id) } : null;
  }

  /** Finish a running job once: a late or repeated result for a job that is no longer running is ignored. */
  async finish(id: number, result: unknown): Promise<boolean> {
    return this.db.transaction(async tx => {
      const r = await tx.query<any>(
        // a rerun asked while running: held again while its estimate waits, not run when it was declined (H24)
        `update jobs set state = case when coalesce(result->>'rerun','') <> 'true' then 'done'
             when ${WAITING_ESTIMATE} then 'held'
             when exists (select 1 from estimates e where e.id = jobs.estimate_id and e.state = 'declined') then 'done'
             else 'ready' end,
           result=$2, lease_until=null, error=null, wait_reason=null, updated_at=now()
         where id=$1 and state='running' returning item_id, step, attempts`, [id, JSON.stringify(result ?? null)]);
      if (!r.rows.length) return false;
      const j = r.rows[0];
      await tx.query(`insert into job_history(job_id,item_id,step,state,attempt,result) values($1,$2,$3,'done',$4,$5)`,
        [id, j.item_id, j.step, j.attempts, JSON.stringify(PRIVATE_RESULT.has(j.step) ? shownResult(j.step, result) : result ?? null)]);
      return true;
    });
  }

  /** A failed attempt: retried after a growing pause, parked as failed after maxAttempts. */
  async fail(id: number, error: string, maxAttempts: number, baseDelaySec = 5): Promise<'retry' | 'parked' | 'gone'> {
    return this.db.transaction(async tx => {
      const r = await tx.query<any>(`select item_id, step, attempts, state from jobs where id=$1 for update`, [id]);
      if (!r.rows.length || r.rows[0].state !== 'running') return 'gone';
      const j = r.rows[0];
      const park = j.attempts >= maxAttempts;
      const delay = baseDelaySec * 2 ** Math.max(0, j.attempts - 1);
      await tx.query(`update jobs set state=$2, error=$3, lease_until=null, run_after=now()+make_interval(secs=>$4), updated_at=now() where id=$1`,
        [id, park ? 'failed' : 'ready', error.slice(0, 300), park ? 0 : delay]);
      await tx.query(`insert into job_history(job_id,item_id,step,state,attempt,error) values($1,$2,$3,$4,$5,$6)`,
        [id, j.item_id, j.step, park ? 'failed' : 'retry', j.attempts, error.slice(0, 300)]);
      return park ? 'parked' : 'retry';
    });
  }

  /** The job waits for a stated reason (e.g. the daily limit); the attempt is not counted. */
  async wait(id: number, reason: string, detail?: string): Promise<void> {
    await this.db.query(`update jobs set state='waiting', wait_reason=$2, error=coalesce($3, error), attempts=greatest(attempts-1,0), lease_until=null, updated_at=now() where id=$1 and state='running'`, [id, reason, detail ?? null]);
  }

  /** The job goes back to ready without counting an attempt (e.g. an executor inbox was full). */
  async putBack(id: number, delaySec: number): Promise<void> {
    await this.db.query(`update jobs set state='ready', attempts=greatest(attempts-1,0), lease_until=null, run_after=now()+make_interval(secs=>$2), updated_at=now() where id=$1 and state='running'`, [id, delaySec]);
  }

  async lastError(itemId: number, step: string): Promise<string | null> {
    const r = await this.db.query<{ error: string }>(`select error from jobs where item_id=$1 and step=$2 order by id desc limit 1`, [itemId, step]);
    return r.rows[0]?.error ?? null;
  }

  async release(reason: string): Promise<number> {
    // the daily limit's words (its numbers, written at wait) are stale once it lets the job go
    const r = await this.db.query(`update jobs set state='ready', wait_reason=null, error=case when $1::text='daily_limit' then null else error end, run_after=now(), updated_at=now() where state='waiting' and wait_reason=$1`, [reason]);
    return r.affectedRows ?? 0;
  }

  /** Lease sweep: a job whose worker died is taken again after its lease ends. */
  async sweep(): Promise<number> {
    const r = await this.db.query(`update jobs set state='ready', lease_until=null, updated_at=now() where state='running' and lease_until < now()`);
    return r.affectedRows ?? 0;
  }

  async extend(id: number, seconds: number): Promise<void> {
    await this.db.query(`update jobs set lease_until=now()+make_interval(secs=>$2) where id=$1 and state='running'`, [id, seconds]);
  }

  /** A parked job is retried or dropped by the admin (Api.md: confirm). */
  async retry(id: number): Promise<boolean> {
    const r = await this.db.query(`update jobs set state='ready', attempts=0, run_after=now(), error=null, updated_at=now() where id=$1 and state='failed'`, [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  async drop(id: number): Promise<boolean> {
    const r = await this.db.query(`update jobs set state='dropped', updated_at=now() where id=$1 and state='failed'`, [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  /** Running jobs of the given steps, counted by step. */
  async runningByStep(steps: string[]): Promise<{ step: string; n: number }[]> {
    return (await this.db.query<{ step: string; n: number }>(`select step, count(*)::int n from jobs where state='running' and step = any($1) group by step`, [steps])).rows;
  }

  /** Drop a job whose run reached its estimate (any state). */
  async dropCapped(id: number): Promise<void> {
    await this.db.query(`update jobs set state='dropped', error='the run reached its estimate', updated_at=now() where id=$1`, [id]);
  }

  /** Jobs by state: all of them, or with `owner` only those of that user's own items (no side channel on others). */
  async counts(owner?: string): Promise<Record<string, number>> {
    const r = owner === undefined
      ? await this.db.query<{ state: string; n: number }>(`select state, count(*)::int n from jobs group by state`)
      : await this.db.query<{ state: string; n: number }>(`select j.state, count(*)::int n from jobs j join items i on i.id = j.item_id where i.owner = $1 group by j.state`, [owner]);
    const out: Record<string, number> = { ready: 0, running: 0, waiting: 0, failed: 0, done: 0 };
    for (const x of r.rows) out[x.state] = x.n;
    return out;
  }

  async parked(limit = 50): Promise<{ id: number; item_id: number; step: string; error: string | null; attempts: number }[]> {
    const r = await this.db.query<any>(`select id,item_id,step,error,attempts from jobs where state='failed' order by id desc limit $1`, [limit]);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id), item_id: Number(x.item_id) }));
  }

  async ofItem(itemId: number): Promise<{ id: number; step: string; state: string; attempts: number; error: string | null; wait_reason: string | null; result: unknown; updated_at: string }[]> {
    const r = await this.db.query<any>(`select id,step,state,attempts,error,wait_reason,result,updated_at from jobs where item_id=$1 order by id`, [itemId]);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id), result: shownResult(x.step, x.result) }));
  }

  async history(itemId: number): Promise<{ job_id: number; step: string; state: string; attempt: number; error: string | null; at: string }[]> {
    const r = await this.db.query<any>(`select job_id,step,state,attempt,error,at from job_history where item_id=$1 order by id`, [itemId]);
    return r.rows.map((x: any) => ({ ...x, job_id: Number(x.job_id) }));
  }

  /** Research jobs for a batch of items (one row per item, since (item_id, step) is unique). */
  async researchForItems(itemIds: number[]): Promise<Map<number, { id: number; state: string; wait_reason: string | null; error: string | null }>> {
    const out = new Map<number, { id: number; state: string; wait_reason: string | null; error: string | null }>();
    if (!itemIds.length) return out;
    const r = await this.db.query<any>(
      `select id, item_id, state, wait_reason, error from jobs where step='research' and item_id = any($1)`,
      [itemIds],
    );
    for (const x of r.rows) {
      out.set(Number(x.item_id), { id: Number(x.id), state: String(x.state), wait_reason: x.wait_reason ?? null, error: x.error ?? null });
    }
    return out;
  }
}
