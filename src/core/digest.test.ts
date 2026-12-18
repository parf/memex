// M44 (D66): the digest vector. One test per "Done when" line of the plan, plus weight 0 = the body alone for search
// and related items, the owner's IDEAs only, the backfill, the golden sweep and the words.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import type { Store } from '../storage/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal, type Principal, type SourcePolicy } from './model';
import { ingest } from '../ingest/ingest';
import { parseCommand } from '../bus/commands';
import { cliRequest, format as cliText } from '../cli/cli';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { enrichSteps, runDigestJob, DIGEST_STEP } from '../enrichment/enrichers';
import { searchWithReason, similar, weightsWith, type EmbedQuery } from '../search/search';
import { runSearch, runSearchSweep, sweepWeights } from './golden';
import { digestText, digestHash, DIGEST_MAX_CHARS } from './digest';
import { takePlaceTx } from '../storage/replacements';
import { ESTIMATE_USD } from '../models/instructions';

const db = sharedStore();
afterAll(() => db.close());

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const opts = { maxOriginalBytes: 1 << 20 };
const MODEL = 'emb';

/** A fake embedding: one axis per topic word, and 8 small pseudo-random axes from the text, so unrelated texts differ. */
const fakeVec = (t: string) => {
  const l = t.toLowerCase();
  let h = 2166136261;
  const noise = Array.from({ length: 8 }, () => { for (const ch of l) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return ((h >>> 0) % 1000) / 1000 - 0.5; });
  return [l.includes('zeppelin') ? 2 : 0, l.includes('teapot') ? 2 : 0, l.includes('sieve') ? 2 : 0, ...noise.map(x => x * 0.6)];
};
const embedQuery: EmbedQuery = async q => ({ model: MODEL, vector: fakeVec(q) });

class Loop implements JobTransport {
  sent: { topic: string; body: any }[] = [];
  async send(_to: string, topic: string, body: string) { this.sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; }
}

const enrichSettings = (digestWeight = 0) => ({ enrichExecutor: '#e', nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: 8000, textModel: 'text', embedModel: MODEL, digestWeight });
const worker = (s: Store, t: Loop, digestWeight = 0) =>
  new Worker(s, new Budget(s, () => 1), t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, enrichSteps(enrichSettings(digestWeight)));

type Sum = { title: string; summary: string; tags: string[] };
/** The fake enrich executor: the summary the test chose for an item's text, body chunks embedded from the text. */
async function pass(s: Store, w: Worker, t: Loop, sums: (text: string) => Sum | null = () => null) {
  const digests: string[] = [];
  for (let i = 0; i < 8; i++) {
    await w.tick(); await Bun.sleep(5);
    const batch = t.sent.splice(0);
    if (!batch.length) break;
    for (const m of batch) {
      let out;
      if (m.body.step === DIGEST_STEP) {
        for (const d of m.body.payload.digests) digests.push(`${d.vset}: ${d.text}`);
        out = await runDigestJob({ embed: async (model, input) => ({ vectors: input.map(fakeVec), cost: 0.00001, model, messageId: 'e' }) }, m.body.payload);
      } else {
        const p = m.body.payload, sum = sums(p.text);
        out = { result: { ...(p.summarize && sum ? { summary: sum } : {}), text_model: 'text', embed_model: MODEL,
          ...(p.embed ? { chunks: [{ ord: 0, text: p.text.slice(0, 200), vector: fakeVec(p.text) }] } : {}) }, usage: [] };
      }
      await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...out }));
    }
  }
  return digests;
}

/** A note routed to content, its enrich queued (as triage would). */
async function add(s: Store, key: string, text: string, o: Record<string, unknown> = {}) {
  const r = await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title: text.split('\n')[0].slice(0, 60), text, original: enc(key + text), route: 'content', ...o } as any, note, opts);
  await s.jobs.add(r.id!, 'enrich');
  return r;
}
const digestRow = async (s: Store, id: number, vset: 'digest' | 'digest_owner' = 'digest') =>
  (await s.db.query<{ text: string; input_hash: string }>(`select text, input_hash from chunks where item_id=$1 and vset=$2`, [id, vset])).rows;
