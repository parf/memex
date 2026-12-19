// Bus: the core runtime (Core.md, Bus.md). #memex owns the database. Its inbox takes commands (text or
// JSON, through the API with the sender as principal), job results from the executors (answers on
// topic job:<id>) and schedule firings from #bus. The connector inboxes (mail.in, folder.in, chat.in)
// go through their sources. The core itself never calls #ai or #fetch: the executors do.
import { randomBytes } from 'node:crypto';
import { plural } from '../core/plural.js';
import type { Settings } from '../core/config.js';
import { searchConfigs, unknownSearchLanguages } from '../core/languages.js';
import { Store } from '../storage/db.js';
import { Budget, LIMIT_WORDS } from '../models/budget.js';
import { Connectors, type ConnectorIO, type Delivery } from '../connectors/contract.js';
import { noteConnector } from '../connectors/note.js';
import { linkConnector, fetchStep, refetchStep } from '../connectors/link.js';
import { extractStep } from '../connectors/extract.js';
import { mailConnector } from '../connectors/mail.js';
import { ensureMailSubscriptions, clearAllMailSubErrors } from '../connectors/mail-subscription.js';
import { folderConnector, FOLDER_OK } from '../connectors/folder.js';
import { chatConnector } from '../connectors/chat.js';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker.js';
import { enrichSteps, importance, RANK_INSTRUCTION } from '../enrichment/enrichers.js';
import { researchSteps, modelMayRead } from '../research/steps.js';
import { Access } from '../access/access.js';
import { Api, type ApiResult } from '../api/api.js';
import { SURFACES, type Surface } from '../core/model.js';
import { rescan } from '../ingest/ingest.js';
import { knownCategories } from '../core/categories.js';
import { PATTERNS_VERSION, scanText } from '../secrets/scan.js';
import { SUMMARIZE, SUGGEST_CATEGORIES } from '../models/instructions.js';
import { cut } from '../models/guard.js';
import { backup, checkBackup, alertText, BACKUP_ERROR_META_KEY } from '../ops/ops.js';
import { checkBackupDir } from '../ops/backup-path.js';
import type { EmbedQuery } from '../search/search.js';
import { parseCommand, HELP } from './commands.js';
import type { InMessage } from './executor.js';
import { adminPrincipal, type Principal } from '../core/model.js';
import { languageOwner } from '../core/languages.js';
import { LocalNames } from './names.js';
import { categorizeStep } from '../core/recategorize.js';
import { rewriteStep } from '../core/rewrite.js';
import { ideaSteps, runSettings, advance as advanceIdeas, type ModelCall } from '../core/idea-run.js';
import { readStatus, lastWatch, saveWatch, pausedText, watchFailText, WATCH_TIMEOUT_MS, WATCH_FAIL_THRESHOLD, type FolderWatch } from './filescan.js';
import { decisionOf, replyText, isPostReceipt, questionText, QUESTION_BUTTONS, digestText, digestLines, type Decision } from './ask.js';
import { shouldReplyIngest, shouldReplyResearch, replyCount, savedText, alreadySavedText, researchingText, reportText, researchFailedText, notSavedText, replyBody, itemLink, messageKey, isOwnReply, type ReplyMode, type ChatExtra, type ReplyState } from './replies.js';
import { parseChatCommand, needsPrivateChat, needsAuth, REPLY_COMMANDS, helpText, statusText, searchResultText, recentText, runsText, notSavedCommandText, privateChatText, askAnswerText, type ParsedChatCommand, type ChatCommandKind } from './chat-commands.js';
import { explicitLinks } from '../enrichment/text.js';
import { canonicalUrl } from '../core/url.js';
import { search as searchItems, feed as feedItems } from '../search/search.js';

function chatFromDelivery(d: Delivery): ChatExtra | null {
  try {
    const m = JSON.parse(d.body);
    const slack = d.topic === 'slack' || 'ts' in m;
    const chatId = String(slack ? m.channel : m.chat);
    const id = slack ? m.ts : String(m.message_id);
    const where = slack ? `#${m.channel_name ?? chatId}` : (m.chat_name ?? chatId);
    const author = String(m.user_name ?? m.user ?? '');
    const thread = m.thread_ts ?? (m.reply_to != null ? String(m.reply_to) : null);
    return { network: slack ? 'slack' : 'telegram', id: chatId, name: where, message: id, thread, author };
  } catch { return null; }
}

/** What the core needs from the bus; the SDK gives it in bin/, a fake gives it in tests. */
export interface CoreBus {
  send(to: string, body: string, o?: { topic?: string; tag?: string }): Promise<string>;
  call(to: string, body: string, timeoutMs: number): Promise<{ body: string; messageId: string }>;
  bigfileGet(record: string, name: string): Promise<Uint8Array>;
}

export type InboxKind = 'mail' | 'folder' | 'chat';

export const SCHEDULES = ['mail-catchup', 'backup', 'backup-check', 'rescan', 'ask', 'digest', 'junk-purge', 'filescan-status'] as const;

/** A send that the bus refused because the inbox is full: flow control, not a failure (D44). */
export function isBusy(e: unknown): boolean {
  const x = e as { kind?: string; status?: number; message?: string };
  return x?.kind === 'busy' || x?.status === 429 || /\bbusy\b|inbox is full/i.test(String(x?.message ?? ''));
}

/** M47: the start's keyword index build: items per batch and the pause between batches. */
const KW_BATCH = 50, KW_PAUSE_MS = 100;

export class Core {
  readonly api: Api;
  readonly worker: Worker;
  readonly connectors: Connectors;
  readonly access: Access;
  readonly budget: Budget;
  readonly io: ConnectorIO;
  private limitUsd: number;
  private mailSubTask: Promise<void> | null = null;
  private closing = false;
  /** M47: the keyword index build going at start (close waits for its batch). */
  private keywordBuild: Promise<void> = Promise.resolve();
  /** Bus names compared by identity: bare and local-qualified spellings are one name (M27). */
  readonly names: LocalNames;
  private readonly executors: { has(name: string): boolean };
  private readonly dispatched = new Map<number, string>();
  private readonly eventlog: string;
  private readonly searchState = new Map<string, { query: string; offset: number }>();
  private readonly pendingActions = new Map<string, { kind: string; itemId: number; estimateId?: number; expiresAt: number }>();

