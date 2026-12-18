// M37: an IDEAs run, the steps between the rules (idea-rules.ts) and storage (storage/idea-runs.ts). The model is
// passed in: the core gives the bus executor, a script on a backup file gives its own, tests give made-up answers.
// Steps 1 and 3 are per document (worker jobs, or `runInline` for a script); steps 2, 4 and 5 are the run's own
// (`advance`). Every call is reserved against the daily limit and the run's ceiling, and recorded as usage.
import { createHash } from 'node:crypto';
import type { Store } from '../storage/db.js';
import { isIndexable, type Principal } from './model.js';
import type { UsageEntry } from '../storage/usage.js';
import { IDEA_PURPOSES, parsePlaces, type RunRow, type IdeaJobStep } from '../storage/idea-runs.js';
import { normIdeaName } from '../storage/ideas.js';
import { shows } from './shown.js';
import { IDEA_TOPICS, IDEA_JOIN, IDEA_CHECK, IDEA_PAIRS, ESTIMATE_USD, id as instrId, type Instruction } from '../models/instructions.js';
import { cut, InvalidModelOutput, mayCallModel } from '../models/guard.js';
import { loadCategories } from './categories.js';
import { upTo, MIN_CEILING_USD } from './recategorize.js';
import {
  checkTopics, checkList, checkFit, checkVerdicts, pickPairs, assemble, topicsText, joinText, checkText, pairsText, aimFor,
  type NameRules, type Dropped, type Fit, type Node, type DocInfo, type KnownName, type ListEntry,
} from './idea-rules.js';
import type { IdeaRunStatus, IdeaRunBusy, IdeaRunState, IdeaRunPhase } from './ideas-api.js';
import { notIndexed, type StepSpec } from '../enrichment/worker.js';

export interface IdeaRunSettings {
  topicModel: string;          // steps 1 and 3, the small model
  joinModel: string;           // steps 2 and 4, the stronger model
  maxDocs: number;             // the most documents one joining call takes (CTO: 400, a setting)
  maxModelChars: number;       // a document's text is cut to this (H36)
  ownPlaces: string[];         // "source" or "source:folder/": the owner's own notes (empty in the repository)
  exclude: string[];           // places that take no part (empty in the repository)
  joinTimeoutMs: number;
}

export interface ModelReply { text: string; model: string; usage: UsageEntry[] }
/** One chat call: an instruction and a text, its answer as text and what it cost (usage entries). */
export type ModelCall = (o: { purpose: string; model: string; instruction: Instruction; text: string; timeoutMs: number }) => Promise<ModelReply>;

export interface RunDeps { store: Store; call: ModelCall; settings: IdeaRunSettings; limitUsd: () => number; log?: (m: string) => void }

const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');
const textHash = (it: { title: string; body: string }) => md5(`${it.title}\n${it.body}`);
const topicsKey = (s: IdeaRunSettings) => `${instrId(IDEA_TOPICS)}|${s.topicModel}|`;
const checkKey = (s: IdeaRunSettings, listHash: string) => `${instrId(IDEA_CHECK)}|${s.topicModel}|${listHash}|`;

/** The list step 3 asks about: the new topics, then the owner's IDEAs that may go out (#3). */
interface StoredList { hash: string; nodes: { names: string[]; meaning: string; idea?: { id: number; state: 'final' | 'suggested' } }[]; dropped: Dropped }

async function nameRules(store: Store, owner: string): Promise<NameRules> {
  const cats = await loadCategories(store);
  void owner;
  return { categories: new Set(Object.keys(cats).map(c => c.toLowerCase())) };
}

const add = (a: Dropped, b: Dropped) => { for (const [k, v] of Object.entries(b)) a[k] = (a[k] ?? 0) + v; return a; };

// ---- estimate ----

export function estimate(docs: number, known: number): { calls: number; cost: number } {
  const e = (k: string) => ESTIMATE_USD[k] ?? 0.01;
  const listSize = aimFor(docs).max + known;
  const cost = docs * e('idea-topics') + e('idea-join') + docs * (e('idea-check') + listSize * e('idea-check-per-topic')) + e('idea-pairs');
  return { calls: docs * 2 + 2, cost: Math.max(Number(cost.toFixed(6)), MIN_CEILING_USD) };
}