const bodyRows = async (s: Store, id: number) => (await s.db.query<{ n: number }>(`select count(*)::int n from chunks where item_id=$1 and vset='body'`, [id])).rows[0].n;
const digestJob = async (s: Store, id: number) => (await s.jobs.ofItem(id)).find(j => j.step === DIGEST_STEP);
const apiOn = (s: Store, digestWeight = 0) => new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, [noteConnector]),
  budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20, wake: () => {}, embedModel: MODEL, digestWeight, log: () => {} });

const AIRSHIP: Sum = { title: 'Zeppelin airships', summary: 'How the zeppelin airships flew and why they stopped.', tags: ['zeppelin', 'aviation'] };
const isAirship = (text: string) => (text.toLowerCase().includes('airship') ? AIRSHIP : null);

// ---- the text ----

test('the digest: title, AI title, summary, tags and IDEA names; none without a summary; no categories; capped', () => {
  const it = (sum: unknown, title = 'Old airships') => ({ title, extra: { enrich: { summarize: sum, categorize: { category: 'history' } } } });
  expect(digestText(it(undefined))).toBeNull();
  expect(digestText(it({ title: 'X', summary: '  ', tags: ['a'] }))).toBeNull();
  const d = digestText(it(AIRSHIP), ['Lighter than air', 'Aviation history', 'Lighter than air'])!;
  expect(d).toBe('Old airships\nZeppelin airships\nHow the zeppelin airships flew and why they stopped.\nTags: zeppelin, aviation\nIDEAs: Aviation history, Lighter than air');
  expect(d).not.toContain('history\n');                                         // the category is not in it
  expect(digestText(it({ ...AIRSHIP, title: 'old AIRSHIPS' }))).not.toContain('old AIRSHIPS');   // the same title once
  expect(digestText(it({ ...AIRSHIP, summary: 'x'.repeat(5000) }))!.length).toBe(DIGEST_MAX_CHARS);
  expect(digestHash(d)).not.toBe(digestHash(d + ' '));
});

// ---- Done when ----

test('done when: every summarized item has one digest vector; an item with no summary has none; body re-embeds keep it', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t);
  const a = await add(s, 'a1', 'A long text about airship history and hydrogen.');
  const n = await add(s, 'n1', 'A shopping list for the weekend.');
  await pass(s, w, t, isAirship);
  const rows = await digestRow(s, a.id!);
  expect(rows.length).toBe(1);
  expect(rows[0].text).toContain('Tags: zeppelin, aviation');
  expect(await bodyRows(s, a.id!)).toBe(1);
  expect(await digestRow(s, n.id!)).toEqual([]);                                // no summary, no digest
  expect((await digestJob(s, n.id!))).toBeUndefined();
  // enrich again: the body is unchanged and the digest row does not make it look stale (no paid re-embed)
  await s.jobs.add(a.id!, 'enrich');
  t.sent.length = 0;
  await w.tick(); await Bun.sleep(5);
  expect(t.sent.filter(m => m.body.step === 'enrich')).toEqual([]);
  // a body re-embed replaces the body set only
  await s.vectors.putChunks(a.id!, MODEL, 'other', [{ ord: 0, text: 'b', vector: fakeVec('b') }]);
  expect((await digestRow(s, a.id!)).length).toBe(1);
  // the digest job again with nothing changed embeds nothing
  await s.jobs.add(a.id!, DIGEST_STEP);
  expect(await pass(s, w, t)).toEqual([]);
  await s.close();
});

