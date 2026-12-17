// The FileScan watch (Connectors.md, folder): once an hour memex asks each folder source's FileScan
// agent for its `status` (read-only) and keeps the last answer per source in meta. A paused FileScan
// holds deletes back (its mass-delete guard), so memex shows it and asks the owner once; memex never
// releases the guard itself (`scan confirm:true` is the owner's, after looking at the folder).
import type { Store } from '../storage/db.js';
import type { LocalNames } from './names.js';

/** What memex keeps of the last check of one folder source. */
export interface FolderWatch {
  source: string; agent: string; at: string;
  /** null when the last call was answered; otherwise why it was not (unreachable, timeout, refusal). */
  error: string | null;
  /** From the last answer that came back (kept through an unreachable check). */
  answered_at: string | null;
  paused: { kind: string; reason: string; at: number | string | null } | null;
  pending: number | null; tracked: number | null; effective_mode: string | null;
  /** Whether the owner was asked about the current pause; cleared when it un-pauses. */
  asked: boolean;
  /** Consecutive failed status checks; reset on a good answer. */
  fail_streak?: number;
  /** Whether the owner was told about the current outage; persisted across restarts and reset on a good answer. */
  fail_told?: boolean;
}

export const WATCH_TIMEOUT_MS = 20000;
export const WATCH_FAIL_THRESHOLD = 3;
const key = (source: string) => `filescan_watch:${source}`;

/** FileScan's `status` answer, read as data. A refusal or anything else not a status is an error. */
export function readStatus(body: string, self: string, names: LocalNames):
  { ok: true; paused: FolderWatch['paused']; pending: number | null; tracked: number | null; effective_mode: string | null } | { ok: false; error: string } {
  let d: any;
  try { d = JSON.parse(body); } catch { return { ok: false, error: `not a status answer: ${body.slice(0, 80)}` }; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, error: 'not a status answer' };
  if (d.error) return { ok: false, error: `refused: ${String(d.error.code ?? d.error).slice(0, 60)} ${String(d.error.text ?? '').slice(0, 120)}`.trim() };
  if (!('tracked' in d) && !('paused' in d)) return { ok: false, error: 'not a status answer' };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const p = d.paused;
  const paused = p && typeof p === 'object'
    ? { kind: String(p.kind ?? '').slice(0, 60), reason: String(p.reason ?? '').slice(0, 300), at: typeof p.at === 'number' || typeof p.at === 'string' ? p.at : null }
    : null;
  // memex's own subscription's pending count; summed over all if memex's is not named
  const subs: any[] = Array.isArray(d.subscribers) ? d.subscribers : [];
  const mine = subs.filter(x => typeof x?.target === 'string' && names.same(x.target, self));
  const counted = (mine.length ? mine : subs).map(x => num(x?.pending)).filter((x): x is number => x !== null);
  return {
    ok: true, paused, tracked: num(d.tracked), effective_mode: typeof d.effective_mode === 'string' ? d.effective_mode.slice(0, 40) : null,
    pending: counted.length ? counted.reduce((a, b) => a + b, 0) : null,
  };
}

export async function lastWatch(store: Store, source: string): Promise<FolderWatch | null> {
  const v = await store.getMeta(key(source));
  if (!v) return null;
  try { return JSON.parse(v) as FolderWatch; } catch { return null; }
}

export async function saveWatch(store: Store, w: FolderWatch): Promise<void> { await store.setMeta(key(w.source), JSON.stringify(w)); }

/** The owner's question about a newly paused FileScan. */
export function pausedText(source: string, reason: string): string {
  return `FileScan for ${source} is paused (${reason || 'no reason given'}), holding deletes: check the folder, then run scan confirm:true`;
}

/** Whether a status failure is a permission refusal from FileScan. */
export function isRefusalError(error: string): boolean {
  return /^refused:/i.test(error) || /\bforbidden\b/i.test(error);
}

/** The owner's notice after consecutive failed FileScan status checks. */
export function watchFailText(source: string, agent: string, error: string): string {
  if (isRefusalError(error)) {
    return `FileScan for ${source} refused status (${error}); memex cannot see if it is paused. Run: agent-bus manage '${agent}' --add-to-set-maintainers='#memex'`;
  }
  return `FileScan for ${source} (${agent}) gave no answer to status (${error}); memex cannot see if it is paused.`;
}

/** The folder sources' last checks for the admin's status, with the drift against memex's items. */
export async function folderWatchStatus(store: Store) {
  const out = [];
  for (const src of await store.sources.list()) {
    if (src.connector !== 'folder') continue;
    const w = await lastWatch(store, src.name);
    const items = (await store.db.query<{ n: number }>(`select count(*)::int n from items where source = $1 and archived_at is null`, [src.name])).rows[0].n;
    const agent = String((src.settings as Record<string, unknown>)?.filescan_agent ?? '');
    out.push({
      source: src.name, agent, checked_at: w?.at ?? null, error: w?.error ?? null, answered_at: w?.answered_at ?? null,
      paused: w?.paused ?? null, pending: w?.pending ?? null, tracked: w?.tracked ?? null, effective_mode: w?.effective_mode ?? null,
      items, drift: typeof w?.tracked === 'number' ? w.tracked - items : null,
    });
  }
  return out;
}
