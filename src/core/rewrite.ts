// M38: Rewrite (D60). One action turns an item's text into clean Markdown, stored as a NEW item; the original is archived
// and one click away, undo brings it back. Here: who may, what it costs, the job on the enrich executor (its calls in one
// job, reserved against the daily limit like every model call), and the checked answer handed to storage
// (store.rewrites, track B). The rules without I/O: rewrite-rules.ts.
import type { Store } from '../storage/db.js';
import { isIndexable, type Principal } from './model.js';
import type { StepSpec, InternalItem } from '../enrichment/worker.js';
import { ESTIMATE_USD, id as instrId, REWRITE } from '../models/instructions.js';
import { mayCallModel } from '../models/guard.js';
import { languageOwner } from './languages.js';
import { upTo } from './recategorize.js';
import { ReplacementConflict } from '../storage/replacements.js';
import {
  plan, parts, assemble, inventedFacts, rewriteTitle, detectLang, pickLang, langList, isLength, isLangCode,
  MAX_HOW, MAX_PARTS, PART_CHARS, RewriteRefused, maxTokensFor, type RewriteLength,
} from './rewrite-rules.js';

export const REWRITE_STEP = 'rewrite';
/** Item kinds with a text body that can be rewritten (CEO, 2026-12-17); a link is a page. Chat messages are short: not in v1. */
export const REWRITE_KINDS = ['page', 'mail', 'note', 'file'];

/** What extra.rewrite holds on a rewrite item (the shared contract). */
export interface RewriteMeta {
  of: number; model: string; instruction: string; lang: string; length: RewriteLength; how: string | null;
  check: string[]; original_hash: string; stale?: true;
}

/** Storage of rewrites: track B (w4). Passed in, so the engine is tested without it and does not wait for it. */
export interface RewriteStore {
  create(originalId: number, r: { title: string; body: string; rewrite: RewriteMeta }, jobs?: { step: string; priority?: number }[]): Promise<number>;
  /**
   * The rewrite made again, the new one replacing the old in one transaction (what people set, its chat thread and the
   * notes under it carry over): a stale one from the original, or with `again` the current one from its own text.
   */
  replace(oldRewriteId: number, r: { title: string; body: string; rewrite: RewriteMeta }, jobs?: { step: string; priority?: number }[], opt?: { again?: { fromHash: string } }): Promise<number>;
  undo(rewriteId: number): Promise<number>;
}

/**
 * The new item's own jobs, written with it: the free steps, its summary, tags and vectors (enrich), and its categories
 * from the clean text (categorize; skipped where people's picks were carried over). No triage: the route is the original's.
 */
export const REWRITE_JOBS = [{ step: 'free' }, { step: 'enrich' }, { step: 'categorize' }];

/** store.rewrites when track B is there. */
export function rewritesOf(store: Store): RewriteStore | null {
  return (store as unknown as { rewrites?: RewriteStore }).rewrites ?? null;
}

/** A principal's languages (track C: store.access.languages(name)); until it lands, and when empty: English. */
export async function languagesOf(store: Store, name: string, owner: string): Promise<string[]> {
  try { return langList(await store.access.languages(await languageOwner(store, name, owner))); } catch { return ['en']; }
}

/** The options of one run, kept on the original (extra.rewrite_request) for the job. */
export interface RewriteRequest {
  length: RewriteLength; lang: string | null; how: string | null; by: string; user: string; at: string; hash: string; cost_usd: number;
  /** improve: the current rewrite whose text is rewritten, and its content hash when the estimate was shown */
  from?: number; from_hash?: string;
}

export interface RewriteArgs { length?: unknown; lang?: unknown; how?: unknown }

export class RewriteBad extends Error { constructor(public code: 'bad-request' | 'not-found' | 'denied' | 'failed', m: string) { super(m); } }

/** The arguments checked: length one of four, lang an ISO 639-1 code, how one short paragraph. */
export function options(a: RewriteArgs): { length: RewriteLength; lang: string | null; how: string | null } {
  const length = a.length === undefined || a.length === null || a.length === '' ? 'same' : a.length;
  if (!isLength(length)) throw new RewriteBad('bad-request', 'length is very-short, shorter, same or elaborate');
  const lang = a.lang === undefined || a.lang === null || a.lang === '' ? null : String(a.lang).trim().toLowerCase();
  if (lang !== null && !isLangCode(lang)) throw new RewriteBad('bad-request', 'lang is a two-letter language code (ISO 639-1), e.g. en');
  if (a.how !== undefined && a.how !== null && typeof a.how !== 'string') throw new RewriteBad('bad-request', 'how must be text');
  const how = typeof a.how === 'string' && a.how.trim() ? a.how.replace(/\s+/g, ' ').trim() : null;
  if (how && how.length > MAX_HOW) throw new RewriteBad('bad-request', `how is at most ${MAX_HOW} characters`);
  return { length, lang, how };
}

