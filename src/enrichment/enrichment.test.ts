// Enrichment tests (M22, M10 acceptance) with an in-process fake executor.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore, until } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport, type StepSpec } from './worker';
import { enrichSteps, runEnrichJob, type EnrichDoors } from './enrichers';
import { simhash, hamming, chunk, explicitLinks } from './text';
import { adminPrincipal, type SourcePolicy } from '../core/model';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const S = { enrichExecutor: '#memex/enrich@t', nearCopyBits: 6, relatedDistance: 0.5, maxModelChars: 4000, textModel: 'text-m', embedModel: 'emb-m' };

class FakeTransport implements JobTransport {
  sent: { to: string; topic: string; body: any }[] = [];
  busy = false;
  async send(to: string, topic: string, body: string) {
    if (this.busy) return { ok: false, busy: true };
    this.sent.push({ to, topic, body: JSON.parse(body) });
    return { ok: true, messageId: 'm' + this.sent.length };
  }
}

const vecOf = (t: string) => { const v = [0, 0, 0, 0]; for (const w of t.toLowerCase().split(/\W+/)) if (w) v[w.length % 4] += 1; return v; };
const doors: EnrichDoors = {
  async chat(model, _sys, user) { return { text: JSON.stringify({ title: 'AI: ' + user.split('\n')[1].slice(0, 30), summary: 'A summary.', tags: ['x'] }), cost: 0.001, model, messageId: 'c1' }; },
  async embed(model, input) { return { vectors: input.map(vecOf), cost: 0.0001, model, messageId: 'e1' }; },
};

async function setup(limit = 1, extra: StepSpec[] = []) {
  const s = await db.open();
  const t = new FakeTransport();
  const logs: string[] = [];
  const w = new Worker(s, new Budget(s, () => limit), t, { concurrency: 4, maxAttempts: 3, baseDelaySec: 0, log: m => logs.push(m) },
    [...enrichSteps(S), ...extra]);
  return { s, t, w, logs };
}

/** Deliver every sent enrich job to the fake executor and its result back to the worker. */
async function drain(w: Worker, t: FakeTransport) {
  for (let round = 0; round < 10; round++) {
    await w.tick();
    await Bun.sleep(30);
    const batch = t.sent.splice(0);
    if (!batch.length) { await w.tick(); await Bun.sleep(30); if (!t.sent.length) return; continue; }
    for (const m of batch) {
      const r = await runEnrichJob(doors, m.body.payload, txt => chunk(txt, 200));
      await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...r }), 'res-' + m.topic);
    }
  }
}

test('text helpers: near copies are close in SimHash, chunks, explicit links', () => {
  const a = 'The quick brown fox jumps over the lazy dog near the river bank today';
  expect(hamming(simhash(a), simhash(a + ' again'))).toBeLessThan(hamming(simhash(a), simhash('Completely different words about databases and queues')));
  expect(chunk('x'.repeat(50), 100)).toEqual(['x'.repeat(50)]);
  expect(chunk('A. '.repeat(100), 60).length).toBeGreaterThan(3);
  expect(explicitLinks('see [[foo-bar]] and [[baz|Baz]] at https://ex.test/a.')).toEqual({ wikilinks: ['foo-bar', 'baz'], urls: ['https://ex.test/a'] });
});

test('a new item is usable at once and gains summary, vectors, rank and related items', async () => {
  const { s, t, w } = await setup();
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'a', title: 'apples and pears', text: 'apples and pears grow on trees', original: enc('a1') }, note, { maxOriginalBytes: 1e6 });
  const b = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'b', title: 'apples and pears', text: 'apples and pears grow in orchards', original: enc('b1') }, note, { maxOriginalBytes: 1e6 });
  expect((await s.items.searchText(admin, 'orchards')).length).toBe(1); // usable before enrichment
  // triage is not part of this test: mark both routed so enrich may run
  for (const id of [a.id!, b.id!]) { await s.items.setRoute(id, 'content', {}); await s.jobs.add(id, 'enrich'); }
  await s.db.query(`delete from jobs where step='triage'`);
  await drain(w, t);
  const it = await s.items.get(admin, b.id!);
  const e = (it!.extra as any).enrich;
  expect(e.summarize).toMatchObject({ summary: 'A summary.', model: 'text-m', instruction: 'summarize@4' });
  expect(e.rank.importance).toBeGreaterThanOrEqual(1);
  expect((await s.vectors.chunkInfo(b.id!))[0]).toMatchObject({ model: 'emb-m' });
  expect((await s.vectors.related(admin, b.id!)).map(r => r.id)).toContain(a.id!);
  expect((await s.usage.ofItem(b.id!)).map(u => u.purpose).sort()).toEqual(['embed', 'summarize']);
  // a re-run on unchanged input sends nothing
  await s.jobs.add(b.id!, 'enrich');
  await drain(w, t);
  expect((await s.usage.ofItem(b.id!)).length).toBe(2);
  await s.close();
});

