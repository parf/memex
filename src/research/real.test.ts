// M42 real research (D64): the rules, the run in the executor (fake doors), and the core's side (a real store).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { researchSteps, holdDeepResearch } from './steps';
import { runResearch, runRealResearch, type ResearchDoors, type RealPayload } from './work';
import { hasResearchMarker, researchSubject } from './marker';
import { DEFAULT_DEPTHS, hasDeepMarker, checkPlan, checkGap, scoreSource, pickSources, stripChrome, renumber, usedRefs, terms, coverage, depthOf } from './rules';
import { RESEARCH_PLAN, RESEARCH_SEARCH, RESEARCH_GAP, RESEARCH_WRITE, RESEARCH_PICK } from '../models/instructions';
import { parseCommand } from '../bus/commands';
import { adminPrincipal, type SourcePolicy } from '../core/model';
import type { Store } from '../storage/db';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { loadSettings } from '../core/config';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const TD = { ...DEFAULT_DEPTHS.standard, planModel: 'plan', searchModel: 'sonar', writeModel: 'text', refs: 3, writeReserveUsd: 0.01, ceilingUsd: 0.2 };
const DD = { ...DEFAULT_DEPTHS.deep, planModel: 'deep-plan', searchModel: 'sonar-pro', writeModel: 'deep-text', refs: 3, writeReserveUsd: 0.01, ceilingUsd: 0.5 };
const S = { triageExecutor: '#t', researchExecutor: '#r', triageModel: 'jev', searchModel: 'sonar', textModel: 'text', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 3,
  depths: { standard: TD, deep: DD }, memexMinCoverage: 0.6 };
const instructions = { plan: RESEARCH_PLAN, search: RESEARCH_SEARCH, gap: RESEARCH_GAP, write: RESEARCH_WRITE, pick: RESEARCH_PICK };

// ---- rules ----

test('deep words: "research deep:" and "deep research:" ask for a deep run; "research deep learning" is a topic', () => {
  expect(hasDeepMarker('research deep: orca terminal')).toBe(true);
  expect(hasDeepMarker('Deep research: kTLS')).toBe(true);
  // the deep forms need a colon: a dash is a standard request or none
  expect(hasDeepMarker('Deep research — kTLS')).toBe(false);
  expect(hasResearchMarker('Deep research — kTLS')).toBe(false);
  expect(hasDeepMarker('research deep-learning frameworks')).toBe(false);
  expect(hasResearchMarker('research deep-learning frameworks')).toBe(false);
  expect(hasResearchMarker('research - deep learning')).toBe(true);
  expect(hasDeepMarker('research - deep learning')).toBe(false);
  expect(hasResearchMarker('research deep: orca terminal')).toBe(true);
  expect(researchSubject('research deep: orca terminal')).toBe('orca terminal');
  expect(hasDeepMarker('research: deep learning')).toBe(false);
  expect(hasResearchMarker('research deep learning')).toBe(false);
  expect(hasDeepMarker('note', '> research deep: quoted')).toBe(false);
  // the depth is only what the request recorded, never a title read again
  expect(depthOf({ research: { depth: 'deep' } })).toBe('deep');
  expect(depthOf({})).toBe('standard');
  expect(depthOf({ research: { depth: 'huge' } })).toBe('standard');
});

test('plan and gap answers: checked JSON; a broken plan searches the subject, a broken gap ends the rounds', () => {
  expect(checkPlan('```json\n{"questions":["a"],"queries":["q1","q1","q2","q3","q4","q5"]}\n```', 's', 4)).toMatchObject({ questions: ['a'], queries: ['q1', 'q2', 'q3', 'q4'] });
  expect(checkPlan('no json here', 'orca terminal', 4)).toMatchObject({ queries: ['orca terminal'], fallback: true });
  expect(checkGap('{"missing":["x"],"queries":["g1","g2","g3","g4"]}', 3).queries).toEqual(['g1', 'g2', 'g3']);
  expect(checkGap('garbage', 3).queries).toEqual([]);
});

