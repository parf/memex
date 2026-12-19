// The golden sets (H49; M9.1, M10, M18): scored through a fake triage executor (no paid call), recorded,
// within the daily limit, nothing stored on any item, a search set kept as positions only.
import { test, expect, afterAll } from 'bun:test';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { adminPrincipal } from './model';
import { ingest } from '../ingest/ingest';
import { researchSteps, triagePayload } from '../research/steps';
import { itemSet, type TriageDoor } from './golden';
import { parseCommand } from '../bus/commands';
import { cliRequest, format } from '../cli/cli';
import { handleExecutorMessage } from '../bus/executor';
import { loadSettings } from './config';
import { Core, type CoreBus } from '../bus/core';
import { Store as StoreClass, type Store } from '../storage/db';

const db = sharedStore();
afterAll(() => db.close());
const admin = adminPrincipal('owner');
const SET = JSON.parse(readFileSync(join(import.meta.dir, '../../golden/items.json'), 'utf8'));

/** A fake triage executor: the answer for an item is looked up by its title; each call costs `cost` and is recorded. */
function fakeDoor(store: Store, answers: Record<string, { route: string; category: string; sure?: number } | 'fail' | 'fail-paid'>, cost = 0.002) {
  const payloads: any[] = [];
  const door: TriageDoor = {
    triageModel: 'fake/triage', maxModelChars: 20000, unclearBelow: 0.6,
    async call(payload) {
      payloads.push(payload);
      const title = /\nTitle: (.*)\n/.exec(payload.text)?.[1] ?? '';
      const a = answers[title] ?? { route: 'note', category: 'other' };
      if (a === 'fail') throw new Error('executor down');
      if (a === 'fail-paid') { await store.usage.record({ purpose: 'golden-triage', model: 'fake/triage', cost }); throw Object.assign(new Error('answer refused by the model'), { cost }); }
      await store.usage.record({ purpose: 'golden-triage', model: 'fake/triage', cost });
      return { result: { route: a.route, category: a.category, scores: { route: { [a.route]: a.sure ?? 0.9 }, category: null }, model: 'fake/triage' }, cost };
    },
  };
  return { door, payloads };
}

async function setup(o: { limit?: number; answers?: Record<string, any>; cost?: number; embed?: boolean } = {}) {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const { door, payloads } = fakeDoor(store, o.answers ?? {}, o.cost);
  let limit = o.limit ?? 1;
  const embedQuery = o.embed ? async (q: string, principal?: string) => {
    await store.usage.record({ purpose: 'embed-query', model: 'fake/embed', cost: 0.0001, principal: principal ?? null });
    return { model: 'fake/embed', vector: [1, 0, 0] };
  } : undefined;
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => limit), maxOriginalBytes: 1 << 20,
    goldenTriage: door, embedQuery });
  const call = async (args: Record<string, unknown>) => { const r: any = await api.call(admin, 'golden', args); if (!r.ok) throw new Error(`${r.error}: ${r.message}`); return r.data; };
  const fail = async (args: Record<string, unknown>) => { const r: any = await api.call(admin, 'golden', args); expect(r.ok).toBe(false); return r.message as string; };
  const counts = async () => Object.fromEntries(await Promise.all(['items', 'jobs', 'originals', 'estimates'].map(async t =>
    [t, Number((await store.db.query<{ n: number }>(`select count(*)::int n from ${t}`)).rows[0].n)])));
  return { store, api, call, fail, payloads, counts, setLimit: (x: number) => { limit = x; } };
}

const small = (items: any[]) => ({ name: 'small', items });
const it = (id: string, route: any, category: any, kind = 'note') => ({ id, kind: kind === 'link' ? 'page' : kind, ...(kind === 'link' ? { link: true } : {}), title: `Title ${id}`, text: `text of ${id}`, ...(route !== undefined ? { route } : {}), category });

