// Storage: IDEAs (M36, D58). An IDEA is its owner's alone: every read here takes the owner, and a row of another
// owner is the same as no row. Counts and documents go through the items filter (filterSql) of the caller.
import type { PGlite, Transaction } from '@electric-sql/pglite';
import type { Principal } from '../core/model.js';
import { filterSql, queueDigest, type ListOptions } from './items.js';

type Q = PGlite | Transaction;

export type IdeaState = 'seed' | 'suggested' | 'final' | 'rejected' | 'archived';
export type PairState = 'suggested' | 'accepted' | 'rejected';
export type FoundBy = 'name' | 'vector' | 'person' | 'model';

export interface IdeaRow {
  id: number; owner: string; name: string; meaning: string | null; state: IdeaState; origin: 'person' | 'model';
  parent: number | null; merged_into: number | null; made_by: string; created_at: string; decided_at: string | null; decided_by: string | null;
}
export interface NameRow { idea_id: number; name: string; norm: string; main: boolean; live: boolean }

/** A name as it is compared: case and whitespace runs aside. */
export const normIdeaName = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** A live name of another IDEA is taken; `holder` is that IDEA's id (never its name: errors carry ids only). */
export class IdeaNameTaken extends Error {
  constructor(readonly holder: number) { super(`the name is already an IDEA: ${holder}`); }
}

/** A name is live (reserved) while its IDEA is suggested or final, joined ones included. */
const LIVE = (state: IdeaState) => state === 'suggested' || state === 'final';
const COLS = `id::int id, owner, name, meaning, state, origin, parent::int parent, merged_into::int merged_into, made_by,
  created_at::text created_at, decided_at::text decided_at, decided_by`;

/**
 * Which items an IDEA has, per head: the IDEA itself, the IDEAs joined into it (recursively), and its final
 * children (including children of IDEAs joined into it), each with their own joined IDEAs. For one item the row
 * nearest the group wins (depth): a row written on the IDEA one looks at wins over a joined IDEA's row. Only
 * decided rows (accepted, rejected) take part: a suggestion never hides or adds a document.
 * Returns a CTE body ending in `mem(h, item_id, via, via_kind)`: accepted documents only, one row per head and item.
 */
/** M44: re-queue the digests of the documents accepted on these IDEAs and their family (joined, children, parents). */
export async function touchIdeaDigests(q: Q, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const r = await q.query<{ item_id: number }>(
    `with recursive up(id) as (select unnest($1::bigint[]) union select i.parent from ideas i join up on i.id = up.id where i.parent is not null),
       fam(id) as (select id from up union select i.id from ideas i join fam on i.merged_into = fam.id or i.parent = fam.id)
     select distinct ii.item_id::int item_id from idea_items ii join fam on fam.id = ii.idea_id where ii.state = 'accepted'`, [ids]);
  return queueDigest(q, r.rows.map(x => x.item_id));
}

function membershipCte(headsSql: string): string {
  return `recursive
  heads(h) as (${headsSql}),
  mx(h, id) as (select h, h from heads union all select mx.h, i.id from ideas i join mx on i.merged_into = mx.id),
  grp(h, g) as (select h, h from heads
    union select mx.h, c.id from mx join ideas c on c.parent = mx.id and c.merged_into is null and c.state = 'final' and c.id <> mx.h),
  fam(h, g, id, depth) as (select h, g, g, 0 from grp union all select fam.h, fam.g, i.id, fam.depth + 1 from ideas i join fam on i.merged_into = fam.id),
  eff as (select distinct on (f.h, f.g, ii.item_id) f.h, f.g, ii.item_id, ii.state, f.id src
    from fam f join idea_items ii on ii.idea_id = f.id and ii.state <> 'suggested' order by f.h, f.g, ii.item_id, f.depth),
  acc as (select h, g, item_id, src from eff where state = 'accepted'),
  mem(h, item_id, via, via_kind) as (select distinct on (h, item_id) h, item_id,
      case when g = h and src = h then null when g = h then src else g end,
      case when g = h and src = h then null when g = h then 'joined' else 'child' end
    from acc order by h, item_id, (g = h and src = h) desc, (g = h) desc, g)`;
}

