// Storage: research references (M42 part 2). Each reference is a source the research run cited.
import type { PGlite } from '@electric-sql/pglite';
import { turns } from '../core/turn.js';
import { purgeItem } from './purge.js';

export interface ResearchReference {
  n: number;
  url: string;
  title: string;
  read_at: string | null;
  passages: string[];
  item_id: number | null;
}

// A research page item a person touched: starred, voted, shared, in an IDEA, linked from a non-report item,
// person-picked tags/summary/category, a person's note, or a person's route choice.
const PERSON_TOUCHED_SQL = `
  exists (select 1 from user_state us where us.item_id = i.id and us.starred)
  or exists (select 1 from votes v where v.item_id = i.id)
  or exists (select 1 from item_shares sh where sh.item_id = i.id)
  or exists (select 1 from idea_items ii where ii.item_id = i.id)
  or exists (select 1 from related r where r.other_id = i.id and r.how <> 'vector'
     and not exists (select 1 from items ri where ri.id = r.item_id and ri.kind = 'report' and ri.source = 'research'))
  or (i.extra #>> '{enrich,summarize,by_person}') is not null
  or (i.extra #>> '{enrich,categorize,by_person}') is not null
  or (i.extra #>> '{note}') is not null
  or (i.extra #>> '{route,by_person}')::boolean is true
`;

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

  async backfill(): Promise<{ runs: number; refs: number; pages: number; kept: number }> {
    const runs = await this.db.query<{ id: number; report_item: number }>(
      `select r.id, r.report_item from research_runs r
       where r.report_item is not null
         and not exists (select 1 from research_references rr where rr.run_id = r.id)
       order by r.id`);
    let refCount = 0;
    const turn = turns();
    for (const run of runs.rows) {
      await turn();
      const rep = await this.db.query<{ extra: any; body: string | null }>(`select extra, body from items where id=$1`, [run.report_item]);
      const reportBody = rep.rows[0]?.body ?? '';
      const citations: { url?: string; title?: string; read_at?: string | null; passages?: string[]; item_id?: number | null }[]
        = Array.isArray(rep.rows[0]?.extra?.citations) ? rep.rows[0].extra.citations : [];
      for (const [i, c] of citations.entries()) {
        if (!c.url) continue;
        let passages = (c.passages ?? []).slice(0, 3).map(x => String(x).slice(0, 400));
        if (!passages.length) {
          const m = /^memex:item\/(\d+)$/.exec(c.url);
          if (m) {
            const pageItem = await this.db.query<{ body: string | null }>(`select body from items where id=$1`, [Number(m[1])]);
            if (pageItem.rows[0]?.body) passages = extractPassages(reportBody, pageItem.rows[0].body);
          }
        }
        await this.db.query(
          `insert into research_references(run_id, n, report_id, url, title, read_at, passages, item_id)
           values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
          [run.id, i + 1, run.report_item, c.url, c.title ?? '', c.read_at ?? null,
           JSON.stringify(passages), c.item_id ?? null]);
        refCount++;
      }
    }
    const purgeable = await this.db.query<{ id: number }>(
      `select i.id from items i where i.kind='page' and i.source='research' and not (${PERSON_TOUCHED_SQL})`);
    for (const p of purgeable.rows) { await purgeItem(this.db, p.id); await turn(); }
    const kept = await this.db.query<{ cnt: string }>(
      `select count(*)::text as cnt from items where kind='page' and source='research'`);
    return { runs: runs.rows.length, refs: refCount, pages: purgeable.rows.length, kept: Number(kept.rows[0]?.cnt ?? 0) };
  }

  async backfillDry(): Promise<{ runs: number; refs: number; pages: number; kept: number }> {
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
      `select count(*)::text as cnt from items i where i.kind='page' and i.source='research' and not (${PERSON_TOUCHED_SQL})`);
    const kept = await this.db.query<{ cnt: string }>(
      `select count(*)::text as cnt from items i where i.kind='page' and i.source='research' and (${PERSON_TOUCHED_SQL})`);
    return { runs: Number(runs.rows[0]?.cnt ?? 0), refs: Number(refs.rows[0]?.cnt ?? 0), pages: Number(pages.rows[0]?.cnt ?? 0), kept: Number(kept.rows[0]?.cnt ?? 0) };
  }

  async ofRun(runId: number): Promise<ResearchReference[]> {
    const r = await this.db.query<any>(
      `select n, url, title, read_at, passages, item_id from research_references
       where run_id = $1 order by n`, [runId]);
    return r.rows.map(mapRefRow);
  }

  async ofReport(reportId: number): Promise<ResearchReference[]> {
    const r = await this.db.query<any>(
      `select n, url, title, read_at, passages, item_id from research_references
       where report_id = $1 order by n`, [reportId]);
    return r.rows.map(mapRefRow);
  }
}

function mapRefRow(row: any): ResearchReference {
  return {
    n: Number(row.n),
    url: row.url,
    title: row.title,
    read_at: row.read_at instanceof Date ? row.read_at.toISOString() : (row.read_at ?? null),
    passages: row.passages ?? [],
    item_id: row.item_id === null ? null : Number(row.item_id),
  };
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length > 10);
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

export function extractPassages(reportBody: string, pageBody: string): string[] {
  const reportSentences = sentences(reportBody);
  const pageSentences = sentences(pageBody);
  if (!reportSentences.length || !pageSentences.length) return [];
  const reportNorms = reportSentences.map(normalize);
  const scored: { sentence: string; score: number }[] = [];
  for (const ps of pageSentences) {
    const pNorm = normalize(ps);
    const pWords = new Set(pNorm.split(' ').filter(w => w.length > 3));
    if (pWords.size < 2) continue;
    let best = 0;
    for (const rn of reportNorms) {
      const rWords = new Set(rn.split(' ').filter(w => w.length > 3));
      let overlap = 0;
      for (const w of pWords) if (rWords.has(w)) overlap++;
      const score = overlap / Math.max(pWords.size, 1);
      if (score > best) best = score;
    }
    if (best > 0.3) scored.push({ sentence: ps, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3).map(s => s.sentence.slice(0, 400));
}