test('the repository set is valid, made up, and covers every route and every default category', () => {
  const s = itemSet(SET);
  expect(s.items.length).toBeGreaterThanOrEqual(45);
  const routes = new Set(s.items.flatMap(i => [i.route ?? []].flat()));
  for (const r of ['content', 'research-suggested', 'ignore']) expect(routes.has(r)).toBe(true);
  const cats = new Set(s.items.flatMap(i => [i.category!].flat()));
  for (const c of ['ai', 'software', 'business', 'health', 'home', 'science', 'news', 'other']) expect(cats.has(c)).toBe(true);
  expect(s.items.some(i => i.link)).toBe(true);
  // the kinds items are really stored with, so the model sees what triage would send
  for (const i of s.items) expect(['note', 'mail', 'page', 'message']).toContain(i.kind);
  expect(() => itemSet({ name: 'x', items: [{ id: 'a', kind: 'link', title: 't', text: 'u', category: 'ai' }] })).toThrow('kind page');
  // invented content only: example domains, no real hosts
  for (const m of JSON.stringify(SET).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) expect(m[1]).toMatch(/(^|\.)example\.(com|org|net)$/);
});

test('golden sends exactly what triage sends for the same item', async () => {
  const { store } = await setup();
  const id = (await ingest(store, { kind: 'note', source: 'note', sourceKey: 'p1', title: 'Postgres vacuum', text: 'Autovacuum fell behind.', original: new TextEncoder().encode('x') },
    { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 })).id!;
  const item = (await store.items.internal(id))!;
  const s = { triageExecutor: '#t', researchExecutor: '#r', triageModel: 'fake/triage', searchModel: 'x', textModel: 'x', maxModelChars: 20000, maxOriginalBytes: 1e6, refsCap: 3 };
  const triage = researchSteps(s).find(x => x.name === 'triage')!;
  const built = await triage.build!({ store, item, job: { id: 1 } } as any);
  const { loadCategories } = await import('./categories');
  expect(triagePayload({ kind: item.kind, author: item.author, title: item.title, body: item.body }, s, await loadCategories(store))).toEqual(built as any);
});

test('without go: the calls and the estimate, no call made and nothing recorded', async () => {
  const x = await setup();
  const r = await x.call({ action: 'run', kind: 'items', set: SET });
  expect(r).toMatchObject({ go: false, kind: 'items', set: 'triage-items-v1', calls: SET.items.length });
  expect(r.estimate_usd).toBeCloseTo(SET.items.length * 0.002, 6);
  expect(x.payloads).toHaveLength(0);
  expect((await x.call({ action: 'history' })).runs).toHaveLength(0);
});

test('an items run: route and category scored apart, misses with expected, actual and label; nothing stored on any item', async () => {
  const x = await setup({ answers: {
    'Title a': { route: 'note', category: 'software' },          // right
    'Title b': { route: 'research', category: 'news' },          // route wrong (research-suggested), category wrong
    'Title c': { route: 'note', category: 'health', sure: 0.3 }, // unsure: unclear, a route miss
    'Title d': { route: 'junk', category: 'ai' },                // link: category only
    'Title e': { route: 'note', category: 'other' },             // category 'gardening' is not installed
  } });
  const before = await x.counts();
  const set = small([it('a', 'content', 'software'), it('b', 'content', ['business', 'other']), it('c', 'content', 'health'), it('d', undefined, ['ai', 'software'], 'link'), it('e', 'content', 'gardening')]);
  const started = await x.call({ action: 'run', kind: 'items', set, go: true });
  expect(started).toMatchObject({ go: true, state: 'running' });
  await x.api.goldenRun;
  const [run] = (await x.call({ action: 'history' })).runs;
  expect(run).toMatchObject({ id: started.run, kind: 'items', set_name: 'small', cases: 5, state: 'complete', model: 'fake/triage', instruction: 'triage@2' });
  expect(run.scores.route).toMatchObject({ cases: 4, correct: 0.5, unclear: 1, threshold: 'no threshold agreed' });
  expect(run.scores.route.note).toContain('1 link items are scored for category only');
  expect(run.scores.category).toMatchObject({ cases: 4, correct: 0.75 });
  expect(run.scores.category.left_out).toContain('gardening');
  expect(run.misses).toEqual(expect.arrayContaining([
    { id: 'b', score: 'route', expected: ['content'], actual: 'research-suggested', label: 'research' },
    { id: 'c', score: 'route', expected: ['content'], actual: 'unclear', label: 'note' },
    { id: 'b', score: 'category', expected: ['business', 'other'], actual: 'news' },
  ]));
  expect(run.cost_usd).toBeCloseTo(0.01, 6);
  expect(await x.counts()).toEqual(before);                        // no item, job, original or estimate
  expect(format('golden', { runs: [run] })).toContain('route 50.0% of 4 cases (1 misses were unclear');
});

