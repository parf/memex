// Storage: generic replacement primitive (M38 track B, generalized for M39).
// One item takes the place of another: the original is archived, the replacement shows in its place,
// links go both ways, and what people set carries over. Used by Rewrites (M38) and Reports (M39).
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { queueDigest } from './items.js';

type Q = PGlite | Transaction;

export type ReplacementKind = 'rewrite' | 'report';

export class ReplacementConflict extends Error {
  constructor(readonly itemId: number, readonly reason: string) {
    super(`replacement conflict on item ${itemId}: ${reason}`);
  }
}

export class Replacements {
  constructor(private db: PGlite) {}

  /**
   * newId takes the place of originalId. One transaction: archive the original (or accept it already
   * archived for kind='report'), set original extra.replaced_by and extra.replaced_kind, carry over
   * what people set (picked categories/tags, IDEAs, star, votes, item shares).
   */
  async takePlace(originalId: number, newId: number, kind: ReplacementKind): Promise<void> {
    await this.db.transaction(async tx => {
      await takePlaceTx(tx, originalId, newId, kind);
    });
  }

  /**
   * Undo a replacement. For 'rewrite': unarchive the original, drop replaced_by/replaced_kind, move
   * people's state back. The rewrite item removal is the caller's job. For 'report': NOT SUPPORTED
   * (reports have no undo per D61).
   */
  async undo(newId: number): Promise<number> {
    return this.db.transaction(async tx => undoTx(tx, newId));
  }

  /**
   * Swap: replace oldNewId with newNewId as the replacement of originalId. For a stale rewrite
   * (old rewrite is removed by caller), or for research run again (old report stays). One transaction:
   * carry over what people set from oldNewId to newNewId, update replaced_by on the original.
   */
  async swap(originalId: number, oldNewId: number, newNewId: number): Promise<void> {
    await this.db.transaction(async tx => {
      await swapTx(tx, originalId, oldNewId, newNewId);
    });
  }

  /** The current replacement of an original, or null. */
  async of(originalId: number): Promise<{ id: number; kind: ReplacementKind } | null> {
    const r = await this.db.query<{ replaced_by: number; replaced_kind: string }>(
      `select (extra->>'replaced_by')::int replaced_by, extra->>'replaced_kind' replaced_kind
       from items where id=$1 and extra ? 'replaced_by'`, [originalId]);
    if (!r.rows.length) return null;
    return { id: Number(r.rows[0].replaced_by), kind: r.rows[0].replaced_kind as ReplacementKind };
  }

  /** Reverse lookup: given a replacement item id, find its original. */
  async originalOf(replacementId: number): Promise<number | null> {
    const r = await this.db.query<{ extra: any }>(`select extra from items where id=$1`, [replacementId]);
    const ex = r.rows[0]?.extra;
    if (!ex?.rewrite?.of) return null;
    return Number(ex.rewrite.of);
  }
}

// ---- transaction-level helpers (exported for use by Rewrites inside its own transaction) ----

export async function takePlaceTx(tx: Q, originalId: number, newId: number, kind: ReplacementKind): Promise<void> {
  const orig = await tx.query<{ extra: any; archived_at: string | null }>(
    `select extra, archived_at from items where id=$1 for update`, [originalId]);
  if (!orig.rows.length) throw new ReplacementConflict(originalId, 'item not found');
  const ex = orig.rows[0].extra;

  if (ex?.replaced_by) {
    const rpl = await tx.query(`select 1 from items where id=$1`, [Number(ex.replaced_by)]);
    if (rpl.rows.length) throw new ReplacementConflict(originalId, 'already has a live replacement');
  }

  // For 'report', the original may already be archived (D61). For 'rewrite', it must not be a rewrite itself.
  if (kind === 'rewrite' && ex?.rewrite) throw new ReplacementConflict(originalId, 'is itself a rewrite');

  await carryOver(tx, originalId, newId);
  await tx.query(
    `update items set archived_at = coalesce(archived_at, now()),
       extra = extra || jsonb_build_object('replaced_by', $2::int, 'replaced_kind', $3::text),
       updated_at = now() where id = $1`,
    [originalId, newId, kind]);
}