type Target = Pick<InternalItem, 'id' | 'kind' | 'source' | 'title' | 'body' | 'held' | 'trust' | 'extra' | 'archived_at' | 'owner' | 'content_hash'> & { noindex?: string | null };

/** Why an item gets no rewrite (any caller): null when it may have one. Not the "who": see `eligible`. */
export async function itemRefusal(store: Store, it: Target): Promise<string | null> {
  if (it.source === 'research' || it.kind === 'report') return 'research reports are not rewritten';
  if ((it.extra as { replaced_kind?: unknown }).replaced_kind === 'report') return 'a research report took its place';
  if (!REWRITE_KINDS.includes(it.kind)) return `a ${it.kind} item is not rewritten (only ${REWRITE_KINDS.join(', ')})`;
  if (!isIndexable(it)) return `it is not indexed (${it.noindex})`;   // M43
  const g = mayCallModel(it);
  if (!g.ok) return g.reason;
  const src = await store.sources.get(it.source);
  if (src && !src.external_models) return 'external models are off for its source';
  const link = (it.extra as { link?: { state?: unknown } }).link;
  if (link && link.state !== 'fetched') return 'its page is not fetched yet';
  if (!it.body.trim()) return 'it has no text';
  const n = parts(it.body).length;
  if (n > MAX_PARTS) return `too long: ${it.body.length} characters, at most ${MAX_PARTS * PART_CHARS}`;
  return null;
}

const rewriteOfExtra = (extra: Record<string, unknown>) => (extra as { rewrite?: Partial<RewriteMeta> }).rewrite;
/** The original's link to its rewrite (B: extra.replaced_by with replaced_kind 'rewrite'; M39 uses 'report' for research). */
const rewrittenBy = (extra: Record<string, unknown>) => {
  const x = extra as { replaced_by?: unknown; replaced_kind?: unknown };
  if (x.replaced_kind !== 'rewrite') return null;
  const v = Number(x.replaced_by);
  return Number.isSafeInteger(v) && v > 0 ? v : null;
};

interface Resolved { original: InternalItem; current: { id: number; stale: boolean; item: InternalItem } | null }

/**
 * The item a request is about: an id of a rewrite means its original (the job and its options live on the original).
 * The caller must see the item it named, and must be its owner or an admin (CEO, 2026-12-17).
 */
async function resolve(store: Store, p: Principal, id: number): Promise<Resolved> {
  const seen = await store.items.get(p, id);
  if (!seen) throw new RewriteBad('not-found', `no item ${id}`);
  let original = await store.items.internal(id);
  if (!original) throw new RewriteBad('not-found', `no item ${id}`);
  const of = rewriteOfExtra(original.extra)?.of;
  if (of) {
    const o = await store.items.internal(Number(of));
    if (!o) throw new RewriteBad('not-found', `the original of item ${id} is gone`);
    original = o;
  }
  if (p.role !== 'admin' && original.owner !== p.user) throw new RewriteBad('denied', 'only its owner or an admin can rewrite an item');
  const by = rewrittenBy(original.extra);
  let current: Resolved['current'] = null;
  if (by) {
    const r = await store.items.internal(by);
    if (r && rewriteOfExtra(r.extra)?.of === original.id) current = { id: r.id, stale: Boolean(rewriteOfExtra(r.extra)?.stale), item: r };
  }
  return { original, current };
}

/**
 * The text a run rewrites: a current rewrite's own (improve: "Much smaller" after "Elaborate"); the original's when it
 * has none or its rewrite is stale (the original changed: made again from it).
 */
const textOf = (r: Resolved): InternalItem => (r.current && !r.current.stale ? r.current.item : r.original);

/** Why the text a run sends may not go: the original's refusal, then the current rewrite's when that is the text. */
async function refusalOf(store: Store, r: Resolved): Promise<string | null> {
  const src = textOf(r);
  return (await itemRefusal(store, r.original)) ?? (src === r.original ? null : await itemRefusal(store, src));
}

/** The open job of an original, if any; a finished one with its outcome. */
async function jobOf(store: Store, itemId: number) {
  const j = (await store.jobs.ofItem(itemId)).find(x => x.step === REWRITE_STEP);
  return j ?? null;
}
const OPEN = ['held', 'ready', 'running', 'waiting'];

