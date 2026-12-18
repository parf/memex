// AI Research Assistant, core side (Research.md): the triage and research steps of the worker, and how
// their results are stored. References and the report enter through the generic ingest (D38) as the
// internal research source, with the request's owner, visibility and trust (H26).
import { pageText } from '../connectors/pagetext.js';
import { categoryList, CAT_UNSCORED } from '../core/catlist.js';
import type { StepContext, StepSpec } from '../enrichment/worker.js';
import { ingest } from '../ingest/ingest.js';
import { DEFAULT_LABELS, LABEL_ROUTE, TRIAGE, RESEARCH, RESEARCH_LINK, RESEARCH_PICK, id as instrId } from '../models/instructions.js';
import { loadCategories } from '../core/categories.js';
import { cut, checkChoice } from '../models/guard.js';
import { explicitLinks } from '../enrichment/text.js';
import { canonicalUrl } from '../core/url.js';
import { researchSubject } from './marker.js';
import type { SourcePolicy } from '../core/model.js';
import type { FetchedPage } from './work.js';
import { languageOwner } from '../core/languages.js';

export interface ResearchSettings {
  triageExecutor: string; researchExecutor: string;
  triageModel: string; searchModel: string; textModel: string;
  maxModelChars: number; maxOriginalBytes: number;
  refsCap: number;
  unclearBelow?: number;   // a label less sure than this goes to Unclear (default 0.6)
  labels?: { route: Record<string, string>; category: Record<string, string> };
}

