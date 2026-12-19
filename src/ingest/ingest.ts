// Ingest: the one way in (Ingest.md). Model-free and fast: size cap, content hash, secret scan,
// owner and visibility, duplicate and key checks, then item + original + first jobs in one step.
import { inheritedCategorize } from '../storage/items.js';
import { isPureRequest, type Candidate, type Principal, type SourcePolicy } from '../core/model.js';
import { contentHash } from '../core/hash.js';
import { scanText } from '../secrets/scan.js';
import type { Store } from '../storage/db.js';
import { resolveSourceCategories, sourceCatEntries } from '../core/source-categories.js';

export type IngestStatus = 'stored' | 'updated' | 'unchanged' | 'duplicate' | 'refused';

export interface IngestResult {
  status: IngestStatus;
  id: number | null;
  held?: boolean;
  research?: 'queued' | 'waiting' | 'suggested' | 'not-allowed' | null;
  reason?: string;
  /** M42: the estimate a deep research request waits on */
  estimate?: number;
}

import { hasDeepMarker, isCommandWord, quotedResearchHint, researchSubject } from '../research/marker.js';
import { DEFAULT_DEPTHS, deepNeedsConfirm } from '../research/rules.js';
import { freeJunkReason } from './junk.js';

export interface IngestOptions {
  maxOriginalBytes: number;
  /** the principal that added it, for adds (note and link sources); upstream deliveries have none */
  by?: Principal | null;
  /** an open estimate: paid jobs are written held until the admin confirms it (H24) */
  holdPaid?: number | null;
  /** M42: what a deep research run may spend, quoted by its estimate (research_deep_ceiling_usd); the default depth's when absent */
  deepCeilingUsd?: number;
  /** D74: deep research asks to confirm only when its estimate exceeds this (default $1; 0 = always) */
  deepConfirmAboveUsd?: number;
  /**
   * Re-derive the text of a known item from the same original (a better converter, fetch-text): the same
   * original is no longer "unchanged" when the new text differs from the stored one; then it is an update,
   * and paid work runs again only because the text changed.
   */
  rederive?: boolean;
  /** M46: skip queuing `enrich` on update so `extract` runs first and chains `enrich` when it ends. */
  deferEnrich?: boolean;
}

/** Job names written at ingest (H43): free work always, paid work behind the route. */
export const STEP = { free: 'free', triage: 'triage', enrich: 'enrich', extract: 'extract', research: 'research', fetch: 'fetch' } as const;

