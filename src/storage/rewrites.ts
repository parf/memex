// Storage: rewrite lifecycle (M38 track B). Thin wrapper over the generic Replacements primitive.
// A Rewrite makes a clean copy of an item as a NEW item; the original is archived and links to the
// rewrite; undo removes the rewrite and unarchives the original.
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { requeue, type JobSpec } from './items.js';
import { purgeItem } from './purge.js';
import { contentHash } from '../core/hash.js';
import { ReplacementConflict, takePlaceTx, undoTx, snapshotCarryOver, applyCarryOver } from './replacements.js';

type Q = PGlite | Transaction;

export { ReplacementConflict as RewriteConflict };

export interface RewriteExtra {
  of: number;
  model: string;
  instruction: string;
  lang: string;
  length: string;
  how: string | null;
  check: string[];
  original_hash: string;
  stale?: true;
}

export interface CreateInput {
  title: string;
  body: string;
  rewrite: RewriteExtra;
}

export class Rewrites {
  constructor(private db: PGlite) {}

  async create(originalId: number, input: CreateInput, jobs: JobSpec[] = []): Promise<number> {
    return this.db.transaction(async tx => {
      const orig = await lockItem(tx, originalId);
      if (!orig) throw new ReplacementConflict(originalId, 'item not found');
      if (orig.extra?.rewrite) throw new ReplacementConflict(originalId, 'is itself a rewrite');
      if (orig.extra?.replaced_by) {
        const live = await tx.query(`select 1 from items where id=$1`, [Number(orig.extra.replaced_by)]);
        if (live.rows.length) throw new ReplacementConflict(originalId, 'already has a live replacement');
      }
      if (orig.content_hash !== input.rewrite.original_hash)
        throw new ReplacementConflict(originalId, 'content changed since the rewrite was built');

      const newId = await insertRewrite(tx, orig, input, jobs);
      await takePlaceTx(tx, originalId, newId, 'rewrite');
      return newId;
    });
  }

  /**
   * The rewrite made again: a stale one from the original, or (again) the current one rewritten from its own text,
   * which must still be the original's rewrite with the text the job read. One transaction; its chat thread and the
   * notes under it move to the new rewrite, what people set carries over.
   */
  async replace(oldRewriteId: number, input: CreateInput, jobs: JobSpec[] = [], opt: { again?: { fromHash: string } } = {}): Promise<number> {
    return this.db.transaction(async tx => {
      const old = await lockItem(tx, oldRewriteId);
      if (!old) throw new ReplacementConflict(oldRewriteId, 'rewrite not found');
      if (!old.extra?.rewrite) throw new ReplacementConflict(oldRewriteId, 'not a rewrite');
      if (opt.again) {
        if (old.extra.rewrite.stale) throw new ReplacementConflict(oldRewriteId, 'rewrite is stale');
        if (old.content_hash !== opt.again.fromHash) throw new ReplacementConflict(oldRewriteId, 'the rewrite changed since the job read it');
      } else if (!old.extra.rewrite.stale) throw new ReplacementConflict(oldRewriteId, 'rewrite is not stale');

      const originalId = Number(old.extra.rewrite.of);
      const orig = await lockItem(tx, originalId);
      if (!orig) throw new ReplacementConflict(originalId, 'original not found');
      if (Number(orig.extra?.replaced_by) !== oldRewriteId || orig.extra?.replaced_kind !== 'rewrite')
        throw new ReplacementConflict(originalId, 'it is not the current rewrite');
      if (orig.content_hash !== input.rewrite.original_hash)
        throw new ReplacementConflict(originalId, 'content changed since the rewrite was built');

      const oldState = await snapshotCarryOver(tx, oldRewriteId);
      // the new rewrite takes the key (unique per source) before the old one goes, so its thread can move first
      await tx.query(`update items set source_key = source_key || ':replaced:' || id::text where id=$1`, [oldRewriteId]);
      const newId = await insertRewrite(tx, orig, input, jobs);
      await moveThreadTx(tx, oldRewriteId, newId);
      await purgeItem(tx, oldRewriteId);
      await applyCarryOver(tx, newId, oldState);
      await tx.query(
        `update items set extra = extra || jsonb_build_object('replaced_by', $2::int, 'replaced_kind', 'rewrite'), updated_at=now() where id=$1`,
        [originalId, newId]);
      return newId;
    });
  }

