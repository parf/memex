// Storage: shared purge helper. Removes one item everywhere memex keeps it.
// Used by Items.purge (Secrets.md) and Rewrites.undo/replace (M38).
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { purgeFromRuns } from './idea-runs.js';

type Q = PGlite | Transaction;

async function purgeTables(q: Q): Promise<string[]> {
  const r = await q.query<{ table_name: string }>(
    `select table_name from information_schema.columns where column_name='item_id' and table_schema='public' and table_name not in ('usage','research_references') order by table_name`);
  return r.rows.map(x => x.table_name);
}

/**
 * Remove one item everywhere: related, idea-runs, every table with item_id, usage nulled, children
 * unlinked, and the item row itself. The caller's transaction wraps the call.
 * Also clears dangling replacement pointers in both directions.
 */
export async function purgeItem(q: Q, id: number): Promise<boolean> {
  const item = await q.query<{ extra: any }>(`select extra from items where id=$1`, [id]);
  if (!item.rows.length) return false;
  const extra = item.rows[0].extra;

  // Direction 1: this item IS a replacement → clear replaced_by/replaced_kind on its original.
  // For rewrites: extra.rewrite.of is the original id.
  if (extra?.rewrite?.of) {
    await q.query(`update items set extra = extra - 'replaced_by' - 'replaced_kind' where id=$1`, [Number(extra.rewrite.of)]);
  }
  // For reports or any replacement: find the original that points to this item via replaced_by.
  await q.query(
    `update items set extra = extra - 'replaced_by' - 'replaced_kind'
     where (extra->>'replaced_by')::int = $1`, [id]);

  // Direction 2: this item IS an original with a replacement → clear rewrite.of on the replacement.
  if (extra?.replaced_by) {
    const rplId = Number(extra.replaced_by);
    const rpl = await q.query<{ extra: any }>(`select extra from items where id=$1`, [rplId]);
    if (rpl.rows[0]?.extra?.rewrite?.of) {
      await q.query(`update items set extra = extra #- '{rewrite,of}' where id=$1`, [rplId]);
    }
  }

  await q.query(`delete from related where other_id=$1`, [id]);
  await purgeFromRuns(q, id);
  for (const t of await purgeTables(q)) await q.query(`delete from ${t} where item_id=$1`, [id]);
  await q.query(`update usage set item_id=null where item_id=$1`, [id]);
  await q.query(`update items set parent_id=null where parent_id=$1`, [id]);
  await q.query(`delete from items where id=$1`, [id]);
  return true;
}

export { purgeTables };
