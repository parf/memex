// AI Research Assistant, executor side (Research.md). Runs in #memex/triage and #memex/research,
// which hold no database: models through #ai, pages through #fetch. Never fetches an invented or
// altered address, and never exposes private memex text to any model whose output can cause a fetch
// (H39, D51).
import { addressAllowed } from '../connectors/fetchguard.js';
import { effectiveLanguages } from '../core/languages.js';
import { canonicalUrl } from '../core/url.js';
import { cut } from '../models/guard.js';
import { RESEARCH_PICK } from '../models/instructions.js';
import { checkPlan, checkGap, checkSubject, pickSources, stripChrome, terms, renumber, passagesFor, type Candidate, type Depth, type DepthSettings } from './rules.js';
import { extractMain, extractStep1 } from '../connectors/extract.js';

export interface FetchedPage {
  url: string; final_url: string; status: number; title: string; text: string; fetched_at: string | null;
  etag: string | null; last_modified: string | null; content_type: string | null; not_modified?: boolean;
  /** what the site said it served, when content_type describes the text we hold instead (#fetch's text) */
  server_content_type?: string | null;
  /** M46: true when #fetch returned its own main-content pick (main: true) */
  main?: boolean;
}

export interface ResearchDoors {
  decide(model: string, state: string, questions: Record<string, unknown>): Promise<{ answers: Record<string, { choice: string; probabilities?: Record<string, number>; confidence?: number }>; cost: number; model: string; messageId: string }>;
  /** timeoutMs: the call's own wait (M37: the joining call may take minutes); the chat default otherwise */
  chat(model: string, system: string, user: string, timeoutMs?: number, maxTokens?: number): Promise<{ text: string; citations: { url: string; title: string }[]; cost: number; model: string; messageId: string; finish?: string | null; outTokens?: number | null }>;
  fetch(url: string, conditional?: { etag?: string | null; last_modified?: string | null; format?: 'markdown' }): Promise<{ page: FetchedPage; messageId: string }>;
}

export interface UsageOut { purpose: string; model: string | null; cost: number; inputChars?: number; cut?: boolean; messageId?: string; instruction?: string }

// ---- pre-classification: one Jev call for route and category (H43) ----

export async function runTriage(d: ResearchDoors, p: { text: string; cut: boolean; model: string; instruction: { name: string; version: number; text: string }; labels: { route: Record<string, string>; category: Record<string, string> } }) {
  const questions = {
    route: { type: 'choice', instructions: p.instruction.text, criteria: p.labels.route },
    category: { type: 'choice', instructions: 'Main subject area of the item', criteria: p.labels.category },
  };
  const r = await d.decide(p.model, p.text, questions);
  return {
    result: {
      route: r.answers.route?.choice, category: r.answers.category?.choice,
      scores: { route: r.answers.route?.probabilities ?? null, category: r.answers.category?.probabilities ?? null },
      model: r.model,
    },
    usage: [{ purpose: 'triage', model: r.model, cost: r.cost, inputChars: p.text.length, cut: p.cut, messageId: r.messageId, instruction: `${p.instruction.name}@${p.instruction.version}` }] as UsageOut[],
  };
}

/** M31: the category question alone (categorizing again: no route). */
export async function runCategorize(d: ResearchDoors, p: { text: string; cut: boolean; model: string; instruction: { name: string; version: number; text: string }; labels: { category: Record<string, string> } }) {
  const r = await d.decide(p.model, p.text, { category: { type: 'choice', instructions: p.instruction.text, criteria: p.labels.category } });
  return {
    result: { category: r.answers.category?.choice, scores: r.answers.category?.probabilities ?? null, model: r.model },
    usage: [{ purpose: 'categorize', model: r.model, cost: r.cost, inputChars: p.text.length, cut: p.cut, messageId: r.messageId, instruction: `${p.instruction.name}@${p.instruction.version}` }] as UsageOut[],
  };
}

/** One item of a packed categorize call: its job, and the same text a single call sends. */
export interface PackItem { job: number; text: string; cut: boolean; model: string; instruction: { name: string; version: number; text: string }; labels: { category: Record<string, string> } }

/** The state of a packed call (the Jev spike's format A, 2026-12-09): one question per item, q1..qN. */
export const packState = (n: number) => `A personal knowledge base sorts ${n} separate items. Each question q1..q${n} holds one item in its instructions. Categorize each item independently of the others.`;

/**
 * Bulk categorize (M31, the spike's format A): one decide call for up to N items, each item in its own
 * question's instructions, keyed q1..qN (item ids are never sent); the cost split evenly. An item whose
 * answer is missing or not a stored category, or every item when the call fails, falls back to a
 * single call. One result per job: { pack: { [job]: { ok, result, usage } } }.
 */
