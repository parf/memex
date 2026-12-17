// Search relevance takes only the demotions, from the item as it is now; the stored importance (rank@1 gave
// +1 for "younger than 2 days", which never aged out, and +1 for a report) no longer lifts a weaker match.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { search } from './search';
import { ingest } from '../ingest/ingest';
import { importance, searchRelevance, RANK_INSTRUCTION } from '../enrichment/enrichers';
import { adminPrincipal } from '../core/model';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import type { Store } from '../storage/db';

const db = sharedStore();
afterAll(() => db.close());
const admin = adminPrincipal('owner');
const SRC = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true } as const;

async function note(s: Store, key: string, title: string, text: string) {
  return (await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title, text, original: new TextEncoder().encode(key) }, SRC as any, { maxOriginalBytes: 1e6 })).id!;
}
const set = (s: Store, id: number, sql: string, params: unknown[] = []) => s.db.query(`update items set ${sql} where id=$1`, [id, ...params]);
const rankAs = (s: Store, id: number, imp: number, instruction = 'rank@1') =>
  set(s, id, `extra = jsonb_set(extra, '{enrich}', coalesce(extra->'enrich','{}'::jsonb) || jsonb_build_object('rank', jsonb_build_object('importance', $2::int, 'instruction', $3::text)))`, [imp, instruction]);

/** a strong match and a weaker one for "kombucha"; the strong one is first by words alone */
async function pair(s: Store) {
  const best = await note(s, 'best', 'Kombucha fermentation', 'kombucha kombucha: brewing kombucha at home, the kombucha starter and the second kombucha ferment');
  const weak = await note(s, 'weak', 'Tea notes', 'a list of teas; one friend also mentioned kombucha once');
  await s.db.query(`update items set trust='trusted', route='content' where id = any($1::bigint[])`, [[best, weak]]);
  return { best, weak };
}
const order = async (s: Store, q = 'kombucha', o = {}) => (await search(s, admin, q, o)).map(h => h.id);

test('the rule: demotions only for search, never above 1; importance keeps the report point and nothing that ages', () => {
  const ok = { trusted: true, nearCopy: false, ignored: false };
  expect(searchRelevance(ok)).toBe(1);
  expect(searchRelevance({ ...ok, trusted: false })).toBe(0);
  expect(searchRelevance({ ...ok, nearCopy: true })).toBe(0);
  expect(searchRelevance({ ...ok, ignored: true })).toBe(0);
  expect(importance({ ...ok, kind: 'report' })).toBe(2);
  expect(importance({ ...ok, kind: 'note' })).toBe(1);
  expect(importance({ ...ok, trusted: false, ignored: true, kind: 'report' })).toBe(0);
  expect(RANK_INSTRUCTION).toBe('rank@2');
});

test('an item ranked when it was new, or a report, does not pass a better match', async () => {
  const s = await db.open();
  const { best, weak } = await pair(s);
  await rankAs(s, best, 1);
  expect(await order(s)).toEqual([best, weak]);
  await rankAs(s, weak, 3);                                   // stored when new, and a report
  await set(s, weak, `kind='report'`);
  expect(await order(s)).toEqual([best, weak]);
});

test('untrusted, ignored and near-copy items still rank below a weaker match (or, ignored, are not listed)', async () => {
  for (const demote of [`trust='untrusted'`, `route='ignore'`, `extra = jsonb_set(extra, '{enrich}', coalesce(extra->'enrich','{}'::jsonb) || '{"dedup":{"near_copy_of":999}}'::jsonb)`]) {
    const s = await db.open();
    const { best, weak } = await pair(s);
    expect(await order(s)).toEqual([best, weak]);
    await set(s, best, demote);
    const after = await order(s);
    expect(after[0]).toBe(weak);                              // below the weaker match (an ignored item is not listed at all)
    expect(after.includes(best) ? after : [...after, best]).toEqual([weak, best]);
  }
});

test('order=newest and order=important do not read relevance', async () => {
  const s = await db.open();
  const { best, weak } = await pair(s);
  await rankAs(s, best, 3);
  await set(s, weak, `trust='untrusted'`);
  expect(await order(s, 'kombucha', { order: 'newest' })).toEqual([weak, best]);
  expect(await order(s, 'kombucha', { order: 'important' })).toEqual([weak, best]);
});

test('stored rank@1 values are written again once at start, without the age bonus; updated_at stays', async () => {
  const s = await db.open();
  const a = await note(s, 'a', 'new note', 'x');
  const r = await note(s, 'r', 'a report', 'y');
  const u = await note(s, 'u', 'untrusted', 'z');
  const k = await note(s, 'k', 'kept', 'w');
  await s.db.query(`update items set trust='trusted' where id = any($1::bigint[])`, [[a, r, k]]);
  await set(s, r, `kind='report'`);
  await set(s, u, `trust='untrusted'`);
  await rankAs(s, a, 2); await rankAs(s, r, 3); await rankAs(s, u, 1); await rankAs(s, k, 2, 'rank@2');
  await s.db.query(`update items set updated_at='2026-01-01T00:00:00Z'`);
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const logs: string[] = [];
  const core = await Core.open(S, bus, m => logs.push(m), s);
  try {
    const rows = (await s.db.query<any>(`select id, extra #> '{enrich,rank}' rank, updated_at::text u from items where id = any($1::bigint[]) order by id`, [[a, r, u, k]])).rows;
    expect(rows.map((x: any) => [x.id, x.rank.importance, x.rank.instruction])).toEqual([[a, 1, 'rank@2'], [r, 2, 'rank@2'], [u, 0, 'rank@2'], [k, 2, 'rank@2']]);
    expect(rows.every((x: any) => x.u.startsWith('2026-01-01'))).toBe(true);
    expect(logs.some(l => l.includes('rank: 3 items'))).toBe(true);
    expect(await s.items.rerankStale(importance, RANK_INSTRUCTION)).toBe(0);       // once: nothing left marked rank@1
  } finally { await core.close(); }
});