test('the daily limit reached mid-run: the run stops, incomplete, with its partial result; the next run may start', async () => {
  const x = await setup({ limit: 0.005 });
  const set = small(['a', 'b', 'c', 'd', 'e', 'f'].map(i => it(i, 'content', 'other')));
  const r = await x.call({ action: 'run', kind: 'items', set, go: true });
  await x.api.goldenRun;
  const run = (await x.call({ action: 'history' })).runs[0];
  expect(run).toMatchObject({ id: r.run, state: 'incomplete', note: 'the daily limit is reached' });
  expect(x.payloads.length).toBeLessThan(6);
  expect(run.scores.route.cases).toBe(x.payloads.length);
  expect(format('golden', { runs: [run] })).not.toMatch(/: (pass|fail)/);
  x.setLimit(1);
  await x.call({ action: 'run', kind: 'items', set, go: true });
  await x.api.goldenRun;
  expect((await x.call({ action: 'history' })).runs[0].state).toBe('complete');
});

test('a failed call is an error, not a miss: the run ends incomplete and names it', async () => {
  const x = await setup({ answers: { 'Title b': 'fail' } });
  await x.call({ action: 'run', kind: 'items', set: small([it('a', 'content', 'other'), it('b', 'content', 'other'), it('c', 'content', 'other')]), go: true });
  await x.api.goldenRun;
  const run = (await x.call({ action: 'history' })).runs[0];
  expect(run.state).toBe('incomplete');
  expect(run.note).toContain('a triage call failed (item b)');
  expect(run.misses).toEqual([]);
});

test('one golden run at a time; a run left going by a stop is marked interrupted at start and keeps its partial result', async () => {
  const x = await setup();
  const going = await x.store.golden.start({ kind: 'items', setName: 's', setHash: 'h', cases: 3, model: 'm', instruction: 'triage@2', weights: null, by: 'owner' });
  await x.store.golden.progress(going, { route: { cases: 1 } }, [], 0.002);
  expect(await x.fail({ action: 'run', kind: 'items', set: small([it('a', 'content', 'other')]), go: true })).toContain(`golden run ${going} is going`);
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, bus, () => {}, x.store);
  const run = (await x.store.golden.get(going))!;
  expect(run).toMatchObject({ state: 'interrupted', scores: { route: { cases: 1 } }, cost_usd: 0.002 });
  expect(await x.store.golden.running()).toBeNull();
  await core.close();
});

test('a search run: scores and pass or fail against Q103, misses as positions; the queries and expected keys are kept nowhere', async () => {
  const x = await setup({ embed: true });
  const enc = (s: string) => new TextEncoder().encode(s);
  for (const [k, t] of [['secret-page-one', 'oolong tea brewing guide'], ['secret-page-two', 'sencha harvest notes']] as const)
    await ingest(x.store, { kind: 'note', source: 'note', sourceKey: k, title: t, text: t, original: enc(t) }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 });
  const set = { name: 'owner-queries', queries: [{ q: 'oolong brewing', expect: ['secret-page-one'] }, { q: 'unfindable zebra words', expect: ['secret-page-two'] }] };
  expect(await x.call({ action: 'run', kind: 'search', set })).toMatchObject({ go: false, calls: 2 });
  const run = await x.call({ action: 'run', kind: 'search', set, go: true });
  expect(run).toMatchObject({ kind: 'search', state: 'complete', set_name: 'owner-queries', model: 'fake/embed' });
  expect(run.scores).toMatchObject({ queries: 2, recallAt10: 0.5, mrr: 0.5, words_only: [], pass: false, threshold: { recallAt10: 0.9, mrr: 0.75 } });
  expect(run.misses).toEqual([{ position: 2, found: 0, of: 1 }]);
  expect(run.weights).toMatchObject({ rrfK: 60 });
  expect(run.cost_usd).toBeCloseTo(0.0002, 6);
  const kept = JSON.stringify(await x.store.golden.history(5)) + JSON.stringify(await x.store.access.auditLog(50));
  for (const secret of ['oolong brewing', 'unfindable', 'secret-page-one', 'secret-page-two']) expect(kept).not.toContain(secret);
});

