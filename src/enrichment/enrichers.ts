// Enrichment: the six enrichers (Enrichment.md). Free ones run in the core (dedup, rank, link);
// summarize and embed run in one paid "enrich" job on the #memex/enrich executor; categorize comes
// with the triage call (H43). Every result records what made it (H50); a person's correction stays.
import { normTags, filterTags } from '../core/tags.js';
import type { StepContext, StepSpec } from './worker.js';
import { simhash, explicitLinks } from './text.js';
import { SUMMARIZE, id as instrId } from '../models/instructions.js';
import { cut, checkSummary, checkVector, cleanSummary } from '../models/guard.js';
import { digestText, digestHash } from '../core/digest.js';

export interface EnrichSettings {
  enrichExecutor: string;
  nearCopyBits: number;        // SimHash distance that counts as a near copy
  relatedDistance: number;     // cosine distance under which items are related
  maxModelChars: number;
  textModel: string;
  embedModel: string;
  /** M44: the digest's weight in search and related items; 0 (the default) reads the body alone, as before M44. */
  digestWeight?: number;
}

type Extra = Record<string, any>;
const enrichOf = (extra: Extra) => (extra?.enrich ?? {}) as Extra;

async function putResult(ctx: StepContext, name: string, value: Record<string, unknown>): Promise<boolean> {
  const cur = enrichOf(ctx.item.extra)[name];
  if (cur?.by_person) return false;
  const enrich = { ...enrichOf(ctx.item.extra), [name]: { ...value, at: new Date().toISOString() } };
  await ctx.store.items.mergeExtra(ctx.item.id, { enrich });
  ctx.item.extra = { ...ctx.item.extra, enrich };
  return true;
}

/** What an item is now, for its rank: trust, a near copy, routed to ignore. */
export interface RankSignals { trusted: boolean; nearCopy: boolean; ignored: boolean }

/** The demotions, written once: untrusted -1, near copy -1, routed to ignore -2 (0 or less). */
function demotions(sig: RankSignals): number {
  return (sig.trusted ? 0 : -1) + (sig.nearCopy ? -1 : 0) + (sig.ignored ? -2 : 0);
}

/**
 * The search relevance of an item (0..1): only the demotions, from the item as it is now, on a base of 1.
 * No bonus for age or kind: a stored "new" or "report" point would stand above the page that fits the query.
 */
export function searchRelevance(sig: RankSignals): number {
  return Math.max(0, 1 + demotions(sig));
}

/** Importance 0..3, stored (rank@2): the demotions, and +1 for a report (min_importance, the feed's number). Nothing that ages. */
export function importance(sig: RankSignals & { kind: string }): number {
  return Math.max(0, Math.min(3, 1 + (sig.kind === 'report' ? 1 : 0) + demotions(sig)));
}

export const RANK_INSTRUCTION = 'rank@2';

async function rank(ctx: StepContext): Promise<number> {
  const e = enrichOf(ctx.item.extra);
  const imp = importance({ trusted: ctx.item.trust === 'trusted', nearCopy: Boolean(e.dedup?.near_copy_of), ignored: ctx.item.route === 'ignore', kind: ctx.item.kind });
  await putResult(ctx, 'rank', { importance: imp, model: null, instruction: RANK_INSTRUCTION, input_hash: ctx.item.content_hash });
  return imp;
}

