// Ops (Ops.md): backup made by the database itself with a restore check (H56), one status answer,
// the trace of one item (H55), and alerts without content.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, unlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../storage/db.js';
import { estimateNeedsDecision } from '../core/estimates.js';
import type { Budget } from '../models/budget.js';
import type { Principal } from '../core/model.js';
import { adminPrincipal } from '../core/model.js';
import { folderWatchStatus } from '../bus/filescan.js';
import { checkBackupDir } from './backup-path.js';
import { getMailSubError } from '../connectors/mail-subscription.js';

export const BACKUP_ERROR_META_KEY = 'backup_error';

export interface BackupResult { id: number; path: string; size: number; items: number }

/** A dump from inside the memex process; readable by its user only; old ones age out (H37, H56). */
export async function backup(store: Store, dir: string, keep = 7): Promise<BackupResult> {
  const check = checkBackupDir(dir);
  if (!check.ok) {
    await store.setMeta(BACKUP_ERROR_META_KEY, JSON.stringify({ at: new Date().toISOString(), error: check.reason }));
    throw new Error(check.reason);
  }
  const targetDir = check.realPath;
  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  chmodSync(targetDir, 0o700);
  const dump = await store.dump();
  const name = `memex-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.tar.gz`;
  const path = join(targetDir, name);
  writeFileSync(path, new Uint8Array(await dump.arrayBuffer()), { mode: 0o600 });
  const items = await store.items.total();
  const size = statSync(path).size;
  const id = await store.access.addBackup(path, size, items);
  const old = readdirSync(targetDir).filter(f => /^memex-.*\.tar\.gz$/.test(f)).sort().reverse().slice(keep);
  for (const f of old) unlinkSync(join(targetDir, f));
  if (await store.getMeta(BACKUP_ERROR_META_KEY)) await store.setMeta(BACKUP_ERROR_META_KEY, '');
  return { id, path, size, items };
}

/** Restore the latest backup into a scratch (in-memory) database and count its items. */
export async function checkBackup(store: Store): Promise<{ ok: boolean; items: number; expected: number; path: string } | null> {
  const [b] = await store.access.backups(1);
  if (!b) return null;
  let items = -1;
  try {
    const r = await Store.fromDump(new Blob([new Uint8Array(readFileSync(b.path))]));
    items = await r.items.total();
    await r.close();
  } catch { items = -1; }
  const ok = items === b.items;
  await store.access.checkedBackup(b.id, items, ok);
  return { ok, items, expected: b.items, path: b.path };
}

export async function status(store: Store, budget: Budget, p: Principal) {
  const admin = p.role === 'admin';
  const base = { items: await store.items.count(p, { includeArchived: false, includeJunk: true, includeNoindex: true }), ...(await budget.state()) };
  if (!admin) return base;
  // the job counts are a person's only (an admin, not a bus agent, as for IDEAs), of their own items: global counts
  // move with everyone's activity, an IDEA accepted on a private item included (M36: no other role sees a trace)
  const person = !p.name.startsWith('#');
  const jobs = person ? await store.jobs.counts(p.user) : {};
  const [heldCounts, stuckCounts] = await Promise.all([store.sources.heldCounts(), store.sources.heldStuckCounts()]);
  const sources = await Promise.all((await store.sources.list()).map(async s => {
    const subErr = s.connector === 'mail' ? await getMailSubError(store, s.name) : null;
    const heldN = heldCounts.get(s.name) ?? 0;
    const stuckN = stuckCounts.get(s.name) ?? 0;
    return {
      name: s.name, connector: s.connector, enabled: s.enabled, external_models: s.external_models, accepts_research: s.accepts_research,
      last_run: s.last_run, last_error: s.last_error, counts: s.counts,
      ...(heldN > 0 ? { held_deliveries: heldN } : {}),
      ...(stuckN > 0 ? { held_stuck: stuckN } : {}),
      ...(subErr ? { subscription_error: subErr } : {}),
    };
  }));
  const [b] = await store.access.backups(1);
  // arrivals over the last week, and what the models cost per item that arrived (Ops.md)
  const arrivals = await store.items.arrivalsLastWeek();
  const spent7 = await store.usage.spentLastWeek();
  const arrived7 = arrivals.reduce((n, a) => n + a.items, 0);
  const failedIngest = await store.usage.failedIngestLastDay();
  const parked = await store.jobs.parked(10);
  const estimates = await store.sources.estimates();
  const held_items = await store.items.heldCount();
  const suggestions = await store.items.suggestedResearchCount();
  const choose = await store.items.chooseCount();   // M53: each select-matches card is one decision
  // the parked count is the whole queue's (the list is global too), whoever reads the counts above
  const parked_count = Number((await store.jobs.counts()).failed ?? parked.length);
  let backup_error: { at: string; error: string } | null = null;
  const rawBkErr = await store.getMeta(BACKUP_ERROR_META_KEY);
  if (rawBkErr) {
    try {
      const parsed = JSON.parse(rawBkErr);
      if (parsed && typeof parsed.error === 'string') backup_error = { at: String(parsed.at ?? ''), error: parsed.error };
    } catch { backup_error = { at: '', error: rawBkErr }; }
  }
  const actionableEstimates = estimates.filter(estimateNeedsDecision);
  return {
    ...base, ...(person ? { jobs } : {}), sources, parked, estimates, held_items,
    suggestions_count: suggestions,
    confirm_count: suggestions + choose + actionableEstimates.length + parked_count + held_items,
    could_not_ingest_24h: failedIngest,
    arrivals, cost_per_item_usd: arrived7 ? Math.round(Number(spent7) / arrived7 * 1e6) / 1e6 : null,
    last_backup: b ? { at: b.at, items: b.items, checked_at: b.checked_at, check_ok: b.check_ok } : null,
    ...(backup_error ? { backup_error } : {}),
    schema: await store.schemaVersion(),
    folders: await folderWatchStatus(store),
  };
}

/** The whole story of one item: events, jobs, model calls with bus message ids, cost (H55). */
export async function trace(store: Store, owner: string, id: number) {
  const p = adminPrincipal(owner);
  const it = await store.items.get(p, id);
  if (!it) return null;
  const usage = await store.usage.ofItem(id);
  return {
    item: { id: it.id, kind: it.kind, source: it.source, source_key: it.source_key, title: it.title, route: it.route, trust: it.trust,
      held: it.held, created_at: it.created_at, updated_at: it.updated_at, surface: it.surface },
    made_by: (it.extra as any)?.enrich ?? {}, route: (it.extra as any)?.route ?? null, ingest: (it.extra as any)?.ingest ?? null,
    originals: await store.items.originals(p, id),
    jobs: await store.jobs.ofItem(id),
    history: await store.jobs.history(id),
    calls: usage,
    cost_usd: Math.round(usage.reduce((a, u) => a + Number(u.cost_usd), 0) * 1e6) / 1e6,
    research_runs: await store.runs.ofItem(id),
    related: await store.vectors.related(p, id, 20),
  };
}

/** An alert line without content, for #eventlog (Ops.md). */
export function alertText(kind: 'job-parked' | 'limit-reached' | 'connector-error' | 'backup-failed', detail: string): string {
  return `${kind}: ${detail.replace(/\s+/g, ' ').slice(0, 160)}`;
}