test('--per-query returns per-query rank and items above the expected one', async () => {
  const x = await setup({ embed: true });
  const enc = (s: string) => new TextEncoder().encode(s);
  for (const [k, t] of [['pq-one', 'oolong tea brewing guide'], ['pq-two', 'sencha harvest notes']] as const)
    await ingest(x.store, { kind: 'note', source: 'note', sourceKey: k, title: t, text: t, original: enc(t) }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 });
  const set = { name: 'pq-test', queries: [{ q: 'oolong brewing', expect: ['pq-one'] }, { q: 'unfindable zebra words', expect: ['pq-two'] }] };
  const run = await x.call({ action: 'run', kind: 'search', set, go: true, per_query: true });
  expect(run.per_query).toBeArrayOfSize(2);
  expect(run.per_query[0]).toMatchObject({ position: 1, rank: 1 });
  expect(run.per_query[0].above).toBeUndefined();
  const miss = run.per_query[1];
  expect(miss.position).toBe(2);
  expect(miss.rank === null || miss.rank > 1).toBe(true);
  if (miss.rank !== null && miss.rank > 1) {
    expect(miss.above).toBeArrayOfSize(miss.rank - 1);
    for (const a of miss.above) {
      expect(a).toHaveProperty('id');
      expect(a).toHaveProperty('kind');
      expect(a).toHaveProperty('source');
      expect(a).toHaveProperty('created');
    }
  }
  // without --per-query, per_query is absent
  const plain = await x.call({ action: 'run', kind: 'search', set, go: true });
  expect(plain.per_query).toBeUndefined();
});

test('--no-owner-digest records owner_digest: false in golden weights; normal search is unchanged', async () => {
  const x = await setup({ embed: true });
  const enc = (s: string) => new TextEncoder().encode(s);
  for (const [k, t] of [['nod-one', 'oolong tea brewing guide']] as const)
    await ingest(x.store, { kind: 'note', source: 'note', sourceKey: k, title: t, text: t, original: enc(t) }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 });
  const set = { name: 'nod-test', queries: [{ q: 'oolong brewing', expect: ['nod-one'] }] };
  const run = await x.call({ action: 'run', kind: 'search', set, go: true, no_owner_digest: true });
  expect(run.weights).toHaveProperty('owner_digest', false);
  // without the flag, owner_digest is not recorded
  const plain = await x.call({ action: 'run', kind: 'search', set, go: true });
  expect(plain.weights).not.toHaveProperty('owner_digest');
});

test('a search query that ran on words only is named, and such a run shows no pass or fail', async () => {
  const x = await setup();
  const run = await x.call({ action: 'run', kind: 'search', set: { name: 'q', queries: [{ q: 'anything', expect: ['k'] }] }, go: true });
  expect(run.scores).toMatchObject({ words_only: [1], pass: null });
  expect(run.scores.note).toContain('1 of 1 queries ran on words only');
});

test('the words: memex golden over the CLI (reads the file) and the bus (history only)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-'));
  try {
    const f = join(dir, 'my-queries.json');
    writeFileSync(f, JSON.stringify([{ q: 'x', expect: ['k'] }]));
    expect(cliRequest(['golden', 'search', f, '--go']).cmd).toEqual({ op: 'golden', args: { action: 'run', kind: 'search', set: { name: 'my-queries', queries: [{ q: 'x', expect: ['k'] }] }, go: true } });
    expect(cliRequest(['golden', 'search', f, '--go', '--per-query']).cmd.args.per_query).toBe(true);
    expect(cliRequest(['golden', 'search', f, '--go', '--no-owner-digest']).cmd.args.no_owner_digest).toBe(true);
    expect(cliRequest(['golden', 'items', f]).cmd.args.go).toBeUndefined();
    expect(() => cliRequest(['golden', 'items', f, '--per-query'])).toThrow('--per-query is for golden search');
    expect(() => cliRequest(['golden', 'items', f, '--no-owner-digest'])).toThrow('--no-owner-digest is for golden search');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  expect(parseCommand('golden history')).toEqual({ op: 'golden', args: { action: 'history' } });
  expect(parseCommand('golden history search')).toEqual({ op: 'golden', args: { action: 'history', kind: 'search' } });
  expect(() => parseCommand('golden run')).toThrow('usage: golden');
  expect(() => cliRequest(['add', 'x', '--go'])).toThrow('--go is for golden');
  expect(() => cliRequest(['search', 'x', '--per-query'])).toThrow('--per-query is for golden search');
  expect(() => cliRequest(['search', 'x', '--no-owner-digest'])).toThrow('--no-owner-digest is for golden search');
});