  constructor(readonly s: Settings, readonly store: Store, private bus: CoreBus, readonly log: (m: string) => void) {
    this.limitUsd = s.dailyUsd;
    this.names = new LocalNames(s.localRealm);
    this.executors = this.names.set([s.triage, s.enrich, s.research]);
    this.eventlog = s.realm ? `#eventlog@${s.realm}` : '#eventlog';
    this.budget = new Budget(store, () => this.limitUsd);
    this.connectors = new Connectors(store, [noteConnector, linkConnector, mailConnector, folderConnector, chatConnector], { deepCeilingUsd: s.researchDeep.ceilingUsd, deepConfirmAboveUsd: s.deepConfirmAboveUsd });
    this.access = new Access(store, s.owner, this.names);
    this.io = { call: (to, text, t) => bus.call(to, text, t ?? 60000), bigfileGet: (r, n) => bus.bigfileGet(r, n), realm: s.realm };
    const transport: JobTransport = {
      send: async (to, topic, body) => {
        const jid = jobIdOf(topic);
        if (jid !== null) {
          this.dispatched.set(jid, to);
          if (this.dispatched.size > 1000) this.dispatched.delete(this.dispatched.keys().next().value!);
        }
        try { return { ok: true, messageId: await bus.send(to, body, { topic }) }; }
        catch (e) {
          if (jid !== null) this.dispatched.delete(jid);
          return isBusy(e) ? { ok: false, busy: true } : { ok: false, error: (e as Error).message };
        }
      },
    };
    const steps = [
      ...enrichSteps({ enrichExecutor: s.enrich, nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: s.maxModelChars, textModel: s.textModel, embedModel: s.embedModel, digestWeight: s.digestWeight }),
      ...researchSteps({ triageExecutor: s.triage, researchExecutor: s.research, triageModel: s.triageModel, searchModel: s.researchModel, textModel: s.textModel,
        maxModelChars: s.maxModelChars, maxOriginalBytes: s.maxOriginalBytes, refsCap: s.fetchSources, unclearBelow: s.unclearBelow,
        depths: { standard: s.researchStandard, deep: s.researchDeep }, memexMinCoverage: s.researchMemexMinCoverage,
        extractModel: s.extractModel, extractMinLineRatio: s.extractMinLineRatio, extractMinParagraphRatio: s.extractMinParagraphRatio,
        askOwner: (id, text) => this.askChoice(id, text) }),   // M53
      fetchStep({ researchExecutor: s.research, maxOriginalBytes: s.maxOriginalBytes, deepCeilingUsd: s.researchDeep.ceilingUsd, deepConfirmAboveUsd: s.deepConfirmAboveUsd }),
      refetchStep({ researchExecutor: s.research, maxOriginalBytes: s.maxOriginalBytes }),
      extractStep({ enrichExecutor: s.enrich, model: s.extractModel, minLineRatio: s.extractMinLineRatio, minParagraphRatio: s.extractMinParagraphRatio }),
      categorizeStep({ executor: s.triage, model: s.triageModel, maxModelChars: s.maxModelChars, pack: s.recategorizePack }),
      ...ideaSteps({ executor: s.enrich, settings: runSettings(s) }),
      rewriteStep({ executor: s.enrich, model: s.textModel }),   // M38
    ];
    const ideaDeps = () => ({ store, call: this.ideaCall, settings: runSettings(s), limitUsd: () => this.limitUsd, log });
    this.worker = new Worker(store, this.budget, transport, {
      concurrency: s.workers, maxAttempts: 3, baseDelaySec: 5, stepCaps: { categorize: s.recategorizeParallel * s.recategorizePack, triage: 2 },   // running jobs: parallel calls of up to pack items
      log: m => { log(m); if (/^job \d+ \S+ parked:/.test(m)) void this.alert('job-parked', m.split(':')[0]); },
      afterTick: () => advanceIdeas(ideaDeps()),                 // M37: a going IDEAs run moves on between passes
      afterJob: (itemId, step, outcome) => this.afterJob(itemId, step, outcome),
    }, steps);
    this.api = new Api({
      store, owner: s.owner, access: this.access, connectors: this.connectors, budget: this.budget, maxOriginalBytes: s.maxOriginalBytes, deepCeilingUsd: s.researchDeep.ceilingUsd, deepConfirmAboveUsd: s.deepConfirmAboveUsd,
      embedQuery: this.embedQuery, sampleSummarize: this.sampleSummarize, suggestCategories: this.suggestCategories,
      goldenTriage: { call: this.goldenTriage, triageModel: s.triageModel, maxModelChars: s.maxModelChars, unclearBelow: s.unclearBelow }, recategorizeConfirmAboveUsd: s.recategorizeConfirmAboveUsd, digestWeight: s.digestWeight, embedModel: s.embedModel, recategorizePack: s.recategorizePack, backupDir: s.backupDir || undefined, backupKeep: s.backupKeep, alert: (k, d) => this.alert(k, d),
      sync: name => this.connectors.catchUp(name, { maxOriginalBytes: s.maxOriginalBytes, io: this.io, log }),
      io: this.io,
      setDailyLimit: usd => { const raised = usd > this.limitUsd; this.limitUsd = usd; if (raised) void this.worker.limitRaised(); },
      wake: () => this.worker.wake(), mergeMinutes: s.mergeMinutes, log,
      ideaRun: runSettings(s),
      chatCall: this.ideaCall, chatModel: s.textModel, chatMaxChars: s.maxModelChars,
    });
  }

  /** Open the database, make the default sources, restore the kept limit, re-scan old items. */
  static async open(s: Settings, bus: CoreBus, log: (m: string) => void, store?: Store): Promise<Core> {
    const st = store ?? await Store.open(s.dataDir);
    const core = new Core(s, st, bus, log);
    await core.init();
    return core;
  }

  async init(): Promise<void> {
    // a golden run cut off by a stop ends interrupted, its partial result kept; it never resumes by itself
    const cut = await this.store.golden.interruptRunning();
    if (cut) this.log(`golden: ${cut} run(s) left going by a stop marked interrupted`);
    const kept = Number(await this.store.getMeta('daily_usd'));
    if (await this.store.getMeta('daily_usd') !== null && Number.isFinite(kept)) this.limitUsd = kept;
    await this.connectors.ensureSource('note', 'note', this.s.owner);
    await this.connectors.ensureSource('link', 'link', this.s.owner);
    if (this.s.imapAgent && this.s.mailFolder) await this.connectors.ensureSource('mail', 'mail', this.s.owner, { imap_agent: this.s.imapAgent, folder: this.s.mailFolder }, { external_models: this.s.mailExternalModels });
    // M30: stored categories without a weighted list get one (no model call); a no-op once done
    // M33: tags in one spelling, once (no model calls; a list already normalised is not written)
    if ((await this.store.getMeta('tags_normalized')) !== '1') {
      const n = await this.store.items.normalizeTags();
      await this.store.setMeta('tags_normalized', '1');
      this.log(`tags: ${n} items' tags written in one spelling`);
    }
    // M44: related items read the digest only with a weight above 0; when the weight changes (the CEO sets the
    // measured one after the backfill, or puts it back to 0) they are built again with it (free, no model call)
    const linkedWith = Number((await this.store.getMeta('digest_weight_linked')) ?? 0);
    if (linkedWith !== this.s.digestWeight) {
      const n = await this.store.vectors.relinkDigests();
      await this.store.setMeta('digest_weight_linked', String(this.s.digestWeight));
      this.log(`digest: weight ${linkedWith} -> ${this.s.digestWeight}; related items of ${n} items queued to be built again`);
    }
    // M47: the keyword index's languages and weights; items built with other languages are built again in the
    // background, a small batch at a time, so the worker and the surfaces are not held up
    const kwBefore = await this.store.items.keywordConfigs();
    const kwConfigs = searchConfigs(this.s.searchLanguages, await this.store.access.languagesSet(this.s.owner));
    const kwUnknown = unknownSearchLanguages(this.s.searchLanguages);
    if (kwUnknown.length) this.log(`search: search_languages: no word forms for ${kwUnknown.join(', ')} (their words match as written)`);
    if (await this.store.items.setKeywordConfigs(kwConfigs)) this.log(`search: keyword languages ${kwBefore.join(',') || 'none'} -> ${(await this.store.items.keywordConfigs()).join(',') || 'none'} (and exact words)`);
    this.store.items.keyword = this.s.keywordWeights;
    this.keywordBuild = this.buildKeywordIndex();
    // rank@1 stored an age bonus that never aged out: written again once without it (no model call, updated_at kept)
    const reranked = await this.store.items.rerankStale(importance, RANK_INSTRUCTION);
    if (reranked) this.log(`rank: ${reranked} items' importance written again without the age bonus (${RANK_INSTRUCTION})`);
    const lists = await this.store.items.backfillCategoryLists(await knownCategories(this.store));
    if (lists.done) this.log(`categories: ${lists.done} items given a weighted list, ${lists.empty} of them with none at 30% or more (uncategorized)`);
    const inherited = await this.store.items.inheritCategories();
    if (inherited) this.log(`categories: ${inherited} research items given their request's categories`);
    const rb = await this.store.runs.backfill();
    if (rb.runs || rb.reports || rb.requests || rb.urls) {
      this.log(`research backfill: ${rb.runs} runs, ${rb.reports} reports, ${rb.requests} requests, ${rb.urls} report urls`);
    }
    const archived = await this.store.requests.archiveStored();
    if (archived) this.log(`requests: ${archived} pure requests archived`);
    const n = await rescan(this.store, PATTERNS_VERSION);
    if (n) this.log(`re-scan: ${n} items queued after a secret-pattern change`);
    if (this.s.backupDir) {
      const bk = checkBackupDir(this.s.backupDir);
      if (!bk.ok) {
        await this.store.setMeta(BACKUP_ERROR_META_KEY, JSON.stringify({ at: new Date().toISOString(), error: bk.reason }));
        this.log(`backup: ${bk.reason}`);
      } else if (await this.store.getMeta(BACKUP_ERROR_META_KEY)) {
        await this.store.setMeta(BACKUP_ERROR_META_KEY, '');
      }
    } else if (await this.store.getMeta(BACKUP_ERROR_META_KEY)) {
      await this.store.setMeta(BACKUP_ERROR_META_KEY, '');
    }
    // M6: resume draining any enabled chat sources that still have held deliveries from before a restart
    for (const [name, count] of await this.store.sources.heldCounts()) {
      if (count <= 0) continue;
      const src = await this.store.sources.get(name);
      if (src?.enabled && src.connector === 'chat') {
        await this.store.sources.retryStuckHeld(name);
        void this.connectors.startDrain(name, { maxOriginalBytes: this.s.maxOriginalBytes, mergeMinutes: this.s.mergeMinutes, wake: () => this.worker.wake(), log: this.log });
      }
    }
    if (this.s.mailManageSubscription) {
      this.reconcileMailSubscriptions();
    } else {
      await clearAllMailSubErrors(this.store);
    }
  }

