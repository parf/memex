// Storage: sources (configured connectors) with settings, state and counts (Connectors.md, H9, H58),
// and estimates that hold paid work until the admin confirms (H24).
import type { PGlite } from '@electric-sql/pglite';

export interface SourceRow {
  name: string; connector: string; settings: Record<string, unknown>; owner: string; visibility: string;
  external_models: boolean; accepts_research: boolean; enrichers: string[] | null; priority: number; enabled: boolean;
  state: Record<string, unknown>; state_version: number; counts: Record<string, number>; last_run: string | null; last_error: string | null;
}

export class Sources {
  constructor(private db: PGlite) {}

  /** Create the source if it does not exist; an existing one keeps its settings (a second start changes nothing). */
  async ensure(s: Omit<SourceRow, 'state' | 'state_version' | 'counts' | 'last_run' | 'last_error' | 'enabled'> & { enabled?: boolean }): Promise<void> {
    await this.db.query(
      `insert into sources(name,connector,settings,owner,visibility,external_models,accepts_research,enrichers,priority,enabled)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(name) do nothing`,
      [s.name, s.connector, JSON.stringify(s.settings), s.owner, s.visibility, s.external_models, s.accepts_research,
        s.enrichers ? JSON.stringify(s.enrichers) : null, s.priority, s.enabled ?? true]);
  }

  async update(name: string, patch: Partial<Pick<SourceRow, 'settings' | 'external_models' | 'accepts_research' | 'enrichers' | 'priority' | 'enabled' | 'visibility'>>): Promise<boolean> {
    const sets: string[] = []; const vals: unknown[] = [name];
    for (const [k, v] of Object.entries(patch)) {
      vals.push(k === 'settings' || k === 'enrichers' ? JSON.stringify(v) : v);
      sets.push(`${k}=$${vals.length}`);
    }
    if (!sets.length) return false;
    const r = await this.db.query(`update sources set ${sets.join(',')}, updated_at=now() where name=$1`, vals);
    return (r.affectedRows ?? 0) > 0;
  }

  async get(name: string): Promise<SourceRow | null> {
    const r = await this.db.query<SourceRow>(`select * from sources where name=$1`, [name]);
    return r.rows[0] ?? null;
  }

  async list(): Promise<SourceRow[]> { return (await this.db.query<SourceRow>(`select * from sources order by name`)).rows; }

  async remove(name: string): Promise<boolean> {
    const r = await this.db.query(`delete from sources where name=$1`, [name]);
    return (r.affectedRows ?? 0) > 0;
  }

  /** Number of stored items belonging to this source (for removal confirmation). */
  async itemCount(name: string): Promise<number> {
    const r = await this.db.query<{ n: number }>(`select count(*)::int n from items where source=$1`, [name]);
    return Number(r.rows[0]?.n ?? 0);
  }

  /** Tombstone so config-driven ensureSource() at next start does not resurrect a removed source. */
  async isRemoved(name: string): Promise<boolean> {
    const r = await this.db.query(`select 1 from meta where key=$1`, [`source_removed:${name}`]);
    return r.rows.length > 0;
  }

  async clearRemoved(name: string): Promise<void> {
    await this.db.query(`delete from meta where key=$1`, [`source_removed:${name}`]);
  }

  /**
   * Remove a source, its settings, state and shares (cascade), decline any open estimates,
   * drop held/waiting jobs of that source, and write a removal tombstone.
   * Stored items, originals and votes stay intact and readable under their existing visibility.
   */
  async removeWithCleanup(name: string, by: string): Promise<{ removed: boolean; items: number; estimates: number; jobs: number }> {
    return this.db.transaction(async tx => {
      const exists = await tx.query(`select 1 from sources where name=$1`, [name]);
      if (!exists.rows.length) return { removed: false, items: 0, estimates: 0, jobs: 0 };
      const items = Number((await tx.query<{ n: number }>(`select count(*)::int n from items where source=$1`, [name])).rows[0]?.n ?? 0);
      const estRes = await tx.query<{ id: number }>(
        `update estimates set state='declined', decided_at=now(), decided_by=$2 where source=$1 and state='waiting' returning id`,
        [name, by],
      );
      const estIds = estRes.rows.map(r => Number(r.id));
      let dropped = 0;
      if (estIds.length) {
        const ej = await tx.query(
          `update jobs set state='dropped', updated_at=now() where estimate_id = any($1::bigint[]) and state='held'`,
          [estIds],
        );
        dropped += ej.affectedRows ?? 0;
      }
      const sj = await tx.query(
        `update jobs set state='dropped', updated_at=now() where item_id in (select id from items where source=$1) and state in ('waiting','held')`,
        [name],
      );
      dropped += sj.affectedRows ?? 0;
      await tx.query(`delete from sources where name=$1`, [name]);
      await tx.query(
        `insert into meta(key,value) values($1,$2) on conflict(key) do update set value=excluded.value`,
        [`source_removed:${name}`, new Date().toISOString()],
      );
      return { removed: true, items, estimates: estIds.length, jobs: dropped };
    });
  }

