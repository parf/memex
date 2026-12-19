/** Single predicate for whether an open estimate needs an owner decision (shared by confirm_count and /confirm). */
export function estimateNeedsDecision(e: { items?: unknown; cost_usd?: unknown }): boolean {
  return Number(e.items ?? 0) > 0 || Number(e.cost_usd ?? 0) > 0;
}