// ---- steps 1 and 3: one document ----

/** What one document's call sends; null when the job is not part of a going run. */
export async function buildDoc(store: Store, s: IdeaRunSettings, step: IdeaJobStep, run: RunRow, item: { id: number; kind: string; title: string; body: string }) {
  const c = cut(item.body, s.maxModelChars);
  if (step === 'idea-topics') return { purpose: step, model: s.topicModel, instruction: IDEA_TOPICS, text: topicsText({ kind: item.kind, title: item.title, text: c.text }), cut: c.cut };
  const list = run.list as StoredList | null;
  if (!list) throw new Error(`run ${run.run}: no list for step 3`);
  const decided = await store.ideaRuns.decided(run.owner);
  const skip = new Set(list.nodes.flatMap((n, i) => n.idea && decided.has(`${n.idea.id}:${item.id}`) ? [i] : []));
  return { purpose: step, model: s.topicModel, instruction: IDEA_CHECK, text: checkText(list.nodes.map(n => ({ name: n.names[0], meaning: n.meaning })), { kind: item.kind, title: item.title, text: c.text }, skip), cut: c.cut, skip: [...skip] };
}

/** The checked answer kept in the job row, with its validity key; the raw answer is never kept. */
export async function applyDoc(store: Store, s: IdeaRunSettings, step: IdeaJobStep, run: RunRow, item: { id: number; kind: string; source_key: string; title: string; body: string }, text: string) {
  const dropped: Dropped = {};
  if (step === 'idea-topics') {
    const topics = checkTopics(text, await nameRules(store, run.owner), dropped);
    return { key: topicsKey(s) + textHash(item), topics, dropped };
  }
  const list = run.list as StoredList | null;
  if (!list) throw new Error(`run ${run.run}: no list for step 3`);
  const decided = await store.ideaRuns.decided(run.owner);       // a pair decided meanwhile is not taken either
  const skip = new Set(list.nodes.flatMap((n, i) => n.idea && decided.has(`${n.idea.id}:${item.id}`) ? [i] : []));
  const topics = checkFit(text, list.nodes.length, item, dropped, skip);
  return { key: checkKey(s, list.hash) + textHash(item), topics, dropped };
}

/** The ceiling of a run's call: its confirmed cost, counted over all its steps since the first go. */
const ceilingOf = (run: RunRow) => ({ usd: Math.max(Number(run.cost_usd), MIN_CEILING_USD), since: run.decided_at!, purposes: IDEA_PURPOSES });

/** For the worker's reserve: a job of a run that is not going is dropped ('capped'); else its amount and ceiling. */
export async function jobCeiling(store: Store, jobId: number, step: string) {
  const runId = await store.ideaRuns.runOfJob(jobId);
  const run = runId ? await store.ideaRuns.get(runId) : null;
  if (!run || run.state !== 'confirmed') return 'capped' as const;
  const list = run.list as StoredList | null;
  const amount = (ESTIMATE_USD[step] ?? 0.01) + (step === 'idea-check' ? (list?.nodes.length ?? 0) * (ESTIMATE_USD['idea-check-per-topic'] ?? 0) : 0);
  return { run: run.run, amount, ceiling: ceilingOf(run) };
}

// ---- steps 2, 4, 5: the run's own ----

type Outcome = 'done' | 'wait' | 'stopped';

/** A call of the run itself: reserved first (the daily limit: wait; the ceiling: capped), settled with its usage. */
async function ownCall(d: RunDeps, run: RunRow, purpose: 'idea-join' | 'idea-pairs', instruction: Instruction, text: string): Promise<ModelReply | Outcome> {
  const amount = ESTIMATE_USD[purpose] ?? 0.02;
  const r = await d.store.usage.reserveForRun(run.run, purpose, amount, d.limitUsd(), ceilingOf(run));
  if (r === false) { d.log?.(`ideas run ${run.run}: ${purpose} waits for the daily limit`); return 'wait'; }
  if (r === 'capped') { await d.store.ideaRuns.stop(run.run, 'capped', 'memex'); return 'stopped'; }
  try {
    const reply = await d.call({ purpose, model: d.settings.joinModel, instruction, text, timeoutMs: d.settings.joinTimeoutMs });
    for (const u of reply.usage) await d.store.usage.record({ ...u, purpose, itemId: null });
    return reply;
  } finally { await d.store.usage.settleReservation(r); }
}

