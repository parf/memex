// API (Api.md): the one door. Every surface (bus, MCP, CLI, web, syndication, desktop) calls
// `call(principal, op, args, surface)`; the API checks the principal's role and scope, runs the
// operation through the subsystems, and writes an audit line for admin and research operations.
// Error answers are short and never carry item content.
import { suggest as suggestIdeas, statusOf as ideaRunStatus, type IdeaRunSettings } from '../core/idea-run.js';
import { ItemChat, ChatInputError } from '../core/chat-item.js';
import type { ModelCall } from '../core/idea-run.js';
import { yieldTurn, turns, chunks } from '../core/turn.js';
import { proposals as ideaProposals, decide as decideIdeas } from '../core/idea-review.js';
import { REPAIR_MARK } from '../connectors/pagetext.js';
import { randomBytes } from 'node:crypto';
import type { Principal, Surface } from '../core/model.js';
import { ROUTES, ROLES, isIndexable, type Role } from '../core/model.js';
import { queueEnrich as queueIndexEnrich, REQUEST_NOT_DOCUMENT } from '../core/noindex.js';
import type { InternalItem } from '../enrichment/worker.js';
import type { Store } from '../storage/db.js';
import { requeue, type ListOptions } from '../storage/items.js';
import type { ResearchReference } from '../storage/references.js';
import type { Connectors, ConnectorIO } from '../connectors/contract.js';
import type { Budget } from '../models/budget.js';
import { forkInto } from '../research/steps.js';
import { FORK_ASK_MAX, mixedPhrase, type SubjectCandidate } from '../research/rules.js';
import { IdeaService, IdeaRefused, isPerson } from '../core/ideas.js';
import { Access, OPS, AUDITED, may, grantRefusal, AGENT_NAME, STATUS_ONLY_GRANT } from '../access/access.js';
import { search, searchWithReason, feed, similar, related, weightsWith, type EmbedQuery, type WordsOnlyReason } from '../search/search.js';
import { itemSet, querySet, itemsEstimate, searchEstimate, runItems, runSearch, runSearchSweep, runExplain, sweepWeights, sweepKeyword, keywordLabel, searchWeights, triageInstruction, setHash, type TriageDoor } from '../core/golden.js';
import { listOf } from '../core/catlist.js';
import { knownCategories, loadCategories, formatCategoriesYaml, parseCategoriesYaml, previewCategoryImpact, CATEGORIES_META_KEY } from '../core/categories.js';
import { resolveSourceCategories, sourceCatEntries, mergeSourceAndModel } from '../core/source-categories.js';
import { BUILTIN_SOURCE_TITLES, defaultSourceTitle } from '../core/sources.js';
import { parseScope } from '../core/scope.js';
import { normTags, filterTags } from '../core/tags.js';
import { validateLanguages } from '../core/languages.js';
import { requestResearch, startDeepResearch, DECIDE_STEP } from '../research/steps.js';
import { deepNeedsConfirm } from '../research/rules.js';
import { validateSettings } from '../secrets/scan.js';
import { backup, checkBackup, status, trace } from '../ops/ops.js';
import { isDemoted } from '../storage/votes.js';
import { SUMMARIZE, SUGGEST_CATEGORIES, ESTIMATE_USD, id as instrId } from '../models/instructions.js';
import { cleanSummary, firstSentence } from '../models/guard.js';
import { selectForSuggest, suggestInput, checkProposals, storedProposals, saveProposals, checkCategory, type SuggestMode } from '../core/suggest.js';
import { estimate as rewriteEstimate, go as rewriteGo, undo as rewriteUndo, RewriteBad } from '../core/rewrite.js';
import { RECAT_SOURCE, runCost, serially, notEligible, upTo, scopeIds, scopeText, costPerItem, activeRun, latestRunId, runStatus, stopRun, stopActiveRuns, renameCategories, type RecatScope } from '../core/recategorize.js';

export type ApiError = 'denied' | 'bad-request' | 'not-found' | 'failed';
export type ApiResult = { ok: true; data: unknown } | { ok: false; error: ApiError; message: string };

export interface MaskedReference {
  n: number;
  url: string | null;
  title: string | null;
  read_at: string | null;
  passages: string[];
  item_id: number | null;
  picked_from?: string;
  hidden?: true;
}

export async function maskReferences(
  store: Pick<Store, 'items'>,
  p: Principal,
  refs: readonly (ResearchReference & { picked_from?: string })[],
): Promise<MaskedReference[]> {
  if (!refs.length) return [];
  const idsToCheck = new Set<number>();
  for (const ref of refs) {
    const m = /^memex:item\/(\d+)$/.exec(ref.url);
    if (m) idsToCheck.add(Number(m[1]));
    if (ref.item_id !== null) idsToCheck.add(ref.item_id);
  }
  const visible = new Set<number>();
  if (idsToCheck.size) {
    const checks = await Promise.all([...idsToCheck].map(async id => [id, await store.items.get(p, id)] as const));
    for (const [id, vis] of checks) if (vis) visible.add(id);
  }
  return refs.map(ref => {
    const m = /^memex:item\/(\d+)$/.exec(ref.url);
    if (m) {
      const cid = Number(m[1]);
      if (!visible.has(cid)) {
        return { n: ref.n, url: null, title: null, read_at: null, passages: [], item_id: null, hidden: true };
      }
      if (ref.item_id !== null && !visible.has(ref.item_id)) {
        return { ...ref, item_id: null };
      }
      return ref;
    }
    if (ref.item_id !== null && !visible.has(ref.item_id)) {
      return { ...ref, item_id: null, title: ref.url };
    }
    return ref;
  });
}

export interface ApiDeps {
  store: Store;
  owner: string;
  access: Access;
  connectors: Connectors;
  budget: Budget;
  maxOriginalBytes: number;
  /** M42: what a deep research run may spend (its estimate); the default depth's when absent */
  deepCeilingUsd?: number;
  /** D74: deep research asks to confirm only when its estimate exceeds this (default $1; 0 = always) */
  deepConfirmAboveUsd?: number;
  /** Query vector for search, made through the enrich executor; null = keyword only. */
  embedQuery?: EmbedQuery | null;
  /** Dry-run summary preview for M32, made through the enrich executor without storing. */
  sampleSummarize?: (item: { id: number; kind: string; title: string; body: string }) => Promise<{ title: string; summary: string; tags: string[]; model: string }>;
  backupDir?: string;
  backupKeep?: number;
  alert?: (kind: 'job-parked' | 'limit-reached' | 'connector-error' | 'backup-failed', detail: string) => Promise<void>;
  /** A catch-up pass of a source; the bus runtime gives it (it needs the upstream). */
  sync?: (source: string) => Promise<unknown>;
  /** Read-only upstream bus door for `source test`. */
  io?: ConnectorIO;
  /** The daily limit changed: the runtime uses the new value at once. */
  setDailyLimit?: (usd: number) => void;
  /** M31: a re-categorize costing more than this (or more than today's remaining budget) waits for a confirm. */
  recategorizeConfirmAboveUsd?: number;
  /** M44: the digest's weight in search and similar items (digest_weight); 0 or absent = the body alone. */
  digestWeight?: number;
  /** M44: the embedding model digests are made with (the backfill counts the items with none for it). */
  embedModel?: string;
  /** M31: items per bulk categorize call; the estimate uses the packed cost when over 1 */
  recategorizePack?: number;
  /** M37: the settings of an IDEAs run; absent where runs are not offered */
  ideaRun?: IdeaRunSettings;
  /** M31: one chat call for category proposals, through the enrich executor; records its usage. */
  suggestCategories?: (input: string) => Promise<{ text: string; model: string; cost: number }>;
  /** The golden set's triage calls (H49): the core's triage executor; absent on surfaces without it. */
  goldenTriage?: TriageDoor;
  /** New work was written: the worker should look now. */
  wake?: () => void;
  /** Chat merge window in minutes for draining paused chat deliveries (M6). */
  mergeMinutes?: number;
  log?: (m: string) => void;
  /** M50: the item chat's model door (the enrich executor's idea_call), its model and text cap. */
  chatCall?: ModelCall;
  chatModel?: string;
  chatMaxChars?: number;
}

class Bad extends Error { constructor(public code: ApiError, msg: string) { super(msg); } }

const str = (a: Record<string, unknown>, k: string, required = true): string | undefined => {
  const v = a[k];
  if (v === undefined || v === null || v === '') { if (required) throw new Bad('bad-request', `${k} is required`); return undefined; }
  if (typeof v !== 'string') throw new Bad('bad-request', `${k} must be text`);
  return v;
};
const num = (a: Record<string, unknown>, k: string, required = true): number | undefined => {
  const v = a[k];
  if (v === undefined || v === null || v === '') { if (required) throw new Bad('bad-request', `${k} is required`); return undefined; }
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new Bad('bad-request', `${k} must be a number`);
  return n;
};
/** The feed query-string keys a "review N filtered items" takes (the feed page's own; page is ignored). */
const FILTER_KEYS = ['q', 'category', 'source', 'kind', 'route', 'tag', 'read', 'unread', 'starred', 'order', 'idea'];
/** limit for "review N filtered items": 1 to 500, default 50. */
const reviewLimit = (a: Record<string, unknown>): number => {
  const n = num(a, 'limit', false) ?? 50;
  if (!Number.isInteger(n) || n < 1 || n > 500) throw new Bad('bad-request', 'limit is 1 to 500');
  return n;
};
const MAX_SOURCE_TITLE = 80;
const sourceTitle = (v: unknown): string | undefined => {
  if (v === undefined) return undefined;
  if (v === null) return '';
  if (typeof v !== 'string') throw new Bad('bad-request', 'title must be text');
  const t = v.trim();
  if (/[\x00-\x1f\x7f]/.test(t)) throw new Bad('bad-request', 'title must be a single line of text');
  if (t.length > MAX_SOURCE_TITLE) throw new Bad('bad-request', `title is at most ${MAX_SOURCE_TITLE} characters`);
  return t;
};

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const validCategoryId = (id: string): boolean =>
  typeof id === 'string' && id.length > 0 && id.length <= 120 && !UNSAFE_KEYS.has(id) && !/[\x00-\x1f\x7f]/.test(id);

const bool = (a: Record<string, unknown>, k: string): boolean | undefined => {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 'yes' || v === '1') return true;
  if (v === 'false' || v === 'no' || v === '0') return false;
  throw new Bad('bad-request', `${k} must be true or false`);
};

/** The filters a caller may pass to search and feed. */
function filters(a: Record<string, unknown>, p: Principal): ListOptions {
  const o: ListOptions = {};
  for (const k of ['kind', 'source', 'route', 'trust', 'since', 'until', 'category'] as const) { const v = str(a, k, false); if (v) o[k] = v; }
  if (o.since && !parseScope(o.since) && !Number.isFinite(Date.parse(o.since))) {
    throw new Bad('bad-request', 'since must be a scope (1w..1y, 2y, 5y, all) or ISO date');
  }
  if (a.idea !== undefined && a.idea !== null && a.idea !== '') {
    if (!isPerson(p)) throw new Bad('denied', 'the idea filter is for a person');
    const id = Number(a.idea);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Bad('not-found', `no IDEA ${String(a.idea).slice(0, 20)}`);
    o.idea = id;
  }
  const lim = num(a, 'limit', false); if (lim !== undefined) o.limit = Math.max(1, Math.min(lim, 100));
  const off = num(a, 'offset', false); if (off !== undefined) o.offset = Math.max(0, off);
  const mi = num(a, 'min_importance', false); if (mi !== undefined) o.minImportance = mi;
  const rd = bool(a, 'read'); if (rd !== undefined) o.read = rd;
  const st = bool(a, 'starred'); if (st !== undefined) o.starred = st;
  // Archived items are hidden unless requested by an admin (ignored for all other roles).
  const ar = bool(a, 'archived'); if (ar && p.role === 'admin') o.includeArchived = true;
  if (a.tag !== undefined && a.tag !== null && a.tag !== '') {
    const raw = Array.isArray(a.tag) ? a.tag : [a.tag];
    if (!raw.every(x => typeof x === 'string')) throw new Bad('bad-request', 'tag must be text');
    const tags = normTags(raw).slice(0, 20);
    if (tags.length) o.tags = tags;
  }
  return o;
}

/** Only names and decisions go into the audit log: never text, notes or tokens. */
function auditDetail(op: string, a: Record<string, unknown>): Record<string, unknown> {
  // M36: an IDEA's id and the action, never its name, meaning or quote
  if (op === 'idea') {
    const d: Record<string, unknown> = {};
    for (const k of ['action', 'id', 'item', 'into', 'from', 'parent', 'run']) if (typeof a[k] === 'number' || (typeof a[k] === 'string' && /^[\w-]{1,20}$/.test(a[k] as string))) d[k] = a[k];
    if (Array.isArray(a.pairs)) d.pairs = a.pairs.length;
    if (Array.isArray(a.ideas)) d.ideas = a.ideas.length;              // M37 decide: how many, never names
    return d;
  }
  const keep = ['id', 'name', 'action', 'route', 'category', 'yes', 'usd', 'role', 'connector', 'estimate', 'job', 'item', 'group', 'principal', 'source', 'sees_private', 'may_research', 'external_models', 'accepts_research', 'check'];
  const d: Record<string, unknown> = {};
  for (const k of keep) if (a[k] !== undefined && (typeof a[k] !== 'string' || (a[k] as string).length <= 80)) d[k] = a[k];
  if (op === 'research' && typeof a.url === 'string') d.url = true;   // that a link was given, not which
  return d;
}

export class Api {
  constructor(private d: ApiDeps) {}
  private itemChat?: ItemChat;
  private get chat(): ItemChat {
    return this.itemChat ??= new ItemChat({ store: this.d.store, budget: this.d.budget, call: this.d.chatCall, model: this.d.chatModel ?? '',
      maxChars: this.d.chatMaxChars ?? 12000 });
  }

  /** The operations this principal may call (the help answer). */
  allowed(p: Principal): string[] { return Object.keys(OPS).filter(op => may(p, op)); }

  async call(p: Principal, op: string, args: Record<string, unknown> = {}, surface: Surface = 'api'): Promise<ApiResult> {
    if (!OPS[op]) return { ok: false, error: 'bad-request', message: `unknown operation ${op.slice(0, 40)}; try help` };
    if (p.role === 'none') {
      // D57: an agent with no grant may do nothing; every refusal is audited so the owner sees who asked
      await this.d.store.access.audit(p.name, 'denied', op, { why: 'no grant' }).catch(() => {});
      return { ok: false, error: 'denied', message: `${op} needs a grant: mmx agent grant '${p.name}' [group:<g>] [--add] [--research]` };
    }
    if (!may(p, op)) {
      const ownerConfirm = op === 'confirm' && args && typeof args.item === 'number'
        && (args.action === 'dismiss' || args.action === 'retry');
      if (!ownerConfirm) {
        if (OPS[op].length === 1 || p.grant) await this.d.store.access.audit(p.name, 'denied', op).catch(() => {});
        return { ok: false, error: 'denied', message: `${op} is not allowed for ${p.role}` };
      }
    }
    const refused = grantRefusal(p, op, args ?? {});
    if (refused) {
      await this.d.store.access.audit(p.name, 'denied', op, { why: refused }).catch(() => {});
      return { ok: false, error: 'denied', message: refused };
    }
    try {
      const data = await this.run(p, op, args ?? {}, surface);
      const ideaRead = (op === 'idea' && ['get', 'suggestions', 'proposals', 'suggest-status'].includes(String(args?.action ?? '')))
        || (op === 'rewrite' && (args?.action ?? 'estimate') === 'estimate')   // M38: an estimate is a read
        || (op === 'noindexpass' && args?.yes !== true)                       // M43: a dry run is a read
        || (op === 'refcleanup' && args?.yes !== true)                       // M42: a dry run is a read
        || (op === 'reindex' && args?.yes !== true);                         // M47: a dry run is a read
      if (AUDITED.has(op) && !ideaRead) await this.d.store.access.audit(p.name, op, op === 'idea' ? null : target(args), auditDetail(op, args ?? {}));
      return { ok: true, data };
    } catch (e) {
      if (e instanceof Bad) return { ok: false, error: e.code, message: e.message };
      this.d.log?.(`api ${op}: ${(e as Error).message}`);
      return { ok: false, error: 'failed', message: `${op} failed` };
    }
  }

