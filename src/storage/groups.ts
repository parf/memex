// Storage: groups of principals and item/source group shares (Access.md, M28).
import type { PGlite } from '@electric-sql/pglite';

export interface GroupInfo {
  name: string;
  description: string;
  created_by: string;
  created_at: string;
  members: string[];
  sources: string[];
  item_count: number;
}

export class Groups {
  constructor(private db: PGlite) {}

  async list(): Promise<GroupInfo[]> {
    const [gs, ms, ss, ic] = await Promise.all([
      this.db.query<{ name: string; description: string; created_by: string; created_at: string }>(
        `select name, description, created_by, created_at::text created_at from groups order by name`),
      this.db.query<{ group_name: string; principal: string }>(
        `select group_name, principal from group_members order by group_name, principal`),
      this.db.query<{ group_name: string; source_name: string }>(
        `select group_name, source_name from source_shares order by group_name, source_name`),
      this.db.query<{ group_name: string; n: number }>(
        `select group_name, count(*)::int n from item_shares group by group_name`),
    ]);
    const membersBy = new Map<string, string[]>();
    for (const r of ms.rows) { const a = membersBy.get(r.group_name) ?? []; a.push(r.principal); membersBy.set(r.group_name, a); }
    const sourcesBy = new Map<string, string[]>();
    for (const r of ss.rows) { const a = sourcesBy.get(r.group_name) ?? []; a.push(r.source_name); sourcesBy.set(r.group_name, a); }
    const countBy = new Map<string, number>();
    for (const r of ic.rows) countBy.set(r.group_name, Number(r.n));
    return gs.rows.map(g => ({
      ...g,
      members: membersBy.get(g.name) ?? [],
      sources: sourcesBy.get(g.name) ?? [],
      item_count: countBy.get(g.name) ?? 0,
    }));
  }

  async get(name: string): Promise<GroupInfo | null> {
    const all = await this.list();
    return all.find(g => g.name === name) ?? null;
  }

  async exists(name: string): Promise<boolean> {
    const r = await this.db.query<{ name: string }>(`select name from groups where name=$1`, [name]);
    return r.rows.length > 0;
  }

  async create(name: string, description: string, createdBy: string): Promise<boolean> {
    const r = await this.db.query(
      `insert into groups(name, description, created_by) values($1, $2, $3) on conflict(name) do nothing`,
      [name, description, createdBy]);
    return (r.affectedRows ?? 0) > 0;
  }

  async delete(name: string): Promise<boolean> {
    const r = await this.db.query(`delete from groups where name=$1`, [name]);
    return (r.affectedRows ?? 0) > 0;
  }

  async addMember(groupName: string, principal: string, addedBy: string): Promise<void> {
    await this.db.query(
      `insert into group_members(group_name, principal, added_by) values($1, $2, $3) on conflict do nothing`,
      [groupName, principal, addedBy]);
  }

  async removeMember(groupName: string, principal: string): Promise<boolean> {
    const r = await this.db.query(`delete from group_members where group_name=$1 and principal=$2`, [groupName, principal]);
    return (r.affectedRows ?? 0) > 0;
  }

  async shareItem(itemId: number, groupName: string, sharedBy: string): Promise<void> {
    await this.db.query(
      `insert into item_shares(item_id, group_name, shared_by) values($1, $2, $3) on conflict do nothing`,
      [itemId, groupName, sharedBy]);
  }

  async unshareItem(itemId: number, groupName: string): Promise<boolean> {
    const r = await this.db.query(`delete from item_shares where item_id=$1 and group_name=$2`, [itemId, groupName]);
    return (r.affectedRows ?? 0) > 0;
  }

  async shareSource(sourceName: string, groupName: string, sharedBy: string): Promise<void> {
    await this.db.query(
      `insert into source_shares(source_name, group_name, shared_by) values($1, $2, $3) on conflict do nothing`,
      [sourceName, groupName, sharedBy]);
  }

  async unshareSource(sourceName: string, groupName: string): Promise<boolean> {
    const r = await this.db.query(`delete from source_shares where source_name=$1 and group_name=$2`, [sourceName, groupName]);
    return (r.affectedRows ?? 0) > 0;
  }

  async groupsOfItem(itemId: number): Promise<string[]> {
    const r = await this.db.query<{ group_name: string }>(
      `select group_name from item_shares where item_id=$1 order by group_name`, [itemId]);
    return r.rows.map(x => x.group_name);
  }

  async groupsOfSource(sourceName: string): Promise<string[]> {
    const r = await this.db.query<{ group_name: string }>(
      `select group_name from source_shares where source_name=$1 order by group_name`, [sourceName]);
    return r.rows.map(x => x.group_name);
  }

  /** Whether an item is already shared (directly or via its source) with a given group. */
  async isItemSharedWithGroup(itemId: number, sourceName: string, groupName: string): Promise<boolean> {
    const r = await this.db.query<{ ok: number }>(
      `select 1 as ok where exists (select 1 from item_shares where item_id=$1 and group_name=$3)
         or exists (select 1 from source_shares where source_name=$2 and group_name=$3)`,
      [itemId, sourceName, groupName]);
    return r.rows.length > 0;
  }
}