test('an exact copy costs nothing; a near copy is marked without a paid call', async () => {
  const { s, t, w } = await setup();
  const txt = Array.from({ length: 12 }, (_, i) => `Meeting notes part ${i}: we agreed to ship version ${i} of the queue after review by the team.`).join(' ');
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'n1', title: 'notes', text: txt, original: enc(txt) }, note, { maxOriginalBytes: 1e6 });
  const dup = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'n2', title: 'notes', text: txt, original: enc(txt) }, note, { maxOriginalBytes: 1e6 });
  expect(dup.status).toBe('duplicate');
  const near = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'n3', title: 'notes', text: txt + ' Thanks', original: enc(txt + '!') }, note, { maxOriginalBytes: 1e6 });
  await s.db.query(`delete from jobs where step='triage'`);
  await drain(w, t);
  expect(((await s.items.get(admin, near.id!))!.extra as any).enrich.dedup.near_copy_of).toBe(a.id);
  expect(await s.usage.spentToday()).toBe(0);
  await s.close();
});

test('an enricher made to fail is retried then parked, and the item is untouched', async () => {
  const failing: StepSpec = { name: 'boom', paid: false, leaseSec: 5, async run() { throw new Error('enricher broke'); } };
  const { s, w } = await setup(1, [failing]);
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'f', title: 't', text: 'body', original: enc('f') }, note, { maxOriginalBytes: 1e6 });
  await s.jobs.add(a.id!, 'boom');
  for (let i = 0; i < 6; i++) { await w.tick(); await Bun.sleep(20); }
  expect((await s.jobs.parked()).map(p => p.step)).toEqual(['boom']);
  expect((await s.items.get(admin, a.id!))?.title).toBe('t');
  expect(((await s.jobs.ofItem(a.id!)).find(j => j.step === 'free'))?.state).toBe('done');
  await s.close();
});

test('daily limit: paid work waits with a reason and resumes when the limit is raised', async () => {
  let limit = 0;
  const s = await db.open();
  const t = new FakeTransport();
  const w = new Worker(s, new Budget(s, () => limit), t, { concurrency: 4, maxAttempts: 3, baseDelaySec: 0, log: () => {} }, enrichSteps(S));
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'l', title: 't', text: 'body text', original: enc('l') }, note, { maxOriginalBytes: 1e6 });
  await s.db.query(`delete from jobs where step='triage'`);
  await s.items.setRoute(a.id!, 'content', {}); await s.jobs.add(a.id!, 'enrich');
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(0);
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'waiting', wait_reason: 'daily_limit',
    error: 'Daily limit is $0: paid AI and data requests are stopped. Raise the limit in Settings.' });
  // a limit too low for the job: the numbers and the way out are written with the wait
  limit = 0.0001;
  await w.limitRaised(); await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(0);
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')!.error)
    .toMatch(/^Daily limit: spent \$0\.00 \+ this enrich job up to \$[\d.]+ would pass \$0\.0001\. Raise the limit in Settings or retry tomorrow\.$/);
  limit = 1;
  await w.limitRaised();
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready', error: null });   // released: no stale words
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(1);
  await s.close();
});