// ---- cost ----

/**
 * Cost per 1000 characters, a ceiling: the mean of the last 7 days' rewrite calls +20%, never below the flat estimate
 * (as recategorize's per item).
 */
export async function ratePerKChars(store: Store): Promise<number> {
  const flat = ESTIMATE_USD['rewrite-per-1k-chars'] ?? 0.005;
  const { rate, n } = await store.usage.perKChars(REWRITE_STEP, 7);
  return rate !== null && n >= 5 ? Math.max(flat, Number((rate * 1.2).toFixed(6))) : flat;
}

/** One number for the estimate shown, its label and the job's reservation: what is shown is what may be spent. */
export function costOf(chars: number, nParts: number, perK: number): number {
  const c = (chars / 1000) * perK + (nParts > 1 ? ESTIMATE_USD['rewrite-key-points'] ?? 0.01 : 0);
  return Math.max(Number(c.toFixed(6)), 0.0001);
}

// ---- the API's answers ----

export interface RewriteEstimate {
  id: number; eligible: boolean; reason?: string; lang: string; source_lang: string | null; translated: boolean;
  length: RewriteLength; chars: number; chunks: number; cost_usd: number; cost_label: string;
  /** the output cap of the largest part's call (max_tokens); an answer cut at it fails */
  max_tokens: number;
  rewrite?: number; stale?: boolean; pending?: { job: number; state: string };
  /** the last rewrite job of this item ended without a rewrite (the poll: estimate, never go) */
  last?: { job: number; state: 'failed' | 'skipped'; reason: string };
}

export async function estimate(store: Store, p: Principal, id: number, a: RewriteArgs): Promise<RewriteEstimate> {
  const o = options(a);
  const res = await resolve(store, p, id);
  const { original: it, current } = res;
  const src = textOf(res);                                     // the cost, the parts and the language: of the text sent
  const l = pickLang(await languagesOf(store, p.name, it.owner), detectLang(`${src.title}\n${src.body}`), o.lang);
  const n = parts(src.body).length;
  const cost = costOf(src.body.length, n, await ratePerKChars(store));
  let reason = await refusalOf(store, res);
  if (!reason && it.archived_at && !current) reason = 'archived: unarchive it first';
  const j = await jobOf(store, it.id);
  const pending = j && OPEN.includes(j.state) ? { job: j.id, state: j.state } : undefined;
  if (!reason && pending) reason = 'a rewrite of it is going';
  const req = (it.extra as { rewrite_request?: RewriteRequest }).rewrite_request;
  const last = j ? lastOutcome(j, current, req) : undefined;
  return {
    id: it.id, eligible: !reason, ...(reason ? { reason } : {}), lang: l.lang, source_lang: l.source, translated: l.translated,
    length: o.length, chars: src.body.length, chunks: n, cost_usd: cost, cost_label: upTo(cost),
    max_tokens: maxTokensFor(Math.max(0, ...parts(src.body).map(x => x.length)), o.length),
    ...(current ? { rewrite: current.id, stale: current.stale } : {}), ...(pending ? { pending } : {}), ...(last ? { last } : {}),
  };
}

/**
 * A finished job that made no rewrite: parked or failed, or skipped at send time; its reason is memex's own words. A
 * failed first rewrite is old news once a current rewrite exists; a failed improve shows while the rewrite it was to
 * improve is still the current one.
 */
function lastOutcome(j: { id: number; state: string; error: string | null; result: unknown }, current: Resolved['current'], req?: RewriteRequest): RewriteEstimate['last'] {
  const r = j.result as { skipped?: unknown; rewrite?: unknown } | null;
  if (j.state === 'done' && r && typeof r === 'object' && 'skipped' in r) return { job: j.id, state: 'skipped', reason: String(r.skipped).slice(0, 200) };
  const shown = !(current && !current.stale) || (req?.from !== undefined && current?.id === req.from);
  if ((j.state === 'parked' || j.state === 'failed') && shown) return { job: j.id, state: 'failed', reason: String(j.error ?? 'it failed').slice(0, 200) };
  return undefined;
}

export type RewriteGo = { id: number; rewrite_id: number; state: 'done' } | { id: number; job: number; state: string };

/**
 * Go: the job is queued on the original (its options kept on the original). While it runs, go answers the same job.
 * A current rewrite is rewritten again from its own text (improve); a stale one is made again from the original. Go
 * always means "start" (D74: each click is an action): a finished job is started again, so a client polls with
 * estimate, never with go.
 */