type Extra = Record<string, any>;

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
    name: 'triage', paid: true, executor: s.triageExecutor, leaseSec: 180,
    async build(ctx) {
      if (ctx.item.source === 'research') return { skip: 'made by a research run' };
      // checked again at send time (as enrich and categorize do): the source's switch when it has a row; the
      // item then goes to content, as when the worker's gate refuses it
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) {
        const reason = 'external models are off for its source';
        await ctx.store.items.setRoute(ctx.item.id, 'content', { reason, by: 'ingest' });
        return { skip: reason };
      }
      return triagePayload(ctx.item, s, s.labels?.category ?? await loadCategories(ctx.store));
    },
    async refused(ctx, reason) { await ctx.store.items.setRoute(ctx.item.id, 'content', { reason, by: 'ingest' }); },
    async apply(ctx, r) {
      // a link's route is its connector's ('content'), and its research is the person's ask: triage gives
      // it a category only (no route change, no research suggestion, no second enrich)
      const categoryOnly = Boolean((ctx.item.extra as any)?.link);
      const { label, route, category, list, scores } = triageDecision(r, labels.route, s.labels?.category ?? await loadCategories(ctx.store), s.unclearBelow ?? 0.6);
      const made = { model: r.model, instruction: instrId(TRIAGE), input_hash: ctx.item.content_hash };
      if (!categoryOnly) await ctx.store.items.setRoute(ctx.item.id, route, { label, scores: r.scores?.route ?? null, ...made });
      const extra = ctx.item.extra as Extra;
      const cur = extra.enrich?.categorize;
      if (!cur?.by_person) {
        const enrich = { ...(extra.enrich ?? {}), categorize: { category, list, scores, ...made, at: new Date().toISOString() } };
        await ctx.store.items.mergeExtra(ctx.item.id, { enrich });
        // research made before this triage (the run can finish first) takes these categories now
        await ctx.store.items.inheritCategories(ctx.item.id);
      }
      if (categoryOnly) return;
      // a label alone never starts research (H25): it leaves a suggestion for the owner
      if (route === 'research-suggested' && !extra.research) {
        await ctx.store.items.mergeExtra(ctx.item.id, { research: { state: 'suggested', reason: 'pre-classification suggests research' } });
      }
      if (route !== 'ignore') await ctx.store.jobs.add(ctx.item.id, 'enrich');
    },
  };

  const research: StepSpec = {
    name: 'research', paid: true, executor: s.researchExecutor, leaseSec: 900,
    async build(ctx) {
      const it = ctx.item;
      const extra = it.extra as Extra;
      const subject = researchSubject(it.title, it.kind === 'note' ? it.body : '') || it.title;
      const links = [...new Set([...(it.url ? [it.url] : []), ...explicitLinks(it.body).urls].map(u => canonicalUrl(u)).filter((u): u is string => Boolean(u)))].slice(0, s.refsCap);
      // pages memex already holds are linked, not fetched again (H45)
      const have: { url: string; item_id: number; title: string; text: string }[] = [];
      for (const url of links) {
        const known = (await ctx.store.items.findByKey('link', url)) ?? (await ctx.store.items.findByKey('research', url));
        if (known && known !== it.id) {
          const k = await ctx.store.items.internal(known);
          if (k && k.body && !k.archived_at) have.push({ url, item_id: known, title: k.title, text: k.body.slice(0, 20000) });
        }
        if (known === it.id && it.body && it.kind === 'page') have.push({ url, item_id: it.id, title: it.title, text: it.body.slice(0, 20000) });
      }
      // pages of the same folder the request links to ([[name]]): memex's own knowledge comes first
      for (const name of ((extra.wikilinks as string[] | undefined) ?? []).slice(0, s.refsCap)) {
        const id = await ctx.store.items.byWikilink(it.source, name);
        if (id === null || id === it.id || have.some(h => h.item_id === id)) continue;
        const k = await ctx.store.items.internal(id);
        if (k && k.body) have.push({ url: `memex:item/${id}`, item_id: id, title: k.title, text: k.body.slice(0, 20000) });
      }
      const mode = links.length || have.length ? 'link' : 'topic';
      const run = (await ctx.store.runs.running(it.id))?.id
        ?? await ctx.store.runs.start(it.id, extra.ingest?.by ?? extra.added_by ?? it.source, extra.research?.how ?? 'marker', subject, mode);
      // what memex already holds on the subject, as the request's owner; never sent to a fetching/picking model (D51)
      const asOwner = { name: 'research', user: it.owner, role: 'agent' as const, seesPrivate: true, mayResearch: false };
      const words = subject.replace(/\b[A-Z]+-\d+\b|[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(w => w.length >= 3 && !/^(research|linear|issue|ticket|task|try|check)$/i.test(w)).slice(0, 6).join(' or ');
      const known: { id: number; title: string; text: string }[] = [];
      if (words) {
        let budget = 6000;
        for (const k of await ctx.store.items.searchText(asOwner, words, { limit: 8 })) {
          if (k.id === it.id || k.parent_id === it.id || have.some(h => h.item_id === k.id) || !k.body?.trim()) continue;
          const text = k.body.slice(0, Math.min(2000, budget));
          if (!text) break;
          known.push({ id: k.id, title: k.title, text });
          budget -= text.length;
          if (known.length >= 5 || budget <= 0) break;
        }
      }
      const requester = extra.research?.by ?? extra.ingest?.by;
      const langPrincipal = await languageOwner(ctx.store, requester, it.owner);
      const languages = await ctx.store.access.languages(langPrincipal);
      return {
        run, subject, body: ['note', 'mail', 'file', 'message'].includes(it.kind) ? cut(it.body, 4000).text : '', mode, links, have, known,
        caps: { refs: s.refsCap, chars: s.maxModelChars }, searchModel: s.searchModel, textModel: s.textModel,
        instruction: RESEARCH, linkInstruction: RESEARCH_LINK, pickInstruction: RESEARCH_PICK, languages,
      };
    },
    async refused(ctx, reason) {
      await ctx.store.items.mergeExtra(ctx.item.id, { research: { state: 'not-allowed', reason } });
    },
    async apply(ctx, r) {
      const it = ctx.item;
      const run = (await ctx.store.runs.running(it.id))!;
      const policy: SourcePolicy = { name: 'research', owner: it.owner, visibility: it.visibility as SourcePolicy['visibility'], externalModels: true, acceptsResearch: false };
      const opts = { maxOriginalBytes: s.maxOriginalBytes };
      if (!r.report) {
        await ctx.store.runs.finish(run.id, 'failed', null, [], (r.notes ?? []).join('; '));
        await ctx.store.items.mergeExtra(it.id, { research: { state: 'failed', reason: (r.notes ?? []).join('; ').slice(0, 300), run: run.id } });
        return;
      }
      const cites = (r.citations as { url: string; title: string; picked_from?: string }[]) ?? [];
      const sources = cites.map((c, i) => `[${i + 1}] ${c.title ? c.title + ' — ' : ''}${c.url}`).join('\n');
      const failed = (r.failed as { url: string; reason: string }[] | undefined) ?? [];
      const failedBlock = failed.length ? `\n\n## Failed to open\n${failed.map(f => `- ${f.url} — ${f.reason}`).join('\n')}` : '';
      const notes = (r.notes as string[] ?? []).length ? `\n\n## Notes from the run\n${(r.notes as string[]).map(n => `- ${n}`).join('\n')}` : '';
      const body = `${r.report}\n\n## Sources\n${sources}${failedBlock}${notes}`;
      const instructions = (r.instructions as { search?: string; pick?: string; write: string } | undefined)
        ?? { write: r.mode === 'link' ? instrId(RESEARCH_LINK) : instrId(RESEARCH) };
      const reqUrl = requestUrl(it);
      const rep = await ingest(ctx.store, {
        kind: 'report', source: 'research', sourceKey: `run:${run.id}:report`, title: `Research: ${run.subject}`.slice(0, 200), text: body,
        url: reqUrl ?? undefined,
        original: new TextEncoder().encode(body), parentId: it.id, inheritFrom: it.id,
        extra: { research_run: run.id, request_item: it.id, citations: cites, failed, mode: r.mode, instruction: instructions.write, instructions },
      }, policy, opts);
      const refs: { item_id: number; url: string }[] = [];
      for (const p of (r.pages as FetchedPage[]) ?? []) {
        const url = canonicalUrl(p.final_url || p.url) ?? p.final_url;
        const bytes = new TextEncoder().encode(p.text);
        const page = await pageText(p.text, p.content_type);
        const ref = await ingest(ctx.store, {
          kind: 'page', source: 'research', sourceKey: url, title: (p.title || page.title || url).slice(0, 300), text: page.text.slice(0, 200000), url,
          original: bytes, parentId: rep.id, inheritFrom: it.id,
          originalMeta: { fetched_at: p.fetched_at, etag: p.etag, last_modified: p.last_modified, content_type: p.content_type, server_content_type: p.server_content_type ?? null, status: p.status, requested_url: p.url },
          extra: { cited_by_report: rep.id, research_run: run.id },
        }, policy, opts);
        if (ref.id !== null) refs.push({ item_id: ref.id, url });
      }
      // pages memex already held (a folder page the request links to) are references too, not copied
      for (const c of cites) {
        const m = /^memex:item\/(\d+)$/.exec(c.url);
        if (m && !refs.some(x => x.item_id === Number(m[1]))) refs.push({ item_id: Number(m[1]), url: c.url });
      }
      const state = r.capped ? 'capped' : 'done';
      await ctx.store.runs.finish(run.id, state, rep.id, refs, [...(r.notes ?? []), ...failed.map(f => `failed: ${f.url}`)].join('; ') || undefined);
      await ctx.store.items.mergeExtra(it.id, { research: { state, run: run.id, report: rep.id, ...(failed.length ? { failed: failed.map(f => f.url) } : {}) } });
    },
  };

  return [triage, research];
}

/** Start research on an item now (a confirmed suggestion, or "research this"): writes the job. */
export async function requestResearch(ctx: Pick<StepContext, 'store'>, itemId: number, how: string, by: string): Promise<void> {
  await ctx.store.items.mergeExtra(itemId, { research: { state: 'queued', how, by } });
  await ctx.store.jobs.add(itemId, 'research', 1);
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
