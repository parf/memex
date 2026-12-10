// Shared in-process PGlite test harness: migrates once per run (via dumpDataDir snapshot)
// and resets between tests via TRUNCATE ... RESTART IDENTITY CASCADE. Zero disk DBs.
import { Store } from '../storage/db';

let snapshotPromise: Promise<Blob> | null = null;
const resetSqlByStore = new WeakMap<Store, string>();

/** One migrated empty-DB snapshot per process, or loaded from MEMEX_TEST_SNAPSHOT when set by the runner. */
export function snapshotBlob(): Promise<Blob> {
  if (!snapshotPromise) {
    snapshotPromise = (async () => {
      const path = process.env.MEMEX_TEST_SNAPSHOT;
      if (path) {
        const f = Bun.file(path);
        if (await f.exists()) return new Blob([await f.arrayBuffer()]);
      }
      const s = await Store.open(':memory:');
      try {
        return await s.dump();
      } finally {
        await s.close();
      }
    })();
  }
  return snapshotPromise;
}

/** Open an isolated in-memory Store restored from the migrated snapshot (~350ms vs ~2.5s for fresh migrate). */
export async function openTestStore(): Promise<Store> {
  return Store.fromDump(await snapshotBlob());
}

/** Wipe all user data and test meta keys from a Store while keeping the migrated schema (~20ms). */
export async function resetStore(store: Store): Promise<void> {
  let sql = resetSqlByStore.get(store);
  if (!sql) {
    const r = await store.db.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname = 'public' and tablename <> 'meta' order by tablename`,
    );
    const tables = r.rows.map(row => `"${row.tablename}"`).join(', ');
    sql = `${tables ? `truncate table ${tables} restart identity cascade; ` : ''}delete from meta where key <> 'schema';`;
    resetSqlByStore.set(store, sql);
  }
  await store.db.exec(sql);
}

/**
 * One in-memory PGlite Store per test file.
 * - First open() restores from the migrated snapshot.
 * - Subsequent open() calls TRUNCATE all tables + reset non-schema meta keys.
 * - store.close() / core.close() inside tests becomes a no-op; call close() in afterAll.
 */
export function sharedStore(): { open: () => Promise<Store>; close: () => Promise<void> } {
  let real: Store | null = null;
  let realClose: (() => Promise<void>) | null = null;

  const open = async (): Promise<Store> => {
    if (!real) {
      real = await openTestStore();
      realClose = real.close.bind(real);
      real.close = async () => {};
    } else {
      await resetStore(real);
    }
    return real;
  };

  const close = async (): Promise<void> => {
    if (realClose) {
      const fn = realClose;
      realClose = null;
      real = null;
      await fn();
    }
  };

  return { open, close };
}

/** Wait until `cond()` returns a truthy value, or throw after `timeoutMs`. */
export async function until<T>(
  cond: () => T | Promise<T>,
  timeoutMs = 2000,
  stepMs = 5,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await cond();
    if (v) return v as NonNullable<T>;
    if (Date.now() >= deadline) throw new Error(`until(): condition not met within ${timeoutMs}ms`);
    await Bun.sleep(stepMs);
  }
}