export async function go(store: Store, p: Principal, id: number, a: RewriteArgs, wake?: () => void): Promise<RewriteGo> {
  const o = options(a);
  const res = await resolve(store, p, id);
  const { original: it, current } = res;
  const j = await jobOf(store, it.id);
  if (j && OPEN.includes(j.state)) return { id: it.id, job: j.id, state: j.state };
  const refused = await refusalOf(store, res);
  if (refused) throw new RewriteBad('bad-request', `no rewrite: ${refused}`);
  const rs = rewritesOf(store);
  if (!rs || (current && typeof rs.replace !== 'function')) throw new RewriteBad('failed', 'rewrites are not stored on this version yet');   // never a paid call whose answer cannot be kept
  if (it.archived_at && !current) throw new RewriteBad('bad-request', 'no rewrite: archived: unarchive it first');
  const est = await estimate(store, p, it.id, o);
  const again = current && !current.stale ? { from: current.id, from_hash: current.item.content_hash } : {};
  const req: RewriteRequest = { length: o.length, lang: o.lang ?? est.lang, how: o.how, by: p.name, user: p.user, at: new Date().toISOString(), hash: it.content_hash, cost_usd: est.cost_usd, ...again };
  await store.items.mergeExtra(it.id, { rewrite_request: req });
  await store.jobs.add(it.id, REWRITE_STEP, 1);
  wake?.();
  const nj = await jobOf(store, it.id);
  if (!nj) throw new RewriteBad('failed', 'the rewrite job could not be queued');
  return { id: it.id, job: nj.id, state: nj.state };
}

/** Undo: the rewrite goes, the original comes back (after any number of improves). Takes the rewrite's id or the original's. */
export async function undo(store: Store, p: Principal, id: number): Promise<{ original: number }> {
  const { original, current } = await resolve(store, p, id);
  if (!current) throw new RewriteBad('bad-request', `item ${original.id} has no rewrite to undo`);
  const rs = rewritesOf(store);
  if (!rs) throw new RewriteBad('failed', 'rewrites are not stored on this version yet');
  return { original: await rs.undo(current.id) };
}

// ---- the job ----

/** The job's reservation: the estimate shown at go (kept with the request), so what was shown is what may be spent. */
export async function reserveAmount(store: Store, itemId: number): Promise<number> {
  const it = await store.items.internal(itemId);
  const req = (it?.extra as { rewrite_request?: RewriteRequest } | undefined)?.rewrite_request;
  if (req && Number(req.cost_usd) > 0) return Number(req.cost_usd);
  return it ? costOf(it.body.length, parts(it.body).length, ESTIMATE_USD['rewrite-per-1k-chars'] ?? 0.005) : 0.01;
}

export interface RewritePayload {
  model: string; hash: string; calls: { instruction: { name: string; version: number; text: string }; text: string; max_tokens: number }[];
  key_points: { name: string; version: number; text: string } | null; key_points_tokens: number; timeout_ms: number;
}
export interface RewriteResult { hash?: string; texts?: string[]; key_points?: string | null; model?: string }

/** What the job sends, or a reason to skip it (checked again at send time: a job can wait for the daily limit). */
export async function buildJob(store: Store, item: InternalItem, model: string, timeoutMs: number): Promise<RewritePayload | { skip: string }> {
  const req = (item.extra as { rewrite_request?: RewriteRequest }).rewrite_request;
  if (!req) return { skip: 'no rewrite was asked for' };
  const refused = await itemRefusal(store, item);
  if (refused) return { skip: refused };
  if (req.hash !== item.content_hash) return { skip: 'the text changed after the estimate: ask again' };
  let src: InternalItem = item;
  if (req.from !== undefined) {
    const cur = await improved(store, item, req);
    if (typeof cur === 'string') return { skip: cur };
    const r2 = await itemRefusal(store, cur);
    if (r2) return { skip: r2 };
    src = cur;
  } else {
    const by = rewrittenBy(item.extra);
    if (by) {
      const r = await store.items.internal(by);
      if (r && rewriteOfExtra(r.extra)?.of === item.id && !rewriteOfExtra(r.extra)?.stale) return { skip: 'it already has a current rewrite' };
    }
  }
  const list = await languagesOf(store, req.by, item.owner);
  const l = pickLang(list, detectLang(`${src.title}\n${src.body}`), req.lang);
  const pl = plan(src.title, src.body, { lang: l.lang, source: l.source, list, length: req.length, how: req.how });
  return { model, hash: src.content_hash, calls: pl.calls, key_points: pl.keyPoints, key_points_tokens: pl.keyPointsTokens, timeout_ms: timeoutMs };
}

