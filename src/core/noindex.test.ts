// M43 (D65): junk and requests are flagged out of the index. One test per "Done when" line of the plan, the
// gated reads in one table, the worker gate when the flag comes after the job was queued, by hand and the pass.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import type { Store } from '../storage/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal, isIndexable, type Principal, type SourcePolicy } from './model';
import { ingest } from '../ingest/ingest';
import { freeJunkReason } from '../ingest/junk';
import { parseCommand } from '../bus/commands';
import { cliRequest, format as cliText } from '../cli/cli';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { enrichSteps } from '../enrichment/enrichers';
import { researchSteps } from '../research/steps';
import { runTriage, runDecide, type ResearchDoors } from '../research/work';
import { searchWithReason, feed, similar, related } from '../search/search';
import { DEFAULT_DEPTHS } from '../research/rules';
import { INDEX_ESTIMATE_SOURCE, REQUEST_NOT_DOCUMENT } from './noindex';
import { ESTIMATE_USD } from '../models/instructions';

const db = sharedStore();
afterAll(() => db.close());

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const opts = { maxOriginalBytes: 1 << 20 };
const MODEL = 'emb';
const vec = (x: number) => [x, 1 - x, 0.5];

class Loop implements JobTransport {
  sent: { topic: string; body: any }[] = [];
  async send(_to: string, topic: string, body: string) { this.sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; }
}

const ENRICH = { enrichExecutor: '#e', nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: 8000, textModel: 'text', embedModel: MODEL };
const TD = { ...DEFAULT_DEPTHS.standard, refs: 2, writeReserveUsd: 0, ceilingUsd: 0.2 };
const RS = { triageExecutor: '#t', researchExecutor: '#r', triageModel: 'jev', searchModel: 'sonar', textModel: 'text', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2,
  depths: { standard: TD, deep: TD } };

function worker(s: Store, t: Loop) {
  return new Worker(s, new Budget(s, () => 1), t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [...enrichSteps(ENRICH), ...researchSteps(RS)]);
}

const decideDoors = (text: string): ResearchDoors => ({
  async decide() { throw new Error('no decide'); },
  async chat(model) { return { text, citations: [], cost: 0.001, model, messageId: 'c' }; },
  async fetch() { throw new Error('no fetch'); },
});

const triageDoors = (route: string, p = 0.9): ResearchDoors => ({
  async decide(model) { return { answers: { route: { choice: route, probabilities: { [route]: p } }, category: { choice: 'ai' } }, cost: 0.0005, model, messageId: 'd' }; },
  async chat() { throw new Error('no chat'); },
  async fetch() { throw new Error('no fetch'); },
});

/** One pass: what the worker sent is answered by triage or by a fake enrich executor (summary + one chunk). */
async function pass(s: Store, w: Worker, t: Loop, route = 'note', o: { p?: number; decide?: string; stop?: string[] } = {}) {
  for (let i = 0; i < 6; i++) {
    await w.tick(); await Bun.sleep(5);
    const batch = t.sent.splice(0);
    if (!batch.length) break;
    for (const m of batch) {
      if (o.stop?.includes(m.body.step)) { t.sent.push(m); continue; }
      const out = m.body.step === 'triage' ? await runTriage(triageDoors(route, o.p ?? 0.9), m.body.payload)
        : m.body.step === 'decide' ? await runDecide(decideDoors(o.decide ?? '{"as":"document","why":"x"}'), m.body.payload)
        : m.body.step === 'digest' ? { result: { embed_model: MODEL, digests: m.body.payload.digests.map((d: any) => ({ ...d, vector: vec(0.5) })) }, usage: [] }
        : { result: { summary: { title: 'AI title', summary: 'An AI summary.', tags: ['t1'] }, text_model: 'text', embed_model: MODEL, chunks: [{ ord: 0, text: 'chunk', vector: vec(0.5) }] }, usage: [] };
      await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...out }));
    }
  }
}

const add = (s: Store, key: string, text: string, extra: Partial<Parameters<typeof ingest>[1]> = {}) =>
  ingest(s, { kind: 'note', source: 'note', sourceKey: key, title: text.split('\n')[0].slice(0, 80), text, original: enc(key + text), ...extra }, note, opts);
const chunkRows = async (s: Store, id: number) => (await s.db.query<{ n: number }>(`select count(*)::int n from chunks where item_id=$1`, [id])).rows[0].n;
const estimateRows = async (s: Store) => (await s.db.query<{ n: number }>(`select count(*)::int n from estimates`)).rows[0].n;
const stepsOf = async (s: Store, id: number) => (await s.jobs.ofItem(id)).map(j => j.step).sort();

async function apiSetup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const woke: number[] = [];
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20, wake: () => woke.push(1) });
  return { store, api, woke };
}

// ---- the free check ----

test('free check: only small talk and memex\'s own echo are junk; a word or a short message is not', () => {
  const j = (text: string, o: Record<string, unknown> = {}) => freeJunkReason({ kind: 'note', title: text.split('\n')[0], text, ...o });
  expect(j('ok')).toBe('small talk');
  expect(j('спасибо!')).toBe('small talk');
  expect(j('+')).toBe('small talk');
  expect(freeJunkReason({ kind: 'message', title: 'Thanks', text: 'thanks.' })).toBe('small talk');
  expect(j('Saved: Stalwart notes https://memex.example/item/12')).toBe("memex's own reply");
  expect(j('Researching: widgets')).toBe("memex's own reply");
  // not junk: a single word, a short message, a command word, a note, a research request, a URL, a mail
  expect(j('list')).toBeNull();
  expect(j('Orca')).toBeNull();
  expect(j('search')).toBeNull();
  expect(j('add milk to list')).toBeNull();
  expect(j('research list', { researchMarker: true })).toBeNull();
  expect(j('ok https://example.org/a')).toBeNull();
  expect(j('ok', { url: 'https://example.org' })).toBeNull();
  expect(j('ok\nand then the meeting moved to friday')).toBeNull();
  expect(freeJunkReason({ kind: 'mail', title: 'ok', text: 'ok' })).toBeNull();
  // a title of its own with small-talk text is a document
  expect(freeJunkReason({ kind: 'note', title: 'Shopping', text: 'ok' })).toBeNull();
});