  /**
   * "Review N filtered items": the first `limit` items of a feed query string (the feed page's own keys),
   * in its order, through the same feed/search path the page uses: exactly what the feed shows.
   */
  private async filtered(p: Principal, filter: string, limit: number): Promise<{ filter: string; limit: number; ids: number[] }> {
    const qs = new URLSearchParams(filter.trim().replace(/^[^?]*\?/, ''));
    const a: Record<string, unknown> = {};
    for (const [k, v] of qs) {
      if (k === 'page') continue;
      if (!FILTER_KEYS.includes(k)) throw new Bad('bad-request', `filter: ${k.slice(0, 40)} is not a feed filter (${FILTER_KEYS.join(', ')})`);
      if (v === '') continue;
      // the feed takes several tags (an item must have all of them): every one is kept, not only the last
      if (k === 'tag') a.tag = [...((a.tag as string[] | undefined) ?? []), v];
      else a[k] = v;
    }
    if (a.unread !== undefined) { if (bool(a, 'unread')) a.read = 'false'; delete a.unread; }
    const o = filters(a, p);
    if (a.tag !== undefined && !o.tags?.length) throw new Bad('bad-request', 'filter: tag is not a tag name');
    // M36: as for the feed, a person's own IDEA (filters() refuses anyone else; another owner's id is not there)
    if (o.idea !== undefined && !(await this.d.store.ideas.get(p.user, o.idea))) throw new Bad('not-found', `no IDEA ${o.idea}`);
    const q = str(a, 'q', false)?.trim();
    const ord = str(a, 'order', false) ?? '';
    if (ord && !(q ? ['relevant', 'newest', 'important'] : ['newest', 'important']).includes(ord)) throw new Bad('bad-request', `filter: order is ${q ? 'relevant, ' : ''}newest or important`);
    const order = (ord || (q ? 'relevant' : 'newest')) as 'relevant' | 'newest' | 'important';
    const ids: number[] = [];
    for (let off = 0; ids.length < limit; off += 100) {
      const page = Math.min(100, limit - ids.length);
      const hits = q ? await search(this.d.store, p, q, { ...o, order, limit: page, offset: off }, this.embedFor(p), this.weights)
        : await feed(this.d.store, p, { ...o, order: order as 'newest' | 'important', limit: page, offset: off });
      for (const h of hits) if (!ids.includes(h.id)) ids.push(h.id);
      if (hits.length < page) break;
    }
    const canon = new URLSearchParams(Object.entries(a).flatMap(([k, v]) => Array.isArray(v) ? v.map(x => [k, String(x)]) : [[k, String(v)]])).toString();
    return { filter: canon, limit, ids: ids.slice(0, limit) };
  }

  private async item(p: Principal, a: Record<string, unknown>) {
    const id = num(a, 'id')!;
    const it = await this.d.store.items.get(p, id);
    if (!it) throw new Bad('not-found', `no item ${id}`);
    return it;
  }

