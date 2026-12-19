// Enrichment: the worker (Enrichment.md, H42, H61). Jobs live in the database; local steps run in the
// core, remote steps are sent to an executor agent with the job id as topic and their result comes
// back on the same topic. Paid steps pass the model check and reserve money first (H34, H47).
import type { Store } from '../storage/db.js';
import type { UsageEntry } from '../storage/usage.js';
import type { Job } from '../storage/jobs.js';
import { Budget } from '../models/budget.js';
import { mayCallModel } from '../models/guard.js';
import { isIndexable } from '../core/model.js';

export type InternalItem = NonNullable<Awaited<ReturnType<Store['items']['internal']>>>;

export interface StepContext { store: Store; job: Job; item: InternalItem }

export interface StepSpec {
  name: string;
  paid: boolean;
  /** bus name of the executor; absent means the step runs in the core */
  executor?: string;
  leaseSec: number;
  /** payload for the executor, or a reason to skip the paid work */
  build?(ctx: StepContext): Promise<unknown | { skip: string }>;
  /** a local step's work; returns its result */
  run?(ctx: StepContext): Promise<unknown>;
  /** writes the result; also called with {skipped} when build skipped. What it returns (if not undefined) is
   *  kept in the job row instead of the executor's answer (M37: the checked answer, never the raw one). */
  apply?(ctx: StepContext, result: any): Promise<unknown>;
  /** called when the gate refuses a paid step (e.g. route content without a model) */
  refused?(ctx: StepContext, reason: string): Promise<void>;
  /** called when the job is parked after its last attempt */
  parked?(ctx: StepContext, error: string): Promise<void>;
  /**
   * Packing (bulk categorize): up to this many jobs of the step go out in one message (step `packStep`,
   * on the first job's topic); each is gated, built and reserved as a single job, and each answer is
   * applied and finished as its own job. 1 or absent: one message per job, as before.
   */
  pack?: number;
  packStep?: string;
  /**
   * M43: the step indexes or enriches the item (embeddings, summary, tags, categories, related items, IDEAs,
   * a rewrite, triage): it is skipped, with nothing paid, for an item with a noindex reason. Checked when the
   * job starts and again when its answer arrives, so a flag set after the job was queued holds. Research,
   * fetch and the free step are not such steps: a request is researched although it is not indexed.
   */
  indexes?: boolean;
  /** M38: a failure in apply that a retry cannot change (a refused answer): the job fails at once, nothing paid again */
  finalError?(e: Error): boolean;
}

export interface SendOutcome { ok: boolean; busy?: boolean; messageId?: string; error?: string }
export interface JobTransport { send(to: string, topic: string, body: string): Promise<SendOutcome> }

/** final: the failure is the answer itself (M38: a rewrite cut at the output limit), not the way to it: no paid retry. */
export interface ResultMessage { ok: boolean; result?: unknown; error?: string; usage?: UsageEntry[]; final?: boolean }

export const jobTopic = (id: number) => `job:${id}`;
export const jobIdOf = (topic: string | undefined) => (topic && /^job:\d+$/.test(topic) ? Number(topic.slice(4)) : null);

export interface WorkerOptions {
  concurrency: number;      // jobs leased at once
  /** M31: at most this many jobs of a step running (sent, waiting for the executor) at once */
  stepCaps?: Record<string, number>;
  maxAttempts: number;
  baseDelaySec: number;
  log: (m: string) => void;
  /** M37: after each pass, not awaited (an IDEAs run's own call may take minutes) */
  afterTick?: () => Promise<unknown>;
  /** M40: called after a job finishes, fails terminally or is parked; not awaited. */
  afterJob?: (itemId: number, step: string, outcome: 'done' | 'failed' | 'parked') => Promise<void>;
}

export class Worker {
  private readonly steps = new Map<string, StepSpec>();
  private inFlight = 0;
  private lastDay = new Date().toDateString();
  private wakeFn: (() => void) | null = null;
  private stopping = false;
  readonly done: Promise<void>;
  private resolveDone!: () => void;

  constructor(private store: Store, private budget: Budget, private transport: JobTransport, private o: WorkerOptions, specs: StepSpec[]) {
    for (const s of specs) this.steps.set(s.name, s);
    this.done = new Promise(r => { this.resolveDone = r; });
  }

  wake(): void { const w = this.wakeFn; this.wakeFn = null; w?.(); }
  stop(): void { this.stopping = true; this.wake(); }
  /** Configured executor bus name for a step, if it runs remotely. */
  executorOf(step: string): string | undefined { return this.steps.get(step)?.executor; }