test('done when: a new small-talk note costs nothing, is in Junk and has no vectors; "list" is not junk', async () => {
  const s = await db.open();
  const t = new Loop(); const w = worker(s, t);
  const r = await add(s, 'okk', 'ok');
  expect(r.status).toBe('stored');
  expect(await stepsOf(s, r.id!)).toEqual(['free']);                       // no triage, no enrich
  await pass(s, w, t);
  expect(t.sent).toEqual([]);
  expect((await s.db.query(`select 1 from usage`)).rows.length + (await s.db.query(`select 1 from reservations`)).rows.length).toBe(0);
  const it = (await s.items.internal(r.id!))!;
  expect(it).toMatchObject({ route: 'ignore', noindex: 'junk' });
  expect((await s.items.folder(admin, 'junk')).map(x => x.id)).toEqual([r.id!]);
  expect(await chunkRows(s, r.id!)).toBe(0);
  expect((await s.items.list(admin)).map(x => x.id)).not.toContain(r.id!);
  // "list", "add milk to list" and "research list" stay as they are
  for (const [k, text] of [['list', 'list'], ['milk', 'add milk to list']]) {
    const x = await add(s, k, text);
    expect((await s.items.internal(x.id!))!.noindex).toBeNull();
    expect(await stepsOf(s, x.id!)).toContain('triage');
  }
  const rq = await add(s, 'rl', 'research list', { researchMarker: true });
  expect((await s.items.internal(rq.id!))!.route).not.toBe('ignore');
  await s.close();
});

test('free check: a chat follow-up joined onto junk makes it something to triage', async () => {
  const s = await db.open();
  const r = await add(s, 'c1', 'ok');
  expect((await s.items.internal(r.id!))!.noindex).toBe('junk');
  const u = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'c1', title: 'ok', text: 'ok\nlets meet at five about the budget', original: enc('c1b') }, note, opts);
  expect(u.status).toBe('updated');
  expect((await s.items.internal(r.id!))!).toMatchObject({ noindex: null, route: null });
  expect(await stepsOf(s, r.id!)).toContain('triage');
  // a person's junk is not undone by an update
  const p = await add(s, 'c2', 'a real looking note here');
  await s.items.setRoute(p.id!, 'ignore', { by: 'owner' }, true);
  await ingest(s, { kind: 'note', source: 'note', sourceKey: 'c2', title: 'x', text: 'a real looking note here, longer', original: enc('c2b') }, note, opts);
  expect((await s.items.internal(p.id!))!).toMatchObject({ noindex: 'junk', route: 'ignore' });
  await s.close();
});

// ---- triage ----

test('done when: an unclear item has no chunks rows; it keeps its words; deciding content queues its enrich (D74: no estimate)', async () => {
  const { store: s2, api: api2 } = await apiSetup();
  const u = await add(s2, 'u2', 'something about the thing we said', { route: 'content' } as any);
  await s2.db.query(`update jobs set state='done' where item_id=$1`, [u.id!]);
  // Unclear only by a person's hand (D68)
  expect(await api2.call(admin, 'route', { id: u.id!, route: 'unclear' })).toMatchObject({ ok: true, data: { route: 'unclear' } });
  const it = (await s2.items.internal(u.id!))!;
  expect(it.noindex).toBeNull();                                            // not flagged: found by its words
  expect((await s2.jobs.ofItem(u.id!)).filter(j => j.step === 'enrich' && j.state !== 'done')).toEqual([]);
  expect(await chunkRows(s2, u.id!)).toBe(0);
  expect((await s2.items.searchText(admin, 'thing')).map(x => x.id)).toContain(u.id!);
  expect((await s2.items.folder(admin, 'unclear')).map(x => x.id)).toEqual([u.id!]);
  // the person decides content: the enrich is queued at once, no estimate (the daily limit guards it)
  const before = await estimateRows(s2);
  const d = await api2.call(admin, 'route', { id: u.id!, route: 'content' });
  expect(d).toMatchObject({ ok: true, data: { route: 'content', enrich: 'queued' } });
  expect((d as any).data.estimate).toBeUndefined();
  expect(await estimateRows(s2)).toBe(before);
  expect((await s2.jobs.ofItem(u.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready' });
  await s2.close();
});

test('triage ignore flags junk; enrich never runs for ignore or unclear even when queued', async () => {
  const s = await db.open();
  const t = new Loop(); const w = worker(s, t);
  const r = await add(s, 'ig', 'buy cheap watches now online');
  await pass(s, w, t, 'junk');
  expect((await s.items.internal(r.id!))!).toMatchObject({ route: 'ignore', noindex: 'junk' });
  expect(await stepsOf(s, r.id!)).not.toContain('enrich');
  // an unclear item with an enrich job queued (from before M43): the build checks the route
  const u = await add(s, 'un', 'some unclear words here');
  await s.db.query(`update jobs set state='done' where item_id=$1`, [u.id!]);
  await s.items.setRoute(u.id!, 'unclear', {});
  await s.jobs.add(u.id!, 'enrich');
  t.sent.length = 0;
  await w.tick(); await Bun.sleep(10);
  expect(t.sent.filter(m => m.body.step === 'enrich')).toEqual([]);
  expect((await s.jobs.ofItem(u.id!)).find(j => j.step === 'enrich')?.result).toEqual({ skipped: 'routed to unclear' });
  await s.close();
});

// ---- the worker gate ----

test('a flag set after an enrich job was queued sends nothing; an answer that arrives after the flag is not written', async () => {
  const s = await db.open();
  const t = new Loop(); const w = worker(s, t);
  const a = await add(s, 'q1', 'a long enough note about widgets', { route: 'content' } as any);
  await s.jobs.add(a.id!, 'enrich');
  await s.items.setNoindex(a.id!, 'manual', 'owner');                       // flagged while the job waits
  await w.tick(); await Bun.sleep(10);
  expect(t.sent.filter(m => m.body.step === 'enrich')).toEqual([]);
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'done', result: { skipped: 'not indexed (manual)' } });
  expect(await s.db.query(`select 1 from reservations`).then(r => r.rows.length)).toBe(0);
  // in flight: sent, then flagged, then the answer comes: no chunks, no summary
  const b = await add(s, 'q2', 'another long enough note about gears', { route: 'content' } as any);
  await s.jobs.add(b.id!, 'enrich');
  t.sent.length = 0;
  await w.tick(); await Bun.sleep(10);
  const m = t.sent.find(x => x.body.step === 'enrich')!;
  expect(m).toBeDefined();
  await s.items.setNoindex(b.id!, 'manual', 'owner');
  await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, result: { summary: { title: 'T', summary: 'S', tags: ['x'] }, text_model: 'text', embed_model: MODEL, chunks: [{ ord: 0, text: 'c', vector: vec(0.3) }] } }));
  expect(await chunkRows(s, b.id!)).toBe(0);
  expect(((await s.items.internal(b.id!))!.extra as any).enrich?.summarize).toBeUndefined();
  await s.close();
});

