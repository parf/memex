// M50, D73: the "work with document" chat about one item. One thread per (item, user); never indexed, never an item
// (D65): it lives only in this table, outside search, the feed, the digest and the counts. Purging the item drops its
// thread (the item_id column is in purgeTables).
import type { PGlite } from '@electric-sql/pglite';

export type ChatRole = 'user' | 'assistant';
export const CHAT_ACTIONS = ['summarize', 'related', 'tasks', 'reply', 'wiki'] as const;
export type ChatAction = typeof CHAT_ACTIONS[number];

export interface ChatItemRef { id: number; title: string; source: string; kind: string; score: number }
export interface ChatTurn { id: number; role: ChatRole; text: string; action: ChatAction | null; cost_usd: number; created_at: string; items?: ChatItemRef[] }

const turnOf = (r: any): ChatTurn => ({
  id: Number(r.id), role: r.role, text: r.text, action: r.action ?? null, cost_usd: Number(r.cost_usd),
  created_at: new Date(r.created_at).toISOString(), ...(Array.isArray(r.extra?.items) ? { items: r.extra.items } : {}),
});

export class Chat {
  constructor(private db: PGlite) {}

  /** A question and its answer, written together (a failed model call leaves no half turn). */
  async addPair(itemId: number, user: string, action: ChatAction | null, question: string, answer: { text: string; cost_usd: number; items?: ChatItemRef[] }): Promise<{ user_turn: ChatTurn; turn: ChatTurn }> {
    return this.db.transaction(async tx => {
      const ins = async (role: ChatRole, text: string, cost: number, extra: object) => turnOf((await tx.query<any>(
        `insert into chat(item_id, user_name, role, action, text, cost_usd, extra) values ($1,$2,$3,$4,$5,$6,$7::jsonb)
         returning id, role, action, text, cost_usd, created_at, extra`, [itemId, user, role, action, text, cost, JSON.stringify(extra)])).rows[0]);
      const user_turn = await ins('user', question, 0, {});
      const turn = await ins('assistant', answer.text, answer.cost_usd, answer.items ? { items: answer.items } : {});
      return { user_turn, turn };
    });
  }

  /** The caller's thread on the item, oldest first; `last` keeps only the newest n. */
  async thread(itemId: number, user: string, last?: number): Promise<ChatTurn[]> {
    const r = last === undefined
      ? await this.db.query<any>(`select id, role, action, text, cost_usd, created_at, extra from chat where item_id=$1 and user_name=$2 order by id`, [itemId, user])
      : await this.db.query<any>(`select * from (select id, role, action, text, cost_usd, created_at, extra from chat where item_id=$1 and user_name=$2 order by id desc limit $3) x order by id`, [itemId, user, last]);
    return r.rows.map(turnOf);
  }

  /** One turn of the caller's own thread on that item, or null. */
  async turn(itemId: number, user: string, id: number): Promise<ChatTurn | null> {
    const r = await this.db.query<any>(`select id, role, action, text, cost_usd, created_at, extra from chat where id=$1 and item_id=$2 and user_name=$3`, [id, itemId, user]);
    return r.rows[0] ? turnOf(r.rows[0]) : null;
  }

  async clear(itemId: number, user: string): Promise<number> {
    const r = await this.db.query(`delete from chat where item_id=$1 and user_name=$2`, [itemId, user]);
    return r.affectedRows ?? 0;
  }
}