test('a golden run named over the bus without its set is told to use the memex command', async () => {
  const x = await setup();
  expect(await x.fail(parseCommand('golden items some.json').args)).toContain('start it with the mmx command');
});

test('the triage executor answers golden_triage from the core only, through the triage call, as golden usage', async () => {
  const doors: any = { decide: async () => ({ answers: { route: { choice: 'note', probabilities: { note: 0.9 } }, category: { choice: 'ai' } }, cost: 0.001, model: 'm', messageId: 'mid' }) };
  const payload = triagePayload({ kind: 'note', title: 't', body: 'b' }, { maxModelChars: 1000, triageModel: 'm' }, { ai: 'AI' });
  const body = JSON.stringify({ golden_triage: true, payload });
  const ok = JSON.parse((await handleExecutorMessage('triage', '#memex@t', doors, { from: '#memex@t', body, message_id: '1' }, 'e'))!);
  expect(ok).toMatchObject({ ok: true, result: { route: 'note', category: 'ai' } });
  expect(ok.usage[0]).toMatchObject({ purpose: 'golden-triage', cost: 0.001, instruction: 'triage@2' });
  expect(await handleExecutorMessage('triage', '#memex@t', doors, { from: '#someone@t', body, message_id: '2' }, 'e')).toBe('error: only #memex sends jobs here');
  expect(JSON.parse((await handleExecutorMessage('enrich', '#memex@t', doors, { from: '#memex@t', body, message_id: '3' }, 'e'))!).ok).toBe(false);
});

test('two calls going at once never pass the daily limit together: room for one call makes exactly one', async () => {
  const x = await setup({ limit: 0.003 });
  await x.call({ action: 'run', kind: 'items', set: small([it('a', 'content', 'other'), it('b', 'content', 'other'), it('c', 'content', 'other')]), go: true });
  await x.api.goldenRun;
  expect(x.payloads).toHaveLength(1);
  const run = (await x.call({ action: 'history' })).runs[0];
  expect(run).toMatchObject({ state: 'incomplete', note: 'the daily limit is reached' });
  expect(Number(run.cost_usd)).toBeLessThanOrEqual(0.003);
});

test('a search run stops at the daily limit: incomplete, scored on the queries that ran, no pass or fail', async () => {
  const x = await setup({ embed: true, limit: 0.00025 });
  const set = { name: 'q', queries: ['a', 'b', 'c', 'd'].map(q => ({ q, expect: ['k'] })) };
  const run = await x.call({ action: 'run', kind: 'search', set, go: true });
  expect(run).toMatchObject({ state: 'incomplete', note: 'the daily limit is reached' });
  expect(run.scores.queries).toBe(2);
  expect(run.scores.words_only).toEqual([]);
  expect(run.scores.pass).toBeNull();
});