  /** Run mail subscription reconciliation in the background (non-blocking, single-flight). */
  reconcileMailSubscriptions(): Promise<void> {
    if (this.mailSubTask) return this.mailSubTask;
    this.mailSubTask = (async () => {
      try {
        await ensureMailSubscriptions(this.store, this.s.mailIn, this.io, this.s.localRealm, this.log, () => this.closing);
      } catch (e) {
        this.log(`mail subscriptions: ${(e as Error).message.slice(0, 160)}`);
      } finally {
        this.mailSubTask = null;
      }
    })();
    return this.mailSubTask;
  }

  /** The query vector for search, made by the enrich executor; null means keyword search only. */
  readonly embedQuery: EmbedQuery = async (q, principal, onWordsOnly) => {
    if ((await this.budget.state()).left_usd <= 0) {
      this.log('query vector: daily budget used up');
      onWordsOnly?.('daily budget used up');
      return null;
    }
    try {
      const r = await this.bus.call(this.s.enrich, JSON.stringify({ embed_query: q, model: this.s.embedModel }), 20000);
      const d = JSON.parse(r.body);
      if (!d.ok || !Array.isArray(d.vector)) {
        this.log('query vector: the model call failed');
        onWordsOnly?.('the model call failed');
        return null;
      }
      for (const u of d.usage ?? []) await this.store.usage.record({ ...u, messageId: u.messageId ?? r.messageId, principal: principal ?? null });
      return { model: String(d.model), vector: d.vector };
    } catch {
      this.log('query vector: the model call failed');
      onWordsOnly?.('the model call failed');
      return null;
    }
  };

  /** Dry-run summary preview (M32): runs SUMMARIZE on the enrich executor and returns the result without storing. */
  readonly sampleSummarize = async (item: { id: number; kind: string; title: string; body: string }) => {
    const used = await this.budget.used();
    if (used) throw new Error(used);
    const c = cut(`${item.title}\n\n${item.body}`, this.s.maxModelChars);
    const r = await this.bus.call(
      this.s.enrich,
      JSON.stringify({
        sample_summarize: true, kind: item.kind, item_title: item.title, text: c.text, cut: c.cut,
        model: this.s.textModel, instruction: SUMMARIZE,
      }),
      45000,
    );
    const d = JSON.parse(r.body);
    if (!d.ok || !d.summary) throw new Error(String(d.error ?? 'sample summarize failed'));
    for (const u of d.usage ?? []) await this.store.usage.record({ ...u, itemId: item.id, messageId: u.messageId ?? r.messageId });
    return { ...d.summary, model: String(d.model ?? this.s.textModel) };
  };

  /** M31: one chat call on the enrich executor for category proposals; the cost is recorded as usage. */
  readonly suggestCategories = async (input: string) => {
    const r = await this.bus.call(this.s.enrich, JSON.stringify({ suggest_categories: true, text: input, model: this.s.textModel, instruction: SUGGEST_CATEGORIES }), 180000);
    const d = JSON.parse(r.body);
    let cost = 0;
    for (const u of d.usage ?? []) { await this.store.usage.record({ ...u, itemId: null, messageId: u.messageId ?? r.messageId }); cost += Number(u.cost ?? 0); }
    if (!d.ok) throw new Error(String(d.error ?? 'suggest failed'));
    return { text: String(d.text ?? ''), model: String(d.model ?? this.s.textModel), cost };
  };

  /** M37: a run's own call (joining, pairs) on the enrich executor; the core checks the answer, records the cost. */
  readonly ideaCall: ModelCall = async o => {
    const r = await this.bus.call(this.s.enrich, JSON.stringify({ idea_call: true, purpose: o.purpose, model: o.model, instruction: o.instruction, text: o.text, timeout_ms: Math.max(10000, o.timeoutMs - 15000) }), o.timeoutMs);
    const d = JSON.parse(r.body);
    const usage = (d.usage ?? []).map((u: any) => ({ ...u, messageId: u.messageId ?? r.messageId }));
    if (!d.ok) {
      for (const u of usage) await this.store.usage.record({ ...u, itemId: null });   // a failed call may still have cost
      throw new Error('the IDEAs call failed');
    }
    return { text: String(d.text ?? ''), model: String(d.model ?? o.model), usage };
  };

  /** The golden set's triage call (H49): one made-up item through the triage executor; nothing stored, its cost recorded. */
  readonly goldenTriage = async (payload: unknown) => {
    const r = await this.bus.call(this.s.triage, JSON.stringify({ golden_triage: true, payload }), 60000);
    const d = JSON.parse(r.body);
    let cost = 0;
    for (const u of d.usage ?? []) { await this.store.usage.record({ ...u, itemId: null, messageId: u.messageId ?? r.messageId }); cost += Number(u.cost ?? 0); }
    // a failed answer may still have cost money: the cost goes with the error, so the run counts it
    if (!d.ok) throw Object.assign(new Error(String(d.error ?? 'golden triage failed')), { cost });
    return { result: d.result, cost };
  };

  /** A message in #memex's inbox: a schedule firing, or a command. The returned text is the answer. */
  async command(m: InMessage): Promise<string | null> {
    if (m.topic === 'schedule') {
      if (!this.names.same(m.from, '#bus')) return null;   // only the local bus fires schedules
      await this.schedule(m.body.trim());
      return null;
    }
    if (this.executors.has(m.from)) return null;      // executors answer on job topics, never command
    if (this.names.same(m.from, this.s.web)) return m.ask ? null : JSON.stringify(await this.relay(m.body));
    if (m.topic === 'memex-reply') {
      try {
        const d = JSON.parse(m.body);
        const postedId = String(d.posted_id ?? d.message_id ?? d.ts ?? '');
        const itemId = Number(d.item_id ?? 0);
        const network = String(d.network ?? '');
        const chat = String(d.chat ?? '');
        if (postedId && network && chat) {
          await this.store.chatPosts.record(network, chat, postedId, itemId || null, d.kind ?? 'reply');
        }
      } catch { /* receipt parse failed, mapping not recorded */ }
      return null;
    }
    if (this.isAskAgent(m.from) && !m.ask) return this.askReply(m);
    if (m.ask === 'help') return HELP;
    if (m.ask === 'status') return this.answer(await this.api.call(await this.access.ofBusSender(m.from), 'status', {}, 'bus'));
    if (m.ask) return null;
    let cmd;
    try { cmd = parseCommand(m.body); } catch (e) { return `error: ${(e as Error).message}`; }
    if (cmd.op === 'help') return HELP;
    const p = await this.access.ofBusSender(m.from);
    // the memex command and desktop capture reach the core over the bus; they say which they are (H27)
    const { surface, ...args } = cmd.args as Record<string, unknown> & { surface?: string };
    const via: Surface = surface === 'cli' || surface === 'desktop' ? surface : 'bus';
    return this.answer(await this.api.call(p, cmd.op, args, via));
  }

  /**
   * A request relayed by the local endpoint (#memex/web): {token_hash, surface, op, args}. The
   * principal is the token's, never the endpoint's own; no token, no access. The answer is the
   * structured API result, so the endpoint can map it to an HTTP status.
   */
  async relay(body: string): Promise<ApiResult> {
    let r: any;
    try { r = JSON.parse(body); } catch { return { ok: false, error: 'bad-request', message: 'relay body is not JSON' }; }
    const p = await this.access.ofTokenHash(typeof r?.token_hash === 'string' ? r.token_hash : null);
    if (!p) return { ok: false, error: 'denied', message: 'no valid token' };
    if (typeof r.op !== 'string') return { ok: false, error: 'bad-request', message: 'op is required' };
    if (r.op === 'ask') return this.askRelay(p, r.args && typeof r.args === 'object' ? r.args : {});
    const surface = (SURFACES as readonly string[]).includes(r.surface) ? r.surface as Surface : 'api';
    return this.api.call(p, r.op, r.args && typeof r.args === 'object' ? r.args : {}, surface);
  }

  private pendingAsks = new Map<string, { principal: string; question: string; readable: { id: number; title: string; body: string }[]; rid: number; expiresAt: number }>();