test('done when: a tag change and an accepted IDEA re-embed the digest; a pending suggestion and another user\'s IDEA do not', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t);
  const a = await add(s, 'a2', 'Notes on airship hangars and mooring masts.');
  await pass(s, w, t, isAirship);
  const h0 = (await digestRow(s, a.id!))[0].input_hash;
  // with no IDEA both sets hold the same text
  expect((await digestRow(s, a.id!, 'digest_owner'))[0].text).toBe((await digestRow(s, a.id!))[0].text);
  // the tags change (a resummarize: the summary is made again with other tags): both sets are made again
  await s.items.mergeExtra(a.id!, { enrich: { ...((await s.items.internal(a.id!))!.extra as any).enrich, summarize: { ...AIRSHIP, instruction: 'summarize@0' } } });
  await s.jobs.add(a.id!, 'enrich');
  await pass(s, w, t, () => ({ ...AIRSHIP, tags: ['zeppelin', 'mooring'] }));
  const r1 = (await digestRow(s, a.id!))[0];
  expect(r1.text).toContain('Tags: zeppelin, mooring');
  expect(r1.input_hash).not.toBe(h0);
  expect((await digestRow(s, a.id!, 'digest_owner'))[0].text).toContain('Tags: zeppelin, mooring');
  // an IDEA accepted on it by its owner: only the owner's digest is made again, with its name; every viewer's stays
  const idea = await s.ideas.create({ owner: 'owner', name: 'Lighter than air', state: 'final', origin: 'person', by: 'owner' });
  await s.ideas.setPair({ idea, item: a.id!, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });
  expect(await digestJob(s, a.id!)).toMatchObject({ state: 'ready' });
  const sent = await pass(s, w, t);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toStartWith('digest_owner: ');
  expect((await digestRow(s, a.id!, 'digest_owner'))[0].text).toContain('IDEAs: Lighter than air');
  expect((await digestRow(s, a.id!))[0]).toEqual(r1);                           // every viewer's digest has no IDEA names
  // renamed: the owner's digest follows the name
  await s.ideas.rename('owner', idea, 'Airship era', false);
  await pass(s, w, t);
  expect((await digestRow(s, a.id!, 'digest_owner'))[0].text).toContain('IDEAs: Airship era');
  expect((await digestRow(s, a.id!))[0]).toEqual(r1);
  // a suggestion waiting for review queues nothing and changes nothing
  const sug = await s.ideas.create({ owner: 'owner', name: 'Hydrogen', state: 'final', origin: 'person', by: 'owner' });
  await s.ideas.setPair({ idea: sug, item: a.id!, state: 'suggested', how: 'model', origin: 'model' });
  expect((await digestJob(s, a.id!))!.state).not.toBe('ready');
  expect(await pass(s, w, t)).toEqual([]);
  // another user's IDEA on a shared item never enters its digest
  const bob = await s.ideas.create({ owner: 'bob', name: 'Bob private topic', state: 'final', origin: 'person', by: 'bob' });
  await s.ideas.setPair({ idea: bob, item: a.id!, state: 'accepted', how: 'person', origin: 'person', by: 'bob' });
  await pass(s, w, t);
  for (const v of ['digest', 'digest_owner'] as const) expect((await digestRow(s, a.id!, v))[0].text).not.toContain('Bob private topic');
  await s.close();
});

test('done when: a query that matches only the summary or tags finds the item in the top 10 (weight above 0); not by words', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t);
  const a = await add(s, 'a3', 'Old photographs of a big airship over the city.');
  for (let i = 0; i < 12; i++) await add(s, 'f' + i, `Filler note number ${i} about teapot collections.`);
  await pass(s, w, t, isAirship);
  const find = async (dw: number) => (await searchWithReason(s, admin, 'zeppelin', { limit: 10, ignoreVotes: true }, embedQuery, weightsWith(dw))).hits.map(h => h.id);
  expect(await find(0)).not.toContain(a.id!);                                   // neither its words nor its body vector match
  expect((await find(1.2)).indexOf(a.id!)).toBe(0);
  const hit = (await searchWithReason(s, admin, 'zeppelin', { limit: 10, ignoreVotes: true }, embedQuery, weightsWith(1.2))).hits.find(h => h.id === a.id)!;
  expect(hit.snippet).not.toContain('Tags:');                                   // the digest's own text is never shown
  await s.close();
});