test('sources: primary, docs and the subject\'s own site first; shops, listicles and social posts last; two per site', () => {
  const t = terms('orca terminal');
  expect(scoreSource('https://orca.dev/docs/intro', 'Orca docs', t)).toBeGreaterThan(scoreSource('https://blog.example.com/x', 'A blog', t));
  expect(scoreSource('https://en.wikipedia.org/wiki/KTLS', 'kTLS', [])).toBeGreaterThan(0);
  expect(scoreSource('https://www.amazon.com/dp/B0', 'Buy', [])).toBeLessThan(0);
  expect(scoreSource('https://x.example.com/top-10-best-terminals', 'Top 10 best terminals', [])).toBeLessThan(0);
  const picked = pickSources([
    { url: 'https://www.amazon.com/dp/B0', title: 'buy', order: 0 },
    { url: 'https://blog.example.com/a', title: 'a', order: 1 },
    { url: 'https://blog.example.com/b', title: 'b', order: 2 },
    { url: 'https://blog.example.com/c', title: 'c', order: 3 },
    { url: 'https://orca.dev/docs', title: 'docs', order: 4 },
    { url: 'https://seen.example.org/p?utm_source=x', title: 'seen', order: 5 },
  ], new Set(['https://seen.example.org/p']), t, 10);
  // a shop page scores below the floor and is never read; the third page of one site waits
  expect(picked.map(p => p.url)).toEqual(['https://orca.dev/docs', 'https://blog.example.com/a', 'https://blog.example.com/b']);
  expect(pickSources([{ url: 'https://pinterest.com/p', title: 'Top 10 best', order: 0 }, { url: 'https://a.example.org/', title: '', order: 1 }], new Set(), [], 1).map(p => p.url))
    .toEqual(['https://a.example.org/']);
});

test('chrome cleaning by code: menus, cookies and repeated short lines go; a table and a price list stay', () => {
  const page = ['Home', 'Menu', 'Products', 'Accept all cookies', '# Orca terminal', 'Orca is a GPU terminal written in Rust.',
    '| Plan | Price |', '| Free | $0 |', 'Pro', '$9.99/month', 'Pro', 'Products', 'Share', '© 2026 Orca Inc.'].join('\n');
  const out = stripChrome(page);
  for (const kept of ['# Orca terminal', 'Orca is a GPU terminal written in Rust.', '| Plan | Price |', '| Free | $0 |', '$9.99/month']) expect(out).toContain(kept);
  for (const gone of ['Home', 'Menu', 'Accept all cookies', 'Share', '© 2026']) expect(out).not.toContain(gone);
  expect(out).not.toMatch(/^Products$/m);   // a short line repeated over the page is chrome
});

test('citations: memex items the report does not cite are dropped and every [n] follows its source', () => {
  expect([...usedRefs('a [1] b [2][4] c [5-6] d [7, 8]')].sort((x, y) => x - y)).toEqual([1, 2, 4, 5, 6, 7, 8]);
  const refs = [{ url: 'https://a/' }, { url: 'memex:item/9' }, { url: 'https://b/' }, { url: 'memex:item/10' }];
  const r = renumber('Fact [1]. Other [3][4]. Range [3-4].', refs, x => x.url.startsWith('memex:'));
  expect(r.refs.map(x => x.url)).toEqual(['https://a/', 'https://b/', 'memex:item/10']);
  expect(r.report).toBe('Fact [1]. Other [2][3]. Range [2][3].');
  expect(coverage(terms('orca terminal'), 'My notes on the Orca terminal')).toBe(1);
  expect(coverage(terms('orca terminal'), 'A review of a cat food')).toBe(0);
});

// ---- the run in the executor ----

