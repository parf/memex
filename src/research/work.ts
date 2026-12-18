// AI Research Assistant, executor side (Research.md). Runs in #memex/triage and #memex/research,
// which hold no database: models through #ai, pages through #fetch. Never fetches an invented or
// altered address, and never exposes private memex text to any model whose output can cause a fetch
// (H39, D51).
import { addressAllowed } from '../connectors/fetchguard.js';
import { effectiveLanguages } from '../core/languages.js';
import { canonicalUrl } from '../core/url.js';
import { cut } from '../models/guard.js';
import { RESEARCH_PICK } from '../models/instructions.js';

export interface FetchedPage {
  url: string; final_url: string; status: number; title: string; text: string; fetched_at: string | null;
  etag: string | null; last_modified: string | null; content_type: string | null; not_modified?: boolean;
  /** what the site said it served, when content_type describes the text we hold instead (#fetch's text) */
  server_content_type?: string | null;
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

export async function runResearch(d: ResearchDoors, p: ResearchPayload) {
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
