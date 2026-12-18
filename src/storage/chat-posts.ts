import type { PGlite } from '@electric-sql/pglite';

export interface ChatPost { network: string; chat: string; posted_id: string; item_id: number | null; kind: string; at: Date }

export class ChatPosts {
  constructor(private db: PGlite) {}

  async record(network: string, chat: string, postedId: string, itemId: number | null, kind: string): Promise<void> {
    await this.db.query(
      `insert into chat_posts(network,chat,posted_id,item_id,kind) values($1,$2,$3,$4,$5)
       on conflict(network,chat,posted_id) do update set item_id=excluded.item_id,kind=excluded.kind`,
      [network, chat, postedId, itemId, kind]);
  }

  async lookup(network: string, chat: string, postedId: string): Promise<ChatPost | null> {
    const r = await this.db.query<ChatPost>(`select * from chat_posts where network=$1 and chat=$2 and posted_id=$3`, [network, chat, postedId]);
    return r.rows[0] ?? null;
  }

  async purgeOld(days = 30): Promise<number> {
    const r = await this.db.query(`delete from chat_posts where at < now() - interval '1 day' * $1`, [days]);
    return r.affectedRows ?? 0;
  }
}
