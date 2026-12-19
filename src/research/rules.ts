// M42: the rules of a real research run, without I/O: depth and its settings, the deep words, the plan and gap answers
// checked, sources scored and chosen, page chrome stripped (code only, no model), memex items kept only when they are
// about the question, and citations renumbered after the unused ones are dropped. The steps: work.ts (executor side),
// steps.ts (core side).
import { canonicalUrl } from '../core/url.js';

export const DEPTHS = ['standard', 'deep'] as const;
export type Depth = (typeof DEPTHS)[number];
export const isDepth = (x: unknown): x is Depth => x === 'standard' || x === 'deep';

/** One depth's settings (D64): models, caps and the ceiling; recorded on the run's report. */
export interface DepthSettings {
  planModel: string; searchModel: string; writeModel: string;
  refs: number;          // references read, at most
  rounds: number;        // search rounds (the first, then gap rounds)
  queries: number;       // searches of the first round
  ceilingUsd: number;    // the run never spends more (reserved before it starts)
  refChars: number;      // characters of one reference the writer reads
  writeTokens: number;   // the writer's max_tokens
  writeReserveUsd: number; // kept back for the writer: no new round when the rest would not cover it
  searchUsd: number;     // what one search is counted at before the first is measured
}

/** The defaults (#ai prices, 2026-12-17: haiku-5.5 0.1/0.5, sonnet-5.5 2/10, opus-5.5 4/20 USD per M tokens); settings override. */
export const DEFAULT_DEPTHS: Record<Depth, DepthSettings> = {
  standard: { planModel: 'anthropic/claude-haiku-5.5', searchModel: 'perplexity/sonar', writeModel: 'anthropic/claude-sonnet-5.5',
    refs: 10, rounds: 2, queries: 4, ceilingUsd: 0.15, refChars: 3000, writeTokens: 4000, writeReserveUsd: 0.07, searchUsd: 0.008 },
  deep: { planModel: 'anthropic/claude-opus-5.5', searchModel: 'perplexity/sonar-pro', writeModel: 'anthropic/claude-opus-5.5',
    refs: 20, rounds: 3, queries: 6, ceilingUsd: 1.0, refChars: 4000, writeTokens: 8000, writeReserveUsd: 0.35, searchUsd: 0.025 },
};
/** A run's wall-clock budget: no new round after it (the research lease is longer). */
export const TIME_BUDGET_MS: Record<Depth, number> = { standard: 8 * 60_000, deep: 20 * 60_000 };

/** D74: default ceiling threshold above which deep research asks to confirm. */
export const DEFAULT_DEEP_CONFIRM_ABOVE_USD = 1;

/**
 * D74: deep research asks for confirmation only when its estimate exceeds `confirmAboveUsd`
 * (`deep_confirm_above_usd`, default $1). Setting 0 always asks.
 */
export function deepNeedsConfirm(ceilingUsd = DEFAULT_DEPTHS.deep.ceilingUsd, confirmAboveUsd = DEFAULT_DEEP_CONFIRM_ABOVE_USD): boolean {
  return confirmAboveUsd <= 0 || ceilingUsd > confirmAboveUsd;
}

/**
 * The depth of a request: only what the request recorded (ingest's deep words, API, CLI, bus, a confirmed estimate);
 * never read again from a title, so a fetched page titled "Deep research: …" cannot start a deep run unasked.
 */
export function depthOf(extra: Record<string, unknown>): Depth {
  const d = (extra as { research?: { depth?: unknown } }).research?.depth;
  return isDepth(d) ? d : 'standard';
}

// ---- the deep words: marker.ts (one regex for the marker and its deep form) ----
export { hasDeepMarker, stripDeep } from './marker.js';

// ---- the plan and the gap check: JSON answers, checked; a bad answer falls back, never fails the run ----

export interface Plan { questions: string[]; needs: string[]; outline: string[]; queries: string[] }