  async askEstimate(p: Principal, question: string): Promise<ApiResult> {
    if (!question || typeof question !== 'string') return { ok: false, error: 'bad-request', message: 'question is required' };
    const rid = await this.budget.reserveCommand('chat-ask');
    if (rid === false) return { ok: false, error: 'denied', message: await this.budget.refusal(this.budget.estimate('chat-ask'), 'this question') };
    const hits = await searchItems(this.store, p, question, { limit: 10 }, this.embedQuery);
    const readable: { id: number; title: string; body: string }[] = [];
    for (const h of hits) {
      const item = await this.store.items.internal(h.id);
      if (!item) continue;
      const extra = (item.extra ?? {}) as Record<string, unknown>;
      const ok = await modelMayRead(this.store, { trust: item.trust, held: item.held, extra, source: item.source });
      if (!ok) continue;
      readable.push({ id: item.id, title: item.title, body: (item.body ?? '').slice(0, 2000) });
      if (readable.length >= 5) break;
    }
    if (readable.length === 0) {
      await this.budget.settleCommand(rid, []);
      return { ok: false, error: 'not-found', message: 'no items found that can answer this question' };
    }
    const pendingId = randomBytes(16).toString('hex');
    this.pendingAsks.set(pendingId, { principal: p.name, question, readable, rid, expiresAt: Date.now() + 300_000 });
    if (this.pendingAsks.size > 500) { const it = this.pendingAsks.keys().next(); if (!it.done) this.pendingAsks.delete(it.value); }
    const budget = await this.budget.state();
    return { ok: true, data: { state: 'estimate', items_found: readable.length, budget_left_usd: budget.left_usd, pending_id: pendingId } };
  }

  async askGo(p: Principal, pendingId: string): Promise<ApiResult> {
    const ask = this.pendingAsks.get(pendingId);
    if (!ask || ask.principal !== p.name || Date.now() > ask.expiresAt) {
      if (ask) this.pendingAsks.delete(pendingId);
      return { ok: false, error: 'denied', message: 'invalid or expired ask token' };
    }
    this.pendingAsks.delete(pendingId);
    const { question, readable, rid } = ask;
    const context = readable.map(r => `[${r.id}] ${r.title}\n${r.body}`).join('\n\n---\n\n');
    const instruction = {
      name: 'chat-ask', version: 1,
      text: `Answer the question using ONLY the provided context. Be concise (1-3 sentences). If the context doesn't contain the answer, say so. Cite item numbers in brackets like [123].`,
    };
    try {
      const r = await this.bus.call(this.s.enrich, JSON.stringify({
        idea_call: true, purpose: 'chat-ask', model: this.s.textModel,
        instruction, text: `Question: ${question}\n\nContext:\n${context}`, timeout_ms: 25000,
      }), 30000);
      const d = JSON.parse(r.body);
      const usage = (d.usage ?? []).map((u: any) => ({ ...u, itemId: null, messageId: u.messageId ?? r.messageId }));
      await this.budget.settleCommand(rid, usage);
      let cost = 0;
      for (const u of usage) cost += Number(u.cost ?? 0);
      if (!d.ok) return { ok: false, error: 'failed', message: 'the model call failed' };
      const answer = String(d.text ?? '').trim();
      const sources = readable.map(r => ({ id: r.id, title: r.title, url: `${this.s.webUrl}/item/${r.id}` }));
      return { ok: true, data: { answer, sources, cost_usd: cost } };
    } catch (e) {
      await this.budget.settleCommand(rid, []);
      return { ok: false, error: 'failed', message: (e as Error).message.slice(0, 100) };
    }
  }

  private async askRelay(p: Principal, args: Record<string, unknown>): Promise<ApiResult> {
    if (args.action === 'go') {
      const pendingId = typeof args.pending_id === 'string' ? args.pending_id : '';
      if (!pendingId) return { ok: false, error: 'bad-request', message: 'pending_id is required for go' };
      return this.askGo(p, pendingId);
    }
    const question = typeof args.question === 'string' ? args.question.trim() : '';
    if (!question) return { ok: false, error: 'bad-request', message: 'question is required' };
    return this.askEstimate(p, question);
  }

  private answer(r: ApiResult): string {
    return r.ok ? JSON.stringify(r.data) : `error: ${r.message}`;
  }

  /** An answer from the dispatched executor on topic job:<id>. Returns false if it is not an expected job result. */
  async result(m: InMessage): Promise<boolean> {
    const id = jobIdOf(m.topic);
    if (id === null) return false;
    let expected = this.dispatched.get(id);
    if (!expected) {
      const job = await this.store.jobs.get(id);
      if (job) expected = this.worker.executorOf(job.step);
    }
    if (!expected || !this.names.same(m.from, expected)) {
      this.log(`job ${id}: result from unexpected sender ${m.from}${expected ? ` (expected ${expected})` : ''}, dropped`);
      return false;
    }
    this.dispatched.delete(id);
    await this.worker.onResult(id, m.body, m.message_id);
    return true;
  }

  /**
   * Whether an answer in the core's inbox goes to onReply: a job answer (topic job:<id>) from anyone
   * but the core itself, under either spelling of its name (M27).
   */
  matchesReply(m: Pick<InMessage, 'from' | 'topic'>): boolean {
    return m.topic?.startsWith('job:') === true && !this.names.same(m.from, this.s.name);
  }

  /**
   * An answer the SDK hands over: a job result, or the owner's reply to a question or digest memex
   * posted (it carries `re`). Returns the text to answer the owner with, or null. `ignored` is true
   * when it was neither.
   */
  async onReply(m: InMessage): Promise<{ answer: string | null; ignored: boolean }> {
    if (await this.result(m)) return { answer: null, ignored: false };
    if (this.isAskAgent(m.from)) {
      const answer = await this.command(m).catch(e => `error: ${(e as Error).message.slice(0, 200)}`);
      return { answer, ignored: false };
    }
    return { answer: null, ignored: true };
  }

  /** A connector inbox message. folder.in answers FileScan only after storing (H29). */
  async inbox(kind: InboxKind, m: InMessage): Promise<string | null> {
    if (m.ask === 'help') return `memex ${kind} inbox: ${this.connectors.connector(kind)?.info.help ?? ''}`;
    if (m.ask) return null;
    const src = await this.sourceFor(kind, m);
    if (!src) {
      await this.store.usage.couldNotIngest(`${kind}.in`, null, 'no source for this sender', m.message_id);
      return kind === 'folder' ? 'error: no folder source for this sender' : null;
    }
    const d: Delivery = { body: m.body, from: m.from, topic: m.topic, tag: m.tag, messageId: m.message_id };
    // M45: chat commands intercepted before ingest
    if (kind === 'chat') {
      const handled = await this.chatCommand(src, d);
      if (handled) return null;
    }
    let rs;
    try {
      // FileScan is told ok only once every arrival is stored; a failure is answered as one, and it calls again (H29)
      rs = await this.connectors.deliver(src, d, { maxOriginalBytes: this.s.maxOriginalBytes, io: this.io, log: this.log,
        mergeMinutes: kind === 'chat' ? this.s.mergeMinutes : 0, wake: () => this.worker.wake(), strict: kind === 'folder' });
    } catch (e) {
      const why = String((e as Error).message);
      return why === 'source is paused' ? 'error: source is paused' : `error: not stored: ${scanText(why.slice(0, 160)).masked}`;
    }
    if (rs.some(r => r.status === 'stored' || r.status === 'updated')) this.worker.wake();
    if (kind === 'chat') void this.chatReplies(src, rs, d).catch(e => this.log(`reply: ${(e as Error).message.slice(0, 160)}`));
    return kind === 'folder' ? FOLDER_OK : null;
  }

  // ---- chat replies (M40, D62) ----
  // Reply state is per message, keyed by messageKey(chat) in extra.replies.

  private chatSourceSettings(row: { settings: unknown } | null): { mode: ReplyMode; authors: string[] } {
    const s = (row?.settings ?? {}) as Record<string, unknown>;
    const v = s.replies;
    const mode: ReplyMode = v === 'all' || v === 'off' ? v : 'requests';
    const authors = Array.isArray(s.reply_authors) ? (s.reply_authors as string[]) : [];
    return { mode, authors };
  }