  async undo(rewriteId: number): Promise<number> {
    return this.db.transaction(async tx => {
      const originalId = await undoTx(tx, rewriteId);
      await moveThreadTx(tx, rewriteId, originalId);
      await purgeItem(tx, rewriteId);
      return originalId;
    });
  }

  async of(originalId: number): Promise<{ id: number; stale: boolean } | null> {
    const r = await this.db.query<{ replaced_by: number; replaced_kind: string }>(
      `select (extra->>'replaced_by')::int replaced_by, extra->>'replaced_kind' replaced_kind
       from items where id=$1 and extra ? 'replaced_by'`, [originalId]);
    if (!r.rows.length || r.rows[0].replaced_kind !== 'rewrite') return null;
    const rwId = Number(r.rows[0].replaced_by);
    const rw = await this.db.query<{ extra: any }>(`select extra from items where id=$1`, [rwId]);
    const stale = rw.rows[0]?.extra?.rewrite?.stale === true;
    return { id: rwId, stale };
  }

  async originalOf(rewriteId: number): Promise<number | null> {
    const r = await this.db.query<{ extra: any }>(`select extra from items where id=$1`, [rewriteId]);
    const of = r.rows[0]?.extra?.rewrite?.of;
    return of != null ? Number(of) : null;
  }
}

// ---- helpers ----

/**
 * What hangs on a rewrite that a purge would drop or unlink, moved to the item that stays (the new rewrite, or the
 * original on undo): its chat thread (M50) and the items under it (saved chat answers keep pointing at their turn).
 */
export async function moveThreadTx(q: Q, fromId: number, toId: number): Promise<void> {
  await q.query(`update chat set item_id=$2 where item_id=$1`, [fromId, toId]);
  await q.query(
    `update items set extra = jsonb_set(extra, '{chat_of,item}', to_jsonb($2::bigint)), updated_at=now()
     where parent_id=$1 and extra->'chat_of'->>'item' = $1::text`, [fromId, toId]);
  await q.query(`update items set parent_id=$2, updated_at=now() where parent_id=$1`, [fromId, toId]);
}

async function lockItem(q: Q, id: number): Promise<{
  id: number; kind: string; source: string; source_key: string; content_hash: string;
  owner: string; visibility: string; trust: string; audience: unknown;
  extra: Record<string, any>; url: string | null; author: string | null;
  route: string | null; research_marker: boolean; held: boolean;
} | null> {
  const r = await q.query<any>(
    `select id, kind, source, source_key, content_hash, owner, visibility, trust, audience,
       extra, url, author, route, research_marker, held from items where id=$1 for update`, [id]);
  return r.rows[0] ? { ...r.rows[0], id: Number(r.rows[0].id) } : null;
}

async function insertRewrite(
  q: Q,
  orig: Awaited<ReturnType<typeof lockItem>> & {},
  input: CreateInput,
  jobs: JobSpec[],
): Promise<number> {
  const bodyBytes = new TextEncoder().encode(input.body);
  const hash = contentHash(bodyBytes);
  const extra: Record<string, unknown> = { rewrite: input.rewrite };
  const origIngest = (orig.extra as any)?.ingest;
  if (origIngest && typeof origIngest === 'object') extra.ingest = origIngest;
  const route = orig.route === 'ignore' || orig.route === 'unclear' ? 'content' : (orig.route ?? 'content');

  const r = await q.query<{ id: number }>(
    `insert into items(kind, source, source_key, content_hash, title, body, url, author, owner,
       visibility, trust, audience, extra, route, research_marker, held)
     values($1, $2, $3, $4, $5, $6, null, $7, $8, $9, $10, $11, $12::jsonb, $13, false, $14)
     returning id`,
    [orig.kind, orig.source, `rewrite:${orig.id}`, hash,
     input.title, input.body, orig.author,
     orig.owner, orig.visibility, orig.trust,
     JSON.stringify(orig.audience ?? []),
     JSON.stringify(extra), route, orig.held]);
  const newId = Number(r.rows[0].id);

  await q.query(
    `insert into originals(item_id, bytes, size, truncated, content_hash)
     values($1, $2, $3, false, $4)`,
    [newId, bodyBytes, bodyBytes.length, hash]);

  for (const j of jobs) await requeue(q, newId, j.step, j.priority ?? 0, j.heldBy ?? null);
  return newId;
}

export { type JobSpec };
