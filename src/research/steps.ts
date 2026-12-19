// AI Research Assistant, core side (Research.md): the triage and research steps of the worker, and how
// their results are stored. References and the report enter through the generic ingest (D38) as the
// internal research source, with the request's owner, visibility and trust (H26).
import { categoryList, CAT_UNSCORED, type CatEntry } from '../core/catlist.js';
import type { StepContext, StepSpec } from '../enrichment/worker.js';
import { ingest } from '../ingest/ingest.js';
import { DEFAULT_LABELS, LABEL_ROUTE, TRIAGE, RESEARCH_DECIDE, RESEARCH, RESEARCH_LINK, RESEARCH_PICK, RESEARCH_PLAN, RESEARCH_SEARCH, RESEARCH_GAP, RESEARCH_WRITE, RESEARCH_SUBJECT, EXTRACT, ESTIMATE_USD, id as instrId } from '../models/instructions.js';
import { loadCategories } from '../core/categories.js';
import { resolveSourceCategories, sourceCatEntries, mergeSourceAndModel } from '../core/source-categories.js';
import { cut, checkChoice, mayCallModel } from '../models/guard.js';
import { explicitLinks } from '../enrichment/text.js';
import { canonicalUrl } from '../core/url.js';
import { researchSubject } from './marker.js';
import { isPureRequest, type SourcePolicy } from '../core/model.js';
import type { RealPayload } from './work.js';
import { DEFAULT_DEPTHS, DEFAULT_DEEP_CONFIRM_ABOVE_USD, TIME_BUDGET_MS, deepNeedsConfirm, depthOf, isDepth, stripDeep, terms, coverage, forkPlan, FORK_NARROW_SHOWN, NO_PAGE, type Depth, type DepthSettings, type SubjectCandidate } from './rules.js';
import type { Store } from '../storage/db.js';
import type { InternalItem } from '../enrichment/worker.js';
import { languageOwner } from '../core/languages.js';

export interface ResearchSettings {
  triageExecutor: string; researchExecutor: string;
  triageModel: string; searchModel: string; textModel: string;
  maxModelChars: number; maxOriginalBytes: number;
  refsCap: number;
  /** M42: the depths' settings (D64); the defaults when absent */
  depths?: Record<Depth, DepthSettings>;
  /** M42: a keyword-found memex item is a source only with this share of the question's words */
  memexMinCoverage?: number;
  /** M46: cheap model and verification thresholds for extracting fetched public pages in research */
  extractModel?: string;
  extractMinLineRatio?: number;
  extractMinParagraphRatio?: number;
  unclearBelow?: number;   // a label less sure than this goes to Unclear (default 0.6)
  labels?: { route: Record<string, string>; category: Record<string, string> };
  /** M43, D68: today's remaining budget; a request the planner found waits behind an estimate when the day is short */
  leftUsd?: () => Promise<number>;
  /** M53: ask the owner which of a request's candidates to research (the M24 chat question); absent: the web only */
  askOwner?: (itemId: number, text: string) => Promise<void>;
}

/** M43, D68: the planner's answer about an item triage could not place, checked by code; null when broken. */
export function checkDecide(text: unknown): { as: 'document' | 'request' | 'junk'; why: string } | null {
  if (typeof text !== 'string') return null;
  const m = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (!['document', 'request', 'junk'].includes(j?.as)) return null;
    return { as: j.as, why: typeof j.why === 'string' ? j.why.slice(0, 300) : '' };
  } catch { return null; }
}

type Extra = Record<string, any>;

/** M43, D68: the step that decides what triage could not place (on the research executor). */
export const DECIDE_STEP = 'decide';

/** What triage sends for one item: the same text, cut, model, instruction and labels everywhere (the golden set too, H49). */
export function triagePayload(item: { kind: string; author?: string | null; title: string; body: string }, s: Pick<ResearchSettings, 'maxModelChars' | 'triageModel' | 'labels'>,
  category: Record<string, string>) {
  const labels = s.labels ?? DEFAULT_LABELS;
  const c = cut(`Kind: ${item.kind}\nFrom: ${item.author ?? ''}\nTitle: ${item.title}\n\n${item.body}`, Math.min(s.maxModelChars, 6000));
  return { text: c.text, cut: c.cut, model: s.triageModel, instruction: TRIAGE, labels: { route: labels.route, category } };
}

/**
 * What triage decides from the model's answer: the label (refused when outside the set), the route (Unclear
 * when the model is less sure than unclearBelow), and the weighted category list. One function for the
 * item and for the golden set.
 */