  private async run(p: Principal, op: string, a: Record<string, unknown>, surface: Surface): Promise<unknown> {
    const { store } = this.d;
    // M36: idea=<id> is the caller's own IDEA; another owner's id gets the same answer as a wrong one
    if (a.idea !== undefined && a.idea !== null && a.idea !== '' && ['feed', 'search', 'facets', 'ideas'].includes(op)) {
      if (!isPerson(p)) throw new Bad('denied', 'the idea filter is for a person');
      if (!(await store.ideas.get(p.user, Number(a.idea)))) throw new Bad('not-found', `no IDEA ${String(a.idea).slice(0, 20)}`);
    }
    switch (op) {
      // who is asking and what they may do (the web shows it as "signed in as"; M26 T4)
      case 'help': return { operations: this.allowed(p), you: { name: p.name, role: p.role, sees_private: p.seesPrivate, may_research: p.mayResearch } };

      // ---- add ----
      case 'add': {
        const text = str(a, 'text')!;
        const category = await this.validCategory(str(a, 'category', false));
        const research = bool(a, 'research') ?? false;
        const deep = bool(a, 'deep') ?? false;
        if (research && deep && p.mayResearch) {
          const used = await this.d.budget.used();
          if (used) throw new Bad('denied', used);
        }
        const body = JSON.stringify({
          text, title: str(a, 'title', false), note: str(a, 'note', false),
          research, deep, surface,
          addId: str(a, 'add_id', false) ?? randomBytes(6).toString('hex'), by: p.name,
        });
        const r = await this.deliver('note', body, p);
        if (category && r.id && r.seen && r.status !== 'refused') await this.setCategory(r.id, category, p.name);   // new, or one the caller sees
        return this.delivered(r);
      }
      case 'link': return this.link(p, str(a, 'url')!, bool(a, 'research') ?? false, str(a, 'note', false), surface, str(a, 'title', false), str(a, 'category', false), bool(a, 'deep') ?? false);
      case 'research': {
        if (a.url !== undefined) return this.link(p, str(a, 'url')!, true, str(a, 'note', false), surface, str(a, 'title', false), str(a, 'category', false), bool(a, 'deep') ?? false);
        if (a.pick !== undefined) return this.pickCandidates(p, await this.item(p, a), a.pick);   // M53: the owner's pick
        if (bool(a, 'dismiss')) {
          // a suggestion (or a failed run) the owner does not want: it goes, no research runs, the note stays (art. 4)
          const it = await this.item(p, a);
          if (p.role !== 'admin' && it.owner !== p.user) throw new Bad('denied', 'only the owner or an admin may dismiss');
          if (!await store.requests.dismiss(it.id)) throw new Bad('bad-request', 'item is not a suggested, failed or capped request');
          return { id: it.id, research: 'dismissed' };
        }
        return this.researchItem(p, await this.item(p, a), str(a, 'how', false), bool(a, 'deep') ?? false);
      }
      case 'research-runs': return store.requests.active(p.user, num(a, 'limit', false) ?? 50);
      case 'held': return (await store.items.heldItems(p, num(a, 'limit', false) ?? 50)).map(it => ({ ...brief(it), scan_hits: (it.extra as any)?.ingest?.scan_hits ?? [] }));
      case 'suggestions': return (await store.items.suggestions(p, num(a, 'limit', false) ?? 50)).map(brief);
      case 'folder': {
        const name = str(a, 'name')!;
        if (!['junk', 'unclear', 'proposals'].includes(name)) throw new Bad('bad-request', 'folder is junk, unclear or proposals');
        return (await store.items.folder(p, name, num(a, 'limit', false) ?? 50)).map(brief);
      }

      // ---- find ----
      case 'search': {
        const order = str(a, 'order', false);
        if (order && order !== 'relevant' && order !== 'newest' && order !== 'important') throw new Bad('bad-request', 'order is relevant, newest or important');
        const includeAll = bool(a, 'all') ?? false;
        const opts = { ...filters(a, p), order: (order as 'relevant' | 'newest' | 'important') ?? 'relevant', ...(includeAll ? { includeAll: true } : {}) };
        if (bool(a, 'with_reason')) { const r = await searchWithReason(store, p, str(a, 'q')!, opts, this.embedFor(p), this.weights); return { ...r, hits: await this.withIdeas(p, r.hits) }; }
        return this.withIdeas(p, await search(store, p, str(a, 'q')!, opts, this.embedFor(p), this.weights));
      }
      case 'feed': {
        const order = str(a, 'order', false);
        if (order && order !== 'newest' && order !== 'important') throw new Bad('bad-request', 'order is newest or important');
        return this.withIdeas(p, await feed(store, p, { ...filters(a, p), order: (order as 'newest' | 'important') ?? 'newest' }));
      }
      case 'get': {
        const it = await this.item(p, a);
        const [votes, src, rJobs, rawRefs] = await Promise.all([
          store.votes.tally(p.user, it.id),
          store.sources.get(it.source),
          store.jobs.researchForItems([it.id]),
          it.kind === 'report' ? store.references.ofReport(it.id) : Promise.resolve([]),
        ]);
        const fallbackRefs = !rawRefs.length && it.kind === 'report' && Array.isArray((it.extra as any)?.citations)
          ? ((it.extra as any).citations as any[])
              .filter(c => c && typeof c.url === 'string')
              .map((c, i) => ({
                n: i + 1,
                url: String(c.url),
                title: typeof c.title === 'string' ? c.title : '',
                read_at: typeof c.read_at === 'string' ? c.read_at : null,
                passages: Array.isArray(c.passages) ? c.passages.map((x: unknown) => String(x ?? '')) : [],
                item_id: Number.isSafeInteger(Number(c.item_id)) && Number(c.item_id) > 0 ? Number(c.item_id) : null,
                ...(typeof c.picked_from === 'string' && c.picked_from ? { picked_from: c.picked_from } : {}),
              }))
          : [];
        const references = await maskReferences(store, p, rawRefs.length ? rawRefs : fallbackRefs);
        const source_title = typeof src?.settings?.title === 'string' && src.settings.title ? src.settings.title : (BUILTIN_SOURCE_TITLES[it.source] ?? null);
        const rj = rJobs.get(it.id);
        const research_job = rj
          ? { ...(p.role === 'admin' ? { id: rj.id } : {}), state: rj.state, wait_reason: rj.wait_reason, error: rj.error ? rj.error.slice(0, 160) : null }
          : null;
        return {
          ...it, source_title, categories: listOf((it.extra as any)?.enrich?.categorize),
          state: await store.items.userState(p.user, it.id), votes, demoted: isDemoted(votes),
          originals: await store.items.originals(p, it.id),
          ...(references.length ? { references } : {}),
          ...(research_job ? { research_job } : {}),
          ...(await this.itemIdeas(p, it.id)),
        };
      }
      case 'original': {
        const it = await this.item(p, a);
        const bytes = await store.items.originalBytes(p, it.id);
        if (!bytes) throw new Bad('not-found', `no original for ${it.id}`);
        try { return { id: it.id, size: bytes.length, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
        catch { return { id: it.id, size: bytes.length, base64: Buffer.from(bytes).toString('base64') }; }
      }
      // ---- M50, D73: "work with document", the caller's own chat about one item they may see ----
      case 'chatitem': {
        const it = await this.item(p, a);
        try {
          return await this.chat.turn(p, it.id, { text: str(a, 'text', false), action: str(a, 'action', false) });
        } catch (e) { if (e instanceof ChatInputError) throw new Bad(e.code, e.message); throw e; }
      }
      case 'chathistory': { const it = await this.item(p, a); return { turns: await store.chat.thread(it.id, p.user) }; }
      case 'chatclear': { const it = await this.item(p, a); return { cleared: await store.chat.clear(it.id, p.user) }; }
      case 'chatsave': {
        const it = await this.item(p, a);
        const turn = num(a, 'turn')!;
        const t = await store.chat.turn(it.id, p.user, turn);
        if (!t || t.role !== 'assistant') throw new Bad('not-found', `no answer ${turn} in your chat on item ${it.id}`);
        // a related list names other items, some perhaps kept from external models: a note of it would be enriched
        if (t.action === 'related') throw new Bad('bad-request', 'a related list is not saved as a note; open the items instead');
        const label = t.action ? ({ summarize: 'Summary', related: 'Related', tasks: 'Tasks', reply: 'Reply draft', wiki: 'Wiki draft' } as const)[t.action] : 'Answer';
        const body = JSON.stringify({ text: t.text, title: `${label}: ${it.title}`.slice(0, 200), surface, addId: `chat-${t.id}`, by: p.name, chat: { item: it.id, turn: t.id } });
        const r = await this.deliver('note', body, p);
        if (!r.id || !r.seen) throw new Bad('failed', 'the note was not stored');
        return { note_id: r.id };
      }
      case 'similar': { const it = await this.item(p, a); return similar(store, p, it.id, num(a, 'k', false) ?? 10, this.weights.digestWeight); }
      case 'related': { const it = await this.item(p, a); return this.withIdeas(p, await related(store, p, it.id, num(a, 'k', false) ?? 10)); }
      case 'duplicates': { const it = await this.item(p, a); return store.items.duplicates(p, it.id, num(a, 'k', false) ?? 20); }
      case 'facets': {
        const q = str(a, 'q', false);
        return store.items.facets(p, { ...filters(a, p), ...(q ? { q } : {}) });
      }
      case 'tags': {
        // M33 /tags: every tag the caller may see, with count and first seen
        const sort = str(a, 'sort', false) ?? 'count';
        if (!['count', 'name', 'newest'].includes(sort)) throw new Bad('bad-request', 'sort is count, name or newest');
        const limit = num(a, 'limit', false) ?? 100, offset = num(a, 'offset', false) ?? 0;
        if (limit < 1 || limit > 500 || offset < 0) throw new Bad('bad-request', 'limit is 1 to 500, offset 0 or more');
        return store.items.tags(p, { sort: sort as 'count' | 'name' | 'newest', prefix: str(a, 'prefix', false), limit, offset });
      }
      case 'runs': {
        const it = await this.item(p, a);
        const rows = await store.runs.ofItem(it.id);
        return Promise.all(rows.map(async r => {
          const [cost, rep, refs] = await Promise.all([
            store.runs.cost(r.id),
            r.report_item !== null ? store.items.get(p, r.report_item) : Promise.resolve(null),
            Promise.all((r.refs ?? []).map(async ref => {
              const refItem = await store.items.get(p, ref.item_id);
              return refItem ? { ...ref, title: refItem.title } : null;
            })),
          ]);
          const citesCount = rep && Array.isArray((rep.extra as any)?.citations) ? (rep.extra as any).citations.length : null;
          return {
            ...r,
            report_item: rep ? r.report_item : null,
            report_title: rep ? rep.title : null,
            report_created_at: rep ? rep.created_at : null,
            report_citations_count: citesCount,
            refs: refs.filter((x): x is { item_id: number; url: string; title: string } => x !== null),
            cost_usd: Math.round(cost * 1e6) / 1e6,
          };
        }));
      }
      case 'status': {
        const st = await status(store, this.d.budget, p);
        if (p.role !== 'admin') return st;
        const recat_per_item_usd = await costPerItem(store, this.d.recategorizePack ?? 1);
        return { ...st, recat_per_item_usd, ...(isPerson(p) ? { idea_suggestions: await this.ideasSvc.suggestionCount(p) } : {}) };
      }

      // ---- votes (M29): one per person on the document; `none` takes it back ----
      case 'vote': {
        const it = await this.item(p, a);
        const value = typeof a.value === 'string' ? a.value : undefined;
        if (value !== 'up' && value !== 'down' && value !== 'none') throw new Bad('bad-request', 'value is up, down or none');
        await store.votes.set(p.user, it.id, value === 'none' ? null : value);
        const votes = await store.votes.tally(p.user, it.id);
        return { id: it.id, votes, starred: (await store.items.userState(p.user, it.id)).starred, demoted: isDemoted(votes) };
      }

      // ---- mark ----
      case 'mark': {
        const read = bool(a, 'read'); const starred = bool(a, 'starred');
        if (read === undefined && starred === undefined) throw new Bad('bad-request', 'give read or starred');
        if (Array.isArray(a.ids)) {
          if (!a.ids.length || a.ids.length > 100) throw new Bad('bad-request', 'ids must have 1 to 100 items');
          const seen = new Set<number>();
          const ids: number[] = [];
          for (const raw of a.ids) {
            const n = typeof raw === 'number' ? raw : Number(raw);
            if (!Number.isInteger(n) || n <= 0) throw new Bad('bad-request', 'ids must be positive integers');
            if (!seen.has(n)) { seen.add(n); ids.push(n); }
          }
          const marked: number[] = [];
          for (const id of ids) {
            const it = await store.items.get(p, id);
            if (!it) continue; // skip invisible or non-existent ids silently
            await store.items.setUserState(p.user, it.id, { read, starred });
            marked.push(it.id);
          }
          return { marked: marked.length, ids: marked, ...(read !== undefined ? { read } : {}), ...(starred !== undefined ? { starred } : {}) };
        }
        const it = await this.item(p, a);
        await store.items.setUserState(p.user, it.id, { read, starred });
        return store.items.userState(p.user, it.id);
      }
      case 'route': {
        const it = await this.item(p, a);
        const route = str(a, 'route')!;
        if (!(ROUTES as readonly string[]).includes(route)) throw new Bad('bad-request', `route is one of ${ROUTES.join(', ')}`);
        const before = await store.items.internal(it.id);
        await store.items.setRoute(it.id, route, { by: p.name }, true);   // a person's route sticks (H50)
        // M43, D74: junk or unclear decided as content comes into the index: its enrich is queued at once
        const now = await store.items.internal(it.id);
        if (before && now && (before.route === 'ignore' || before.route === 'unclear') && (route === 'content' || route === 'research-suggested') && isIndexable(now)) {
          return { id: it.id, route, ...(await this.queueEnrich(now, p)) };
        }
        const extra = it.extra as Record<string, unknown>;
        const reportId = typeof extra?.replaced_by === 'number' ? extra.replaced_by : null;
        const hasRun = (await store.runs.ofItem(it.id)).length > 0;
        const note = route === 'research-suggested' && (reportId || hasRun)
          ? `route set; it already has ${reportId ? `a report (#${reportId})` : 'a research run'}; use "research again" to run it again`
          : undefined;
        return { id: it.id, route, ...(note ? { note } : {}), ...(now?.noindex ? { noindex: now.noindex } : {}) };
      }
      // ---- M43: out of the index and back, by the item's owner or an admin ----
      case 'noindex': case 'index': {
        const it = await this.item(p, a);
        if (p.role !== 'admin' && it.owner !== p.user) throw new Bad('denied', `only its owner or an admin can ${op} an item`);
        const cur = (await store.items.internal(it.id))!;
        if (op === 'noindex') {
          if (cur.noindex) return { id: it.id, noindex: cur.noindex, chunks_deleted: 0, note: 'not indexed already' };
          const r = await store.items.setNoindex(it.id, 'manual', p.name);
          return { id: it.id, noindex: 'manual', chunks_deleted: r?.chunks ?? 0 };
        }
        if (cur.noindex === 'request') {
          // D68: the planner's reading is undone by a person; a request someone typed stays a request
          const ex = cur.extra as { decided?: { as?: string }; noindex?: { by?: string } };
          if (ex.decided?.as !== 'request' || ex.noindex?.by !== DECIDE_STEP) throw new Bad('bad-request', REQUEST_NOT_DOCUMENT);
          const { stopped } = await store.items.undoDecidedRequest(it.id, p.name);
          const now = (await store.items.internal(it.id))!;
          return { id: it.id, noindex: null, was: 'decided request', run: stopped ? 'stopped' : 'kept', ...(await this.queueEnrich(now, p)) };
        }
        if (!cur.noindex && cur.route !== 'ignore') return { id: it.id, noindex: null, note: 'indexed already' };
        // junk becomes content by this choice (a person's route sticks); a person's own flag simply goes
        if (cur.route === 'ignore' || cur.route === 'unclear') await store.items.setRoute(it.id, 'content', { by: p.name }, true);
        if (cur.noindex) await store.items.setNoindex(it.id, null, p.name);
        const now = (await store.items.internal(it.id))!;
        return { id: it.id, noindex: null, ...(await this.queueEnrich(now, p)) };
      }
      // M43, once: stored requests and junk out of the index; without yes the counts only (a dry run). Nothing paid.
      case 'noindexpass': {
        const apply = bool(a, 'yes') === true;
        const counts = await store.items.noindexPass({ apply });
        if (apply) this.d.log?.(`noindex-pass by ${p.name}: ${JSON.stringify(counts)}`);
        const decideUsd = Number((counts.unclear * (ESTIMATE_USD.decide ?? 0.002)).toFixed(4));   // stored Unclear goes to decide
        return { applied: apply, ...counts, decide_usd: decideUsd, ...(apply ? { decide_queued: counts.unclear } : { apply: 'mmx admin noindex-pass --yes' }) };
      }
      case 'category': {
        const it = await this.item(p, a);
        const category = (await this.validCategory(str(a, 'category')!))!;
        await this.setCategory(it.id, category, p.name);   // a person's category sticks (H50)
        const now = await store.items.get(p, it.id);
        return { id: it.id, category, categories: listOf((now?.extra as any)?.enrich?.categorize) };
      }
      // ---- M38: rewrite an item into clean Markdown (estimate, go, undo); owner or admin, checked in the core ----
      case 'rewrite': {
        const action = str(a, 'action', false) ?? 'estimate';
        const id = num(a, 'id')!;
        try {
          if (action === 'estimate') return await rewriteEstimate(store, p, id, a);
          if (action === 'go') {
            // the job would wait for tomorrow: say so now, in numbers, with the way out (a retry after raising it works)
            const est = await rewriteEstimate(store, p, id, a);
            const over = est.eligible ? await this.d.budget.wouldPass(est.cost_usd, 'this rewrite') : null;
            if (over) throw new Bad('bad-request', over);
            return await rewriteGo(store, p, id, a, this.d.wake);
          }
          if (action === 'undo') return await rewriteUndo(store, p, id);
        } catch (e) { if (e instanceof RewriteBad) throw new Bad(e.code, e.message); throw e; }
        throw new Bad('bad-request', 'action is estimate, go or undo');
      }
      case 'archive': {
        const it = await this.item(p, a);
        await store.items.archive(it.id);
        // a request is archived from the start (M39), so the strip cannot read "archived": archiving it by hand
        // dismisses its open suggestion or failure (a queued or running run is not touched); the note stays
        await store.requests.dismiss(it.id);
        return { id: it.id, archived: true };
      }
      case 'unarchive': { const it = await this.item(p, a); await store.items.unarchive(it.id); return { id: it.id, archived: false }; }
      case 'undo': {
        const it = await this.item(p, a);
        const raw = await store.items.internal(it.id);
        if (!raw) throw new Bad('not-found', `item ${it.id} not found`);
        const age = Date.now() - new Date(raw.created_at).getTime();
        if (age > 600_000) throw new Bad('bad-request', 'Too late to undo; use archive.');
        if (raw.research_marker) {
          const { stopped } = await store.items.undoRequest(it.id);
          if (!stopped) throw new Bad('bad-request', 'Research already started; it will report.');
          return { id: it.id, undone: true, kind: 'request', stopped: true };
        }
        const { dropped } = await store.items.undoSaved(it.id);
        return { id: it.id, undone: true, kind: 'saved', jobs_dropped: dropped };
      }
      case 'trace': {
        const t = await trace(store, this.d.owner, num(a, 'id')!);
        if (!t) throw new Bad('not-found', `no item ${a.id}`);
        return t;
      }
      case 'usage': return { ...(await this.d.budget.state()), days: await store.usage.summary(num(a, 'days', false) ?? 7) };

      // ---- sources ----
      case 'sources': {
        const kinds = this.d.connectors.all();
        const [held, stuck] = await Promise.all([store.sources.heldCounts(), store.sources.heldStuckCounts()]);
        const sources = (await store.sources.list()).map(s => {
          const n = held.get(s.name) ?? 0;
          const st = stuck.get(s.name) ?? 0;
          return { ...s, ...(n > 0 ? { held_deliveries: n } : {}), ...(st > 0 ? { held_stuck: st } : {}) };
        });
        return { sources, connectors: kinds.map(c => ({ name: c.name, help: c.help, settings: c.settings, can: c.can })) };
      }
      case 'source': return this.source(p, a);

      // ---- confirm ----
      case 'confirm': {
        const yes = bool(a, 'yes');
        if (a.estimate !== undefined) {
          if (yes === undefined) throw new Bad('bad-request', 'give yes=true or yes=false');
          if (await store.ideaRuns.isRun(num(a, 'estimate')!)) throw new Bad('bad-request', 'an IDEAs run starts or stops only through idea suggest-go or suggest-stop, by its person');
          const n = await store.sources.decide(num(a, 'estimate')!, yes, p.name);
          if (yes && n) this.d.wake?.();
          return { estimate: a.estimate, jobs: n, state: yes ? 'confirmed' : 'declined' };
        }
        if (a.job !== undefined) {
          const action = str(a, 'action')!;
          const id = num(a, 'job')!;
          const done = action === 'retry' ? await store.jobs.retry(id) : action === 'drop' ? await store.jobs.drop(id) : null;
          if (done === null) throw new Bad('bad-request', 'action is retry or drop');
          if (!done) throw new Bad('not-found', `no parked job ${id}`);
          if (action === 'retry') this.d.wake?.();
          return { job: id, action };
        }
        if (a.item !== undefined) {
          const action = str(a, 'action')!;
          const id = num(a, 'item')!;
          const it = await store.items.get(p, id);
          if (!it) throw new Bad('not-found', `no item ${id}`);
          if (action === 'release') { await store.items.setHeld(id, false); return { item: id, held: false }; }
          if (action === 'purge') { await store.items.purge(id); return { item: id, purged: true }; }
          if (action === 'dismiss' || action === 'retry') {
            if (p.role !== 'admin' && it.owner !== p.user) throw new Bad('denied', 'only the owner or an admin may dismiss or retry');
          }
          if (action === 'dismiss') {
            if (!await store.requests.dismiss(id)) throw new Bad('bad-request', 'item is not a suggested, failed or capped request');
            return { item: id, research: 'dismissed' };
          }
          if (action === 'retry') {
            const rs = ((await store.items.internal(id))?.extra as { research?: { state?: string; report?: unknown } } | undefined)?.research;
            if (rs?.state === 'capped' && rs.report != null) throw new Bad('bad-request', `its research is done: the report is item ${rs.report}; use Research again to run it once more`);
            if (rs?.state === 'forked') throw new Bad('bad-request', `its research was split: see item ${rs.report}; use Research again on one of its parts`);
            if (!await store.requests.retry(id)) throw new Bad('bad-request', 'item is not a failed or capped request');
            await store.jobs.add(id, 'research', 1);
            this.d.wake?.();
            return { item: id, research: 'queued' };
          }
          throw new Bad('bad-request', 'action is release, purge, dismiss or retry');
        }
        if (a.suggestion !== undefined) return this.run(p, 'research', { id: a.suggestion, how: a.how }, surface);
        throw new Bad('bad-request', 'give estimate, job, item or suggestion');
      }
      case 'purge': {
        const id = num(a, 'id')!;
        if (!(await store.items.get(p, id))) throw new Bad('not-found', `no item ${id}`);
        await store.items.purge(id);
        return { id, purged: true };
      }

      // ---- access ----
      case 'token': {
        const action = str(a, 'action')!;
        if (action === 'issue') {
          const role = str(a, 'role')! as Role;
          if (!(ROLES as readonly string[]).includes(role) || role === 'upstream') throw new Bad('bad-request', `role is one of ${ROLES.filter(r => r !== 'upstream').join(', ')}`);
          try { return await this.d.access.issue(str(a, 'name')!, role, str(a, 'label', false) ?? ''); }
          catch (e) { throw new Bad('bad-request', (e as Error).message); }
        }
        if (action === 'revoke') {
          if (!(await store.access.revoke(str(a, 'id')!))) throw new Bad('not-found', 'no such token');
          return { revoked: a.id };
        }
        throw new Bad('bad-request', 'action is issue or revoke');
      }
      case 'principals': return store.access.principals();
      case 'scope': {
        const name = str(a, 'name')!;
        const ok = await store.access.setScope(name, { sees_private: bool(a, 'sees_private'), may_research: bool(a, 'may_research') });
        if (!ok) throw new Bad('not-found', `no principal ${name}`);
        return store.access.principal(name);
      }
      case 'settings': {
        const action = str(a, 'action')!;
        if (action === 'languages') {
          const set = a.set;
          if (set !== undefined) {
            // write: in-person admin → owner key; client → itself; agent/#/unknown → denied
            const inPerson = p.role === 'admin' && !p.name.startsWith('#');
            if (!inPerson && p.role !== 'client') throw new Bad('denied', 'only the owner or a client may set languages');
            const writeKey = inPerson ? this.d.owner : p.name;
            if (!Array.isArray(set)) throw new Bad('bad-request', 'set must be an array of language codes');
            const v = validateLanguages(set as string[]);
            if (!v.ok) throw new Bad('bad-request', v.reason);
            const updated = await store.access.setLanguages(writeKey, v.codes);
            if (!updated) {
              await store.access.upsertPrincipal({ name: writeKey, user_name: p.user, role: p.role, sees_private: p.seesPrivate, may_research: p.mayResearch });
              await store.access.setLanguages(writeKey, v.codes);
            }
            return { languages: v.codes };
          }
          // read: in-person admin → owner key (same list); agent/# → its own row; client → itself
          const inPersonRead = p.role === 'admin' && !p.name.startsWith('#');
          const readKey = inPersonRead ? this.d.owner : p.name;
          return { languages: await store.access.languages(readKey) };
        }
        throw new Bad('bad-request', 'unknown settings action');
      }
      case 'audit': return store.access.auditLog(num(a, 'limit', false) ?? 50, num(a, 'before', false) ?? null);

      // ---- groups (M28, admin only) ----
      case 'groups': {
        if (a.item !== undefined) return { groups: await store.groups.groupsOfItem(num(a, 'item')!), all: await store.groups.list() };
        if (a.source !== undefined) return { groups: await store.groups.groupsOfSource(str(a, 'source')!), all: await store.groups.list() };
        return store.groups.list();
      }
      case 'group': return this.groupOp(p, a);
      case 'agent': return this.agentOp(p, a);
      case 'ideas': return this.ideasOp(p, a);
      case 'idea': return this.ideaOp(p, a);
      case 'share': return this.shareOp(p, a);

      // ---- resummarize (M32, admin only) ----
      case 'resummarize': {
        const current = instrId(SUMMARIZE);
        const source = str(a, 'source', false);
        if (a.sample !== undefined) {
          const sampleN = num(a, 'sample', true)!;
          if (!Number.isInteger(sampleN) || sampleN < 1 || sampleN > 20) throw new Bad('bad-request', 'sample is an integer between 1 and 20');
          if (!this.d.sampleSummarize) throw new Bad('failed', 'sample preview is not available on this surface');
          const rows = await store.items.staleSummaries(current, { source, limit: sampleN });
          const samples: Record<string, unknown>[] = new Array(rows.length);
          let nextIdx = 0;
          const workerCount = Math.min(4, rows.length);
          await Promise.all(Array.from({ length: workerCount }, async () => {
            while (nextIdx < rows.length) {
              const i = nextIdx++;
              const it = rows[i];
              const oldSum = (it.extra as any)?.enrich?.summarize ?? {};
              const next = await this.d.sampleSummarize!({ id: it.id, kind: it.kind, title: it.title, body: it.body });
              const cleaned = cleanSummary(next.title, next.summary ?? '', it.title);
              samples[i] = {
                id: it.id,
                source: it.source,
                title: it.title,
                old_instruction: oldSum.instruction ?? null,
                old_title: oldSum.title ?? null,
                old_summary: oldSum.summary ?? '',
                new_title: next.title,
                new_summary: cleaned,
                new_first_sentence: firstSentence(cleaned),
                tags: next.tags,
                model: next.model,
              };
            }
          }));
          return { mode: 'sample', stored: false, instruction: current, count: samples.length, samples };
        }
        const lim = num(a, 'limit', false) ?? 500;
        if (lim < 1 || lim > 2000) throw new Bad('bad-request', 'limit is between 1 and 2000');
        const rows = await store.items.staleSummaries(current, { source, limit: Math.trunc(lim) });
        if (!rows.length) {
          return { estimate: null, items: 0, calls: 0, cost_usd: 0, instruction: current, state: 'nothing-stale' };
        }
        const estId = await store.sources.openEstimate(source ?? 'resummarize', `resummarize:${current}`);
        await store.items.holdJobs(rows.map(r => r.id), 'enrich', estId, -1);
        const costUsd = rows.length * (ESTIMATE_USD.enrich ?? 0.003);
        await store.sources.addToEstimate(estId, rows.length, rows.length, costUsd);
        return {
          estimate: estId,
          items: rows.length,
          calls: rows.length,
          cost_usd: Number(costUsd.toFixed(4)),
          cost_label: upTo(costUsd),
          instruction: current,
          state: 'waiting',
        };
      }

      // ---- ops ----
      case 'limit': {
        const usd = num(a, 'usd')!;
        if (usd < 0 || usd > 1000) throw new Bad('bad-request', 'usd is between 0 and 1000');
        await store.setMeta('daily_usd', String(usd));
        this.d.setDailyLimit?.(usd);
        if (usd > 0) this.d.wake?.();
        return { daily_limit_usd: usd };
      }
      case 'backup': {
        if (bool(a, 'check')) { const r = await checkBackup(store); if (!r) throw new Bad('not-found', 'no backup yet'); return r; }
        if (!this.d.backupDir) throw new Bad('failed', 'no backup directory set');
        try {
          return await backup(store, this.d.backupDir, this.d.backupKeep ?? 7);
        } catch (e) {
          const msg = (e as Error).message;
          await this.d.alert?.('backup-failed', msg);
          throw new Bad('failed', msg);
        }
      }
      case 'golden': return this.golden(p, a);
      case 'categories': {
        const previewYaml = str(a, 'preview', false);
        if (previewYaml !== undefined) {
          const parsed = parseCategoriesYaml(previewYaml);
          if (!parsed.ok) throw new Bad('bad-request', parsed.error);
          const preview = await previewCategoryImpact(store, p, parsed.categories);
          return { categories: parsed.categories, yaml: formatCategoriesYaml(parsed.categories), preview };
        }
        const cats = await loadCategories(store);
        const raw = await store.getMeta(CATEGORIES_META_KEY);
        return { categories: cats, yaml: formatCategoriesYaml(cats), is_default: raw === null };
      }
      case 'setcategories': {
        const yaml = str(a, 'yaml')!;
        const parsed = parseCategoriesYaml(yaml);
        if (!parsed.ok) throw new Bad('bad-request', parsed.error);
        // M48: refuse removal if a source names the category
        const current = await loadCategories(store);
        const removed = Object.keys(current).filter(k => !(k in parsed.categories));
        if (removed.length) {
          const sources = await store.sources.list();
          for (const src of sources) {
            const s = src.settings as Record<string, unknown> | null;
            if (!s) continue;
            const srcCats = new Set([...(Array.isArray(s.categories) ? s.categories as string[] : []),
              ...Object.values((s.category_rules ?? {}) as Record<string, string[]>).flat()]);
            const blocked = removed.filter(c => srcCats.has(c));
            if (blocked.length) throw new Bad('bad-request', `cannot remove ${blocked.join(', ')}: used by source "${src.name}". Rename or change the source first.`);
          }
        }
        const preview = await previewCategoryImpact(store, p, parsed.categories);
        await store.tx(async tx => {
          await store.setMeta(CATEGORIES_META_KEY, JSON.stringify(parsed.categories), tx);
          await store.items.keepOnlyCategories(Object.keys(parsed.categories), tx);
        });
        const stopped = await stopActiveRuns(store, p.name);     // M31: a run made for the old list stops
        return { categories: parsed.categories, yaml: formatCategoriesYaml(parsed.categories), preview, ...(stopped ? { stopped_run: stopped } : {}) };
      }

      // ---- M31: categorize again ----
      case 'recategorize': {
        const source = str(a, 'source', false), category = str(a, 'category', false), sc = str(a, 'scope', false) ?? 'all';
        const filter = typeof a.filter === 'string' ? a.filter : undefined;
        if ([source, category, filter !== undefined ? 'f' : undefined, sc !== 'all' ? sc : undefined].filter(Boolean).length > 1) throw new Bad('bad-request', 'give one scope: all, uncategorized, low, source, category or filter');
        if (!['all', 'uncategorized', 'low'].includes(sc)) throw new Bad('bad-request', 'scope is all, uncategorized or low');
        const scope: RecatScope = filter !== undefined ? { kind: 'filter', ...(await this.filtered(p, filter, reviewLimit(a))) }
          : source ? { kind: 'source', source } : category ? { kind: 'category', category } : { kind: sc as 'all' | 'uncategorized' | 'low' };
        const reason = `recat:${scopeText(scope)}`;
        return serially(async () => {
        const active = await activeRun(store);
        if (active?.state === 'confirmed') return { ...(await runStatus(store, active.id)), note: 'a run is going: wait for it or stop it' };
        if (active && active.reason !== reason) throw new Bad('bad-request', `run ${active.id} (${active.reason.replace(/^recat:/, '')}) is waiting: confirm or stop it first`);
        if (active) return { ...(await runStatus(store, active.id)), note: 'this run is waiting for a confirm' };
        // research outputs follow their request: those whose request has categories take them now, free
        const inherited = await store.items.inheritCategories();
        const ids = await scopeIds(store, scope);
        const not_eligible = await notEligible(store, scope);
        if (!ids.length) return { run: null, scope: scopeText(scope), ...(scope.kind === 'filter' ? { selected: scope.ids.length } : {}), items: 0, cost_usd: 0, state: 'nothing', not_eligible, inherited };
        const per = await costPerItem(store, this.d.recategorizePack ?? 1);
        const cost = runCost(ids.length, per);
        const run = await store.sources.openEstimate(RECAT_SOURCE, reason);
        await store.items.holdJobs(ids, 'categorize', run, -1);
        await store.sources.addToEstimate(run, ids.length, ids.length, cost);
        const left = (await this.d.budget.state()).left_usd;
        const above = this.d.recategorizeConfirmAboveUsd ?? 1;
        let state = 'waiting';
        if (cost <= Math.min(left, above)) { await store.sources.decide(run, true, p.name); state = 'confirmed'; this.d.wake?.(); }
        return { run, scope: scopeText(scope), ...(scope.kind === 'filter' ? { selected: scope.ids.length } : {}), items: ids.length, calls: ids.length, cost_usd: cost, cost_label: upTo(cost), per_item_usd: per, state, not_eligible, inherited,
          ...(state === 'waiting' ? { reason: cost > left ? 'more than today\'s remaining budget' : `more than ${above} USD`, confirm: `confirm estimate ${run} yes` } : {}) };
        });
      }
      case 'researchmixed': {
        // M53: a heuristic over stored reports; it lists, the owner decides to split or archive (art. 7)
        const lim = Math.max(1, Math.min(num(a, 'limit', false) ?? 200, 1000));
        return { reports: await mixedReports(store, lim) };
      }
      case 'recatstatus': {
        const id = num(a, 'run', false) ?? (await activeRun(store))?.id
          ?? await latestRunId(store);
        const st = id ? await runStatus(store, id) : null;
        if (!st) throw new Bad('not-found', 'no re-categorize run');
        return st;
      }
      case 'recatstop': {
        const id = num(a, 'run')!;
        const dropped = await stopRun(store, id, 'stopped', p.name);
        const st = await runStatus(store, id);
        if (!st) throw new Bad('not-found', 'no such run');
        return { ...st, dropped };
      }
      case 'categorysuggest': {
        // counting is free; the call happens only with go (the admin's go), once per set of items and list
        const mode = str(a, 'mode', false) ?? 'new';
        if (mode !== 'new' && mode !== 'expand') throw new Bad('bad-request', 'mode is new or expand');
        const filter = typeof a.filter === 'string' ? await this.filtered(p, a.filter, reviewLimit(a)) : null;
        const sel = await selectForSuggest(store, { mode: mode as SuggestMode, ...(filter ? { ids: filter.ids } : {}) });
        const stored = await storedProposals(store);
        const cost = ESTIMATE_USD.suggest ?? 0.02;
        const base = { mode, ...(filter ? { scope: `filter: ${filter.filter || '(none)'}, ${filter.limit} items`, filtered: filter.ids.length } : {}),
          uncategorized: sel.uncategorized, low: sel.low, with_summary: sel.with_summary, not_summarized: sel.not_summarized,
          selected: sel.ids.length, cost_usd: cost, instruction: instrId(SUGGEST_CATEGORIES),
          categories: sel.stats, over_share: sel.big };
        const same = stored?.key === sel.key ? stored : null;
        if (!bool(a, 'go')) return { ...base, state: same ? 'ready' : sel.ids.length ? 'can-suggest' : 'nothing', ...(same ? { proposals: same } : {}) };
        if (same) return { ...base, state: 'ready', cached: true, proposals: same };
        if (!sel.ids.length) throw new Bad('bad-request', filter ? 'none of the filtered items is eligible with an AI summary'
          : mode === 'expand' ? 'no category holds over 30% of items (or none of its items has an AI summary)' : 'no uncategorized or weakly categorized item with an AI summary to suggest from');
        if (!this.d.suggestCategories) throw new Bad('failed', 'suggestions are not available on this surface');
        const over = await this.d.budget.wouldPass(cost, 'these suggestions');
        if (over) throw new Bad('failed', over);
        const r = await this.d.suggestCategories(suggestInput(sel));
        let checked;
        try { checked = checkProposals(r.text, sel.categories, sel.ids, { mode: sel.mode, stats: sel.stats }); } catch (e) { throw new Bad('failed', `${(e as Error).message}; nothing stored (spent ${r.cost.toFixed(4)} USD)`); }
        const pr = { key: sel.key, at: new Date().toISOString(), model: r.model, cost_usd: r.cost, sent: sel.ids, ...checked };
        await saveProposals(store, pr);
        return { ...base, state: 'ready', cached: false, proposals: pr };
      }
      case 'categoryproposals': {
        const pr = await storedProposals(store);
        if (!pr) throw new Bad('not-found', 'no proposals yet: run categorysuggest with go');
        const action = str(a, 'action', false);
        if (!action) return pr;
        if (action === 'accept' || action === 'reject') {
          const id = str(a, 'id')!;
          const item = [...pr.proposals, ...pr.renames, ...(pr.splits ?? [])].find(x => x.id === id);
          if (!item) throw new Bad('not-found', `no proposal ${id}`);
          if (item.state === 'applied') throw new Bad('bad-request', `${id} is already applied`);
          if (action === 'accept' && 'description' in item) {
            const name = str(a, 'name', false)?.trim(), description = str(a, 'description', false)?.trim();
            const next = { name: name || item.name, description: description || item.description };
            const bad = next.name in (await loadCategories(store)) ? 'already a category' : checkCategory(next.name, next.description);
            if (bad) throw new Bad('bad-request', `${next.name}: ${bad}`);
            Object.assign(item, next);
          }
          item.state = action === 'accept' ? 'accepted' : 'rejected';
          await saveProposals(store, pr);
          return pr;
        }
        if (action === 'apply') {
          // the accepted new names join the stored list; accepted renames and merges run; nothing is categorized yet
          const add = pr.proposals.filter(x => x.state === 'accepted');
          const moves = pr.renames.filter(x => x.state === 'accepted');
          const splits = (pr.splits ?? []).filter(x => x.state === 'accepted');
          if (!add.length && !moves.length && !splits.length) throw new Bad('bad-request', 'nothing accepted');
          const cats = await loadCategories(store);
          // a split adds its narrower categories; the split category stays, and its items are offered a re-categorize
          const newCats: { name: string; description: string }[] = [...add, ...splits.flatMap(x => x.into)];
          const clash = newCats.filter((x, i) => x.name in cats || newCats.findIndex(y => y.name === x.name) !== i).map(x => x.name);
          if (clash.length) throw new Bad('bad-request', `already categories: ${clash.join(', ')}`);
          if (newCats.length) {
            const parsed = parseCategoriesYaml(formatCategoriesYaml({ ...cats, ...Object.fromEntries(newCats.map(x => [x.name, x.description])) }));
            if (!parsed.ok) throw new Bad('bad-request', parsed.error);
            await store.setMeta(CATEGORIES_META_KEY, JSON.stringify(parsed.categories));
            for (const x of [...add, ...splits]) x.state = 'applied';
          }
          const renamed: string[] = [];
          for (const m of moves) {
            try { await renameCategories(store, m.from, m.to); m.state = 'applied'; renamed.push(`${m.from.join('+')} → ${m.to}`); }
            catch (e) { pr.dropped.push(`${m.id}: ${(e as Error).message}`); m.state = 'rejected'; }
          }
          await saveProposals(store, pr);
          const stopped = await stopActiveRuns(store, p.name);
          const offer = await scopeIds(store, { kind: 'uncategorized' });
          const per = await costPerItem(store, this.d.recategorizePack ?? 1);
          // offers only: each split category's items, re-categorized under the same estimate rule when asked
          const split_offers = [];
          for (const x of splits) {
            const n = (await scopeIds(store, { kind: 'category', category: x.category })).length;
            const c = runCost(n, per);
            split_offers.push({ recategorize: `category:${x.category}`, into: x.into.map(y => y.name), items: n, cost_usd: c, cost_label: upTo(c) });
          }
          return { added: newCats.map(x => x.name), renamed, ...(stopped ? { stopped_run: stopped } : {}),
            next: { recategorize: 'uncategorized', items: offer.length, cost_usd: runCost(offer.length, per), cost_label: upTo(runCost(offer.length, per)) },
            ...(split_offers.length ? { split_offers } : {}), proposals: pr };
        }
        throw new Bad('bad-request', 'action is accept, reject or apply');
      }
      case 'repairpages': {
        // fetch-text: pages stored with the old fetch damage (escaped Markdown, tag fragments, one long line)
        // item: one page by id, whatever its text or mark (admin's explicit pick); still one refetch at a time
        const one = num(a, 'item', false);
        const rows = await store.items.pagesToRepair(REPAIR_MARK, one);
        if (one !== undefined && !rows.length) throw new Bad('not-found', `no page ${one} to fetch again (a page with an http(s) address, not archived)`);
        const by: Record<string, number> = {};
        for (const r of rows) by[r.source] = (by[r.source] ?? 0) + 1;
        const ids = rows.filter(r => !r.queued).map(r => Number(r.id));
        // the re-fetch is free; a page whose text changes is summarized again (enrich, paid)
        const enrich = Number((ids.length * (ESTIMATE_USD.enrich ?? 0.003)).toFixed(6));
        const base = { items: rows.length, by_source: by, enrich_usd: enrich, cost_label: upTo(enrich) };
        if (!bool(a, 'go')) return { ...base, queued: rows.length - ids.length, ids: rows.slice(0, 50).map(r => Number(r.id)) };
        const turn = turns();
        for (const id of ids) { await store.jobs.add(id, 'refetch'); await turn(); }
        this.d.wake?.();
        return { ...base, queued_now: ids.length };
      }
      case 'reindex': {
        // M47: the keyword index built again for every item (the trigger builds it); without yes the counts only
        const st = await store.items.keywordStale();
        const base = { items: st.items, stale: st.stale, languages: st.configs, weights: keywordLabel(store.items.keyword) };
        if (!bool(a, 'yes')) return base;
        const t0 = Date.now();
        let after = 0, done = 0;
        for (;;) {
          const r = await store.items.keywordRebuild(after, 200, true);
          if (r.last === null) break;
          after = r.last; done += r.done;
          await yieldTurn();   // the other surfaces get a turn between batches
        }
        const ms = Date.now() - t0;
        this.d.log?.(`reindex by ${p.name}: ${done} items in ${ms} ms`);
        return { ...base, stale: 0, rebuilt: done, ms };
      }
      case 'digestbackfill': {
        // M44, once: the digest for every summarized item that has none; without yes the count and cost only
        const model = this.d.embedModel ?? '';
        if (!model) throw new Bad('failed', 'no embedding model is configured');
        // both sets (every viewer's and the owner's); an item with no IDEA has one text for both, embedded once
        const { ids, queued, sets } = await store.items.digestsMissing(model);
        const costUsd = Number((sets * (ESTIMATE_USD.digest ?? 0.0001)).toFixed(6));
        const base = { model, items: ids.length + queued, vectors: sets, queued, cost_usd: costUsd, cost_label: upTo(costUsd) };
        if (!bool(a, 'yes')) return base;
        for (const part of chunks(ids, 200)) { await store.tx(async tx => { for (const id of part) await requeue(tx, id, 'digest'); }); await yieldTurn(); }
        this.d.log?.(`digest-backfill by ${p.name}: ${ids.length} queued`);
        this.d.wake?.();
        return { ...base, queued_now: ids.length };
      }
      case 'extractpass': {
        // M46: one-time pass over stored page documents (skips M42 research references & M43 flagged/replaced items)
        const rows = await store.items.pagesToExtract();
        const by: Record<string, number> = {};
        for (const r of rows) by[r.source] = (by[r.source] ?? 0) + 1;
        const ids = rows.filter(r => !r.queued).map(r => Number(r.id));
        const extractUsd = Number((ids.length * (ESTIMATE_USD.extract ?? 0.003)).toFixed(6));
        const enrichUsd = Number((ids.length * (ESTIMATE_USD.enrich ?? 0.003)).toFixed(6));
        const totalUsd = Number((extractUsd + enrichUsd).toFixed(6));
        const base = { items: rows.length, by_source: by, extract_usd: extractUsd, enrich_usd: enrichUsd, cost_usd: totalUsd, cost_label: upTo(totalUsd) };
        if (!bool(a, 'yes') && !bool(a, 'go')) return { ...base, queued: rows.length - ids.length, ids: rows.slice(0, 50).map(r => Number(r.id)) };
        const turn = turns();
        for (const id of ids) { await store.jobs.add(id, 'extract'); await turn(); }
        this.d.wake?.();
        return { ...base, queued_now: ids.length };
      }
      case 'refcleanup': {
        // M42: one-time backfill of research_references from extra.citations, then delete old reference page items
        if (!bool(a, 'yes')) {
          const counts = await store.references.backfillDry();
          return { ...counts, applied: false, apply: 'mmx admin ref-cleanup --yes' };
        }
        const counts = await store.references.backfill();
        this.d.log?.(`ref-cleanup by ${p.name}: ${JSON.stringify(counts)}`);
        return { ...counts, applied: true };
      }
      case 'tagcleanup': {
        const source = str(a, 'source', false);
        if (source && !(await store.sources.get(source))) throw new Bad('not-found', `no source ${source}`);

        // Art. 4: --undo restores tags_before from the last tag-cleanup pass
        if (bool(a, 'undo')) {
          const BATCH = 200;
          let undoCount = 0;
          if (!bool(a, 'yes')) {
            let after = 0;
            for (;;) {
              const rows = await store.items.undoTagCleanup(source, after, BATCH);
              if (!rows.length) break;
              undoCount += rows.length;
              after = rows[rows.length - 1].id;
              if (rows.length < BATCH) break;
            }
            return { items_undoable: undoCount, applied: false, apply: source ? `mmx admin tag-cleanup --undo --source ${source} --yes` : 'mmx admin tag-cleanup --undo --yes' };
          }
          const turn = turns();
          let after = 0;
          for (;;) {
            const rows = await store.items.undoTagCleanup(source, after, BATCH);
            if (!rows.length) break;
            for (const row of rows) {
              await store.items.restoreTags(row.id, row.oldTags);
              await store.jobs.add(row.id, 'digest');
              undoCount++;
              await turn();
            }
            after = rows[rows.length - 1].id;
            if (rows.length < BATCH) break;
          }
          if (undoCount > 0) this.d.wake?.();
          this.d.log?.(`tag-cleanup undo by ${p.name}: ${undoCount} items restored${source ? ` (source ${source})` : ''}`);
          return { items_restored: undoCount, applied: true };
        }

        const tagRows = await store.items.tagCounts(source);
        const dropped: { tag: string; count: number; reason: string }[] = [];
        const merged: { from: string; to: string; count: number }[] = [];
        const kept: string[] = [];
        for (const r of tagRows) {
          const filtered = filterTags([r.tag]);
          if (!filtered.length) {
            dropped.push({ tag: r.tag, count: r.count, reason: 'junk' });
          } else if (filtered[0] !== r.tag) {
            merged.push({ from: r.tag, to: filtered[0], count: r.count });
          } else {
            kept.push(r.tag);
          }
        }
        const BATCH = 200;
        let touchedEstimate = 0;
        {
          let after = 0;
          for (;;) {
            const rows = await store.items.tagCleanupBatch(source, after, BATCH);
            if (!rows.length) break;
            for (const row of rows) {
              const cleaned = filterTags(row.tags, { kind: row.kind, source: row.source, category: row.category });
              if (JSON.stringify(cleaned) !== JSON.stringify(row.tags)) touchedEstimate++;
            }
            after = rows[rows.length - 1].id;
            if (rows.length < BATCH) break;
          }
        }
        const digestCostUsd = Number((touchedEstimate * (ESTIMATE_USD.digest ?? 0.0001)).toFixed(6));
        // Art. 7: person's path tags shown but not changed
        const personPaths = await store.items.personPathTags(source);
        const base = {
          ...(source ? { source } : {}),
          tags_dropped: dropped, tags_merged: merged, tags_kept: kept.length,
          items_touched: touchedEstimate,
          digest_cost_usd: digestCostUsd, digest_cost_label: upTo(digestCostUsd),
          ...(personPaths.length ? { person_path_tags: personPaths, person_path_note: 'your own tags (not changed)' } : {}),
        };
        if (!bool(a, 'yes')) return { ...base, applied: false, apply: source ? `mmx admin tag-cleanup --source ${source} --yes` : 'mmx admin tag-cleanup --yes' };
        const passId = randomBytes(6).toString('hex');
        const turn = turns();
        let changed = 0;
        let afterId = 0;
        for (;;) {
          const rows = await store.items.tagCleanupBatch(source, afterId, BATCH);
          if (!rows.length) break;
          for (const row of rows) {
            const cleaned = filterTags(row.tags, { kind: row.kind, source: row.source, category: row.category });
            if (JSON.stringify(cleaned) !== JSON.stringify(row.tags)) {
              await store.items.setTagsOnly(row.id, cleaned, passId);
              await store.jobs.add(row.id, 'digest');
              changed++;
            }
            await turn();
          }
          afterId = rows[rows.length - 1].id;
          if (rows.length < BATCH) break;
        }
        if (changed > 0) this.d.wake?.();
        this.d.log?.(`tag-cleanup by ${p.name}: ${changed} items cleaned${source ? ` (source ${source})` : ''}`);
        return { ...base, applied: true, items_changed: changed };
      }
      case 'enrichmissing': {
        const source = str(a, 'source', false);
        if (source && !(await store.sources.get(source))) throw new Bad('not-found', `no source ${source}`);
        const { ids, queued, by_source, by_reason } = await store.items.enrichMissing(source);
        const costUsd = Number((ids.length * (ESTIMATE_USD.enrich ?? 0.003)).toFixed(6));
        const apply = source ? `mmx admin enrich-missing --source ${source} --yes` : 'mmx admin enrich-missing --yes';
        const base = { ...(source ? { source } : {}), items: ids.length, queued, by_source, by_reason, cost_usd: costUsd, cost_label: upTo(costUsd) };
        if (!bool(a, 'yes')) return { ...base, apply };
        const BATCH = 100;
        let queuedNow = 0;
        for (let i = 0; i < ids.length; i += BATCH) {
          queuedNow += await store.items.queueEnrichMissingBatch(ids.slice(i, i + BATCH));
          await yieldTurn();
        }
        this.d.log?.(`enrich-missing by ${p.name}: ${queuedNow} queued${source ? ` (source ${source})` : ''}`);
        if (queuedNow > 0) this.d.wake?.();
        return { ...base, queued_now: queuedNow };
      }
      case 'renamecategory': {
        const raw = a.from;
        const from = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []).map(x => String(x).trim()).filter(Boolean);
        const to = str(a, 'to')!.trim();
        let r;
        try { r = await renameCategories(store, from, to, str(a, 'description', false)); } catch (e) { throw new Bad('bad-request', (e as Error).message); }
        const stopped = await stopActiveRuns(store, p.name);
        return { from, to, items: r.items, categories: r.categories, ...(stopped ? { stopped_run: stopped } : {}) };
      }
      case 'describecategory': {
        const id = str(a, 'id')!.trim();
        const raw = str(a, 'description')!.trim();
        if (!raw) throw new Bad('bad-request', 'description cannot be empty');
        const description = raw.slice(0, 200);
        const known = await loadCategories(store);
        if (!Object.hasOwn(known, id)) throw new Bad('not-found', `unknown category: ${id}`);
        const next = { ...known, [id]: description };
        await store.setMeta(CATEGORIES_META_KEY, JSON.stringify(next));
        return { id, description };
      }
    }
    throw new Bad('bad-request', `unknown operation ${op}`);
  }

  /** A link, optionally to research. Without the research right it becomes a suggestion (H25). */
  /** Research on a stored item: queued with the right, a suggestion without it (H25). */
  private async researchItem(p: Principal, it: { id: number; held: boolean; extra: Record<string, unknown>; source: string }, how?: string, deep = false) {
    const ex = it.extra as any;
    if (ex?.ingest?.external_models === false) throw new Bad('denied', 'external models are off for this item\'s source');
    if (it.held) throw new Bad('denied', 'item is held back by the secret scan; release it first');
    const state = ex?.research?.state;
    // M53: a request forks once; its parts are researched again one by one
    if (state === 'forked') throw new Bad('bad-request', `its research was split: see item ${ex.research.report}; use Research again on one of its parts`);
    if (state === 'queued' || state === 'running') return { research: state, id: it.id };
    // M42: a deep run waiting for its confirm stays as it is while its estimate waits (a decline lets it be asked again)
    if (state === 'waiting' && ex?.research?.estimate && (await this.d.store.sources.estimates('waiting')).some(e => e.id === Number(ex.research.estimate))) {
      return this.waiting(it.id, Number(ex.research.estimate));
    }
    if (!p.mayResearch) {
      // a finished run stays as it is; only the owner may start it again
      if (state === 'done' || state === 'capped') return { research: state, id: it.id };
      await this.d.store.items.setResearch(it.id, { state: 'suggested', reason: 'asked by a caller without the research right', by: p.name });
      return { research: 'suggested', id: it.id };
    }
    if (deep) {
      const used = await this.d.budget.used();
      if (used) throw new Bad('denied', used);
      const res = await startDeepResearch(this.d.store, it, how ?? 'topic', p.name, { ceilingUsd: this.d.deepCeilingUsd, confirmAboveUsd: this.d.deepConfirmAboveUsd });
      if (res.state === 'waiting') return this.waiting(it.id, res.estimate);
      this.d.wake?.();
      return { research: 'queued', id: it.id };
    }
    await requestResearch({ store: this.d.store }, it.id, how ?? 'topic', p.name);
    this.d.wake?.();
    return { research: 'queued', id: it.id };
  }

  /** M44: the search weights, with the configured digest weight (0 = the body alone). */
  private get weights() { return weightsWith(this.d.digestWeight ?? 0); }

  /** M43, D74: an item back in the index gets its enrich queued at once; the daily limit guards it. */
  private async queueEnrich(it: InternalItem, p: Principal) {
    return queueIndexEnrich(this.d.store, it, p.name, this.d.wake);
  }

  /** M42: a deep run asks first: its estimate and the words that confirm it. */
  private async waiting(id: number, estimate: number) {
    const e = (await this.d.store.sources.estimates('waiting')).find(x => x.id === estimate);
    const cost = e?.cost_usd ?? this.d.deepCeilingUsd ?? 1;
    return { research: 'waiting', id, estimate, cost_usd: cost, cost_label: `up to ${cost.toFixed(2)} USD`, confirm: `confirm estimate ${estimate} yes` };
  }

  private async validCategory(cat: string | undefined): Promise<string | undefined> {
    const c = cat?.trim();
    if (!c) return undefined;
    const valid = await knownCategories(this.d.store);
    if (!valid.includes(c)) throw new Bad('bad-request', `category is one of ${valid.join(', ')}`);
    return c;
  }

  private async setCategory(itemId: number, category: string, by: string): Promise<void> {
    await this.d.store.items.setCategory(itemId, category, {}, by, await knownCategories(this.d.store));
  }

  /** A link, optionally to research. New: research follows the fetch. Already stored: research it now. */
  private async link(p: Principal, url: string, research: boolean, note: string | undefined, surface: Surface, title?: string, category?: string, deep = false) {
    const cat = await this.validCategory(category);
    const allowed = research && p.mayResearch;
    const used = allowed && deep ? await this.d.budget.used() : null;
    if (used) throw new Bad('denied', used);
    const r = await this.deliver('link', JSON.stringify({ url, title, research: allowed, deep: allowed && deep, note, surface, by: p.name }), p);
    if (cat && r.id && r.seen && r.status !== 'refused') await this.setCategory(r.id, cat, p.name);   // new, or one the caller sees
    if (!research || !r.id || r.status === 'refused') return this.delivered(r);
    const waits = deep && deepNeedsConfirm(this.d.deepCeilingUsd, this.d.deepConfirmAboveUsd);
    if (r.status === 'stored' && allowed) return this.delivered({ ...r, research: waits ? 'after-fetch-waiting' : 'after-fetch' });
    // research on a link already there: by its visibility (a capture token asks for research on a public link,
    // as desktop capture --research does), recorded whether or not the caller is told its id
    const it = r.status === 'stored' ? await this.d.store.items.internal(r.id) : await this.d.store.items.get(p, r.id);
    if (!it) return this.delivered(r);
    const out = await this.researchItem(p, it, undefined, deep);
    return this.delivered({ ...r, ...out, research: out.research, id: r.id });
  }

  private async deliver(source: string, body: string, p: Principal) {
    const rs = await this.d.connectors.deliver(source, { body, from: p.name, messageId: randomBytes(8).toString('hex') }, { maxOriginalBytes: this.d.maxOriginalBytes, by: p, log: this.d.log });
    if (!rs.length) throw new Bad('bad-request', `${source} was not stored (see status: could not ingest)`);
    if (rs.some(r => r.status !== 'refused')) this.d.wake?.();
    const r = rs[0];
    // an item that was already there (unchanged, duplicate, updated, refused) counts as seen only by a caller who
    // may read items (get) and may see this one (TRIAGE M2): only then is it named or its category changed.
    // A capture token may not get, so it never is. A new item is its own.
    const seen = r.id !== null && (r.status === 'stored' || (may(p, 'get') && Boolean(await this.d.store.items.get(p, r.id))));
    const est = (r as { estimate?: number }).estimate;
    return { status: r.status, id: r.id, seen, held: r.held ?? false, research: r.research ?? null, ...(r.reason ? { reason: r.reason } : {}),
      ...(est ? { estimate: est, confirm: `confirm estimate ${est} yes` } : {}) };   // M42: a deep request asks first
  }

  /** The answer of an add or link: the item's id only when the caller has seen it (deliver). */
  private delivered<T extends { id: number | null; seen: boolean }>(r: T) {
    const { seen, ...rest } = r;
    return { ...rest, id: seen ? r.id : null };
  }

  private async source(p: Principal, a: Record<string, unknown>) {
    const { store, connectors } = this.d;
    const action = str(a, 'action')!;
    const name = str(a, 'name')!;
    const settings: Record<string, unknown> = { ...((a.settings ?? {}) as Record<string, unknown>) };
    if (a.settings !== undefined && (typeof a.settings !== 'object' || a.settings === null || Array.isArray(a.settings))) throw new Bad('bad-request', 'settings is an object');
    const bad = validateSettings(settings);
    if (bad.length) throw new Bad('bad-request', `settings may name a secret, never hold one: ${bad.join(', ')}`);
    if (settings.title !== undefined) {
      const st = sourceTitle(settings.title)!;
      if (st) settings.title = st; else delete settings.title;
    }
    const explicitTitle = sourceTitle(a.title);
    const src = await store.sources.get(name);
    if (action === 'add') {
      if (src) throw new Bad('bad-request', `source ${name} exists`);
      const connector = str(a, 'connector')!;
      if (!connectors.connector(connector)) throw new Bad('bad-request', `no connector ${connector}`);
      const vis = str(a, 'visibility', false);
      if (vis && vis !== 'private' && vis !== 'public') throw new Bad('bad-request', 'visibility is private or public');
      if (explicitTitle !== undefined) {
        if (explicitTitle) settings.title = explicitTitle; else delete settings.title;
      } else if (!settings.title) {
        const defTitle = defaultSourceTitle(connector, settings);
        if (defTitle) settings.title = defTitle;
      }
      await store.sources.clearRemoved(name);
      await connectors.ensureSource(name, connector, p.user, settings, {
        ...(vis ? { visibility: vis } : {}),
        ...(bool(a, 'external_models') !== undefined ? { external_models: bool(a, 'external_models') } : {}),
        ...(bool(a, 'accepts_research') !== undefined ? { accepts_research: bool(a, 'accepts_research') } : {}),
      });
      return store.sources.get(name);
    }
    if (action === 'test') {
      const c = connectors.connector(src?.connector ?? str(a, 'connector')!);
      if (!c) throw new Bad('bad-request', 'no such connector');
      if (!c.test) return { ok: false, message: `${c.info.name} has no check; nothing can be verified`, sample: [] };
      return c.test({ ...(src?.settings ?? {}), ...settings }, this.d.io);
    }
    if (!src) throw new Bad('not-found', `no source ${name}`);
    switch (action) {
      case 'pause': await store.sources.update(name, { enabled: false }); return { name, enabled: false };
      case 'resume': {
        await store.sources.update(name, { enabled: true });
        if (src.connector === 'chat') await store.sources.retryStuckHeld(name);
        const held = src.connector === 'chat' ? await store.sources.heldCount(name) : 0;
        if (held > 0) {
          void connectors.startDrain(name, {
            maxOriginalBytes: this.d.maxOriginalBytes,
            mergeMinutes: this.d.mergeMinutes,
            wake: this.d.wake,
            log: this.d.log,
          });
        } else {
          this.d.wake?.();
        }
        return { name, enabled: true, ...(held > 0 ? { draining: held } : {}) };
      }
      case 'set': {
        const patch: Record<string, unknown> = {};
        const merged: Record<string, unknown> = { ...(src.settings ?? {}) };
        let settingsChanged = false;
        if (a.settings !== undefined || explicitTitle !== undefined) {
          Object.assign(merged, a.settings !== undefined ? settings : {});
          if (a.settings !== undefined && (a.settings as Record<string, unknown>).title !== undefined && !settings.title) delete merged.title;
          if (explicitTitle !== undefined) {
            if (explicitTitle) merged.title = explicitTitle; else delete merged.title;
          }
          settingsChanged = true;
        }
        // M48: source categories
        const catInput = a.categories as string[] | undefined;
        const catMode = a.category_mode as string | undefined;
        const catRules = a.category_rules as Record<string, string[]> | undefined;
        const catDescs = (a.category_descriptions && typeof a.category_descriptions === 'object' && !Array.isArray(a.category_descriptions))
          ? a.category_descriptions as Record<string, string> : undefined;
        // N-1 + N-2: validate before any writes
        const allCatIds = [...(catInput ?? []), ...Object.values(catRules ?? {}).flat()].filter(Boolean);
        for (const c of allCatIds) { if (!validCategoryId(c)) throw new Bad('bad-request', `invalid category id: ${c}`); }
        if (catRules) { for (const p of Object.keys(catRules)) { if (p.startsWith('/') || p.startsWith('../')) throw new Bad('bad-request', `rule prefix must be relative and not escape the source root: ${p}`); } }
        if (catInput !== undefined || catMode !== undefined || catRules !== undefined) {
          if (catInput !== undefined) {
            if (catInput.length) {
              await this.ensureCategories(store, catInput, catDescs);
              merged.categories = catInput;
            } else {
              delete merged.categories;
              delete merged.category_mode;
              delete merged.category_rules;
            }
          }
          if (catRules !== undefined) {
            const allRuleCats = Object.values(catRules).flat().filter(Boolean);
            if (allRuleCats.length) await this.ensureCategories(store, allRuleCats, catDescs);
            const base = bool(a, 'replace_rules') ? {} : { ...((merged.category_rules ?? {}) as Record<string, string[]>) };
            const cur = { ...base, ...catRules };
            for (const [k, v] of Object.entries(cur)) { if (!Array.isArray(v) || !v.length) delete cur[k]; }
            if (Object.keys(cur).length) merged.category_rules = cur;
            else delete merged.category_rules;
          }
          const hasCatsOrRules = Boolean(merged.categories || merged.category_rules);
          if (catMode !== undefined && hasCatsOrRules) merged.category_mode = catMode;
          if (!hasCatsOrRules) delete merged.category_mode;
          settingsChanged = true;
        }
        if (settingsChanged) patch.settings = merged;
        for (const k of ['external_models', 'accepts_research'] as const) { const v = bool(a, k); if (v !== undefined) patch[k] = v; }
        const vis = str(a, 'visibility', false);
        if (vis) { if (vis !== 'private' && vis !== 'public') throw new Bad('bad-request', 'visibility is private or public'); patch.visibility = vis; }
        const pr = num(a, 'priority', false); if (pr !== undefined) patch.priority = pr;
        if (!Object.keys(patch).length && !catInput && !catRules) throw new Bad('bad-request', 'nothing to set');
        const turnedOnExtModels = !src.external_models && patch.external_models === true;
        if (Object.keys(patch).length) await store.sources.update(name, patch as any);
        const extNotice = turnedOnExtModels ? await (async () => {
          const missing = await store.items.enrichMissing(name);
          return missing.ids.length > 0
            ? { skipped_items: missing.ids.length, enrich_missing_command: `mmx admin enrich-missing --source ${name} --yes` }
            : {};
        })() : {};
        // apply source categories to stored items (categories set, or rules-only change)
        const hasCatsOrRules = Boolean(merged.categories || merged.category_rules);
        const shouldApply = Boolean(catInput?.length) || (catRules !== undefined && hasCatsOrRules);
        if (shouldApply) {
          const result = await this.applySourceCategories(store, name, merged, bool(a, 'yes') ?? false);
          return { ...(await store.sources.get(name))!, ...extNotice, ...result };
        }
        // removal: strip by:'source' entries from items when both categories and rules are cleared
        if ((catInput !== undefined || catRules !== undefined) && !hasCatsOrRules) {
          const result = await this.removeSourceCategories(store, name, bool(a, 'yes') ?? false);
          return { ...(await store.sources.get(name))!, ...extNotice, ...result };
        }
        return { ...(await store.sources.get(name))!, ...extNotice };
      }
      case 'sync': {
        if (!this.d.sync) throw new Bad('failed', 'sync is not available on this surface');
        return { name, result: (await this.d.sync(name)) ?? null };
      }
      case 'reset': {
        const c = connectors.connector(src.connector);
        await store.sources.saveState(name, {}, c?.info.stateVersion ?? 1);
        return { name, state: 'reset' };
      }
      case 'remove': {
        if (name === 'note' || name === 'link') {
          throw new Bad('bad-request', `cannot remove built-in source ${name}; pause it instead`);
        }
        if (bool(a, 'confirm') !== true) {
          const items = await store.sources.itemCount(name);
          const held = await store.sources.heldCount(name);
          const heldNote = held > 0 ? ` ${held} held message${held === 1 ? '' : 's'} will be lost.` : '';
          return {
            name,
            removed: false,
            confirm_required: true,
            items,
            ...(held > 0 ? { held_deliveries: held } : {}),
            message: `removing source ${name} deletes its settings and state; ${items} stored item${items === 1 ? '' : 's'} will stay readable.${heldNote} Pass confirm=true to remove.`,
          };
        }
        // Pause and stop any background drain before deleting so nothing is stored for the removed source.
        await store.sources.update(name, { enabled: false });
        await connectors.stopDrain(name);
        const res = await store.sources.removeWithCleanup(name, p.name);
        return {
          name,
          removed: res.removed,
          items: res.items,
          estimates_closed: res.estimates,
          jobs_dropped: res.jobs,
          message: `source ${name} removed; ${res.items} stored item${res.items === 1 ? '' : 's'} stay readable`,
        };
      }
    }
    throw new Bad('bad-request', 'action is add, test, pause, resume, set, sync, reset or remove');
  }

  /**
   * D57: a bus agent acts only by an explicit grant. grant (groups to read, --add, --research; never admin,
   * never read-all), revoke, list, and migrate: the grants the agents that used memex before D57 need,
   * from the stored evidence (a dry run; go makes them, once). Grants, revocations and migrated grants
   * write their own audit lines with what was there before.
   */
  /** The query-vector call for this principal: its cost is recorded under its name, inside the daily limit. */
  private embedFor(p: Principal): EmbedQuery | null {
    const e = this.d.embedQuery;
    return e ? (q: string, _who?: string, onWordsOnly?: (reason: WordsOnlyReason) => void) => e(q, p.name, onWordsOnly) : null;
  }

  /**
   * M53: the owner's pick among a request's candidates (the web's checkboxes, or numbers in a chat reply): each picked
   * one is researched on its own, linked from a fork note in the request's place. Only a request that asks ('choose').
   */
  private async pickCandidates(p: Principal, seen: { id: number; owner: string }, raw: unknown): Promise<{ item: number; research: 'forked'; children: number[]; note: number }> {
    const id = seen.id;
    if (p.role !== 'admin' && seen.owner !== p.user) throw new Bad('denied', 'only the owner or an admin may pick');
    if (!p.mayResearch) throw new Bad('denied', 'the caller may not start research');
    const it = await this.d.store.items.internal(id);
    const rs = (it?.extra as { research?: { state?: string; name?: string; candidates?: SubjectCandidate[] } } | undefined)?.research;
    if (!it || rs?.state !== 'choose' || !Array.isArray(rs.candidates)) throw new Bad('bad-request', 'item does not ask which one to research');
    const cands = rs.candidates;
    const list = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/)).map(x => Number(x)).filter(x => Number.isSafeInteger(x));
    const picked = [...new Set(list)].filter(n => n >= 1 && n <= cands.length);
    if (!picked.length) throw new Bad('bad-request', `pick one or more of 1 to ${cands.length}`);
    if (picked.length > FORK_ASK_MAX) throw new Bad('bad-request', `pick at most ${FORK_ASK_MAX}`);
    const r = await forkInto(this.d.store, it, String(rs.name ?? it.title), picked.map(n => ({ ...cands[n - 1], n })), this.d.maxOriginalBytes);
    this.d.wake?.();
    return { item: id, research: 'forked', children: r.children, note: r.note };
  }