test('a research request is researched although it is not indexed (research is not a gated step)', async () => {
  const s = await db.open();
  const t = new Loop(); const w = worker(s, t);
  const r = await add(s, 'rq', 'research: widgets and gears', { researchMarker: true });
  await s.items.setNoindex(r.id!, 'request', null);
  await w.tick(); await Bun.sleep(10);
  expect(t.sent.map(m => m.body.step)).toContain('research');
  expect(t.sent.map(m => m.body.step)).not.toContain('triage');
  await s.close();
});

// ---- the gated reads ----

test('every gated read leaves out each noindex reason; related and similar never show an ignore item', async () => {
  const s = await db.open();
  const ids: Record<string, number> = {};
  for (const k of ['clean', 'request', 'junk', 'manual', 'ignored']) {
    const r = await add(s, k, `widgets gears ${k} long text`, { route: 'content' } as any);
    ids[k] = r.id!;
    await s.vectors.putChunks(r.id!, MODEL, 'h', [{ ord: 0, text: `widgets ${k}`, vector: vec(0.5) }]);
    await s.items.mergeExtra(r.id!, { enrich: { summarize: { title: k, summary: 's', tags: ['shared-tag'] }, categorize: { category: 'ai', list: [{ category: 'ai', weight: 1 }] } } });
  }
  // flagged through the store, as M39, the free check and a person do; "ignored" is an unflagged ignore (before the pass)
  for (const k of ['request', 'junk', 'manual'] as const) await s.db.query(`update items set noindex=$2 where id=$1`, [ids[k], k]);
  await s.db.query(`update items set route='ignore' where id=$1`, [ids.ignored]);
  await s.vectors.setRelated(ids.clean, 'vector', Object.entries(ids).filter(([k]) => k !== 'clean').map(([, id]) => ({ id, score: 0.9 })));
  const only = [ids.clean];
  const embed = async () => ({ model: MODEL, vector: vec(0.5) });
  expect((await s.items.list(admin, { limit: 50 })).map(x => x.id)).toEqual(only);
  expect((await s.items.searchText(admin, 'widgets')).map(x => x.id)).toEqual(only);
  expect((await s.vectors.search(admin, MODEL, vec(0.5))).map(x => x.id)).toEqual(only);
  expect((await searchWithReason(s, admin, 'widgets', {}, embed as any)).hits.map(h => h.id)).toEqual(only);
  expect((await feed(s, admin, {})).map(h => h.id)).toEqual(only);
  expect((await s.items.facets(admin, {})).total).toBe(1);
  expect((await s.items.count(admin))).toBe(1);
  expect((await s.items.tags(admin)).tags).toEqual([expect.objectContaining({ name: 'shared-tag', count: 1 })]);
  expect((await s.categories.listedEntries(admin)).map(x => x.id)).toEqual(only);
  expect((await s.vectors.related(admin, ids.clean)).map(x => x.id)).toEqual([]);
  expect((await related(s, admin, ids.clean)).map(x => x.id)).toEqual([]);
  // similar: from the clean item the others have the same vector, and none of them may show
  expect((await s.vectors.similar(admin, ids.clean)).map(x => x.id)).toEqual([]);
  expect((await similar(s, admin, ids.clean)).map(x => x.id)).toEqual([]);
  // IDEA selection and re-categorize: flagged items are not eligible, and say why
  const el = await s.ideaRuns.eligible(admin, [], []);
  expect(el.ids).toEqual(only);
  expect(el.not_eligible['not indexed']).toBe(3);
  expect(await s.categories.eligibleIds({ kind: 'all' })).toEqual(only);
  expect((await s.categories.notEligible({ kind: 'all' })).find(r => r.r === 'not indexed')?.n).toBe(3);
  // M32 resummarize: only indexable items are stale candidates
  await s.db.query(`update items set extra = jsonb_set(extra, '{enrich,summarize,instruction}', '"old@1"')`);
  expect((await s.items.staleSummaries('new@1')).map(x => x.id)).toEqual(only);
  // by id the item is still there (its page, the menu to bring it back)
  expect(await s.items.get(admin, ids.manual)).toMatchObject({ id: ids.manual, noindex: 'manual' });
  // the Junk view still lists junk
  expect((await s.items.folder(admin, 'junk')).map(x => x.id).sort()).toEqual([ids.ignored].sort());
  expect(isIndexable({ noindex: null })).toBe(true);
  expect(isIndexable({ noindex: 'junk' })).toBe(false);
  await s.close();
});

// ---- by hand ----

test('done when: mmx noindex removes an item\'s vectors and it leaves search; index brings it back and queues its enrich (D74)', async () => {
  const { store: s, api } = await apiSetup();
  const r = await add(s, 'h1', 'stalwart mail server notes', { route: 'content' } as any);
  await s.vectors.putChunks(r.id!, MODEL, 'h', [{ ord: 0, text: 'stalwart', vector: vec(0.4) }, { ord: 1, text: 'mail', vector: vec(0.6) }]);
  await s.db.query(`update jobs set state='done' where item_id=$1`, [r.id!]);
  expect((await s.items.searchText(admin, 'stalwart')).map(x => x.id)).toEqual([r.id!]);
  const out = await api.call(admin, 'noindex', { id: r.id! });
  expect(out).toEqual({ ok: true, data: { id: r.id!, noindex: 'manual', chunks_deleted: 2 } });
  expect(await chunkRows(s, r.id!)).toBe(0);
  expect((await s.items.searchText(admin, 'stalwart'))).toEqual([]);
  expect((await s.vectors.search(admin, MODEL, vec(0.4))).length).toBe(0);
  const before = await estimateRows(s);
  const idx = await api.call(admin, 'index', { id: r.id! });
  expect(idx).toMatchObject({ ok: true, data: { id: r.id!, noindex: null, enrich: 'queued' } });
  expect(await estimateRows(s)).toBe(before);                               // no estimate row
  expect(cliText('index', (idx as any).data)).toBe(`item ${r.id!} is back in the index; enrich queued (~${(ESTIMATE_USD.enrich ?? 0.003).toFixed(4)} USD, within the daily limit)`);
  expect((await s.items.searchText(admin, 'stalwart')).map(x => x.id)).toEqual([r.id!]);
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready' });
  // a request is not a document
  const rq = await add(s, 'h2', 'research: widgets for the kitchen', { researchMarker: true });
  await s.items.setNoindex(rq.id!, 'request', null);
  expect(await api.call(admin, 'index', { id: rq.id! })).toEqual({ ok: false, error: 'bad-request', message: REQUEST_NOT_DOCUMENT });
  // no confirm amount applies any more: a single item is never held (D74)
  await api.call(admin, 'noindex', { id: r.id! });
  (api as any).d.recategorizeConfirmAboveUsd = 0;
  expect(await api.call(admin, 'index', { id: r.id! })).toMatchObject({ ok: true, data: { enrich: 'queued' } });
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready' });
  expect(await estimateRows(s)).toBe(before);
  // an old "index:N" estimate still waiting on live: Decline and Go keep working; indexing again confirms it
  await api.call(admin, 'noindex', { id: r.id! });
  const old = await s.sources.openEstimate(INDEX_ESTIMATE_SOURCE, `index:${r.id!}`);
  await s.items.holdJobs([r.id!], 'enrich', old, -1);
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'held' });
  expect(await api.call(admin, 'index', { id: r.id! })).toMatchObject({ ok: true, data: { enrich: 'queued' } });
  expect((await s.db.query<{ state: string }>(`select state from estimates where id=$1`, [old])).rows[0].state).toBe('confirmed');
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready' });
  const old2 = await s.sources.openEstimate(INDEX_ESTIMATE_SOURCE, `index:${r.id!}:old`);
  await s.items.holdJobs([r.id!], 'enrich', old2, -1);
  expect(await api.call(admin, 'confirm', { estimate: old2, yes: false })).toMatchObject({ ok: true });
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'dropped' });
  await s.close();
});