/** Step 2: one call joins every document's topics into the list. */
async function join(d: RunDeps, run: RunRow): Promise<Outcome> {
  const { store, settings: s } = d;
  const answers = await store.ideaRuns.answers(run.run, 'idea-topics');
  // only documents still visible and allowed: one held or switched off since step 1 sends neither topics nor title
  const docs = (await store.ideaRuns.docs(run.principal, run.items)).filter(x => x.allowed);
  const own = new Set(run.own);
  const lines = docs.flatMap(x => ((answers.get(x.id)?.topics ?? []) as string[]).map(t => ({ topic: t, title: x.title, own: own.has(x.id) })));
  const known = await store.ideaRuns.known(run.owner);
  const out = known.filter(k => k.out);
  if (!lines.length) {                                               // no document has a topic: nothing to join, no call
    await store.ideaRuns.storeSuggestions(run, { proposals: [], add: [] }, { dropped: {} }, await store.ideaRuns.spent((await store.ideaRuns.get(run.run))!));
    return 'done';
  }
  // the run as the call goes out: what comes back is written only if it is still so (a purge or an end meanwhile)
  const text = joinText(lines, out.map(k => ({ name: k.name, others: k.others, rejected: k.state === 'rejected' })), docs.length);
  const t0 = Date.now();
  const reply = await ownCall(d, run, 'idea-join', IDEA_JOIN, text);
  if (typeof reply === 'string') return reply;
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  const dropped: Dropped = {};
  let entries: ListEntry[];
  const names: KnownName[] = known.flatMap(k => [k.name, ...k.others].map(n => ({ id: k.id, norm: normIdeaName(n), state: k.state })));
  try { entries = checkList(reply.text, await nameRules(store, run.owner), names, dropped); }
  catch (e) {
    if (!(e instanceof InvalidModelOutput)) throw e;
    await store.ideaRuns.stop(run.run, 'failed', 'memex', 'step joining: the answer was not usable');
    return 'stopped';
  }
  const nodes: StoredList['nodes'] = [
    ...entries.map(e => ({ names: [e.name, ...e.other_names], meaning: e.meaning })),
    ...out.filter(k => k.state !== 'rejected').map(k => ({ names: [k.name, ...k.others].map(normIdeaName), meaning: k.meaning ?? '', idea: { id: k.id, state: k.state as 'final' | 'suggested' } })),
  ];
  const list: StoredList = { hash: md5(JSON.stringify(nodes)), nodes, dropped };
  const kept = await store.ideaRuns.storeList(run.run, run.items, list, { input_chars: text.length, output_chars: reply.text.length, seconds },
    docs.map(x => x.id), checkKey(s, list.hash));
  if (!kept) d.log?.(`ideas run ${run.run}: the run changed during the joining call; its answer is not kept`);
  return kept ? 'done' : 'stopped';
}