  /** The golden items run going in this process, if any (tests wait on it; a restart marks it interrupted). */
  goldenRun: Promise<unknown> = Promise.resolve();
  private goldenBusy = false;
  private goldenStop: AbortController | null = null;

  /** A shutdown: the items run going makes no new call and writes nothing more; it stays running in the table,
   *  and the next start marks it interrupted with its partial result. */
  stopGolden(): void { this.goldenStop?.abort(); }

  /**
   * The golden sets (H49): `history`, or a run of an items or search set. Without go: the calls and the estimate,
   * nothing run. With go: one run at a time, recorded; an items run goes on in the background (the answer is its
   * run id), a search run answers its score. Nothing of a search set (queries, expected keys) is kept or answered.
   */
  private async golden(p: Principal, a: Record<string, unknown>) {
    const { store, budget } = this.d;
    const action = str(a, 'action', false) ?? (a.set !== undefined ? 'run' : 'history');
    if (action === 'history') {
      const kind = str(a, 'kind', false);
      if (kind && kind !== 'items' && kind !== 'search') throw new Bad('bad-request', 'kind is items or search');
      return { runs: await store.golden.history(num(a, 'limit', false) ?? 20, kind as 'items' | 'search' | undefined) };
    }
    if (action !== 'run') throw new Bad('bad-request', 'action is run or history');
    if (a.set === undefined && a.file !== undefined) throw new Bad('bad-request', 'a golden run takes its set from a file: start it with the mmx command (mmx golden items|search <file>)');
    const kind = str(a, 'kind', false) ?? 'search';
    if (kind !== 'items' && kind !== 'search') throw new Bad('bad-request', 'kind is items or search');
    let items, queries;
    try { if (kind === 'items') items = itemSet(a.set); else queries = querySet(a.set); }
    catch (e) { throw new Bad('bad-request', (e as Error).message); }
    const est = items ? itemsEstimate(items) : searchEstimate(queries!);
    const name = (items ?? queries)!.name;
    const hash = setHash(items ? items.items : queries!.queries);
    const base = { kind, set: name, set_hash: hash.slice(0, 16), cases: est.calls, calls: est.calls, estimate_usd: est.estimate_usd, cost_label: upTo(est.estimate_usd) };
    const door = this.d.goldenTriage;
    if (items && !door) throw new Bad('failed', 'golden items needs the triage executor: run it through the core');
    if (!bool(a, 'go')) return { go: false, ...base, left_today_usd: (await budget.state()).left_usd };
    if (this.goldenBusy) throw new Bad('bad-request', 'a golden run is going; see golden history');
    this.goldenBusy = true;  // taken before any await: two starts at the same moment cannot both pass
    let handedOff = false;   // an items run clears goldenBusy itself when it ends
    try {
      const going = await store.golden.running();
      if (going) throw new Bad('bad-request', `golden run ${going} is going; see golden history`);
      if (items) {
        const run = await store.golden.start({ kind, setName: name, setHash: hash, cases: est.calls, model: door!.triageModel, instruction: triageInstruction(), weights: null, by: p.name });
        const stop = this.goldenStop = new AbortController();
        // never rejects: after a shutdown the database may be closed under it, and nothing is left to write
        this.goldenRun = runItems(store, run, items, door!, async () => (await budget.state()).left_usd, stop.signal)
          .catch(async e => {
            if (stop.signal.aborted) return;
            this.d.log?.(`golden run ${run}: ${String((e as Error).message).slice(0, 160)}`);
            await store.golden.finish(run, 'incomplete', 'the run failed');
          })
          .catch(() => {})
          .finally(() => { this.goldenBusy = false; if (this.goldenStop === stop) this.goldenStop = null; });
        handedOff = true;
        return { go: true, run, state: 'running', ...base, see: 'golden history' };
      }
      // M47 tune: --explain, each query at the configured keyword weights and at one other; nothing recorded
      if (a.explain !== undefined) {
        let alt: ReturnType<typeof sweepKeyword>;
        try { alt = sweepKeyword(a.explain); } catch (e) { throw new Bad('bad-request', (e as Error).message); }
        if (alt.length !== 1) throw new Bad('bad-request', 'explain takes one keyword weight, e.g. 1:0.4:0.1');
        const r = await runExplain(store, p, queries!, this.embedFor(p), async () => (await budget.state()).left_usd, this.weights, { ...this.weights, kwWeights: alt[0] });
        return { explain: true, ...base, digest_weight: this.weights.digestWeight, old: keywordLabel(store.items.keyword), new: keywordLabel(alt[0]), ...r };
      }
      // M44: a sweep scores the set at several digest weights, each query embedded once
      let sweepList: number[] | null = null;
      if (a.digest_weights !== undefined) { try { sweepList = sweepWeights(a.digest_weights); } catch (e) { throw new Bad('bad-request', (e as Error).message); } }
      // M47: and at several keyword weights
      let kwList: ReturnType<typeof sweepKeyword> | null = null;
      if (a.kw_weights !== undefined) { try { kwList = sweepKeyword(a.kw_weights); } catch (e) { throw new Bad('bad-request', (e as Error).message); } }
      if (kwList && !sweepList) sweepList = [this.weights.digestWeight];
      const noOwnerDigest = bool(a, 'no_owner_digest');
      const runWeights = noOwnerDigest ? { ...this.weights, noOwnerDigest: true } : this.weights;
      const run = await store.golden.start({ kind, setName: name, setHash: hash, cases: est.calls, model: null, instruction: null,
        weights: { ...searchWeights(runWeights), keyword: keywordLabel(store.items.keyword), ...(sweepList ? { sweep: sweepList } : {}), ...(kwList ? { kw_sweep: kwList.map(keywordLabel) } : {}), ...(noOwnerDigest ? { owner_digest: false } : {}) }, by: p.name });
      const started = (await store.golden.get(run))!.started_at;
      let perQueryOut: import('../core/golden.js').PerQueryRow[] | undefined;
      try {
        const left = async () => (await budget.state()).left_usd;
        const r = sweepList
          ? await runSearchSweep(store, p, queries!, this.embedFor(p), left, runWeights, sweepList,
            // the same queries as a non-owner viewer of the same user's items: every viewer's digest, no IDEA names
            { name: 'golden-viewer', user: p.user, role: 'client', seesPrivate: true, mayResearch: false }, kwList ?? undefined)
          : await runSearch(store, p, queries!, this.embedFor(p), left, runWeights, bool(a, 'per_query') ? { perQuery: true } : undefined);
        if ('per_query' in r && r.per_query) perQueryOut = r.per_query;
        const scores = 'sweep' in r ? { ...r.scores, sweep: r.sweep } : r.scores;
        await store.golden.progress(run, scores, r.misses, await store.usage.spentFor(p.name, 'embed-query', started));
        await store.golden.setModel(run, r.model);
        await store.golden.finish(run, r.stop ? 'incomplete' : 'complete', r.stop);
      } catch (e) {
        await store.golden.finish(run, 'incomplete', 'the run failed');
        throw e;
      }
      const result = await store.golden.get(run);
      if (perQueryOut) return { ...result, per_query: perQueryOut };
      return result;
    } finally { if (!handedOff) this.goldenBusy = false; }
  }