function json(text: string): any {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
const strs = (v: unknown, max: number, len = 300) => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
  .map(x => x.replace(/\s+/g, ' ').trim().slice(0, len)).filter((x, i, a) => a.indexOf(x) === i).slice(0, max);

/** The plan model's answer; a missing or broken one gives a plan of one search: the subject itself. */
export function checkPlan(text: string, subject: string, maxQueries: number): Plan & { fallback?: true } {
  const o = json(text);
  const queries = strs(o?.queries, maxQueries, 200);
  if (!queries.length) return { questions: [], needs: [], outline: [], queries: [subject.slice(0, 200)], fallback: true };
  return { questions: strs(o.questions, 7), needs: strs(o.needs, 7), outline: strs(o.outline, 10, 120), queries };
}

/** The gap check's answer: what is missing and the searches for it; a broken answer ends the rounds. */
export function checkGap(text: string, maxQueries: number): { missing: string[]; queries: string[] } {
  const o = json(text);
  return { missing: strs(o?.missing, 7), queries: strs(o?.queries, maxQueries, 200) };
}

// ---- sources: scored and chosen ----

const PRIMARY = [/\.gov(\.[a-z]{2})?$/, /\.edu(\.[a-z]{2})?$/, /\.ac\.[a-z]{2}$/, /(^|\.)europa\.eu$/, /(^|\.)who\.int$/, /(^|\.)un\.org$/,
  /(^|\.)wikipedia\.org$/, /(^|\.)arxiv\.org$/, /(^|\.)doi\.org$/, /(^|\.)nih\.gov$/, /(^|\.)ncbi\.nlm\.nih\.gov$/, /(^|\.)nature\.com$/,
  /(^|\.)science\.org$/, /(^|\.)acm\.org$/, /(^|\.)ieee\.org$/, /(^|\.)ietf\.org$/, /(^|\.)rfc-editor\.org$/, /(^|\.)w3\.org$/,
  /(^|\.)github\.com$/, /(^|\.)kernel\.org$/, /(^|\.)lwn\.net$/, /(^|\.)mozilla\.org$/, /(^|\.)python\.org$/];
const DOCS = [/^docs\./, /^developer\./, /^developers\./, /^learn\./, /^support\./, /^help\./];
const SHOPS = [/(^|\.)amazon\.[a-z.]+$/, /(^|\.)ebay\.[a-z.]+$/, /(^|\.)etsy\.com$/, /(^|\.)aliexpress\.[a-z.]+$/, /(^|\.)walmart\.com$/,
  /(^|\.)temu\.com$/, /(^|\.)chewy\.com$/, /(^|\.)petco\.com$/, /(^|\.)petsmart\.com$/];
const THIN = [/(^|\.)pinterest\.[a-z.]+$/, /(^|\.)quora\.com$/, /(^|\.)facebook\.com$/, /(^|\.)instagram\.com$/, /(^|\.)tiktok\.com$/, /(^|\.)x\.com$/, /(^|\.)twitter\.com$/];
const LISTICLE = /\b(top[-\s]?\d+|\d+[-\s](best|things|facts|reasons|ways|tips)|best[-\s][a-z]+[-\s](of|for|in)[-\s]\d{4}|you won'?t believe|must[-\s]know)\b/i;
const SHOP_PATH = /\/(shop|store|product|products|p|dp|buy|cart|deals?)\//i;

/**
 * How good a source looks, by code: primary and expert sources up (official, .gov/.edu, papers, encyclopedias, docs,
 * the subject's own site), shops, listicles, social posts and affiliate pages down. A tie keeps the search's order.
 */
export function scoreSource(url: string, title: string, subjectTerms: string[]): number {
  let host = '';
  let path = '';
  try { const u = new URL(url); host = u.hostname.toLowerCase().replace(/^www\./, ''); path = u.pathname + u.search; } catch { return -10; }
  let s = 0;
  if (PRIMARY.some(r => r.test(host))) s += 3;
  if (DOCS.some(r => r.test(host)) || /\/(docs?|documentation|reference|manual|spec|rfc)\b/i.test(path)) s += 2;
  // the subject's own site: a subject word is the domain's name ("orca" → orca.dev)
  const name = host.split('.').slice(-2, -1)[0] ?? '';
  if (name.length >= 3 && subjectTerms.some(t => t.length >= 3 && (name === t || name.startsWith(t) && name.length - t.length <= 3))) s += 3;
  if (SHOPS.some(r => r.test(host)) || SHOP_PATH.test(path)) s -= 4;
  if (THIN.some(r => r.test(host))) s -= 3;
  if (LISTICLE.test(title) || LISTICLE.test(path.replace(/[-_/]/g, ' '))) s -= 2;
  if (/[?&](tag|ref|affid|affiliate|utm_[a-z]+)=/i.test(path)) s -= 1;
  return s;
}

export interface Candidate { url: string; title: string; order: number }

/**
 * The sources to read: canonical and new, at most two per site, the best scored first (the search's order breaks ties),
 * never a score below the floor, at most `room`.
 */
export function pickSources(cands: Candidate[], seen: Set<string>, subjectTerms: string[], room: number, perSite = 2, floor = -3): Candidate[] {
  const out: Candidate[] = [];
  const sites = new Map<string, number>();
  for (const u of seen) { const h = hostOf(u); if (h) sites.set(h, (sites.get(h) ?? 0) + 1); }
  const scored = cands.map(c => ({ c, url: canonicalUrl(c.url), s: scoreSource(c.url, c.title, subjectTerms) }))
    .filter((x): x is { c: Candidate; url: string; s: number } => Boolean(x.url) && x.s >= floor)
    .sort((a, b) => b.s - a.s || a.c.order - b.c.order);
  const taken = new Set<string>();
  for (const x of scored) {
    if (out.length >= room) break;
    if (seen.has(x.url) || taken.has(x.url)) continue;
    const h = hostOf(x.url);
    if ((sites.get(h) ?? 0) >= perSite) continue;
    sites.set(h, (sites.get(h) ?? 0) + 1);
    taken.add(x.url);
    out.push({ ...x.c, url: x.url });
  }
  return out;
}
const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

/** The question's words that matter: for the subject's own site and for memex items' relevance. */
export function terms(text: string): string[] {
  const stop = new Set(['the', 'and', 'for', 'with', 'what', 'how', 'why', 'who', 'about', 'research', 'deep', 'this', 'that', 'from', 'are', 'does',
    'что', 'как', 'для', 'про', 'это', 'или']);
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(w => !stop.has(w)))].slice(0, 12);
}

