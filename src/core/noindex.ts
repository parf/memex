// Core: in and out of the index by hand (M43, D65). `noindex` takes an item out at once (its vectors go);
// `index` brings it back and queues its enrich at once (D74: a single-item action; the daily limit guards it).
import type { Store } from '../storage/db.js';
import type { InternalItem } from '../enrichment/worker.js';
import { mayCallModel } from '../models/guard.js';
import { ESTIMATE_USD } from '../models/instructions.js';

/** The estimates index runs had before D74: an old waiting one is confirmed when the item is indexed again. */
export const INDEX_ESTIMATE_SOURCE = 'index';

export const REQUEST_NOT_DOCUMENT = 'a request is not a document; its report is';

export interface IndexEnrich {
  enrich: 'queued' | 'none';
  reason?: string;
  cost_usd?: number;
}

/**
 * The enrich of an item back in the index, queued at once (D74: no estimate for a single item; over the daily limit
 * the job waits for it in numbers, like any paid job). An item no model may read gets none: it is found by its words.
 * An estimate of the old kind still waiting for this item ("index:N") is confirmed: the person asked again.
 */
export async function queueEnrich(store: Store, it: InternalItem, by: string, wake?: () => void): Promise<IndexEnrich> {
  const g = mayCallModel(it);
  if (!g.ok) return { enrich: 'none', reason: g.reason };
  const src = await store.sources.get(it.source);
  if (src && !src.external_models) return { enrich: 'none', reason: 'external models are off for its source' };
  const old = await store.sources.waitingEstimate(INDEX_ESTIMATE_SOURCE, `index:${it.id}`);
  if (old !== null) await store.sources.decide(old, true, by);
  await store.jobs.add(it.id, 'enrich', -1);
  wake?.();
  return { enrich: 'queued', cost_usd: ESTIMATE_USD.enrich ?? 0.003 };
}