export function enrichSteps(s: EnrichSettings): StepSpec[] {
  /** free: near copies by fingerprint, and a first rank; no model, for every item (H43) */
  const free: StepSpec = {
    name: 'free', paid: false, leaseSec: 60,
    async run(ctx) {
      const fp = simhash(`${ctx.item.title}\n${ctx.item.body}`);
      await ctx.store.vectors.setFingerprint(ctx.item.id, fp);
      const near = (await ctx.store.vectors.nearCopies(ctx.item.id, fp, s.nearCopyBits)).filter(n => n.item_id < ctx.item.id);
      const of = near[0]?.item_id ?? null;
      await putResult(ctx, 'dedup', { near_copy_of: of, distance: near[0]?.dist ?? null, model: null, instruction: 'simhash@1', input_hash: ctx.item.content_hash });
      if (of) await ctx.store.vectors.setRelated(ctx.item.id, 'near-copy', [{ id: of, score: 1 - (near[0].dist / 64) }]);
      const imp = await rank(ctx);
      return { near_copy_of: of, importance: imp };
    },
  };

  /** enrich: AI title + summary + tags and the vectors, in one job on the enrich executor */
  const enrich: StepSpec = {
    name: 'enrich', paid: true, executor: s.enrichExecutor, leaseSec: 300, indexes: true,
    async build(ctx) {
      // M43: junk and unclear items get no AI enrichment (unclear waits for a person, found by its words meanwhile)
      if (ctx.item.route === 'ignore' || ctx.item.route === 'unclear') return { skip: `routed to ${ctx.item.route}` };
      const sum = enrichOf(ctx.item.extra).summarize;
      const emb = await ctx.store.vectors.chunkInfo(ctx.item.id, 'body');
      const sumFresh = sum && (sum.by_person || (sum.input_hash === ctx.item.content_hash && sum.instruction === instrId(SUMMARIZE)));
      const embFresh = emb.some(c => c.model === s.embedModel && c.input_hash === ctx.item.content_hash);
      // M44: the digest follows the summary; its own step skips when its text has not changed
      if (sumFresh && embFresh) { if (sum) await ctx.store.jobs.add(ctx.item.id, DIGEST_STEP); return { skip: 'unchanged since the last run' }; } // H24: a re-run skips unchanged input
      // checked again at send time, as categorize does: the worker's gate reads the item's stamp from its arrival,
      // and a queued job can wait for hours behind the daily limit while the source's switch is turned off.
      // The source's switch when it has a row; an item with no source row goes by its own flag.
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) return { skip: 'external models are off for its source' };
      const c = cut(`${ctx.item.title}\n\n${ctx.item.body}`, s.maxModelChars);
      return {
        text: c.text, cut: c.cut, kind: ctx.item.kind, item_title: ctx.item.title,
        summarize: !sumFresh, embed: !embFresh,
        text_model: s.textModel, embed_model: s.embedModel, instruction: SUMMARIZE,
      };
    },
    async apply(ctx, r) {
      if (r?.skipped) return;
      if (r.summary) {
        const v = r.summary as { title: string; summary: string; tags: string[] };
        const summary = cleanSummary(v.title, v.summary ?? '', ctx.item.title);
        // M33 + M52: tags in one spelling, no junk, also from an executor that predates it
        const cat = enrichOf(ctx.item.extra).categorize?.category as string | undefined;
        const tags = filterTags(normTags(v.tags), { kind: ctx.item.kind, source: ctx.item.source, category: cat ?? undefined });
        await putResult(ctx, 'summarize', { ...v, tags, summary, model: r.text_model, instruction: instrId(SUMMARIZE), input_hash: ctx.item.content_hash, cut: Boolean(r.cut) });
      }
      if (Array.isArray(r.chunks) && r.chunks.length) {
        const chunks = r.chunks.map((c: { ord: number; text: string; vector: number[] }) => ({ ord: c.ord, text: String(c.text), vector: checkVector(c.vector) }));
        await ctx.store.vectors.putChunks(ctx.item.id, r.embed_model, ctx.item.content_hash, chunks);
        await ctx.store.jobs.add(ctx.item.id, 'link');
      }
      // M44: the digest is made from the summary as it is now (a person's included), in its own small job
      if (enrichOf(ctx.item.extra).summarize?.summary) await ctx.store.jobs.add(ctx.item.id, DIGEST_STEP);
      await rank(ctx);
    },
  };

  /**
   * M44 (D66) digest: one vector of the item's quintessence (title, summary, tags, the owner's accepted IDEA names),
   * on the enrich executor. Queued after a summary and on every change of its parts; the text is made when the job
   * runs, and an unchanged one is not embedded again, so a queued job costs nothing then.
   */
  const digest: StepSpec = {
    name: DIGEST_STEP, paid: true, executor: s.enrichExecutor, leaseSec: 120, indexes: true,
    async build(ctx) {
      if (ctx.item.route === 'ignore' || ctx.item.route === 'unclear') return { skip: `routed to ${ctx.item.route}` };
      // two texts: every viewer's (no IDEA names) and the owner's (with the owner's accepted IDEA head names)
      const pub = digestText(ctx.item, []);
      if (!pub) return { skip: 'no summary yet' };
      const ideas = ((await ctx.store.ideas.ofItems(ctx.item.owner, [ctx.item.id])).get(ctx.item.id) ?? []).map(x => x.name);
      const own = digestText(ctx.item, ideas)!;
      const digests: { vset: 'digest' | 'digest_owner'; text: string; input_hash: string }[] = [];
      for (const [vset, text] of [['digest', pub], ['digest_owner', own]] as const) {
        const hash = digestHash(text);
        if ((await ctx.store.vectors.digestHash(ctx.item.id, s.embedModel, vset)) !== hash) digests.push({ vset, text, input_hash: hash });
      }
      if (!digests.length) return { skip: 'unchanged since the last run' };
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) return { skip: 'external models are off for its source' };
      return { digests, embed_model: s.embedModel };
    },
    async apply(ctx, r) {
      if (r?.skipped) return;
      if (!Array.isArray(r?.digests) || !r.digests.length) throw new Error('digest: the answer has no vectors');
      for (const d of r.digests as { vset: string; vector: unknown; input_hash: string; text: string }[]) {
        if (d.vset !== 'digest' && d.vset !== 'digest_owner') throw new Error(`digest: unknown set ${d.vset}`);
        await ctx.store.vectors.putChunks(ctx.item.id, String(r.embed_model), String(d.input_hash), [{ ord: 0, text: String(d.text ?? ''), vector: checkVector(d.vector) }], d.vset);
      }
      // related items read every viewer's digest, and only with a weight above 0
      if ((s.digestWeight ?? 0) > 0 && r.digests.some((d: { vset: string }) => d.vset === 'digest')) await ctx.store.jobs.add(ctx.item.id, 'link');
    },
  };

  /** link: related items from vector neighbours and explicit links; free but needs embed */
  const link: StepSpec = {
    name: 'link', paid: false, leaseSec: 60, indexes: true,
    async run(ctx) {
      // related items must be visible to the item's owner: search as the owner
      const owner = ctx.item.owner;
      const p = { name: 'link-enricher', user: owner, role: 'agent' as const, seesPrivate: true, mayResearch: false };
      const near = (await ctx.store.vectors.similar(p, ctx.item.id, 8, { digest: (s.digestWeight ?? 0) > 0 })).filter(n => n.distance <= s.relatedDistance);
      await ctx.store.vectors.setRelated(ctx.item.id, 'vector', near.map(n => ({ id: n.id, score: 1 - n.distance })));
      const { wikilinks, urls } = explicitLinks(ctx.item.body);
      const keys = [...urls, ...wikilinks.flatMap(w => [w, `${w}.md`])];
      const linked = (await ctx.store.vectors.byKeysOrUrls(keys)).filter(x => x !== ctx.item.id);
      // wikilinks match folder items by file name: page-name.md anywhere in the folder
      const byPath = (await ctx.store.vectors.byFileNames(owner, wikilinks.map(w => `${w}.md`))).filter(x => x !== ctx.item.id);
      const explicit = [...new Set([...linked, ...byPath])];
      await ctx.store.vectors.setRelated(ctx.item.id, 'link', explicit.map(id => ({ id, score: 1 })));
      return { vector: near.length, explicit: explicit.length };
    },
  };

  return [free, enrich, link, digest];
}