/** The SQL condition "item `alias` is an accepted document of IDEA $n owned by $u" for filterSql (feed, search, counts). */
export function ideaFilterSql(owner: string, idea: number, params: unknown[], alias = 'i'): string {
  params.push(idea); const x = `$${params.length}`;
  params.push(owner); const u = `$${params.length}`;
  return `${alias}.id in (with ${membershipCte(`select id from ideas where id = ${x}::bigint and owner = ${u}::text and merged_into is null`)} select item_id from mem)`;
}

export class Ideas {
  constructor(private db: PGlite) {}

  // ---- the IDEA and its names ----

  /** Make an IDEA with its main name and other names, in one transaction. Throws IdeaNameTaken. */
  async create(o: { owner: string; name: string; others?: string[]; meaning?: string | null; state: IdeaState; origin: 'person' | 'model'; by: string; parent?: number | null }): Promise<number> {
    const names = [o.name, ...(o.others ?? [])];
    return this.tx(o.owner, names, null, async tx => {
      if (LIVE(o.state)) await this.mustBeFree(tx, o.owner, names, null);
      const r = await tx.query<{ id: number }>(`insert into ideas(owner,name,meaning,state,origin,parent,made_by,decided_at,decided_by)
        values($1,$2,$3,$4,$5,$6,$7, case when $4 in ('final','rejected') then now() end, case when $4 in ('final','rejected') then $7 end) returning id::int id`,
        [o.owner, o.name, o.meaning ?? null, o.state, o.origin, o.parent ?? null, o.by]);
      const id = r.rows[0].id;
      await this.putName(tx, id, o.owner, o.name, true, LIVE(o.state));
      for (const n of o.others ?? []) if (normIdeaName(n) !== normIdeaName(o.name)) await this.putName(tx, id, o.owner, n, false, LIVE(o.state));
      return id;
    });
  }

  private async putName(q: Q, id: number, owner: string, name: string, main: boolean, live: boolean) {
    await q.query(`insert into idea_names(idea_id,owner,name,norm,main,live) values($1,$2,$3,$4,$5,$6)
      on conflict (idea_id, norm) do update set name=excluded.name, main=excluded.main`, [id, owner, name, normIdeaName(name), main, live]);
  }

  /** One IDEA of the owner, or null (another owner's IDEA does not exist here). */
  async get(owner: string, id: number): Promise<IdeaRow | null> {
    if (!Number.isSafeInteger(id)) return null;
    return (await this.db.query<IdeaRow>(`select ${COLS} from ideas where id=$1 and owner=$2`, [id, owner])).rows[0] ?? null;
  }

  /** All IDEAs of the owner with their names: lists are built from these (an owner has hundreds, not millions). */
  async all(owner: string): Promise<{ ideas: IdeaRow[]; names: NameRow[] }> {
    const [i, n] = await Promise.all([
      this.db.query<IdeaRow>(`select ${COLS} from ideas where owner=$1 order by id`, [owner]),
      this.db.query<NameRow>(`select idea_id::int idea_id, name, norm, main, live from idea_names where owner=$1 order by idea_id, main desc, name`, [owner]),
    ]);
    return { ideas: i.rows, names: n.rows };
  }

