// Schedules held by #memex (Ops.md), reconciled by identity (M27). A schedule registered under the
// qualified name and one under the bare name are the same schedule: a start under the other
// spelling neither adds a second one nor rewrites the first one's target.
import { parseName, type LocalNames } from './names.js';

export interface ScheduleRow { id: string; target: string; body: string; expr?: string; enabled?: boolean }

/** The record's schedules, as the SDK gives them (`bus.record(name).schedules`). */
export interface ScheduleStore {
  list(): Promise<ScheduleRow[]>;
  add(spec: { expr: string; target: string; body: string }): Promise<unknown>;
  edit(id: string, spec: { expr: string; target: string; body: string }): Promise<unknown>;
}

export interface Reconciled { added: string[]; changed: string[]; skipped?: string }

export async function reconcileSchedules(store: ScheduleStore, self: string, wanted: Record<string, string>, names: LocalNames,
  log: (m: string) => void = () => {}): Promise<Reconciled> {
  const done: Reconciled = { added: [], changed: [] };
  const all = await store.list();
  // a bare-named process that does not know its realm cannot tell its own qualified schedules from
  // another realm's: it changes nothing rather than add second copies
  if (!names.realm && parseName(self).realm === null && all.some(x => parseName(x.target).base === parseName(self).base && parseName(x.target).realm !== null)) {
    done.skipped = 'realm not known';
    log('schedules not reconciled: realm not known');
    return done;
  }
  const have = all.filter(x => names.same(x.target, self));
  for (const [body, expr] of Object.entries(wanted)) {
    const mine = have.filter(x => x.body === body);
    if (mine.some(x => x.expr === expr)) continue;
    const cur = mine[0];
    if (!cur) {
      await store.add({ expr, target: self, body });
      done.added.push(body); log(`schedule added: ${body} ${expr}`);
      continue;
    }
    // the target keeps the spelling it was registered under: the daemon reads both
    await store.edit(cur.id, { expr, target: cur.target, body });
    done.changed.push(body); log(`schedule changed: ${body} ${expr}`);
  }
  return done;
}