test('daily limit: a job waiting behind a hold starts once the hold settles, not at midnight', async () => {
  const s = await db.open();
  const t = new FakeTransport();
  const w = new Worker(s, new Budget(s, () => 0.0045), t, { concurrency: 4, maxAttempts: 3, baseDelaySec: 0, log: () => {} }, enrichSteps(S));
  const ids: number[] = [];
  for (const k of ['hold-a', 'hold-b']) {
    const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: k, title: k, text: `body text ${k}`, original: enc(k) }, note, { maxOriginalBytes: 1e6 });
    ids.push(a.id!);
  }
  await s.db.query(`delete from jobs where step='triage'`);
  await s.items.setRoute(ids[0], 'content', {}); await s.jobs.add(ids[0], 'enrich');
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(1);                                    // A holds 0.003 of 0.0045
  await s.items.setRoute(ids[1], 'content', {}); await s.jobs.add(ids[1], 'enrich');
  await w.tick(); await Bun.sleep(30);
  const waiting = (await s.jobs.ofItem(ids[1])).find(j => j.step === 'enrich')!;
  expect(waiting).toMatchObject({ state: 'waiting', wait_reason: 'daily_limit' });
  expect(waiting.error).toContain('+ $0.003 held by running work + this enrich job up to $0.003 would pass $0.0045');
  // A's answer settles its hold at the real cost: B goes now
  const a = t.sent[0];
  await w.onResult(a.body.job, JSON.stringify({ ok: true, result: { title: 'T', summary: 'S.', tags: [] }, usage: [{ purpose: 'enrich', model: 'text-m', cost: 0.0005 }] }));
  expect((await s.jobs.ofItem(ids[1])).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready', error: null });
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(2);
  await s.close();
});

test('flow control: a full executor inbox puts the job back without an attempt; a late result is only counted', async () => {
  const { s, t, w } = await setup();
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'busy', title: 't', text: 'body text', original: enc('b') }, note, { maxOriginalBytes: 1e6 });
  await s.db.query(`delete from jobs where step='triage'`);
  await s.items.setRoute(a.id!, 'content', {}); await s.jobs.add(a.id!, 'enrich');
  t.busy = true;
  await w.tick(); await Bun.sleep(30);
  const j = (await s.jobs.ofItem(a.id!)).find(x => x.step === 'enrich')!;
  expect(j).toMatchObject({ state: 'ready', attempts: 0 });
  expect((await s.usage.reservedOpen())).toBe(0);
  // a result for a job that is not running: cost counted, nothing applied
  await w.onResult(j.id, JSON.stringify({ ok: true, result: { summary: { title: 'x', summary: 'y', tags: [] } }, usage: [{ purpose: 'summarize', cost: 0.002 }] }));
  expect(await s.usage.spentToday()).toBe(0.002);
  expect(((await s.items.get(admin, a.id!))!.extra as any).enrich?.summarize).toBeUndefined();
  await s.close();
});

test('the gate: a source with external models off gets no paid enrich', async () => {
  const { s, t, w } = await setup();
  const a = await ingest(s, { kind: 'mail', source: 'mail', sourceKey: 'm', title: 't', text: 'body', original: enc('m') }, { ...note, name: 'mail', externalModels: false }, { maxOriginalBytes: 1e6 });
  await s.jobs.add(a.id!, 'enrich');
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(0);
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'done' });
  await s.close();
});

test('the gate at send time: a source switched off after arrival gets no paid enrich for its queued job', async () => {
  const { s, t, w } = await setup();
  await s.sources.ensure({ name: 'web', connector: 'link', settings: {}, owner: 'owner', visibility: 'private', external_models: true, accepts_research: true, enrichers: null, priority: 0 });
  const a = await ingest(s, { kind: 'page', source: 'web', sourceKey: 'https://x.test/a', title: 't', text: 'body text', original: enc('a') }, { ...note, name: 'web', externalModels: true }, { maxOriginalBytes: 1e6 });
  // the item's own stamp says allowed; the owner turns the source off while its enrich job waits
  expect((await s.sources.get('web'))).not.toBeNull();
  await s.sources.update('web', { external_models: false });
  await s.jobs.add(a.id!, 'enrich');
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(0);
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'done' });
  // switched back on, a fresh run is sent
  await s.sources.update('web', { external_models: true });
  await s.jobs.add(a.id!, 'enrich');
  await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(1);
  await s.close();
});