  /** The IDEA that holds a live name now, or null. */
  async holder(owner: string, name: string): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(`select idea_id::int id from idea_names where owner=$1 and norm=$2 and live`, [owner, normIdeaName(name)]);
    return r.rows[0]?.id ?? null;
  }

  /**
   * M44: an IDEA's name or place changed: the digests of the documents accepted on it and on its family (joined into
   * it, its children, its parents) are made again. A digest whose text did not change is not embedded again.
   */
  async touchDigests(ids: number[], q: Q = this.db): Promise<number> {
    return touchIdeaDigests(q, ids);
  }

  async rename(owner: string, id: number, name: string, keepOld: boolean): Promise<void> {
    await this.tx(owner, [name], id, async tx => {
      const live = await this.liveOf(tx, id);
      if (live) await this.mustBeFree(tx, owner, [name], id);
      const old = (await tx.query<{ norm: string }>(`select norm from idea_names where idea_id=$1 and main`, [id])).rows[0]?.norm;
      if (keepOld) await tx.query(`update idea_names set main=false where idea_id=$1 and main`, [id]);
      else await tx.query(`delete from idea_names where idea_id=$1 and main`, [id]);
      if (old && keepOld && old === normIdeaName(name)) await tx.query(`delete from idea_names where idea_id=$1 and norm=$2`, [id, old]);
      await this.putName(tx, id, owner, name, true, live);
      await tx.query(`update ideas set name=$2 where id=$1`, [id, name]);
      await this.touchDigests([id], tx);
    });
  }

  async addName(owner: string, id: number, name: string): Promise<void> {
    await this.tx(owner, [name], id, async tx => {
      const live = await this.liveOf(tx, id);
      if (live) await this.mustBeFree(tx, owner, [name], id);
      const had = await tx.query(`select 1 from idea_names where idea_id=$1 and norm=$2`, [id, normIdeaName(name)]);
      if (!had.rows.length) await this.putName(tx, id, owner, name, false, live);
    });
  }

  /** Remove another name; never the main one. Returns false if it is not one of its other names. */
  async removeName(id: number, name: string): Promise<boolean> {
    const r = await this.db.query(`delete from idea_names where idea_id=$1 and norm=$2 and not main`, [id, normIdeaName(name)]);
    return (r.affectedRows ?? 0) > 0;
  }

  async setMeaning(id: number, meaning: string | null): Promise<void> {
    await this.db.query(`update ideas set meaning=$2 where id=$1`, [id, meaning]);
  }

  async setParent(id: number, parent: number | null): Promise<void> {
    await this.db.transaction(async tx => {
      await this.touchDigests([id], tx);                 // under its old parents
      await tx.query(`update ideas set parent=$2 where id=$1`, [id, parent]);
      await this.touchDigests([id], tx);                 // and its new ones
    });
  }

  /** The IDEAs joined into `id`, recursively (not `id` itself). */
  async joinedInto(id: number, q: Q = this.db): Promise<number[]> {
    const r = await q.query<{ id: number }>(`with recursive m(id) as (select id from ideas where merged_into=$1 union all select i.id from ideas i join m on i.merged_into = m.id) select id::int id from m`, [id]);
    return r.rows.map(x => x.id);
  }

  /** Final children of `id` or of any IDEA joined into it (children read through a join count). */
  async childrenOf(id: number): Promise<number[]> {
    const members = [id, ...(await this.joinedInto(id))];
    const r = await this.db.query<{ id: number }>(`select id::int id from ideas where parent = any($1::bigint[]) and merged_into is null and state = 'final' and id <> all($1::bigint[]) order by id`, [members]);
    return r.rows.map(x => x.id);
  }

  async join(into: number, from: number): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(`update ideas set merged_into=$1 where id=$2`, [into, from]);
      await this.touchDigests([into], tx);               // `from` and its documents are part of `into` now
    });
  }

  /** Undo a join; the names of `from` and of the IDEAs joined into it are checked again. Throws IdeaNameTaken. */
  async unjoin(owner: string, from: number): Promise<void> {
    await this.tx(owner, [], from, async tx => {
      const was = (await tx.query<{ m: number | null }>(`select merged_into::int m from ideas where id=$1`, [from])).rows[0]?.m ?? null;
      await tx.query(`update ideas set merged_into=null where id=$1`, [from]);
      const members = [from, ...(await this.joinedInto(from, tx))];
      await this.relive(tx, owner, members);
      await this.touchDigests([from, ...(was ? [was] : [])], tx);
    });
  }

  /** Archive or bring back an IDEA; archiving frees the names of it and of all joined into it. Throws IdeaNameTaken. */
  async setArchived(owner: string, id: number, archived: boolean, by: string): Promise<void> {
    await this.tx(owner, [], id, async tx => {
      const members = [id, ...(await this.joinedInto(id, tx))];
      await tx.query(`update ideas set state=$2, decided_at=now(), decided_by=$3 where id=$1`, [id, archived ? 'archived' : 'final', by]);
      if (archived) await tx.query(`update idea_names set live=false where idea_id = any($1::bigint[])`, [members]);
      else await this.relive(tx, owner, members);
      await this.touchDigests([id], tx);
    });
  }

  /** Set names live again for these IDEAs where their state is live; a name another IDEA holds now throws. */
  private async relive(tx: Q, owner: string, ids: number[]) {
    const rows = (await tx.query<{ idea_id: number; norm: string }>(
      `select n.idea_id::int idea_id, n.norm from idea_names n join ideas i on i.id = n.idea_id
       where n.idea_id = any($1::bigint[]) and not n.live and i.state in ('suggested','final')`, [ids])).rows;
    for (const r of rows) {
      const h = (await tx.query<{ id: number }>(`select idea_id::int id from idea_names where owner=$1 and norm=$2 and live`, [owner, r.norm])).rows[0];
      if (h) throw new IdeaNameTaken(h.id);
      await tx.query(`update idea_names set live=true where idea_id=$1 and norm=$2`, [r.idea_id, r.norm]);
    }
  }

  private async liveOf(q: Q, id: number): Promise<boolean> {
    const r = await q.query<{ state: IdeaState }>(`select state from ideas where id=$1`, [id]);
    return r.rows.length ? LIVE(r.rows[0].state) : false;
  }

  /** A name another live IDEA has (not `self`) throws IdeaNameTaken with that IDEA's id. */
  private async mustBeFree(q: Q, owner: string, names: string[], self: number | null) {
    for (const n of names) {
      const h = (await q.query<{ id: number }>(`select idea_id::int id from idea_names where owner=$1 and norm=$2 and live and ($3::bigint is null or idea_id <> $3)`,
        [owner, normIdeaName(n), self])).rows[0];
      if (h) throw new IdeaNameTaken(h.id);
    }
  }

  /**
   * A transaction. The database's unique index is the last guard (two writers at once): its violation becomes
   * IdeaNameTaken, the holder looked up from the names of this operation, never from the database message
   * (which would carry the name).
   */
  private async tx<T>(owner: string, names: string[], self: number | null, f: (tx: Transaction) => Promise<T>): Promise<T> {
    try { return await this.db.transaction(f); }
    catch (e) {
      if (e instanceof IdeaNameTaken) throw e;
      if ((e as { code?: string }).code === '23505') {
        try { await this.mustBeFree(this.db, owner, names, self); } catch (t) { if (t instanceof IdeaNameTaken) throw t; }
        throw new IdeaNameTaken(0);
      }
      throw e;
    }
  }

  // ---- documents ----

  async pair(idea: number, item: number): Promise<{ state: PairState; quote: string | null; how: FoundBy } | null> {
    return (await this.db.query<any>(`select state, quote, how from idea_items where idea_id=$1 and item_id=$2`, [idea, item])).rows[0] ?? null;
  }

  /**
   * Write a pair; a person's decision (accepted/rejected) sets decided_at. The quote is kept unless a new one is
   * given. A suggestion never replaces an existing row: a decision made while matching ran is not lost, and a
   * rejected document does not return.
   */
  async setPair(o: { idea: number; item: number; state: PairState; how: FoundBy; origin: 'person' | 'model'; quote?: string | null; score?: number | null; by?: string | null }): Promise<void> {
    const decided = o.state !== 'suggested';
    await this.db.query(`insert into idea_items(idea_id,item_id,quote,state,origin,how,score,decided_at,decided_by)
      values($1,$2,$3,$4,$5,$6,$7, case when $8 then now() end, $9)
      on conflict (idea_id, item_id) do ${decided ? `update set state=excluded.state, quote=coalesce(excluded.quote, idea_items.quote),
        decided_at=coalesce(excluded.decided_at, idea_items.decided_at), decided_by=coalesce(excluded.decided_by, idea_items.decided_by)` : 'nothing'}`,
      [o.idea, o.item, o.quote ?? null, o.state, o.origin, o.how, o.score ?? null, decided, o.by ?? null]);
    if (decided) await queueDigest(this.db, [o.item]);   // M44: a suggestion waiting for review changes no digest
  }

  /**
   * Decide waiting suggestions, several at once, each named by its head IDEA (as `suggestions` lists them). The
   * decision is a row on the head: a joined IDEA's own rows never change, so an unjoin is exact. A pair that is
   * not waiting (no suggestion, already decided, not the owner's, not a final head) is skipped. Returns how many.
   */
  async decide(owner: string, pairs: { idea: number; item: number }[], state: 'accepted' | 'rejected', by: string): Promise<number> {
    if (!pairs.length) return 0;
    return this.db.transaction(async tx => {
      let n = 0;
      for (const p of pairs) {
        const w = (await tx.query<{ quote: string | null; how: FoundBy; score: number | null }>(
          `with ${this.waitingCte(1, 2)} select quote, how, score from sug where h = $2 and item_id = $3`, [owner, p.idea, p.item])).rows[0];
        if (!w) continue;
        await tx.query(`insert into idea_items(idea_id,item_id,quote,state,origin,how,score,decided_at,decided_by)
          values($1,$2,$3,$4,'person',$5,$6,now(),$7)
          on conflict (idea_id, item_id) do update set state=excluded.state, decided_at=now(), decided_by=excluded.decided_by`,
          [p.idea, p.item, w.quote, state, w.how, w.score, by]);
        await queueDigest(tx, [p.item]);                   // M44
        n++;
      }
      return n;
    });
  }

  /**
   * Per head IDEA: the visible accepted documents (own, joined, children), each once, with the count and the first
   * and last arrival date, under the feed's filters (`where` built by the caller with the same code as facets).
   */
  async counts(heads: number[], where: (params: unknown[]) => string): Promise<Map<number, { count: number; first: string | null; last: string | null }>> {
    const out = new Map<number, { count: number; first: string | null; last: string | null }>();
    if (!heads.length) return out;
    const params: unknown[] = [heads];
    const w = where(params);
    const r = await this.db.query<{ h: number; n: number; first: string | null; last: string | null }>(
      `with ${membershipCte(`select unnest($1::bigint[])`)}
       select mem.h::int h, count(*)::int n, min(i.created_at)::text first, max(i.created_at)::text last
       from mem join items i on i.id = mem.item_id where ${w} group by mem.h`, params);
    for (const x of r.rows) out.set(x.h, { count: x.n, first: x.first, last: x.last });
    return out;
  }

  /** One IDEA's documents, newest first, under the feed's filters (`where`), with the pair's quote and how. */
  async documents(head: number, where: (params: unknown[]) => string, limit: number, offset: number) {
    const params: unknown[] = [[head]];
    const w = where(params);
    params.push(limit, offset);
    return (await this.db.query<{ item: number; title: string; kind: string; source_key: string; created_at: string; body: string; held: boolean; via: number | null; via_kind: 'child' | 'joined' | null; quote: string | null; how: FoundBy }>(
      `with ${membershipCte(`select unnest($1::bigint[])`)}
       select i.id::int item, i.title, i.kind, i.source_key, i.created_at::text created_at, i.body, i.held, mem.via::int via, mem.via_kind,
         (select ii.quote from idea_items ii where ii.idea_id = coalesce(mem.via, mem.h) and ii.item_id = i.id) quote,
         coalesce((select ii.how from idea_items ii where ii.idea_id = coalesce(mem.via, mem.h) and ii.item_id = i.id), 'person') how
       from mem join items i on i.id = mem.item_id where ${w}
       order by i.created_at desc, i.id desc limit $${params.length - 1} offset $${params.length}`, params)).rows;
  }

  /** The accepted documents an IDEA has (all, no filter): for matching near them and for checks. */
  async acceptedItems(head: number): Promise<{ item: number; via: number | null; via_kind: 'child' | 'joined' | null }[]> {
    return (await this.db.query<any>(`with ${membershipCte(`select $1::bigint`)} select item_id::int item, via::int via, via_kind from mem`, [head])).rows;
  }

  /** Items with any row (any state) for this IDEA or one joined into it: not suggested again. */
  async knownItems(ids: number[]): Promise<Set<number>> {
    const r = await this.db.query<{ item: number }>(`select distinct item_id::int item from idea_items where idea_id = any($1::bigint[])`, [ids]);
    return new Set(r.rows.map(x => x.item));
  }

  /**
   * Suggested pairs waiting, under their head IDEA (final, not joined): a suggestion of an IDEA joined into it is
   * listed under the head. A pair is waiting while no decided row (accepted, rejected) for the item exists on the
   * head or on an IDEA joined into it. One row per head and item, the best suggestion's quote and score.
   */
  private waitingCte(owner: number, idea: number) {
    return `recursive
      heads(h) as (select id from ideas where owner = $${owner} and state = 'final' and merged_into is null and ($${idea}::bigint is null or id = $${idea})),
      mx(h, id) as (select h, h from heads union all select mx.h, i.id from ideas i join mx on i.merged_into = mx.id),
      sug as (select distinct on (mx.h, ii.item_id) mx.h, ii.item_id, ii.quote, ii.how, ii.score
        from mx join idea_items ii on ii.idea_id = mx.id and ii.state = 'suggested'
        where not exists (select 1 from mx m2 join idea_items d on d.idea_id = m2.id where m2.h = mx.h and d.item_id = ii.item_id and d.state <> 'suggested')
        order by mx.h, ii.item_id, ii.score desc nulls last)`;
  }

  async suggestions(p: Principal, owner: string, idea: number | null, limit: number, offset: number) {
    const params: unknown[] = [owner, idea];
    const w = filterSql(p, {}, params);
    params.push(limit, offset);
    const rows = (await this.db.query<{ idea: number; name: string; item: number; title: string; kind: string; source_key: string; created_at: string; body: string; held: boolean; quote: string | null; how: FoundBy; score: number | null; total: number }>(
      `with ${this.waitingCte(1, 2)}
       select d.id::int idea, d.name, i.id::int item, i.title, i.kind, i.source_key, i.created_at::text created_at, i.body, i.held, sug.quote, sug.how, sug.score, count(*) over ()::int total
       from sug join ideas d on d.id = sug.h join items i on i.id = sug.item_id
       where ${w}
       order by sug.score desc nulls last, i.created_at desc, i.id desc limit $${params.length - 1} offset $${params.length}`, params)).rows;
    return { rows, total: rows[0]?.total ?? 0 };
  }

  /** How many suggestions wait for the owner (visible ones). */
  async suggestionCount(p: Principal, owner: string): Promise<number> {
    const params: unknown[] = [owner, null];
    const w = filterSql(p, {}, params);
    return (await this.db.query<{ n: number }>(`with ${this.waitingCte(1, 2)} select count(*)::int n from sug join items i on i.id = sug.item_id where ${w}`, params)).rows[0].n;
  }

  /** The final IDEAs (by their head: a joined IDEA shows as the one it is joined into) each item belongs to, for a page of items. */
  async ofItems(owner: string, items: number[]): Promise<Map<number, { id: number; name: string }[]>> {
    const out = new Map<number, { id: number; name: string }[]>();
    if (!items.length) return out;
    const r = await this.db.query<{ item: number; id: number; name: string }>(
      `with ${membershipCte(`select id from ideas where owner = $1 and state = 'final' and merged_into is null`)}
       select mem.item_id::int item, d.id::int id, d.name from mem join ideas d on d.id = mem.h
       where mem.item_id = any($2::bigint[]) order by mem.item_id, d.name`, [owner, items]);
    for (const x of r.rows) { const l = out.get(x.item) ?? []; l.push({ id: x.id, name: x.name }); out.set(x.item, l); }
    return out;
  }

  /** Items visible to the caller whose title or text has the pattern (a whole phrase, case aside); not held. */
  async phraseHits(p: Principal, pattern: string, exclude: number[], limit: number): Promise<{ id: number; title: string; body: string; kind: string; source_key: string }[]> {
    const params: unknown[] = [pattern, exclude];
    const w = filterSql(p, {}, params);
    params.push(limit);
    return (await this.db.query<any>(`select i.id::int id, i.title, i.body, i.kind, i.source_key from items i
      where (i.title ~* $1 or i.body ~* $1) and not i.held and i.id <> all($2::bigint[]) and ${w}
      order by i.created_at desc, i.id desc limit $${params.length}`, params)).rows;
  }

  /** How many visible documents have the phrase (said when an IDEA is made by hand). */
  async phraseCount(p: Principal, pattern: string): Promise<number> {
    const params: unknown[] = [pattern];
    const w = filterSql(p, {}, params);
    return (await this.db.query<{ n: number }>(`select count(*)::int n from items i where (i.title ~* $1 or i.body ~* $1) and ${w}`, params)).rows[0].n;
  }

  /** Is the item visible to the caller (the feed's rule, archived and junk aside)? Its title and text when it is. */
  async visibleItem(p: Principal, id: number): Promise<{ id: number; title: string; body: string; kind: string; source_key: string; held: boolean } | null> {
    const params: unknown[] = [id];
    const w = filterSql(p, { includeArchived: true, includeJunk: true, includeNoindex: true }, params);   // a visibility check, as get()
    return (await this.db.query<any>(`select i.id::int id, i.title, i.body, i.kind, i.source_key, i.held from items i where i.id = $1 and ${w}`, params)).rows[0] ?? null;
  }

  // ---- M37 ----
  async markDifferent(a: number, b: number, by: string): Promise<void> {
    const [x, y] = a < b ? [a, b] : [b, a];
    await this.db.query(`insert into idea_pairs(a,b,answered_by) values($1,$2,$3) on conflict do nothing`, [x, y, by]);
  }
}

export type { ListOptions };
