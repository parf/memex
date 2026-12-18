// Storage: research references (M42 part 2). Each reference is a source the research run cited.
import type { PGlite } from '@electric-sql/pglite';

export interface ResearchReference {
  n: number;
  url: string;
  title: string;
  read_at: string | null;
  passages: string[];
  item_id: number | null;
}

export class References {
  constructor(private db: PGlite) {}

  async save(runId: number, reportId: number, refs: ResearchReference[]): Promise<void> {
    await this.db.query(`delete from research_references where run_id = $1`, [runId]);
    for (const ref of refs) {
      await this.db.query(
        `insert into research_references(run_id, n, report_id, url, title, read_at, passages, item_id)
         values($1,$2,$3,$4,$5,$6,$7,$8)`,
        [runId, ref.n, reportId, ref.url, ref.title, ref.read_at, JSON.stringify(ref.passages), ref.item_id]);
    }
  }

  async ofRun(runId: number): Promise<ResearchReference[]> {
    const r = await this.db.query<any>(
      `select n, url, title, read_at, passages, item_id from research_references
       where run_id = $1 order by n`, [runId]);
    return r.rows.map((row: any) => ({
      n: Number(row.n),
      url: row.url,
      title: row.title,
      read_at: row.read_at,
      passages: row.passages ?? [],
      item_id: row.item_id === null ? null : Number(row.item_id),
    }));
  }
}
