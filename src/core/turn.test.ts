// The long database loops take turns (core/turn.ts): the database runs in this process and its awaits never give the
// event loop a turn, so a loop that did not would hold chat, mail, the folders and the bus until it ended (the M47 sweep
// held the core for minutes). One stall test per loop family: a 5 ms timer, standing for the other surfaces, runs
// beside a pass over a base big enough that the pass takes well over a turn; it must keep ticking.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import type { Store } from '../storage/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal } from './model';
import { turns, yieldTurn, chunks, TURN_MS } from './turn';
import { renameCategories, RECAT_SOURCE } from './recategorize';
import { CATEGORIES_META_KEY } from './categories';

const db = sharedStore();
afterAll(() => db.close());
const admin = adminPrincipal('owner');
const N = 1500;

/** Items in bulk, with what each pass reads: a summary, a category list, a route. */
async function bulk(s: Store, extra: object, route = 'content', o: { source?: string; kind?: string; n?: number } = {}) {
  await s.db.query(`insert into items(source, source_key, kind, title, body, content_hash, route, extra)
    select $4, 'b' || g, $5, 'Note ' || g, 'Body text number ' || g, 'h' || g, $2, $1::jsonb from generate_series(1, $3::int) g`,
    [JSON.stringify(extra), route, o.n ?? N, o.source ?? 'note', o.kind ?? 'note']);
}
const api = (s: Store) => new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, [noteConnector]),
  budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20, wake: () => {}, embedModel: 'emb', log: () => {} });

/** Run `fn` beside a 5 ms timer: how long it took, how often the timer ran, the longest it was held. */
async function stall(fn: () => Promise<unknown>) {
  let maxGap = 0, last = performance.now(), ticks = 0;
  const iv = setInterval(() => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; ticks++; }, 5);
  const t = performance.now();
  try { await fn(); } finally { clearInterval(iv); }
  const end = performance.now();
  return { ms: end - t, ticks, maxGap: Math.max(maxGap, end - last) };
}
/** The pass took several turns' time, the timer kept running, and it was never held anywhere near a second. */
function tookTurns(r: { ms: number; ticks: number; maxGap: number }) {
  expect(r.ms).toBeGreaterThan(4 * TURN_MS);                                   // the fixture is big enough to tell
  expect(r.ticks).toBeGreaterThan(1);                                          // without turns: 0 ticks until the end
  expect(r.maxGap).toBeLessThan(500);
}

test('the helper: turns() yields once its slice is spent and is cheap before; chunks; yieldTurn lets a timer run', async () => {
  const turn = turns(20);
  let ran = false;
  setTimeout(() => { ran = true; }, 0);
  for (let i = 0; i < 1000; i++) await turn();                                 // well under 20 ms: no turn taken
  expect(ran).toBe(false);
  const t = performance.now(); while (performance.now() - t < 25) { /* spend the slice */ }
  await turn();
  expect(ran).toBe(true);
  expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  let r2 = false; setTimeout(() => { r2 = true; }, 0); await yieldTurn(); expect(r2).toBe(true);
});

// extract-pass and the pages repair queue job by job through the same turns() as the M48 passes below
test('requeue loops take turns: digest-backfill, in chunked transactions', async () => {
  const s = await db.open();
  await bulk(s, { enrich: { summarize: { summary: 'A summary.', tags: [] } } });
  const a = api(s);
  const r = await stall(() => a.call(admin, 'digestbackfill', { yes: true }));
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from jobs where step='digest'`)).rows[0].n).toBe(N);
  tookTurns(r);
  await s.close();
});

test('category passes take turns: a rename over every item (one transaction), the run\'s hold, the M48 source apply and removal', async () => {
  const s = await db.open();
  await s.setMeta(CATEGORIES_META_KEY, JSON.stringify({ tech: 'Technology', misc: 'Other things' }));
  await bulk(s, { enrich: { categorize: { category: 'tech', list: [{ category: 'tech', weight: 0.9 }] } } });
  const rename = await stall(() => renameCategories(s, ['tech'], 'computing'));
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from items where extra #>> '{enrich,categorize,category}' = 'computing'`)).rows[0].n).toBe(N);
  tookTurns(rename);
  const ids = (await s.db.query<{ id: number }>(`select id::int id from items order by id`)).rows.map(x => x.id);
  const est = await s.sources.openEstimate(RECAT_SOURCE, 'test');
  tookTurns(await stall(() => s.items.holdJobs(ids, 'categorize', est, -1)));
  const apply = await stall(() => (api(s) as any).applySourceCategories(s, 'note', { categories: ['misc'] }, true));
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from items where extra #>> '{enrich,categorize,by}' = 'source'`)).rows[0].n).toBe(N);
  tookTurns(apply);
  const removal = await stall(() => (api(s) as any).removeSourceCategories(s, 'note', true));
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from items where extra #>> '{enrich,categorize,by}' = 'source'`)).rows[0].n).toBe(0);
  tookTurns(removal);
  await s.close();
});

test('store passes take turns: the noindex pass sends stored Unclear to decide, batch by batch', async () => {
  const s = await db.open();
  await bulk(s, {}, 'unclear');
  const r = await stall(() => s.items.noindexPass({ apply: true }));
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from jobs where step='decide'`)).rows[0].n).toBe(N);
  tookTurns(r);
  await s.close();
});

test('ref-cleanup takes turns: the old research reference pages purged one by one', async () => {
  const s = await db.open();
  await bulk(s, {}, 'content', { source: 'research', kind: 'page', n: 400 });
  const r = await stall(() => s.references.backfill());
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from items where source='research'`)).rows[0].n).toBe(0);
  tookTurns(r);
  await s.close();
});
