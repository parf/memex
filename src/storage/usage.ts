// Storage: the usage record (Models.md): every model call and fetch, never the text.
import type { PGlite } from '@electric-sql/pglite';

export interface UsageEntry {
  purpose: string; model?: string | null; cost: number; inputChars?: number | null;
  cut?: boolean; itemId?: number | null; messageId?: string | null; jobId?: number | null; instruction?: string | null;
  /** the principal the call was made for (a granted agent's query vector, D57) */
  principal?: string | null;
}

export class Usage {
  constructor(private db: PGlite) {}

  async record(u: UsageEntry): Promise<void> {
    await this.db.query(`insert into usage(purpose,model,cost_usd,input_chars,cut,item_id,bus_message_id,job_id,instruction,principal) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [u.purpose, u.model ?? null, u.cost, u.inputChars ?? null, u.cut ?? false, u.itemId ?? null, u.messageId ?? null, u.jobId ?? null, u.instruction ?? null, u.principal ?? null]);
  }

  /**
   * Reserve money for one paid call before it is made (H47), atomically against the daily limit:
   * today's spending plus open reservations plus this one must stay within the limit.
   */
  async reserve(jobId: number, itemId: number | null, purpose: string, amount: number, limit: number,
    ceiling?: { usd: number; since: string; purposes?: string[] }): Promise<boolean | 'capped'> {
    const r = await this.reserveOne(jobId, null, itemId, purpose, amount, limit, ceiling);
    return typeof r === 'number' ? true : r;
  }

  /** M37: a run's own call (no job, no item); the reservation's id, to settle it when the call is back. */
  async reserveForRun(run: number, purpose: string, amount: number, limit: number,
    ceiling: { usd: number; since: string; purposes?: string[] }): Promise<number | false | 'capped'> {
    return this.reserveOne(null, run, null, purpose, amount, limit, ceiling);
  }

  async settleReservation(id: number): Promise<void> {
    await this.db.query(`update reservations set settled_at=now() where id=$1 and settled_at is null`, [id]);
  }

  private async reserveOne(jobId: number | null, run: number | null, itemId: number | null, purpose: string, amount: number, limit: number,
    ceiling?: { usd: number; since: string; purposes?: string[] }): Promise<number | false | 'capped'> {
    return this.db.transaction(async tx => {
      await tx.query(`lock table reservations in exclusive mode`);
      const r = await tx.query<{ s: number; o: number }>(
        `select (select coalesce(sum(cost_usd),0) from usage where at::date = now()::date)::float8 s,
                (select coalesce(sum(amount_usd),0) from reservations where settled_at is null and at::date = now()::date)::float8 o`);
      const { s, o } = r.rows[0];
      if (Number(s) + Number(o) + amount > limit + 1e-12) return false;
      // M31: a run's ceiling (its confirmed cost), checked under the same lock, so calls in flight cannot overshoot it;
      // M37: a run of several steps counts the purposes of all of them
      if (ceiling) {
        const c = await tx.query<{ s: number; o: number }>(
          `select (select coalesce(sum(cost_usd),0) from usage where purpose = any($1::text[]) and at >= $2)::float8 s,
                  (select coalesce(sum(amount_usd),0) from reservations where purpose = any($1::text[]) and settled_at is null and at >= $2)::float8 o`,
          [ceiling.purposes ?? [purpose], ceiling.since]);
        if (Number(c.rows[0].s) + Number(c.rows[0].o) + amount > ceiling.usd + 1e-9) return 'capped';
      }
      const ins = await tx.query<{ id: number }>(`insert into reservations(job_id,run,item_id,purpose,amount_usd) values($1,$2,$3,$4,$5) returning id::int id`,
        [jobId, run, itemId, purpose, amount]);
      return ins.rows[0].id;
    });
  }

  /** Settle a job's reservations: the real cost is in the usage record from now on. */
  async settle(jobId: number): Promise<void> {
    await this.db.query(`update reservations set settled_at=now() where job_id=$1 and settled_at is null`, [jobId]);
  }

  /** Reservations of jobs that are no longer running (a crash, a lost result) are released. */
  async settleOrphans(): Promise<number> {
    // a run's own call (M37: joining, pairs) has no job: it is released when settled, or by this sweep once
    // far older than its longest call (a core restart in the middle of one)
    const r = await this.db.query(`update reservations r set settled_at=now() where settled_at is null
      and ((r.job_id is not null and not exists (select 1 from jobs j where j.id=r.job_id and j.state='running'))
        or (r.job_id is null and r.at < now() - interval '20 minutes'))`);
    return r.affectedRows ?? 0;
  }

  /** M38: the mean cost per 1000 input characters of one purpose's calls in the last `days` days, and how many calls. */
  async perKChars(purpose: string, days = 7): Promise<{ rate: number | null; n: number }> {
    const r = await this.db.query<{ c: number; ch: number; n: number }>(`select coalesce(sum(cost_usd),0)::float8 c, coalesce(sum(input_chars),0)::float8 ch, count(*)::int n
      from usage where purpose=$1 and input_chars > 0 and at > now() - make_interval(days=>$2)`, [purpose, days]);
    const { c, ch, n } = r.rows[0];
    return { rate: Number(ch) > 0 ? Number(c) / Number(ch) * 1000 : null, n: Number(n) };
  }

  async reservedOpen(): Promise<number> {
    const r = await this.db.query<{ o: number }>(`select coalesce(sum(amount_usd),0)::float8 o from reservations where settled_at is null and at::date = now()::date`);
    return Number(r.rows[0].o);
  }

  async summary(days = 7): Promise<{ day: string; purpose: string; calls: number; cost_usd: number }[]> {
    const r = await this.db.query<any>(`select at::date::text as day, purpose, count(*)::int calls, sum(cost_usd)::float8 cost_usd from usage
      where at > now() - make_interval(days=>$1) group by 1,2 order by 1 desc, 2`, [days]);
    return r.rows;
  }

  /** M42: what one job's calls cost so far (every attempt): a retried run gets only the rest of its ceiling. */
  async costOfJob(jobId: number): Promise<number> {
    const r = await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where job_id=$1`, [jobId]);
    return Number(r.rows[0].s);
  }