/** Steps 4 and 5: code picks the close pairs, one call judges them; then every suggestion in one transaction. */
async function finish(d: RunDeps, run: RunRow): Promise<Outcome> {
  const { store } = d;
  const list = run.list as StoredList;
  const docs = await store.ideaRuns.docs(run.principal, run.items);     // visibility again, as of now
  const allowed = new Map(docs.filter(x => x.allowed).map(x => [x.id, x]));
  const fitsAll = await store.ideaRuns.answers(run.run, 'idea-check', { list: list.hash });
  const fits = new Map<number, Fit[]>();
  // a quote is stored only if the document, as it is now, still shows it
  for (const [item, r] of fitsAll) {
    const doc = allowed.get(item);
    if (doc) fits.set(item, ((r.topics ?? []) as Fit[]).map(f => ({ n: f.n, quote: f.quote && shows(doc, f.quote) ? f.quote : null })));
  }
  const known = await store.ideaRuns.known(run.owner);
  const nodes: Node[] = list.nodes.map((n, i) => ({
    key: String(i), names: n.names, meaning: n.meaning, idea: n.idea,
    docs: new Set([...fits].filter(([, fs]) => fs.some(f => f.n === i)).map(([item]) => item)),
  }));
  // compared by code only (#3): a new topic named as an IDEA the owner has, that may not go out, is that IDEA
  const quiet = new Map<string, { id: number; state: string }>();
  for (const k of known) if (!k.out) for (const n of [k.name, ...k.others]) quiet.set(normIdeaName(n), { id: k.id, state: k.state });
  const dropped: Dropped = add({}, list.dropped ?? {});
  for (const r of fitsAll.values()) add(dropped, r.dropped ?? {});
  for (const r of (await store.ideaRuns.answers(run.run, 'idea-topics')).values()) add(dropped, r.dropped ?? {});
  const extra: { idea: number; item: number; quote: string | null }[] = [];
  for (const [i, n] of nodes.entries()) {
    if (n.idea) continue;
    const q = n.names.map(x => quiet.get(x)).find(Boolean);
    if (!q) continue;
    if (q.state !== 'rejected') for (const [item, fs] of fits) { const f = fs.find(x => x.n === i); if (f) extra.push({ idea: q.id, item, quote: f.quote }); }
    else dropped['rejected name'] = (dropped['rejected name'] ?? 0) + 1;
    n.docs = new Set();
    for (const fs of fits.values()) for (let k = fs.length - 1; k >= 0; k--) if (fs[k].n === i) fs.splice(k, 1);
  }
  let pairs = run.pairs?.pairs ?? null, verdicts = run.pairs?.verdicts ?? null;
  if (run.phase === 'pairs') {
    pairs = pickPairs(nodes);
    verdicts = [];
    if (pairs.length) {
      const reply = await ownCall(d, run, 'idea-pairs', IDEA_PAIRS, pairsText(pairs, nodes));
      if (typeof reply === 'string') return reply;
      try { verdicts = [...checkVerdicts(reply.text, pairs, nodes, dropped)]; }
      catch (e) { if (!(e instanceof InvalidModelOutput)) throw e; dropped['pairs answer not usable'] = 1; }
    }
    if (!(await store.ideaRuns.storePairs(run.run, run.items, { pairs, verdicts }))) {
      d.log?.(`ideas run ${run.run}: the run changed during the pairs call; its answer is not kept`);
      return 'stopped';
    }
  }
  const decided = await store.ideaRuns.decided(run.owner);
  const own = new Set(run.own);
  const info = new Map<number, DocInfo>(docs.map(x => [x.id, { item: x.id, group: x.group, own: own.has(x.id) }]));
  const notTop = new Set<number>();
  for (const k of known) if (k.state === 'final') { const r = await store.ideas.get(run.owner, k.id); if (r?.parent) notTop.add(k.id); }
  const a = assemble(nodes, fits, info, pairs, new Map(verdicts), decided, dropped, notTop);
  for (const x of extra) if (!decided.has(`${x.idea}:${x.item}`)) a.add.push(x);
  const fresh = await store.ideaRuns.get(run.run);
  const spent = await store.ideaRuns.spent(fresh!);
  // what the duplicates step answered: counts only
  const vs = (verdicts ?? []) as [number, { verdict: string }][];
  const count = (v: string) => vs.filter(([, x]) => x.verdict === v).length;
  const pairCounts = { asked: pairs?.length ?? 0, same: count('same'), part: count('part'), different: count('different'), not_answered: (pairs?.length ?? 0) - vs.length };
  if (!(await store.ideaRuns.storeSuggestions(run, a, { dropped: a.dropped, pairs: pairCounts }, spent))) return 'stopped';
  return 'done';
}

const busy = new Set<number>();

/**
 * Move a going run on, as far as it can now. Called by the worker after its pass (and by a script in a loop):
 * the step-1 jobs all finished → the joining call; the step-3 jobs all finished → pairs and storing.
 */
