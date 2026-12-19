// Models: the daily limit with reserve and settle (H47). Lives in the core, which owns the database;
// the executors make the calls and report the real cost with the result.
import type { Store } from '../storage/db.js';
import type { UsageEntry } from '../storage/usage.js';
import { ESTIMATE_USD } from './instructions.js';
import { runCeiling, stopRun } from '../core/recategorize.js';
import { jobCeiling } from '../core/idea-run.js';
import { reserveAmount, REWRITE_STEP } from '../core/rewrite.js';

/** Money as people read it: cents, or two digits under a cent. */
export function money(x: number): string {
  const v = Math.max(0, Number(x) || 0);
  return `$${v === 0 || v >= 0.01 ? v.toFixed(2) : Number(v.toPrecision(2)).toString()}`;
}

/** Where every daily-limit refusal starts (chat replies recognise memex's own words by it). */
export const LIMIT_WORDS = 'Daily limit';

/**
 * The refusal of the daily limit in numbers, with the way out: one text for the web, chat, the CLI and API errors.
 * `held`: open reservations of work in progress, counted against the limit like spending. Without an amount: nothing is left.
 */
export function limitText(s: { spent: number; held: number; limit: number; amount?: number }, what = 'this run'): string {
  if (s.limit <= 0) return `${LIMIT_WORDS} is $0: paid AI and data requests are stopped. Raise the limit in Settings.`;
  const held = s.held > 0 ? ` + ${money(s.held)} held by running work` : '';
  if (s.amount === undefined) return `${LIMIT_WORDS}: spent ${money(s.spent)}${held} of ${money(s.limit)}, nothing is left today. Raise the limit in Settings or retry tomorrow.`;
  return `${LIMIT_WORDS}: spent ${money(s.spent)}${held} + ${what} up to ${money(s.amount)} would pass ${money(s.limit)}. Raise the limit in Settings or retry tomorrow.`;
}

export class Budget {
  constructor(private store: Store, private limitUsd: () => number, private estimates: Record<string, number> = ESTIMATE_USD) {}

  estimate(step: string): number { return this.estimates[step] ?? 0.01; }

  /**
   * Reserve before sending a paid job; false means: wait for the daily limit. Free steps always pass.
   * 'capped': the job's re-categorize run reached its confirmed cost; the run stops (M31).
   */
  async reserve(jobId: number, itemId: number | null, step: string, out: { amount?: number } = {}): Promise<boolean | 'capped'> {
    if (step === 'idea-topics' || step === 'idea-check') {
      const c = await jobCeiling(this.store, jobId, step);          // M37: the run's ceiling over all its steps
      if (c === 'capped') return 'capped';
      out.amount = c.amount;
      const r = await this.store.usage.reserve(jobId, itemId, step, c.amount, this.limitUsd(), c.ceiling);
      if (r === 'capped') await this.store.ideaRuns.stop(c.run, 'capped', 'memex');
      return r;
    }
    if (step === 'research' && itemId !== null) {                  // M42: what the run may spend (its ceiling, less earlier attempts)
      const it = await this.store.items.internal(itemId);
      const amount = Number((it?.extra as { research?: { reserve_usd?: unknown } } | undefined)?.research?.reserve_usd);
      if (Number.isFinite(amount) && amount > 0) { out.amount = amount; return this.store.usage.reserve(jobId, itemId, step, amount, this.limitUsd()); }
    }
    if (step === REWRITE_STEP) {                                    // M38: the estimate shown at go, kept with the request
      out.amount = itemId === null ? this.estimate(step) : await reserveAmount(this.store, itemId);
      return this.store.usage.reserve(jobId, itemId, step, out.amount, this.limitUsd());
    }
    const run = step === 'categorize' ? await runCeiling(this.store, jobId) : null;
    if (run && run.state !== 'confirmed') return 'capped';          // stopped or capped while this job was leased
    const amount = run ? run.perItem : this.estimate(step);
    if (amount <= 0) return true;
    out.amount = amount;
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

  /** The daily limit's refusal for an amount (none: nothing is left), in today's numbers. */
  async refusal(amount?: number, what?: string): Promise<string> {
    const st = await this.state();
    return limitText({ spent: st.spent_today_usd, held: st.reserved_usd, limit: st.daily_limit_usd, amount }, what);
  }

  /** null when the amount fits in what is left today, else the refusal (a check before queueing; the reservation decides). */
  async wouldPass(amount: number, what?: string): Promise<string | null> {
    const st = await this.state();
    if (st.daily_limit_usd > 0 && st.spent_today_usd + st.reserved_usd + amount <= st.daily_limit_usd + 1e-12) return null;
    return limitText({ spent: st.spent_today_usd, held: st.reserved_usd, limit: st.daily_limit_usd, amount }, what);
  }

  /** null while anything is left today, else the refusal (no amount known). */
  async used(): Promise<string | null> {
    const st = await this.state();
    return st.left_usd > 0 ? null : limitText({ spent: st.spent_today_usd, held: st.reserved_usd, limit: st.daily_limit_usd });
  }

  async state(): Promise<{ spent_today_usd: number; reserved_usd: number; daily_limit_usd: number; left_usd: number }> {
    const spent = await this.store.usage.spentToday();
    const reserved = await this.store.usage.reservedOpen();
    const limit = this.limitUsd();
    return { spent_today_usd: round(spent), reserved_usd: round(reserved), daily_limit_usd: limit, left_usd: round(Math.max(0, limit - spent - reserved)) };
  }
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