export function triageDecision(r: any, routeLabels: Record<string, string>, categories: Record<string, string>, unclearBelow = 0.6) {
  const label = checkChoice(r.route, Object.keys(routeLabels), 'route');
  const chosen = checkChoice(r.category, Object.keys(categories), 'category');
  // M30: the list from the model's probabilities; with none, its one choice at 0.5 (not sure)
  const scores = r.scores?.category ?? null;
  const list = scores ? categoryList(scores, Object.keys(categories)) : [{ category: chosen, weight: CAT_UNSCORED }];
  const category: string | null = list[0]?.category ?? null;
  const sure = Number(r.scores?.route?.[label] ?? r.confidence ?? 1);
  // not sure what it is: the Unclear folder, where the owner decides (the label is kept)
  const route = sure < unclearBelow ? 'unclear' : LABEL_ROUTE[label] ?? 'content';
  return { label, route, category, list, scores };
}

export function researchSteps(s: ResearchSettings): StepSpec[] {
  const labels = s.labels ?? DEFAULT_LABELS;

  const triage: StepSpec = {
    name: 'triage', paid: true, executor: s.triageExecutor, leaseSec: 180, indexes: true,
    async build(ctx) {
      if (ctx.item.source === 'research') return { skip: 'made by a research run' };
      if (ctx.item.research_marker) return { skip: 'research-marked item is never triaged' };
      const runs = await ctx.store.runs.ofItem(ctx.item.id);
      if (runs.length) return { skip: 'item has a research run' };
      if ((ctx.item.extra as any)?.replaced_by) return { skip: 'item has a report (replaced)' };
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) {
        const reason = 'external models are off for its source';
        await ctx.store.items.setRoute(ctx.item.id, 'content', { reason, by: 'ingest' });
        return { skip: reason };
      }
      return triagePayload(ctx.item, s, s.labels?.category ?? await loadCategories(ctx.store));
    },
    async refused(ctx, reason) {
      await ctx.store.items.setRoute(ctx.item.id, 'content', { reason, by: 'ingest' });
      // M48: even when the model is refused, a source with fixed categories sets them
      const extra = ctx.item.extra as Extra;
      if (!extra.enrich?.categorize?.by_person) {
        const src = await ctx.store.sources.get(ctx.item.source);
        const sc = resolveSourceCategories(src?.settings as any, (extra as any)?.path);
        if (sc) {
          const list = sourceCatEntries(sc.categories);
          const enrich = { ...(extra.enrich ?? {}), categorize: { category: list[0]?.category ?? null, list, scores: null, by: 'source', at: new Date().toISOString() } };
          await ctx.store.items.mergeExtra(ctx.item.id, { enrich });
          await ctx.store.items.inheritCategories(ctx.item.id);
        }
      }
    },
    async apply(ctx, r) {
      // a link's route is its connector's ('content'), and its research is the person's ask: triage gives
      // it a category only (no route change, no research suggestion, no second enrich)
      const categoryOnly = Boolean((ctx.item.extra as any)?.link);
      const { label, route, category, list, scores } = triageDecision(r, labels.route, s.labels?.category ?? await loadCategories(ctx.store), s.unclearBelow ?? 0.6);
      const made = { model: r.model, instruction: instrId(TRIAGE), input_hash: ctx.item.content_hash };
      // M43, D68: not sure what it is: the research planner decides with the whole text (triage never routes unclear)
      const unsure = route === 'unclear';
      if (!categoryOnly && !unsure) await ctx.store.items.setRoute(ctx.item.id, route, { label, scores: r.scores?.route ?? null, ...made });
      if (!categoryOnly && unsure) await ctx.store.items.mergeExtra(ctx.item.id, { route: { label, scores: r.scores?.route ?? null, ...made, unsure: true, by_person: false } });
      const extra = ctx.item.extra as Extra;
      const cur = extra.enrich?.categorize;
      if (!cur?.by_person) {
        // M48: a source with fixed categories overrides the model's; add mode merges them
        const src = await ctx.store.sources.get(ctx.item.source);
        const sc = resolveSourceCategories(src?.settings as any, (extra as any)?.path);
        let finalList: CatEntry[] = list;
        let finalCategory: string | null = category;
        let finalScores = scores;
        if (sc) {
          if (sc.mode === 'fixed') {
            finalList = sourceCatEntries(sc.categories);
            finalScores = null;
          } else {
            finalList = mergeSourceAndModel(sc.categories, list);
          }
          finalCategory = finalList[0]?.category ?? null;
        }
        const enrich = { ...(extra.enrich ?? {}), categorize: { category: finalCategory, list: finalList, scores: finalScores, ...made, at: new Date().toISOString(), ...(sc ? { by: 'source' } : {}) } };
        await ctx.store.items.mergeExtra(ctx.item.id, { enrich });
        await ctx.store.items.inheritCategories(ctx.item.id);
      }
      if (categoryOnly) return;
      if (unsure) { await ctx.store.jobs.add(ctx.item.id, DECIDE_STEP); return; }
      // a label alone never starts research (H25): it leaves a suggestion for the owner
      if (route === 'research-suggested' && !extra.research) {
        await ctx.store.items.setResearch(ctx.item.id, { state: 'suggested', reason: 'pre-classification suggests research' });
      }
      // M43: junk is out of the index (setRoute flags it)
      if (route !== 'ignore') await ctx.store.jobs.add(ctx.item.id, 'enrich');
    },
  };

  const depths = s.depths ?? DEFAULT_DEPTHS;

  /** M43, D68: an unsure item becomes a document (content, enriched), a request (flag + a standard run) or junk. */
  // the route keeps triage's label and scores beside why it was decided
  const decidedRoute = (ctx: StepContext, reason: string) => ({ ...((ctx.item.extra as Extra).route ?? {}), reason, by: DECIDE_STEP });
  const toContent = async (ctx: StepContext, reason: string, enrich: boolean) => {
    await ctx.store.items.setRoute(ctx.item.id, 'content', decidedRoute(ctx, reason));
    if (enrich) await ctx.store.jobs.add(ctx.item.id, 'enrich');
  };
  const decide: StepSpec = {
    name: DECIDE_STEP, paid: true, executor: s.researchExecutor, leaseSec: 180, indexes: true,
    async build(ctx) {
      if (ctx.item.route) return { skip: `routed already (${ctx.item.route})` };   // a person decided meanwhile
      // it sends the item's text: the live source switch too, as triage and enrich check it (never sent: content)
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) {
        const reason = 'external models are off for its source';
        await toContent(ctx, reason, false);
        return { skip: reason };
      }
      const c = cut(`Kind: ${ctx.item.kind}\nFrom: ${ctx.item.author ?? ''}\nTitle: ${ctx.item.title}\n\n${ctx.item.body}`, s.maxModelChars);
      return { text: c.text, cut: c.cut, kind: ctx.item.kind, model: depths.standard.planModel, instruction: RESEARCH_DECIDE };
    },
    // held, untrusted or models off: never sent, the item is a document found by its words
    async refused(ctx, reason) { if (!ctx.item.route) await toContent(ctx, reason, false); },
    // failed for good (no retry loop beyond the worker's attempts): a document
    async parked(ctx, error) { if (!ctx.item.route) await toContent(ctx, `the decide call failed: ${error.slice(0, 120)}`, true); },
    finalError: () => true,
    async apply(ctx, r) {
      if (r?.skipped) return;
      const cur = await ctx.store.items.internal(ctx.item.id);
      if (!cur || cur.route) return { ignored: 'routed meanwhile' };
      const d = checkDecide(r?.text);
      const made = { model: r?.model ?? null, instruction: instrId(RESEARCH_DECIDE), at: new Date().toISOString() };
      if (!d) {
        await ctx.store.items.mergeExtra(ctx.item.id, { decided: { as: 'document', ...made, fallback: 'answer not understood' } });
        await toContent(ctx, 'the decide answer was not understood', true);
        return { as: 'document', fallback: true };
      }
      await ctx.store.items.mergeExtra(ctx.item.id, { decided: { as: d.as, why: d.why, ...made } });
      if (d.as === 'document') { await toContent(ctx, 'decided: a document', true); return { as: d.as }; }
      if (d.as === 'junk') { await ctx.store.items.setRoute(ctx.item.id, 'ignore', decidedRoute(ctx, 'decided: junk')); return { as: d.as }; }
      // a request: researched only where research is allowed today, and only what can be a request (M39's pure
      // request: a note, message or mail with no page); else a document with the usual suggestion
      const src = await ctx.store.sources.get(cur.source);
      const allowed = Boolean(src?.accepts_research) && Boolean(src?.external_models) && await ctx.store.access.userMayResearch(cur.owner)
        && isPureRequest({ researchMarker: true, kind: cur.kind, url: cur.url, extra: cur.extra });
      if (!allowed) {
        await toContent(ctx, 'decided: a request, research not allowed here', true);
        if (!(cur.extra as Extra).research) await ctx.store.items.setResearch(ctx.item.id, { state: 'suggested', reason: 'the planner reads it as a research request' });
        return { as: d.as, research: 'suggested' };
      }
      await ctx.store.items.markRequest(ctx.item.id, DECIDE_STEP);
      const left = s.leftUsd ? await s.leftUsd() : Infinity;
      if (left < depths.standard.ceilingUsd) {
        // the day is short: the run waits behind an estimate of its ceiling ("confirm estimate N yes")
        const est = await ctx.store.sources.openEstimate(DEEP_ESTIMATE_SOURCE, `research of item ${ctx.item.id}`);
        const fresh = (await ctx.store.sources.estimates('waiting')).find(e => e.id === est);
        if (fresh && !fresh.items) await ctx.store.sources.addToEstimate(est, 1, 1, depths.standard.ceilingUsd);
        await ctx.store.items.holdJobs([ctx.item.id], 'research', est, 1);
        await ctx.store.items.setResearch(ctx.item.id, { state: 'waiting', how: 'decided', by: DECIDE_STEP, depth: 'standard', estimate: est,
          reason: `research costs up to ${depths.standard.ceilingUsd.toFixed(2)} USD and ${Math.max(0, left).toFixed(2)} USD is left today: raise the limit in Settings or wait for tomorrow, then confirm estimate ${est} yes` });
        return { as: d.as, research: 'waiting', estimate: est };
      }
      await requestResearch(ctx, ctx.item.id, 'decided', DECIDE_STEP, 'standard');
      return { as: d.as, research: 'queued' };
    },
  };

  const CEILING_SPENT = "the run's ceiling is spent";
  const research: StepSpec = {
    // the lease outlasts the deep run's time budget, so a long run is not swept and sent twice
    name: 'research', paid: true, executor: s.researchExecutor, leaseSec: Math.ceil(TIME_BUDGET_MS.deep / 1000) + 600,
    async build(ctx) {
      const it = ctx.item;
      const extra = it.extra as Extra;
      const depth = depthOf(extra);
      const cfg = depths[depth];
      const subject = stripDeep(researchSubject(it.title, it.kind === 'note' ? it.body : '') || it.title) || it.title;
      const links = [...new Set([...(it.url ? [it.url] : []), ...explicitLinks(it.body).urls].map(u => canonicalUrl(u)).filter((u): u is string => Boolean(u)))].slice(0, cfg.refs);
      // pages memex already holds are linked, not fetched again (H45); only those a model may read
      const have: { url: string; item_id: number; title: string; text: string }[] = [];
      for (const url of links) {
        const known = (await ctx.store.items.findByKey('link', url)) ?? (await ctx.store.items.findByKey('research', url));
        if (known && known !== it.id) {
          const k = await ctx.store.items.internal(known);
          if (k && k.body && !k.archived_at && await modelMayRead(ctx.store, k)) have.push({ url, item_id: known, title: k.title, text: k.body.slice(0, 20000) });
        }
        if (known === it.id && it.body && it.kind === 'page') have.push({ url, item_id: it.id, title: it.title, text: it.body.slice(0, 20000) });
      }
      // pages of the same folder the request links to ([[name]]): memex's own knowledge comes first
      for (const name of ((extra.wikilinks as string[] | undefined) ?? []).slice(0, cfg.refs)) {
        const id = await ctx.store.items.byWikilink(it.source, name);
        if (id === null || id === it.id || have.some(h => h.item_id === id)) continue;
        const k = await ctx.store.items.internal(id);
        if (k && k.body && await modelMayRead(ctx.store, k)) have.push({ url: `memex:item/${id}`, item_id: id, title: k.title, text: k.body.slice(0, 20000) });
      }
      const mode = links.length || have.length ? 'link' : 'topic';
      const run = (await ctx.store.runs.running(it.id))?.id
        ?? await ctx.store.runs.start(it.id, extra.ingest?.by ?? extra.added_by ?? it.source, extra.research?.how ?? 'marker', subject, mode);
      // a retried run (the same run row) gets only the rest of its ceiling; when that cannot pay the writer, it ends here
      const budgetUsd = Number((cfg.ceilingUsd - await ctx.store.runs.cost(run)).toFixed(6));
      if (budgetUsd < cfg.writeReserveUsd) return { skip: `${CEILING_SPENT} (${cfg.ceilingUsd} USD)` };
      const known = await memexSources(ctx.store, it, subject, have, s.memexMinCoverage ?? 0.6);
      const requester = extra.research?.by ?? extra.ingest?.by;
      const languages = await ctx.store.access.languages(await languageOwner(ctx.store, requester, it.owner));
      // the reservation (Budget) is what this attempt may spend; the depth and its settings go on the request
      await ctx.store.items.setResearch(it.id, { state: 'running', depth, reserve_usd: budgetUsd });
      const payload: RealPayload = {
        run, subject, body: ['note', 'mail', 'file', 'message'].includes(it.kind) ? cut(stripDeep(it.body), 4000).text : '', mode, depth, cfg, budgetUsd,
        timeBudgetMs: TIME_BUDGET_MS[depth], links, have, known, languages,
        instructions: { plan: RESEARCH_PLAN, search: RESEARCH_SEARCH, gap: RESEARCH_GAP, write: RESEARCH_WRITE, pick: RESEARCH_PICK, subject: RESEARCH_SUBJECT },
        child: Boolean((extra as { fork_of?: unknown }).fork_of),   // M53: a fork's child never forks again (depth 1)
        extract: { model: s.extractModel ?? s.textModel, instruction: EXTRACT, minLineRatio: s.extractMinLineRatio ?? 0.95, minParagraphRatio: s.extractMinParagraphRatio ?? 0.5, estimateUsd: ESTIMATE_USD.extract ?? 0.003 },
      };
      return payload;
    },
    async refused(ctx, reason) {
      // a retried run whose ceiling is spent failed; anything else was not allowed
      const spent = reason.startsWith(CEILING_SPENT);
      const run = spent ? await ctx.store.runs.running(ctx.item.id) : null;
      if (run) await ctx.store.runs.finish(run.id, 'failed', null, [], reason);
      await ctx.store.items.setResearch(ctx.item.id, { state: spent ? 'failed' : 'not-allowed', reason });
    },
    async apply(ctx, r) {
      const it = ctx.item;
      const run = (await ctx.store.runs.running(it.id))!;
      if (r.fork) { await applyFork(ctx.store, it, run.id, r.fork as { name: string; candidates: SubjectCandidate[] }, s); return; }
      if (!r.report) {
        await ctx.store.runs.finish(run.id, 'failed', null, [], (r.notes ?? []).join('; '));
        await ctx.store.items.setResearch(it.id, { state: 'failed', reason: (r.notes ?? []).join('; ').slice(0, 300), run: run.id });
        return;
      }
      const depth: Depth = isDepth(r.depth) ? r.depth : 'standard';
      const cfg = depths[depth];
      const settings = { depth, plan_model: cfg.planModel, search_model: cfg.searchModel, write_model: cfg.writeModel, refs: cfg.refs, rounds: cfg.rounds, ceiling_usd: cfg.ceilingUsd };
      const raw = (r.citations as { url: string; title: string; picked_from?: string; read_at?: string | null; passages?: string[]; item_id?: number | null }[]) ?? [];
      // a cited URL the user saved himself is his document, linked (H45)
      const refsOf: ResearchReference[] = [];
      for (const [i, c] of raw.entries()) {
        let itemId = c.item_id ?? null;
        if (itemId === null && /^https?:/.test(c.url)) {
          // the requester's own saved link only: never another user's item
          const k = await ctx.store.items.findByKey('link', canonicalUrl(c.url) ?? c.url);
          const ki = k === null ? null : await ctx.store.items.internal(k);
          if (ki && ki.owner === it.owner) itemId = k;
        }
        refsOf.push({ n: i + 1, url: c.url, title: c.title ?? '', read_at: c.read_at ?? null, passages: (c.passages ?? []).slice(0, 3).map(x => String(x).slice(0, 400)), item_id: itemId });
      }
      const cites = raw.map((c, i) => ({ ...c, read_at: refsOf[i].read_at, passages: refsOf[i].passages, item_id: refsOf[i].item_id }));
      const sources = cites.map((c, i) => `[${i + 1}] ${c.title ? c.title + ' — ' : ''}${c.url}`).join('\n');
      const failed = (r.failed as { url: string; reason: string }[] | undefined) ?? [];
      const failedBlock = failed.length ? `\n\n## Failed to open\n${failed.map(f => `- ${f.url} — ${f.reason}`).join('\n')}` : '';
      const notes = (r.notes as string[] ?? []).length ? `\n\n## Notes from the run\n${(r.notes as string[]).map(n => `- ${n}`).join('\n')}` : '';
      const body = `${r.report}\n\n## Sources\n${sources}${failedBlock}${notes}`;
      const instructions = (r.instructions as Record<string, string> | undefined)
        ?? { write: r.mode === 'link' ? instrId(RESEARCH_LINK) : instrId(RESEARCH) };
      const reqUrl = requestUrl(it);
      const policy: SourcePolicy = { name: 'research', owner: it.owner, visibility: it.visibility as SourcePolicy['visibility'], externalModels: true, acceptsResearch: false };
      const rep = await ingest(ctx.store, {
        kind: 'report', source: 'research', sourceKey: `run:${run.id}:report`, title: `Research: ${run.subject}`.slice(0, 200), text: body,
        url: reqUrl ?? undefined,
        original: new TextEncoder().encode(body), parentId: it.id, inheritFrom: it.id,
        extra: { research_run: run.id, request_item: it.id, citations: cites, failed, mode: r.mode, depth, research_settings: settings,
          ...(typeof r.spent_usd === 'number' ? { spent_usd: r.spent_usd } : {}), ...(r.plan ? { plan: r.plan } : {}), instruction: instructions.write, instructions },
      }, policy, { maxOriginalBytes: s.maxOriginalBytes });
      const refs = await storeReferences(ctx.store, run.id, rep.id!, refsOf);
      if (isPureRequest({ researchMarker: it.research_marker, kind: it.kind, url: it.url ?? undefined, extra: it.extra as Record<string, unknown> })) {
        const prev = await ctx.store.replacements.of(it.id);
        if (prev) await ctx.store.replacements.swap(it.id, prev.id, rep.id!);
        else await ctx.store.replacements.takePlace(it.id, rep.id!, 'report');
      }
      const state = r.capped ? 'capped' : 'done';
      await ctx.store.runs.finish(run.id, state, rep.id, refs, [...(r.notes ?? []), ...failed.map(f => `failed: ${f.url}`)].join('; ') || undefined);
      await ctx.store.items.setResearch(it.id, { state, run: run.id, report: rep.id, depth, ...(failed.length ? { failed: failed.map(f => f.url) } : {}) });
    },
  };

  return [triage, research, decide];
}