export async function advance(d: RunDeps): Promise<IdeaRunPhase | 'done' | null> {
  const run = await d.store.ideaRuns.going();
  if (!run || run.state !== 'confirmed' || busy.has(run.run)) return null;
  busy.add(run.run);
  try {
    const open = async (step: string) => {
      const r = (await d.store.ideaRuns.jobCounts(run.run)).filter(x => x.step === step);
      if (r.some(x => ['held', 'ready', 'running', 'waiting'].includes(x.state))) return true;
      const failed = r.filter(x => x.state === 'failed').reduce((a, x) => a + Number(x.n), 0);
      // a document that could not be answered is left out (counted in `failed`); only many of them stop the step
      if (failed >= 3 && failed > run.items.length * 0.1) {
        await d.store.ideaRuns.stop(run.run, 'failed', 'memex', `step ${run.phase}: ${failed} of ${run.items.length} documents could not be answered`);
        return true;
      }
      return false;
    };
    if (run.phase === 'topics') {
      if (await open('idea-topics')) return 'topics';
      await d.store.ideaRuns.setPhase(run.run, 'joining');
      run.phase = 'joining';
    }
    if (run.phase === 'joining') {
      const o = await join(d, run);
      if (o !== 'done') return 'joining';
      return 'checking';
    }
    if (run.phase === 'checking') {
      if (await open('idea-check')) return 'checking';
      await d.store.ideaRuns.setPhase(run.run, 'pairs');
      run.phase = 'pairs';
    }
    if (run.phase === 'pairs' || run.phase === 'storing') {
      const o = await finish(d, run);
      return o === 'done' ? 'done' : run.phase;
    }
    return null;
  } catch (e) {
    d.log?.(`ideas run ${run.run}: ${(e as Error).message.slice(0, 200)}`);
    await d.store.ideaRuns.stop(run.run, 'failed', 'memex', `step ${run.phase}: ${(e as Error).name === 'InvalidModelOutput' ? 'the answer was not usable' : 'it could not finish'}`);
    return null;
  } finally { busy.delete(run.run); }
}

/**
 * Steps 1 and 3 without the worker (a script on a backup file): each ready job of the run, one at a time, through
 * the same build, reserve, call and check. Returns how many it ran.
 */
export async function runInline(d: RunDeps, parallel = 1): Promise<number> {
  const counts = await Promise.all(Array.from({ length: Math.max(1, parallel) }, () => inlineLoop(d)));
  return counts.reduce((a, b) => a + b, 0);
}

async function inlineLoop(d: RunDeps): Promise<number> {
  const run = await d.store.ideaRuns.going();
  if (!run || run.state !== 'confirmed') return 0;
  let n = 0;
  for (;;) {
    const job = await d.store.jobs.lease(600, ['idea-topics', 'idea-check']);
    if (!job) return n;
    n++;
    const item = await d.store.items.internal(job.item_id);
    const cur = await d.store.ideaRuns.get(run.run);
    if (!item || !cur || cur.state !== 'confirmed') { await d.store.jobs.fail(job.id, 'item or run gone', 0); continue; }
    if (!isIndexable(item)) { await d.store.jobs.finish(job.id, { skipped: notIndexed(item) }); continue; }   // M43, the worker's gate
    if (!mayCallModel(item).ok) { await d.store.jobs.finish(job.id, { skipped: 'not allowed for an external model' }); continue; }   // the worker's gate
    const c = await jobCeiling(d.store, job.id, job.step);
    if (c === 'capped') { await d.store.jobs.dropCapped(job.id); continue; }
    const ok = await d.store.usage.reserve(job.id, item.id, job.step, c.amount, d.limitUsd(), c.ceiling);
    if (ok === 'capped') { await d.store.ideaRuns.stop(run.run, 'capped', 'memex'); await d.store.jobs.dropCapped(job.id); return n; }
    if (!ok) { await d.store.jobs.wait(job.id, 'daily_limit'); return n; }
    try {
      const b = await buildDoc(d.store, d.settings, job.step as IdeaJobStep, cur, item);
      const reply = await d.call({ purpose: b.purpose, model: b.model, instruction: b.instruction, text: b.text, timeoutMs: 120000 });
      for (const u of reply.usage) await d.store.usage.record({ ...u, purpose: job.step, itemId: item.id, jobId: job.id });
      const kept = await applyDoc(d.store, d.settings, job.step as IdeaJobStep, cur, item, reply.text);
      await d.store.jobs.finish(job.id, kept);
    } catch (e) {
      await d.store.jobs.fail(job.id, (e as Error).name === 'InvalidModelOutput' ? 'the answer was not usable' : 'the call failed', 3, 0);
    } finally { await d.store.usage.settle(job.id); }
  }
}