test('M22: concurrent independent jobs run at once; retries use growing delay', async () => {
  const s = await db.open();
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'c1', title: 'one', text: 'one', original: enc('1') }, note, { maxOriginalBytes: 1e6 });
  const b = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'c2', title: 'two', text: 'two', original: enc('2') }, note, { maxOriginalBytes: 1e6 });
  await s.db.query(`delete from jobs`);
  await s.jobs.add(a.id!, 'slow');
  await s.jobs.add(b.id!, 'slow');

  let inFlight = 0, maxInFlight = 0;
  const resolvers: (() => void)[] = [];
  const t: JobTransport = {
    async send() {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise<void>(r => { resolvers.push(() => { inFlight--; r(); }); });
      return { ok: true, messageId: 'm' };
    },
  };
  const slow: StepSpec = { name: 'slow', paid: false, executor: '#e', leaseSec: 60, async build() { return {}; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 4, maxAttempts: 3, baseDelaySec: 10, log: () => {} }, [slow]);
  await w.tick();
  await until(() => resolvers.length === 2, 1000);
  expect(maxInFlight).toBe(2);
  while (resolvers.length) resolvers.shift()!();

  // Growing retry delay: base * 2^(n-1)
  const jid = (await s.jobs.ofItem(a.id!))[0].id;
  await s.jobs.fail(jid, 'err1', 3, 10);
  const r1 = (await s.db.query<{ sec: number }>(`select extract(epoch from (run_after - now()))::float8 sec from jobs where id=$1`, [jid])).rows[0].sec;
  await s.db.query(`update jobs set run_after = now() - interval '1 second' where id = $1`, [jid]);
  await s.jobs.lease(60);
  await s.jobs.fail(jid, 'err2', 3, 10);
  const r2 = (await s.db.query<{ sec: number }>(`select extract(epoch from (run_after - now()))::float8 sec from jobs where id=$1`, [jid])).rows[0].sec;
  expect(r1).toBeGreaterThan(5);
  expect(r2).toBeGreaterThan(r1 * 1.5);
  await s.close();
});

test('M17: over-long input is cut and records cut=true; 20 paid jobs with budget for 5 sends only 5', async () => {
  const { s, t, w } = await setup(1);
  const huge = 'word '.repeat(2000); // > S.maxModelChars (4000)
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'big', title: 'Big', text: huge, original: enc(huge) }, note, { maxOriginalBytes: 1e6 });
  await s.items.setRoute(a.id!, 'content', {});
  await s.db.query(`delete from jobs where step='triage'`);
  await s.jobs.add(a.id!, 'enrich');
  await w.tick();
  await until(() => t.sent.length === 1, 1000);
  const m = t.sent.shift()!;
  const r = await runEnrichJob(doors, m.body.payload, txt => chunk(txt, 200));
  await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...r }), 'res-big');
  const it = await s.items.get(admin, a.id!);
  expect((it!.extra as any).enrich.summarize.cut).toBe(true);
  await s.close();

  // 20 paid jobs with budget for 5 -> only 5 sends go out, 15 wait with reason
  const { ESTIMATE_USD } = await import('../models/instructions');
  const s2 = await db.open();
  const t2 = new FakeTransport();
  const paid5: StepSpec = { name: 'enrich', paid: true, executor: '#e', leaseSec: 60, async build() { return {}; } };
  const w2 = new Worker(s2, new Budget(s2, () => ESTIMATE_USD.enrich * 5), t2, { concurrency: 20, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [paid5]);
  for (let i = 0; i < 20; i++) {
    const x = await ingest(s2, { kind: 'note', source: 'note', sourceKey: `b-${i}`, title: `T${i}`, text: `body ${i}`, original: enc(`b${i}`) }, note, { maxOriginalBytes: 1e6 });
    await s2.db.query(`delete from jobs where item_id=$1`, [x.id!]);
    await s2.jobs.add(x.id!, 'enrich');
  }
  await w2.tick();
  await until(async () => (await s2.db.query<{ n: number }>(`select count(*)::int n from jobs where step='enrich' and state='waiting'`)).rows[0].n === 15, 1000);
  expect(t2.sent).toHaveLength(5);
  await s2.close();
});
