// A link skips triage at add (its connector sets the route). Once its page is fetched with new text it
// is triaged for its category only: the route stays 'content', no research suggestion, no second
// research run; the same text again is not triaged again (H24); its research items take the category.
import { test, expect, afterAll } from 'bun:test';
import type { Store } from '../storage/db';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { Connectors } from './contract';
import { linkConnector, fetchStep } from './link';
import { researchSteps } from '../research/steps';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';

const OPTS = { maxOriginalBytes: 1_000_000 };
const add = (url: string, research = false) => ({ body: JSON.stringify({ url, research, surface: 'web', by: 'admin' }), from: 'web', messageId: url });
const page = (text: string) => JSON.stringify({ ok: true, result: { page: { url: 'https://example.org/a', final_url: 'https://example.org/a', status: 200, title: 'A', text, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/markdown' } }, usage: [] });
const triaged = (route: string, scores: Record<string, number>) => JSON.stringify({ ok: true, result: { route, category: Object.keys(scores)[0], model: 'jev', scores: { route: { [route]: 0.9 }, category: scores } }, usage: [{ purpose: 'triage', model: 'jev', cost: 0.001 }] });

async function setup(externalModels = true) {
  const s = await db.open();
  const cs = new Connectors(s, [linkConnector]);
  await cs.ensureSource('link', 'link', 'owner', {});
  if (!externalModels) await s.db.query(`update sources set external_models=false where name='link'`);
  const sent: { step: string; topic: string }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ step: JSON.parse(body).step, topic }); return { ok: true }; } };
  const steps = [fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 }),
    ...researchSteps({ triageExecutor: '#t', researchExecutor: '#r', triageModel: 'jev', searchModel: 's', textModel: 't', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2 }).filter(x => x.name === 'triage')];
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 2, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, steps);
  const run = async (step: string, answer: string) => {
    await w.tick(); await Bun.sleep(20);
    const job = sent.filter(x => x.step === step).at(-1);
    if (!job) throw new Error(`no ${step} job sent`);
    await w.onResult(jobIdOf(job.topic)!, answer);
  };
  return { s, cs, sent, run };
}
const jobs = async (s: Store, id: number) => (await s.jobs.ofItem(id)).map(j => `${j.step}:${j.state}`).sort();

test('a fetched link is triaged once for its category: route stays content, no suggestion, one research run, children inherit', async () => {
  const { s, cs, sent, run } = await setup();
  const [l] = await cs.deliver('link', add('https://example.org/a', true), OPTS);
  const id = l.id!;
  expect(await jobs(s, id)).toEqual(['fetch:ready', 'free:ready']);                     // no triage at add
  // the research ran from the link before its triage: its report waits for a category
  const rep = (await ingest(s, { kind: 'report', source: 'research', sourceKey: 'run:1:report', title: 'Research: a', text: 'report', original: new TextEncoder().encode('r'),
    parentId: id, inheritFrom: id, extra: { research_run: 1, request_item: id } }, { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false }, OPTS)).id!;
  await run('fetch', page('Oolong is a tea.'));
  expect(await jobs(s, id)).toEqual(['extract:ready', 'fetch:done', 'free:ready', 'research:ready', 'triage:ready']);
  await run('triage', triaged('research', { home: 0.7, science: 0.3 }));
  const it = (await s.items.internal(id))!;
  expect(it.route).toBe('content');
  expect((it.extra as any).route.by).toBe('link connector');
  expect((it.extra as any).research).toBeUndefined();                                   // no "suggested" from the label
  expect((it.extra as any).enrich.categorize).toMatchObject({ category: 'home', list: [{ category: 'home', weight: 0.7 }, { category: 'science', weight: 0.3 }] });
  expect((await s.jobs.ofItem(id)).filter(j => j.step === 'research')).toHaveLength(1);
  expect(((await s.items.internal(rep))!.extra as any).enrich.categorize).toMatchObject({ category: 'home', inherited_from: id });
  // the same page again: no second triage
  const before = sent.filter(x => x.step === 'triage').length;
  await s.jobs.add(id, 'fetch');
  await run('fetch', page('Oolong is a tea.'));
  expect((await s.jobs.ofItem(id)).find(j => j.step === 'triage')!.state).toBe('done');
  expect(sent.filter(x => x.step === 'triage').length).toBe(before);
  await s.close();
});

test('a "junk" label on a link does not hide it; a held page or a source with external models off is not triaged', async () => {
  const a = await setup();
  const [l] = await a.cs.deliver('link', add('https://example.org/a'), OPTS);
  await a.run('fetch', page('A page.'));
  await a.run('triage', triaged('junk', { news: 1 }));
  expect((await a.s.items.internal(l.id!))!.route).toBe('content');
  await a.s.close();
  // the fetched page holds a secret: held back, so no paid triage
  const h = await setup();
  const [k] = await h.cs.deliver('link', add('https://example.org/a'), OPTS);
  await h.run('fetch', page(`config: mx_0123abcd_${'A'.repeat(24)}`));
  expect((await h.s.items.internal(k.id!))!.held).toBe(true);
  expect((await h.s.jobs.ofItem(k.id!)).some(j => j.step === 'triage')).toBe(false);
  await h.s.close();
  // external models off for the source: nothing paid runs, not the fetch and not a triage
  const b = await setup(false);
  const [m] = await b.cs.deliver('link', add('https://example.org/a'), OPTS);
  await b.run('fetch', page('A page.')).catch(() => {});
  expect(b.sent).toHaveLength(0);
  expect((await b.s.jobs.ofItem(m.id!)).some(j => j.step === 'triage')).toBe(false);
  await b.s.close();
});

test('H24 on refetch: the same text queues nothing paid; new text re-runs enrich and triage; the research ask runs once', async () => {
  const { s, cs, run } = await setup();
  const [l] = await cs.deliver('link', add('https://example.org/a', true), OPTS);
  const id = l.id!;
  await run('fetch', page('Oolong is a tea.'));
  expect(await jobs(s, id)).toEqual(['extract:ready', 'fetch:done', 'free:ready', 'research:ready', 'triage:ready']);
  await s.db.query(`update jobs set state='done' where item_id=$1`, [id]);              // all of it ran
  const done = ['extract:done', 'fetch:done', 'free:done', 'research:done', 'triage:done'];
  await s.jobs.add(id, 'fetch');
  await run('fetch', page('Oolong is a tea.'));
  expect(await jobs(s, id)).toEqual(done);                                              // same text: nothing paid
  await s.jobs.add(id, 'fetch');
  await run('fetch', page('Oolong is a tea, and a long story.'));
  expect(await jobs(s, id)).toEqual(['extract:ready', 'fetch:done', 'free:ready', 'research:done', 'triage:ready']);
  await s.close();
});