export async function runCategorizePack(d: ResearchDoors, p: { size?: number; items: PackItem[] }) {
  const items = p.items ?? [];
  if (!items.length) throw new Error('an empty pack');
  const first = items[0];
  const single = `${first.instruction.name}@${first.instruction.version}`;
  const packed = `${single}+pack${p.size ?? items.length}`;
  const criteria = first.labels.category;
  const known = Object.keys(criteria);
  const questions = Object.fromEntries(items.map((it, i) => [`q${i + 1}`, {
    type: 'choice', instructions: `${first.instruction.text}\nThe item for this question:\n<item>\n${it.text}\n</item>`, criteria }]));
  let r: Awaited<ReturnType<ResearchDoors['decide']>> | null = null;
  try { r = await d.decide(first.model, packState(items.length), questions); } catch { r = null; }
  const share = r ? Number(r.cost ?? 0) / items.length : 0;
  const out: Record<string, { ok: boolean; result?: unknown; error?: string; usage: UsageOut[] }> = {};
  const again: { it: PackItem; usage: UsageOut[] }[] = [];
  items.forEach((it, i) => {
    const usage: UsageOut[] = r ? [{ purpose: 'categorize', model: r.model, cost: share, inputChars: it.text.length, cut: it.cut, messageId: r.messageId, instruction: packed }] : [];
    const a = r?.answers?.[`q${i + 1}`];
    const probs = a?.probabilities && typeof a.probabilities === 'object' ? a.probabilities : null;
    if (a && known.includes(a.choice)) out[it.job] = { ok: true, result: { category: a.choice, scores: probs, model: r!.model, instruction: packed }, usage };
    else again.push({ it, usage });
  });
  // the fallback: single calls, a few at a time
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, again.length) }, async () => {
    while (next < again.length) {
      const { it, usage } = again[next++];
      try {
        const s = await runCategorize(d, it);
        out[it.job] = { ok: true, result: { ...s.result, instruction: single, fallback: true }, usage: [...usage, ...s.usage] };
      } catch (e) { out[it.job] = { ok: false, error: String((e as Error)?.message ?? e).slice(0, 300), usage }; }
    }
  }));
  return { result: { pack: out, packed: items.length - again.length, single: again.length }, usage: [] as UsageOut[] };
}

// ---- one fetch: the link connector's "fetch this address into an item" ----

export async function runFetch(d: ResearchDoors, p: { url: string; etag?: string | null; last_modified?: string | null }) {
  const ok = addressAllowed(p.url);
  if (!ok.ok) return { result: { refused: ok.reason, url: p.url }, usage: [] as UsageOut[] };
  const r = await d.fetch(ok.url, { etag: p.etag, last_modified: p.last_modified });
  return { result: { page: { ...r.page, text: r.page.text.slice(0, 1_500_000) } }, usage: [{ purpose: 'fetch', model: 'fetch', cost: 0, messageId: r.messageId }] as UsageOut[] };
}

// ---- a research run ----

export interface ResearchPayload {
  run: number; subject: string; body: string; mode: 'topic' | 'link';
  links: string[];                                   // named in the request, canonical
  have: { url: string; item_id: number; title: string; text: string }[]; // pages memex already holds (H45)
  known: { id: number; title: string; text: string }[]; // related items already in memex (D51)
  caps: { refs: number; chars: number };
  searchModel: string; textModel: string;
  instruction: { name: string; version: number; text: string };
  linkInstruction: { name: string; version: number; text: string };
  pickInstruction?: { name: string; version: number; text: string };
  languages?: string[];  // M38: requester's language list (first = preferred); empty/absent → ["en"]
}

/**
 * Extract candidate HTTP(S) link targets from Markdown inline links `[label](url)` and
 * `<https://...>` autolinks. Returns [] for non-markdown content; never extracts bare URLs,
 * escaped `\[...]` links, images `![...]`, or links inside code spans/fences (D51).
 */