  // ---- IDEAs (M36): a person only; the contract is core/ideas-api.ts ----

  private get ideasSvc() { return new IdeaService(this.d.store); }

  /** Feed and search hits of a person carry their IDEAs (one query per page); no field when an item has none. */
  private async withIdeas<T extends { id: number }>(p: Principal, hits: T[]): Promise<(T & { ideas?: { id: number; name: string }[] })[]> {
    if (!isPerson(p) || !hits.length) return hits;
    const m = await this.ideasSvc.ofItems(p, hits.map(h => h.id));
    return hits.map(h => (m.get(h.id) ? { ...h, ideas: m.get(h.id)! } : h));
  }

  private async itemIdeas(p: Principal, id: number): Promise<{ ideas?: { id: number; name: string }[] }> {
    if (!isPerson(p)) return {};
    const l = (await this.ideasSvc.ofItems(p, [id])).get(id);
    return l ? { ideas: l } : {};
  }

  private async ideasOp(p: Principal, a: Record<string, unknown>) {
    if (!isPerson(p)) throw new Bad('denied', 'IDEAs are for a person');
    const sort = str(a, 'sort', false) ?? 'count';
    if (!['count', 'name', 'newest'].includes(sort)) throw new Bad('bad-request', 'sort is count, name or newest');
    const state = str(a, 'state', false) ?? 'final';
    if (state !== 'final' && state !== 'archived') throw new Bad('bad-request', 'state is final or archived');
    const limit = num(a, 'limit', false) ?? 100, offset = num(a, 'offset', false) ?? 0;
    if (limit < 1 || limit > 500 || offset < 0) throw new Bad('bad-request', 'limit is 1 to 500, offset 0 or more');
    const made = str(a, 'made_since', false);
    if (made && !parseScope(made)) throw new Bad('bad-request', 'made_since is a period (1w..5y, all)');
    const f = filters({ ...a, limit: undefined, offset: undefined }, p);
    delete f.limit; delete f.offset;
    const q = str(a, 'q', false)?.trim();
    // narrowed: a period other than all (made_since counts over all dates), or any filter
    const narrowed = Boolean(q) || Object.entries(f).some(([k, v]) => k !== 'since' && v !== undefined) || (!made && Boolean(f.since) && f.since !== 'all');
    return this.ideasSvc.list(p, { ...f, ...(q ? { q } : {}) }, { since: f.since, made_since: made, sort: sort as 'count', state: state as 'final', limit, offset, narrowed });
  }

