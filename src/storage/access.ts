// Storage: principals, tokens (kept only as hashes), the audit log and backup records (Access.md, Ops.md).
import type { PGlite } from '@electric-sql/pglite';

export interface TokenInfo { id: string; label: string; created_at: string; last_used: string | null }

export interface PrincipalRow { name: string; user_name: string; role: string; sees_private: boolean; may_research: boolean }

export class AccessRepo {
  constructor(private db: PGlite) {}

  async principal(name: string): Promise<PrincipalRow | null> {
    const r = await this.db.query<PrincipalRow>(`select name,user_name,role,sees_private,may_research from principals where name=$1`, [name]);
    return r.rows[0] ?? null;
  }

  async upsertPrincipal(p: PrincipalRow): Promise<void> {
    await this.db.query(`insert into principals(name,user_name,role,sees_private,may_research) values($1,$2,$3,$4,$5)
      on conflict(name) do update set user_name=excluded.user_name, role=excluded.role, sees_private=excluded.sees_private, may_research=excluded.may_research, updated_at=now()`,
      [p.name, p.user_name, p.role, p.sees_private, p.may_research]);
  }

  async setScope(name: string, s: { sees_private?: boolean; may_research?: boolean }): Promise<boolean> {
    const r = await this.db.query(`update principals set sees_private=coalesce($2,sees_private), may_research=coalesce($3,may_research), updated_at=now() where name=$1`,
      [name, s.sees_private ?? null, s.may_research ?? null]);
    return (r.affectedRows ?? 0) > 0;
  }

  /** Every principal with its active tokens (id, label, dates: never the hash). */
  async principals(): Promise<(PrincipalRow & { tokens: number; token_list: TokenInfo[] })[]> {
    const r = await this.db.query<any>(`select p.name,p.user_name,p.role,p.sees_private,p.may_research,
      (select count(*)::int from tokens t where t.principal=p.name and t.revoked_at is null) tokens from principals p order by p.name`);
    const t = await this.db.query<TokenInfo & { principal: string }>(`select id, principal, label, created_at::text created_at, last_used::text last_used
      from tokens where revoked_at is null order by created_at, id`);
    return r.rows.map(p => ({ ...p, token_list: t.rows.filter(x => x.principal === p.name).map(({ principal: _, ...x }) => x) }));
  }

  async addToken(id: string, hash: string, principal: string, label: string): Promise<void> {
    await this.db.query(`insert into tokens(id,hash,principal,label) values($1,$2,$3,$4)`, [id, hash, principal, label]);
  }

  async tokenByHash(hash: string): Promise<(PrincipalRow & { token_id: string }) | null> {
    const r = await this.db.query<any>(`select t.id token_id, p.name,p.user_name,p.role,p.sees_private,p.may_research from tokens t join principals p on p.name=t.principal
      where t.hash=$1 and t.revoked_at is null`, [hash]);
    if (!r.rows.length) return null;
    await this.db.query(`update tokens set last_used=now() where id=$1`, [r.rows[0].token_id]);
    return r.rows[0];
  }

  async revoke(id: string): Promise<boolean> {
    const r = await this.db.query(`update tokens set revoked_at=now() where id=$1 and revoked_at is null`, [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  async audit(principal: string, op: string, target: string | null, detail: Record<string, unknown> = {}): Promise<void> {
    await this.db.query(`insert into audit(principal,op,target,detail) values($1,$2,$3,$4)`, [principal, op, target, JSON.stringify(detail)]);
  }

  /** The newest audit lines first; `before` (an id) pages back. */
  async auditLog(limit = 50, before: number | null = null): Promise<{ id: number; at: string; principal: string; op: string; target: string | null; detail: unknown }[]> {
    return (await this.db.query<any>(`select id::int id,at,principal,op,target,detail from audit where ($2::bigint is null or id < $2) order by id desc limit $1`,
      [Math.max(1, Math.min(limit, 500)), before])).rows;
  }

  async addBackup(path: string, size: number, items: number): Promise<number> {
    const r = await this.db.query<{ id: number }>(`insert into backups(path,size,items) values($1,$2,$3) returning id`, [path, size, items]);
    return Number(r.rows[0].id);
  }

  async checkedBackup(id: number, items: number, ok: boolean): Promise<void> {
    await this.db.query(`update backups set checked_at=now(), check_items=$2, check_ok=$3 where id=$1`, [id, items, ok]);
  }

  async backups(limit = 10): Promise<{ id: number; at: string; path: string; size: number; items: number; checked_at: string | null; check_items: number | null; check_ok: boolean | null }[]> {
    const r = await this.db.query<any>(`select * from backups order by id desc limit $1`, [limit]);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id), size: Number(x.size) }));
  }
}