export function extractMarkdownLinks(page: Pick<FetchedPage, 'url' | 'final_url' | 'text' | 'content_type'>): string[] {
  if (!page.content_type || !/^text\/markdown\b/i.test(page.content_type)) return [];
  const s = page.text;
  const base = page.final_url || page.url;
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const t = raw.trim();
    if (!t) return;
    try {
      const u = new URL(t, base);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      const c = canonicalUrl(u.toString());
      if (c && !seen.has(c)) { seen.add(c); out.push(c); }
    } catch { /* ignore malformed target */ }
  };

  let i = 0;
  let fence: string | null = null;
  let atLineStart = true;
  while (i < s.length) {
    if (atLineStart) {
      let j = i;
      while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
      const fm = s.slice(j).match(/^(`{3,}|~{3,})/);
      if (fm) {
        if (!fence) fence = fm[1][0].repeat(fm[1].length);
        else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
        const nl = s.indexOf('\n', j);
        i = nl === -1 ? s.length : nl + 1;
        atLineStart = true;
        continue;
      }
    }
    if (fence) {
      const nl = s.indexOf('\n', i);
      i = nl === -1 ? s.length : nl + 1;
      atLineStart = true;
      continue;
    }
    const ch = s[i];
    if (ch === '\n') { atLineStart = true; i++; continue; }
    atLineStart = false;
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') {
      let n = 0;
      while (i + n < s.length && s[i + n] === '`') n++;
      const close = s.indexOf('`'.repeat(n), i + n);
      i = close === -1 ? i + n : close + n;
      continue;
    }
    if (ch === '!' && s[i + 1] === '[') { i += 2; continue; }
    if (ch === '[') {
      // scan balanced [...] label
      let j = i + 1;
      let depth = 1;
      while (j < s.length && depth > 0) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === '[') depth++;
        else if (s[j] === ']') depth--;
        j++;
      }
      if (depth === 0 && s[j] === '(') {
        let k = j + 1;
        while (k < s.length && (s[k] === ' ' || s[k] === '\t' || s[k] === '\n')) k++;
        let target = '';
        if (s[k] === '<') {
          const end = s.indexOf('>', k + 1);
          if (end !== -1) {
            target = s.slice(k + 1, end);
            const close = s.indexOf(')', end + 1);
            if (close !== -1) { add(target); i = close + 1; continue; }
          }
        } else {
          let pdepth = 0;
          const start = k;
          while (k < s.length) {
            const c = s[k];
            if (c === '\\') { k += 2; continue; }
            if (c === '(') { pdepth++; k++; continue; }
            if (c === ')') { if (pdepth === 0) break; pdepth--; k++; continue; }
            if (c === ' ' || c === '\t' || c === '\n') break;
            k++;
          }
          target = s.slice(start, k);
          // advance past optional title to closing ')'
          while (k < s.length && s[k] !== ')') {
            if (s[k] === '\\') { k += 2; continue; }
            if (s[k] === '"' || s[k] === "'") {
              const q = s[k++];
              while (k < s.length && s[k] !== q) k += s[k] === '\\' ? 2 : 1;
            }
            k++;
          }
          if (s[k] === ')') { add(target); i = k + 1; continue; }
        }
      }
      i++;
      continue;
    }
    if (ch === '<') {
      const m = s.slice(i).match(/^<(https?:\/\/[^\s<>]+)>/i);
      if (m) { add(m[1]); i += m[0].length; continue; }
    }
    i++;
  }
  return out;
}

function parsePickedUrls(text: string): string[] {
  const tryParse = (s: string) => {
    const d = JSON.parse(s);
    return Array.isArray(d?.urls) ? d.urls.filter((x: unknown): x is string => typeof x === 'string') : [];
  };
  const trimmed = text.trim();
  try { return tryParse(trimmed); } catch { /* fall through */ }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { return tryParse(trimmed.slice(start, end + 1)); } catch { /* ignore */ }
  }
  return [];
}

/** A page that says nothing: a JS loader, a sign-in wall, or almost no text. */
export function thinPage(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length < 40) return true;
  return t.length < 1500 && /^(loading|please (enable|wait)|sign in|log in|you need to enable javascript|just a moment)/i.test(t);
}

function langHeader(languages: string[] | undefined): string {
  const eff = effectiveLanguages(languages ?? []);
  return `Report language: ${eff[0]}\nReader's languages: ${eff.join(', ')}\n`;
}

/** M43, D68: one planner call on an item triage could not place; the answer goes back as text, the core checks it. */
export async function runDecide(d: ResearchDoors, p: { text: string; cut: boolean; kind: string; model: string; instruction: { name: string; version: number; text: string } }) {
  if (typeof p?.text !== 'string' || !p.instruction?.text) throw new Error('decide needs a text and an instruction');
  const r = await d.chat(p.model, p.instruction.text, `<item kind="${String(p.kind).replace(/[^a-z]/g, '')}">\n${p.text}\n</item>`);
  return {
    result: { text: r.text, model: r.model },
    usage: [{ purpose: 'research-decide', model: r.model, cost: r.cost, inputChars: p.text.length, cut: p.cut, messageId: r.messageId, instruction: `${p.instruction.name}@${p.instruction.version}` }] as UsageOut[],
  };
}

export async function runResearch(d: ResearchDoors, p: ResearchPayload | RealPayload): Promise<{ result: any; usage: UsageOut[] }> {
  if ('depth' in p && p.depth) return runRealResearch(d, p as RealPayload);   // M42: every new run
  return runLegacyResearch(d, p as ResearchPayload);
}