  async costOfItems(ids: number[]): Promise<number> {
    if (!ids.length) return 0;
    const r = await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where item_id = any($1)`, [ids]);
    return Number(r.rows[0].s);
  }

  async spentToday(): Promise<number> {
    const r = await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where at::date = now()::date`);
    return Number(r.rows[0].s);
  }

  async ofItem(itemId: number): Promise<{ at: string; purpose: string; model: string | null; cost_usd: number; bus_message_id: string | null; cut: boolean; instruction: string | null }[]> {
    const r = await this.db.query<any>(`select at,purpose,model,cost_usd,bus_message_id,cut,instruction from usage where item_id=$1 order by id`, [itemId]);
    return r.rows;
  }

  /** What every model call of the last 7 days cost. */
  async spentLastWeek(): Promise<number> {
    return (await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where at > now() - interval '7 days'`)).rows[0].s;
  }

  /** Candidates that could not be ingested in the last day. */
  async failedIngestLastDay(): Promise<number> {
    return (await this.db.query<{ n: number }>(`select count(*)::int n from failed_ingest where at > now() - interval '1 day'`)).rows[0].n;
  }

  /** What calls of one purpose made for one principal cost since a time (a golden search run's query vectors). */
  async spentFor(principal: string, purpose: string, since: string): Promise<number> {
    return Number((await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where principal=$1 and purpose=$2 and at >= $3`, [principal, purpose, since])).rows[0].s);
  }

  /** A candidate that could not be ingested leaves a record, so the upstream can still be told "received" (H42). */
  async couldNotIngest(source: string, key: string | null, reason: string, messageId?: string | null): Promise<void> {
    await this.db.query(`insert into failed_ingest(source,source_key,reason,bus_message_id) values($1,$2,$3,$4)`, [source, key, reason.slice(0, 300), messageId ?? null]);
  }
}
