// M31 bulk categorize (Parf's override of the spike bar, 2026-12-09): up to N items in one decide call,
// the spike's format A (one question per item, q1..qN, the item in its own question, ids never sent);
// each item gated, built, reserved and applied as its own job; a missing or wrong answer falls back to a
// single call; the estimate uses the packed cost; a pack of 1 is today's single path.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore, until } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { adminPrincipal, type SourcePolicy } from './model';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { categorizeStep, costPerItem } from './recategorize';
import { runCategorizePack, packState, type PackItem } from '../research/work';
import { CATEGORIZE } from '../models/instructions';

const db = sharedStore();
afterAll(db.close);
const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true });
const CATS = { ai: 'AI, models and agents', home: 'Home, family and personal life', other: 'Anything else' };
const item = (job: number, text: string): PackItem => ({ job, text, cut: false, model: 'jev', instruction: CATEGORIZE, labels: { category: CATS } });

/** A fake decide door: answers each question by a word in its item text; records the calls. */
function doors(o: { fail?: boolean; drop?: string[]; wrong?: string[] } = {}) {
  const calls: { state: string; questions: Record<string, any> }[] = [];
  const d: any = {
    async decide(model: string, state: string, questions: Record<string, any>) {
      calls.push({ state, questions });
      const n = Object.keys(questions).length;
      if (o.fail && n > 1) throw new Error('model down');
      const answers: Record<string, any> = {};
      for (const [k, q] of Object.entries(questions)) {
        const text = `${String(q.instructions)} ${state}`;
        if (n > 1 && o.drop?.some(w => text.includes(w))) continue;
        const choice = n > 1 && o.wrong?.some(w => text.includes(w)) ? 'cooking' : text.includes('robot') ? 'ai' : 'home';
        answers[k] = { choice, probabilities: { [choice]: 0.8, other: 0.2 } };
      }
      return { answers, cost: n > 1 ? 0.0006 : 0.00007, model, messageId: `m${calls.length}` };
    },
  };
  return { d, calls };
}

test('one call in the spike\'s format: q1..qN, each item in its own question, no ids sent; the cost split evenly', async () => {
  const { d, calls } = doors();
  const r = await runCategorizePack(d, { size: 20, items: [item(101, 'a robot arm'), item(102, 'a garden'), item(103, 'robot vacuum')] });
  expect(calls).toHaveLength(1);
  expect(calls[0].state).toBe(packState(3));
  expect(calls[0].state).toContain('Each question q1..q3 holds one item');
  expect(Object.keys(calls[0].questions)).toEqual(['q1', 'q2', 'q3']);
  expect(calls[0].questions.q2).toEqual({ type: 'choice', criteria: CATS,
    instructions: `${CATEGORIZE.text}\nThe item for this question:\n<item>\na garden\n</item>` });
  expect(JSON.stringify(calls[0])).not.toContain('101');
  const pack = r.result.pack;
  expect(pack[101]).toMatchObject({ ok: true, result: { category: 'ai', instruction: 'categorize@1+pack20' } });
  expect(pack[102].result).toMatchObject({ category: 'home', scores: { home: 0.8, other: 0.2 } });
  for (const k of [101, 102, 103]) {
    expect(pack[k].usage).toEqual([expect.objectContaining({ purpose: 'categorize', messageId: 'm1', instruction: 'categorize@1+pack20' })]);
    expect(pack[k].usage[0].cost).toBeCloseTo(0.0002, 9);
  }
  expect(r.usage).toEqual([]);
  expect(r.result).toMatchObject({ packed: 3, single: 0 });
});