/** How much of the question's words an item has (0 to 1): a memex item is a source only when it is about the question. */
export function coverage(qTerms: string[], text: string): number {
  if (!qTerms.length) return 0;
  const t = text.toLowerCase();
  return qTerms.filter(w => t.includes(w)).length / qTerms.length;
}

// ---- page chrome, stripped by code (shared with M46 extract.ts) ----
export { stripChrome } from '../connectors/extract.js';

// ---- citations ----

/** The reference numbers a report uses: [3], [3][4], [3, 4], [3-5]. */
export function usedRefs(report: string): Set<number> {
  const used = new Set<number>();
  for (const m of report.matchAll(/\[(\d+(?:\s*[-–,]\s*\d+)*)\]/g)) {
    for (const part of m[1].split(/\s*,\s*/)) {
      const r = /^(\d+)\s*[-–]\s*(\d+)$/.exec(part);
      if (r) { for (let i = Number(r[1]); i <= Math.min(Number(r[2]), Number(r[1]) + 50); i++) used.add(i); }
      else used.add(Number(part));
    }
  }
  return used;
}

/**
 * Drop the references a report does not cite, when `drop` says so (memex items: only when used), and renumber the
 * rest in the text, so every [n] still points at its source. Web references read but not cited stay listed.
 */
export function renumber<T>(report: string, refs: T[], drop: (r: T) => boolean): { report: string; refs: T[] } {
  const used = usedRefs(report);
  const keep: number[] = [];
  refs.forEach((r, i) => { if (used.has(i + 1) || !drop(r)) keep.push(i + 1); });
  const map = new Map(keep.map((old, i) => [old, i + 1]));
  const text = report.replace(/\[(\d+(?:\s*[-–,]\s*\d+)*)\]/g, (whole, inner: string) => {
    const nums: number[] = [];
    for (const part of inner.split(/\s*,\s*/)) {
      const r = /^(\d+)\s*[-–]\s*(\d+)$/.exec(part);
      if (r) { for (let i = Number(r[1]); i <= Math.min(Number(r[2]), Number(r[1]) + 50); i++) nums.push(i); }
      else nums.push(Number(part));
    }
    const mapped = nums.map(n => map.get(n)).filter((n): n is number => n !== undefined);
    return mapped.length ? mapped.map(n => `[${n}]`).join('') : (nums.every(n => n > refs.length) ? whole : '');
  });
  return { report: text, refs: keep.map(n => refs[n - 1]) };
}

// ---- a reference's passages (M42 part 2: a reference keeps only URL, title, read time and the passages quoted) ----

const sentencesOf = (t: string) => t.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-ZА-ЯЁ0-9"“(])/u).map(x => x.trim()).filter(Boolean);

/**
 * The passages of a reference the report rests on: for each report sentence citing [n], a phrase it quotes that the page
 * holds word for word, else the page sentence sharing most of its words (at least a third). At most `max`, each at most
 * `len` characters, in page order.
 */