  /** One pass: sweep leases, release the daily limit on a new day, start what may start. */
  async tick(): Promise<number> {
    await this.store.jobs.sweep();
    await this.store.usage.settleOrphans();
    const today = new Date().toDateString();
    if (today !== this.lastDay) { this.lastDay = today; await this.store.jobs.release('daily_limit'); }
    let started = 0;
    while (!this.stopping && this.inFlight < this.o.concurrency) {
      const job = await this.store.jobs.lease(600, await this.open());
      if (!job) break;
      started++;
      this.inFlight++;
      const spec = this.steps.get(job.step);
      const size = spec?.executor && spec.packStep ? Math.max(1, spec.pack ?? 1) : 1;
      if (size > 1) {
        const jobs = [job];
        while (jobs.length < size) { const j = await this.store.jobs.lease(600, [job.step]); if (!j) break; jobs.push(j); }
        started += jobs.length - 1;
        this.startPack(jobs, spec!).catch(e => this.o.log(`pack ${job.id} ${job.step}: ${(e as Error).message}`)).finally(() => { this.inFlight--; });
        continue;
      }
      this.start(job).catch(e => this.o.log(`job ${job.id} ${job.step}: ${(e as Error).message}`)).finally(() => { this.inFlight--; });
    }
    if (this.o.afterTick) void this.o.afterTick().catch(e => this.o.log(`after pass: ${(e as Error).message.slice(0, 200)}`));
    return started;
  }

  /** The steps that may start now: a capped step with its cap of jobs running waits. */
  private async open(): Promise<string[]> {
    const all = [...this.steps.keys()];
    const caps = this.o.stepCaps ?? {};
    const capped = Object.keys(caps).filter(k => this.steps.has(k));
    if (!capped.length) return all;
    const rows = await this.store.jobs.runningByStep(capped);
    const full = new Set(rows.filter(x => Number(x.n) >= caps[x.step]).map(x => x.step));
    return all.filter(k => !full.has(k));
  }

  /** Run until stopped; a wake() starts the next pass at once. */
  async loop(intervalMs = 5000): Promise<void> {
    while (!this.stopping) {
      try { await this.tick(); } catch (e) { this.o.log(`worker: ${(e as Error).message}`); }
      await new Promise<void>(res => { const t = setTimeout(res, intervalMs); this.wakeFn = () => { clearTimeout(t); res(); }; });
    }
    this.resolveDone();
  }

  /** Lets the daily-limit waiters run again (the admin raised the limit). */
  async limitRaised(): Promise<void> { await this.store.jobs.release('daily_limit'); this.wake(); }

  /**
   * A settled reservation may free room under the daily limit: its waiters try again now, not at midnight (still over:
   * they wait again, with the new numbers).
   */
  private async releaseWaiters(): Promise<void> {
    if ((await this.budget.state()).left_usd > 0) await this.store.jobs.release('daily_limit');
  }

  /** The members of a pack in flight, by the first job's id (the topic the answer comes on). */
  private readonly packs = new Map<number, number[]>();

  /** A local step runs here; a remote one is prepared (gate, build, reserve) and sent. */
  private async start(job: Job): Promise<void> {
    const spec = this.steps.get(job.step)!;
    if (spec.run) {
      const item = await this.store.items.internal(job.item_id);
      if (!item) { await this.store.jobs.fail(job.id, 'item gone', 0); return; }
      if (spec.indexes && !isIndexable(item)) { await this.store.jobs.finish(job.id, { skipped: notIndexed(item) }); return; }
      const ctx: StepContext = { store: this.store, job, item };
      try {
        const result = await spec.run(ctx);
        if (spec.apply) await spec.apply(ctx, result);
        await this.store.jobs.finish(job.id, result ?? null);
      } catch (e) { await this.failed(ctx, spec, e); }
      return;
    }
    const ready = await this.prepare(job, spec);
    if (ready) await this.sendOne(ready.ctx, spec, ready.payload);
  }

