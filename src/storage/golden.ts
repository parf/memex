// Storage: golden runs (H49). One row per scoring of a golden set: while it runs it is 'running'; it ends
// 'complete', 'incomplete' (the daily limit or a failed call stopped it) or 'interrupted' (the process
// stopped). A row keeps its partial result; nothing resumes a run.
import type { PGlite } from '@electric-sql/pglite';

export type GoldenKind = 'items' | 'search';
export type GoldenState = 'running' | 'complete' | 'incomplete' | 'interrupted';

export interface GoldenRun {
  id: number; kind: GoldenKind; set_name: string; set_hash: string; cases: number; state: GoldenState;
  scores: Record<string, unknown> | null; misses: unknown[] | null; model: string | null; instruction: string | null;
  weights: Record<string, unknown> | null; cost_usd: number; started_by: string; started_at: string; finished_at: string | null; note: string | null;
}

export class GoldenRuns {
  constructor(private db: PGlite) {}

  async start(r: { kind: GoldenKind; setName: string; setHash: string; cases: number; model: string | null; instruction: string | null; weights: Record<string, unknown> | null; by: string }): Promise<number> {
    const x = await this.db.query<{ id: number }>(`insert into golden_runs(kind,set_name,set_hash,cases,model,instruction,weights,started_by) values($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [r.kind, r.setName, r.setHash, r.cases, r.model, r.instruction, r.weights ? JSON.stringify(r.weights) : null, r.by]);
    return Number(x.rows[0].id);
  }

  /** The result so far, written as the run goes (a stop keeps it). */
  async progress(id: number, scores: Record<string, unknown>, misses: unknown[], costUsd: number): Promise<void> {
    await this.db.query(`update golden_runs set scores=$2, misses=$3, cost_usd=$4 where id=$1`, [id, JSON.stringify(scores), JSON.stringify(misses), costUsd]);
  }

  async setModel(id: number, model: string | null): Promise<void> {
    await this.db.query(`update golden_runs set model=$2 where id=$1`, [id, model]);
  }

  async finish(id: number, state: Exclude<GoldenState, 'running'>, note: string | null = null): Promise<void> {
    await this.db.query(`update golden_runs set state=$2, note=$3, finished_at=now() where id=$1 and state='running'`, [id, state, note]);
  }

  /** At start: a run left going by a stopped process ends 'interrupted', with its partial result kept. */
  async interruptRunning(): Promise<number> {
    const r = await this.db.query(`update golden_runs set state='interrupted', note='the process stopped during the run', finished_at=now() where state='running'`);
    return r.affectedRows ?? 0;
  }

  async running(): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(`select id from golden_runs where state='running' order by id desc limit 1`);
    return r.rows[0] ? Number(r.rows[0].id) : null;
  }

  async get(id: number): Promise<GoldenRun | null> {
    const r = await this.db.query<any>(`select * from golden_runs where id=$1`, [id]);
    return r.rows[0] ? row(r.rows[0]) : null;
  }

  async history(limit = 20, kind?: GoldenKind): Promise<GoldenRun[]> {
    const r = await this.db.query<any>(`select * from golden_runs where ($2::text is null or kind=$2) order by id desc limit $1`, [Math.max(1, Math.min(limit, 200)), kind ?? null]);
    return r.rows.map(row);
  }
}

const row = (x: any): GoldenRun => ({ ...x, id: Number(x.id), cases: Number(x.cases), cost_usd: Number(x.cost_usd),
  started_at: String(x.started_at instanceof Date ? x.started_at.toISOString() : x.started_at),
  finished_at: x.finished_at ? String(x.finished_at instanceof Date ? x.finished_at.toISOString() : x.finished_at) : null });
