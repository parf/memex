// Storage: votes (M29, Search.md). One vote per person (user) per item, up or down, changeable and
// removable. A star (user_state.starred) is that person's upvote unless they voted down explicitly;
// the two are combined here when read, never copied into each other.
import type { PGlite } from '@electric-sql/pglite';

export type VoteValue = 'up' | 'down';
export interface Tally { up: number; down: number; mine: VoteValue | null }

/**
 * The effective votes on item `alias`.id as SQL rows of one column `v`: every explicit vote, and
 * 'up' for every star whose person has no explicit vote.
 */
export function effectiveVotesSql(alias = 'i'): string {
  return `select w.value v from votes w where w.item_id = ${alias}.id
    union all
    select 'up' v from user_state s where s.item_id = ${alias}.id and s.starred
      and not exists (select 1 from votes x where x.item_id = s.item_id and x.user_name = s.user_name)`;
}

/**
 * SQL that is true when item `alias` is demoted: more effective downs than ups. Only an item with an
 * explicit down vote can be, so the full count runs only for those (a probe of the votes key).
 */
export function demotedSql(alias = 'i'): string {
  return `(case when exists (select 1 from votes d where d.item_id = ${alias}.id and d.value = 'down')
    then coalesce((select sum(case when e.v = 'down' then 1 else -1 end) from (${effectiveVotesSql(alias)}) e), 0) > 0
    else false end)`;
}

export const isDemoted = (t: Pick<Tally, 'up' | 'down'> | undefined) => Boolean(t && t.down > t.up);

export class Votes {
  constructor(private db: PGlite) {}

  /** Set a person's vote on an item; null takes it back. */
  async set(user: string, itemId: number, value: VoteValue | null): Promise<void> {
    if (value === null) {
      await this.db.query(`delete from votes where item_id=$1 and user_name=$2`, [itemId, user]);
      return;
    }
    await this.db.query(`insert into votes(item_id,user_name,value) values($1,$2,$3)
      on conflict(item_id,user_name) do update set value=excluded.value, at=now()`, [itemId, user, value]);
  }

  /** Effective up and down counts per item, and `user`'s own explicit vote. Items with none are left out. */
  async tallies(user: string, itemIds: number[]): Promise<Map<number, Tally>> {
    const out = new Map<number, Tally>();
    if (!itemIds.length) return out;
    const r = await this.db.query<{ id: number; up: number; down: number; mine: VoteValue | null }>(
      `select i.id,
         (select count(*)::int from (${effectiveVotesSql('i')}) e where e.v = 'up') up,
         (select count(*)::int from (${effectiveVotesSql('i')}) e where e.v = 'down') down,
         (select m.value from votes m where m.item_id = i.id and m.user_name = $1) mine
       from items i where i.id = any($2::bigint[])`, [user, itemIds]);
    for (const x of r.rows) if (x.up || x.down || x.mine) out.set(Number(x.id), { up: Number(x.up), down: Number(x.down), mine: x.mine ?? null });
    return out;
  }

  async tally(user: string, itemId: number): Promise<Tally> {
    return (await this.tallies(user, [itemId])).get(itemId) ?? { up: 0, down: 0, mine: null };
  }
}
