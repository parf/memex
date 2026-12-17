// M19 backup path safety tests: refuse Git checkouts (.git dir or file) and synced folders
// (markers + known roots), resolve symlinks on nearest existing parent, preserve old backups,
// allow symlinked safe <work>/backups, raise backup-failed alert, and report in status while starting.
import { test, expect, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sharedStore } from '../test/db';
import { checkBackupDir, SYNCED_FOLDER_MARKERS } from './backup-path';
import { backup, status } from './ops';
import { Budget } from '../models/budget';
import { adminPrincipal } from '../core/model';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';

const db = sharedStore();
const dirs: string[] = [];
afterAll(async () => {
  await db.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function mkTmp(prefix = 'mmx-bkpath-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

test('checkBackupDir refuses Git checkout (.git directory and .git worktree file) including non-existent subdirs', () => {
  const root = mkTmp();
  // .git directory
  const repoDir = join(root, 'repo-dir');
  mkdirSync(join(repoDir, '.git'), { recursive: true });
  const r1 = checkBackupDir(join(repoDir, 'nested', 'backups'));
  expect(r1.ok).toBe(false);
  if (!r1.ok) expect(r1.reason).toContain('Git checkout');
  expect(existsSync(join(repoDir, 'nested'))).toBe(false);

  // .git file (git worktree)
  const wtDir = join(root, 'repo-wt');
  mkdirSync(wtDir, { recursive: true });
  writeFileSync(join(wtDir, '.git'), 'gitdir: /somewhere/else\n');
  const r2 = checkBackupDir(join(wtDir, 'backups'));
  expect(r2.ok).toBe(false);
  if (!r2.ok) expect(r2.reason).toContain('Git checkout');
});

test('checkBackupDir refuses every synced-folder marker and known synced root names', () => {
  const root = mkTmp();
  for (let i = 0; i < SYNCED_FOLDER_MARKERS.length; i++) {
    const m = SYNCED_FOLDER_MARKERS[i];
    const forms: ('file' | 'dir')[] = m.kind === 'any' ? ['file', 'dir'] : [m.kind];
    for (const form of forms) {
      const d = join(root, `marker-${i}-${form}`);
      mkdirSync(d, { recursive: true });
      if (form === 'dir') mkdirSync(join(d, m.marker), { recursive: true });
      else writeFileSync(join(d, m.marker), '');
      const res = checkBackupDir(join(d, 'sub', 'backups'));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toContain(m.service);
        expect(res.reason).toContain(m.marker);
      }
    }
  }

  // $HOME/.dropbox/ directory (Dropbox client config dir) must NOT cause false refusal of <home>/var/memex/backups
  const fakeHome = join(root, 'fake-home');
  mkdirSync(join(fakeHome, '.dropbox'), { recursive: true });
  const homeOk = checkBackupDir(join(fakeHome, 'var', 'memex', 'backups'));
  expect(homeOk.ok).toBe(true);

  for (const name of ['Dropbox', 'Nextcloud', 'ownCloud', 'OneDrive', 'OneDrive - Acme', 'Google Drive', 'My Drive', 'iCloud Drive']) {
    const res = checkBackupDir(join(root, name, 'memex', 'backups'));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('synced folder name');
  }

  const icloudSeq = checkBackupDir(join(root, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'backups'));
  expect(icloudSeq.ok).toBe(false);
  if (!icloudSeq.ok) expect(icloudSeq.reason).toContain('iCloud');
});

test('checkBackupDir resolves symlinks: refuses symlink into Git/synced, allows symlinked safe <work>/backups', () => {
  const root = mkTmp();
  // Safe work directory behind a symlink (default <work>/backups does not exist yet)
  const realWork = join(root, 'real-work');
  mkdirSync(realWork, { recursive: true });
  const linkWork = join(root, 'link-work');
  symlinkSync(realWork, linkWork);
  const okRes = checkBackupDir(join(linkWork, 'backups'));
  expect(okRes.ok).toBe(true);
  expect(okRes.realPath).toBe(join(realWork, 'backups'));

  // Symlink pointing into a Syncthing folder
  const synced = join(root, 'syncthing-root');
  mkdirSync(join(synced, '.stfolder'), { recursive: true });
  const badLink = join(root, 'sneaky-link');
  symlinkSync(synced, badLink);
  const badRes = checkBackupDir(join(badLink, 'backups'));
  expect(badRes.ok).toBe(false);
  if (!badRes.ok) expect(badRes.reason).toContain('Syncthing');

  // Broken symlink is refused
  const broken = join(root, 'broken-link');
  symlinkSync(join(root, 'does-not-exist'), broken);
  const brokenRes = checkBackupDir(join(broken, 'backups'));
  expect(brokenRes.ok).toBe(false);
  if (!brokenRes.ok) expect(brokenRes.reason).toContain('symlink');

  // Symlink loop (ELOOP) is refused
  const loopA = join(root, 'loop-a');
  const loopB = join(root, 'loop-b');
  symlinkSync(loopB, loopA);
  symlinkSync(loopA, loopB);
  const loopRes = checkBackupDir(join(loopA, 'backups'));
  expect(loopRes.ok).toBe(false);
  if (!loopRes.ok) expect(loopRes.reason).toContain('symlink loop');
});

test('backup() refusal writes no file, creates no dir, deletes no old backup, and allows symlinked safe <work>/backups', async () => {
  const s = await db.open();
  const root = mkTmp();

  // Refused non-existent dir inside Git checkout -> nothing created
  const gitRoot = join(root, 'git-co');
  mkdirSync(join(gitRoot, '.git'), { recursive: true });
  const missingBk = join(gitRoot, 'new-backups');
  await expect(backup(s, missingBk, 2)).rejects.toThrow('Git checkout');
  expect(existsSync(missingBk)).toBe(false);

  // Refused existing dir with old backup files -> old files untouched (never deleted)
  const existingBk = join(gitRoot, 'old-backups');
  mkdirSync(existingBk, { recursive: true });
  writeFileSync(join(existingBk, 'memex-20260101-000000.tar.gz'), 'old-1');
  writeFileSync(join(existingBk, 'memex-20260102-000000.tar.gz'), 'old-2');
  writeFileSync(join(existingBk, 'memex-20260103-000000.tar.gz'), 'old-3');
  await expect(backup(s, existingBk, 1)).rejects.toThrow('Git checkout');
  expect(readdirSync(existingBk).sort()).toEqual([
    'memex-20260101-000000.tar.gz',
    'memex-20260102-000000.tar.gz',
    'memex-20260103-000000.tar.gz',
  ]);
  // status records backup_error
  const stBad: any = await status(s, new Budget(s, () => 1), adminPrincipal('owner'));
  expect(stBad.backup_error?.error).toContain('Git checkout');

  // Symlinked safe <work>/backups succeeds and clears backup_error
  const realWork = join(root, 'safe-work');
  mkdirSync(realWork, { recursive: true });
  const symWork = join(root, 'sym-work');
  symlinkSync(realWork, symWork);
  const res = await backup(s, join(symWork, 'backups'), 2);
  expect(existsSync(res.path)).toBe(true);
  const stOk: any = await status(s, new Budget(s, () => 1), adminPrincipal('owner'));
  expect(stOk.backup_error).toBeUndefined();
  await s.close();
});

test('Core starts with unsafe backupDir, status shows backup_error, and both backup op and scheduled backup raise backup-failed alert', async () => {
  const root = mkTmp();
  const synced = join(root, 'Dropbox', 'memex-bk');
  const sent: { to: string; body: string }[] = [];
  const bus: CoreBus = {
    send: async (to, body) => { sent.push({ to, body }); return 'm1'; },
    call: async () => { throw new Error('no bus'); },
    bigfileGet: async () => new Uint8Array(),
  };
  const cfg = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', backup_dir: synced }),
  });
  const s = await db.open();
  const core = await Core.open(cfg, bus, () => {}, s);

  // Core started cleanly, and status immediately shows the problem
  const admin = adminPrincipal('owner');
  const stRes: any = await core.api.call(admin, 'status', {});
  expect(stRes.ok).toBe(true);
  expect(stRes.data.backup_error?.error).toContain('Dropbox');
  expect(existsSync(synced)).toBe(false);

  // 1. backup API op refuses and raises backup-failed alert
  const opRes: any = await core.api.call(admin, 'backup', {});
  expect(opRes.ok).toBe(false);
  expect(opRes.message).toContain('Dropbox');
  expect(sent.some(m => m.body.includes('backup-failed:') && m.body.includes('Dropbox'))).toBe(true);
  expect(existsSync(synced)).toBe(false);

  // 2. scheduled backup refuses and raises backup-failed alert
  sent.length = 0;
  await core.schedule('backup');
  expect(sent.some(m => m.body.includes('backup-failed:') && m.body.includes('Dropbox'))).toBe(true);
  expect(existsSync(synced)).toBe(false);

  // 3. Restarting with empty backup_dir (backups off) clears the old backup_error
  const cfgOff = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', backup_dir: '' }),
  });
  const coreOff = await Core.open(cfgOff, bus, () => {}, s);
  const stCleared: any = await coreOff.api.call(admin, 'status', {});
  expect(stCleared.data.backup_error).toBeUndefined();

  await coreOff.close();
});