// ---- M53 (D77): one subject per report ----

/** The chat question for a request whose name means several things (the owner answers with numbers). */
export function chooseQuestion(name: string, cands: SubjectCandidate[]): string {
  return `I found ${cands.length} different "${name}". Which one? Reply with numbers, e.g. "2" or "1 3".\n`
    + cands.map((c, i) => `${i + 1}. ${c.name}${c.line ? ` — ${c.line}` : ''} ${c.url ?? NO_PAGE}`).join('\n');
}

/**
 * The run found that the request names several things: 2–3 are researched each (children, linked from a fork note
 * that takes the request's place); 4–5 are put to the owner; more make him narrow the request. Nothing mixed is written.
 */
async function applyFork(store: Store, it: InternalItem, run: number, fork: { name: string; candidates: SubjectCandidate[] }, s: ResearchSettings): Promise<void> {
  const n = fork.candidates.length;
  const plan = forkPlan(n);
  if (plan === 'auto' || plan === 'one') {
    const r = await forkInto(store, it, fork.name, fork.candidates.map((c, i) => ({ ...c, n: i + 1 })), s.maxOriginalBytes, run);
    await store.runs.finish(run, 'done', r.note, [], `forked into ${r.children.length}: ${fork.candidates.map(c => c.name).join('; ')}`.slice(0, 500));
    return;
  }
  const shown = plan === 'narrow' ? fork.candidates.slice(0, FORK_NARROW_SHOWN) : fork.candidates;
  const reason = plan === 'ask' ? `Found ${n} different "${fork.name}": pick one or more to research` : `Found ${n} different "${fork.name}": narrow the request`;
  await store.runs.finish(run, 'done', null, [], reason);
  await store.items.setResearch(it.id, { state: plan === 'ask' ? 'choose' : 'narrow', run, name: fork.name, candidates: shown, total: n, reason });
  if (plan === 'ask' && s.askOwner) await s.askOwner(it.id, chooseQuestion(fork.name, shown)).catch(() => undefined);
}