  private async ideaOp(p: Principal, a: Record<string, unknown>) {
    if (!isPerson(p)) throw new Bad('denied', 'IDEAs are for a person');
    const s = this.ideasSvc;
    const action = str(a, 'action')!;
    try {
      switch (action) {
        case 'create': return await s.create(p, { name: a.name, meaning: a.meaning, item: a.item, quote: a.quote, other_names: a.other_names, parent: a.parent });
        case 'get': {
          const limit = num(a, 'limit', false) ?? 50, offset = num(a, 'offset', false) ?? 0;
          if (limit < 1 || limit > 500 || offset < 0) throw new Bad('bad-request', 'limit is 1 to 500, offset 0 or more');
          const since = str(a, 'since', false);
          if (since && !parseScope(since)) throw new Bad('bad-request', 'since is a period (1w..5y, all)');
          return await s.get(p, a.id, since ? { since } : {}, limit, offset);
        }
        case 'rename': return await s.rename(p, a.id, a.name, bool(a, 'keep_old') ?? false);
        case 'add-name': return await s.addName(p, a.id, a.name);
        case 'remove-name': return await s.removeName(p, a.id, a.name);
        case 'meaning': return await s.setMeaning(p, a.id, a.meaning);
        case 'nest': return await s.nest(p, a.id, a.parent);
        case 'join': return await s.join(p, a.into, a.from);
        case 'unjoin': return await s.unjoin(p, a.id);
        case 'add-item': return await s.addItem(p, a.id, a.item, a.quote);
        case 'remove-item': return await s.removeItem(p, a.id, a.item);
        case 'archive': return await s.archive(p, a.id, true);
        case 'unarchive': return await s.archive(p, a.id, false);
        case 'match': {
          const row = await s.own(p, a.id);
          if (row.state !== 'final' || row.merged_into) throw new Bad('bad-request', `IDEA ${row.id} is not a final IDEA of its own`);
          const limit = num(a, 'limit', false) ?? 50;
          if (limit < 1 || limit > 200) throw new Bad('bad-request', 'limit is 1 to 200');
          return { suggested: await s.match(p, row.id, limit) };
        }
        case 'suggestions': {
          const limit = num(a, 'limit', false) ?? 50, offset = num(a, 'offset', false) ?? 0;
          if (limit < 1 || limit > 500 || offset < 0) throw new Bad('bad-request', 'limit is 1 to 500, offset 0 or more');
          return await s.suggestions(p, a.id, limit, offset);
        }
        case 'accept': return await s.decide(p, a.pairs, 'accepted');
        case 'reject': return await s.decide(p, a.pairs, 'rejected');
        // ---- M37: memex suggests IDEAs ----
        case 'suggest': case 'suggest-go': case 'suggest-status': case 'suggest-stop': return await this.ideaRunOp(p, action, a);
        case 'proposals': {
          const limit = num(a, 'limit', false) ?? 50, offset = num(a, 'offset', false) ?? 0;
          if (limit < 1 || limit > 500 || offset < 0) throw new Bad('bad-request', 'limit is 1 to 500, offset 0 or more');
          return await ideaProposals(this.d.store, p, limit, offset);
        }
        case 'decide': {
          const r = await decideIdeas(this.d.store, p, a.ideas);
          return { accepted: await Promise.all(r.accepted.map(id => s.brief(p, id))), joined: await Promise.all(r.joined.map(id => s.brief(p, id))), rejected: r.rejected, skipped: r.skipped };
        }
        default: throw new Bad('bad-request', 'action is create, get, rename, add-name, remove-name, meaning, nest, join, unjoin, add-item, remove-item, archive, unarchive, match, suggestions, accept, reject, suggest, suggest-go, suggest-status, suggest-stop, proposals or decide');
      }
    } catch (e) {
      if (e instanceof IdeaRefused) throw new Bad(e.code, e.message);
      throw e;
    }
  }