function realDoors(o: { plan?: string; gap?: string; costs?: Record<string, number>; failWriter?: boolean } = {}) {
  const calls: { model: string; sys: string; user: string; maxTokens?: number }[] = [];
  const fetched: string[] = [];
  let n = 0;
  const doors: ResearchDoors = {
    async decide(model) { return { answers: {}, cost: 0, model, messageId: 'd' }; },
    async chat(model, sys, user, _t, maxTokens) {
      calls.push({ model, sys, user, maxTokens });
      const kind = sys === RESEARCH_PLAN.text ? 'plan' : sys === RESEARCH_GAP.text ? 'gap' : sys === RESEARCH_SEARCH.text ? 'search' : sys === RESEARCH_PICK.text ? 'pick' : 'write';
      const cost = o.costs?.[kind] ?? 0.01;
      if (kind === 'write' && o.failWriter) throw new Error('model down');
      if (kind === 'plan') return { text: o.plan ?? '{"questions":["what is it"],"outline":["What it is"],"queries":["orca terminal","orca terminal review"]}', citations: [], cost, model, messageId: 'p' };
      if (kind === 'gap') return { text: o.gap ?? '{"missing":[],"queries":[]}', citations: [], cost, model, messageId: 'g' };
      if (kind === 'pick') return { text: '{"urls":[]}', citations: [], cost, model, messageId: 'k' };
      if (kind === 'search') { n++; return { text: 'note', citations: [{ url: `https://s${n}.example.org/a`, title: 'A' }, { url: `https://s${n}.example.org/b`, title: 'B' }], cost, model, messageId: 's' + n }; }
      return { text: '## Summary\nOrca is a terminal [1][2]. My note [4].', citations: [], cost, model, messageId: 'w', finish: 'stop' };
    },
    async fetch(url) {
      fetched.push(url);
      return { page: { url, final_url: url, status: 200, title: 'T ' + url, text: `Orca terminal facts on ${url}. It renders on the GPU.`, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/markdown' }, messageId: 'f' };
    },
  };
  return { doors, calls, fetched };
}

const payload = (over: Partial<RealPayload> = {}): RealPayload => ({
  run: 1, subject: 'orca terminal', body: '', mode: 'topic', depth: 'standard', cfg: TD, budgetUsd: TD.ceilingUsd, timeBudgetMs: 60_000,
  links: [], have: [], known: [], languages: ['en'], instructions, ...over,
});

test('run: plan, searches, sources read, the writer bounded by max_tokens; memex text reaches only the writer', async () => {
  const { doors, calls, fetched } = realDoors();
  const r = await runRealResearch(doors, payload({
    known: [{ id: 41, title: 'My orca notes', text: 'SECRET-KNOWN orca terminal notes' }, { id: 42, title: 'unused', text: 'SECRET-UNUSED orca terminal' }],
    have: [{ url: 'memex:item/7', item_id: 7, title: 'held page', text: 'SECRET-HAVE orca terminal page with enough words to be read as a page.' }],
  }));
  expect(calls.map(c => c.model)).toEqual(['plan', 'sonar', 'sonar', 'text']);   // the cap (3) is full after round 1: no gap check
  for (const c of calls.slice(0, -1)) for (const s of ['SECRET-KNOWN', 'SECRET-UNUSED', 'SECRET-HAVE']) expect(c.user).not.toContain(s);
  const writer = calls[calls.length - 1];
  expect(writer.user).toContain('SECRET-KNOWN');
  expect(writer.user).toContain('SECRET-HAVE');
  expect(writer.user).toContain('Report language: en');
  expect(writer.maxTokens).toBe(TD.writeTokens);
  expect(fetched).toHaveLength(2);
  // [4] was item 41; the unused item 42 is dropped; numbers still point at their sources
  const urls = r.result.citations.map((c: any) => c.url);
  expect(urls).toContain('memex:item/41');
  expect(urls).not.toContain('memex:item/42');
  expect(r.result.report).toContain(`[${urls.indexOf('memex:item/41') + 1}]`);
  expect((r.result as any).instructions.write).toBe('research-write@1');
  expect(r.result.spent_usd).toBeCloseTo(0.04, 6);
});

test('run: the ceiling is kept: searches and the gap check are left out when the rest would not cover the writer', async () => {
  const { doors, calls } = realDoors({ costs: { plan: 0.02, search: 0.05, write: 0.03 } });
  const r = await runRealResearch(doors, payload({ cfg: { ...TD, refs: 10, writeReserveUsd: 0.05, searchUsd: 0.05 }, budgetUsd: 0.13 }));
  // plan 0.02, one search 0.05 (0.07 + the next 0.05 + reserve 0.05 > 0.13), then the writer
  expect(calls.map(c => c.model)).toEqual(['plan', 'sonar', 'text']);
  expect(r.result.notes.join(' ')).toMatch(/left out to stay within|kept for the report/);
  expect(r.result.spent_usd).toBeLessThanOrEqual(0.13);
});

test('run: a failure after paid calls carries their usage, so the core records them', async () => {
  const { doors } = realDoors({ failWriter: true });
  let err: any;
  try { await runRealResearch(doors, payload()); } catch (e) { err = e; }
  expect(err?.message).toBe('model down');
  expect(err.usage.map((u: any) => u.purpose)).toEqual(['research-plan', 'research', 'research', 'fetch', 'fetch', 'fetch']);
});

test('run: an old payload (no depth) still runs the run it was queued for', async () => {
  const { doors, calls } = realDoors();
  const r = await runResearch(doors, { run: 1, subject: 'orca', body: '', mode: 'topic', links: [], have: [], known: [], caps: { refs: 1, chars: 4000 },
    searchModel: 'search-m', textModel: 'text-m', instruction: { name: 'research', version: 2, text: 'r' }, linkInstruction: { name: 'research-link', version: 1, text: 'l' } } as any);
  expect(calls[0].model).toBe('search-m');
  expect(r.result.depth).toBeUndefined();
});

// ---- the core's side ----

class Loop implements JobTransport {
  sent: { topic: string; body: any; to: string }[] = [];
  async send(to: string, topic: string, body: string) { this.sent.push({ to, topic, body: JSON.parse(body) }); return { ok: true }; }
}

async function setup(limit = 5) {
  const s = await db.open();
  const t = new Loop();
  const w = new Worker(s, new Budget(s, () => limit), t, { concurrency: 2, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, researchSteps(S));
  return { s, t, w };
}

async function drive(s: Store, w: Worker, t: Loop, doors: ResearchDoors, seen: any[] = []) {
  for (let i = 0; i < 8; i++) {
    await w.tick();
    await Bun.sleep(10);
    const batch = t.sent.splice(0);
    if (!batch.length) { const r = await s.db.query<{ n: number }>(`select count(*)::int n from jobs where state in ('ready','running')`); if (!r.rows[0].n) break; continue; }
    for (const m of batch) {
      seen.push(m.body);
      const out = await runResearch(doors, m.body.payload);
      await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...out }));
    }
  }
}