/**
 * One child request per candidate (a pure request like its parent: archived, researched at standard depth under the
 * daily limit, never forking again), and the fork note in the parent's place: one line per candidate with the page it
 * was found at and a link to its research. The note is an index, not content: out of the index (no vectors, digest or
 * IDEAs). `n`: the candidate's number in the run's list (a child's key; a pick never makes the same child twice).
 */
export async function forkInto(store: Store, parent: InternalItem, name: string, cands: (SubjectCandidate & { n: number })[], maxOriginalBytes: number, run: number | null = null): Promise<{ note: number; children: number[] }> {
  const pr = (parent.extra as Extra).research ?? {};
  const by = String((pr as { by?: unknown }).by ?? (parent.extra as Extra).ingest?.by ?? parent.owner);
  const src = await store.sources.get(parent.source);
  const policy: SourcePolicy = { name: parent.source, owner: parent.owner, visibility: parent.visibility as SourcePolicy['visibility'], externalModels: Boolean(src?.external_models ?? true), acceptsResearch: true };
  const enc = (t: string) => new TextEncoder().encode(t);
  const children: number[] = [];
  for (const c of cands) {
    const title = `research: ${name} — ${c.name}`.slice(0, 200);
    const text = `${title}\n\n${c.line}${c.url ? `\n\nFound at ${c.url}` : `\n\n${NO_PAGE}`}`;
    const r = await ingest(store, {
      kind: 'note', source: parent.source, sourceKey: `fork:${parent.id}:${c.n}`, title, text, original: enc(text), researchMarker: true,
      trust: parent.trust as 'trusted' | 'untrusted', parentId: parent.id, extra: { fork_of: parent.id, fork_candidate: { name: c.name, line: c.line, url: c.url } },
    }, policy, { maxOriginalBytes });
    if (!r.id) continue;
    await store.items.setResearch(r.id, { how: 'fork', by, depth: 'standard', fork_of: parent.id });
    children.push(r.id);
  }
  // art. 4: an earlier report of the request (one that mixed them) is archived and linked, never deleted
  const pure = isPureRequest({ researchMarker: parent.research_marker, kind: parent.kind, url: parent.url ?? undefined, extra: parent.extra as Record<string, unknown> });
  const prev = pure ? await store.replacements.of(parent.id) : null;
  // model words are data (art. 6): no Markdown of theirs; a thing without a page is marked as the AI's (art. 3)
  const md = (t: string) => t.replace(/([\\`*_[\]()<>#!|~])/g, '\\$1');
  const lines = cands.map((c, i) => `- **${md(c.name)}**${c.line ? ` — ${md(c.line)}` : ''}${c.url ? ` Found at <${c.url}>.` : ` ${NO_PAGE}`}${children[i] ? ` Research: [#${children[i]}](/item/${children[i]})` : ''}`);
  const body = `Found ${cands.length} different "${md(name)}". Each is researched on its own:\n\n${lines.join('\n')}`
    + (prev ? `\n\nThe earlier report, which mixed them, is archived: [#${prev.id}](/item/${prev.id})` : '');
  const rp: SourcePolicy = { name: 'research', owner: parent.owner, visibility: parent.visibility as SourcePolicy['visibility'], externalModels: true, acceptsResearch: false };
  const note = await ingest(store, {
    kind: 'report', source: 'research', sourceKey: `fork:${parent.id}:note:${children.join('-')}`, title: `Found ${cands.length} different "${name}"`.slice(0, 200), text: body,
    original: enc(body), parentId: parent.id, inheritFrom: parent.id,
    extra: { fork: { of: parent.id, name, children, candidates: cands.map(({ n: _n, ...c }) => c), ...(prev ? { earlier: prev.id } : {}) }, request_item: parent.id, ...(run ? { research_run: run } : {}) },
  }, rp, { maxOriginalBytes });
  await store.items.setNoindex(note.id!, 'request', 'memex');   // an index of the children, not content (D65)
  if (pure) {
    if (prev) { await store.replacements.swap(parent.id, prev.id, note.id!); await store.items.archive(prev.id); }
    else await store.replacements.takePlace(parent.id, note.id!, 'report');
  }
  await store.items.setResearch(parent.id, { state: 'forked', report: note.id, children, name, ...(run ? { run } : {}) });
  return { note: note.id!, children };
}

/** Start research on an item now (a confirmed suggestion, or "research this"): writes the job. */
export async function requestResearch(ctx: Pick<StepContext, 'store'>, itemId: number, how: string, by: string, depth: Depth = 'standard'): Promise<void> {
  await ctx.store.items.setResearch(itemId, { state: 'queued', how, by, depth });
  await ctx.store.jobs.add(itemId, 'research', 1);
}

/**
 * M42: a deep run asks first (D64). Its job waits behind an estimate of its ceiling, one estimate per item, until the
 * admin answers "confirm estimate N yes"; a decline drops it. Returns the estimate's number.
 */
export async function holdDeepResearch(store: StepContext['store'], it: { id: number }, how: string, by: string, ceilingUsd = DEFAULT_DEPTHS.deep.ceilingUsd): Promise<number> {
  // estimates of their own source: a waiting one must not hold the request's source as a backlog (sources.burst)
  const est = await store.sources.openEstimate(DEEP_ESTIMATE_SOURCE, `deep research of item ${it.id}`);
  const fresh = (await store.sources.estimates('waiting')).find(e => e.id === est);
  if (fresh && !fresh.items) await store.sources.addToEstimate(est, 1, 1, ceilingUsd);
  await store.items.holdJobs([it.id], 'research', est, 1);
  await store.items.setResearch(it.id, { state: 'waiting', how, by, depth: 'deep', estimate: est, reason: `deep research costs up to ${ceilingUsd.toFixed(2)} USD; confirm estimate ${est} yes` });
  return est;
}

/**
 * D74: single server-side decision for deep research: if the estimate exceeds `confirmAboveUsd`
 * (or `confirmAboveUsd <= 0`), hold behind a pending estimate; otherwise queue immediately.
 */
export async function startDeepResearch(
  store: StepContext['store'],
  it: { id: number },
  how: string,
  by: string,
  o: { ceilingUsd?: number; confirmAboveUsd?: number } = {},
): Promise<{ state: 'waiting'; estimate: number } | { state: 'queued' }> {
  const ceiling = o.ceilingUsd ?? DEFAULT_DEPTHS.deep.ceilingUsd;
  const above = o.confirmAboveUsd ?? DEFAULT_DEEP_CONFIRM_ABOVE_USD;
  if (deepNeedsConfirm(ceiling, above)) {
    return { state: 'waiting', estimate: await holdDeepResearch(store, it, how, by, ceiling) };
  }
  await requestResearch({ store }, it.id, how, by, 'deep');
  return { state: 'queued' };
}

/** URL carried by a research request: its own url, or the first explicit link in its body/title. */
export function requestUrl(it: { url?: string | null; body?: string | null; title?: string | null }): string | null {
  if (it.url) return canonicalUrl(it.url) ?? it.url;
  const fromBody = explicitLinks(it.body ?? '').urls[0];
  if (fromBody) return canonicalUrl(fromBody) ?? fromBody;
  const fromTitle = explicitLinks(it.title ?? '').urls[0];
  if (fromTitle) return canonicalUrl(fromTitle) ?? fromTitle;
  return null;
}

/** May a model read this item (the rule for every model call): trusted, not held, its source's external models on. */
export async function modelMayRead(store: StepContext['store'], k: { trust: string; held: boolean; extra: Record<string, unknown>; source: string }): Promise<boolean> {
  if (!mayCallModel(k).ok) return false;
  const src = await store.sources.get(k.source);
  return !(src && !src.external_models);
}

/**
 * memex's own items as sources, only when they are about the question (D64; item 462 cited two unrelated reviews): the
 * request's related items (vectors, thresholded at enrich), and keyword hits holding enough of the question's words.
 * Never an item a model may not read; never sent to the plan, gap or search calls, only to the writer.
 */
async function memexSources(store: StepContext['store'], it: { id: number; owner: string }, subject: string, have: { item_id: number }[], minCoverage: number) {
  const asOwner = { name: 'research', user: it.owner, role: 'agent' as const, seesPrivate: true, mayResearch: false };
  subject = subject.replace(/https?:\/\/\S+/g, ' ');
  const qTerms = terms(subject);
  const ids: number[] = [];
  for (const r of await store.vectors.related(asOwner, it.id, 8)) ids.push(r.id);
  const words = subject.replace(/\b[A-Z]+-\d+\b|[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(w => w.length >= 3 && !/^(research|deep|linear|issue|ticket|task|try|check)$/i.test(w)).slice(0, 6).join(' or ');
  const hits = words ? await store.items.searchText(asOwner, words, { limit: 8 }) : [];
  for (const k of hits) if (coverage(qTerms, `${k.title}\n${(k.body ?? '').slice(0, 4000)}`) >= minCoverage) ids.push(k.id);
  const out: { id: number; title: string; text: string }[] = [];
  let budget = 6000;
  for (const id of [...new Set(ids)]) {
    if (id === it.id || have.some(h => h.item_id === id)) continue;
    const k = await store.items.internal(id);
    if (!k || k.parent_id === it.id || k.archived_at || !k.body?.trim() || !(await modelMayRead(store, k))) continue;
    const text = k.body.slice(0, Math.min(2000, budget));
    out.push({ id: k.id, title: k.title, text });
    budget -= text.length;
    if (out.length >= 5 || budget <= 0) break;
  }
  return out;
}

/** Deep runs' estimates are kept under this name, never the request's source (a waiting estimate holds its source). */
export const DEEP_ESTIMATE_SOURCE = 'research';

/** One reference of a run (M42 part 2, D64): its URL, title, read time and the passages the report rests on. */
export interface ResearchReference {
  n: number;               // its number in the report ([n])
  url: string;             // canonical; memex:item/N for a memex item
  title: string;
  read_at: string | null;  // when the page was read; null for a memex item
  passages: string[];      // at most 3, each at most 400 characters
  item_id: number | null;  // the user's own item for it (a page he saved, a memex item); else null
}
/** Where references live (track: w4's storage after M39). Until it lands, the report's extra holds them. */
export interface ReferenceStore {
  save(runId: number, reportId: number, refs: ResearchReference[]): Promise<void>;
  ofRun(runId: number): Promise<ResearchReference[]>;
}

/**
 * THE place a run's references are kept (part 2 decided: no page becomes an item, no body, no enrichment; a URL the
 * user saved himself stays his document and is linked). Returns the run's refs: the user's own items only.
 */
export async function storeReferences(store: StepContext['store'], runId: number, reportId: number, refs: ResearchReference[]): Promise<{ item_id: number; url: string }[]> {
  const rs = (store as unknown as { references?: ReferenceStore }).references;
  if (rs) await rs.save(runId, reportId, refs);
  const out: { item_id: number; url: string }[] = [];
  for (const r of refs) if (r.item_id !== null && !out.some(x => x.item_id === r.item_id)) out.push({ item_id: r.item_id, url: r.url });
  return out;
}