  /** M37: an IDEAs run. Another person's run: `suggest` says only that one is going, the rest answer not-found. */
  private async ideaRunOp(p: Principal, action: string, a: Record<string, unknown>) {
    const { store } = this.d;
    const settings = this.d.ideaRun;
    if (!settings) throw new Bad('failed', 'IDEAs runs are not available on this surface');
    if (action === 'suggest') return serially(() => suggestIdeas(store, settings, p));
    const mine = async (id: number | undefined) => {
      const r = id !== undefined ? await store.ideaRuns.get(id) : null;
      if (!r || r.owner !== p.user) throw new Bad('not-found', `no IDEAs run ${id ?? ''}`.trim());
      return r;
    };
    if (action === 'suggest-status') {
      const id = num(a, 'run', false);
      if (id !== undefined) return ideaRunStatus(store, settings, await mine(id));
      const going = await store.ideaRuns.going();
      const r = going && going.owner === p.user ? going : await store.ideaRuns.latest(p.user);
      if (!r) throw new Bad('not-found', 'no IDEAs run');
      return ideaRunStatus(store, settings, r);
    }
    const r = await mine(num(a, 'run')!);
    if (action === 'suggest-go') {
      if (r.state !== 'waiting') throw new Bad('bad-request', `IDEAs run ${r.run} is ${r.phase === 'done' ? 'done' : r.state}: count again with suggest`);
      if (!(await store.ideaRuns.go(r.run, p.name))) throw new Bad('bad-request', `IDEAs run ${r.run} is not waiting`);
      this.d.wake?.();
    } else if (!(await store.ideaRuns.stop(r.run, 'stopped', p.name)) && !(await store.ideaRuns.end(r.run, p.name))) {
      // stop on a run that already stopped before its end ends it for good: the next suggest counts afresh
      throw new Bad('bad-request', `IDEAs run ${r.run} is ${r.phase === 'done' ? 'done' : 'ended'}: nothing to stop`);
    }
    return ideaRunStatus(store, settings, (await store.ideaRuns.get(r.run))!);
  }

