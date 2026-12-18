// Core: in and out of the index by hand (M43, D65). `noindex` takes an item out at once (its vectors go);
// `index` brings it back and its enrich waits behind an estimate, as every paid run started by a person does.
import type { Store } from '../storage/db.js';
import type { InternalItem } from '../enrichment/worker.js';
import { mayCallModel } from '../models/guard.js';
import { ESTIMATE_USD } from '../models/instructions.js';

/** The estimates of index runs have a source of their own: a waiting one is never another source's backlog (burst). */
export const INDEX_ESTIMATE_SOURCE = 'index';

export const REQUEST_NOT_DOCUMENT = 'a request is not a document; its report is';

export interface IndexEnrich {
  enrich: 'held' | 'queued' | 'none';
  reason?: string;
  estimate?: number;
  cost_usd?: number;
  confirm?: string;
}

/**
 * The enrich of an item back in the index, behind an estimate. It is confirmed at once when it costs no more than
 * `confirmAboveUsd` and today's remaining budget (as a re-categorize run is); else it waits for "confirm estimate N yes".
 * An item no model may read gets none: it is found by its words.
 */
export async function holdEnrich(store: Store, it: InternalItem, by: string,
  o: { leftUsd: number; confirmAboveUsd: number; wake?: () => void }): Promise<IndexEnrich> {
  const g = mayCallModel(it);
  if (!g.ok) return { enrich: 'none', reason: g.reason };
  const src = await store.sources.get(it.source);
  if (src && !src.external_models) return { enrich: 'none', reason: 'external models are off for its source' };
  const cost = ESTIMATE_USD.enrich ?? 0.003;
  const est = await store.sources.openEstimate(INDEX_ESTIMATE_SOURCE, `index:${it.id}`);
  await store.items.holdJobs([it.id], 'enrich', est, -1);
  await store.sources.addToEstimate(est, 1, 1, cost);
  if (cost <= Math.min(o.leftUsd, o.confirmAboveUsd)) {
    await store.sources.decide(est, true, by);
    o.wake?.();
    return { enrich: 'queued', estimate: est, cost_usd: cost };
  }
  return { enrich: 'held', estimate: est, cost_usd: cost, confirm: `confirm estimate ${est} yes` };
}