test('weight 0 is the body alone: search and similar give what they gave before M44, digests present or not', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t);
  const texts = ['airship notes one', 'teapot zeppelin mix', 'sieve rules for mail', 'airship hangar plans', 'teapot shelf'];
  const ids: number[] = [];
  for (const [i, x] of texts.entries()) ids.push((await add(s, 'w' + i, x)).id!);
  let k = 0;
  await pass(s, w, t, () => ({ title: 'S', summary: `A zeppelin summary, number ${++k}.`, tags: ['zeppelin'] }));
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from chunks where vset='digest'`)).rows[0].n).toBeGreaterThanOrEqual(5);
  const snap = async () => {
    const out: unknown[] = [];
    for (const q of ['zeppelin', 'teapot', 'sieve', 'airship']) out.push((await searchWithReason(s, admin, q, { limit: 10, ignoreVotes: true }, embedQuery, weightsWith(0))).hits.map(h => [h.id, h.score]));
    for (const id of ids) out.push((await similar(s, admin, id, 10, 0)).map(h => [h.id, h.score]));
    return out;
  };
  const withDigests = await snap();
  await s.db.query(`delete from chunks where vset='digest'`);
  expect(await snap()).toEqual(withDigests);
  await s.close();
});

test('done when: related items come from the digest with a weight above 0, from the body at 0; a rewrite takes the digest\'s parts', async () => {
  const s = await db.open();
  const t = new Loop();
  const a = await add(s, 'r1', 'Grandfather told stories about the airship he saw.');
  const b = await add(s, 'r2', 'A museum visit: the airship gondola.');
  const c = await add(s, 'r3', 'A recipe for scones.');
  const sums = (x: string) => isAirship(x) ?? { title: 'Scones', summary: 'A teapot and scones recipe.', tags: ['baking'] };
  await pass(s, worker(s, t, 0), t, sums);
  const rel = async (id: number) => (await s.vectors.related(admin, id)).filter(r => r.how.includes('vector')).map(r => r.id);
  expect(await rel(a.id!)).not.toContain(b.id!);                                // the bodies are far apart
  // with a weight the link step reads the digests: the two airship stories are related, the recipe is not
  const w1 = worker(s, t, 1.2);
  for (const x of [a, b, c]) await s.jobs.add(x.id!, 'link');
  await pass(s, w1, t);
  expect(await rel(a.id!)).toContain(b.id!);
  expect(await rel(a.id!)).not.toContain(c.id!);
  // a rewrite takes the place of an item: it carries the tags and IDEAs, and its digest is made again
  const rw = await add(s, 'r1-rw', 'Rewritten: the airship of grandfather\'s stories.');
  await s.items.mergeExtra(rw.id!, { enrich: { summarize: AIRSHIP }, rewrite: { of: a.id } });
  await s.db.query(`update jobs set state='done' where item_id=$1`, [rw.id!]);
  await s.tx(tx => takePlaceTx(tx, a.id!, rw.id!, 'rewrite'));
  expect(await digestJob(s, rw.id!)).toMatchObject({ state: 'ready' });
  await s.close();
});

test('the flag gates the digest: a flagged item gets none and loses its digest at once', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t);
  const a = await add(s, 'x1', 'Airship engines and their fuel.');
  await pass(s, w, t, isAirship);
  expect((await digestRow(s, a.id!)).length).toBe(1);
  await s.items.setNoindex(a.id!, 'manual', 'owner');
  expect(await digestRow(s, a.id!)).toEqual([]);
  await s.jobs.add(a.id!, DIGEST_STEP);
  expect(await pass(s, w, t)).toEqual([]);
  await s.close();
});

// ---- the backfill and the sweep ----

test('admin digest-backfill: count and cost first; --yes queues once; flagged, unsummarized and models-off items left out', async () => {
  const s = await db.open();
  const api = apiOn(s);
  const mk = async (k: string, sum: boolean) => {
    const r = await add(s, 'bf' + k, `backfill item ${k}`);
    await s.db.query(`update jobs set state='done' where item_id=$1`, [r.id!]);
    if (sum) await s.items.mergeExtra(r.id!, { enrich: { summarize: { title: 'T', summary: `summary ${k}`, tags: [] } } });
    return r.id!;
  };
  const a = await mk('a', true), b = await mk('b', true), both = await mk('e', true), none = await mk('c', false), flagged = await mk('d', true);
  await s.items.setNoindex(flagged, 'manual', 'owner');
  await s.vectors.putChunks(b, MODEL, 'h', [{ ord: 0, text: 'd', vector: fakeVec('d') }], 'digest');   // has every viewer's, not the owner's
  for (const v of ['digest', 'digest_owner'] as const) await s.vectors.putChunks(both, MODEL, 'h', [{ ord: 0, text: 'd', vector: fakeVec('d') }], v);
  const dry = await api.call(admin, 'digestbackfill', {});
  expect(dry).toMatchObject({ ok: true, data: { model: MODEL, items: 2, vectors: 3, queued: 0, cost_usd: Number((3 * ESTIMATE_USD.digest).toFixed(6)) } });
  expect(await digestJob(s, a)).toBeUndefined();
  const run = await api.call(admin, 'digestbackfill', { yes: true });
  expect(run).toMatchObject({ ok: true, data: { items: 2, queued_now: 2 } });
  for (const id of [a, b]) expect(await digestJob(s, id)).toMatchObject({ state: 'ready' });
  for (const id of [both, none, flagged]) expect(await digestJob(s, id)).toBeUndefined();
  expect(await api.call(admin, 'digestbackfill', { yes: true })).toMatchObject({ ok: true, data: { items: 2, queued: 2, queued_now: 0 } });
  const client: Principal = { name: 'tok', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
  expect(await api.call(client, 'digestbackfill', {})).toMatchObject({ ok: false, error: 'denied' });
  await s.close();
});

test('golden sweep: each query embedded once, one row per weight; weight 0 scores as a plain run', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t);
  await add(s, 'g-air', 'Pictures of an airship.');
  await add(s, 'g-tea', 'A teapot on the shelf, teapot again.');
  await pass(s, w, t, isAirship);
  const set = { name: 'g', queries: [{ q: 'zeppelin', expect: ['g-air'] }, { q: 'teapot', expect: ['g-tea'] }] };
  let calls = 0;
  const counted: EmbedQuery = async q => { calls++; return embedQuery(q); };
  const plain0 = await runSearch(s, admin, set as any, embedQuery, undefined, weightsWith(0));
  const r = await runSearchSweep(s, admin, set as any, counted, undefined, weightsWith(0), [0, 1, 1.5]);
  expect(calls).toBe(2);
  expect(r.sweep.map(x => x.digest_weight)).toEqual([0, 1, 1.5]);
  expect(r.sweep[0]).toMatchObject({ recallAt10: plain0.scores.recallAt10, mrr: plain0.scores.mrr });
  expect(r.sweep[1].recallAt10).toBe(1);                                         // the airship is found by its digest
  expect(r.sweep[1].mrr!).toBeGreaterThan(plain0.scores.mrr!);
  expect(() => sweepWeights('1,x')).toThrow('digest_weights');
  expect(() => sweepWeights('')).toThrow('digest_weights');
  expect(sweepWeights('0, 1.2,1.2')).toEqual([0, 1.2]);
  await s.close();
});

test('words: admin digest-backfill and golden --digest-weights, from the bus and from a shell', () => {
  expect(parseCommand('admin digest-backfill')).toEqual({ op: 'digestbackfill', args: {} });
  expect(parseCommand('admin digest-backfill yes')).toEqual({ op: 'digestbackfill', args: { yes: true } });
  expect(() => parseCommand('admin digest-backfill now')).toThrow('admin digest-backfill [--yes]');
  expect(cliRequest(['admin', 'digest-backfill', '--yes']).cmd).toEqual({ op: 'digestbackfill', args: { yes: true } });
  expect(() => cliRequest(['search', 'x', '--digest-weights', '0,1'])).toThrow('--digest-weights is for golden search');
  expect(cliText('digestbackfill', { model: MODEL, items: 3, vectors: 5, queued: 0, cost_usd: 0.0005 })).toBe(`3 summarized items lack digest vectors (5 to make, ${MODEL}): up to ~0.0005 USD — run "mmx admin digest-backfill --yes"`);
  expect(cliText('golden', { id: 4, state: 'complete', kind: 'search', scores: { recallAt10: 1, mrr: 0.9, queries: 2, threshold: { recallAt10: 0.8, mrr: 0.75 }, pass: true,
    sweep: [{ digest_weight: 0, recallAt10: 0.9, mrr: 0.8 }, { digest_weight: 1.2, recallAt10: 1, mrr: 0.9 }] } }))
    .toContain('digest weight sweep (as the owner):\n    0     recall@10 0.9, MRR 0.8\n    1.2   recall@10 1, MRR 0.9');
});

test('when the weight goes live (or back to 0) the core builds related items again, once; at 0 nothing is queued', async () => {
  const { loadSettings } = await import('./config');
  const { Core } = await import('../bus/core');
  const s = await db.open();
  const t = new Loop();
  const a = await add(s, 'l1', 'Grandfather and the airship.');
  const b = await add(s, 'l2', 'The airship gondola at the museum.');
  await pass(s, worker(s, t, 0), t, isAirship);                                 // backfilled at weight 0
  const rel = async () => (await s.vectors.related(admin, a.id!)).filter(r => r.how.includes('vector')).map(r => r.id);
  expect(await rel()).not.toContain(b.id!);
  const bus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const open = async (w: number) => {
    const logs: string[] = [];
    await Core.open(loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', digest_weight: String(w) }) }), bus, m => logs.push(m), s);
    return logs.filter(l => l.startsWith('digest:'));
  };
  const linkReady = async () => (await s.db.query<{ n: number }>(`select count(*)::int n from jobs where step='link' and state='ready'`)).rows[0].n;
  expect(await open(0)).toEqual([]);                                            // deployed at 0: nothing changes
  expect(await linkReady()).toBe(0);
  expect(await open(1.2)).toEqual(['digest: weight 0 -> 1.2; related items of 2 items queued to be built again']);
  expect(await linkReady()).toBe(2);
  await pass(s, worker(s, t, 1.2), t);
  expect(await rel()).toContain(b.id!);                                         // now from the digests
  expect(await open(1.2)).toEqual([]);                                          // once
  expect(await open(0)).toEqual(['digest: weight 1.2 -> 0; related items of 2 items queued to be built again']);
  await s.close();
});

test('a private IDEA name moves only its owner\'s search: at weight 1.2 a client\'s results and related items stay the same', async () => {
  const s = await db.open();
  const t = new Loop(), w = worker(s, t, 1.2);
  const a = await add(s, 'p1', 'Grandfather and the airship.', { visibility: 'public' });
  const b = await add(s, 'p2', 'The airship gondola at the museum.', { visibility: 'public' });
  for (let i = 0; i < 4; i++) await add(s, 'pf' + i, `Filler note ${i} about gardening.`, { visibility: 'public' });
  await pass(s, w, t, isAirship);
  const client: Principal = { name: 'tok-client', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
  const other = adminPrincipal('other-owner');
  const view = async (p: Principal) => ({
    search: (await searchWithReason(s, p, 'teapot', { limit: 10, ignoreVotes: true }, embedQuery, weightsWith(1.2))).hits.map(h => [h.id, h.score]),
    zeppelin: (await searchWithReason(s, p, 'zeppelin', { limit: 10, ignoreVotes: true }, embedQuery, weightsWith(1.2))).hits.map(h => [h.id, h.score]),
    similar: (await similar(s, p, a.id!, 10, 1.2)).map(h => [h.id, h.score]),
    related: (await s.vectors.related(p, a.id!)).map(r => [r.id, r.score, r.how]),
  });
  const before = { client: await view(client), other: await view(other), owner: await view(admin) };
  expect(before.owner.search.map(x => x[0])).not.toContain(a.id!);
  // the owner accepts an IDEA whose private name ("Teapot …") is nowhere in the item's words, summary or tags
  const idea = await s.ideas.create({ owner: 'owner', name: 'Teapot secrets', state: 'final', origin: 'person', by: 'owner' });
  await s.ideas.setPair({ idea, item: a.id!, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });
  await pass(s, w, t);
  expect(await view(client)).toEqual(before.client);
  expect(await view(other)).toEqual(before.other);
  const owner = await view(admin);
  expect(owner.search.map(x => x[0])[0]).toBe(a.id!);                         // the owner finds it by the IDEA's name
  expect(owner.related).toEqual(before.owner.related);                         // related items read every viewer's digest
  await s.close();
});