test('memex items a model may not read (external models off, held) never reach any model call; related ones reach only the writer', async () => {
  const { s, t, w } = await setup();
  const by = { maxOriginalBytes: 1e6, by: admin };
  const mine = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'mine', title: 'Orca terminal notes', text: 'orca terminal SECRET-MINE notes', original: enc('m') }, note, by);
  await ingest(s, { kind: 'note', source: 'vault', sourceKey: 'v', title: 'Orca terminal vault', text: 'orca terminal SECRET-OFF', original: enc('v') },
    { ...note, name: 'vault', externalModels: false }, by);
  const held = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'held', title: 'Orca terminal held', text: 'orca terminal SECRET-HELD', original: enc('h') }, note, by);
  await s.db.query(`update items set held=true where id=$1`, [held.id]);
  await ingest(s, { kind: 'note', source: 'note', sourceKey: 'cat', title: 'Cat food review', text: 'a review of SECRET-UNRELATED cat food, orca brand', original: enc('c') }, note, by);
  const req = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'req', title: 'research: orca terminal', text: 'research: orca terminal', original: enc('r'), researchMarker: true }, note, by);
  await s.db.query(`delete from jobs where step in ('triage','enrich')`);
  const { doors, calls } = realDoors();
  const sent: any[] = [];
  await drive(s, w, t, doors, sent);
  const all = calls.map(c => c.user).join('\n');
  expect(all).not.toContain('SECRET-OFF');
  expect(all).not.toContain('SECRET-HELD');
  expect(all).not.toContain('SECRET-UNRELATED');   // one of the two words: below the coverage threshold
  expect(sent[0].payload.known.map((k: any) => k.id)).toEqual([mine.id]);
  for (const c of calls.slice(0, -1)) expect(c.user).not.toContain('SECRET-MINE');
  expect(calls[calls.length - 1].user).toContain('SECRET-MINE');
  const run = (await s.runs.ofItem(req.id!))[0];
  const rep = await s.items.internal(run.report_item!);
  expect((rep?.extra as any).research_settings).toEqual({ depth: 'standard', plan_model: 'plan', search_model: 'sonar', write_model: 'text', refs: 3, rounds: TD.rounds, ceiling_usd: 0.2 });
  // part 2: no reference page becomes an item; a reference is its URL, title, read time and passages
  expect((await s.db.query(`select id from items where source='research' and kind='page'`)).rows).toHaveLength(0);
  const cites = (rep?.extra as any).citations as any[];
  const web = cites.filter(c => c.url.startsWith('https://'));
  expect(web.length).toBeGreaterThan(0);
  for (const c of web) expect(c).toMatchObject({ read_at: 'now', item_id: null });
  expect(web[0].passages[0]).toContain('Orca terminal facts');
  expect(cites.find(c => c.url === `memex:item/${mine.id}`)).toMatchObject({ item_id: mine.id, read_at: null });
  expect(run.refs).toEqual([{ item_id: mine.id!, url: `memex:item/${mine.id}` }]);
  await s.close();
});