/** The run before M42 (one search, a fixed template): kept for payloads queued before the upgrade. */
async function runLegacyResearch(d: ResearchDoors, p: ResearchPayload) {
  const usage: UsageOut[] = [];
  const pages: FetchedPage[] = [];
  const notes: string[] = [];
  const failed: { url: string; reason: string }[] = [];  // named pages we could not open (parf: these are failed)
  const addCapNote = () => { const msg = `reference cap ${p.caps.refs} reached`; if (!notes.includes(msg)) notes.push(msg); };
  const tryFetch = async (url: string) => {
    const ok = addressAllowed(url);
    if (!ok.ok) { notes.push(`not fetched (${ok.reason}): ${url}`); return null; }
    try {
      const r = await d.fetch(ok.url, { format: 'markdown' });
      usage.push({ purpose: 'fetch', model: 'fetch', cost: 0, messageId: r.messageId });
      if (r.page.status >= 200 && r.page.status < 300 && r.page.text) return r.page;
      failed.push({ url, reason: `HTTP ${r.page.status}` });
    } catch (e) { failed.push({ url, reason: String((e as Error).message ?? e).slice(0, 120) || 'fetch error' }); }
    return null;
  };
  const personalRefs = p.known
    .filter(k => k.text && k.text.trim())
    .map(k => ({ url: `memex:item/${k.id}`, title: k.title, text: k.text }));

  const searchInstrId = `${p.instruction.name}@${p.instruction.version}`;
  const writeInstrId = `${p.linkInstruction.name}@${p.linkInstruction.version}`;
  const writeReport = async (refs: { url: string; title: string; text: string; picked_from?: string }[]) => {
    const allRefs = [...refs];
    for (const pr of personalRefs) if (!allRefs.some(r => r.url === pr.url)) allRefs.push(pr);
    const per = Math.floor(p.caps.chars / allRefs.length);
    const material = allRefs.map((r, i) => `[${i + 1}] ${r.title || r.url}\n${r.url}\n<page>\n${r.text.slice(0, per)}\n</page>`).join('\n\n');
    const c = cut(`${langHeader(p.languages)}Request: ${p.subject}\n${p.body ? `\n${p.body}\n` : ''}\nReferences:\n\n${material}`, p.caps.chars + 2000);
    const r = await d.chat(p.textModel, p.linkInstruction.text, c.text);
    usage.push({ purpose: 'research-link', model: r.model, cost: r.cost, inputChars: c.text.length, cut: c.cut, messageId: r.messageId, instruction: writeInstrId });
    return { text: r.text, citations: allRefs.map(x => ({ url: x.url, title: x.title, ...(x.picked_from ? { picked_from: x.picked_from } : {}) })) };
  };

  const topic = async (extraNotes: string[] = []) => {
    // Search call gets ONLY the request — never private memex titles or text (H39, D51)
    const c = cut(`${langHeader(p.languages)}Request: ${p.subject}\n\n${p.body}`.trim(), p.caps.chars);
    const r = await d.chat(p.searchModel, p.instruction.text, c.text);
    usage.push({ purpose: 'research', model: r.model, cost: r.cost, inputChars: c.text.length, cut: c.cut, messageId: r.messageId, instruction: searchInstrId });
    const cites = r.citations.slice(0, 20);
    const refs: { url: string; title: string; text: string }[] = [];
    let fetched = 0;
    for (const cit of cites) {
      if (fetched >= p.caps.refs) { addCapNote(); break; }
      const held = p.have.find(h => h.url === cit.url);
      if (held) { if (!thinPage(held.text)) refs.push({ url: held.url, title: held.title, text: held.text }); continue; }
      const pg = await tryFetch(cit.url);
      if (pg) {
        const titled = { ...pg, title: pg.title || cit.title };
        pages.push(titled);
        refs.push({ url: titled.final_url || cit.url, title: titled.title, text: titled.text });
        fetched++;
      }
    }
    notes.push(...extraNotes);
    if (!refs.length && !personalRefs.length) {
      return { result: { mode: 'topic' as const, report: r.text, citations: cites, pages, notes, failed, capped: notes.some(n => n.includes('cap')), instructions: { search: searchInstrId, write: searchInstrId } }, usage };
    }
    // Writer call on textModel (cannot fetch) combines fetched pages with personal memex items (D51)
    const written = await writeReport(refs);
    return { result: { mode: 'topic' as const, report: written.text, citations: written.citations, pages, notes, failed, capped: notes.some(n => n.includes('cap')), instructions: { search: searchInstrId, write: writeInstrId } }, usage };
  };

  if (p.mode === 'topic') return topic();

  // link mode: study the named pages, optionally pick candidate links from fetched public pages,
  // then write a report citing web references and personal memex items (H46, D51)
  const refs: { url: string; title: string; text: string; picked_from?: string }[] = [];
  const seenUrls = new Set<string>();
  for (const h of p.have) {
    seenUrls.add(h.url);
    if (!thinPage(h.text)) refs.push({ url: h.url, title: h.title, text: h.text });
  }
  for (const url of p.links) {
    seenUrls.add(url);
    if (refs.some(r => r.url === url)) continue;
    if (refs.length >= p.caps.refs) { addCapNote(); break; }
    const pg = await tryFetch(url);
    if (pg && thinPage(pg.text)) { failed.push({ url, reason: 'no readable content (a loader or sign-in page)' }); continue; }
    if (pg) {
      pages.push(pg);
      const canonFinal = canonicalUrl(pg.final_url || url);
      if (canonFinal) seenUrls.add(canonFinal);
      refs.push({ url: pg.final_url || url, title: pg.title, text: pg.text });
    }
  }
  // nothing readable behind the links: the request's own words are enough to research (parf: "even the title alone")
  if (!refs.length) return topic(['the named pages could not be read; researched the subject instead']);

  // Candidate link picking (D51): only from newly fetched public pages; NO have or personal items
  const candidates: string[] = [];
  const candSource = new Map<string, string>();
  let pickInstrId: string | undefined;
  for (const pg of pages) {
    const srcUrl = canonicalUrl(pg.final_url || pg.url) ?? (pg.final_url || pg.url);
    for (const u of extractMarkdownLinks(pg)) {
      if (seenUrls.has(u) || candSource.has(u)) continue;
      candSource.set(u, srcUrl);
      candidates.push(u);
      if (candidates.length >= 50) break;
    }
    if (candidates.length >= 50) break;
  }
  if (candidates.length > 0 && pages.length > 0) {
    const remaining = p.caps.refs - refs.length;
    if (remaining <= 0) {
      addCapNote();
    } else {
      const pickInstr = p.pickInstruction ?? RESEARCH_PICK;
      pickInstrId = `${pickInstr.name}@${pickInstr.version}`;
      const perPage = Math.floor(p.caps.chars / pages.length);
      const publicMaterial = pages.map((pg, i) => `[${i + 1}] ${pg.title || pg.url}\n${pg.final_url || pg.url}\n<page>\n${pg.text.slice(0, perPage)}\n</page>`).join('\n\n');
      const candList = candidates.map((u, i) => `${i + 1}. ${u}`).join('\n');
      const pc = cut(`Request: ${p.subject}\n${p.body ? `\n${p.body}\n` : ''}\nMaximum links to pick: ${remaining}\n\nCandidate links:\n${candList}\n\nFetched pages:\n\n${publicMaterial}`, p.caps.chars + 2000);
      const pr = await d.chat(p.textModel, pickInstr.text, pc.text);
      usage.push({ purpose: 'research-pick', model: pr.model, cost: pr.cost, inputChars: pc.text.length, cut: pc.cut, messageId: pr.messageId, instruction: pickInstrId });
      for (const u of parsePickedUrls(pr.text)) {
        const pickedFrom = candSource.get(u);
        if (!pickedFrom || seenUrls.has(u)) continue;
        if (refs.length >= p.caps.refs) { addCapNote(); break; }
        seenUrls.add(u);
        const pg = await tryFetch(u);
        if (pg && thinPage(pg.text)) { failed.push({ url: u, reason: 'no readable content (a loader or sign-in page)' }); continue; }
        if (pg) {
          pages.push(pg);
          const canonFinal = canonicalUrl(pg.final_url || u);
          if (canonFinal) seenUrls.add(canonFinal);
          refs.push({ url: pg.final_url || u, title: pg.title, text: pg.text, picked_from: pickedFrom });
        }
      }
    }
  }

  const written = await writeReport(refs);
  return { result: { mode: 'link', report: written.text, citations: written.citations, pages, notes, failed, capped: notes.some(n => n.includes('cap')), instructions: { ...(pickInstrId ? { pick: pickInstrId } : {}), write: writeInstrId } }, usage };
}

