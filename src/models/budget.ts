// Models: the daily limit with reserve and settle (H47). Lives in the core, which owns the database;
// the executors make the calls and report the real cost with the result.
import type { Store } from '../storage/db.js';
import type { UsageEntry } from '../storage/usage.js';
import { ESTIMATE_USD } from './instructions.js';
import { runCeiling, stopRun } from '../core/recategorize.js';
import { jobCeiling } from '../core/idea-run.js';
import { reserveAmount, REWRITE_STEP } from '../core/rewrite.js';

export class Budget {
  constructor(private store: Store, private limitUsd: () => number, private estimates: Record<string, number> = ESTIMATE_USD) {}

  estimate(step: string): number { return this.estimates[step] ?? 0.01; }

  /**
   * Reserve before sending a paid job; false means: wait for the daily limit. Free steps always pass.
   * 'capped': the job's re-categorize run reached its confirmed cost; the run stops (M31).
   */
  async reserve(jobId: number, itemId: number | null, step: string): Promise<boolean | 'capped'> {
    if (step === 'idea-topics' || step === 'idea-check') {
      const c = await jobCeiling(this.store, jobId, step);          // M37: the run's ceiling over all its steps
      if (c === 'capped') return 'capped';
      const r = await this.store.usage.reserve(jobId, itemId, step, c.amount, this.limitUsd(), c.ceiling);
      if (r === 'capped') await this.store.ideaRuns.stop(c.run, 'capped', 'memex');
      return r;
    }
    if (step === 'research' && itemId !== null) {                  // M42: what the run may spend (its ceiling, less earlier attempts)
      const it = await this.store.items.internal(itemId);
      const amount = Number((it?.extra as { research?: { reserve_usd?: unknown } } | undefined)?.research?.reserve_usd);
      if (Number.isFinite(amount) && amount > 0) return this.store.usage.reserve(jobId, itemId, step, amount, this.limitUsd());
    }
    if (step === REWRITE_STEP) {                                    // M38: the estimate shown at go, kept with the request
      return this.store.usage.reserve(jobId, itemId, step, itemId === null ? this.estimate(step) : await reserveAmount(this.store, itemId), this.limitUsd());
    }
    const run = step === 'categorize' ? await runCeiling(this.store, jobId) : null;
    if (run && run.state !== 'confirmed') return 'capped';          // stopped or capped while this job was leased
    const amount = run ? run.perItem : this.estimate(step);
    if (amount <= 0) return true;
    const r = await this.store.usage.reserve(jobId, itemId, step, amount, this.limitUsd(), run ? { usd: run.usd, since: run.since } : undefined);
    if (r === 'capped' && run) await stopRun(this.store, run.estimateId, 'capped');
    return r;
  }

  /** Reserve for a command call (no job): returns the reservation id to settle, or false if over limit. */
  async reserveCommand(purpose: string, amount?: number): Promise<number | false> {
    const a = amount ?? this.estimate(purpose);
    if (a <= 0) return 0;
    return this.store.usage.reserveCommand(purpose, a, this.limitUsd());
  }

  async settleCommand(reservationId: number, entries: UsageEntry[]): Promise<void> {
    for (const u of entries) await this.store.usage.record(u);
    if (reservationId > 0) await this.store.usage.settleReservation(reservationId);
  }

  /** Record the real cost of every call the job made, then release its reservation. */
  async settle(jobId: number, itemId: number | null, entries: UsageEntry[]): Promise<number> {
    let total = 0;
    for (const u of entries) { await this.store.usage.record({ ...u, itemId: u.itemId ?? itemId, jobId }); total += u.cost; }
    await this.store.usage.settle(jobId);
    return total;
  }

  async release(jobId: number): Promise<void> { await this.store.usage.settle(jobId); }

  async state(): Promise<{ spent_today_usd: number; reserved_usd: number; daily_limit_usd: number; left_usd: number }> {
    const spent = await this.store.usage.spentToday();
    const reserved = await this.store.usage.reservedOpen();
    const limit = this.limitUsd();
    return { spent_today_usd: round(spent), reserved_usd: round(reserved), daily_limit_usd: limit, left_usd: round(Math.max(0, limit - spent - reserved)) };
  }
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