test('the job reserves what the run may spend; a retry gets only the rest of the ceiling, and ends when the rest cannot pay the writer', async () => {
  const { s, t, w } = await setup();
  const req = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'r2', title: 'research: orca terminal', text: 'research: orca terminal', original: enc('r'), researchMarker: true }, note, { maxOriginalBytes: 1e6, by: admin });
  await s.db.query(`delete from jobs where step in ('triage','enrich')`);
  await w.tick();
  await Bun.sleep(10);
  expect(t.sent).toHaveLength(1);
  const res = (await s.db.query<{ amount_usd: number }>(`select amount_usd from reservations where item_id=$1`, [req.id])).rows;
  expect(Number(res[0].amount_usd)).toBeCloseTo(0.2, 6);
  expect(t.sent[0].body.payload.budgetUsd).toBeCloseTo(0.2, 6);
  // the attempt failed after spending 0.195: the retry has 0.005 left, less than the writer's reserve, so it ends
  const jobId = jobIdOf(t.sent[0].topic)!;
  await w.onResult(jobId, JSON.stringify({ ok: false, error: 'executor lost', usage: [{ purpose: 'research', model: 'sonar', cost: 0.195 }] }));
  t.sent.length = 0;
  await s.db.query(`update jobs set run_after=now() where id=$1`, [jobId]);
  await w.tick();
  await Bun.sleep(10);
  expect(t.sent).toHaveLength(0);
  const job = (await s.jobs.ofItem(req.id!)).find(j => j.step === 'research')!;
  expect((job as any).result?.skipped).toContain("ceiling is spent");
  expect(((await s.items.internal(req.id!))!.extra as any).research.state).toBe('failed');
  expect((await s.runs.ofItem(req.id!))[0].state).toBe('failed');
  await s.close();
});

