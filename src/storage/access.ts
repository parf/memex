// Storage: principals, tokens (kept only as hashes), the audit log and backup records (Access.md, Ops.md).
import type { PGlite } from '@electric-sql/pglite';

export interface TokenInfo { id: string; label: string; created_at: string; last_used: string | null }

export interface PrincipalRow { name: string; user_name: string; role: string; sees_private: boolean; may_research: boolean; may_add?: boolean; granted_at?: string | null }

/** A bus agent's grant as listed (D57): its rights, groups, when it was made and seen, and what it spent. */
export interface AgentGrant {
  name: string; role: string; may_add: boolean; may_research: boolean; sees_private: boolean; groups: string[];
  granted_by: string | null; granted_at: string | null; last_seen: string | null;
  usage: { query_usd: number; queries: number; items_added: number; items_usd: number };
}

export class AccessRepo {
  constructor(private db: PGlite) {}

  async principal(name: string): Promise<PrincipalRow | null> {
    const r = await this.db.query<PrincipalRow>(`select name,user_name,role,sees_private,may_research,may_add,granted_at::text granted_at from principals where name=$1`, [name]);
    return r.rows[0] ?? null;
  }

  /** Every principals row whose name is one of `names`, compared without case (a row saved in capitals is found). */
  async principalsNamed(names: string[]): Promise<PrincipalRow[]> {
    if (!names.length) return [];
    const r = await this.db.query<PrincipalRow>(`select name,user_name,role,sees_private,may_research,may_add,granted_at::text granted_at from principals
      where lower(name) = any($1::text[]) order by name`, [names.map(n => n.toLowerCase())]);
    return r.rows;
  }

  async upsertPrincipal(p: PrincipalRow): Promise<void> {
    await this.db.query(`insert into principals(name,user_name,role,sees_private,may_research) values($1,$2,$3,$4,$5)
      on conflict(name) do update set user_name=excluded.user_name, role=excluded.role, sees_private=excluded.sees_private, may_research=excluded.may_research, updated_at=now()`,
      [p.name, p.user_name, p.role, p.sees_private, p.may_research]);
  }

  /**
   * M43, D68: may this user start research? A person in the principals table by any of their names with the right;
   * a user with no principal row is the admin in person (who always may).
   */
  async userMayResearch(user: string): Promise<boolean> {
    const r = await this.db.query<{ n: number; may: boolean | null }>(`select count(*)::int n, bool_or(may_research) may from principals where user_name=$1 and name not like '#%'`, [user]);
    return r.rows[0].n === 0 || Boolean(r.rows[0].may);
  }

  async setScope(name: string, s: { sees_private?: boolean; may_research?: boolean }): Promise<boolean> {
    const r = await this.db.query(`update principals set sees_private=coalesce($2,sees_private), may_research=coalesce($3,may_research), updated_at=now() where name=$1`,
      [name, s.sees_private ?? null, s.may_research ?? null]);
    return (r.affectedRows ?? 0) > 0;
  }

