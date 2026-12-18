// Storage: research requests (M39). A request is not a document: archived from arrival,
// never enriched, excluded from feed/search/counts. Its report takes its place.
import type { PGlite } from '@electric-sql/pglite';

export class Requests {
  constructor(private db: PGlite) {}

  /**
   * Dismiss a failed request: keep it archived, mark state dismissed.
   * Returns true when the item existed and was dismissed.
   */
  async dismiss(id: number): Promise<boolean> {
    const r = await this.db.query(
      `update items set extra = jsonb_set(extra, '{research,state}', '"dismissed"'::jsonb), updated_at=now()
       where id=$1 and research_marker and (extra->>'research' is not null)
         and extra->'research'->>'state' in ('failed','capped')`,
      [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  /**
   * Retry a failed request: reset state to 'queued' so the job scheduler picks it up.
   * The caller must requeue the research job.
   * Returns true when the item existed and was reset.
   */
  async retry(id: number): Promise<boolean> {
    const r = await this.db.query(
      `update items set extra = jsonb_set(extra, '{research,state}', '"queued"'::jsonb), updated_at=now()
       where id=$1 and research_marker and (extra->>'research' is not null)
         and extra->'research'->>'state' in ('failed','capped')`,
      [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  /**
   * Start-up migration: archive every stored research request that isn't archived yet,
   * strip enrichment data (summary, tags, categories), idempotent. Returns the count.
   */
  async archiveStored(batch = 500): Promise<number> {
    let total = 0;
    for (;;) {
      // Skip joined conversations (extra.chat.joined): a pre-M39 join left research_marker
      // true on the row even though the item is a conversation, not a request.
      // Also clear the stale marker on those rows so they behave correctly going forward.
      await this.db.query(
        `update items set research_marker=false, extra = extra - 'short_request' - 'research', updated_at=now()
         where research_marker and archived_at is null and extra->'chat' ? 'joined'`);
      const r = await this.db.query<{ id: number }>(
        `update items set
           archived_at = coalesce(archived_at, now()),
           extra = extra #- '{enrich,summarize}' #- '{enrich,categorize}',
           updated_at = now()
         where research_marker and archived_at is null
         returning id`);
      total += r.rows.length;
      if (r.rows.length < batch) break;
    }
    return total;
  }
}