test('deep: the marker holds the job behind an estimate when above threshold; confirmed, it runs with the deep models', async () => {
  const { s, t, w } = await setup();
  const r = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'd1', title: 'research deep: orca terminal', text: 'research deep: orca terminal', original: enc('d'), researchMarker: true }, note, { maxOriginalBytes: 1e6, by: admin, deepConfirmAboveUsd: 0 });
  expect(r.research).toBe('waiting');
  const it = await s.items.internal(r.id!);
  const est = (it!.extra as any).research.estimate;
  expect((it!.extra as any).research).toMatchObject({ state: 'waiting', depth: 'deep' });
  // its own estimate source: a waiting deep estimate never holds the note source as a backlog
  expect((await s.sources.estimates('waiting')).find(e => e.id === est)).toMatchObject({ source: 'research', items: 1, cost_usd: DEFAULT_DEPTHS.deep.ceilingUsd });
  expect(r.estimate).toBe(est);
  expect(await s.sources.burst('note')).toBe(false);
  await s.db.query(`delete from jobs where step in ('triage','enrich')`);
  await w.tick();
  await Bun.sleep(10);
  expect(t.sent).toHaveLength(0);   // held
  expect(await s.sources.decide(est, true, 'owner')).toBe(1);
  const { doors, calls } = realDoors();
  const sent: any[] = [];
  await drive(s, w, t, doors, sent);
  expect(sent[0].payload).toMatchObject({ depth: 'deep', subject: 'orca terminal', budgetUsd: 0.5 });
  expect(calls[0].model).toBe('deep-plan');
  expect(calls.some(c => c.model === 'sonar-pro')).toBe(true);
  expect(calls[calls.length - 1].model).toBe('deep-text');
  const run = (await s.runs.ofItem(r.id!))[0];
  expect(run.state === 'done' || run.state === 'capped').toBe(true);
  await s.close();
});

test('a second request after a finished run is a new run with the whole ceiling (real defaults)', async () => {
  const s = await db.open();
  const t = new Loop();
  const w = new Worker(s, new Budget(s, () => 5), t, { concurrency: 2, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, researchSteps({ ...S, depths: DEFAULT_DEPTHS }));
  const req = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'again', title: 'research: orca terminal', text: 'research: orca terminal', original: enc('a'), researchMarker: true }, note, { maxOriginalBytes: 1e6, by: admin });
  await s.db.query(`delete from jobs where step in ('triage','enrich')`);
  const { doors } = realDoors({ costs: { plan: 0.002, search: 0.01, gap: 0.002, write: 0.06 } });
  const sent: any[] = [];
  await drive(s, w, t, doors, sent);
  expect((await s.runs.ofItem(req.id!))[0].state === 'done' || (await s.runs.ofItem(req.id!))[0].state === 'capped').toBe(true);
  const { requestResearch } = await import('./steps');
  await requestResearch({ store: s }, req.id!, 'again', 'admin');
  await drive(s, w, t, doors, sent);
  expect(sent).toHaveLength(2);
  expect(sent[1].payload.budgetUsd).toBeCloseTo(DEFAULT_DEPTHS.standard.ceilingUsd, 6);
  expect((await s.runs.ofItem(req.id!))).toHaveLength(2);
  await s.close();
});

test('deep on a stored item: one estimate per item; asking again while it waits gives the same estimate', async () => {
  const s = await db.open();
  const a = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'a', title: 'orca', text: 'orca terminal', original: enc('a') }, note, { maxOriginalBytes: 1e6, by: admin });
  const b = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'b', title: 'ktls', text: 'kernel tls', original: enc('b') }, note, { maxOriginalBytes: 1e6, by: admin });
  const ia = (await s.items.internal(a.id!))!;
  const e1 = await holdDeepResearch(s, ia, 'topic', 'owner', 0.8);
  const e2 = await holdDeepResearch(s, ia, 'topic', 'owner', 0.8);
  const e3 = await holdDeepResearch(s, (await s.items.internal(b.id!))!, 'topic', 'owner', 0.8);
  expect(e2).toBe(e1);
  expect(e3).not.toBe(e1);
  expect((await s.sources.estimates('waiting')).find(e => e.id === e1)).toMatchObject({ items: 1, cost_usd: 0.8 });
  expect((await s.jobs.ofItem(a.id!)).find(j => j.step === 'research')?.state).toBe('held');
  await s.close();
});

test('bus words: research --deep and research deep: ask for a deep run; research deep learning is a topic', () => {
  expect(parseCommand('research --deep 12')).toEqual({ op: 'research', args: { id: 12, deep: true } });
  expect(parseCommand('research deep: orca terminal')).toEqual({ op: 'add', args: { text: 'orca terminal', research: true, deep: true } });
  expect(parseCommand('research deep learning')).toEqual({ op: 'add', args: { text: 'deep learning', research: true } });
  expect(parseCommand('research https://orca.dev --deep')).toEqual({ op: 'research', args: { url: 'https://orca.dev', deep: true } });
});