  private async chatReplies(src: string, rs: { status: string; id: number | null; held?: boolean; research?: string | null; reason?: string }[], d: Delivery): Promise<void> {
    const row = await this.store.sources.get(src);
    const { mode, authors } = this.chatSourceSettings(row);
    if (mode === 'off') return;
    const chat = chatFromDelivery(d);
    if (!chat) return;
    if (authors.length && !authors.includes(chat.author || '')) return;
    const hasEnrich = row?.external_models ?? false;
    for (const r of rs) {
      if (r.status === 'refused' && r.id === null) {
        if (mode === 'all') await this.chatReply(src, chat, notSavedCommandText(r.reason ?? 'refused', this.s.chatHelpUrl));
        continue;
      }
      if (r.id === null) continue;
      const item = await this.store.items.internal(r.id);
      if (!item) continue;
      const extra = (item.extra ?? {}) as Record<string, any>;
      const mk = messageKey(chat);
      const replies = (extra.replies ?? {}) as Record<string, ReplyState>;
      const rs1 = replies[mk];
      // M43+M45: free-check junk (small talk) → "Not saved" immediately, no pending
      if (item.noindex === 'junk' && item.route === 'ignore' && mode === 'all' && !rs1?.not_saved) {
        const reason = (extra.noindex as Record<string, unknown>)?.reason ?? 'junk';
        await this.chatReply(src, chat, notSavedCommandText(String(reason), this.s.chatHelpUrl));
        await this.store.items.mergeExtra(r.id, { replies: { ...replies, [mk]: { ...rs1, not_saved: true } }, chat: { ...(extra.chat ?? {}), author: chat.author } });
        continue;
      }
      const merge: Record<string, unknown> = {};
      // a URL in the message that memex already holds as a link item → Already saved
      // guard: only reveal a link item's title when everyone who sees the chat can see the item
      if (r.status === 'stored' && mode === 'all' && !rs1?.saved && row) {
        const chatSourceGroups = await this.store.groups.groupsOfSource(src);
        const chatOwnerOnly = row.visibility === 'private' && chatSourceGroups.length === 0;
        const urls = explicitLinks(item.body ?? item.title).urls;
        for (const u of urls) {
          const cu = canonicalUrl(u);
          if (!cu) continue;
          const linkId = await this.store.items.findByKey('link', cu);
          if (linkId === null) continue;
          const linkItem = await this.store.items.internal(linkId);
          if (!linkItem || linkItem.held) continue;
          if (chatOwnerOnly) {
            // owner-only chat: any non-held link item is fine
          } else {
            // shared chat: link item must be public, no shares, not held
            if (linkItem.visibility !== 'public') continue;
            const linkItemGroups = await this.store.groups.groupsOfItem(linkId);
            const linkSourceGroups = await this.store.groups.groupsOfSource(linkItem.source);
            if (linkItemGroups.length > 0 || linkSourceGroups.length > 0) continue;
          }
          const link = itemLink(this.s.webUrl, linkId);
          merge.replies = { ...replies, [mk]: { ...rs1, saved: true } };
          await this.chatReply(src, chat, alreadySavedText(linkItem.title, link));
          break;
        }
      }
      if (!merge.replies) {
        const decision = shouldReplyIngest({ mode, status: r.status, held: r.held ?? item.held, research: (r.research as string) ?? null, replyState: rs1, hasEnrich });
        if (decision.kind !== 'none') {
          const link = itemLink(this.s.webUrl, r.id);
          let text: string;
          switch (decision.kind) {
            case 'saved': text = savedText(item.title, link); break;
            case 'already-saved': text = alreadySavedText(item.title, link); break;
            case 'researching': text = researchingText(item.title); break;
            case 'not-saved': text = notSavedText(r.held ? 'held for review' : r.reason ?? 'refused'); break;
            default: continue;
          }
          const flag = decision.kind === 'not-saved' ? 'not_saved' : decision.kind === 'already-saved' ? 'saved' : decision.kind;
          merge.replies = { ...replies, [mk]: { ...rs1, [flag]: true } };
          await this.chatReply(src, chat, text);
        } else if (mode === 'all' && r.status === 'stored' && hasEnrich && !rs1?.saved) {
          merge.replies = { ...replies, [mk]: { ...rs1, pending: true } };
        }
      }
      merge.chat = { ...(extra.chat ?? {}), author: chat.author };
      await this.store.items.mergeExtra(r.id, merge);
    }
  }

  private async afterJob(itemId: number, step: string, _outcome: 'done' | 'failed' | 'parked'): Promise<void> {
    const item = await this.store.items.internal(itemId);
    if (!item) return;
    const extra = (item.extra ?? {}) as Record<string, any>;
    const chat = extra.chat as ChatExtra | undefined;
    if (!chat) return;
    const src = item.source;
    const row = await this.store.sources.get(src);
    const { mode, authors } = this.chatSourceSettings(row);
    if (mode === 'off') return;
    if (authors.length && !authors.includes(chat.author || '')) return;
    const replies = (extra.replies ?? {}) as Record<string, ReplyState>;

    if (step === 'research') {
      const mk = messageKey(chat);
      const rs1 = replies[mk];
      const rs2 = extra.research?.state;
      const researchState: 'done' | 'capped' | 'failed' = rs2 === 'done' ? 'done' : rs2 === 'capped' ? 'capped' : 'failed';
      const decision = shouldReplyResearch({ mode, state: researchState, replyState: rs1 });
      if (decision.kind === 'none') return;
      if (decision.kind === 'failed') {
        let raw = extra.research?.reason;
        if (!raw) raw = await this.store.jobs.lastError(itemId, 'research');
        const reason = scanText(String(raw ?? 'unknown error').slice(0, 200)).masked;
        await this.store.items.mergeExtra(itemId, { replies: { ...replies, [mk]: { ...rs1, failed: true } } });
        await this.chatReply(src, chat, researchFailedText(reason));
        return;
      }
      const reportId = extra.research?.report;
      if (!reportId) return;
      const report = await this.store.items.internal(reportId);
      if (!report) return;
      const link = itemLink(this.s.webUrl, reportId);
      const cost = extra.research?.run ? await this.store.runs.cost(extra.research.run) : 0;
      await this.store.items.mergeExtra(itemId, { replies: { ...replies, [mk]: { ...rs1, report: true } } });
      await this.chatReply(src, chat, reportText(report.title, link, cost));
      return;
    }

    // enrich, triage or decide: send pending Saved (or Not saved for junk) replies if no more paid work remains
    if (step !== 'enrich' && step !== 'triage' && step !== 'decide') return;
    const jobs = await this.store.jobs.ofItem(itemId);
    const active = jobs.some(j => (j.step === 'enrich' || j.step === 'triage' || j.step === 'decide') && j.state !== 'done' && j.state !== 'failed');
    if (active) return;
    const isJunk = item.route === 'ignore';
    for (const [mk, rs1] of Object.entries(replies)) {
      if (!rs1.pending || rs1.saved) continue;
      if (replyCount(rs1) >= 2) continue;
      const claimed = await this.store.items.claimReplySaved(itemId, mk);
      if (!claimed) continue;
      const chatForKey = { ...chat, message: mk.split(':').slice(2).join(':') };
      if (isJunk) {
        const reason = (extra.decided as Record<string, unknown>)?.as === 'junk' ? 'junk'
          : (extra.triage as Record<string, unknown>)?.label ?? 'junk';
        await this.chatReply(src, chatForKey as ChatExtra, notSavedCommandText(String(reason), this.s.chatHelpUrl));
      } else {
        const link = itemLink(this.s.webUrl, itemId);
        await this.chatReply(src, chatForKey as ChatExtra, savedText(item.title, link));
      }
    }
  }

  private async chatReply(src: string, chat: ChatExtra, text: string): Promise<void> {
    const row = await this.store.sources.get(src);
    const agent = (row?.settings as any)?.agent as string | undefined;
    if (!agent) return;
    const body = replyBody(chat, text);
    try { await this.bus.send(agent, body, { topic: 'memex-reply' }); }
    catch (e) { this.log(`reply to ${chat.network}:${chat.id}: ${(e as Error).message.slice(0, 120)}`); }
  }

  // ---- chat commands (M45, D67) ----

  private async chatAsk(src: string, chat: ChatExtra, question: string, p: Principal): Promise<void> {
    const r = await this.askEstimate(p, question);
    if (!r.ok) {
      const msg = r.message?.startsWith(LIMIT_WORDS)
        ? `⚠ ${r.message}`
        : 'No items found that can answer this question.';
      await this.chatReply(src, chat, msg);
      return;
    }
    const d = r.data as { pending_id: string };
    const ans = await this.askGo(p, d.pending_id);
    if (!ans.ok) {
      await this.chatReply(src, chat, ans.message?.startsWith(LIMIT_WORDS) ? `⚠ ${ans.message}` : `⚠ Could not answer: ${ans.message}. Try asking again.`);
      return;
    }
    const ad = ans.data as { answer: string; sources: { id: number; title: string; url: string }[]; cost_usd: number };
    await this.chatReply(src, chat, askAnswerText(ad.answer, ad.sources.map(s => ({ id: s.id, title: s.title })), this.s.webUrl, ad.cost_usd));
  }