test('end to end: the CLI body through the core to the triage executor (fake model doors), recorded as golden usage, nothing stored', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const doors: any = { decide: async (model: string) => ({ answers: { route: { choice: 'note', probabilities: { note: 0.95 } }, category: { choice: 'software' } }, cost: 0.0015, model, messageId: 'd' }) };
  const bus: CoreBus = {
    send: async () => 'x',
    call: async (to, body) => {
      if (to !== S.triage) throw new Error(`no agent ${to}`);
      return { body: (await handleExecutorMessage('triage', S.core, doors, { from: S.core, body, message_id: 'g' }, S.embedModel))!, messageId: 'g' };
    },
    bigfileGet: async () => new Uint8Array(),
  };
  const store = await db.open();
  const core = await Core.open(S, bus, () => {}, store);
  try {
    const before = Number((await store.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n);
    const set = small([it('a', 'content', 'software'), it('b', 'ignore', 'other')]);
    // what bin/memex-cli.ts sends for `memex golden items <file> --go`
    const { cmd } = { cmd: { op: 'golden', args: { action: 'run', kind: 'items', set, go: true } } };
    const started = JSON.parse((await core.command({ from: 'owner', body: JSON.stringify({ op: cmd.op, ...cmd.args }), message_id: 'c1' }))!);
    expect(started).toMatchObject({ go: true, state: 'running', calls: 2 });
    await core.api.goldenRun;
    const run = (await store.golden.get(started.run))!;
    expect(run).toMatchObject({ state: 'complete', model: S.triageModel, scores: { route: { cases: 2, correct: 0.5 }, category: { cases: 2, correct: 0.5 } } });
    expect(Number(run.cost_usd)).toBeCloseTo(0.003, 6);
    const usage = (await store.db.query<any>(`select purpose, item_id, cost_usd::float c from usage where purpose = 'golden-triage'`)).rows;
    expect(usage).toHaveLength(2);
    expect(usage.every((u: any) => u.item_id === null && u.c === 0.0015)).toBe(true);
    expect(Number((await store.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n)).toBe(before);
  } finally { await core.close(); }
});

test('a failed call that still cost money is counted in the run cost', async () => {
  const x = await setup({ answers: { 'Title b': 'fail-paid' } });
  await x.call({ action: 'run', kind: 'items', set: small([it('a', 'content', 'other'), it('b', 'content', 'other')]), go: true });
  await x.api.goldenRun;
  const run = (await x.call({ action: 'history' })).runs[0];
  expect(run.state).toBe('incomplete');
  expect(run.note).toContain('a triage call failed (item b)');
  expect(Number(run.cost_usd)).toBeCloseTo(0.004, 6);
});

test('the core closed during an items run: no new call, no unhandled rejection; the next start marks it interrupted with its partial result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-stop-'));
  const unhandled: unknown[] = [];
  const onRejection = (e: unknown) => { unhandled.push(e); };
  process.on('unhandledRejection', onRejection);
  try {
    const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
    const doors: any = { decide: async (model: string) => ({ answers: { route: { choice: 'note', probabilities: { note: 0.95 } }, category: { choice: 'other' } }, cost: 0.001, model, messageId: 'd' }) };
    let calls = 0, release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const bus: CoreBus = {
      send: async () => 'x',
      call: async (_to, body) => {
        if (++calls > 2) await gate;   // the first two answer at once, the rest wait for the shutdown
        return { body: (await handleExecutorMessage('triage', S.core, doors, { from: S.core, body, message_id: 'g' + calls }, S.embedModel))!, messageId: 'g' + calls };
      },
      bigfileGet: async () => new Uint8Array(),
    };
    const core = await Core.open(S, bus, () => {}, await StoreClass.open(dir));
    const set = small(['a', 'b', 'c', 'd', 'e', 'f'].map(i => it(i, 'content', 'other')));
    const started = JSON.parse((await core.command({ from: 'owner', body: JSON.stringify({ op: 'golden', action: 'run', kind: 'items', set, go: true }), message_id: 'c1' }))!);
    while (calls < 4) await Bun.sleep(5);           // two answered, two waiting
    await core.close();
    release();
    await core.api.goldenRun;                        // never rejects
    await Bun.sleep(20);
    expect(calls).toBe(4);                           // no new call after the stop
    expect(unhandled).toEqual([]);

    const again = await Core.open(S, bus, () => {}, await StoreClass.open(dir));
    try {
      const run = (await again.store.golden.get(started.run))!;
      expect(run.state).toBe('interrupted');
      expect((run.scores as any).route.cases).toBe(2);
      expect(Number(run.cost_usd)).toBeCloseTo(0.002, 6);
    } finally { await again.close(); }
  } finally {
    process.off('unhandledRejection', onRejection);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test('the core: a golden answer that is not ok but carries usage is recorded, and its cost goes with the error', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = {
    send: async () => 'x',
    call: async () => ({ body: JSON.stringify({ ok: false, error: 'the model answer could not be read', usage: [{ purpose: 'golden-triage', model: 'm', cost: 0.0012 }] }), messageId: 'g' }),
    bigfileGet: async () => new Uint8Array(),
  };
  const store = await db.open();
  const core = await Core.open(S, bus, () => {}, store);
  try {
    const err: any = await core.goldenTriage({}).catch(e => e);
    expect(err.message).toBe('the model answer could not be read');
    expect(err.cost).toBeCloseTo(0.0012, 6);
    expect((await store.db.query<any>(`select cost_usd::float c from usage where purpose = 'golden-triage'`)).rows).toEqual([{ c: 0.0012 }]);
  } finally { await core.close(); }
});

