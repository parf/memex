// Backup path safety (M19, Ops.md): refuse to write database backups inside a Git checkout
// or a synced folder (Syncthing, Dropbox, Nextcloud/ownCloud, OneDrive, Google Drive, iCloud).
// All markers and known root names live here in one place and are documented in SETUP.md.
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';

export interface SyncedMarkerRule {
  service: string;
  marker: string;
  kind: 'file' | 'dir' | 'any';
}

/**
 * Files or directories whose presence in the backup path or any ancestor marks a synced folder.
 * `kind` prevents false refusals on client config directories in `$HOME` (e.g. `~/.dropbox/` is a
 * directory, while the marker inside a synced Dropbox folder is a regular file `.dropbox`).
 */
export const SYNCED_FOLDER_MARKERS: readonly SyncedMarkerRule[] = [
  { service: 'Syncthing', marker: '.stfolder', kind: 'any' },
  { service: 'Dropbox', marker: '.dropbox', kind: 'file' },
  { service: 'Dropbox', marker: '.dropbox.cache', kind: 'dir' },
  { service: 'Nextcloud', marker: '.nextcloudsync.log', kind: 'file' },
  { service: 'ownCloud', marker: '.owncloudsync.log', kind: 'file' },
  { service: 'Nextcloud/ownCloud', marker: ['.csync_journal', 'db'].join('.'), kind: 'file' },
  { service: 'Google Drive', marker: '.gd', kind: 'any' },
  { service: 'Google Drive', marker: '.tmp.drivedownload', kind: 'dir' },
  { service: 'iCloud', marker: '.icloud', kind: 'file' },
] as const;

export interface SyncedRootRule {
  service: string;
  match: (segment: string) => boolean;
  label: string;
}

/** Directory names that mark a known synced-folder root when present on the resolved real path. */
export const SYNCED_FOLDER_ROOTS: readonly SyncedRootRule[] = [
  { service: 'Dropbox', label: 'Dropbox', match: s => s.toLowerCase() === 'dropbox' },
  { service: 'Nextcloud', label: 'Nextcloud', match: s => s.toLowerCase() === 'nextcloud' },
  { service: 'ownCloud', label: 'ownCloud', match: s => s.toLowerCase() === 'owncloud' },
  { service: 'OneDrive', label: 'OneDrive', match: s => s.toLowerCase() === 'onedrive' || s.toLowerCase().startsWith('onedrive - ') },
  { service: 'Google Drive', label: 'Google Drive / My Drive', match: s => { const l = s.toLowerCase(); return l === 'google drive' || l === 'my drive' || l === 'googledrive'; } },
  { service: 'iCloud', label: 'iCloud Drive', match: s => s.toLowerCase() === 'icloud drive' },
] as const;

/** Multi-segment path suffixes that mark a synced folder root (e.g. macOS iCloud Drive). */
export const SYNCED_PATH_SEQUENCES: readonly { service: string; segments: readonly string[] }[] = [
  { service: 'iCloud', segments: ['library', 'mobile documents'] },
] as const;

export type BackupPathCheck =
  | { ok: true; realPath: string }
  | { ok: false; realPath: string; reason: string };

function entryExists(p: string): boolean {
  try { lstatSync(p); return true; } catch { return false; }
}

function markerMatches(p: string, kind: SyncedMarkerRule['kind']): boolean {
  try {
    const st = lstatSync(p);
    if (kind === 'file') return st.isFile();
    if (kind === 'dir') return st.isDirectory();
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve `dir` to its real path by following symlinks on the nearest existing ancestor, then
 * re-attaching any not-yet-created tail segments. Never creates or modifies anything on disk.
 */
export function resolveBackupPath(dir: string): string {
  const abs = resolve(dir);
  const root = parse(abs).root;
  const tail: string[] = [];
  let cur = abs;
  while (true) {
    try {
      const real = realpathSync(cur);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch (e: any) {
      if (e?.code === 'ELOOP') {
        throw new Error(`backup directory contains a symlink loop: ${dir}`);
      }
      if (e?.code === 'ENOENT' && entryExists(cur)) {
        // cur itself exists as a broken symlink
        throw new Error(`backup directory symlink target does not exist: ${dir}`);
      }
      if (cur === root) return abs;
      const parent = dirname(cur);
      if (parent === cur) return abs;
      tail.push(cur.slice(parent.length).replace(/^[/\\]+/, ''));
      cur = parent;
    }
  }
}

/**
 * Check whether `dir` (after resolving symlinks on its nearest existing parent) is safe for
 * database backups. Refuses Git work trees (.git directory or file) and synced folders.
 */
export function checkBackupDir(dir: string): BackupPathCheck {
  let realPath: string;
  try {
    realPath = resolveBackupPath(dir);
  } catch (e) {
    return { ok: false, realPath: resolve(dir), reason: (e as Error).message };
  }

  // 1. Check path segments for known synced-folder roots and multi-segment sequences.
  const parts = realPath.split(sep).filter(Boolean);
  const lowerParts = parts.map(p => p.toLowerCase());
  for (const part of parts) {
    for (const rule of SYNCED_FOLDER_ROOTS) {
      if (rule.match(part)) {
        return { ok: false, realPath, reason: `refused backup directory: path contains synced folder name (${rule.service})` };
      }
    }
  }
  for (const seq of SYNCED_PATH_SEQUENCES) {
    for (let i = 0; i <= lowerParts.length - seq.segments.length; i++) {
      if (seq.segments.every((s, j) => lowerParts[i + j] === s)) {
        return { ok: false, realPath, reason: `refused backup directory: path contains synced folder name (${seq.service})` };
      }
    }
  }

  // 2. Walk from realPath up to root checking for .git (file or directory) and synced markers.
  let cur = realPath;
  const root = parse(realPath).root;
  while (true) {
    if (entryExists(cur)) {
      if (entryExists(join(cur, '.git'))) {
        return { ok: false, realPath, reason: 'refused backup directory: inside a Git checkout (.git)' };
      }
      for (const m of SYNCED_FOLDER_MARKERS) {
        if (markerMatches(join(cur, m.marker), m.kind)) {
          return { ok: false, realPath, reason: `refused backup directory: inside synced folder (${m.service}: ${m.marker})` };
        }
      }
    }
    if (cur === root) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return { ok: true, realPath };
}
