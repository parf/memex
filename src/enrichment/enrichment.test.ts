// Enrichment tests (M22, M10 acceptance) with an in-process fake executor.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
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
  expect(e.summarize).toMatchObject({ summary: 'A summary.', model: 'text-m', instruction: 'summarize@3' });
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
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'waiting', wait_reason: 'daily_limit' });
  limit = 1;
  await w.limitRaised(); await w.tick(); await Bun.sleep(30);
  expect(t.sent.length).toBe(1);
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
