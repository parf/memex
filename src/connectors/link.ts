// Connectors: the link source and the "fetch this address into an item" step (Connectors.md, D38, H45).
// A link is stored at once (keyed by its canonical address, across sources); the page is fetched once
// by the research executor through #fetch; readable text becomes the body, the fetched page the
// original, with fetch time, ETag and Last-Modified. A refetch is conditional: "not modified" changes nothing.
import { REPAIR_MARK } from './pagetext.js';
import { extractStep1 } from './extract.js';
import { startDeepResearch } from '../research/steps.js';
import type { Connector } from './contract.js';
import type { StepSpec } from '../enrichment/worker.js';
import type { Surface, SourcePolicy } from '../core/model.js';
import { canonicalUrl } from '../core/url.js';
import { addressAllowed } from './fetchguard.js';
import { ingest } from '../ingest/ingest.js';

export interface LinkAdd { url: string; title?: string; research?: boolean; deep?: boolean; note?: string; surface: Surface; by: string }

export const linkConnector: Connector = {
  info: {
    name: 'link', help: 'A web address added from any surface; fetched once through #fetch, then researched when asked.',
    settings: {}, secrets: [], can: { push: true, catchUp: false, editsRemovals: false },
    defaults: { externalModels: true, acceptsResearch: true, visibility: 'private' }, stateVersion: 1,
  },
  async parse(_src, d) {
    const a = JSON.parse(d.body) as LinkAdd;
    const ok = addressAllowed(a.url);
    if (!ok.ok) return [{ kind: 'skip', reason: `address refused: ${ok.reason}` }];
    const url = ok.url;
    const customTitle = a.title?.trim() ? a.title.trim().slice(0, 300) : null;
    return [{ kind: 'candidate', candidate: {
      kind: 'page', source: 'link', sourceKey: url, title: customTitle ?? url, text: a.note ? a.note : '', url,
      original: new TextEncoder().encode(url), surface: a.surface, researchMarker: false, route: 'content', jobs: ['fetch'],
      extra: { added_by: a.by, ...(customTitle ? { title_by_person: true } : {}), link: { state: 'to-fetch', research: Boolean(a.research), ...(a.research && a.deep ? { deep: true } : {}), note: a.note ?? null, ...(customTitle ? { title: customTitle } : {}) } },
    } }];
  },

  async test() {
    return { ok: false, message: 'link has no upstream agent to check; each URL is checked when added', sample: [] };
  },
};

/** A page parsed from an HTML answer: title and readable text (no remote content, no script). */
export function fetchStep(o: { researchExecutor: string; maxOriginalBytes: number; deepCeilingUsd?: number; deepConfirmAboveUsd?: number }): StepSpec {
  return {
    name: 'fetch', paid: true, executor: o.researchExecutor, leaseSec: 180,
    async build(ctx) {
      const url = ctx.item.url ?? canonicalUrl(ctx.item.source_key);
      if (!url) return { skip: 'no address' };
      const m = await ctx.store.items.latestOriginalMeta(ctx.item.id);
      return { url, etag: m.etag ?? null, last_modified: m.last_modified ?? null };
    },
    async refused(ctx, reason) {
      await ctx.store.items.mergeExtra(ctx.item.id, { link: { ...((ctx.item.extra as any).link ?? {}), state: 'not-fetched', reason } });
    },
    async parked(ctx, error) {
      await ctx.store.items.mergeExtra(ctx.item.id, { link: { ...((ctx.item.extra as any).link ?? {}), state: 'could-not-be-fetched', reason: error.slice(0, 200) } });
    },
    async apply(ctx, r) {
      const link = (ctx.item.extra as any).link ?? {};
      if (r.refused) { await ctx.store.items.mergeExtra(ctx.item.id, { link: { ...link, state: 'refused', reason: r.refused } }); return; }
      const p = r.page;
      if (p.status === 304 || p.not_modified) { await ctx.store.items.mergeExtra(ctx.item.id, { link: { ...link, state: 'fetched', checked_at: new Date().toISOString() } }); return; }
      if (p.status < 200 || p.status >= 300 || !p.text) throw new Error(`HTTP ${p.status}`);
      const pageUrl = p.final_url || ctx.item.url || ctx.item.source_key;
      const s1 = await extractStep1(p.text, pageUrl, { contentType: p.content_type, fetchMain: p.main === true });
      const srcRow = await ctx.store.sources.get(ctx.item.source);
      const srcExternal = srcRow ? srcRow.external_models : (ctx.item.extra as any)?.ingest?.external_models !== false;
      const policy: SourcePolicy = { name: ctx.item.source, owner: ctx.item.owner, visibility: ctx.item.visibility as SourcePolicy['visibility'], externalModels: srcExternal, acceptsResearch: true };
      // M46: store Step 1 extracted text as body, raw page only as original; defer enrich until extract ends
      const got = await ingest(ctx.store, {
        kind: 'page', source: ctx.item.source, sourceKey: ctx.item.source_key, title: (link.title || s1.title || p.title || p.final_url || ctx.item.title).slice(0, 300),
        text: [link.note, s1.markdown].filter(Boolean).join('\n\n'), url: ctx.item.url, original: new TextEncoder().encode(p.text),
        originalMeta: { fetched_at: p.fetched_at, etag: p.etag, last_modified: p.last_modified, content_type: p.content_type, server_content_type: p.server_content_type ?? null, status: p.status, final_url: p.final_url, ...(p.main === true ? { fetch_main: true } : {}) },
      }, policy, { maxOriginalBytes: o.maxOriginalBytes, deferEnrich: true });
      // the same page under its final address is the same item (H45)
      const fin = canonicalUrl(p.final_url ?? '');
      if (fin && fin !== ctx.item.source_key) await ctx.store.items.sighting(ctx.item.id, ctx.item.source, fin);
      await ctx.store.items.mergeExtra(ctx.item.id, {
        link: { ...link, state: 'fetched', fetched_at: p.fetched_at },
        extract: { how: 'code', input_hash: s1.input_hash, kept_ratio: s1.kept_ratio, ...(p.main === true ? { fetch_main: true } : {}) },
      });
      await ctx.store.items.setRoute(ctx.item.id, 'content', { by: 'link connector' });
      // H24 + M46: only new text re-runs paid work; extract runs before enrich and chains enrich when it ends.
      if (got.status === 'updated') {
        const now = await ctx.store.items.internal(ctx.item.id);
        if (now && now.trust === 'trusted' && !now.held && now.route !== 'ignore' && srcExternal && (now.extra as any)?.ingest?.external_models !== false) {
          await ctx.store.jobs.add(ctx.item.id, 'extract');
          await ctx.store.jobs.add(ctx.item.id, 'triage');
        }
      }
      // the person's research ask runs once: never again on a refetch, changed text or not
      if (link.research && !(await ctx.store.jobs.ofItem(ctx.item.id)).some(j => j.step === 'research')) {
        if (link.deep) await startDeepResearch(ctx.store, ctx.item, 'link', String((ctx.item.extra as any)?.added_by ?? ''), { ceilingUsd: o.deepCeilingUsd, confirmAboveUsd: o.deepConfirmAboveUsd });
        else await ctx.store.jobs.add(ctx.item.id, 'research', 1);
      }
    },
  };
}