test('noindex and index: the item\'s owner or an admin; a client that does not own it is refused; audited', async () => {
  const { store: s, api } = await apiSetup();
  const r = await add(s, 'p1', 'a note of the owner here');
  await s.db.query(`update items set visibility='public' where id=$1`, [r.id!]);
  const other: Principal = { name: 'tok-9', user: 'someone', role: 'client', seesPrivate: false, mayResearch: false };
  expect(await api.call(other, 'noindex', { id: r.id! })).toEqual({ ok: false, error: 'denied', message: 'only its owner or an admin can noindex an item' });
  expect(await api.call(other, 'index', { id: r.id! })).toEqual({ ok: false, error: 'denied', message: 'only its owner or an admin can index an item' });
  expect((await s.items.internal(r.id!))!.noindex).toBeNull();
  const own: Principal = { name: 'tok-1', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
  expect(await api.call(own, 'noindex', { id: r.id! })).toMatchObject({ ok: true, data: { noindex: 'manual' } });
  // a client may bring it back; its enrich is queued like an admin's (D74: the daily limit guards it, no estimate)
  const back = await api.call(own, 'index', { id: r.id! });
  expect(back).toMatchObject({ ok: true, data: { noindex: null, enrich: 'queued' } });
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'enrich')).toMatchObject({ state: 'ready' });
  expect(await estimateRows(s)).toBe(0);
  await api.call(own, 'noindex', { id: r.id! });
  const agent: Principal = { name: '#bot', user: 'owner', role: 'agent', seesPrivate: true, mayResearch: false, grant: { groups: [], add: false, research: false } } as any;
  expect((await api.call(agent, 'index', { id: r.id! })).ok).toBe(false);
  expect((await s.db.query<{ op: string }>(`select op from audit where principal='tok-1'`)).rows.map(x => x.op)).toContain('noindex');
  await s.close();
});

test('words: noindex <id>, index <id>, admin noindex-pass (a dry run unless yes); the CLI says what happened', () => {
  // the merged admin word keeps both passes (M43 noindex-pass, M46 extract-pass), from the bus and from a shell
  expect(parseCommand('admin extract-pass')).toEqual({ op: 'extractpass', args: {} });
  expect(parseCommand('admin extract-pass --yes')).toEqual({ op: 'extractpass', args: { yes: true } });
  expect(parseCommand('admin noindex-pass yes')).toEqual({ op: 'noindexpass', args: { yes: true } });
  expect(cliRequest(['admin', 'extract-pass', '--yes']).cmd).toEqual({ op: 'extractpass', args: { yes: true } });
  expect(cliRequest(['admin', 'noindex-pass', '--yes']).cmd).toEqual({ op: 'noindexpass', args: { yes: true } });
  expect(() => cliRequest(['admin', 'extract-pass', '--dry-run'])).toThrow('--dry-run for noindex-pass');
  expect(() => cliRequest(['search', 'x', '--yes'])).toThrow('--yes is for the admin passes');
  // item 479: "research list" runs the research runs list, never a research or a note of the word "list";
  // "list" alone is the recent list; the word in quotes is researched
  expect(parseCommand('research list')).toEqual({ op: 'research-runs', args: {} });
  for (const w of ['ls', 'runs', 'status', 'history', 'queue', 'LIST']) expect(parseCommand(`research ${w}`)).toEqual({ op: 'research-runs', args: {} });
  expect(cliRequest(['research', 'list']).cmd).toEqual({ op: 'research-runs', args: {} });
  expect(cliRequest(['r', 'status']).cmd).toEqual({ op: 'research-runs', args: {} });
  expect(parseCommand('research help')).toEqual({ op: 'help', args: {} });
  expect(parseCommand('list')).toEqual({ op: 'feed', args: { order: 'newest' } });
  expect(cliRequest(['list']).cmd).toEqual({ op: 'feed', args: { order: 'newest' } });
  expect(() => cliRequest(['orca'])).toThrow('to research it: mmx r orca');
  // a word that needs an item says how, and how to research the word itself (quoted: never the marker note)
  expect(() => parseCommand('research stop')).toThrow(`research stop needs an item: confirm item <id> dismiss (research runs: research list); to research the word itself: research '"stop"'`);
  expect(cliRequest(['r', '"stop"']).cmd).toEqual({ op: 'add', args: { text: 'stop', research: true, surface: 'cli' } });
  expect(parseCommand(`research '"stop"'`)).toEqual({ op: 'add', args: { text: 'stop', research: true } });   // the hint typed on the bus
  expect(() => parseCommand('research show')).toThrow('research show needs an item: show <id>');
  expect(() => parseCommand('research retry')).toThrow('research retry needs an item: confirm item <id> retry');
  expect(cliText('research-runs', [{ id: 7, state: 'suggested', title: 'research: x', reason: 'the caller may not start research', limit_wait: null }]))
    .toBe('     7  suggested research: x  (the caller may not start research)');
  expect(cliText('research-runs', [])).toBe('no open research requests');
  expect(parseCommand('research "list"')).toEqual({ op: 'add', args: { text: 'list', research: true } });
  expect(parseCommand('research Orca')).toEqual({ op: 'add', args: { text: 'Orca', research: true } });
  expect(parseCommand('research list of terminals')).toEqual({ op: 'add', args: { text: 'list of terminals', research: true } });
  expect(parseCommand('noindex 12')).toEqual({ op: 'noindex', args: { id: 12 } });
  expect(parseCommand('index 12')).toEqual({ op: 'index', args: { id: 12 } });
  expect(() => parseCommand('noindex')).toThrow('usage: noindex <id>');
  expect(parseCommand('admin noindex-pass')).toEqual({ op: 'noindexpass', args: {} });
  expect(parseCommand('admin noindex-pass yes')).toEqual({ op: 'noindexpass', args: { yes: true } });
  expect(() => parseCommand('admin other')).toThrow('usage: admin noindex-pass [yes]');
  expect(cliRequest(['noindex', '5']).cmd).toEqual({ op: 'noindex', args: { id: 5 } });
  expect(cliRequest(['admin', 'noindex-pass']).cmd).toEqual({ op: 'noindexpass', args: {} });
  expect(cliRequest(['admin', 'noindex-pass', '--dry-run']).cmd).toEqual({ op: 'noindexpass', args: {} });
  expect(cliRequest(['admin', 'noindex-pass', '--yes']).cmd).toEqual({ op: 'noindexpass', args: { yes: true } });
  expect(() => cliRequest(['search', 'x', '--yes'])).toThrow('--yes is for the admin passes');
  expect(cliText('noindex', { id: 5, noindex: 'manual', chunks_deleted: 3 })).toBe('item 5 is out of the index: 3 vector rows deleted');
  expect(cliText('noindexpass', { applied: false, requests: 2, ignore: 3, unclear: 1, decide_usd: 0.002, chunks: 9, summaries: 4, tags: 4, categories: 5 }))
    .toBe('noindex pass (dry run): requests 2, junk (ignore) 3, unclear to decide 1 (~0.0020 USD), vector rows 9, AI summaries 4, AI tag lists 4, model categories 5\nto apply: mmx admin noindex-pass --yes');
});

