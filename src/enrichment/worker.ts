// Enrichment: the worker (Enrichment.md, H42, H61). Jobs live in the database; local steps run in the
// core, remote steps are sent to an executor agent with the job id as topic and their result comes
// back on the same topic. Paid steps pass the model check and reserve money first (H34, H47).
import type { Store } from '../storage/db.js';
import type { UsageEntry } from '../storage/usage.js';
import type { Job } from '../storage/jobs.js';
import { Budget } from '../models/budget.js';
import { mayCallModel } from '../models/guard.js';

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
  /** writes the result; also called with {skipped} when build skipped */
  apply?(ctx: StepContext, result: any): Promise<void>;
  /** called when the gate refuses a paid step (e.g. route content without a model) */
  refused?(ctx: StepContext, reason: string): Promise<void>;
  /** called when the job is parked after its last attempt */
  parked?(ctx: StepContext, error: string): Promise<void>;
}

export interface SendOutcome { ok: boolean; busy?: boolean; messageId?: string; error?: string }
export interface JobTransport { send(to: string, topic: string, body: string): Promise<SendOutcome> }

export interface ResultMessage { ok: boolean; result?: unknown; error?: string; usage?: UsageEntry[] }

export const jobTopic = (id: number) => `job:${id}`;
export const jobIdOf = (topic: string | undefined) => (topic && /^job:\d+$/.test(topic) ? Number(topic.slice(4)) : null);

export interface WorkerOptions {
  concurrency: number;      // jobs leased at once
  /** M31: at most this many jobs of a step running (sent, waiting for the executor) at once */
  stepCaps?: Record<string, number>;
  maxAttempts: number;
  baseDelaySec: number;
  log: (m: string) => void;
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
      this.start(job).catch(e => this.o.log(`job ${job.id} ${job.step}: ${(e as Error).message}`)).finally(() => { this.inFlight--; });
    }
    return started;
  }

  /** The steps that may start now: a capped step with its cap of jobs running waits. */
  private async open(): Promise<string[]> {
    const all = [...this.steps.keys()];
    const caps = this.o.stepCaps ?? {};
    const capped = Object.keys(caps).filter(k => this.steps.has(k));
    if (!capped.length) return all;
    const r = await this.store.db.query<{ step: string; n: number }>(`select step, count(*)::int n from jobs where state='running' and step = any($1) group by step`, [capped]);
    const full = new Set(r.rows.filter(x => Number(x.n) >= caps[x.step]).map(x => x.step));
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

  private async start(job: Job): Promise<void> {
    const spec = this.steps.get(job.step)!;
    const item = await this.store.items.internal(job.item_id);
    if (!item) { await this.store.jobs.fail(job.id, 'item gone', 0); return; }
    const ctx: StepContext = { store: this.store, job, item };
    try {
      if (spec.run) {
        const result = await spec.run(ctx);
        if (spec.apply) await spec.apply(ctx, result);
        await this.store.jobs.finish(job.id, result ?? null);
        return;
      }
      if (spec.paid) {
        const g = mayCallModel(item);
        if (!g.ok) {
          if (spec.refused) await spec.refused(ctx, g.reason);
          await this.store.jobs.finish(job.id, { skipped: g.reason });
          return;
        }
      }
      const payload = spec.build ? await spec.build(ctx) : { item_id: item.id };
      if (payload && typeof payload === 'object' && 'skip' in (payload as object)) {
        const reason = String((payload as { skip: string }).skip);
        if (spec.refused) await spec.refused(ctx, reason);
        await this.store.jobs.finish(job.id, { skipped: reason });
        return;
      }
      const ok = spec.paid ? await this.budget.reserve(job.id, item.id, job.step) : true;
      if (ok === 'capped') {
        await this.store.db.query(`update jobs set state='dropped', error='the run reached its estimate', updated_at=now() where id=$1`, [job.id]);
        this.o.log(`job ${job.id} ${job.step} dropped: the run reached its estimate`);
        return;
      }
      if (!ok) {
        await this.store.jobs.wait(job.id, 'daily_limit');
        this.o.log(`job ${job.id} ${job.step} waits: daily limit reached`);
        return;
      }
      await this.store.jobs.extend(job.id, spec.leaseSec);
      const sent = await this.transport.send(spec.executor!, jobTopic(job.id), JSON.stringify({ job: job.id, step: job.step, attempt: job.attempts, payload }));
      if (!sent.ok) {
        await this.budget.release(job.id);
        if (sent.busy) { await this.store.jobs.putBack(job.id, 5); return; } // flow control: no attempt counted (D44)
        throw new Error(sent.error ?? 'send failed');
      }
      // the result arrives on the job topic: onResult()
    } catch (e) {
      await this.budget.release(job.id);
      const out = await this.store.jobs.fail(job.id, (e as Error).message, this.o.maxAttempts, this.o.baseDelaySec);
      this.o.log(`job ${job.id} ${job.step} ${out}: ${(e as Error).message.slice(0, 200)}`);
      if (out === 'parked' && spec.parked) await spec.parked(ctx, (e as Error).message).catch(() => undefined);
    }
  }

  /** A result from an executor. A late or repeated one is ignored, but its cost is still counted. */
  async onResult(jobId: number, body: string, messageId?: string): Promise<void> {
    let msg: ResultMessage;
    try { msg = JSON.parse(body); } catch { msg = { ok: false, error: 'result is not JSON' }; }
    const job = await this.store.jobs.get(jobId);
    const usage = (msg.usage ?? []).map(u => ({ ...u, messageId: u.messageId ?? messageId ?? null }));
    if (!job || job.state !== 'running') {
      for (const u of usage) await this.store.usage.record({ ...u, itemId: job?.item_id ?? null, jobId });
      this.o.log(`job ${jobId}: late result ignored`);
      return;
    }
    await this.budget.settle(jobId, job.item_id, usage);
    const spec = this.steps.get(job.step);
    const item = await this.store.items.internal(job.item_id);
    if (!spec || !item) { await this.store.jobs.fail(jobId, 'step or item gone', 0); return; }
    const ctx: StepContext = { store: this.store, job, item };
    try {
      if (!msg.ok) throw new Error(msg.error ?? 'executor failed');
      if (spec.apply) await spec.apply(ctx, msg.result);
      await this.store.jobs.finish(jobId, summarize(msg.result));
    } catch (e) {
      const out = await this.store.jobs.fail(jobId, (e as Error).message, this.o.maxAttempts, this.o.baseDelaySec);
      this.o.log(`job ${jobId} ${job.step} ${out}: ${(e as Error).message.slice(0, 200)}`);
      if (out === 'parked' && spec.parked) await spec.parked(ctx, (e as Error).message).catch(() => undefined);
    }
    this.wake();
  }
}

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