/**
 * An improve's text: the rewrite named in the request, still the original's current one, not stale, with the text the
 * estimate saw; else why not (an undo or another rewrite meanwhile, the original changed, the rewrite edited).
 */
async function improved(store: Store, item: InternalItem, req: RewriteRequest): Promise<InternalItem | string> {
  const cur = rewrittenBy(item.extra) === req.from ? await store.items.internal(req.from!) : null;
  if (!cur || rewriteOfExtra(cur.extra)?.of !== item.id) return 'the rewrite it was to improve is gone (undone or replaced)';
  if (rewriteOfExtra(cur.extra)?.stale) return 'the original changed, its rewrite is stale: ask again';
  if (cur.content_hash !== req.from_hash) return 'the rewrite changed after the estimate: ask again';
  return cur;
}

/**
 * The answers checked and stored: Key points first, the facts check, then storage in one transaction (B). Refused
 * when the original changed during the calls; a failed call or a bad answer leaves everything as it was.
 */
export async function applyJob(store: Store, item: InternalItem, result: RewriteResult, model: string): Promise<{ rewrite: number; check: number; replaced?: number }> {
  const req = (item.extra as { rewrite_request?: RewriteRequest }).rewrite_request;
  if (!req) throw new RewriteRefused('the rewrite request is gone');
  if (req.hash !== item.content_hash) throw new RewriteRefused('the original changed during the rewrite');
  // improve: the answer is of the current rewrite's text, which must still be the current rewrite, unchanged
  const cur = req.from !== undefined ? await improved(store, item, req) : null;
  if (typeof cur === 'string') throw new RewriteRefused(cur);
  if (result.hash !== (cur ? req.from_hash : item.content_hash)) throw new RewriteRefused(cur ? 'the rewrite changed during the call' : 'the original changed during the rewrite');
  const src = cur ?? item;
  const body = assemble(result.texts ?? [], result.key_points === undefined ? undefined : result.key_points);
  const list = await languagesOf(store, req.by, item.owner);
  const l = pickLang(list, detectLang(`${src.title}\n${src.body}`), req.lang);
  const meta: RewriteMeta = {
    of: item.id, model: String(result.model ?? model), instruction: instrId(REWRITE), lang: l.lang, length: req.length, how: req.how,
    check: inventedFacts(body, item), original_hash: item.content_hash,
  };
  const rs = rewritesOf(store);
  if (!rs) throw new Error('rewrites are not stored on this version yet');
  const by = rewrittenBy(item.extra);
  const old = by ? await store.items.internal(by) : null;
  const r = { title: rewriteTitle(item.title), body, rewrite: meta };
  if (cur) {
    // the facts check above is against the original, so what an earlier rewrite made up stays flagged
    try {
      return { rewrite: await rs.replace(cur.id, r, REWRITE_JOBS, { again: { fromHash: req.from_hash! } }), check: meta.check.length, replaced: cur.id };
    } catch (e) {
      if (e instanceof ReplacementConflict) throw new RewriteRefused(e.reason);     // a race lost under the lock: final, no paid retry
      throw e;
    }
  }
  if (old && rewriteOfExtra(old.extra)?.of === item.id) {
    if (!rewriteOfExtra(old.extra)?.stale) throw new RewriteRefused('it already has a current rewrite');
    return { rewrite: await rs.replace(old.id, r, REWRITE_JOBS), check: meta.check.length, replaced: old.id };
  }
  return { rewrite: await rs.create(item.id, r, REWRITE_JOBS), check: meta.check.length };
}

/** The step on the enrich executor: every call of one rewrite in one job. */
export function rewriteStep(o: { executor: string; model: string; timeoutMs?: number }): StepSpec {
  const per = o.timeoutMs ?? 240000;
  return {
    name: REWRITE_STEP, paid: true, executor: o.executor, indexes: true, leaseSec: Math.ceil((per * (MAX_PARTS + 1)) / 1000) + 60,
    async build(ctx) { return buildJob(ctx.store, ctx.item, o.model, per); },
    async apply(ctx, result) {
      if (result?.skipped) return { skipped: result.skipped };
      return applyJob(ctx.store, ctx.item, result as RewriteResult, o.model);
    },
    // a refused answer (no Key points, the original changed, a current rewrite meanwhile) is final: a retry pays again
    finalError: e => e instanceof RewriteRefused,
  };
}