// ---- the one-time pass ----

test('done when: the one-time pass shows the counts first, applies in batches, keeps people\'s picks and the text, and is idempotent', async () => {
  const { store: s, api } = await apiSetup();
  const ig: number[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await add(s, 'ig' + i, `old junk number ${i} words`, { route: 'content' } as any);
    ig.push(r.id!);
    await s.db.query(`update items set route='ignore' where id=$1`, [r.id!]);
    await s.vectors.putChunks(r.id!, MODEL, 'h', [{ ord: 0, text: 'x', vector: vec(0.2) }, { ord: 1, text: 'y', vector: vec(0.3) }]);
    await s.items.mergeExtra(r.id!, { enrich: { summarize: { title: 'T', summary: 'AI words', tags: ['a'] }, categorize: { category: 'ai', list: [{ category: 'ai', weight: 1 }] } } });
  }
  // a person's own summary and tags, and a person's category pick, stay
  await s.items.mergeExtra(ig[2], { enrich: { summarize: { title: 'Mine', summary: 'my words', tags: ['mine'], by_person: 'owner' }, categorize: { category: 'home', list: [{ category: 'home', weight: 1 }], by_person: 'owner' } } });
  const keep = await add(s, 'keep', 'a real document that stays', { route: 'content' } as any);
  await s.vectors.putChunks(keep.id!, MODEL, 'h', [{ ord: 0, text: 'k', vector: vec(0.7) }]);
  const dry = await api.call(admin, 'noindexpass', {});
  expect(dry).toEqual({ ok: true, data: { applied: false, requests: 0, ignore: 3, unclear: 0, decide_usd: 0, chunks: 6, summaries: 2, tags: 2, categories: 2, apply: 'mmx admin noindex-pass --yes' } });
  expect((await s.items.internal(ig[0]))!.noindex).toBeNull();               // a dry run changes nothing
  expect(await chunkRows(s, ig[0])).toBe(2);
  const logs: string[] = [];
  (api as any).d.log = (m: string) => logs.push(m);
  const done = await api.call(admin, 'noindexpass', { yes: true });
  expect(done).toMatchObject({ ok: true, data: { applied: true, ignore: 3, chunks: 6 } });
  expect(logs.some(l => l.startsWith(`noindex-pass by ${admin.name}: {"requests":0,"ignore":3,"unclear":0,"chunks":6`))).toBe(true);
  for (const id of ig) {
    const it = (await s.items.internal(id))!;
    expect(it.noindex).toBe('junk');
    expect(await chunkRows(s, id)).toBe(0);
    expect(it.body).toContain('old junk number');                           // the text stays
    expect((await s.items.originals(admin, id)).length).toBe(1);             // the original stays
  }
  expect(((await s.items.internal(ig[0]))!.extra as any).enrich.summarize).toBeUndefined();
  expect(((await s.items.internal(ig[0]))!.extra as any).enrich.categorize).toBeUndefined();
  expect(((await s.items.internal(ig[2]))!.extra as any).enrich.summarize).toMatchObject({ summary: 'my words', by_person: 'owner' });
  expect(((await s.items.internal(ig[2]))!.extra as any).enrich.categorize).toMatchObject({ category: 'home', by_person: 'owner' });
  expect(await chunkRows(s, keep.id!)).toBe(1);
  expect((await s.items.internal(keep.id!))!.noindex).toBeNull();
  // again: nothing left to do
  expect(await api.call(admin, 'noindexpass', {})).toMatchObject({ data: { ignore: 0, chunks: 0, summaries: 0, tags: 0, categories: 0 } });
  // batches: a batch of one walks every item
  for (let i = 0; i < 3; i++) await s.db.query(`update items set noindex=null where id=$1`, [ig[i]]);
  expect((await s.items.noindexPass({ apply: true, batch: 1 })).ignore).toBe(3);
  expect((await s.items.noindexPass({ apply: false })).ignore).toBe(0);
  // a dry run is not audited, a run is
  const acts = (await s.db.query<{ op: string }>(`select op from audit where op='noindexpass'`)).rows;
  expect(acts.length).toBe(1);
  await s.close();
});

// ---- D68: what triage cannot place goes to the research planner ----