  async saveState(name: string, state: Record<string, unknown>, version: number): Promise<void> {
    await this.db.query(`update sources set state=$2, state_version=$3, updated_at=now() where name=$1`, [name, JSON.stringify(state), version]);
  }

  /** Counts, last run and last error (short, without content). */
  async ran(name: string, counts: Record<string, number>, error: string | null): Promise<void> {
    await this.db.query(
      `update sources set last_run=now(), last_error=$3,
         counts = (select coalesce(jsonb_object_agg(k, coalesce((counts->>k)::int,0) + coalesce((($2::jsonb)->>k)::int,0)), '{}'::jsonb)
                   from (select jsonb_object_keys(counts) k union select jsonb_object_keys($2::jsonb)) keys)
       where name=$1`, [name, JSON.stringify(counts), error ? error.slice(0, 200) : null]);
  }

  // ---- estimates (H24) ----

  async openEstimate(source: string, reason: string): Promise<number> {
    const r = await this.db.query<{ id: number }>(`select id from estimates where source=$1 and reason=$2 and state='waiting' order by id desc limit 1`, [source, reason]);
    if (r.rows.length) return Number(r.rows[0].id);
    const n = await this.db.query<{ id: number }>(`insert into estimates(source,reason,items,calls,cost_usd) values($1,$2,0,0,0) returning id`, [source, reason]);
    return Number(n.rows[0].id);
  }

  /** A burst of pushed arrivals counts as a backlog (H24): many new items from one source in a short
   * window, while no estimate of that source was decided lately. The open estimate keeps holding until decided. */
  async burst(source: string, items = 20, minutes = 10): Promise<boolean> {
    const r = await this.db.query<{ waiting: number; decided: number; recent: number }>(
      `select (select count(*) from estimates where source=$1 and state='waiting')::int waiting,
              (select count(*) from estimates where source=$1 and state<>'waiting' and decided_at > now() - interval '60 minutes')::int decided,
              (select count(*) from items where source=$1 and created_at > now() - ($2 || ' minutes')::interval)::int recent`,
      [source, String(minutes)]);
    const x = r.rows[0];
    return Number(x.waiting) > 0 || (Number(x.decided) === 0 && Number(x.recent) >= items);
  }

  async addToEstimate(id: number, items: number, calls: number, cost: number): Promise<void> {
    await this.db.query(`update estimates set items=items+$2, calls=calls+$3, cost_usd=cost_usd+$4 where id=$1`, [id, items, calls, cost]);
  }

  async estimates(state = 'waiting'): Promise<{ id: number; source: string; reason: string; items: number; calls: number; cost_usd: number; created_at: string }[]> {
    const r = await this.db.query<any>(`select id,source,reason,items,calls,cost_usd,created_at from estimates where state=$1 order by id`, [state]);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id) }));
  }

  /** Confirm: the held paid jobs become ready. Decline: they are dropped; items stay, found by keywords. */
  async decide(id: number, confirm: boolean, by: string): Promise<number> {
    return this.db.transaction(async tx => {
      const e = await tx.query(`update estimates set state=$2, decided_at=now(), decided_by=$3 where id=$1 and state='waiting'`, [id, confirm ? 'confirmed' : 'declined', by]);
      if (!(e.affectedRows ?? 0)) return 0;
      const r = await tx.query(`update jobs set state=$2, run_after=now(), updated_at=now() where estimate_id=$1 and state='held'`, [id, confirm ? 'ready' : 'dropped']);
      return r.affectedRows ?? 0;
    });
  }
}