export const DIGEST_STEP = 'digest';

/** The executor side of the digest step: one embedding call; the same text for both sets is embedded once. */
export async function runDigestJob(doors: Pick<EnrichDoors, 'embed'>, p: { digests: { vset: string; text: string; input_hash: string }[]; embed_model: string }) {
  const texts = [...new Set(p.digests.map(d => d.text))];
  const r = await doors.embed(p.embed_model, texts);
  if (r.vectors.length !== texts.length) throw new Error(`embed: ${r.vectors.length} vectors for ${texts.length} digests`);
  const of = new Map(texts.map((t, i) => [t, r.vectors[i].map(x => Math.round(x * 1e5) / 1e5)]));
  return {
    result: { embed_model: p.embed_model, digests: p.digests.map(d => ({ vset: d.vset, input_hash: d.input_hash, text: d.text, vector: of.get(d.text)! })) },
    usage: [{ purpose: 'embed-digest', model: r.model, cost: r.cost, inputChars: texts.join('').length, messageId: r.messageId }],
  };
}

/** The executor side of the enrich step: one text call for title/summary/tags, one embed call. */
export interface EnrichDoors {
  chat(model: string, system: string, user: string): Promise<{ text: string; cost: number; model: string; messageId: string }>;
  embed(model: string, input: string[]): Promise<{ vectors: number[][]; cost: number; model: string; messageId: string }>;
}

export async function runEnrichJob(doors: EnrichDoors, p: any, chunker: (t: string) => string[]) {
  const usage: any[] = [];
  const out: Record<string, unknown> = { text_model: p.text_model, embed_model: p.embed_model, cut: p.cut };
  if (p.summarize) {
    const r = await doors.chat(p.text_model, p.instruction.text, `<item kind="${p.kind}">\n${p.text}\n</item>`);
    usage.push({ purpose: 'summarize', model: r.model, cost: r.cost, inputChars: p.text.length, cut: p.cut, messageId: r.messageId, instruction: `${p.instruction.name}@${p.instruction.version}` });
    out.summary = checkSummary(r.text, typeof p.item_title === 'string' ? p.item_title : undefined);
    out.text_model = r.model;
  }
  if (p.embed) {
    const parts = chunker(p.text);
    if (parts.length) {
      const r = await doors.embed(p.embed_model, parts);
      usage.push({ purpose: 'embed', model: r.model, cost: r.cost, inputChars: parts.join('').length, messageId: r.messageId });
      if (r.vectors.length !== parts.length) throw new Error(`embed: ${r.vectors.length} vectors for ${parts.length} chunks`);
      // rounded to keep the result message small
      out.chunks = parts.map((t, i) => ({ ord: i, text: t, vector: r.vectors[i].map(x => Math.round(x * 1e5) / 1e5) }));
      out.embed_model = p.embed_model; // vectors are tagged with the requested model id (H41)
    }
  }
  return { result: out, usage };
}