// ---- what the API answers ----

const STATES: IdeaRunState[] = ['waiting', 'confirmed', 'stopped', 'capped', 'failed'];

export async function statusOf(store: Store, s: IdeaRunSettings, run: RunRow, extra: { not_eligible?: Record<string, number>; resumes?: boolean } = {}): Promise<IdeaRunStatus> {
  const counts = await store.ideaRuns.jobCounts(run.run);
  const of = (step: string) => {
    const r = counts.filter(x => x.step === step);
    const n = (xs: string[]) => r.filter(x => xs.includes(x.state)).reduce((a, x) => a + Number(x.n), 0);
    return { done: n(['done']), open: n(['held', 'ready', 'running', 'waiting']), failed: n(['failed', 'parked']) };
  };
  const done = run.phase === 'done';
  const state: IdeaRunState = done ? 'done' : (STATES.includes(run.state as IdeaRunState) ? run.state as IdeaRunState : 'stopped');   // ended: stopped for good
  const res = run.result ?? {};
  return {
    run: run.run, state, phase: done ? null : run.phase as IdeaRunPhase, items: run.items.length, max_items: s.maxDocs,
    not_eligible: extra.not_eligible ?? {}, own_notes: run.own.length, calls: Number(run.calls),
    cost_usd: Number(run.cost_usd), cost_label: upTo(Number(run.cost_usd)), spent_usd: Number((await store.ideaRuns.spent(run)).toFixed(6)),
    ...(extra.resumes ? { resumes: true as const } : {}),
    documents: { topics: of('idea-topics'), checking: of('idea-check') },
    ...(done ? { suggested: Number(res.suggested ?? 0), added_to_final: Number(res.added_to_final ?? 0), dropped: res.dropped ?? {} } : {}),
    ...(done && res.pairs ? { pairs: res.pairs } : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.join_call ? { join_call: run.join_call } : {}),
    ...(run.state === 'waiting' ? { confirm: `idea suggest-go run=${run.run}` } : {}),
    created_at: run.created_at, decided_at: run.decided_at, finished_at: run.finished_at,
  };
}

/** nothing and too-many: the status's shape, nothing opened. */
const empty = (s: IdeaRunSettings, state: 'nothing' | 'too-many', items: number, not_eligible: Record<string, number>, own: number, reason?: string): IdeaRunStatus => ({
  run: null, state, phase: null, items, max_items: s.maxDocs, not_eligible, own_notes: own, calls: 0, cost_usd: 0, cost_label: upTo(0), spent_usd: 0,
  documents: { topics: { done: 0, open: 0, failed: 0 }, checking: { done: 0, open: 0, failed: 0 } }, ...(reason ? { reason } : {}),
  created_at: null, decided_at: null, finished_at: null,
});

/**
 * `suggest`: the run going on, the owner's run that stopped before its end offered again for what is left, or a
 * new one counted and held (nothing sent). Another person's going run: busy, no numbers.
 */