test('two golden starts at the same moment: exactly one starts, and the refused one does not free the running one', async () => {
  for (const second of ['items', 'search'] as const) {
    const x = await setup({ embed: true });
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const door = (x.api as any).d.goldenTriage;
    const call0 = door.call;
    door.call = async (payload: any) => { await gate; return call0(payload); };
    const items = { action: 'run', kind: 'items', set: small([it('a', 'content', 'other')]), go: true };
    const other = second === 'items' ? items : { action: 'run', kind: 'search', set: { name: 'q', queries: [{ q: 'x', expect: ['k'] }] }, go: true };
    const rs: any[] = await Promise.all([x.api.call(admin, 'golden', items), x.api.call(admin, 'golden', other)]);
    expect(rs.filter(r => r.ok)).toHaveLength(1);
    expect(rs.find(r => !r.ok).message).toContain('a golden run is going');
    const run = rs.find(r => r.ok).data.run;
    // the running one still holds the flag: a third start is refused too
    expect(await x.fail(items)).toContain('is going');
    release();
    await x.api.goldenRun;
    const runs = (await x.call({ action: 'history' })).runs;
    expect(runs.map((r: any) => [r.id, r.state])).toEqual([[run, 'complete']]);
  }
});

test('a search query that expects nothing is not scored, makes no call and costs nothing; its position is named', async () => {
  const x = await setup({ embed: true });
  const enc = (s: string) => new TextEncoder().encode(s);
  await ingest(x.store, { kind: 'note', source: 'note', sourceKey: 'k1', title: 'oolong brewing', text: 'oolong brewing', original: enc('o') }, { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 });
  const set = { name: 'mixed', queries: [{ q: 'free one', expect: [] }, { q: 'oolong brewing', expect: ['k1'] }, { q: 'zebra words', expect: ['k2'] }, { q: 'free two', expect: [] }] };
  const dry = await x.call({ action: 'run', kind: 'search', set });
  expect(dry).toMatchObject({ go: false, calls: 2 });
  expect(dry.estimate_usd).toBeCloseTo(0.0002, 6);
  const run = await x.call({ action: 'run', kind: 'search', set, go: true });
  expect(run.scores).toMatchObject({ queries: 2, recallAt10: 0.5, mrr: 0.5, unscored: [1, 4], pass: false });
  expect(run.scores.note).toContain('2 queries expect nothing and are not scored (positions 1, 4)');
  expect(run.misses).toEqual([{ position: 3, found: 0, of: 1 }]);
  expect(run.cost_usd).toBeCloseTo(0.0002, 6);
  expect((await x.call({ action: 'history' })).runs[0].scores.unscored).toEqual([1, 4]);
  expect(format('golden', { runs: [run] })).toContain('positions 1, 4');
});

test('a search set where no query expects anything: no call, no score, no pass or fail', async () => {
  const x = await setup({ embed: true });
  const set = { name: 'empty', queries: [{ q: 'a', expect: [] }, { q: 'b', expect: [] }] };
  expect(await x.call({ action: 'run', kind: 'search', set })).toMatchObject({ calls: 0, estimate_usd: 0 });
  const run = await x.call({ action: 'run', kind: 'search', set, go: true });
  expect(run).toMatchObject({ state: 'complete', scores: { queries: 0, recallAt10: null, mrr: null, unscored: [1, 2], pass: null } });
  expect(Number(run.cost_usd)).toBe(0);
  expect(format('golden', { runs: [run] })).toContain('no verdict');
});