export async function undoTx(tx: Q, newId: number): Promise<number> {
  const rpl = await tx.query<{ extra: any }>(`select extra from items where id=$1 for update`, [newId]);
  if (!rpl.rows.length) throw new ReplacementConflict(newId, 'replacement not found');

  const rewrite = rpl.rows[0].extra?.rewrite;
  if (!rewrite?.of) throw new ReplacementConflict(newId, 'not a replacement');
  const originalId = Number(rewrite.of);
  if (Number.isNaN(originalId)) throw new ReplacementConflict(newId, 'original reference is broken');

  const orig = await tx.query<{ extra: any }>(`select extra from items where id=$1 for update`, [originalId]);
  if (!orig.rows.length) throw new ReplacementConflict(originalId, 'original not found');

  const kind = orig.rows[0].extra?.replaced_kind;
  if (kind === 'report') throw new ReplacementConflict(newId, 'report replacements have no undo');

  await carryOver(tx, newId, originalId);
  await tx.query(
    `update items set archived_at=null,
       extra = extra - 'replaced_by' - 'replaced_kind' - 'removed_upstream',
       updated_at=now() where id=$1`, [originalId]);
  return originalId;
}

export async function swapTx(tx: Q, originalId: number, oldNewId: number, newNewId: number): Promise<void> {
  const orig = await tx.query<{ extra: any }>(
    `select extra from items where id=$1 for update`, [originalId]);
  if (!orig.rows.length) throw new ReplacementConflict(originalId, 'original not found');
  const ex = orig.rows[0].extra;
  if (Number(ex?.replaced_by) !== oldNewId)
    throw new ReplacementConflict(originalId, 'replaced_by does not match oldNewId');

  await carryOver(tx, oldNewId, newNewId);
  await tx.query(
    `update items set extra = jsonb_set(extra, '{replaced_by}', $2::jsonb), updated_at=now() where id=$1`,
    [originalId, JSON.stringify(newNewId)]);
}

// ---- carry-over: what PEOPLE set ----

async function carryOver(q: Q, fromId: number, toId: number): Promise<void> {
  // Replace destination's people-set state with source's: delete first, then copy.
  // This ensures removals (un-star, un-vote) carry over too.
  await q.query(`delete from user_state where item_id=$1`, [toId]);
  await q.query(
    `insert into user_state(user_name, item_id, read, starred)
     select user_name, $2, read, starred from user_state where item_id = $1`,
    [fromId, toId]);

  await q.query(`delete from votes where item_id=$1`, [toId]);
  await q.query(
    `insert into votes(item_id, user_name, value)
     select $2, user_name, value from votes where item_id = $1`,
    [fromId, toId]);

  await q.query(`delete from idea_items where item_id=$1 and state <> 'suggested'`, [toId]);
  await q.query(
    `insert into idea_items(idea_id, item_id, quote, state, origin, how, score, decided_at, decided_by)
     select idea_id, $2, quote, state, origin, how, score, decided_at, decided_by
     from idea_items where item_id = $1 and state <> 'suggested'
     on conflict(idea_id, item_id) do update set
       state = excluded.state, how = excluded.how, decided_at = excluded.decided_at, decided_by = excluded.decided_by`,
    [fromId, toId]);

  await q.query(`delete from item_shares where item_id=$1`, [toId]);
  await q.query(
    `insert into item_shares(item_id, group_name, shared_by)
     select $2, group_name, shared_by from item_shares where item_id = $1`,
    [fromId, toId]);

  // Person's picked categories and tags: deep-merge into the target's extra
  const src = await q.query<{ extra: any }>(`select extra from items where id=$1`, [fromId]);
  if (!src.rows.length) return;
  const ex = src.rows[0].extra;

  const cat = ex?.enrich?.categorize;
  if (cat && typeof cat === 'object' && cat.by_person) {
    await q.query(
      `update items set extra = jsonb_set(
         jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true),
         '{enrich,categorize}', $2::jsonb, true), updated_at=now() where id=$1`,
      [toId, JSON.stringify(cat)]);
  }

  const summ = ex?.enrich?.summarize;
  if (summ && typeof summ === 'object' && summ.by_person && Array.isArray(summ.tags)) {
    const tagPatch = { tags: summ.tags, by_person: summ.by_person };
    await q.query(
      `update items set extra = jsonb_set(
         jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true),
         '{enrich,summarize}', (coalesce(extra #> '{enrich,summarize}', '{}'::jsonb)) || $2::jsonb, true), updated_at=now() where id=$1`,
      [toId, JSON.stringify(tagPatch)]);
  }
  await queueDigest(q, [toId]);   // M44: its tags and IDEAs are the old item's now
}