/**
 * fetch-text repair: fetch a stored page again (no conditional request: the whole page) and store its text
 * through pageText. An ingest update with new text re-runs enrich (H24: only a changed text does).
 */
export function refetchStep(o: { researchExecutor: string; maxOriginalBytes: number }): StepSpec {
  return {
    name: 'refetch', paid: true, executor: o.researchExecutor, leaseSec: 180,
    async build(ctx) {
      const url = ctx.item.url ?? canonicalUrl(ctx.item.source_key);
      if (!url) return { skip: 'no address' };
      return { url };
    },
    async apply(ctx, r) {
      if (r?.skipped) return;
      if (r.refused) return;
      const p = r.page;
      if (p.status < 200 || p.status >= 300 || !p.text) throw new Error(`HTTP ${p.status}`);
      const pageUrl = p.final_url || ctx.item.url || ctx.item.source_key;
      const s1 = await extractStep1(p.text, pageUrl, { contentType: p.content_type, fetchMain: p.main === true });
      if (!s1.markdown) throw new Error('no text in the page');
      const ex = (ctx.item.extra as any) ?? {};
      const srcRow = await ctx.store.sources.get(ctx.item.source);
      const srcExternal = srcRow ? srcRow.external_models : ex.ingest?.external_models !== false;
      const policy: SourcePolicy = { name: ctx.item.source, owner: ctx.item.owner, visibility: ctx.item.visibility as SourcePolicy['visibility'],
        externalModels: srcExternal, acceptsResearch: false };
      const body = ex.link?.note ? `${ex.link.note}\n\n${s1.markdown}` : s1.markdown;
      const res = await ingest(ctx.store, {
        kind: ctx.item.kind as 'page', source: ctx.item.source, sourceKey: ctx.item.source_key, title: ctx.item.title, text: body, url: ctx.item.url,
        original: new TextEncoder().encode(p.text),
        originalMeta: { fetched_at: p.fetched_at, etag: p.etag, last_modified: p.last_modified, content_type: p.content_type, server_content_type: p.server_content_type ?? null, status: p.status, final_url: p.final_url, repaired: REPAIR_MARK, ...(p.main === true ? { fetch_main: true } : {}) },
      }, policy, { maxOriginalBytes: o.maxOriginalBytes, rederive: true, deferEnrich: true });   // the same page, converted better, is new text
      // the same text again: nothing to store, but this converter has seen the page; mark its newest original
      // so the repair does not count it again (meta only, no paid work)
      if (res.status === 'unchanged' && res.id === ctx.item.id)
        await ctx.store.items.markLatestOriginalRepaired(ctx.item.id, REPAIR_MARK);
      if (res.status === 'updated') {
        await ctx.store.items.mergeExtra(ctx.item.id, {
          extract: { how: 'code', input_hash: s1.input_hash, kept_ratio: s1.kept_ratio, ...(p.main === true ? { fetch_main: true } : {}) },
        });
        const now = await ctx.store.items.internal(ctx.item.id);
        if (now && now.trust === 'trusted' && !now.held && now.route !== 'ignore' && srcExternal && (now.extra as any)?.ingest?.external_models !== false) {
          await ctx.store.jobs.add(ctx.item.id, 'extract');
        }
      }
    },
  };
}
