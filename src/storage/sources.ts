// Storage: sources (configured connectors) with settings, state and counts (Connectors.md, H9, H58),
// and estimates that hold paid work until the admin confirms (H24).
import type { PGlite } from '@electric-sql/pglite';

export const HELD_DELIVERY_CAP = 500;
export const HELD_MAX_ATTEMPTS = 3;

export interface HeldDelivery {
  id: number;
  source: string;
  sender: string;
  topic: string | null;
  tag: string | null;
  message_id: string;
  body: string;
  received_at: string;
  attempts: number;
  last_error: string | null;
  stuck: boolean;
}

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
   * Remove a source, its settings and state, decline any open estimates and drop ONLY the held jobs
   * belonging to those declined estimates (leaving ready/waiting/running jobs intact).
   * Preserves group visibility by materializing source_shares into per-item item_shares,
   * and preserves external_models=false privacy by stamping extra.ingest.external_models=false
   * on the source's items when the source had external_models=false (never flipping false to true).
   * Writes a removal tombstone so config-driven startup does not resurrect the source.
   */
  async removeWithCleanup(name: string, by: string): Promise<{ removed: boolean; items: number; estimates: number; jobs: number }> {
    return this.db.transaction(async tx => {
      const srcRes = await tx.query<{ external_models: boolean }>(`select external_models from sources where name=$1`, [name]);
      if (!srcRes.rows.length) return { removed: false, items: 0, estimates: 0, jobs: 0 };
      const externalModels = Boolean(srcRes.rows[0].external_models);
      const items = Number((await tx.query<{ n: number }>(`select count(*)::int n from items where source=$1`, [name])).rows[0]?.n ?? 0);

      // 1. Preserve group visibility: turn source_shares into per-item item_shares before cascade
      await tx.query(
        `insert into item_shares(item_id, group_name, shared_by, shared_at)
         select i.id, ss.group_name, ss.shared_by, ss.shared_at
         from items i
         join source_shares ss on ss.source_name = i.source
         where i.source = $1
         on conflict(item_id, group_name) do nothing`,
        [name],
      );

      // 2. Preserve external_models=false privacy: stamp items so coalesce(s.external_models, true) cannot turn them on
      if (!externalModels) {
        await tx.query(
          `update items
           set extra = jsonb_set(
             case when jsonb_typeof(extra->'ingest') = 'object' then extra
                  else jsonb_set(coalesce(extra, '{}'::jsonb), '{ingest}', '{}'::jsonb, true) end,
             '{ingest,external_models}',
             'false'::jsonb,
             true
           )
           where source = $1`,
          [name],
        );
      }

      // 3. Decline open estimates and drop ONLY held jobs belonging to those declined estimates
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

      // 4. Delete the source (source_shares cascades) and write removal tombstone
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

  /** The waiting estimate of this source and reason, if any (never opens one). */
  async waitingEstimate(source: string, reason: string): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(`select id from estimates where source=$1 and reason=$2 and state='waiting' order by id desc limit 1`, [source, reason]);
    return r.rows.length ? Number(r.rows[0].id) : null;
  }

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

  // ---- held deliveries for paused chat sources (M6) ----

  /** Store a raw delivery while a chat source is paused; bounded per source. Never logs body. */
  async holdDelivery(
    source: string,
    d: { from: string; topic?: string; tag?: string; messageId: string; body: string },
    cap = HELD_DELIVERY_CAP,
  ): Promise<'held' | 'duplicate' | 'full'> {
    return this.db.transaction(async tx => {
      const dup = await tx.query(`select 1 from held_deliveries where source=$1 and message_id=$2`, [source, d.messageId]);
      if (dup.rows.length) return 'duplicate';
      const cnt = Number((await tx.query<{ n: number }>(`select count(*)::int n from held_deliveries where source=$1`, [source])).rows[0]?.n ?? 0);
      if (cnt >= cap) return 'full';
      await tx.query(
        `insert into held_deliveries(source,sender,topic,tag,message_id,body) values($1,$2,$3,$4,$5,$6)`,
        [source, d.from, d.topic ?? null, d.tag ?? null, d.messageId, d.body],
      );
      return 'held';
    });
  }

  /**
   * Atomically check if a chat source is paused OR has pending (non-stuck) held deliveries waiting
   * to drain; if so, append to held_deliveries (bounded, deduped) so live arrivals never overtake
   * older pending held rows. Rows set aside as stuck do not block live deliveries.
   */
  async holdIfPausedOrBacklogged(
    source: string,
    d: { from: string; topic?: string; tag?: string; messageId: string; body: string },
    cap = HELD_DELIVERY_CAP,
  ): Promise<{ outcome: 'deliver' | 'held' | 'duplicate' | 'full' | 'missing'; enabled: boolean }> {
    return this.db.transaction(async tx => {
      const sr = await tx.query<{ enabled: boolean; connector: string }>(
        `select enabled, connector from sources where name=$1`, [source]);
      if (!sr.rows.length) return { outcome: 'missing', enabled: false };
      const { enabled, connector } = sr.rows[0];
      if (connector !== 'chat') return { outcome: 'deliver', enabled };
      const counts = (await tx.query<{ total: number; pending: number }>(
        `select count(*)::int total, count(*) filter (where not stuck)::int pending from held_deliveries where source=$1`,
        [source],
      )).rows[0];
      const total = Number(counts?.total ?? 0);
      const pending = Number(counts?.pending ?? 0);
      if (enabled && pending === 0) return { outcome: 'deliver', enabled: true };
      const dup = await tx.query(
        `select 1 from held_deliveries where source=$1 and message_id=$2`, [source, d.messageId]);
      if (dup.rows.length) return { outcome: 'duplicate', enabled };
      if (total >= cap) return { outcome: 'full', enabled };
      await tx.query(
        `insert into held_deliveries(source,sender,topic,tag,message_id,body) values($1,$2,$3,$4,$5,$6)`,
        [source, d.from, d.topic ?? null, d.tag ?? null, d.messageId, d.body],
      );
      return { outcome: 'held', enabled };
    });
  }

  async listHeld(source: string, limit = 100, afterId = 0): Promise<HeldDelivery[]> {
    const r = await this.db.query<any>(
      `select id,source,sender,topic,tag,message_id,body,received_at,attempts,last_error,stuck
       from held_deliveries where source=$1 and not stuck and id > $2 order by id asc limit $3`,
      [source, afterId, limit],
    );
    return r.rows.map(x => ({
      ...x,
      id: Number(x.id),
      attempts: Number(x.attempts ?? 0),
      stuck: Boolean(x.stuck),
      received_at: x.received_at instanceof Date ? x.received_at.toISOString() : new Date(x.received_at).toISOString(),
    }));
  }

  /** Record a failed drain attempt; once attempts reach maxAttempts, mark the row stuck so it stops blocking live messages. */
  async markHeldFailed(id: number, error: string, maxAttempts = HELD_MAX_ATTEMPTS): Promise<{ attempts: number; stuck: boolean }> {
    const r = await this.db.query<{ attempts: number; stuck: boolean }>(
      `update held_deliveries
         set attempts = attempts + 1,
             last_error = $2,
             stuck = (attempts + 1 >= $3)
       where id=$1
       returning attempts, stuck`,
      [id, error.slice(0, 200), maxAttempts],
    );
    const row = r.rows[0];
    return { attempts: Number(row?.attempts ?? 0), stuck: Boolean(row?.stuck) };
  }

  /** Give stuck rows for a source one more try (called on resume or startup). */
  async retryStuckHeld(source: string, maxAttempts = HELD_MAX_ATTEMPTS): Promise<number> {
    const r = await this.db.query(
      `update held_deliveries set stuck=false, attempts=greatest(0, $2 - 1) where source=$1 and stuck`,
      [source, maxAttempts],
    );
    return r.affectedRows ?? 0;
  }

  async deleteHeld(id: number): Promise<void> {
    await this.db.query(`delete from held_deliveries where id=$1`, [id]);
  }

  async heldCount(source: string): Promise<number> {
    const r = await this.db.query<{ n: number }>(`select count(*)::int n from held_deliveries where source=$1`, [source]);
    return Number(r.rows[0]?.n ?? 0);
  }

  async heldCounts(): Promise<Map<string, number>> {
    const r = await this.db.query<{ source: string; n: number }>(`select source, count(*)::int n from held_deliveries group by source`);
    return new Map(r.rows.map(x => [x.source, Number(x.n)]));
  }

  async heldStuckCounts(): Promise<Map<string, number>> {
    const r = await this.db.query<{ source: string; n: number }>(`select source, count(*)::int n from held_deliveries where stuck group by source`);
    return new Map(r.rows.map(x => [x.source, Number(x.n)]));
  }
}
