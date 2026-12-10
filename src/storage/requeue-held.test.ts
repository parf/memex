// H24: a job held under a waiting estimate stays held until the admin confirms. A plain requeue (jobs.add,
// an ingest update) keeps it held; a rerun of a running job goes back to held while the estimate waits, is
// not run after a decline; confirm releases, decline drops. The daily-limit 'waiting' state is unchanged.
import { test, expect, afterAll } from 'bun:test';
import type { Store } from './db';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { requeue } from './items';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { ingest } from '../ingest/ingest';
import type { SourcePolicy } from '../core/model';

const pol: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const enc = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const s = await db.open();
  await new Connectors(s, [noteConnector]).ensureSource('note', 'note', 'owner');
  const item = async (key: string, text = `${key} body`) =>
    (await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title: key, text, original: enc(text) }, pol, { maxOriginalBytes: 1e6 })).id!;
  const state = async (id: number, step = 'enrich') =>
    (await s.db.query<{ state: string; estimate_id: number | null }>(`select state, estimate_id from jobs where item_id=$1 and step=$2`, [id, step])).rows[0];
  const finishAll = async () => { await s.db.query(`update jobs set state='done' where state in ('ready','running')`); };
  return { s, item, state, finishAll };
}

/** Lease the job of this item and step (the worker's own path). */
async function run(s: Store, id: number, step = 'enrich') {
  await s.jobs.add(id, step);
  await s.db.query(`update jobs set run_after = now() + interval '1 day' where not (item_id=$1 and step=$2) and state='ready'`, [id, step]);
  const j = await s.jobs.lease(60, [step]);
  expect(j?.item_id).toBe(id);
  return j!;
}

test('a held job stays held when requeued without an estimate: jobs.add, a plain requeue, an ingest update', async () => {
  const x = await setup();
  const a = await x.item('a');
  await x.finishAll();
  const est = await x.s.sources.openEstimate('note', 'resummarize');
  await x.s.items.holdJobs([a], 'enrich', est);
  expect(await x.state(a)).toEqual({ state: 'held', estimate_id: est });
  await x.s.jobs.add(a, 'enrich');
  expect(await x.state(a)).toEqual({ state: 'held', estimate_id: est });
  await requeue(x.s.db, a, 'enrich', 5);
  expect((await x.state(a)).state).toBe('held');
  await x.item('a', 'a body, changed');                                    // the source sends a newer version
  expect(await x.state(a)).toEqual({ state: 'held', estimate_id: est });
  // confirm releases it
  expect(await x.s.sources.decide(est, true, 'admin')).toBe(1);
  expect((await x.state(a)).state).toBe('ready');
  // once confirmed, a plain requeue is an ordinary requeue
  await x.finishAll();
  await x.s.jobs.add(a, 'enrich');
  expect((await x.state(a)).state).toBe('ready');
  await x.s.close();
});

test('a requeue with a new estimate holds a ready, done or failed job; a held job of a decided estimate is not kept held', async () => {
  const x = await setup();
  const [a, b, c] = [await x.item('a'), await x.item('b'), await x.item('c')];
  await x.s.db.query(`update jobs set state='done' where item_id=$1 and step='enrich'`, [b]);
  await x.s.db.query(`update jobs set state='failed' where item_id=$1 and step='enrich'`, [c]);
  const est = await x.s.sources.openEstimate('note', 'r1');
  await x.s.items.holdJobs([a, b, c], 'enrich', est);
  for (const id of [a, b, c]) expect(await x.state(id)).toEqual({ state: 'held', estimate_id: est });
  // decline drops them
  expect(await x.s.sources.decide(est, false, 'admin')).toBe(3);
  for (const id of [a, b, c]) expect((await x.state(id)).state).toBe('dropped');
  // a stray 'held' row whose estimate is decided is not kept held by a plain requeue
  await x.s.db.query(`update jobs set state='held' where item_id=$1 and step='enrich'`, [a]);
  await x.s.jobs.add(a, 'enrich');
  expect((await x.state(a)).state).toBe('ready');
  await x.s.close();
});

test('holdJobs on a running job: it finishes, then waits held; confirm releases it, a decline does not run it again', async () => {
  const x = await setup();
  const [a, b, c] = [await x.item('a'), await x.item('b'), await x.item('c')];
  // a: held while running, then confirmed
  const ja = await run(x.s, a);
  const e1 = await x.s.sources.openEstimate('note', 'e1');
  await x.s.items.holdJobs([a], 'enrich', e1);
  expect((await x.state(a)).state).toBe('running');
  expect(await x.s.jobs.finish(ja.id, { ok: 1 })).toBe(true);
  expect(await x.state(a)).toEqual({ state: 'held', estimate_id: e1 });
  await x.s.sources.decide(e1, true, 'admin');
  expect((await x.state(a)).state).toBe('ready');
  // b: held while running, declined before it finished: done, not run again
  const jb = await run(x.s, b);
  const e2 = await x.s.sources.openEstimate('note', 'e2');
  await x.s.items.holdJobs([b], 'enrich', e2);
  await x.s.sources.decide(e2, false, 'admin');
  await x.s.jobs.finish(jb.id, { ok: 1 });
  expect((await x.state(b)).state).toBe('done');
  // c: a plain rerun with no estimate runs again, as before
  const jc = await run(x.s, c);
  await x.s.jobs.add(c, 'enrich');
  await x.s.jobs.finish(jc.id, { ok: 1 });
  expect((await x.state(c)).state).toBe('ready');
  await x.s.close();
});

test('the daily-limit waiting state is unchanged: a plain requeue makes it ready, as before', async () => {
  const x = await setup();
  const a = await x.item('a');
  await x.s.db.query(`update jobs set state='waiting', wait_reason='budget' where item_id=$1 and step='enrich'`, [a]);
  await x.s.jobs.add(a, 'enrich');
  expect((await x.state(a)).state).toBe('ready');
  await x.s.close();
});
