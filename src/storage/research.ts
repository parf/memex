// Storage: research runs (Research.md): request, who started it and how, subject, state, references, report.
import type { PGlite } from '@electric-sql/pglite';

export interface RunRow {
  id: number; item_id: number; started_by: string; how: string; subject: string; mode: string; state: string;
  report_item: number | null; refs: { item_id: number; url: string }[]; note: string | null; created_at: string; finished_at: string | null;
}

export class Runs {
  constructor(private db: PGlite) {}

  async start(itemId: number, startedBy: string, how: string, subject: string, mode: string): Promise<number> {
    const r = await this.db.query<{ id: number }>(`insert into research_runs(item_id,started_by,how,subject,mode) values($1,$2,$3,$4,$5) returning id`,
      [itemId, startedBy, how, subject, mode]);
    return Number(r.rows[0].id);
  }

  /** The running run of an item, if any (a repeated job attempt continues the same run). */
  async running(itemId: number): Promise<RunRow | null> {
    const r = await this.db.query<any>(`select * from research_runs where item_id=$1 and state='running' order by id desc limit 1`, [itemId]);
    return r.rows[0] ? norm(r.rows[0]) : null;
  }

  async finish(id: number, state: 'done' | 'failed' | 'capped', reportItem: number | null, refs: { item_id: number; url: string }[], note?: string): Promise<void> {
    await this.db.query(`update research_runs set state=$2, report_item=$3, refs=$4, note=$5, finished_at=now() where id=$1`,
      [id, state, reportItem, JSON.stringify(refs), note ?? null]);
  }

  async ofItem(itemId: number): Promise<RunRow[]> {
    const r = await this.db.query<any>(`select * from research_runs where item_id=$1 order by id`, [itemId]);
    return r.rows.map(norm);
  }

  async get(id: number): Promise<RunRow | null> {
    const r = await this.db.query<any>(`select * from research_runs where id=$1`, [id]);
    return r.rows[0] ? norm(r.rows[0]) : null;
  }

  /** What a run cost: the sum of its usage entries (the research job's calls and its fetch jobs). */
  async cost(id: number): Promise<number> {
    const r = await this.db.query<{ s: number }>(
      `select coalesce(sum(u.cost_usd),0)::float8 s from usage u join research_runs rr on rr.id=$1
       where u.item_id = rr.item_id and u.purpose in ('research','research-link','research-pick','fetch') and u.at >= rr.created_at
         and (rr.finished_at is null or u.at <= rr.finished_at + interval '5 seconds')`, [id]);
    return Number(r.rows[0].s);
  }
}

function norm(x: any): RunRow {
  return { ...x, id: Number(x.id), item_id: Number(x.item_id), report_item: x.report_item === null ? null : Number(x.report_item) };
}
