// Storage: research references (M42 part 2). Each reference is a source the research run cited.
import type { PGlite } from '@electric-sql/pglite';
import { purgeItem } from './purge.js';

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

  async backfill(): Promise<{ runs: number; refs: number; pages: number }> {
    const runs = await this.db.query<{ id: number; report_item: number }>(
      `select r.id, r.report_item from research_runs r
       where r.report_item is not null
         and not exists (select 1 from research_references rr where rr.run_id = r.id)
       order by r.id`);
    let refCount = 0;
    for (const run of runs.rows) {
      const rep = await this.db.query<{ extra: any }>(`select extra from items where id=$1`, [run.report_item]);
      const citations: { url?: string; title?: string; read_at?: string | null; passages?: string[]; item_id?: number | null }[]
        = Array.isArray(rep.rows[0]?.extra?.citations) ? rep.rows[0].extra.citations : [];
      for (const [i, c] of citations.entries()) {
        if (!c.url) continue;
        await this.db.query(
          `insert into research_references(run_id, n, report_id, url, title, read_at, passages, item_id)
           values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
          [run.id, i + 1, run.report_item, c.url, c.title ?? '', c.read_at ?? null,
           JSON.stringify((c.passages ?? []).slice(0, 3).map(x => String(x).slice(0, 400))),
           c.item_id ?? null]);
        refCount++;
      }
    }
    const pageRows = await this.db.query<{ id: number }>(
      `select id from items where kind='page' and source='research'`);
    for (const p of pageRows.rows) await purgeItem(this.db, p.id);
    return { runs: runs.rows.length, refs: refCount, pages: pageRows.rows.length };
  }

  async backfillDry(): Promise<{ runs: number; refs: number; pages: number }> {
    const runs = await this.db.query<{ cnt: string }>(
      `select count(*)::text as cnt from research_runs r
       where r.report_item is not null
         and not exists (select 1 from research_references rr where rr.run_id = r.id)`);
    const refs = await this.db.query<{ cnt: string }>(
      `select coalesce(sum(jsonb_array_length(coalesce(i.extra->'citations', '[]'::jsonb))), 0)::text as cnt
       from research_runs r join items i on i.id = r.report_item
       where r.report_item is not null
         and not exists (select 1 from research_references rr where rr.run_id = r.id)`);
    const pages = await this.db.query<{ cnt: string }>(
      `select count(*)::text as cnt from items where kind='page' and source='research'`);
    return { runs: Number(runs.rows[0]?.cnt ?? 0), refs: Number(refs.rows[0]?.cnt ?? 0), pages: Number(pages.rows[0]?.cnt ?? 0) };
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