  /**
   * One job up to its send: the paid gate, build (a skip finishes it), the reservation (capped: dropped;
   * the daily limit: waits). Returns what to send, or null when the job was handled here.
   */
  private async prepare(job: Job, spec: StepSpec): Promise<{ ctx: StepContext; payload: unknown } | null> {
    const item = await this.store.items.internal(job.item_id);
    if (!item) { await this.store.jobs.fail(job.id, 'item gone', 0); return null; }
    const ctx: StepContext = { store: this.store, job, item };
    try {
      // M43: out of the index, nothing is paid; not the step's refused(): that would change its route or request
      if (spec.indexes && !isIndexable(item)) {
        await this.store.jobs.finish(job.id, { skipped: notIndexed(item) });
        if (this.o.afterJob) void this.o.afterJob(job.item_id, job.step, 'failed').catch(() => undefined);
        return null;
      }
      if (spec.paid) {
        const g = mayCallModel(item);
        if (!g.ok) {
          if (spec.refused) await spec.refused(ctx, g.reason);
          await this.store.jobs.finish(job.id, { skipped: g.reason });
          if (this.o.afterJob) void this.o.afterJob(job.item_id, job.step, 'failed').catch(() => undefined);
          return null;
        }
      }
      const payload = spec.build ? await spec.build(ctx) : { item_id: item.id };
      if (payload && typeof payload === 'object' && 'skip' in (payload as object)) {
        const reason = String((payload as { skip: string }).skip);
        if (spec.refused) await spec.refused(ctx, reason);
        await this.store.jobs.finish(job.id, { skipped: reason });
        if (this.o.afterJob) void this.o.afterJob(job.item_id, job.step, 'failed').catch(() => undefined);
        return null;
      }
      const want: { amount?: number } = {};
      const ok = spec.paid ? await this.budget.reserve(job.id, item.id, job.step, want) : true;
      if (ok === 'capped') {
        await this.store.jobs.dropCapped(job.id);
        this.o.log(`job ${job.id} ${job.step} dropped: the run reached its estimate`);
        if (this.o.afterJob) void this.o.afterJob(job.item_id, job.step, 'failed').catch(() => undefined);
        return null;
      }
      if (!ok) {
        const why = await this.budget.refusal(want.amount, job.step === 'research' ? 'this run' : `this ${job.step} job`);
        await this.store.jobs.wait(job.id, 'daily_limit', why);   // the reason stays the key: raising the limit releases it
        this.o.log(`job ${job.id} ${job.step} waits: ${why}`);
        return null;
      }
      return { ctx, payload };
    } catch (e) { await this.failed(ctx, spec, e); return null; }
  }

  private async sendOne(ctx: StepContext, spec: StepSpec, payload: unknown): Promise<void> {
    const job = ctx.job;
    try {
      await this.store.jobs.extend(job.id, spec.leaseSec);
      const sent = await this.transport.send(spec.executor!, jobTopic(job.id), JSON.stringify({ job: job.id, step: job.step, attempt: job.attempts, payload }));
      if (!sent.ok) {
        await this.budget.release(job.id);
        if (sent.busy) { await this.store.jobs.putBack(job.id, 5); return; } // flow control: no attempt counted (D44)
        throw new Error(sent.error ?? 'send failed');
      }
      // the result arrives on the job topic: onResult()
    } catch (e) { await this.failed(ctx, spec, e); }
  }

  /** Several jobs of a packed step: each prepared as a single job, then one message for those that passed. */
  private async startPack(jobs: Job[], spec: StepSpec): Promise<void> {
    const ready: { ctx: StepContext; payload: unknown }[] = [];
    for (const job of jobs) { const r = await this.prepare(job, spec); if (r) ready.push(r); }
    if (!ready.length) return;
    if (ready.length === 1) { await this.sendOne(ready[0].ctx, spec, ready[0].payload); return; }
    const lead = ready[0].ctx.job;
    const ids = ready.map(r => r.ctx.job.id);
    try {
      for (const id of ids) await this.store.jobs.extend(id, spec.leaseSec);
      this.packs.set(lead.id, ids);
      const sent = await this.transport.send(spec.executor!, jobTopic(lead.id), JSON.stringify({
        job: lead.id, step: spec.packStep, attempt: lead.attempts, jobs: ids,
        payload: { size: spec.pack, items: ready.map(r => ({ job: r.ctx.job.id, ...(r.payload as object) })) },
      }));
      if (!sent.ok) {
        this.packs.delete(lead.id);
        for (const r of ready) await this.budget.release(r.ctx.job.id);
        if (sent.busy) { for (const id of ids) await this.store.jobs.putBack(id, 5); return; }
        throw new Error(sent.error ?? 'send failed');
      }
    } catch (e) {
      this.packs.delete(lead.id);
      for (const r of ready) await this.failed(r.ctx, spec, e);
    }
  }

