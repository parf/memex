// Storage: research requests (M39). A request is not a document: archived from arrival,
// never enriched, excluded from feed/search/counts. Its report takes its place.
import type { PGlite } from '@electric-sql/pglite';
import { PURE_REQUEST_SQL } from '../core/model.js';

export class Requests {
  constructor(private db: PGlite) {}

  /**
   * Dismiss a failed request: keep it archived, mark state dismissed.
   * Returns true when the item existed and was dismissed.
   */
  async dismiss(id: number): Promise<boolean> {
    const r = await this.db.query(
      `update items set extra = jsonb_set(extra, '{research,state}', '"dismissed"'::jsonb), updated_at=now()
       where id=$1 and (extra->>'research' is not null)
         -- a suggestion goes from any item (a request or a page triage marked); a failed or open run from a request
         and (extra->'research'->>'state' = 'suggested'
           or (research_marker and extra->'research'->>'state' in ('failed','capped','choose','narrow')))`,
      [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  /**
   * Retry a failed request: reset state to 'queued' so the job scheduler picks it up.
   * The caller must requeue the research job.
   * Returns true when the item existed and was reset.
   */
  async retry(id: number): Promise<boolean> {
    // a run that stopped early but wrote its report is done: a retry would pay for a second report (Research again is
    // the owner's explicit action for that)
    const r = await this.db.query(
      `update items set extra = jsonb_set(extra, '{research,state}', '"queued"'::jsonb), updated_at=now()
       where id=$1 and research_marker and (extra->>'research' is not null)
         and extra->'research'->>'state' in ('failed','capped')
         and not (extra->'research'->>'state' = 'capped' and extra->'research'->>'report' is not null)`,
      [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  /**
   * Active and failed research requests visible to the given principal.
   * Returns items whose research.state is queued, running, suggested, failed or capped.
   */
  async active(owner: string, limit = 50): Promise<{ id: number; title: string; body: string; state: string; reason: string | null; created_at: string; limit_wait: string | null;
    name?: string | null; candidates?: unknown; total?: number | null }[]> {
    // limit_wait: the run's job waits for the daily limit (its words in numbers), though the request reads running
    const r = await this.db.query<any>(
      `select id, title, body, extra->'research'->>'state' as state,
              extra->'research'->>'reason' as reason, created_at,
              extra->'research'->>'name' as name, extra->'research'->'candidates' as candidates, (extra->'research'->>'total')::int as total,
              (select coalesce(j.error, 'Daily limit reached. Raise the limit in Settings or retry tomorrow.') from jobs j
                where j.item_id = items.id and j.step = 'research' and j.state = 'waiting' and j.wait_reason = 'daily_limit'
                order by j.id desc limit 1) as limit_wait
       from items
       where ${PURE_REQUEST_SQL}
         and owner = $1
         and extra->'research'->>'state' in ('queued','running','suggested','failed','capped','choose','narrow')
         -- a run that stopped early but wrote its report is done, not failed (its report took the request's place)
         and not (extra->'research'->>'state' = 'capped' and extra->'research'->>'report' is not null)
       order by created_at desc limit $2`,
      [owner, limit]);
    return r.rows.map((row: any) => ({ ...row, id: Number(row.id) }));
  }

  /**
   * Start-up migration: archive every stored research request that isn't archived yet,
   * strip enrichment data (summary, tags, categories), idempotent. Returns the count.
   */
  async archiveStored(batch = 500): Promise<number> {
    let total = 0;
    for (;;) {
      // Clear stale markers on joined conversations (pre-M39 join left research_marker true)
      await this.db.query(
        `update items set research_marker=false, extra = extra - 'short_request' - 'research', updated_at=now()
         where research_marker and archived_at is null and extra->'chat' ? 'joined'`);
      // M43: a request is out of the index too (noindex=request) and keeps no vectors
      const r = await this.db.query<{ id: number }>(
        `update items set
           archived_at = coalesce(archived_at, now()),
           noindex = coalesce(noindex, 'request'),
           extra = extra #- '{enrich,summarize}' #- '{enrich,categorize}',
           updated_at = now()
         where id in (select id from items where ${PURE_REQUEST_SQL} and (archived_at is null or noindex is null) limit $1)
         returning id`, [batch]);
      if (r.rows.length) {
        const ids = r.rows.map(x => Number(x.id));
        await this.db.query(`delete from chunks where item_id = any($1::bigint[])`, [ids]);
        await this.db.query(`delete from related where (item_id = any($1::bigint[]) or other_id = any($1::bigint[])) and how = 'vector'`, [ids]);
      }
      total += r.rows.length;
      if (r.rows.length < batch) break;
    }
    return total;
  }

  /** M53: every research report (not a fork note), newest first, for the mixed-subject listing; it reads only. */
  async reports(): Promise<{ id: number; title: string; body: string; archived: boolean }[]> {
    const r = await this.db.query<{ id: number; title: string; body: string; archived: boolean }>(
      `select id::int id, title, body, archived_at is not null archived from items where kind='report' and source='research' and not (extra ? 'fork') order by id desc`);
    return r.rows;
  }
}
