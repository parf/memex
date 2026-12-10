// Ops (Ops.md): backup made by the database itself with a restore check (H56), one status answer,
// the trace of one item (H55), and alerts without content.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, unlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../storage/db.js';
import type { Budget } from '../models/budget.js';
import type { Principal } from '../core/model.js';
import { adminPrincipal } from '../core/model.js';
import { folderWatchStatus } from '../bus/filescan.js';

export interface BackupResult { id: number; path: string; size: number; items: number }

/** A dump from inside the memex process; readable by its user only; old ones age out (H37, H56). */
export async function backup(store: Store, dir: string, keep = 7): Promise<BackupResult> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const dump = await store.dump();
  const name = `memex-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.tar.gz`;
  const path = join(dir, name);
  writeFileSync(path, new Uint8Array(await dump.arrayBuffer()), { mode: 0o600 });
  const items = (await store.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n;
  const size = statSync(path).size;
  const id = await store.access.addBackup(path, size, items);
  const old = readdirSync(dir).filter(f => /^memex-.*\.tar\.gz$/.test(f)).sort().reverse().slice(keep);
  for (const f of old) unlinkSync(join(dir, f));
  return { id, path, size, items };
}

/** Restore the latest backup into a scratch (in-memory) database and count its items. */
export async function checkBackup(store: Store): Promise<{ ok: boolean; items: number; expected: number; path: string } | null> {
  const [b] = await store.access.backups(1);
  if (!b) return null;
  let items = -1;
  try {
    const r = await Store.fromDump(new Blob([new Uint8Array(readFileSync(b.path))]));
    items = (await r.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n;
    await r.close();
  } catch { items = -1; }
  const ok = items === b.items;
  await store.access.checkedBackup(b.id, items, ok);
  return { ok, items, expected: b.items, path: b.path };
}

export async function status(store: Store, budget: Budget, p: Principal) {
  const admin = p.role === 'admin';
  const base = { items: await store.items.count(p, { includeArchived: false, includeJunk: true }), jobs: await store.jobs.counts(), ...(await budget.state()) };
  if (!admin) return base;
  const sources = (await store.sources.list()).map(s => ({
    name: s.name, connector: s.connector, enabled: s.enabled, external_models: s.external_models, accepts_research: s.accepts_research,
    last_run: s.last_run, last_error: s.last_error, counts: s.counts,
  }));
  const [b] = await store.access.backups(1);
  // arrivals over the last week, and what the models cost per item that arrived (Ops.md)
  const arrivals = (await store.db.query<{ day: string; source: string; items: number }>(`select created_at::date::text as day, source, count(*)::int as items
    from items where created_at > now() - interval '7 days' group by 1,2 order by 1 desc, 2`)).rows;
  const spent7 = (await store.db.query<{ s: number }>(`select coalesce(sum(cost_usd),0)::float8 s from usage where at > now() - interval '7 days'`)).rows[0].s;
  const arrived7 = arrivals.reduce((n, a) => n + a.items, 0);
  const failedIngest = (await store.db.query<{ n: number }>(`select count(*)::int n from failed_ingest where at > now() - interval '1 day'`)).rows[0].n;
  const parked = await store.jobs.parked(10);
  const estimates = await store.sources.estimates();
  const held_items = (await store.db.query<{ n: number }>(`select count(*)::int n from items where held and archived_at is null`)).rows[0].n;
  const suggestions = (await store.db.query<{ n: number }>(`select count(*)::int n from items where extra->'research'->>'state' = 'suggested' and archived_at is null`)).rows[0].n;
  const parked_count = Number((base.jobs as any)?.failed ?? parked.length);
  return {
    ...base, sources, parked, estimates, held_items,
    suggestions_count: suggestions,
    confirm_count: suggestions + estimates.length + parked_count + held_items,
    could_not_ingest_24h: failedIngest,
    arrivals, cost_per_item_usd: arrived7 ? Math.round(Number(spent7) / arrived7 * 1e6) / 1e6 : null,
    last_backup: b ? { at: b.at, items: b.items, checked_at: b.checked_at, check_ok: b.check_ok } : null,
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