const mail: SourcePolicy = { name: 'mail', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false };
async function decideSetup(o: { limit?: number } = {}) {
  const s = await db.open();
  await s.sources.ensure({ name: 'note', connector: 'note', settings: {}, owner: 'owner', visibility: 'private', external_models: true, accepts_research: true, enrichers: null, priority: 0 });
  await s.sources.ensure({ name: 'mail', connector: 'mail', settings: {}, owner: 'owner', visibility: 'private', external_models: true, accepts_research: false, enrichers: null, priority: 0 });
  const t = new Loop();
  const lim = { usd: o.limit ?? 1 };
  const w = new Worker(s, new Budget(s, () => lim.usd), t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} },
    [...enrichSteps(ENRICH), ...researchSteps(RS)]);
  return { s, t, w, lim };
}
const decided = async (s: Store, id: number) => ((await s.items.internal(id))!.extra as any).decided;

test('D68: an owner note triage is unsure of (0.58) goes to the planner: a request, the request flag and one standard run', async () => {
  const { s, t, w } = await decideSetup();
  const r = await add(s, 'o1', 'Orca the new terminal thing');
  await pass(s, w, t, 'note', { p: 0.58, decide: '{"as":"request","why":"a name to look up"}', stop: ['research'] });
  const it = (await s.items.internal(r.id!))!;
  expect(it.route).toBeNull();                                              // never unclear
  expect(it.noindex).toBe('request');
  // a request as M39 keeps them: the marker, archived, in research-runs; a failed run can be retried
  expect(it.research_marker).toBe(true);
  expect(it.archived_at).not.toBeNull();
  expect((await s.requests.active('owner')).map(x => x.id)).toEqual([r.id!]);
  await s.items.mergeExtra(r.id!, { research: { ...(it.extra as any).research, state: 'failed' } });
  expect(await s.requests.retry(r.id!)).toBe(true);
  expect(await decided(s, r.id!)).toMatchObject({ as: 'request', model: DEFAULT_DEPTHS.standard.planModel, instruction: 'research-decide@1' });
  expect((it.extra as any).research).toMatchObject({ state: 'running', depth: 'standard', how: 'decided' });   // sent, its answer held back here
  expect(t.sent.filter(m => m.body.step === 'research').length).toBe(1);   // one run sent
  expect(await stepsOf(s, r.id!)).not.toContain('enrich');
  const usage = (await s.db.query<{ purpose: string; model: string }>(`select purpose, model from usage where item_id=$1 order by id`, [r.id!])).rows;
  expect(usage.map(u => u.purpose)).toEqual(['triage', 'research-decide']);
  await s.close();
});

test('D68: a mail triage is unsure of goes to the planner; a document is content, enriched; junk is flagged', async () => {
  const { s, t, w } = await decideSetup();
  const m = await ingest(s, { kind: 'mail', source: 'mail', sourceKey: 'm1', title: 'Re: the thing', text: 'as said before, the thing', original: enc('m1') }, mail, opts);
  await pass(s, w, t, 'note', { p: 0.58, decide: '```json\n{"as":"document","why":"a message with content"}\n```' });
  expect((await s.items.internal(m.id!))!).toMatchObject({ route: 'content', noindex: null });
  expect(await decided(s, m.id!)).toMatchObject({ as: 'document' });
  expect(await chunkRows(s, m.id!)).toBe(3);                               // enriched as a document: its body chunk and (M44) its two digests
  const j = await add(s, 'j1', 'asdf qwer zxcv');
  await pass(s, w, t, 'note', { p: 0.4, decide: '{"as":"junk","why":"keyboard mash"}' });
  expect((await s.items.internal(j.id!))!).toMatchObject({ route: 'ignore', noindex: 'junk' });
  expect(await chunkRows(s, j.id!)).toBe(0);
  // a request where research is not allowed (mail does not accept research): a document with the suggestion
  const q = await ingest(s, { kind: 'mail', source: 'mail', sourceKey: 'm2', title: 'Orca?', text: 'Orca terminal?', original: enc('m2') }, mail, opts);
  await pass(s, w, t, 'note', { p: 0.5, decide: '{"as":"request","why":"x"}' });
  expect((await s.items.internal(q.id!))!).toMatchObject({ route: 'content', noindex: null });
  expect(((await s.items.internal(q.id!))!.extra as any).research).toMatchObject({ state: 'suggested' });
  expect(await stepsOf(s, q.id!)).not.toContain('research');
  await s.close();
});

test('D68: a broken answer is content with no run; a source switched off after arrival sends no decide call', async () => {
  const { s, t, w } = await decideSetup();
  const b = await add(s, 'b1', 'hmm about that one thing');
  await pass(s, w, t, 'note', { p: 0.5, decide: 'I think it is probably a document' });
  expect((await s.items.internal(b.id!))!).toMatchObject({ route: 'content', noindex: null });
  expect(await decided(s, b.id!)).toMatchObject({ as: 'document', fallback: 'answer not understood' });
  expect(await stepsOf(s, b.id!)).not.toContain('research');
  expect((await s.jobs.ofItem(b.id!)).filter(j => j.step === 'decide').map(j => j.state)).toEqual(['done']);   // no retry loop
  // switched off between triage and decide
  const o = await add(s, 'b2', 'another unsure few words');
  await pass(s, w, t, 'note', { p: 0.5, stop: ['decide'] });
  await s.sources.update('note', { external_models: false });
  t.sent.length = 0;
  await s.db.query(`update jobs set state='ready', lease_until=null where item_id=$1 and step='decide'`, [o.id!]);
  await w.tick(); await Bun.sleep(10);
  expect(t.sent.filter(m => m.body.step === 'decide')).toEqual([]);
  expect((await s.items.internal(o.id!))!.route).toBe('content');
  await s.close();
});

test('D68, D74: a request found on a short day waits for the daily limit in numbers (no estimate); a raise lets it go', async () => {
  // the day's limit covers triage and decide but not the standard ceiling
  const { s, t, w, lim } = await decideSetup({ limit: 0.05 });
  const r = await add(s, 'sd', 'Orca the new terminal thing');
  await pass(s, w, t, 'note', { p: 0.5, decide: '{"as":"request","why":"x"}', stop: ['research'] });
  const it = (await s.items.internal(r.id!))!;
  expect(it.noindex).toBe('request');
  expect((it.extra as any).research).toMatchObject({ how: 'decided', depth: 'standard' });
  expect((it.extra as any).research.state).not.toBe('waiting');              // not held behind an estimate
  expect((it.extra as any).research.estimate).toBeUndefined();
  expect(await estimateRows(s)).toBe(0);                                    // no estimate row
  const job = (await s.jobs.ofItem(r.id!)).find(j => j.step === 'research')!;
  expect(job).toMatchObject({ state: 'waiting', wait_reason: 'daily_limit' });
  expect(job.error).toStartWith('Daily limit: spent $');                    // Budget.limitText, in numbers
  expect(job.error).toContain('Raise the limit in Settings or retry tomorrow.');
  expect(t.sent.filter(m => m.body.step === 'research')).toEqual([]);
  // the feed strip shows why
  expect((await s.requests.active('owner')).find(x => x.id === r.id!)?.limit_wait).toBe(job.error);
  // raising the limit releases it at once
  lim.usd = 5;
  await w.limitRaised();
  await w.tick(); await Bun.sleep(5);
  expect(t.sent.filter(m => m.body.step === 'research')).toHaveLength(1);
  await s.close();
});

