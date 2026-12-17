// Storage: offline upgrade check against a backup dump, strictly in memory (never opens the live DB).
// Reports table names and counts only — never row content or raw error details.
import { statSync, readFileSync } from 'node:fs';
import { Store, migrate, schemaVersion } from './db.js';
import { MIGRATIONS } from './schema.js';
import type { PGlite } from '@electric-sql/pglite';

export interface TableChange {
  table: string;
  before: number;
  after: number;
}

export interface UpgradeCheckResult {
  ok: boolean;
  nothingToUpgrade?: boolean;
  oldVersion: number;
  newVersion: number;
  openMs: number;
  upgradeMs: number;
  changedTables: TableChange[];
  newTables: { table: string; count: number }[];
  error?: string;
}

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;

async function countTables(db: PGlite): Promise<Map<string, number>> {
  const r = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name`,
  );
  const out = new Map<string, number>();
  for (const row of r.rows) {
    const name = row.table_name;
    if (!SAFE_IDENT.test(name)) continue;
    // Exclude the schema version row in `meta` so updating/inserting it never counts as a data change.
    const sql = name === 'meta'
      ? `select count(*)::int n from "meta" where key <> 'schema'`
      : `select count(*)::int n from "${name}"`;
    const c = await db.query<{ n: number }>(sql);
    out.set(name, Number(c.rows[0]?.n ?? 0));
  }
  return out;
}

/**
 * Restore a backup dump in memory, snapshot schema version + per-table row counts, run `migrations`,
 * and report new tables and any existing table whose count changed. Never logs or returns row content.
 */
export async function checkUpgradeFromDump(
  dump: Blob,
  migrations: readonly string[] = MIGRATIONS,
): Promise<UpgradeCheckResult> {
  const openStart = Date.now();
  const target = migrations.length;
  let store: Store | null = null;
  try {
    store = await Store.fromDump(dump);
  } catch {
    return {
      ok: false, oldVersion: 0, newVersion: 0, openMs: Date.now() - openStart, upgradeMs: 0,
      changedTables: [], newTables: [], error: 'could not open backup file',
    };
  }
  const openMs = Date.now() - openStart;

  try {
    const oldVersion = await schemaVersion(store.db);
    if (oldVersion > target) {
      return {
        ok: false, oldVersion, newVersion: oldVersion, openMs, upgradeMs: 0,
        changedTables: [], newTables: [],
        error: `backup schema v${oldVersion} is newer than checkout v${target}`,
      };
    }
    if (oldVersion === target) {
      return {
        ok: true, nothingToUpgrade: true, oldVersion, newVersion: oldVersion,
        openMs, upgradeMs: 0, changedTables: [], newTables: [],
      };
    }

    const before = await countTables(store.db);
    const upgradeStart = Date.now();
    try {
      await migrate(store.db, migrations);
    } catch (e: any) {
      const upgradeMs = Date.now() - upgradeStart;
      const reached = await schemaVersion(store.db).catch(() => oldVersion);
      const code = typeof e?.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) ? ` (pg ${e.code})` : '';
      return {
        ok: false, oldVersion, newVersion: reached, openMs, upgradeMs,
        changedTables: [], newTables: [],
        error: `migration v${reached} -> v${reached + 1} failed${code}`,
      };
    }
    const upgradeMs = Date.now() - upgradeStart;

    const newVersion = await schemaVersion(store.db);
    const after = await countTables(store.db);
    const changedTables: TableChange[] = [];
    const newTables: { table: string; count: number }[] = [];

    for (const [table, count] of after) {
      if (!before.has(table)) {
        newTables.push({ table, count });
      } else {
        const prev = before.get(table)!;
        if (prev !== count) changedTables.push({ table, before: prev, after: count });
      }
    }
    for (const [table, prev] of before) {
      if (!after.has(table)) changedTables.push({ table, before: prev, after: 0 });
    }

    return {
      ok: changedTables.length === 0,
      oldVersion, newVersion, openMs, upgradeMs,
      changedTables, newTables,
    };
  } finally {
    await store.close().catch(() => {});
  }
}

/** Validate that `filePath` is an existing regular file, read it, and run `checkUpgradeFromDump`. */
export async function checkUpgradeFile(
  filePath: string,
  migrations: readonly string[] = MIGRATIONS,
): Promise<UpgradeCheckResult> {
  const start = Date.now();
  let st;
  try {
    st = statSync(filePath);
  } catch {
    return {
      ok: false, oldVersion: 0, newVersion: 0, openMs: Date.now() - start, upgradeMs: 0,
      changedTables: [], newTables: [], error: 'backup path does not exist',
    };
  }
  if (!st.isFile()) {
    return {
      ok: false, oldVersion: 0, newVersion: 0, openMs: Date.now() - start, upgradeMs: 0,
      changedTables: [], newTables: [], error: 'backup path must be a regular file',
    };
  }
  let dump: Blob;
  try {
    dump = new Blob([new Uint8Array(readFileSync(filePath))]);
  } catch {
    return {
      ok: false, oldVersion: 0, newVersion: 0, openMs: Date.now() - start, upgradeMs: 0,
      changedTables: [], newTables: [], error: 'could not read backup file',
    };
  }
  return checkUpgradeFromDump(dump, migrations);
}

export function formatUpgradeReport(r: UpgradeCheckResult): string {
  if (r.error) {
    const timing = r.upgradeMs > 0 ? `upgrade ${r.upgradeMs}ms, open ${r.openMs}ms` : `open ${r.openMs}ms`;
    return `upgrade failed (${timing}): ${r.error}`;
  }
  if (r.nothingToUpgrade) {
    return `schema v${r.oldVersion} -> v${r.newVersion} (open ${r.openMs}ms): nothing to upgrade`;
  }
  const lines = [`schema v${r.oldVersion} -> v${r.newVersion} (upgrade ${r.upgradeMs}ms, open ${r.openMs}ms)`];
  lines.push(
    r.newTables.length
      ? `new tables: ${r.newTables.map(t => `${t.table} (${t.count})`).join(', ')}`
      : 'new tables: none',
  );
  lines.push(
    r.changedTables.length
      ? `changed tables: ${r.changedTables.map(t => `${t.table} (${t.before} -> ${t.after})`).join(', ')}`
      : 'changed tables: none',
  );
  return lines.join('\n');
}