  private async agentOp(p: Principal, a: Record<string, unknown>) {
    const { store, access } = this.d;
    const action = str(a, 'action', false) ?? 'list';
    if (action === 'list') return store.access.agentGrants();
    if (action === 'grant' || action === 'revoke') {
      // the bus delivers names lower-cased: a grant typed with capitals is the same name (TRIAGE M5)
      const name = str(a, 'name')!.trim().toLowerCase();
      if (!AGENT_NAME.test(name)) throw new Bad('bad-request', 'name is a bus agent name: #path or #path@realm');
      // one identity, both local spellings (M27): every row it has is looked at, an admin row under either is never touched
      const found = await access.rowsOf(name);
      const adminRow = found.find(f => f.row.role === 'admin');
      if (action === 'revoke') {
        const drop = found.filter(f => f.row.role !== 'admin');
        if (!drop.length) {
          if (adminRow) throw new Bad('denied', `${adminRow.name} is an admin principal: it is changed by hand, not by a grant`);
          throw new Bad('not-found', `no grant for ${name}`);
        }
        const target = drop[0].name;
        const before = (await store.access.agentGrants(target))[0] ?? null;
        const also = drop.slice(1).map(f => f.name);
        // every row and the audit line in one transaction: a stop leaves no spelling with access and no unrecorded revoke
        await store.access.revokeAgent(drop.map(f => f.name), p.name, target, { before, ...(also.length ? { also } : {}) });
        return { revoked: target, ...(also.length ? { also } : {}) };
      }
      if (adminRow) throw new Bad('denied', `${adminRow.name} is an admin principal: it is changed by hand, not by a grant`);
      // the grant is saved under the (lower-case) spelling given; the agent's other rows (other spelling, capitals) go in the same step
      const raw = a.groups ?? a.group;
      const groups = [...new Set((Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []).map(x => String(x).trim()).filter(Boolean))];
      const known = new Set((await store.groups.list()).map(g => g.name));
      const unknown = groups.filter(g => !known.has(g));
      if (unknown.length) throw new Bad('not-found', `no group ${unknown.join(', ')} (make it on /groups first)`);
      const g = { groups, add: bool(a, 'add') ?? false, research: bool(a, 'research') ?? false };
      if (!STATUS_ONLY_GRANT && !groups.length && !g.add && !g.research) throw new Bad('bad-request', 'a grant names a group, --add or --research');
      const keep = name;
      const merged = found.map(f => f.name).filter(n => n !== keep);
      const before = found[0] ? (await store.access.agentGrants(found[0].name))[0] ?? null : null;
      // the grant and its audit line in one transaction
      await store.access.setGrant(keep, this.d.owner, g, p.name, merged, after => ({ principal: p.name,
        detail: { action: 'grant', before, after: { groups: after.groups, add: after.may_add, research: after.may_research }, ...(merged.length ? { merged } : {}) } }));
      return (await store.access.agentGrants(keep))[0];
    }
    if (action === 'migrate') {
      // one line per agent identity (both local spellings of a name are one agent, M27)
      const evidence = await store.access.agentEvidence();
      const rows = await store.access.agentGrants();
      const decisions = await store.access.agentDecisions();
      type Ev = { adds: number; research: number; refused: number; last: string | null };
      const ids = new Map<string, { names: Map<string, Ev>; rows: typeof rows; decided: typeof decisions }>();
      const of = (name: string) => {
        const k = access.identity(name) || name;
        let x = ids.get(k);
        if (!x) ids.set(k, x = { names: new Map(), rows: [], decided: [] });
        return x;
      };
      for (const e of evidence) of(e.name).names.set(e.name, { adds: e.adds, research: e.research, refused: e.refused, last: e.last });
      for (const r of rows) of(r.name).rows.push(r);
      for (const d of decisions) if (ids.has(access.identity(d.name) || d.name)) of(d.name).decided.push(d);
      const out: Record<string, unknown>[] = [];
      for (const x of [...ids.values()].sort((l, r) => [...l.names.keys(), ...l.rows.map(q => q.name)].sort()[0].localeCompare([...r.names.keys(), ...r.rows.map(q => q.name)].sort()[0]))) {
        const ev = [...x.names.values()];
        const evid = { adds: ev.reduce((n, e) => n + e.adds, 0), research: ev.reduce((n, e) => n + e.research, 0), refused: ev.reduce((n, e) => n + e.refused, 0),
          last_seen: ev.map(e => e.last).filter(Boolean).sort().at(-1) ?? null };
        const spellings = [...new Set([...x.rows.map(r => r.name), ...x.names.keys()])];
        const more = spellings.length > 1 ? { spellings } : {};
        const adminRow = x.rows.find(r => r.role === 'admin');
        if (adminRow) { out.push({ name: adminRow.name, state: 'admin row, kept (not a grant)', evidence: evid, ...more }); continue; }
        const granted = x.rows.find(r => r.granted_at);
        if (granted) { out.push({ name: granted.name, state: 'granted', evidence: evid, ...more }); continue; }
        // a hand-made row of another role (client, reader, capture) stays what it says, as ofBusSender keeps it
        const other = x.rows.find(r => r.role !== 'agent');
        if (other) { out.push({ name: other.name, state: `kept (hand-made ${other.role} row, not a grant)`, evidence: evid, ...more }); continue; }
        // two hand-made rows of one agent, neither granted: which groups it keeps is the admin's choice, not migrate's
        if (x.rows.length > 1) {
          out.push({ name: x.rows[0].name, state: 'two rows, no grant proposed: make it by hand with mmx agent grant', evidence: evid, ...more,
            rows: x.rows.map(r => ({ name: r.name, groups: r.groups, add: r.may_add, research: r.may_research })) });
          continue;
        }
        // revoked by the admin since: evidence from before does not grant it again (the last audit line by id)
        const last = x.decided.sort((l, r) => l.id - r.id).at(-1);
        // a new grant is saved in lower case, under the spelling seen last
        const name = (x.rows[0]?.name ?? [...x.names.entries()].sort((l, r) => String(r[1].last ?? '').localeCompare(String(l[1].last ?? '')))[0][0]).toLowerCase();
        if (last?.action === 'revoke') { out.push({ name, state: 'revoked, no grant proposed', evidence: evid, ...more }); continue; }
        // what it did before D57 is what it keeps: an add or a research request (a suggestion) needs --add;
        // a hand-made agent row keeps its groups and flags; never admin or read-all
        const row = x.rows[0];
        const add = evid.adds > 0 || evid.research > 0 || Boolean(row?.may_add);
        const groups = row?.groups ?? [];
        if (!add && !row) { out.push({ name, state: 'seen, refused, no grant proposed', evidence: evid, ...more }); continue; }
        const replaces = x.rows.map(r => r.name).filter(n => n !== name);    // a hand-made row saved in capitals
        out.push({ name, state: 'proposed', grant: { groups, add, research: Boolean(row?.may_research) }, evidence: evid, ...more, ...(replaces.length ? { replaces } : {}),
          ...(row?.sees_private ? { note: 'it read every private item before; D57 has no read-all: pick its groups' } : {}) });
      }
      if (!bool(a, 'go')) return { go: false, agents: out };
      let created = 0;
      for (const x of out) {
        if (x.state !== 'proposed') continue;
        const g = x.grant as { groups: string[]; add: boolean; research: boolean };
        const name = String(x.name);
        await store.access.setGrant(name, this.d.owner, g, p.name, (x.replaces as string[] | undefined) ?? [],
          () => ({ principal: p.name, detail: { action: 'grant', migrated: true, grant: g, evidence: x.evidence } }));
        x.state = 'granted now'; created++;
      }
      return { go: true, created, agents: out };
    }
    throw new Bad('bad-request', 'action is grant, revoke, list or migrate');
  }

  private async groupOp(p: Principal, a: Record<string, unknown>) {
    const { store } = this.d;
    const action = str(a, 'action')!;
    const name = str(a, 'name')!.trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,49}$/.test(name)) {
      throw new Bad('bad-request', 'group name must be 1–50 lowercase letters, digits, - or _');
    }
    switch (action) {
      case 'create': {
        const desc = (str(a, 'description', false) ?? '').trim();
        if (desc.length > 300) throw new Bad('bad-request', 'description is at most 300 characters');
        const created = await store.groups.create(name, desc, p.name);
        if (!created) throw new Bad('bad-request', `group ${name} already exists`);
        return store.groups.get(name);
      }
      case 'delete': {
        if (!(await store.groups.delete(name))) throw new Bad('not-found', `no group ${name}`);
        return { name, deleted: true };
      }
      case 'addmember': {
        if (!(await store.groups.exists(name))) throw new Bad('not-found', `no group ${name}`);
        const principal = str(a, 'principal')!.trim();
        if (!(await store.access.principal(principal))) throw new Bad('not-found', `no principal ${principal}`);
        await store.groups.addMember(name, principal, p.name);
        return store.groups.get(name);
      }
      case 'removemember': {
        if (!(await store.groups.exists(name))) throw new Bad('not-found', `no group ${name}`);
        const principal = str(a, 'principal')!.trim();
        await store.groups.removeMember(name, principal);
        return store.groups.get(name);
      }
    }
    throw new Bad('bad-request', 'action is create, delete, addmember or removemember');
  }

  private async shareOp(p: Principal, a: Record<string, unknown>) {
    const { store } = this.d;
    const action = str(a, 'action')!;
    if (action !== 'add' && action !== 'remove') throw new Bad('bad-request', 'action is add or remove');
    const group = str(a, 'group')!.trim();
    if (!(await store.groups.exists(group))) throw new Bad('not-found', `no group ${group}`);
    const hasItem = a.item !== undefined && a.item !== null && a.item !== '';
    const hasSource = a.source !== undefined && a.source !== null && a.source !== '';
    if (hasItem === hasSource) throw new Bad('bad-request', 'give item or source (not both)');

    if (hasItem) {
      const it = await this.item(p, { id: a.item });
      if (action === 'remove') {
        await store.groups.unshareItem(it.id, group);
        return { item: it.id, group, shared: false, groups: await store.groups.groupsOfItem(it.id) };
      }
      await store.groups.shareItem(it.id, group, p.name);
      // Warn when sharing a research report that cites unshared private memex items (M28 Q3)
      let unsharedPrivate = 0;
      if (it.kind === 'report') {
        const cites: any[] = Array.isArray((it.extra as any)?.citations) ? (it.extra as any).citations : [];
        const citeIds = [...new Set(
          cites.map(c => typeof c?.url === 'string' ? /^memex:item\/(\d+)$/.exec(c.url)?.[1] : null)
            .filter((x): x is string => Boolean(x)).map(Number),
        )];
        for (const cid of citeIds) {
          const cited = await store.items.internal(cid);
          if (cited && cited.visibility === 'private' && !(await store.groups.isItemSharedWithGroup(cited.id, cited.source, group))) {
            unsharedPrivate++;
          }
        }
      }
      const warning = unsharedPrivate > 0
        ? `This report cites ${unsharedPrivate} private item${unsharedPrivate === 1 ? '' : 's'} not shared with group ${group}; their excerpts stay hidden, but the report text may summarize them.`
        : undefined;
      return {
        item: it.id, group, shared: true, groups: await store.groups.groupsOfItem(it.id),
        ...(warning ? { warning, unshared_private_citations: unsharedPrivate } : {}),
      };
    }

    const source = str(a, 'source')!.trim();
    if (!(await store.sources.get(source))) throw new Bad('not-found', `no source ${source}`);
    if (action === 'remove') {
      await store.groups.unshareSource(source, group);
      return { source, group, shared: false, groups: await store.groups.groupsOfSource(source) };
    }
    await store.groups.shareSource(source, group, p.name);
    return { source, group, shared: true, groups: await store.groups.groupsOfSource(source) };
  }

  private async ensureCategories(store: Store, cats: string[], descriptions?: Record<string, string>): Promise<void> {
    const known = await loadCategories(store);
    let changed = false;
    const next = { ...known };
    for (const c of cats) {
      if (!Object.hasOwn(next, c)) {
        const desc = descriptions && Object.hasOwn(descriptions, c) && typeof descriptions[c] === 'string' && descriptions[c].trim()
          ? descriptions[c].trim().slice(0, 200) : c;
        next[c] = desc;
        changed = true;
      }
    }
    if (changed) await store.setMeta(CATEGORIES_META_KEY, JSON.stringify(next));
  }

  /** M48: apply source categories to the source's stored items. Dry run when yes=false. */
  private async applySourceCategories(store: Store, source: string, settings: Record<string, unknown>, yes: boolean): Promise<{ items: number; applied: boolean }> {
    const BATCH = 200;
    const total = await store.items.countSourceCatEligible(source);
    if (!yes) return { items: total, applied: false };
    const turn = turns();
    let afterId = 0;
    for (;;) {
      const rows = await store.items.sourceCatBatch(source, afterId, BATCH);
      if (!rows.length) break;
      for (const row of rows) {
        const sc = resolveSourceCategories(settings as any, row.extra?.path);
        if (!sc) continue;
        const cur = row.extra?.enrich?.categorize;
        const curList = (Array.isArray(cur?.list) ? cur.list : []).filter((e: any) => e.by !== 'source');
        let list;
        if (sc.mode === 'fixed') {
          list = sourceCatEntries(sc.categories);
        } else {
          list = mergeSourceAndModel(sc.categories, curList);
        }
        const val = { ...(cur ?? {}), category: list[0]?.category ?? null, list, by: 'source', at: new Date().toISOString() };
        await store.items.setCategorizeUnlessPerson(row.id, val);
        await turn();
      }
      afterId = rows[rows.length - 1].id;
      if (rows.length < BATCH) break;
    }
    return { items: total, applied: true };
  }

  /** M48: remove source categories from stored items. Strips by:'source' entries, leaving the model's. */
  private async removeSourceCategories(store: Store, source: string, yes: boolean): Promise<{ items: number; applied: boolean }> {
    const BATCH = 200;
    const total = await store.items.countSourceCatMarked(source);
    if (!yes) return { items: total, applied: false };
    const turn = turns();
    let afterId = 0;
    for (;;) {
      const rows = await store.items.sourceCatMarkedBatch(source, afterId, BATCH);
      if (!rows.length) break;
      for (const row of rows) {
        const cur = row.extra?.enrich?.categorize;
        if (!cur) continue;
        const list = (Array.isArray(cur.list) ? cur.list : []).filter((e: any) => e.by !== 'source');
        const val = { ...cur, category: list[0]?.category ?? null, list, at: new Date().toISOString() };
        delete val.by;
        await store.items.setCategorizeUnlessPerson(row.id, val);
        await turn();
      }
      afterId = rows[rows.length - 1].id;
      if (rows.length < BATCH) break;
    }
    return { items: total, applied: true };
  }
}

function target(a: Record<string, unknown> | undefined): string | null {
  if (!a) return null;
  for (const k of ['id', 'name', 'estimate', 'job', 'item', 'suggestion']) if (a[k] !== undefined && a[k] !== null) return `${k}:${String(a[k]).slice(0, 80)}`;
  return null;
}

function brief(it: { id: number; title: string; kind: string; source: string; created_at: string; extra: Record<string, unknown> }) {
  return { id: it.id, title: it.title, kind: it.kind, source: it.source, created_at: it.created_at, reason: (it.extra as any)?.research?.reason ?? null };
}

/** M53: stored research reports whose text says the subject is ambiguous, with the phrase (newest first). */
async function mixedReports(store: Store, limit: number): Promise<{ id: number; title: string; phrase: string; archived: boolean }[]> {
  const out: { id: number; title: string; phrase: string; archived: boolean }[] = [];
  for (const row of await store.requests.reports()) {
    const phrase = mixedPhrase(row.body);
    if (phrase) out.push({ id: Number(row.id), title: row.title, phrase, archived: row.archived });
    if (out.length >= limit) break;
  }
  return out;
}