  private async failed(ctx: StepContext, spec: StepSpec, e: unknown): Promise<void> {
    await this.budget.release(ctx.job.id);
    const out = await this.store.jobs.fail(ctx.job.id, (e as Error).message, this.o.maxAttempts, this.o.baseDelaySec);
    this.o.log(`job ${ctx.job.id} ${ctx.job.step} ${out}: ${(e as Error).message.slice(0, 200)}`);
    if (out === 'parked' && spec.parked) await spec.parked(ctx, (e as Error).message).catch(() => undefined);
  }

  /** A result from an executor. A late or repeated one is ignored, but its cost is still counted. */
  async onResult(jobId: number, body: string, messageId?: string): Promise<void> {
    let msg: ResultMessage;
    try { msg = JSON.parse(body); } catch { msg = { ok: false, error: 'result is not JSON' }; }
    // a pack's answer: one result per member job, each handled as that job's own result
    const members = this.packs.get(jobId);
    const pack = msg.ok && msg.result && typeof msg.result === 'object' ? (msg.result as { pack?: Record<string, ResultMessage> }).pack : undefined;
    if (members || (pack && typeof pack === 'object')) {
      this.packs.delete(jobId);
      const ids = members ?? Object.keys(pack!).map(Number);
      for (const id of ids) {
        const one = pack?.[String(id)];
        await this.one(id, one ?? { ok: false, error: msg.ok ? 'no answer for this job in its pack' : (msg.error ?? 'executor failed') }, messageId);
      }
      for (const k of Object.keys(pack ?? {})) if (!ids.includes(Number(k))) this.o.log(`pack ${jobId}: answer for job ${k} not in the pack ignored`);
      this.wake();
      return;
    }
    await this.one(jobId, msg, messageId);
    this.wake();
  }

  private async one(jobId: number, msg: ResultMessage, messageId?: string): Promise<void> {
    const job = await this.store.jobs.get(jobId);
    const usage = (msg.usage ?? []).map(u => ({ ...u, messageId: u.messageId ?? messageId ?? null }));
    if (!job || job.state !== 'running') {
      for (const u of usage) await this.store.usage.record({ ...u, itemId: job?.item_id ?? null, jobId });
      this.o.log(`job ${jobId}: late result ignored`);
      return;
    }
    await this.budget.settle(jobId, job.item_id, usage);
    await this.releaseWaiters();
    const spec = this.steps.get(job.step);
    const item = await this.store.items.internal(job.item_id);
    if (!spec || !item) { await this.store.jobs.fail(jobId, 'step or item gone', 0); return; }
    const ctx: StepContext = { store: this.store, job, item };
    try {
      if (!msg.ok) throw Object.assign(new Error(msg.error ?? 'executor failed'), { final: msg.final === true });
      // M43: flagged while the call was out: its answer is not written (no vectors, summary or tags)
      if (spec.indexes && !isIndexable(item)) { await this.store.jobs.finish(jobId, { skipped: notIndexed(item) }); return; }
      const kept = spec.apply ? await spec.apply(ctx, msg.result) : undefined;
      await this.store.jobs.finish(jobId, kept !== undefined ? kept : summarize(msg.result));
      if (this.o.afterJob) void this.o.afterJob(job.item_id, job.step, 'done').catch(() => undefined);
    } catch (e) {
      const final = (e as { final?: boolean }).final === true || Boolean(spec.finalError?.(e as Error));
      const out = await this.store.jobs.fail(jobId, (e as Error).message, final ? 0 : this.o.maxAttempts, this.o.baseDelaySec);
      this.o.log(`job ${jobId} ${job.step} ${out}: ${(e as Error).message.slice(0, 200)}`);
      if (out === 'parked' && spec.parked) await spec.parked(ctx, (e as Error).message).catch(() => undefined);
      if (out === 'parked' && this.o.afterJob) void this.o.afterJob(job.item_id, job.step, 'failed').catch(() => undefined);
    }
  }
}

/** M43: the skip reason of a step that indexes, for an item out of the index. */
export const notIndexed = (it: { noindex?: string | null }) => `not indexed (${it.noindex})`;

/** Job results kept in the job row are small: drop bulky fields (vectors, page texts). */
function summarize(r: unknown): unknown {
  if (!r || typeof r !== 'object') return r ?? null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r as object)) {
    if (k === 'chunks' || k === 'pages' || k === 'report' || k === 'vectors') out[k] = Array.isArray(v) ? `${v.length} entries` : typeof v === 'string' ? `${v.length} chars` : '…';
    else out[k] = v;
  }
  return out;
}