// ---- with M39: a request is not a document ----

test('done when: a research request has no chunks rows: flagged request at ingest, researched, never enriched', async () => {
  const s = await db.open();
  const t = new Loop(); const w = worker(s, t);
  const r = await add(s, 'req1', 'research: terminal emulators in 2026', { researchMarker: true });
  const it = (await s.items.internal(r.id!))!;
  expect(it.noindex).toBe('request');
  expect(it.archived_at).not.toBeNull();
  await pass(s, w, t, 'note', { stop: ['research'] });
  expect(t.sent.map(m => m.body.step)).toEqual(['research']);
  expect(await stepsOf(s, r.id!)).not.toContain('enrich');
  expect(await chunkRows(s, r.id!)).toBe(0);
  // a page with a marker is a document being researched, not a request
  const pg = await ingest(s, { kind: 'page', source: 'note', sourceKey: 'pg1', title: 'research: this page', text: 'a page about widgets', url: 'https://example.org/w', researchMarker: true, original: enc('pg1') }, note, opts);
  expect((await s.items.internal(pg.id!))!.noindex).toBeNull();
  await s.close();
});

test('M39 archiveStored flags stored requests and deletes their vectors; a joined conversation clears the flag; the pass counts requests', async () => {
  const s = await db.open();
  // a request stored before M39/M43: live, embedded, summarized
  const old = await s.items.store({ kind: 'note', source: 'note', sourceKey: 'old-req', contentHash: 'oh', title: 'research: widgets', body: 'research: widgets',
    owner: 'owner', visibility: 'private', trust: 'trusted', researchMarker: true, original: { bytes: enc('o'), truncated: false } });
  await s.vectors.putChunks(old.id, MODEL, 'h', [{ ord: 0, text: 'w', vector: vec(0.5) }]);
  await s.items.mergeExtra(old.id, { enrich: { summarize: { title: 'T', summary: 'S', tags: ['x'] } } });
  expect(await s.items.noindexPass({ apply: false })).toMatchObject({ requests: 1, chunks: 1, summaries: 1 });
  expect(await s.requests.archiveStored()).toBe(1);
  const it = (await s.items.internal(old.id))!;
  expect(it).toMatchObject({ noindex: 'request' });
  expect(it.archived_at).not.toBeNull();
  expect(await chunkRows(s, old.id)).toBe(0);
  expect(await s.requests.archiveStored()).toBe(0);                          // idempotent
  expect(await s.items.noindexPass({ apply: false })).toMatchObject({ requests: 0, chunks: 0 });
  // a short request joined by a follow-up is a conversation: a document again
  await s.items.clearResearchMarker(old.id);
  expect((await s.items.internal(old.id))!).toMatchObject({ noindex: null, research_marker: false, archived_at: null });
  await s.close();
});

test('golden search unchanged: on a base with no flags the new filter changes no hit, score or order', async () => {
  const s = await db.open();
  const texts = ['stalwart mail server setup', 'green tea keeps well in tins', 'mail filters and sieve rules', 'tea ceremony history', 'server backups nightly'];
  for (const [i, t] of texts.entries()) {
    const r = await add(s, 'g' + i, t, { route: 'content' } as any);
    await s.vectors.putChunks(r.id!, MODEL, 'h', [{ ord: 0, text: t, vector: vec(i / 5) }]);
  }
  const embed = async () => ({ model: MODEL, vector: vec(0.3) });
  for (const q of ['mail', 'tea', 'server', 'sieve rules']) {
    const a = await searchWithReason(s, admin, q, { limit: 10, ignoreVotes: true }, embed as any);
    const b = await searchWithReason(s, admin, q, { limit: 10, ignoreVotes: true, includeNoindex: true }, embed as any);
    expect(a.hits.map(h => [h.id, h.score])).toEqual(b.hits.map(h => [h.id, h.score]));
    expect(a.hits.length).toBeGreaterThan(0);
  }
  await s.close();
});

test('D68: a failed decide call is content with no run and no retry', async () => {
  const { s, t, w } = await decideSetup();
  const r = await add(s, 'fd', 'some unsure few words');
  await pass(s, w, t, 'note', { p: 0.5, stop: ['decide'] });
  const m = t.sent.find(x => x.body.step === 'decide')!;
  expect(m).toBeDefined();
  await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: false, error: 'model timeout' }));
  expect((await s.items.internal(r.id!))!).toMatchObject({ route: 'content', noindex: null });
  expect((await s.jobs.ofItem(r.id!)).filter(j => j.step === 'decide').map(j => j.state)).toEqual(['failed']);   // parked at once (final): no retry; the parked hook made it content
  expect(await stepsOf(s, r.id!)).not.toContain('research');
  t.sent.length = 0;
  await w.tick(); await Bun.sleep(10);
  expect(t.sent.filter(x => x.body.step === 'decide')).toEqual([]);   // not sent again
  await s.close();
});

test('the gate: every step that indexes or enriches is marked; research, fetch and the free step are not', async () => {
  const { categorizeStep } = await import('./recategorize');
  const { ideaSteps, runSettings } = await import('./idea-run');
  const { rewriteStep } = await import('./rewrite');
  const { fetchStep, refetchStep } = await import('../connectors/link');
  const { extractStep } = await import('../connectors/extract');
  const steps = [...enrichSteps(ENRICH), ...researchSteps(RS), categorizeStep({ executor: '#t', model: 'm', maxModelChars: 8000, pack: 1 }),
    ...ideaSteps({ executor: '#e', settings: runSettings({ ideaTopicModel: 'm', ideaJoinModel: 'm', ideaRunMaxDocs: 10, maxModelChars: 8000, ideaOwnNotes: [], ideaExclude: [], ideaJoinTimeoutMs: 1000 }) }),
    rewriteStep({ executor: '#e', model: 'm' }), fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 }), refetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 }), extractStep({ enrichExecutor: '#e', model: 'm' })];
  const marked = Object.fromEntries(steps.map(x => [x.name, Boolean(x.indexes)]));
  expect(marked).toEqual({ free: false, enrich: true, link: true, triage: true, research: false, decide: true, digest: true, categorize: true,
    'idea-topics': true, 'idea-check': true, rewrite: true, fetch: false, refetch: false, extract: true });
});