  private async rewriteSearchQuery(raw: string, p: Principal): Promise<string> {
    const rid = await this.budget.reserveCommand('search-rewrite');
    if (rid === false) return raw;
    try {
      const langs = await this.store.access.languages(await languageOwner(this.store, p.name, p.user));
      const langList = langs.join(', ');
      const instruction = {
        name: 'search-rewrite', version: 1,
        text: `Rewrite this search query for a knowledge base. Fix spelling, add synonyms and translations to these languages: ${langList}. Return JSON: {"query":"rewritten query"}. Keep it short, use only the user's words and close synonyms. Do not add unrelated terms.`,
      };
      const r = await this.bus.call(this.s.enrich, JSON.stringify({ idea_call: true, purpose: 'search-rewrite', model: this.s.textModel, instruction, text: raw, timeout_ms: 10000 }), 15000);
      const d = JSON.parse(r.body);
      const usage = (d.usage ?? []).map((u: any) => ({ ...u, itemId: null, messageId: u.messageId ?? r.messageId }));
      await this.budget.settleCommand(rid, usage);
      if (!d.ok) return raw;
      try {
        const parsed = JSON.parse(d.text);
        if (typeof parsed.query === 'string' && parsed.query.trim()) return parsed.query.trim();
      } catch { /* JSON parse failed, use raw */ }
    } catch {
      await this.budget.settleCommand(rid, []);
    }
    return raw;
  }

  private async chatCommand(src: string, d: Delivery): Promise<boolean> {
    let m: any;
    try { m = JSON.parse(d.body); } catch { return false; }
    const text = String(m.text ?? '').trim();
    if (isOwnReply(text)) return false;
    const cmd = parseChatCommand(text);
    if (!cmd) return false;
    const chat = chatFromDelivery(d);
    if (!chat) return false;
    const row = await this.store.sources.get(src);
    const { mode, authors } = this.chatSourceSettings(row);
    if (mode === 'off') return false;
    const isOwnerChat = mode === 'all';
    const authorAllowed = authors.length === 0 ? isOwnerChat : authors.includes(chat.author || '');
    // "research list" (item 479) is never a research, whoever types it: pointed to the private chat, not stored
    if (!authorAllowed && cmd.kind === 'runs') { await this.chatReply(src, chat, privateChatText()); return true; }
    if (!authorAllowed) return false;
    // reply commands without a reply context → normal text
    if (REPLY_COMMANDS.has(cmd.kind) && !chat.thread) return false;
    if (needsAuth(cmd.kind) || needsPrivateChat(cmd.kind)) {
      if (!isOwnerChat) { await this.chatReply(src, chat, privateChatText()); return true; }
      const chatSourceGroups = await this.store.groups.groupsOfSource(src);
      const ownerOnly = row?.visibility === 'private' && chatSourceGroups.length === 0;
      if (!ownerOnly) { await this.chatReply(src, chat, privateChatText()); return true; }
    }
    const owner = row?.owner ?? this.s.owner;
    const p = adminPrincipal(owner);
    let reply: string;
    switch (cmd.kind) {
      case 'help':
        reply = helpText(this.s.chatHelpUrl);
        break;
      case 'note': {
        if (!cmd.args) { reply = 'Usage: note: <text>'; break; }
        const noteBody = JSON.stringify({ text: cmd.args, surface: 'chat', addId: d.messageId ?? `${Date.now()}`, by: owner });
        const noteD: Delivery = { body: noteBody, from: d.from, topic: d.topic, tag: d.tag, messageId: d.messageId };
        try {
          const rs = await this.connectors.deliver('note', noteD, { maxOriginalBytes: this.s.maxOriginalBytes, io: this.io, log: this.log });
          if (rs.some(r => r.status === 'stored')) {
            this.worker.wake();
            const stored = rs.find(r => r.id !== null);
            if (stored?.id) {
              const link = itemLink(this.s.webUrl, stored.id);
              await this.chatReply(src, chat, savedText('Note', link));
            }
          }
        } catch (e) {
          reply = `⚠ Not saved: ${(e as Error).message.slice(0, 100)}. Try again or add in the web UI.`;
          break;
        }
        return true;
      }
      case 'status': {
        const [budget, savedToday, researchRunning] = await Promise.all([
          this.budget.state(), this.store.items.countToday(p), this.store.jobs.runningByStep(['research']),
        ]);
        const running = researchRunning.reduce((n, r) => n + r.n, 0);
        reply = statusText({ spent: budget.spent_today_usd, limit: budget.daily_limit_usd, left: budget.left_usd, running, savedToday });
        break;
      }
      case 'recent': {
        const n = Math.min(Math.max(1, parseInt(cmd.args, 10) || 10), 20);
        const hits = await feedItems(this.store, p, { limit: n });
        reply = recentText(hits.map(h => ({ id: h.id, title: h.title })), this.s.webUrl);
        break;
      }
      case 'runs': {
        const rs = await this.store.requests.active(p.user, 10);
        reply = runsText(rs.map(r => ({ id: r.id, title: r.title, state: r.state, reason: r.limit_wait ?? r.reason })), this.s.webUrl);
        break;
      }
      case 'ask': {
        if (!cmd.args) { reply = 'Usage: ask <question>'; break; }
        void this.chatAsk(src, chat, cmd.args, p).catch(e => this.log(`ask: ${(e as Error).message.slice(0, 160)}`));
        return true;
      }
      case 'search': {
        if (!cmd.args) { reply = 'Usage: search <query>'; break; }
        const q = await this.rewriteSearchQuery(cmd.args, p);
        const PAGE = 5;
        const all = await searchItems(this.store, p, q, { limit: PAGE + 1 }, this.embedQuery);
        const page = all.slice(0, PAGE);
        const total = all.length > PAGE ? PAGE + 1 : page.length;
        reply = searchResultText(
          page.map(h => ({ id: h.id, title: h.title, summary: h.snippet, starred: h.starred ?? false, vote: h.vote === 'up' ? 1 : h.vote === 'down' ? -1 : 0 })),
          0, total, this.s.webUrl, cmd.args,
        );
        const chatKey = `${chat.network}:${chat.id}`;
        if (all.length > PAGE) this.searchState.set(chatKey, { query: q, offset: PAGE });
        else this.searchState.delete(chatKey);
        break;
      }
      case 'more': {
        const chatKey = `${chat.network}:${chat.id}`;
        const ss = this.searchState.get(chatKey);
        if (!ss) { reply = 'No previous search. Use: search <query>'; break; }
        const PAGE = 5;
        const all = await searchItems(this.store, p, ss.query, { limit: PAGE + 1, offset: ss.offset }, this.embedQuery);
        const page = all.slice(0, PAGE);
        const total = all.length > PAGE ? ss.offset + PAGE + 1 : ss.offset + page.length;
        reply = searchResultText(
          page.map(h => ({ id: h.id, title: h.title, summary: h.snippet, starred: h.starred ?? false, vote: h.vote === 'up' ? 1 : h.vote === 'down' ? -1 : 0 })),
          ss.offset, total, this.s.webUrl, ss.query,
        );
        if (all.length > PAGE) this.searchState.set(chatKey, { query: ss.query, offset: ss.offset + PAGE });
        else this.searchState.delete(chatKey);
        break;
      }
      case 'yes': {
        const chatKey = `${chat.network}:${chat.id}`;
        const pending = this.pendingActions.get(chatKey);
        if (!pending || pending.expiresAt < Date.now()) {
          this.pendingActions.delete(chatKey);
          return false;
        }
        this.pendingActions.delete(chatKey);
        if (pending.kind === 'deep') {
          const link = itemLink(this.s.webUrl, pending.itemId);
          const r = pending.estimateId
            ? await this.api.call(p, 'confirm', { estimate: pending.estimateId, yes: true }, 'bus')
            : await this.api.call(p, 'research', { id: pending.itemId, deep: true }, 'bus');
          reply = r.ok ? `Deep research started — ${link}` : `⚠ Could not start deep research: ${r.message}.`;
        } else {
          reply = `⚠ Unknown pending action: ${pending.kind}. Run help for commands.`;
        }
        break;
      }
      case 'deep': case 'again': case 'archive': case 'undo': case 'star': case 'rewrite': {
        const post = await this.store.chatPosts.lookup(chat.network, chat.id, chat.thread!);
        if (!post?.item_id) return false;
        const chatKey = `${chat.network}:${chat.id}`;
        reply = await this.handleReplyCommand(cmd.kind, post.item_id, p, chatKey);
        break;
      }
      default:
        reply = `⚠ Command "${cmd.kind}" is not supported. Run help for commands.`;
    }
    await this.chatReply(src, chat, reply);
    return true;
  }

