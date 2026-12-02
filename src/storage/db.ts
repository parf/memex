// Storage: the only module that touches the database (Storage.md).
// PGlite (embedded PostgreSQL) allows one owner process: a lock file guards it (M0 evidence).
import { PGlite } from '@electric-sql/pglite';
import { mkdirSync, openSync, writeFileSync, readFileSync, unlinkSync, closeSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA_VERSION = 1;

const SCHEMA = `
create table if not exists meta(key text primary key, value text not null);
create table if not exists items(
  id bigserial primary key,
  kind text not null,                 -- mail, message, file, page, note, report
  source text not null,               -- mail, note, research, ...
  source_key text not null,           -- unique per source (Message-ID, URL, hash)
  content_hash text not null,         -- XXH3-64 of the original (D40)
  title text not null default '',
  body text not null default '',      -- derived text: what search and models see
  url text,
  author text,
  sent_at timestamptz,
  parent_id bigint references items(id),
  route text,                         -- triage result: research, note, task, junk
  extra jsonb not null default '{}',
  owner text not null default 'owner',
  visibility text not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  tsv tsvector generated always as (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(body,''))) stored,
  unique(source, source_key)
);
create index if not exists items_tsv on items using gin(tsv);
create index if not exists items_parent on items(parent_id);
create table if not exists originals(
  id bigserial primary key,
  item_id bigint not null references items(id),
  bytes bytea not null,
  size int not null,
  truncated boolean not null default false,
  meta jsonb not null default '{}',   -- e.g. fetch time, Last-Modified, ETag (D38)
  created_at timestamptz not null default now()
);
create table if not exists jobs(
  id bigserial primary key,
  item_id bigint not null references items(id),
  step text not null,                 -- triage, research
  state text not null default 'ready',-- ready, running, done, failed, waiting
  attempts int not null default 0,
  lease_until timestamptz,
  wait_reason text,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(item_id, step)
);
create index if not exists jobs_ready on jobs(state, id);
create table if not exists usage(
  id bigserial primary key,
  at timestamptz not null default now(),
  purpose text not null,
  model text,
  cost_usd double precision not null default 0,
  input_chars int,
  cut boolean not null default false,
  item_id bigint,
  bus_message_id text
);
`;

export interface NewItem {
  kind: string; source: string; sourceKey: string; contentHash: string;
  title: string; body: string; url?: string | null; author?: string | null;
  sentAt?: string | null; parentId?: number | null; extra?: Record<string, unknown>;
  original?: { bytes: Uint8Array; truncated: boolean; meta?: Record<string, unknown> };
  firstJob?: string | null;
}

export class Store {
  private constructor(readonly db: PGlite, private lockPath: string) {}

  static async open(dir: string): Promise<Store> {
    if (!dir) throw new Error('memex: no data directory (AGENT_BUS_WORK or MEMEX_DATA)');
    mkdirSync(dir, { recursive: true });
    const lockPath = join(dir, 'memex.lock');
    takeLock(lockPath);
    const db = await PGlite.create(join(dir, 'pg'));
    await db.exec(SCHEMA);
    await db.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(SCHEMA_VERSION)]);
    // jobs left running by a stopped process go back to ready
    await db.query(`update jobs set state='ready', lease_until=null where state='running'`);
    return new Store(db, lockPath);
  }

  async close(): Promise<void> {
    await this.db.close();
    held.delete(this.lockPath);
    try { unlinkSync(this.lockPath); } catch { /* already gone */ }
  }

  /** Item, original and first job in one transaction (H28). Returns the id and whether it was new. */
  async addItem(it: NewItem): Promise<{ id: number; created: boolean }> {
    return this.db.transaction(async tx => {
      const found = await tx.query<{ id: number; content_hash: string }>(
        `select id, content_hash from items where source=$1 and source_key=$2`, [it.source, it.sourceKey]);
      if (found.rows.length) return { id: Number(found.rows[0].id), created: false };
      const r = await tx.query<{ id: number }>(
        `insert into items(kind,source,source_key,content_hash,title,body,url,author,sent_at,parent_id,extra)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [it.kind, it.source, it.sourceKey, it.contentHash, it.title, it.body, it.url ?? null, it.author ?? null,
         it.sentAt ?? null, it.parentId ?? null, JSON.stringify(it.extra ?? {})]);
      const id = Number(r.rows[0].id);
      if (it.original) {
        await tx.query(`insert into originals(item_id,bytes,size,truncated,meta) values($1,$2,$3,$4,$5)`,
          [id, it.original.bytes, it.original.bytes.length, it.original.truncated, JSON.stringify(it.original.meta ?? {})]);
      }
      if (it.firstJob) await tx.query(`insert into jobs(item_id,step) values($1,$2)`, [id, it.firstJob]);
      return { id, created: true };
    });
  }

  async addJob(itemId: number, step: string): Promise<void> {
    await this.db.query(`insert into jobs(item_id,step) values($1,$2) on conflict(item_id,step) do nothing`, [itemId, step]);
  }

  /** Lease the oldest ready job. One process owns the database, so this is safe without SKIP LOCKED races. */
  async leaseJob(seconds = 600): Promise<{ id: number; item_id: number; step: string; attempts: number } | null> {
    const r = await this.db.query<{ id: number; item_id: number; step: string; attempts: number }>(
      `update jobs set state='running', attempts=attempts+1, lease_until=now()+make_interval(secs=>$1), updated_at=now()
       where id=(select id from jobs where state='ready' order by id for update skip locked limit 1)
       returning id, item_id, step, attempts`, [seconds]);
    const j = r.rows[0];
    return j ? { id: Number(j.id), item_id: Number(j.item_id), step: j.step, attempts: j.attempts } : null;
  }

  async finishJob(id: number, result: unknown): Promise<void> {
    await this.db.query(`update jobs set state='done', result=$2, lease_until=null, updated_at=now(), error=null where id=$1`, [id, JSON.stringify(result ?? null)]);
  }

  async failJob(id: number, error: string, final: boolean): Promise<void> {
    await this.db.query(`update jobs set state=$3, error=$2, lease_until=null, updated_at=now() where id=$1`, [id, error.slice(0, 300), final ? 'failed' : 'ready']);
  }

  async waitJob(id: number, reason: string): Promise<void> {
    await this.db.query(`update jobs set state='waiting', wait_reason=$2, attempts=attempts-1, lease_until=null, updated_at=now() where id=$1`, [id, reason]);
  }

  /** Jobs that waited for the daily limit become ready again on a new day. */
  async releaseWaiting(reason: string): Promise<number> {
    const r = await this.db.query(`update jobs set state='ready', wait_reason=null, updated_at=now() where state='waiting' and wait_reason=$1 and updated_at::date < now()::date`, [reason]);
    return r.affectedRows ?? 0;
  }

  async item(id: number): Promise<Record<string, unknown> | null> {
    const r = await this.db.query<Record<string, unknown>>(
      `select id,kind,source,title,body,url,author,sent_at,parent_id,route,extra,created_at from items where id=$1`, [id]);
    return r.rows[0] ?? null;
  }

  async children(id: number): Promise<Record<string, unknown>[]> {
    const r = await this.db.query<Record<string, unknown>>(`select id,kind,title,url from items where parent_id=$1 order by id`, [id]);
    return r.rows;
  }

  async setRoute(id: number, route: string, labels: unknown): Promise<void> {
    await this.db.query(`update items set route=$2, extra = extra || jsonb_build_object('triage',$3::jsonb), updated_at=now() where id=$1`, [id, route, JSON.stringify(labels)]);
  }

  async search(q: string, limit = 10): Promise<Record<string, unknown>[]> {
    const r = await this.db.query<Record<string, unknown>>(
      `select id,kind,title,url,created_at,
              ts_headline('simple', body, websearch_to_tsquery('simple',$1), 'MaxFragments=1,MaxWords=25,MinWords=8') as snippet
       from items where tsv @@ websearch_to_tsquery('simple',$1)
       order by ts_rank(tsv, websearch_to_tsquery('simple',$1)) desc, id desc limit $2`, [q, limit]);
    return r.rows;
  }

  async recent(limit = 10): Promise<Record<string, unknown>[]> {
    const r = await this.db.query<Record<string, unknown>>(`select id,kind,title,route,created_at from items order by id desc limit $1`, [limit]);
    return r.rows;
  }

  async recordUsage(u: { purpose: string; model?: string; cost: number; inputChars?: number; cut?: boolean; itemId?: number; messageId?: string }): Promise<void> {
    await this.db.query(`insert into usage(purpose,model,cost_usd,input_chars,cut,item_id,bus_message_id) values($1,$2,$3,$4,$5,$6,$7)`,
      [u.purpose, u.model ?? null, u.cost, u.inputChars ?? null, u.cut ?? false, u.itemId ?? null, u.messageId ?? null]);
  }

  async spentToday(): Promise<number> {
    const r = await this.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where at::date = now()::date`);
    return Number(r.rows[0].s);
  }

  async counts(): Promise<Record<string, unknown>> {
    const r = await this.db.query<Record<string, unknown>>(
      `select (select count(*)::int from items) items,
              (select count(*)::int from jobs where state='ready') ready,
              (select count(*)::int from jobs where state='running') running,
              (select count(*)::int from jobs where state='waiting') waiting,
              (select count(*)::int from jobs where state='failed') failed`);
    return r.rows[0];
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

const held = new Set<string>();

function takeLock(path: string): void {
  if (held.has(path)) throw new Error('memex: database is in use by this process');
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(path, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      held.add(path);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(readFileSync(path, 'utf8').trim());
      if (pid && pid !== process.pid && alive(pid)) throw new Error(`memex: database is in use by process ${pid}`);
      unlinkSync(path); // stale lock from a process that is gone
    }
  }
  throw new Error('memex: could not take the database lock');
}