test('category counts for suggestions leave out what is not indexed', async () => {
  const s = await db.open();
  for (const [k, flag] of [['a', null], ['b', 'manual']] as const) {
    const r = await add(s, 'cc' + k, `category count item ${k}`, { route: 'content' } as any);
    await s.items.mergeExtra(r.id!, { enrich: { categorize: { category: 'ai', list: [{ category: 'ai', weight: 1 }] } } });
    if (flag) await s.items.setNoindex(r.id!, flag, 'owner');
  }
  await s.db.query(`update items set extra = jsonb_set(extra, '{enrich,categorize,list}', '[{"category":"ai","weight":1}]')`);
  expect((await s.categories.mainCategoryCounts()).find(x => x.name === 'ai')?.n).toBe(1);
  await s.close();
});

// ---- CTO delta: undo a decided request; stored Unclear goes to decide ----

const apiOn = (s: Store) => new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, [noteConnector]), budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20, wake: () => {} });

test('index on a DECIDED request turns it back into a document; its run stops when nothing was paid yet', async () => {
  const { s, t, w } = await decideSetup({ limit: 0.05 });   // the run waits for the limit: unpaid
  const r = await add(s, 'ud', 'Orca the new terminal thing');
  await pass(s, w, t, 'note', { p: 0.5, decide: '{"as":"request","why":"x"}' });
  expect((await s.items.internal(r.id!))!.noindex).toBe('request');
  const res = await apiOn(s).call(admin, 'index', { id: r.id! });
  expect(res).toMatchObject({ ok: true, data: { noindex: null, was: 'decided request', run: 'stopped' } });
  const it = (await s.items.internal(r.id!))!;
  expect(it).toMatchObject({ noindex: null, research_marker: false, archived_at: null, route: 'content' });
  expect((it.extra as any).research).toMatchObject({ state: 'stopped' });
  expect((it.extra as any).decided).toMatchObject({ as: 'request', undone_by: admin.name });
  const jobs = await s.jobs.ofItem(r.id!);
  expect(jobs.find(j => j.step === 'research')).toMatchObject({ state: 'dropped' });
  expect(jobs.find(j => j.step === 'enrich')).toMatchObject({ state: 'ready' });   // enrich queued, no estimate
  expect((await s.requests.active('owner')).map(x => x.id)).not.toContain(r.id!);
  await s.close();
});

test('index on a decided request whose run was already sent keeps the run (its report stays a normal report)', async () => {
  const { s, t, w } = await decideSetup();
  const r = await add(s, 'uk', 'Orca the new terminal thing');
  await pass(s, w, t, 'note', { p: 0.58, decide: '{"as":"request","why":"x"}', stop: ['research'] });
  expect(t.sent.filter(m => m.body.step === 'research').length).toBe(1);
  const res = await apiOn(s).call(admin, 'index', { id: r.id! });
  expect(res).toMatchObject({ ok: true, data: { noindex: null, run: 'kept' } });
  expect((await s.jobs.ofItem(r.id!)).find(j => j.step === 'research')).toMatchObject({ state: 'running' });
  expect((await s.items.internal(r.id!))!).toMatchObject({ noindex: null, research_marker: false });
  await s.close();
});

test('index on a TYPED request stays refused', async () => {
  const { s } = await decideSetup();
  const r = await add(s, 'ty', 'research: terminal emulators', { researchMarker: true });
  expect((await s.items.internal(r.id!))!.noindex).toBe('request');
  expect(await apiOn(s).call(admin, 'index', { id: r.id! })).toMatchObject({ ok: false, error: 'bad-request', message: REQUEST_NOT_DOCUMENT });
  expect((await s.items.internal(r.id!))!).toMatchObject({ noindex: 'request', research_marker: true });
  await s.close();
});

test('done when: an unclear item has no chunks rows: the pass counts stored Unclear, deletes its vectors and sends it to decide', async () => {
  const { s } = await decideSetup();
  const mk = async (k: string, byPerson: boolean) => {
    const r = await add(s, k, `an old unclear item ${k}`);
    await s.items.setRoute(r.id!, 'unclear', { label: 'note', by: byPerson ? 'owner' : 'triage' }, byPerson);
    await s.vectors.putChunks(r.id!, MODEL, 'h', [{ ord: 0, text: k, vector: vec(0.4) }]);
    return r.id!;
  };
  const tri = await mk('u1', false), own = await mk('u2', true);
  const dry = await apiOn(s).call(admin, 'noindexpass', {});
  expect(dry).toMatchObject({ ok: true, data: { applied: false, unclear: 1, decide_usd: ESTIMATE_USD.decide } });
  expect((dry as any).data.chunks).toBeGreaterThanOrEqual(1);
  expect(await chunkRows(s, tri)).toBe(1);                                  // a dry run changes nothing
  const run = await apiOn(s).call(admin, 'noindexpass', { yes: true });
  expect(run).toMatchObject({ ok: true, data: { applied: true, unclear: 1, decide_queued: 1 } });
  expect(await chunkRows(s, tri)).toBe(0);
  expect((await s.items.internal(tri))!).toMatchObject({ route: null, noindex: null });
  expect((await s.jobs.ofItem(tri)).find(j => j.step === 'decide')).toMatchObject({ state: 'ready' });
  // a person's own Unclear stays as it is
  expect((await s.items.internal(own))!.route).toBe('unclear');
  expect((await s.jobs.ofItem(own)).map(j => j.step)).not.toContain('decide');
  expect((await apiOn(s).call(admin, 'noindexpass', {}) as any).data.unclear).toBe(0);   // idempotent
  await s.close();
});

test('M46 extract-pass leaves out what is not indexed', async () => {
  const s = await db.open();
  const mk = async (k: string) => (await s.items.store({ kind: 'page', source: 'note', sourceKey: 'xp-' + k, contentHash: 'xh' + k, title: 'Page ' + k, body: 'a page ' + k,
    url: 'https://example.org/' + k, owner: 'owner', visibility: 'private', trust: 'trusted', route: 'content', original: { bytes: enc(k), truncated: false } })).id;
  const a = await mk('a'), b = await mk('b');
  await s.items.setNoindex(b, 'manual', 'owner');
  const ids = (await s.items.pagesToExtract()).map(r => r.id);
  expect(ids).toContain(a);
  expect(ids).not.toContain(b);
  await s.close();
});