  private async handleReplyCommand(kind: ChatCommandKind, itemId: number, p: Principal, chatKey: string): Promise<string> {
    const link = itemLink(this.s.webUrl, itemId);
    switch (kind) {
      case 'star': {
        const r = await this.api.call(p, 'mark', { id: itemId, starred: true }, 'bus');
        if (!r.ok) return `⚠ Could not star: ${r.message}.`;
        return `Starred — ${link}`;
      }
      case 'archive': {
        const r = await this.api.call(p, 'archive', { id: itemId }, 'bus');
        if (!r.ok) return `⚠ Could not archive: ${r.message}.`;
        return `Archived — ${link}`;
      }
      case 'undo': {
        const r = await this.api.call(p, 'undo', { id: itemId }, 'bus');
        if (!r.ok) return `⚠ ${r.message}`;
        const d = r.data as { kind: string; jobs_dropped?: number };
        if (d.kind === 'request') return `Undone: research stopped — ${link}`;
        return `Undone: archived${d.jobs_dropped ? `, ${plural(d.jobs_dropped, 'queued job')} dropped` : ''} — ${link}`;
      }
      case 'deep': {
        const r = await this.api.call(p, 'research', { id: itemId, deep: true }, 'bus');
        if (!r.ok) {
          if (r.message?.startsWith(LIMIT_WORDS)) return `⚠ ${r.message}`;
          return `⚠ Could not start deep research: ${r.message}.`;
        }
        const d = r.data as { research?: string; estimate?: number; cost_usd?: number };
        if (d?.research === 'waiting' && d.estimate) {
          this.pendingActions.set(chatKey, { kind: 'deep', itemId, estimateId: d.estimate, expiresAt: Date.now() + 600_000 });
          const budget = await this.budget.state();
          const cost = Number(d.cost_usd ?? this.s.researchDeep.ceilingUsd);
          return `Deep research costs up to $${cost.toFixed(2)}. Budget left: $${budget.left_usd.toFixed(2)}. Reply yes to confirm.`;
        }
        return `Deep research started — ${link}`;
      }
      case 'again': {
        const r = await this.api.call(p, 'research', { id: itemId }, 'bus');
        if (!r.ok) return r.message?.startsWith(LIMIT_WORDS) ? `⚠ ${r.message}` : `⚠ Could not restart research: ${r.message}.`;
        return `Research restarted — ${link}`;
      }
      case 'rewrite': {
        const r = await this.api.call(p, 'rewrite', { id: itemId, action: 'go' }, 'bus');
        if (!r.ok) return r.message?.startsWith(LIMIT_WORDS) ? `⚠ ${r.message}` : `⚠ Could not rewrite: ${r.message}.`;
        return `Rewrite started — ${link}`;
      }
      default: return `⚠ Command "${kind}" is not supported. Run help for commands.`;
    }
  }

  /** Whether a sender is the chat agent memex asks the owner through (either local spelling). */
  isAskAgent(from: string): boolean { return Boolean(this.s.askAgent) && this.names.same(from, this.s.askAgent); }

  private async sourceFor(kind: InboxKind, m: InMessage): Promise<string | null> {
    const all = (await this.store.sources.list()).filter(x => x.connector === kind);
    const st = (x: { settings: Record<string, unknown> }, k: string) => String(x.settings?.[k] ?? '');
    const from = (x: { settings: Record<string, unknown> }, k: string) => this.names.same(st(x, k), m.from);
    if (kind === 'mail') return (all.find(x => from(x, 'imap_agent')) ?? (all.length === 1 && !st(all[0], 'imap_agent') ? all[0] : null))?.name ?? null;
    if (kind === 'folder') return all.find(x => from(x, 'filescan_agent'))?.name ?? null;
    return all.find(x => from(x, 'agent') && (!st(x, 'channel') || st(x, 'channel') === m.tag))?.name ?? null;
  }

  // ---- asking the owner in a chat: Unclear items, the daily digest (ask.ts) ----

  private async post(text: string, tag: string, buttons?: { text: string; data: string }[][]): Promise<string | null> {
    if (!this.s.askAgent || !this.s.askChat) return null;
    const body = buttons && this.s.askButtons
      ? JSON.stringify({ method: 'post', channel: this.s.askChat, text, buttons })
      : `post ${this.s.askChat} ${text}`;
    try { return await this.bus.send(this.s.askAgent, body, { topic: 'memex-ask', tag }); }
    catch (e) { this.log(`ask: ${(e as Error).message.slice(0, 160)}`); return null; }
  }

  /** M53: ask the owner which of a request's candidates to research; the reply (numbers) is matched to the post. */
  private async askChoice(id: number, text: string): Promise<void> {
    // the ask chat is the configured owner's: another person's request is picked on the web only
    if ((await this.store.items.internal(id))?.owner !== this.s.owner) return;
    const bus = await this.post(text, `pick-${id}`);
    if (bus) await this.store.items.setResearch(id, { ask_bus_id: bus });
  }

  /** Ask about Unclear items not asked yet, within the daily cap. */
  async askUnclear(): Promise<number> {
    if (!this.s.askAgent || !this.s.askChat) return 0;
    const room = this.s.askPerDay - await this.store.items.askedToday();
    if (room <= 0) return 0;
    let n = 0;
    for (const it of await this.store.items.toAsk(Math.min(room, 5))) {
      const id = await this.post(questionText(it), `ask-${it.id}`, QUESTION_BUTTONS);
      if (!id) break;
      await this.store.items.mergeExtra(it.id, { ask: { state: 'asked', bus_message_id: id, at: new Date().toISOString() } });
      n++;
    }
    return n;
  }

  async digest(): Promise<boolean> {
    const owner = adminPrincipal(this.s.owner);
    const unclear = await this.store.items.folder(owner, 'unclear', 200);
    const proposals = await this.store.items.folder(owner, 'proposals', 200);
    const junk = await this.store.items.folder(owner, 'junk', 200);
    const text = digestText({
      unclear: unclear.slice(0, 5), unclearCount: unclear.length, proposals: proposals.slice(0, 5), proposalCount: proposals.length,
      junkCount: junk.length, junkDays: this.s.junkDays,
    });
    if (!text) return false;
    const id = await this.post(text, 'digest');
    if (id) {
      await this.store.setMeta('digest_bus_id', id);
      // a reply decides only what this digest showed (a range like 238-243 skips the rest)
      await this.store.setMeta('digest_ids', JSON.stringify([...unclear.slice(0, 5), ...proposals.slice(0, 5)].map(x => x.id)));
    }
    return Boolean(id);
  }

  /** One decision of the owner on one item, through the API as the owner (audited like any other). */
  async decide(id: number, d: Decision): Promise<string> {
    const owner = adminPrincipal(this.s.owner);
    const route = d === 'junk' ? 'ignore' : d === 'note' || d === 'task' ? 'content' : null;
    const r = route ? await this.api.call(owner, 'route', { id, route }, 'bus')
      : d === 'research' ? await this.api.call(owner, 'research', { id, how: 'owner' }, 'bus')
      : await this.api.call(owner, 'purge', { id }, 'bus');
    if (!r.ok) return `#${id}: ${r.message}`;
    if (d === 'task') await this.store.items.mergeExtra(id, { decision: { label: 'task', at: new Date().toISOString() } });
    if (d !== 'purge') await this.store.items.mergeExtra(id, { ask: { state: 'answered', decision: d, at: new Date().toISOString() } });
    return `#${id} → ${d}`;
  }