export async function ingest(store: Store, c: Candidate, src: SourcePolicy, o: IngestOptions): Promise<IngestResult> {
  // 2. size cap and content hash of the source data
  const truncated = c.original.length > o.maxOriginalBytes;
  const original = truncated ? c.original.slice(0, o.maxOriginalBytes) : c.original;
  const hash = contentHash(c.original);
  const size = original.length;

  // 3. secret scan: the original is never changed; the body is the masked derived text
  const scan = scanText(`${c.title}\n${c.text}`);
  const titleScan = scanText(c.title);
  const bodyScan = scanText(c.text);
  const held = scan.held;

  // 4. owner and visibility: the source's defaults, or the request's for research-made items (H26)
  let owner = src.owner, visibility: string = src.visibility, trust: string = c.trust ?? 'trusted';
  let externalModels = src.externalModels;
  let inheritedCat: Record<string, unknown> | null = null;
  if (c.inheritFrom) {
    const req = await store.items.internal(c.inheritFrom);
    if (req) {
      owner = req.owner; visibility = req.visibility; trust = req.trust;
      externalModels = Boolean((req.extra as any)?.ingest?.external_models ?? externalModels);
      // no triage of its own (H26): it takes the request's categories (M30), never its person's mark
      if (!(c.extra as any)?.enrich?.categorize) inheritedCat = inheritedCategorize((req.extra as any)?.enrich?.categorize, req.id);
    }
  }

  // 5a. an obvious duplicate: same hash and size as an original we hold
  const dup = await store.items.findByHash(hash, size);
  const same = dup !== null && o.rederive ? await store.items.findByKey(c.source, c.sourceKey) : null;
  if (dup !== null && !(same === dup && (await store.items.internal(dup))?.body !== bodyScan.masked)) {
    const known = await store.items.findByKey(c.source, c.sourceKey);
    // the file is back after its removal upstream: at its old key, or moved to a new one
    if (known === dup && await store.items.restoreRemoved(dup, hash)) return { status: 'updated', id: dup };
    if (known === null) {
      if (await store.items.restoreRemoved(dup, hash, { source: c.source, key: c.sourceKey })) return { status: 'updated', id: dup };
      await store.items.sighting(dup, c.source, c.sourceKey);
      if (await store.items.restoreRemoved(dup, hash)) return { status: 'updated', id: dup };   // back through another source
    }
    return { status: known === dup ? 'unchanged' : 'duplicate', id: dup };
  }

  // 5b. a known key is an update or nothing, never a second item
  const known = await store.items.findByKey(c.source, c.sourceKey);
  const paidAllowed = trust === 'trusted' && externalModels;
  const hold = o.holdPaid ?? null;
  const enrichJobs = paidAllowed ? [{ step: STEP.enrich, priority: src.priority ?? 0, heldBy: hold }] : [];
  if (known !== null) {
    const cur = await store.items.internal(known);
    if (!cur) return { status: 'refused', id: null, reason: 'item vanished' };
    if (cur.content_hash === hash && !(o.rederive && cur.body !== bodyScan.masked)) return { status: await store.items.restoreRemoved(known, hash) ? 'updated' : 'unchanged', id: known };
    if (cur.author && c.author && cur.author !== c.author) {
      return { status: 'refused', id: known, reason: 'update from a different sender' }; // H40
    }
    await store.items.update(known, {
      contentHash: hash, title: titleScan.masked.slice(0, 500), body: bodyScan.masked, held: held || undefined,
      patternsVersion: scan.version, original: { bytes: original, truncated, meta: c.originalMeta },
    }, [{ step: STEP.free }, ...(!o.deferEnrich && cur.route && cur.route !== 'ignore' && cur.route !== 'unclear' ? enrichJobs : [])]); // H24: only a changed hash re-runs paid work
    // M43: a joined chat message can turn the free check's junk into something to triage
    if (cur.noindex === 'junk' && !freeJunkReason({ kind: cur.kind, title: titleScan.masked, text: bodyScan.masked, url: cur.url, researchMarker: cur.research_marker })
      && await store.items.clearFreeJunk(known) && paidAllowed && !held) await store.jobs.add(known, STEP.triage);
    return { status: 'updated', id: known, held };
  }

  // 6. route and first jobs
  const researchMade = Boolean(c.inheritFrom) || c.source === 'research';
  // item 479: "research: list" is a command someone expected, not a research subject; kept as the plain note it was
  // written as, never a request nor a suggestion. A quoted word or a longer topic stays a request.
  const commandWord = !researchMade && c.researchMarker ? researchSubject(c.title ?? '', c.text ?? '') : '';
  const notSubject = Boolean(commandWord) && isCommandWord(commandWord);
  if (notSubject) c = { ...c, researchMarker: false };
  const jobs: { step: string; priority?: number; heldBy?: number | null }[] = [{ step: STEP.free, priority: src.priority ?? 0 }];
  let route: string | null = null;
  let research: IngestResult['research'] = null;
  let researchReason: string | undefined;
  let deepEstimate: number | null = null;
  let deepRequested = false;
  const deepCeiling = o.deepCeilingUsd ?? DEFAULT_DEPTHS.deep.ceilingUsd;
  // M43: the free check, before any paid call: obvious junk is flagged out of the index and goes to Junk
  const junk = !c.route && !researchMade && !c.researchMarker
    ? freeJunkReason({ kind: c.kind, title: titleScan.masked, text: bodyScan.masked, url: c.url, researchMarker: c.researchMarker }) : null;
  const pureRequest = !researchMade && isPureRequest({ researchMarker: Boolean(c.researchMarker), kind: c.kind, url: c.url, extra: c.extra });
  if (c.route) {
    route = c.route;                           // decided by the connector, no model
  } else if (researchMade) {
    route = 'content';                         // H26: no triage, no further research
    jobs.push(...enrichJobs);
  } else if (junk) {
    route = 'ignore';                          // no triage, no enrich: nothing is paid for it
  } else if (c.researchMarker) {
    // M39: a research-marked item is never triaged; pure requests skip enrichment,
    // researched pages/links/files get research-suggested and enrich as documents
    if (!pureRequest) { route = 'research-suggested'; jobs.push(...enrichJobs); }
  } else if (paidAllowed && !held) {
    jobs.push({ step: STEP.triage, priority: src.priority ?? 0, heldBy: hold });
  } else {
    route = 'content';                         // stored and found by keywords only
  }
  for (const step of c.jobs ?? []) jobs.push({ step, priority: src.priority ?? 0 });
  if (notSubject) {
    research = 'not-allowed';
    researchReason = `"${commandWord}" is a command word, not a research subject; to research the word itself, quote it: ${quotedResearchHint(commandWord)}`;
  }
  if (!researchMade && c.researchMarker) {
    const right = o.by ? o.by.mayResearch : src.acceptsResearch;
    if (!src.acceptsResearch) { research = 'not-allowed'; researchReason = 'this source does not accept research requests'; }
    else if (!externalModels) { research = 'not-allowed'; researchReason = 'external models are off for this source'; }
    else if (held) { research = 'suggested'; researchReason = 'held back by the secret scan'; }
    else if (!right) { research = 'suggested'; researchReason = 'the caller may not start research'; }
    else if (hasDeepMarker(c.title, c.text)) {
      deepRequested = true;
      if (deepNeedsConfirm(deepCeiling, o.deepConfirmAboveUsd)) {
        deepEstimate = await store.sources.openEstimate('research', `deep research: ${c.source}:${c.sourceKey}`.slice(0, 300));   // DEEP_ESTIMATE_SOURCE
        research = 'waiting'; researchReason = `deep research costs up to ${deepCeiling.toFixed(2)} USD; confirm estimate ${deepEstimate} yes`;
        jobs.push({ step: STEP.research, priority: 1, heldBy: deepEstimate });
      } else {
        research = 'queued';
        jobs.push({ step: STEP.research, priority: 1 });
      }
    }
    else { research = 'queued'; jobs.push({ step: STEP.research, priority: 1 }); }
    if (pureRequest) {
      const researchJobs = jobs.filter(j => j.step === STEP.research);
      jobs.length = 0;
      jobs.push({ step: STEP.free, priority: src.priority ?? 0 }, ...researchJobs);
      route = null;
    }
  }

  // M48: set source categories at ingest for items that won't get a triage call
  let sourceCatExtra: Record<string, unknown> | null = null;
  if (!paidAllowed && !inheritedCat && !junk) {
    const srcRow = await store.sources.get(c.source);
    const sc = resolveSourceCategories(srcRow?.settings as any, (c.extra as any)?.path);
    if (sc) {
      const list = sourceCatEntries(sc.categories);
      sourceCatExtra = { category: list[0]?.category ?? null, list, scores: null, by: 'source', at: new Date().toISOString() };
    }
  }

  const r = await store.items.store({
    kind: c.kind, source: c.source, sourceKey: c.sourceKey, contentHash: hash,
    title: titleScan.masked.slice(0, 500), body: bodyScan.masked, url: c.url ?? null, author: c.author ?? null,
    sentAt: c.sentAt ?? null, parentId: c.parentId ?? null, owner, visibility, trust, surface: c.surface ?? null,
    audience: c.audience ?? [], researchMarker: Boolean(c.researchMarker), held, patternsVersion: scan.version, route,
    ...(junk ? { noindex: 'junk' as const } : pureRequest ? { noindex: 'request' as const } : {}),   // M43: a request is not a document
    extra: {
      ...(c.extra ?? {}),
      ...(junk ? { route: { reason: junk, by: 'free check', by_person: false }, noindex: { reason: 'junk', by: 'free check', at: new Date().toISOString() } } : {}),
      ...(inheritedCat ? { enrich: { ...((c.extra as any)?.enrich ?? {}), categorize: inheritedCat } } : {}),
      ...(sourceCatExtra ? { enrich: { ...((c.extra as any)?.enrich ?? {}), categorize: sourceCatExtra } } : {}),
      ingest: { external_models: externalModels, truncated, scan_hits: scan.hits.map(h => h.kind), by: o.by?.name ?? null },
      ...(research ? { research: { state: research, reason: researchReason ?? null, ...(deepRequested ? { depth: 'deep' } : {}), ...(deepEstimate ? { estimate: deepEstimate } : {}) } } : {}),
    },
    original: { bytes: original, truncated, meta: c.originalMeta },
  }, jobs);
  if (!r.created) return { status: 'unchanged', id: r.id }; // a race with the same key: one item
  if (deepEstimate) await store.sources.addToEstimate(deepEstimate, 1, 1, deepCeiling);
  if (pureRequest) await store.items.archive(r.id);
  return { status: 'stored', id: r.id, held, research, ...(researchReason ? { reason: researchReason } : {}), ...(deepEstimate ? { estimate: deepEstimate } : {}) };
}

/** A removal upstream takes that key away; the item is archived once no key of it is left (H13). */
export async function ingestRemoval(store: Store, source: string, key: string): Promise<IngestResult> {
  const r = await store.items.removeKey(source, key);
  return r === null ? { status: 'unchanged', id: null } : { status: 'updated', id: r.id };
}

/** The free re-scan after the patterns changed (Secrets.md): over the derived texts, no model. */
export async function rescan(store: Store, version: number, batch = 100): Promise<number> {
  let n = 0;
  for (;;) {
    const ids = await store.items.staleScan(version, batch);
    if (!ids.length) return n;
    for (const id of ids) {
      const it = await store.items.internal(id);
      if (!it) continue;
      const s = scanText(it.body);
      await store.items.setScan(id, s.masked, s.held, version);
      n++;
    }
  }
}