test('a missing or wrong answer falls back to a single call for that item; a failed call falls back for every item', async () => {
  const { d, calls } = doors({ drop: ['garden'], wrong: ['kitchen'] });
  const r = await runCategorizePack(d, { size: 20, items: [item(1, 'robot'), item(2, 'garden'), item(3, 'kitchen')] });
  expect(calls).toHaveLength(3);                                                     // the pack, then 2 single calls
  expect(Object.keys(calls[1].questions)).toEqual(['category']);                     // today's single question
  expect(r.result.pack[1].result).not.toHaveProperty('fallback');
  expect(r.result.pack[2]).toMatchObject({ ok: true, result: { category: 'home', fallback: true, instruction: 'categorize@1' } });
  expect(r.result.pack[2].usage.map((u: any) => Number(u.cost.toFixed(6)))).toEqual([0.0002, 0.00007]);   // its pack share and the single call
  expect(r.result).toMatchObject({ packed: 1, single: 2 });
  const f = doors({ fail: true });
  const all = await runCategorizePack(f.d, { size: 20, items: [item(1, 'robot'), item(2, 'garden')] });
  expect(f.calls).toHaveLength(3);
  expect(all.result.pack[1]).toMatchObject({ ok: true, result: { category: 'ai', fallback: true } });
  expect(all.result.pack[1].usage).toHaveLength(1);                                  // no pack share: the call failed
});

async function setup(pack: number) {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await store.setMeta('categories', JSON.stringify(CATS));
  const budget = new Budget(store, () => 1);
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget, maxOriginalBytes: 1 << 20, recategorizePack: pack });
  const sent: { topic: number; body: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ topic: jobIdOf(topic)!, body: JSON.parse(body) }); return { ok: true }; } };
  const logs: string[] = [];
  const w = new Worker(store, budget, t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: m => logs.push(m), stepCaps: { categorize: 8 * pack } },
    [categorizeStep({ executor: '#t', model: 'jev', maxModelChars: 8000, labels: CATS, pack })]);
  const note = async (key: string) => {
    const id = (await ingest(store, { kind: 'note', source: 'note', sourceKey: key, title: key, text: `about ${key}`, original: enc(key) }, pol('note'), { maxOriginalBytes: 1e6 })).id!;
    await store.db.query(`update jobs set state='done' where item_id=$1 and step='triage'`, [id]);
    return id;
  };
  const cat = async (id: number) => ((await store.items.internal(id))!.extra as any).enrich?.categorize;
  const call = async (op: string, args: Record<string, unknown> = {}) => { const r: any = await api.call(admin, op, args); if (!r.ok) throw new Error(`${op}: ${r.message}`); return r.data; };
  const jobOf = async (id: number) => (await store.db.query<{ id: number; state: string }>(`select id, state from jobs where item_id=$1 and step='categorize'`, [id])).rows[0];
  return { store, w, sent, note, cat, call, jobOf, logs };
}

test('the worker sends one pack for up to N jobs, each gated and reserved as itself; each answer is applied and finished as its own job', async () => {
  const x = await setup(3);
  const ids = [await x.note('robot'), await x.note('garden'), await x.note('person'), await x.note('robots'), await x.note('house')];
  await x.store.items.setCategory(ids[2], 'home', {}, 'admin', ['home']);           // a person's pick: not eligible
  const run = await x.call('recategorize', { scope: 'all' });
  expect(run).toMatchObject({ items: 4, state: 'confirmed' });
  // a pick that lands while the job is queued: the member is skipped at build, never sent
  const late = ids[4];
  await x.store.items.setCategory(late, 'other', {}, 'admin', ['other']);
  await x.w.tick(); await until(() => x.sent.length >= 1);
  expect(x.sent).toHaveLength(1);
  const m = x.sent[0];
  expect(m.body.step).toBe('categorize_pack');
  expect(m.body.payload.size).toBe(3);
  expect(m.body.jobs).toHaveLength(3);                                                // robot, garden, robots (late skipped; a 4th would wait)
  expect(m.body.payload.items[0]).toMatchObject({ text: expect.stringContaining('Title: robot'), model: 'jev', instruction: CATEGORIZE });
  expect((await x.jobOf(late)).state).toBe('done');
  const reserved = Number((await x.store.db.query<{ n: number }>(`select count(*)::int n from reservations where settled_at is null`)).rows[0].n);
  expect(reserved).toBe(3);
  // the executor answers: two packed, one by a single call
  const [a, b, c] = m.body.jobs as number[];
  const u = (cost: number, instruction = 'categorize@1+pack3') => [{ purpose: 'categorize', model: 'jev', cost, instruction }];
  await x.w.onResult(m.topic, JSON.stringify({ ok: true, result: { pack: {
    [a]: { ok: true, result: { category: 'ai', scores: { ai: 0.9, other: 0.1 }, model: 'jev', instruction: 'categorize@1+pack3' }, usage: u(0.0002) },
    [b]: { ok: true, result: { category: 'home', scores: { home: 0.7, other: 0.3 }, model: 'jev', instruction: 'categorize@1', fallback: true }, usage: [...u(0.0002), ...u(0.00007, 'categorize@1')] },
    [c]: { ok: true, result: { category: 'ai', scores: { ai: 0.6, other: 0.4 }, model: 'jev', instruction: 'categorize@1+pack3' }, usage: u(0.0002) },
  } } }), 'msg1');
  expect(await x.cat(ids[0])).toMatchObject({ category: 'ai', instruction: 'categorize@1+pack3' });
  expect(await x.cat(ids[1])).toMatchObject({ category: 'home', instruction: 'categorize@1' });
  expect((await x.cat(ids[2])).by_person).toBeTruthy();
  for (const id of [ids[0], ids[1], ids[3]]) expect((await x.jobOf(id)).state).toBe('done');
  const usage = (await x.store.db.query<{ item_id: number; c: number }>(`select item_id, sum(cost_usd)::float8 c from usage group by item_id order by item_id`)).rows;
  expect(usage.map(r => [Number(r.item_id), Number(r.c.toFixed(6))])).toEqual([[ids[0], 0.0002], [ids[1], 0.00027], [ids[3], 0.0002]]);
  expect(Number((await x.store.db.query<{ n: number }>(`select count(*)::int n from reservations where settled_at is null`)).rows[0].n)).toBe(0);
  // the estimate now uses the packed calls' cost
  expect(await costPerItem(x.store, 3)).toBe(0.0001);
});

