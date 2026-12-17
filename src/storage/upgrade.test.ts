// Tests for offline backup upgrade check (`bun run test:upgrade <backup file>`).
import { test, expect } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, SCHEMA_VERSION } from './schema';
import { migrate, Store } from './db';
import { checkUpgradeFile, checkUpgradeFromDump, formatUpgradeReport } from './upgrade';

const ROOT = join(import.meta.dir, '..', '..');

async function makeBackupAtVersion(version: number, canary: string): Promise<Blob> {
  const db = await PGlite.create({ extensions: { vector } });
  try {
    await migrate(db, MIGRATIONS.slice(0, version));
    await db.query(
      `insert into sources(name,connector,settings,owner,visibility,external_models,accepts_research,priority)
       values('note','note','{}','owner','private',false,false,0) on conflict do nothing`,
    );
    await db.query(
      `insert into items(kind,source,source_key,content_hash,title,body,owner,visibility,trust)
       values('note','note','k1','h1','Secret Title 1',$1,'owner','private','trusted'),
             ('note','note','k2','h2','Secret Title 2','ordinary second body','owner','private','trusted')`,
      [`body containing ${canary}`],
    );
    await db.query(`insert into meta(key,value) values('daily_usd','5') on conflict(key) do update set value=excluded.value`);
    return await db.dumpDataDir('gzip');
  } finally {
    await db.close();
  }
}

test('test:upgrade upgrades a v14 backup in memory, reports new tables, leaks no content, and leaves directory untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mx-up-v14-'));
  const canary = 'UPGRADE_CANARY_NEVER_PRINT_98765';
  try {
    const dump = await makeBackupAtVersion(14, canary);
    const file = join(dir, 'backup-v14.tar.gz');
    writeFileSync(file, new Uint8Array(await dump.arrayBuffer()));
    const beforeFiles = readdirSync(dir);

    const proc = Bun.spawnSync(['bun', 'run', 'test:upgrade', file], { cwd: ROOT });
    const out = proc.stdout.toString('utf8');
    const err = proc.stderr.toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(out).toContain(`schema v14 -> v${SCHEMA_VERSION}`);
    expect(out).toMatch(/upgrade \d+ms, open \d+ms/);
    expect(out).toContain('new tables:');
    expect(out).toContain('ideas (0)');
    expect(out).toContain('idea_names (0)');
    expect(out).toContain('idea_items (0)');
    expect(out).toContain('idea_pairs (0)');
    expect(out).toContain('changed tables: none');
    expect(out + err).not.toContain(canary);
    expect(out + err).not.toContain('Secret Title');
    // Nothing written next to the backup
    expect(readdirSync(dir)).toEqual(beforeFiles);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('test:upgrade says "nothing to upgrade" and exits 0 when backup is already at newest version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mx-up-latest-'));
  try {
    const dump = await makeBackupAtVersion(SCHEMA_VERSION, 'CANARY_LATEST');
    const file = join(dir, 'backup-latest.tar.gz');
    writeFileSync(file, new Uint8Array(await dump.arrayBuffer()));

    const proc = Bun.spawnSync(['bun', 'run', 'test:upgrade', file], { cwd: ROOT });
    const out = proc.stdout.toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(out).toContain('nothing to upgrade');
    expect(out).toContain(`v${SCHEMA_VERSION}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('test:upgrade exits 1 on a broken file and on a directory without writing anything', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mx-up-bad-'));
  const canary = 'BROKEN_FILE_CANARY_54321';
  try {
    const broken = join(dir, 'broken.tar.gz');
    writeFileSync(broken, `not a gzip dump ${canary}`);
    const beforeFiles = readdirSync(dir);

    const pBroken = Bun.spawnSync(['bun', 'run', 'test:upgrade', broken], { cwd: ROOT });
    expect(pBroken.exitCode).toBe(1);
    expect(pBroken.stdout.toString('utf8') + pBroken.stderr.toString('utf8')).not.toContain(canary);

    const pDir = Bun.spawnSync(['bun', 'run', 'test:upgrade', dir], { cwd: ROOT });
    expect(pDir.exitCode).toBe(1);
    expect(pDir.stderr.toString('utf8')).toContain('regular file');
    expect(readdirSync(dir)).toEqual(beforeFiles);

    const pMissing = await checkUpgradeFile(join(dir, 'does-not-exist.tar.gz'));
    expect(pMissing.ok).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkUpgradeFromDump fails if an upgrade step loses a row and never leaks row content on SQL error', async () => {
  const canary = 'SQL_ERR_CANARY_ROW_SECRET_11223';
  const dump = await makeBackupAtVersion(SCHEMA_VERSION, canary);

  // 1. Upgrade step that drops a row from an existing table -> ok: false, reports items (2 -> 1)
  const lossy = await checkUpgradeFromDump(dump, [
    ...MIGRATIONS,
    `delete from items where id = (select min(id) from items);`,
  ]);
  expect(lossy.ok).toBe(false);
  expect(lossy.changedTables).toEqual([{ table: 'items', before: 2, after: 1 }]);
  const report = formatUpgradeReport(lossy);
  expect(report).toContain('items (2 -> 1)');
  expect(report).not.toContain(canary);

  // 2. Failing migration whose Postgres detail contains row content -> error reports step + pg code only, never row content
  const failing = await checkUpgradeFromDump(dump, [
    ...MIGRATIONS,
    `insert into meta(key,value) values('${canary}','val'); insert into meta(key,value) values('${canary}','val');`,
  ]);
  expect(failing.ok).toBe(false);
  expect(failing.error).toContain(`migration v${SCHEMA_VERSION} -> v${SCHEMA_VERSION + 1} failed`);
  expect(formatUpgradeReport(failing)).not.toContain(canary);

  // 3. Store.fromDump still does NOT run upgrades (backup check relies on it)
  const v14 = await makeBackupAtVersion(14, 'v14');
  const st = await Store.fromDump(v14);
  expect(await st.schemaVersion()).toBe(14);
  await st.close();
});