// Snapshot + apply for the swap case where the source is purged before the target is inserted
export interface CarryOverSnapshot {
  userStates: { user_name: string; read: boolean; starred: boolean }[];
  votes: { user_name: string; value: string }[];
  ideaItems: { idea_id: number; quote: string | null; state: string; origin: string; how: string; score: number | null; decided_at: string | null; decided_by: string | null }[];
  itemShares: { group_name: string; shared_by: string }[];
  extraCat: any;
  extraSumm: any;
}

export async function snapshotCarryOver(q: Q, fromId: number): Promise<CarryOverSnapshot> {
  const userStates = (await q.query<any>(`select user_name, read, starred from user_state where item_id=$1`, [fromId])).rows;
  const votes = (await q.query<any>(`select user_name, value from votes where item_id=$1`, [fromId])).rows;
  const ideaItems = (await q.query<any>(
    `select idea_id, quote, state, origin, how, score, decided_at, decided_by from idea_items where item_id=$1 and state <> 'suggested'`,
    [fromId])).rows;
  const itemShares = (await q.query<any>(`select group_name, shared_by from item_shares where item_id=$1`, [fromId])).rows;

  const src = await q.query<{ extra: any }>(`select extra from items where id=$1`, [fromId]);
  const ex = src.rows[0]?.extra;
  const extraCat = ex?.enrich?.categorize?.by_person ? ex.enrich.categorize : null;
  const extraSumm = (ex?.enrich?.summarize?.by_person && Array.isArray(ex?.enrich?.summarize?.tags))
    ? { tags: ex.enrich.summarize.tags, by_person: ex.enrich.summarize.by_person } : null;

  return { userStates, votes, ideaItems, itemShares, extraCat, extraSumm };
}

export async function applyCarryOver(q: Q, toId: number, snap: CarryOverSnapshot): Promise<void> {
  for (const s of snap.userStates) {
    await q.query(
      `insert into user_state(user_name, item_id, read, starred) values($1, $2, $3, $4)
       on conflict(user_name, item_id) do update set starred = excluded.starred, read = excluded.read, updated_at = now()`,
      [s.user_name, toId, s.read, s.starred]);
  }
  for (const v of snap.votes) {
    await q.query(
      `insert into votes(item_id, user_name, value) values($1, $2, $3)
       on conflict(item_id, user_name) do update set value = excluded.value, at = now()`,
      [toId, v.user_name, v.value]);
  }
  for (const ii of snap.ideaItems) {
    await q.query(
      `insert into idea_items(idea_id, item_id, quote, state, origin, how, score, decided_at, decided_by) values($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict(idea_id, item_id) do update set state = excluded.state, how = excluded.how, decided_at = excluded.decided_at, decided_by = excluded.decided_by`,
      [ii.idea_id, toId, ii.quote, ii.state, ii.origin, ii.how, ii.score, ii.decided_at, ii.decided_by]);
  }
  for (const sh of snap.itemShares) {
    await q.query(
      `insert into item_shares(item_id, group_name, shared_by) values($1, $2, $3)
       on conflict(item_id, group_name) do nothing`,
      [toId, sh.group_name, sh.shared_by]);
  }
  if (snap.extraCat) {
    await q.query(
      `update items set extra = jsonb_set(
         jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true),
         '{enrich,categorize}', $2::jsonb, true), updated_at=now() where id=$1`,
      [toId, JSON.stringify(snap.extraCat)]);
  }
  if (snap.extraSumm) {
    await q.query(
      `update items set extra = jsonb_set(
         jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true),
         '{enrich,summarize}', (coalesce(extra #> '{enrich,summarize}', '{}'::jsonb)) || $2::jsonb, true), updated_at=now() where id=$1`,
      [toId, JSON.stringify(snap.extraSumm)]);
  }
  await queueDigest(q, [toId]);   // M44: its tags and IDEAs are the old item's now
}