export function passagesFor(report: string, n: number, page: string, max = 3, len = 400): string[] {
  const claims = sentencesOf(report.replace(/^#+.*$/gm, '')).filter(s => usedRefs(s).has(n)).map(s => s.replace(/\[\d+(?:\s*[-–,]\s*\d+)*\]/g, '').trim());
  if (!claims.length || !page.trim()) return [];
  const pageSents = sentencesOf(page).filter(s => s.length >= 30);
  const flat = page.replace(/\s+/g, ' ');
  const found: { at: number; text: string }[] = [];
  const add = (text: string) => {
    const t = text.length > len ? text.slice(0, len - 1).replace(/\s+\S*$/, '') + '…' : text;
    const at = flat.indexOf(text.slice(0, 40));
    if (!found.some(f => f.text === t)) found.push({ at: at < 0 ? Infinity : at, text: t });
  };
  for (const c of claims) {
    const quoted = [...c.matchAll(/["“«]([^"”»]{12,})["”»]/g)].map(m => m[1].trim()).find(q => flat.includes(q));
    if (quoted) { add(quoted); continue; }
    const words = terms(c);
    if (!words.length) continue;
    let best = { s: '', score: 0 };
    for (const ps of pageSents) {
      const score = coverage(words, ps);
      if (score > best.score) best = { s: ps, score };
    }
    if (best.score >= 1 / 3) add(best.s);
    if (found.length >= max) break;
  }
  return found.sort((a, b) => a.at - b.at).slice(0, max).map(f => f.text);
}

/**
 * Why a run that wrote its report stopped early ('capped'), in plain words from its notes; null when nothing limited it.
 * Not a failure and not the daily limit: the report is there (work.ts sets capped from these notes).
 */
export function stoppedEarly(notes: string | null | undefined): string | null {
  const n = String(notes ?? '');
  if (/reference cap \d+ reached/.test(n)) return 'Stopped at the reference limit';
  if (/stopped for time/.test(n)) return 'Stopped at the time limit';
  if (/left out to stay within|is kept for the report|over the run's/.test(n)) return 'Stopped at the cost ceiling';
  return null;
}

// ---- M53 (D77): one subject per report ----

/** One of the distinct things a request's name turned out to mean, with the page it was found at (art. 3). */
export interface SubjectCandidate { name: string; line: string; url: string | null }

/** 2–3 candidates: researched each; 4–5: the owner picks; more: the owner narrows the request. */
export const FORK_AUTO_MAX = 3;
export const FORK_ASK_MAX = 5;
/** at most this many candidates are kept from the answer (the owner is shown the first few of more) */
export const FORK_LIST_MAX = 12;
export const FORK_NARROW_SHOWN = 5;

/** Art. 3: a thing the AI named without a page the run saw is marked as the AI's own words. */
export const NO_PAGE = '(AI, no page cited)';

export function forkPlan(n: number): 'one' | 'auto' | 'ask' | 'narrow' {
  return n < 2 ? 'one' : n <= FORK_AUTO_MAX ? 'auto' : n <= FORK_ASK_MAX ? 'ask' : 'narrow';
}

/**
 * The subject check's answer, checked by code: one subject, or the name and the distinct things it names. A candidate's
 * url is kept only when it is one of the pages or search citations the run saw (a model may not make up a source);
 * a broken answer counts as one subject (the run goes on as before).
 */
export function checkSubject(text: string, seen: Set<string>): { one: true } | { name: string; candidates: SubjectCandidate[] } {
  const o = json(text);
  if (!o || o.one === true || !Array.isArray(o.candidates)) return { one: true };
  const out: SubjectCandidate[] = [];
  const names = new Set<string>();
  const canon = new Map([...seen].map(u => [canonicalUrl(u) ?? u, u]));   // a trailing slash or a tracking tag is the same page
  for (const c of o.candidates as unknown[]) {
    if (!c || typeof c !== 'object') continue;
    const x = c as { name?: unknown; line?: unknown; url?: unknown };
    const name = typeof x.name === 'string' ? x.name.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    if (!name || names.has(name.toLowerCase())) continue;
    names.add(name.toLowerCase());
    const line = typeof x.line === 'string' ? x.line.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    const url = typeof x.url === 'string' ? canon.get(canonicalUrl(x.url.trim()) ?? x.url.trim()) ?? null : null;
    out.push({ name, line, url });
    if (out.length >= FORK_LIST_MAX) break;
  }
  if (out.length < 2) return { one: true };
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.replace(/\s+/g, ' ').trim().slice(0, 120) : out[0].name;
  return { name, candidates: out };
}

/**
 * A heuristic over existing reports (M53's listing pass): the phrase that says the report mixes subjects, or null. It
 * only lists; the owner decides to split or archive (art. 7).
 */
const MIXED = [
  /\bnot (?:a single|one) (?:project|product|tool|thing|subject|company|library|repository)\b/i,
  /\b(?:two|three|several|multiple|different) (?:unrelated|distinct|separate|different) (?:projects|products|tools|repositories|repos|things|companies|libraries|meanings)\b/i,
  /\b(?:unrelated|distinct) (?:GitHub )?(?:projects|products|repositories|repos) (?:with|sharing|that share) (?:that|the same|this) name\b/i,
  /\bthe (?:name|term) is ambiguous\b/i,
  /\b(?:has|have) (?:several|multiple|two|different) meanings\b/i,
  /\bcould refer to (?:several|multiple|two|different)\b/i,
];
export function mixedPhrase(text: string): string | null {
  for (const re of MIXED) { const m = text.match(re); if (m) return m[0]; }
  return null;
}