test('the privacy gate: an item whose source row has external models off, or an untrusted item, never reaches a model', async () => {
  const { s, t, w } = await setup();
  const by = { maxOriginalBytes: 1e6, by: admin };
  // the item was stored while models were allowed; the source row now says no (the owner turned them off later)
  await s.sources.ensure({ name: 'diary', connector: 'note', settings: {}, owner: 'owner', visibility: 'private', external_models: true, accepts_research: false, enrichers: null, priority: 0 });
  const later = await ingest(s, { kind: 'note', source: 'diary', sourceKey: 'd', title: 'Orca terminal diary', text: 'orca terminal SECRET-ROW-OFF', original: enc('d') }, { ...note, name: 'diary' }, by);
  expect(((await s.items.internal(later.id!))!.extra as any).ingest.external_models).toBe(true);
  await s.sources.update('diary', { external_models: false });
  const untrusted = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'u', title: 'Orca terminal forwarded', text: 'orca terminal SECRET-UNTRUSTED', original: enc('u') }, note, by);
  await s.db.query(`update items set trust='untrusted' where id=$1`, [untrusted.id]);
  const ok = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'ok', title: 'Orca terminal mine', text: 'orca terminal SECRET-OK', original: enc('o') }, note, by);
  // all three as related rows of the request (fake vectors) and as keyword hits: only the readable one passes
  const req = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'gate', title: 'research: orca terminal', text: 'research: orca terminal', original: enc('r'), researchMarker: true }, note, by);
  for (const id of [later.id, untrusted.id, ok.id]) await s.db.query(`insert into related(item_id,other_id,score,how) values($1,$2,0.9,'vector')`, [req.id, id]);
  await s.db.query(`delete from jobs where step in ('triage','enrich')`);
  const { doors, calls } = realDoors();
  const sent: any[] = [];
  await drive(s, w, t, doors, sent);
  const all = calls.map(c => c.user).join('\n');
  expect(all).not.toContain('SECRET-ROW-OFF');
  expect(all).not.toContain('SECRET-UNTRUSTED');
  expect(sent[0].payload.known.map((k: any) => k.id)).toEqual([ok.id]);
  await s.close();
});

test('memex sources: a related row counts whatever its words; a keyword hit only with enough of the question\'s words', async () => {
  const { s, t, w } = await setup();
  const by = { maxOriginalBytes: 1e6, by: admin };
  // related by vector, sharing no word with the question
  const rel = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'rel', title: 'GPU text rendering', text: 'SECRET-RELATED glyph atlas notes', original: enc('a') }, note, by);
  // a keyword hit with one of the two words (orca): below 0.6
  await ingest(s, { kind: 'note', source: 'note', sourceKey: 'half', title: 'Orca whales', text: 'SECRET-HALF orca whales migrate', original: enc('b') }, note, by);
  // a keyword hit with both words: kept
  const full = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'full', title: 'Orca terminal setup', text: 'SECRET-FULL orca terminal config', original: enc('c') }, note, by);
  const req = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'cov', title: 'research: orca terminal', text: 'research: orca terminal', original: enc('r'), researchMarker: true }, note, by);
  await s.db.query(`insert into related(item_id,other_id,score,how) values($1,$2,0.8,'vector')`, [req.id, rel.id]);
  await s.db.query(`delete from jobs where step in ('triage','enrich')`);
  const { doors } = realDoors();
  const sent: any[] = [];
  await drive(s, w, t, doors, sent);
  expect(sent[0].payload.known.map((k: any) => k.id).sort()).toEqual([rel.id, full.id].sort());
  await s.close();
});