  /** A message from the chat agent: the receipt of our post (nothing to do), or the owner's reply to it. */
  private async askReply(m: InMessage): Promise<string | null> {
    if (m.topic === 'memex-ask' && isPostReceipt(m.body)) {
      if (/^error:/i.test(m.body.trim())) this.log(`ask: ${m.body.slice(0, 160)}`);
      return null;
    }
    const text = replyText(m.body);
    const re = m.re ?? '';
    const choice = re ? await this.store.items.byChoiceAsk(re) : null;
    if (choice !== null) {
      const r = await this.api.call(adminPrincipal(this.s.owner), 'research', { id: choice, pick: text.match(/\d+/g) ?? [] }, 'bus');
      if (!r.ok) return `❓ ${r.message}`;
      const kids = (r.data as { children: number[] }).children;
      return `✅ researching ${kids.map(k => '#' + k).join(' ')}`;
    }
    const item = re ? await this.store.items.byAsk(re) : null;
    if (item !== null) {
      const d = decisionOf(text);
      return d ? `✅ ${await this.decide(item, d)}` : 'memex: reply note, task, junk, research or purge';
    }
    if (re && re === await this.store.getMeta('digest_bus_id')) {
      const { items, purgeJunk, unknown } = digestLines(text);
      const done: string[] = [];
      const shown = new Set<number>(JSON.parse(await this.store.getMeta('digest_ids') ?? '[]'));
      const skipped: number[] = [];
      for (const x of items) {
        if (shown.has(x.id)) done.push(await this.decide(x.id, x.decision)); else skipped.push(x.id);
      }
      if (skipped.length) done.push(`not in this digest, skipped: ${skipped.map(i => '#' + i).join(' ')}`);
      if (purgeJunk) done.push(`junk purged: ${await this.purgeJunk(0)}`);
      if (unknown.length) done.push(`not understood: ${unknown.slice(0, 3).join(' | ')}`);
      const ok = items.length > skipped.length || purgeJunk;
      return done.length ? `${ok ? '✅' : '❓'} ${done.join('; ')}` : 'memex: reply lines like "123 junk" or "238-243 research"';
    }
    return null;   // not a reply to anything memex asked
  }

  /** Junk older than `days` (0 = all Junk now) is purged; starred and held items stay. */
  async purgeJunk(days: number): Promise<number> {
    const ids = await this.store.items.oldJunk(days);
    for (const id of ids) await this.store.items.purge(id);
    if (ids.length) await this.store.access.audit(this.s.owner, 'purge', `junk:${ids.length}`, { days });
    return ids.length;
  }

  /**
   * Ask each folder source's FileScan agent for its status (read-only) and keep the answer. An agent that
   * does not answer is noted, not fatal. A newly paused one is told to the owner once, until it un-pauses;
   * memex never releases FileScan's delete guard.
   */
  async watchFolders(): Promise<FolderWatch[]> {
    const done: FolderWatch[] = [];
    for (const src of await this.store.sources.list()) {
      if (src.connector !== 'folder' || !src.enabled) continue;
      const agent = String((src.settings as Record<string, unknown>)?.filescan_agent ?? '');
      if (!agent) continue;
      const prev = await lastWatch(this.store, src.name);
      const at = new Date().toISOString();
      let r: ReturnType<typeof readStatus>;
      try { r = readStatus((await this.bus.call(agent, 'status', WATCH_TIMEOUT_MS)).body, this.s.name, this.names); }
      catch (e) { r = { ok: false, error: `unreachable: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
      let w: FolderWatch;
      if (!r.ok) {
        // the last answer and pause state are kept; only the error, failure streak and check time change
        const failStreak = (prev?.fail_streak ?? 0) + 1;
        let failTold = Boolean(prev?.fail_told);
        this.log(`filescan ${src.name}: ${r.error}`);
        if (failStreak >= WATCH_FAIL_THRESHOLD && !failTold) {
          if (await this.post(watchFailText(src.name, agent, r.error), `filescan-err-${src.name}`)) failTold = true;
        }
        w = { source: src.name, agent, at, error: r.error, answered_at: prev?.answered_at ?? null, paused: prev?.paused ?? null,
          pending: prev?.pending ?? null, tracked: prev?.tracked ?? null, effective_mode: prev?.effective_mode ?? null,
          asked: prev?.asked ?? false, fail_streak: failStreak, fail_told: failTold };
      } else {
        w = { source: src.name, agent, at, error: null, answered_at: at, paused: r.paused, pending: r.pending, tracked: r.tracked,
          effective_mode: r.effective_mode,
          // asked once per pause: a pause released and tripped again between two checks has another `at`
          asked: Boolean(r.paused && prev?.asked && prev.paused && String(prev.paused.at) === String(r.paused.at) && prev.paused.kind === r.paused.kind),
          fail_streak: 0, fail_told: false };
        if (r.paused && !w.asked) {
          this.log(`filescan ${src.name}: paused (${r.paused.reason})`);
          if (await this.post(pausedText(src.name, r.paused.reason), `filescan-${src.name}`)) w.asked = true;
        }
      }
      await saveWatch(this.store, w);
      done.push(w);
    }
    return done;
  }

  /** A schedule firing (Ops.md). */
  async schedule(name: string): Promise<void> {
    try {
      // M43, D68: memex no longer asks "What is it?": what triage cannot place goes to the research planner
      if (name === 'ask') return;
      if (name === 'digest') { await this.digest(); return; }
      if (name === 'filescan-status') { await this.watchFolders(); return; }
      if (name === 'junk-purge') {
        const n = await this.purgeJunk(this.s.junkDays); if (n) this.log(`junk purged: ${n}`);
        const cp = await this.store.chatPosts.purgeOld(); if (cp) this.log(`chat_posts purged: ${cp}`);
        return;
      }
      if (name === 'mail-catchup') {
        for (const src of await this.store.sources.list()) {
          if (src.connector !== 'mail' || !src.enabled) continue;
          const r = await this.connectors.catchUp(src.name, { maxOriginalBytes: this.s.maxOriginalBytes, io: this.io, log: this.log });
          if (r?.stored) { this.log(`catch-up ${src.name}: ${r.stored} stored`); this.worker.wake(); }
          const after = await this.store.sources.get(src.name);
          if (after?.last_error) await this.alert('connector-error', `${src.name}: ${after.last_error}`);
        }
      } else if (name === 'backup') {
        if (!this.s.backupDir) return;
        const b = await backup(this.store, this.s.backupDir, this.s.backupKeep);
        this.log(`backup: ${b.items} items, ${b.size} bytes`);
        const c = await checkBackup(this.store);
        if (!c?.ok) await this.alert('backup-failed', `restore check counted ${c?.items ?? -1} of ${c?.expected ?? '?'} items`);
      } else if (name === 'backup-check') {
        const c = await checkBackup(this.store);
        if (c && !c.ok) await this.alert('backup-failed', `restore check counted ${c.items} of ${c.expected} items`);
      } else if (name === 'rescan') {
        await rescan(this.store, PATTERNS_VERSION);
      } else {
        this.log(`schedule: unknown ${name.slice(0, 40)}`);
      }
    } catch (e) {
      this.log(`schedule ${name}: ${(e as Error).message.slice(0, 200)}`);
      if (name.startsWith('backup')) await this.alert('backup-failed', (e as Error).message);
    }
  }

  /** An alert line for #eventlog, without content (Ops.md). Never fails the caller. */
  async alert(kind: Parameters<typeof alertText>[0], detail: string): Promise<void> {
    try { await this.bus.send(this.eventlog, `write memex alert ${alertText(kind, detail)}`); }
    catch (e) { this.log(`alert not sent: ${(e as Error).message.slice(0, 120)}`); }
  }

  /** M47: build the keyword index of every item built with other languages (or none yet), KW_BATCH at a time. */
  private async buildKeywordIndex(): Promise<void> {
    let done = 0;
    try {
      const { stale, items } = await this.store.items.keywordStale();
      if (!stale) return;
      this.log(`search: building the keyword index of ${stale} of ${items} items, ${KW_BATCH} at a time`);
      const t0 = Date.now();
      let after = 0, said = Date.now();
      while (!this.closing) {
        const r = await this.store.items.keywordRebuild(after, KW_BATCH);
        if (r.last === null) break;
        after = r.last; done += r.done;
        if (Date.now() - said >= 30_000) { this.log(`search: keyword index ${done} of ${stale} built`); said = Date.now(); }
        await Bun.sleep(KW_PAUSE_MS);
      }
      this.log(`search: keyword index of ${done} items built in ${((Date.now() - t0) / 1000).toFixed(1)} s${this.closing ? ' (stopped: the rest at the next start)' : ''}`);
    } catch (e) {
      if (!this.closing) this.log(`search: the keyword index build failed after ${done} items: ${(e as Error).message.slice(0, 160)}`);
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.worker.stop();
    await this.keywordBuild;
    this.api.stopGolden();   // a golden items run makes no new call and writes nothing more
    await this.connectors.stopDrains();
    if (this.mailSubTask) await this.mailSubTask.catch(() => {});
    await this.store.close();
  }
}