test('a pack answer without a member, or a failed pack, fails those jobs (they retry); a pack of 1 is today\'s single message', async () => {
  const x = await setup(3);
  const ids = [await x.note('a'), await x.note('b'), await x.note('c')];
  await x.call('recategorize', { scope: 'all' });
  await x.w.tick(); await until(() => x.sent.length >= 1);
  const [a, b, c] = x.sent[0].body.jobs as number[];
  await x.w.onResult(x.sent[0].topic, JSON.stringify({ ok: true, result: { pack: {
    [a]: { ok: true, result: { category: 'ai', scores: null, model: 'jev' }, usage: [] },
    999: { ok: true, result: { category: 'ai', scores: null, model: 'jev' }, usage: [] },
  } } }));
  expect((await x.store.jobs.get(a))!.state).toBe('done');
  for (const j of [b, c]) expect((await x.store.jobs.get(j))!.state).toBe('ready');     // retried after its pause
  expect(x.logs.join('\n')).toContain('answer for job 999 not in the pack ignored');
  await x.w.tick(); await until(() => x.sent.length >= 2);
  const second = x.sent[1];
  expect(second.body.jobs.sort()).toEqual([b, c].sort());
  await x.w.onResult(second.topic, JSON.stringify({ ok: false, error: 'executor down' }));
  for (const j of [b, c]) expect((await x.store.jobs.get(j))!.state).toBe('failed');    // the 2nd attempt of 2
  expect(ids).toHaveLength(3);

  const y = await setup(1);
  const one = [await y.note('a'), await y.note('b')];
  await y.call('recategorize', { scope: 'all' });
  await y.w.tick(); await until(() => y.sent.length >= 2);
  expect(y.sent.map(s => s.body.step)).toEqual(['categorize', 'categorize']);
  expect(y.sent[0].body).not.toHaveProperty('jobs');
  expect(await costPerItem(y.store, 1)).toBe(0.002);
  expect(one).toHaveLength(2);
});

test('a pack with one member left after the gate goes out as today\'s single message', async () => {
  const x = await setup(3);
  const a = await x.note('a'), b = await x.note('b');
  await x.call('recategorize', { scope: 'all' });
  await x.store.items.setCategory(b, 'home', {}, 'admin', ['home']);                  // b is skipped at build
  await x.w.tick(); await until(() => x.sent.length >= 1);
  expect(x.sent).toHaveLength(1);
  expect(x.sent[0].body).toMatchObject({ step: 'categorize', payload: { text: expect.stringContaining('Title: a') } });
  expect(x.sent[0].body).not.toHaveProperty('jobs');
  expect(x.sent[0].topic).toBe((await x.jobOf(a)).id);
});