export async function suggest(store: Store, s: IdeaRunSettings, p: Principal, o: { only?: number[] } = {}): Promise<IdeaRunStatus | IdeaRunBusy> {
  const going = await store.ideaRuns.going();
  if (going && going.owner !== p.user) return { run: null, state: 'busy', note: 'another person\'s IDEAs run is going: try later' };
  if (going) return statusOf(store, s, going);
  const exclude = parsePlaces(s.exclude), ownPlaces = parsePlaces(s.ownPlaces);
  const open = await store.ideaRuns.unfinished(p.user);
  if (open) {
    // stopped, capped or failed: what is left, the ceiling = spent + the rest
    // what is answered validly now (same instruction, model, list and text): the rest is asked again
    const answered = open.phase === 'topics' ? await store.ideaRuns.answers(open.run, 'idea-topics', { now: topicsKey(s) })
      : open.phase === 'checking' ? await store.ideaRuns.answers(open.run, 'idea-check', { now: checkKey(s, (open.list as StoredList).hash) }) : new Map();
    const left = open.items.filter(x => !answered.has(x));
    const n = open.items.length;
    const known = (await store.ideaRuns.known(p.user)).length;
    const e = (k: string) => ESTIMATE_USD[k] ?? 0.01;
    const perCheck = e('idea-check') + (aimFor(n).max + known) * e('idea-check-per-topic');
    const rest = open.phase === 'topics' ? left.length * e('idea-topics') + e('idea-join') + n * perCheck + e('idea-pairs')
      : open.phase === 'joining' ? e('idea-join') + n * perCheck + e('idea-pairs')
      : open.phase === 'checking' ? left.length * perCheck + e('idea-pairs') : e('idea-pairs');
    const spent = await store.ideaRuns.spent(open);
    const step: IdeaJobStep | null = open.phase === 'topics' ? 'idea-topics' : open.phase === 'checking' ? 'idea-check' : null;
    const key = step === 'idea-topics' ? topicsKey(s) : step === 'idea-check' ? checkKey(s, (open.list as StoredList).hash) : '';
    await store.ideaRuns.offerAgain(open.run, step, left, key, Math.max(Number((spent + rest).toFixed(6)), MIN_CEILING_USD), Number(open.calls));
    return statusOf(store, s, (await store.ideaRuns.get(open.run))!, { resumes: true });
  }
  const el = await store.ideaRuns.eligible(p, exclude, ownPlaces);
  if (o.only) {                                                      // a trial on a given set of items (the script's --items)
    const keep = new Set(o.only);
    const out = el.ids.filter(x => !keep.has(x)).length;
    if (out) el.not_eligible['not in the given list'] = out;
    el.ids = el.ids.filter(x => keep.has(x));
    el.own = el.own.filter(x => keep.has(x));
  }
  if (!el.ids.length) return empty(s, 'nothing', 0, el.not_eligible, 0);
  if (el.ids.length > s.maxDocs) return empty(s, 'too-many', el.ids.length, el.not_eligible, el.own.length,
    `IDEAs from ${el.ids.length} documents need more than one joining call, which memex cannot do yet: at most ${s.maxDocs} documents take part (setting idea_run_max_docs). Nothing was started or spent.`);
  const est = estimate(el.ids.length, (await store.ideaRuns.known(p.user)).length);
  const run = await store.ideaRuns.create(p, el.ids, el.own, est.calls, est.cost, topicsKey(s));
  return statusOf(store, s, (await store.ideaRuns.get(run))!, { not_eligible: el.not_eligible });
}

/** The worker's steps 1 and 3 on the enrich executor: built from the run, the answer checked here and kept checked. */
export function ideaSteps(o: { executor: string; settings: IdeaRunSettings }): StepSpec[] {
  const runOf = async (store: Store, jobId: number) => { const id = await store.ideaRuns.runOfJob(jobId); return id ? store.ideaRuns.get(id) : null; };
  return (['idea-topics', 'idea-check'] as const).map(step => ({
    name: step, paid: true, executor: o.executor, leaseSec: 300, indexes: true,
    async build(ctx) {
      const run = await runOf(ctx.store, ctx.job.id);
      if (!run || run.state !== 'confirmed') return { skip: 'the IDEAs run is not going' };
      const b = await buildDoc(ctx.store, o.settings, step, run, ctx.item);
      return { model: b.model, instruction: b.instruction, text: b.text, cut: b.cut };
    },
    async apply(ctx, result) {
      const run = await runOf(ctx.store, ctx.job.id);
      if (!run) throw new Error('the IDEAs run is gone');
      return applyDoc(ctx.store, o.settings, step, run, ctx.item, String(result?.text ?? ''));
    },
  }));
}

/** The settings of a run from the core's settings. */
export const runSettings = (s: { ideaTopicModel: string; ideaJoinModel: string; ideaRunMaxDocs: number; maxModelChars: number; ideaOwnNotes: string[]; ideaExclude: string[]; ideaJoinTimeoutMs: number }): IdeaRunSettings =>
  ({ topicModel: s.ideaTopicModel, joinModel: s.ideaJoinModel, maxDocs: s.ideaRunMaxDocs, maxModelChars: s.maxModelChars, ownPlaces: s.ideaOwnNotes, exclude: s.ideaExclude, joinTimeoutMs: s.ideaJoinTimeoutMs });