test('the marker path quotes the configured deep ceiling; the writer reserve is a setting per depth', async () => {
  const s = await db.open();
  const cs = new Connectors(s, [noteConnector], { deepCeilingUsd: 2.5 });
  await cs.ensureSource('note', 'note', 'owner');
  const [r] = await cs.deliver('note', { body: JSON.stringify({ text: 'research deep: orca terminal', surface: 'cli', addId: 'x1', by: 'owner' }), from: 'owner', messageId: 'm1' }, { maxOriginalBytes: 1e6, by: admin });
  expect(r.research).toBe('waiting');
  expect(r.reason).toContain('up to 2.50 USD');
  expect((await s.sources.estimates('waiting')).find(e => e.id === r.estimate)).toMatchObject({ source: 'research', cost_usd: 2.5 });
  await s.close();
  const cfg = loadSettings({ AGENT_BUS_NAME: '#memex', AGENT_BUS_CONFIG: JSON.stringify({ research_deep_ceiling_usd: 2.5, research_standard_writer_reserve_usd: 0.05, research_deep_write_model: 'm' }) });
  expect(cfg.researchDeep).toMatchObject({ ceilingUsd: 2.5, writeModel: 'm', writeReserveUsd: DEFAULT_DEPTHS.deep.writeReserveUsd });
  expect(cfg.researchStandard.writeReserveUsd).toBe(0.05);
  expect(loadSettings({ AGENT_BUS_NAME: '#memex' }).dailyUsd).toBe(1);   // the code default stays $1; a host sets its own
  expect(loadSettings({ AGENT_BUS_NAME: '#memex' }).deepConfirmAboveUsd).toBe(1);
  expect(loadSettings({ AGENT_BUS_NAME: '#memex', AGENT_BUS_CONFIG: JSON.stringify({ deep_confirm_above_usd: 0 }) }).deepConfirmAboveUsd).toBe(0);
});

test('D74: deep at $0.50 runs without pending; at $2 goes pending; setting 0 always confirms', async () => {
  const s = await db.open();
  const { startDeepResearch } = await import('./steps');
  const mk = async (k: string) => (await s.items.internal((await ingest(s, { kind: 'note', source: 'note', sourceKey: k, title: k, text: k, original: enc(k) }, note, { maxOriginalBytes: 1e6, by: admin })).id!))!;

  // $0.50 <= default $1 threshold -> queued immediately with depth: deep, no estimate
  const i1 = await mk('d74-low');
  const r1 = await startDeepResearch(s, i1, 'topic', 'owner', { ceilingUsd: 0.5, confirmAboveUsd: 1 });
  expect(r1).toEqual({ state: 'queued' });
  expect(((await s.items.internal(i1.id))!.extra as any).research).toMatchObject({ state: 'queued', depth: 'deep' });
  expect((await s.jobs.ofItem(i1.id)).find(j => j.step === 'research')?.state).toBe('ready');

  // $2.00 > default $1 threshold -> waiting behind pending estimate
  const i2 = await mk('d74-high');
  const r2 = await startDeepResearch(s, i2, 'topic', 'owner', { ceilingUsd: 2, confirmAboveUsd: 1 });
  expect(r2.state).toBe('waiting');
  expect((await s.sources.estimates('waiting')).find(e => e.id === (r2 as any).estimate)).toMatchObject({ cost_usd: 2 });
  expect((await s.jobs.ofItem(i2.id)).find(j => j.step === 'research')?.state).toBe('held');

  // setting 0 -> always confirms, even at $0.50
  const i3 = await mk('d74-zero');
  const r3 = await startDeepResearch(s, i3, 'topic', 'owner', { ceilingUsd: 0.5, confirmAboveUsd: 0 });
  expect(r3.state).toBe('waiting');
  expect((await s.sources.estimates('waiting')).find(e => e.id === (r3 as any).estimate)).toMatchObject({ cost_usd: 0.5 });

  // marker path at $0.50 queues directly with depth: deep
  const r4 = await ingest(s, { kind: 'note', source: 'note', sourceKey: 'd74-marker', title: 'research deep: fast check', text: 'research deep: fast check', original: enc('m'), researchMarker: true }, note, { maxOriginalBytes: 1e6, by: admin, deepCeilingUsd: 0.5, deepConfirmAboveUsd: 1 });
  expect(r4.research).toBe('queued');
  expect(r4.estimate).toBeUndefined();
  expect(((await s.items.internal(r4.id!))!.extra as any).research).toMatchObject({ state: 'queued', depth: 'deep' });

  await s.close();
});
