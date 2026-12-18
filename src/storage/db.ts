// Storage: the database and the only code that touches it (Storage.md).
// PGlite (embedded PostgreSQL) allows one owner process: a lock file guards it (M0 evidence).
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { mkdirSync, openSync, writeFileSync, readFileSync, unlinkSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS, SCHEMA_VERSION } from './schema.js';
import { Items } from './items.js';
import { Jobs } from './jobs.js';
import { Usage } from './usage.js';
import { Vectors } from './vectors.js';
import { Runs } from './research.js';
import { Sources } from './sources.js';
import { AccessRepo } from './access.js';
import { Votes } from './votes.js';
import { Groups } from './groups.js';
import { Categories, setMeta } from './categories.js';
import { GoldenRuns } from './golden.js';
import { Ideas } from './ideas.js';
import { IdeaRuns, IdeaRunsReview } from './idea-runs.js';
import { Replacements } from './replacements.js';
import { Rewrites } from './rewrites.js';
import { ChatPosts } from './chat-posts.js';
import { Requests } from './requests.js';
import { Chat } from './chat.js';
import { References } from './references.js';

export type Q = PGlite | Transaction;

export class Store {
  readonly items: Items;
  readonly jobs: Jobs;
  readonly usage: Usage;
  readonly vectors: Vectors;
  readonly runs: Runs;
  readonly sources: Sources;
  readonly access: AccessRepo;
  readonly votes: Votes;
  readonly groups: Groups;
  readonly categories: Categories;
  readonly golden: GoldenRuns;
  readonly ideas: Ideas;
  readonly ideaRuns: IdeaRuns;
  readonly ideaReview: IdeaRunsReview;
  readonly replacements: Replacements;
  readonly rewrites: Rewrites;
  readonly chatPosts: ChatPosts;
  readonly requests: Requests;
  readonly references: References;
  readonly chat: Chat;

  private constructor(readonly db: PGlite, private lockPath: string | null) {
    this.items = new Items(db);
    this.jobs = new Jobs(db);
    this.usage = new Usage(db);
    this.vectors = new Vectors(db);
    this.runs = new Runs(db);
    this.sources = new Sources(db);
    this.access = new AccessRepo(db);
    this.votes = new Votes(db);
    this.groups = new Groups(db);
    this.categories = new Categories(db);
    this.golden = new GoldenRuns(db);
    this.ideas = new Ideas(db);
    this.ideaRuns = new IdeaRuns(db);
    this.ideaReview = new IdeaRunsReview(db);
    this.replacements = new Replacements(db);
    this.rewrites = new Rewrites(db);
    this.chatPosts = new ChatPosts(db);
    this.requests = new Requests(db);
    this.references = new References(db);
    this.chat = new Chat(db);
  }

  /** Open (and create or upgrade) the database in dir. ':memory:' opens a throwaway one. */
  static async open(dir: string): Promise<Store> {
    let lockPath: string | null = null;
    let db: PGlite;
    if (dir === ':memory:') {
      db = await PGlite.create({ extensions: { vector } });
    } else {
      if (!dir) throw new Error('memex: no data directory (AGENT_BUS_WORK or MEMEX_DATA)');
      mkdirSync(dir, { recursive: true });
      lockPath = join(dir, 'memex.lock');
      takeLock(lockPath);
      try { db = await PGlite.create(join(dir, 'pg'), { extensions: { vector } }); }
      catch (e) { releaseLock(lockPath); throw e; }
    }
    await migrate(db);
    // jobs left running by a stopped process go back to ready; their lease is gone with the process
    await db.query(`update jobs set state='ready', lease_until=null where state='running'`);
    return new Store(db, lockPath);
  }

  /** Open a database restored from a dump, in memory, for the backup check (H56). */
  static async fromDump(dump: Blob): Promise<Store> {
    const db = await PGlite.create({ loadDataDir: dump, extensions: { vector } });
    return new Store(db, null);
  }

  /** M37: a backup opened in memory and brought to this schema, for a trial that never touches the live database. */
  static async trialFromDump(dump: Blob): Promise<Store> {
    const db = await PGlite.create({ loadDataDir: dump, extensions: { vector } });
    await migrate(db);
    await db.query(`update jobs set state='ready', lease_until=null where state='running'`);
    return new Store(db, null);
  }

  async schemaVersion(): Promise<number> { return schemaVersion(this.db); }

  /** Installation settings changed at run time (e.g. the daily limit), kept in the database. */
  async getMeta(key: string): Promise<string | null> {
    const r = await this.db.query<{ value: string }>(`select value from meta where key=$1`, [key]);
    return r.rows[0]?.value ?? null;
  }

  /** q: a transaction from tx(), to write the setting together with other writes. */
  async setMeta(key: string, value: string, q: Q = this.db): Promise<void> {
    await setMeta(q, key, value);
  }

  /** A dump made by the database itself (H56), never a copy of files under a running database. */
  async dump(): Promise<Blob> { return this.db.dumpDataDir('gzip'); }

  async close(): Promise<void> {
    await this.db.close();
    if (this.lockPath) releaseLock(this.lockPath);
  }

  /** Several writes in one step; nothing is written if fn throws. */
  tx<T>(fn: (q: Transaction) => Promise<T>): Promise<T> { return this.db.transaction(fn); }
}

export async function schemaVersion(db: Q): Promise<number> {
  const t = await db.query<{ n: number }>(`select count(*)::int n from information_schema.tables where table_name='meta'`);
  if (!t.rows[0].n) return 0;
  const r = await db.query<{ value: string }>(`select value from meta where key='schema'`);
  return r.rows.length ? Number(r.rows[0].value) : 0;
}

export async function migrate(db: PGlite, migrations: readonly string[] = MIGRATIONS): Promise<void> {
  const target = migrations.length;
  const have = await schemaVersion(db);
  if (have > target) throw new Error(`memex: database schema ${have} is newer than this code (${target})`);
  for (let v = have; v < target; v++) {
    await db.transaction(async tx => {
      await tx.exec(migrations[v]);
      await tx.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
    });
  }
}

// ---- the lock: one owner process ----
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
      // inside the runner sandbox every start may get the same pid: our own pid means a stale lock
      if (pid && pid !== process.pid && alive(pid)) throw new Error(`memex: database is in use by process ${pid}`);
      unlinkSync(path);
    }
  }
  throw new Error('memex: could not take the database lock');
}

function releaseLock(path: string): void {
  held.delete(path);
  try { unlinkSync(path); } catch { /* already gone */ }
}