  /** Every principal with its active tokens (id, label, dates: never the hash). */
  async principals(): Promise<(PrincipalRow & { tokens: number; token_list: TokenInfo[] })[]> {
    const r = await this.db.query<any>(`select p.name,p.user_name,p.role,p.sees_private,p.may_research,p.granted_at::text granted_at,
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

  /**
   * Make or replace a bus agent's grant (D57) in one step: the row (role agent, never private, never admin)
   * and exactly the given group memberships. Returns the grant as it was before, or null.
   * `drop`: rows of the same agent under its other spelling, removed in the same step (one identity, one row).
   */
  async setGrant(name: string, user: string, g: { groups: string[]; add: boolean; research: boolean }, by: string, drop: string[] = [],
    audit?: (after: AgentGrant) => { principal: string; detail: Record<string, unknown> }): Promise<AgentGrant | null> {
    const before = (await this.agentGrants(name))[0] ?? null;
    await this.db.transaction(async tx => {
      for (const other of drop.filter(n => n !== name)) {
        await tx.query(`delete from group_members where principal=$1 and not exists (select 1 from principals where name=$1 and role='admin')`, [other]);
        await tx.query(`delete from principals where name=$1 and role <> 'admin'`, [other]);
      }
      await tx.query(`insert into principals(name,user_name,role,sees_private,may_research,may_add,granted_by,granted_at)
        values($1,$2,'agent',false,$3,$4,$5,now())
        on conflict(name) do update set role='agent', sees_private=false, may_research=excluded.may_research, may_add=excluded.may_add,
          granted_by=excluded.granted_by, granted_at=excluded.granted_at, updated_at=now()`, [name, user, g.research, g.add, by]);
      await tx.query(`delete from group_members where principal=$1 and not (group_name = any($2::text[]))`, [name, g.groups]);
      for (const group of g.groups)
        await tx.query(`insert into group_members(group_name,principal,added_by) values($1,$2,$3) on conflict do nothing`, [group, name, by]);
      // the audit line in the same step: the last decision is always recorded, or nothing changed (migrate reads it)
      if (audit) {
        const a = audit((await this.agentGrants(name, tx))[0]);
        await tx.query(`insert into audit(principal,op,target,detail) values($1,'agent',$2,$3)`, [a.principal, name, JSON.stringify(a.detail)]);
      }
    });
    return before;
  }

  /**
   * Revoke a bus agent's grant (D57) in one step: every given row and its memberships go (an admin row never),
   * and the revoke audit line is written in the same transaction, so a stop leaves either all of it or none.
   */
  async revokeAgent(names: string[], auditBy: string, target: string, detail: Record<string, unknown>): Promise<number> {
    return this.db.transaction(async tx => {
      let dropped = 0;
      for (const n of names) {
        await tx.query(`delete from group_members where principal=$1 and not exists (select 1 from principals where name=$1 and role='admin')`, [n]);
        const r = await tx.query(`delete from principals where name=$1 and role <> 'admin'`, [n]);
        dropped += r.affectedRows ?? 0;
      }
      await tx.query(`insert into audit(principal,op,target,detail) values($1,'agent',$2,$3)`, [auditBy, target, JSON.stringify({ action: 'revoke', ...detail })]);
      return dropped;
    });
  }

  /** The last grant or revoke the audit holds for each '#' name (D57): migrate does not grant again what was revoked. */
  async agentDecisions(): Promise<{ id: number; name: string; action: string }[]> {
    const r = await this.db.query<any>(`select distinct on (target) id, target, detail->>'action' action from audit
      where op = 'agent' and target like '#%' and detail->>'action' in ('grant','revoke') order by target, id desc`);
    return r.rows.map((x: any) => ({ id: Number(x.id), name: x.target, action: x.action }));
  }

  /** The agent was seen now (at most one write a minute). */
  async seen(name: string): Promise<void> {
    await this.db.query(`update principals set last_seen=now() where name=$1 and (last_seen is null or last_seen < now() - interval '1 minute')`, [name]);
  }

  /** Bus-agent principals ('#' names), or one by name, with groups and usage: query vectors and the items it added. */
  async agentGrants(name?: string, q: Pick<PGlite, 'query'> = this.db): Promise<AgentGrant[]> {
    const r = await q.query<any>(`select p.name, p.role, p.may_add, p.may_research, p.sees_private, p.granted_by,
        p.granted_at::text granted_at, p.last_seen::text last_seen,
        coalesce((select array_agg(gm.group_name order by gm.group_name) from group_members gm where gm.principal = p.name), '{}') groups,
        coalesce((select sum(u.cost_usd) from usage u where u.principal = p.name), 0)::float8 query_usd,
        (select count(*) from usage u where u.principal = p.name)::int queries,
        (select count(*) from items i where i.extra #>> '{ingest,by}' = p.name)::int items_added,
        coalesce((select sum(u.cost_usd) from usage u join items i on i.id = u.item_id where i.extra #>> '{ingest,by}' = p.name), 0)::float8 items_usd
      from principals p where p.name like '#%' and ($1::text is null or p.name = $1) order by p.name`, [name ?? null]);
    return r.rows.map((x: any) => ({
      name: x.name, role: x.role, may_add: Boolean(x.may_add), may_research: Boolean(x.may_research), sees_private: Boolean(x.sees_private),
      groups: x.groups ?? [], granted_by: x.granted_by, granted_at: x.granted_at, last_seen: x.last_seen,
      usage: { query_usd: Number(x.query_usd), queries: Number(x.queries), items_added: Number(x.items_added), items_usd: Number(x.items_usd) },
    }));
  }

  /**
   * The evidence for the D57 migration: every '#' name that added items (ingest.by), asked for research, or was
   * refused (audit), with counts and when it was last seen doing so.
   */
  async agentEvidence(): Promise<{ name: string; adds: number; research: number; refused: number; last: string | null }[]> {
    const r = await this.db.query<any>(`with e as (
        select extra #>> '{ingest,by}' name, 1 adds, 0 research, 0 refused, created_at at from items where extra #>> '{ingest,by}' like '#%'
        union all select principal, 0, 1, 0, at from audit where principal like '#%' and op = 'research'
        union all select principal, 0, 0, 1, at from audit where principal like '#%' and op = 'denied')
      select name, sum(adds)::int adds, sum(research)::int research, sum(refused)::int refused, max(at)::text last from e group by name order by name`);
    return r.rows.map((x: any) => ({ name: x.name, adds: Number(x.adds), research: Number(x.research), refused: Number(x.refused), last: x.last }));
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

  /** M47: the languages as set, [] when none are (languages() then answers 'en'). */
  async languagesSet(name: string): Promise<string[]> {
    const r = await this.db.query<{ languages: string[] }>(`select languages from principals where name=$1`, [name]);
    return (r.rows[0]?.languages ?? []).filter(c => /^[a-z]{2}$/.test(c));
  }

  async languages(name: string): Promise<string[]> {
    const r = await this.db.query<{ languages: string[] }>(`select languages from principals where name=$1`, [name]);
    const list = r.rows[0]?.languages;
    if (!list || !list.length) return ['en'];
    const valid = list.filter(c => /^[a-z]{2}$/.test(c));
    return valid.length ? valid : ['en'];
  }

  async setLanguages(name: string, languages: string[]): Promise<boolean> {
    for (const c of languages) if (!/^[a-z]{2}$/.test(c)) throw new Error(`invalid language code: ${String(c).slice(0, 20)}`);
    if (languages.length > 3) throw new Error('at most 3 languages');
    const r = await this.db.query(`update principals set languages=$2, updated_at=now() where name=$1`, [name, languages]);
    return (r.affectedRows ?? 0) > 0;
  }
}