// ---- M42: a real research run (D64): plan, rounds of searches, a gap check, a writer shaped by the question ----

type Instr = { name: string; version: number; text: string };

export interface RealPayload {
  run: number; subject: string; body: string; mode: 'topic' | 'link'; depth: Depth;
  cfg: DepthSettings;
  /** what this job may still spend: the depth's ceiling minus what earlier attempts of the job spent */
  budgetUsd: number;
  /** a wall-clock budget: no new round starts after it (the lease is longer) */
  timeBudgetMs: number;
  links: string[];
  have: { url: string; item_id: number; title: string; text: string }[];   // memex's own pages: the writer only
  known: { id: number; title: string; text: string }[];                   // memex items about the question: the writer only
  languages?: string[];
  instructions: { plan: Instr; search: Instr; gap: Instr; write: Instr; pick?: Instr; subject?: Instr };
  /** M53: a child of a forked request (one of the things its name meant): never checked for a fork again */
  child?: boolean;
  /** M46: optional cheap-model extraction for fetched public pages, counted inside budgetUsd & writeReserveUsd */
  extract?: { model: string; instruction: Instr; minLineRatio?: number; minParagraphRatio?: number; estimateUsd?: number };
}


const iid = (i: Instr) => `${i.name}@${i.version}`;

/**
 * One real research run, every call in this job. The plan, gap and search calls see only the request and newly fetched
 * public pages, never memex's own text (H39, D51); the writer sees all. Each optional call is made only while what is
 * left covers it and the writer's reserve; the writer is bounded by its input cap and max_tokens.
 */
export async function runRealResearch(d: ResearchDoors, p: RealPayload, now: () => number = Date.now) {
  const t0 = now();
  const usage: UsageOut[] = [];
  const notes: string[] = [];
  const failed: { url: string; reason: string }[] = [];
  const pages: FetchedPage[] = [];
  const c = p.cfg;
  let spent = 0;
  let searchCost = c.searchUsd;
  let extractCost = p.extract?.estimateUsd ?? 0.003;
  const fits = (next: number) => spent + next + c.writeReserveUsd <= p.budgetUsd + 1e-9;
  const late = () => now() - t0 > p.timeBudgetMs;
  const call = async (purpose: string, model: string, instr: Instr, text: string, maxTokens?: number, timeoutMs = 240_000) => {
    const r = await d.chat(model, instr.text, text, timeoutMs, maxTokens);
    spent += r.cost;
    usage.push({ purpose, model: r.model, cost: r.cost, inputChars: text.length, cut: false, messageId: r.messageId, instruction: `${instr.name}@${instr.version}` });
    return r;
  };
  try {
    const qTerms = terms(`${p.subject} ${p.body}`.replace(/https?:\/\/\S+/g, ' '));
    type Ref = { url: string; title: string; text: string; memex?: true; picked_from?: string; read_at?: string | null; item_id?: number };
    const refs: Ref[] = [];
    const seen = new Set<string>();
    const fetchRef = async (url: string, title: string, pickedFrom?: string): Promise<boolean> => {
      const ok = addressAllowed(url);
      if (!ok.ok) { notes.push(`not fetched (${ok.reason}): ${url}`); return false; }
      try {
        const r = await d.fetch(ok.url, { format: 'markdown' });
        usage.push({ purpose: 'fetch', model: 'fetch', cost: 0, messageId: r.messageId });
        const pg = r.page;
        if (pg.status < 200 || pg.status >= 300 || !pg.text) { failed.push({ url, reason: `HTTP ${pg.status}` }); return false; }
        const step1 = await extractStep1(pg.text, pg.final_url || url, { contentType: pg.content_type, fetchMain: pg.main === true });
        let clean = step1.markdown;
        if (thinPage(clean)) { failed.push({ url, reason: 'no readable content (a loader or sign-in page)' }); return false; }
        if (p.extract && !late() && fits(extractCost)) {
          try {
            const ex = await extractMain(pg.text, pg.final_url || url, {
              contentType: pg.content_type,
              fetchMain: pg.main === true,
              minLineRatio: p.extract.minLineRatio,
              minParagraphRatio: p.extract.minParagraphRatio,
              instruction: p.extract.instruction,
              callModel: async req => {
                const cr = await call('extract', p.extract!.model, p.extract!.instruction, req.user, req.maxTokens, 180_000);
                extractCost = Math.max(extractCost, cr.cost);
                return { text: cr.text, model: cr.model, finish: cr.finish, outTokens: cr.outTokens };
              },
            });
            clean = ex.markdown;
          } catch { /* keep Step 1 text */ }
        }
        const final = canonicalUrl(pg.final_url || url) ?? (pg.final_url || url);
        seen.add(final);
        pages.push({ ...pg, title: pg.title || title });   // in memory only (the pick step); never sent back
        refs.push({ url: final, title: pg.title || title, text: clean, read_at: pg.fetched_at, ...(pickedFrom ? { picked_from: pickedFrom } : {}) });
        return true;
      } catch (e) { failed.push({ url, reason: String((e as Error).message ?? e).slice(0, 120) || 'fetch error' }); return false; }
    };

    // the request's own pages first: memex's copies (writer only), then the named public pages
    for (const h of p.have) { seen.add(h.url); if (!thinPage(h.text)) refs.push({ url: h.url, title: h.title, text: stripChrome(h.text), memex: true, item_id: h.item_id }); }
    for (const url of p.links) {
      if (seen.has(url)) continue;
      seen.add(url);
      if (refs.length >= c.refs) { notes.push(`reference cap ${c.refs} reached`); break; }
      await fetchRef(url, '');
    }
    let mode = p.mode;
    if (mode === 'link' && !refs.length && p.links.length) { mode = 'topic'; notes.push('the named pages could not be read; researched the subject instead'); }
    // the named pages' own links (D51): the plan model picks among exact markdown links of the fetched PUBLIC pages only
    let pickUsed = false;
    if (pages.length && refs.length < c.refs && p.instructions.pick && fits(0.01)) {
      const candSource = new Map<string, string>();
      for (const pg of pages) {
        const src = canonicalUrl(pg.final_url || pg.url) ?? (pg.final_url || pg.url);
        for (const u of extractMarkdownLinks(pg)) { if (!seen.has(u) && !candSource.has(u) && candSource.size < 50) candSource.set(u, src); }
      }
      if (candSource.size) {
        const room = Math.min(3, c.refs - refs.length);
        const per = Math.floor(6000 / pages.length);
        const material = pages.map((pg, i) => `[${i + 1}] ${pg.title || pg.url}\n${pg.final_url || pg.url}\n<page>\n${stripChrome(pg.text).slice(0, per)}\n</page>`).join('\n\n');
        const r = await call('research-pick', c.planModel, p.instructions.pick,
          `Request: ${p.subject}${p.body ? `\n\n${p.body}` : ''}\n\nMaximum links to pick: ${room}\n\nCandidate links:\n${[...candSource.keys()].map((u, i) => `${i + 1}. ${u}`).join('\n')}\n\nFetched pages:\n\n${material}`, 600);
        pickUsed = true;
        let n = 0;
        for (const u of parsePickedUrls(r.text)) {
          const from = candSource.get(u);
          if (!from || seen.has(u)) continue;
          if (n >= room || refs.length >= c.refs) { notes.push(`reference cap ${c.refs} reached`); break; }
          seen.add(u);
          if (await fetchRef(u, '', from)) n++;
        }
      }
    }
    const publicRefs = () => refs.filter(r => !r.memex);
    const excerpt = (rs: Ref[], n: number) => rs.map((r, i) => `[${i + 1}] ${r.title || r.url}\n${r.url}\n<page>\n${r.text.slice(0, n)}\n</page>`).join('\n\n');
    const request = `Request: ${p.subject}${p.body ? `\n\n${p.body}` : ''}`;

    // 1. the plan (public material only)
    let plan = checkPlan('', p.subject, c.queries);
    if (fits(0.01)) {
      const r = await call('research-plan', c.planModel, p.instructions.plan, `${request}${publicRefs().length ? `\n\nPages the request names:\n\n${excerpt(publicRefs(), 1500)}` : ''}`, 1200);
      plan = checkPlan(r.text, p.subject, c.queries);
      if (plan.fallback) notes.push('the plan was not usable; searched the request itself');
    }
    const searchNotes: { text: string; citations: { url: string; title: string }[] }[] = [];

    // M53 (D77): one subject per report. After the first searches and pages, one cheap check: does the request name
    // distinct things? Then the run stops before the writer and answers the candidates (the core forks or asks).
    let subjectChecked = false;
    const subjectCheck = async () => {
      if (subjectChecked || p.child || !p.instructions.subject || mode === 'link') return null;   // a link names one page
      subjectChecked = true;
      if (!fits(0.01) || late()) { notes.push('subject check skipped'); return null; }
      const seenUrls = new Set<string>([...publicRefs().map(r => r.url), ...searchNotes.flatMap(s => s.citations.map(ct => ct.url))]);
      const answers = searchNotes.map((s, i) => `(${i + 1}) ${s.text.slice(0, 1200)}\n${s.citations.slice(0, 8).map(ct => `- ${ct.title || ct.url}: ${ct.url}`).join('\n')}`).join('\n\n');
      const r = await call('research-subject', c.planModel, p.instructions.subject,
        `${request}\n\nSearch answers:\n\n${answers || '(none)'}${publicRefs().length ? `\n\nPages read:\n\n${excerpt(publicRefs(), 1200)}` : ''}`, 700);
      const s = checkSubject(r.text, seenUrls);
      if ('one' in s) return null;
      notes.push(`the request names ${s.candidates.length} different things`);
      return { result: { mode, depth: p.depth, fork: s, report: '', citations: [], pages: [], notes, failed, capped: false, spent_usd: Number(spent.toFixed(6)),
        instructions: { plan: iid(p.instructions.plan), search: iid(p.instructions.search), subject: iid(p.instructions.subject) } }, usage };
    };

    // 2. rounds: searches, sources chosen by code, pages read; between rounds the gap check
    let queries = plan.queries;
    const asked = new Set<string>();
    for (let round = 1; round <= c.rounds && queries.length; round++) {
      if (refs.length >= c.refs) { if (!notes.some(n => n.startsWith('reference cap'))) notes.push(`reference cap ${c.refs} reached`); break; }
      const cands: Candidate[] = [];
      for (const q of queries) {
        if (asked.has(q.toLowerCase())) continue;
        if (!fits(searchCost)) { notes.push(`round ${round}: a search was left out to stay within ${c.ceilingUsd} USD`); break; }
        if (late()) { notes.push(`round ${round}: stopped for time`); break; }
        asked.add(q.toLowerCase());
        const r = await call('research', c.searchModel, p.instructions.search, `Search: ${q}\nFor the request: ${p.subject}`, 800);
        searchCost = Math.max(searchCost, r.cost);
        searchNotes.push({ text: r.text, citations: r.citations });
        for (const ct of r.citations.slice(0, 20)) cands.push({ url: ct.url, title: ct.title, order: cands.length });
      }
      const room = c.refs - refs.length;
      const chosen = pickSources(cands, seen, qTerms, room);
      for (const s of chosen) {
        if (late()) break;
        await fetchRef(s.url, s.title);
      }
      if (round === 1) { const fork = await subjectCheck(); if (fork) return fork; }
      if (refs.length >= c.refs && pickSources(cands, seen, qTerms, 1).length && !notes.some(n => n.startsWith('reference cap'))) notes.push(`reference cap ${c.refs} reached`);
      if (round >= c.rounds || refs.length >= c.refs || late()) break;
      if (!fits(0.01 + searchCost)) { notes.push(`no gap check: the rest of ${c.ceilingUsd} USD is kept for the report`); break; }   // a gap check is worth it only when a search can follow
      const g = await call('research-gap', c.planModel, p.instructions.gap,
        `${request}\n\nSub-questions:\n${plan.questions.map(x => `- ${x}`).join('\n') || '- (none)'}\nNeeds:\n${plan.needs.map(x => `- ${x}`).join('\n') || '- (none)'}\nSearches made:\n${[...asked].map(x => `- ${x}`).join('\n')}\n\nReferences read:\n\n${excerpt(publicRefs(), 1500)}`, 600);
      queries = checkGap(g.text, 3).queries;
    }

    { const fork = await subjectCheck(); if (fork) return fork; }   // no round ran (the named pages filled the cap)

    // 3. the writer: every reference (web, memex's own pages, memex items about the question), each cut evenly
    for (const k of p.known) if (k.text.trim()) refs.push({ url: `memex:item/${k.id}`, title: k.title, text: k.text, memex: true, item_id: k.id });
    const instrIds = { plan: iid(p.instructions.plan), search: iid(p.instructions.search), gap: iid(p.instructions.gap), write: iid(p.instructions.write), ...(pickUsed && p.instructions.pick ? { pick: iid(p.instructions.pick) } : {}) };
    if (!refs.length) {
      const first = searchNotes.find(s => s.text.trim());
      if (!first) return { result: { mode, depth: p.depth, report: '', citations: [], pages: [], notes: [...notes, 'nothing was found'], failed, capped: false, spent_usd: spent }, usage };
      return { result: { mode, depth: p.depth, instructions: instrIds, report: first.text, citations: first.citations.map(c => ({ ...c, read_at: null, passages: [], item_id: null })), pages: [], notes: [...notes, 'no page could be read; the report is the search answer'], failed, capped: false, spent_usd: spent }, usage };
    }
    const per = Math.max(800, Math.min(c.refChars, Math.floor((c.refChars * c.refs) / refs.length)));
    const material = refs.map((r, i) => `[${i + 1}] ${r.memex ? '(memex) ' : ''}${r.title || r.url}\n${r.url}\n<page>\n${r.text.slice(0, per)}\n</page>`).join('\n\n');
    const planText = plan.fallback ? '' : `\n\nPlan:\nSub-questions:\n${plan.questions.map(x => `- ${x}`).join('\n')}\nOutline:\n${plan.outline.map(x => `- ${x}`).join('\n')}`;
    const w = await call('research-write', c.writeModel, p.instructions.write, `${langHeader(p.languages)}${request}${planText}\n\nReferences:\n\n${material}`, c.writeTokens, 600_000);   // a long answer of a strong model takes minutes
    if (w.finish === 'length') notes.push('the report reached its length limit');
    if (spent > p.budgetUsd) notes.push(`spent ${spent.toFixed(4)} USD, over the run's ${p.budgetUsd.toFixed(4)} USD`);
    // memex items the report does not cite are dropped, and the numbers follow (web references read stay listed)
    const kept = renumber(w.text, refs, r => Boolean(r.memex) && r.url.startsWith('memex:item/'));
    const capped = notes.some(n => n.includes('cap') || n.includes('left out') || n.includes('stopped for time'));
    return {
      result: {
        // a reference is its URL, title, read time and the passages the report rests on: no page is sent back or kept
        mode, depth: p.depth, report: kept.report, citations: kept.refs.map((r, i) => ({ url: r.url, title: r.title, read_at: r.read_at ?? null,
          // passages from what the writer read; none from memex's own text (it stays in the user's item)
          passages: r.memex ? [] : passagesFor(kept.report, i + 1, r.text.slice(0, per)), item_id: r.item_id ?? null, ...(r.picked_from ? { picked_from: r.picked_from } : {}) })), pages: [], notes, failed, capped,
        spent_usd: Number(spent.toFixed(6)), plan: plan.fallback ? null : { questions: plan.questions, outline: plan.outline },
        instructions: instrIds,
      },
      usage,
    };
  } catch (e) {
    // the calls made before a failure cost money: the error carries them, so the core records them
    throw Object.assign(e as Error, { usage });
  }
}
