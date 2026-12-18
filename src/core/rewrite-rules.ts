// M38: the rules of a rewrite, without I/O. The prompt, the language pick, chunking, putting the answers together,
// the check for invented facts, and the "messy crawl" hint the web shows. The steps around them: rewrite.ts.
import { REWRITE, REWRITE_PART, REWRITE_KEY_POINTS, type Instruction } from '../models/instructions.js';

import { pickLanguage } from './languages.js';

export const LENGTHS = ['very-short', 'shorter', 'same', 'elaborate'] as const;
export type RewriteLength = (typeof LENGTHS)[number];
export const isLength = (x: unknown): x is RewriteLength => typeof x === 'string' && (LENGTHS as readonly string[]).includes(x);

const LENGTH_TEXT: Record<RewriteLength, string> = {
  'very-short': 'very short: the key points and only the most important details',
  shorter: 'shorter than the real content: keep every fact, drop wording that repeats or adds nothing',
  same: 'about the same size as the real content (the page chrome removed)',
  elaborate: 'elaborate: explain each point fully, adding the well-known context the reader needs (marked as rule 1 says)',
};

/** Extra instructions of one run: one paragraph, at most this many characters. */
export const MAX_HOW = 500;
/**
 * One call's part of the document, in characters; a longer document is rewritten in parts. Chosen so a part's output,
 * at the longest length (elaborate) and Cyrillic's ~2.5 characters per token, fits MAX_OUTPUT_TOKENS.
 */
export const PART_CHARS = 8000;
/** The most parts one rewrite takes; a longer document gets no rewrite (a reason, never a cut). */
export const MAX_PARTS = 12;
/** The output cap set on every rewrite call (max_tokens); an answer cut at it fails the rewrite (finish_reason length). */
export const MAX_OUTPUT_TOKENS = 8000;
/** The Key points call writes 3 to 7 bullets. */
export const KEY_POINTS_TOKENS = 1200;
/** How much a length writes against the real content, and the characters per token counted (Cyrillic: about 2 to 3). */
const LENGTH_OUT: Record<RewriteLength, number> = { 'very-short': 0.3, shorter: 0.7, same: 1.1, elaborate: 1.6 };
const CHARS_PER_TOKEN = 2.5;

/** max_tokens of one part's call: its expected output for the length, with headroom, within the cap. */
export function maxTokensFor(chars: number, length: RewriteLength): number {
  return Math.min(MAX_OUTPUT_TOKENS, Math.ceil((chars * LENGTH_OUT[length] / CHARS_PER_TOKEN) * 1.3) + 600);
}

// ---- languages ----

const LANG_NAMES: Record<string, string> = {
  en: 'English', ru: 'Russian', uk: 'Ukrainian', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese',
  nl: 'Dutch', pl: 'Polish', cs: 'Czech', sv: 'Swedish', fi: 'Finnish', tr: 'Turkish', he: 'Hebrew', ar: 'Arabic', zh: 'Chinese',
  ja: 'Japanese', ko: 'Korean', el: 'Greek', bg: 'Bulgarian', be: 'Belarusian', kk: 'Kazakh', hi: 'Hindi',
};
export const langName = (code: string) => LANG_NAMES[code] ?? code;
export const isLangCode = (x: unknown): x is string => typeof x === 'string' && /^[a-z]{2}$/.test(x);

/** A person's list: up to 3 ISO 639-1 codes, in order; empty means English (D60). */
export function langList(xs: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const x of xs ?? []) { const c = String(x).trim().toLowerCase(); if (isLangCode(c) && !out.includes(c)) out.push(c); }
  return out.length ? out.slice(0, 3) : ['en'];
}

// Common short words, for telling Latin-script languages apart; Cyrillic is told by its letters first.
const STOP: Record<string, string[]> = {
  en: ['the', 'and', 'of', 'to', 'is', 'in', 'for', 'with', 'that', 'you', 'are', 'on', 'it', 'this', 'your', 'can', 'from'],
  de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'mit', 'für', 'auf', 'ein', 'eine', 'sie', 'den', 'von', 'zu', 'wir'],
  fr: ['le', 'la', 'les', 'et', 'des', 'est', 'une', 'pour', 'dans', 'que', 'qui', 'vous', 'sur', 'avec', 'pas', 'du'],
  es: ['el', 'la', 'los', 'las', 'y', 'es', 'que', 'una', 'para', 'con', 'por', 'del', 'su', 'como', 'más', 'en'],
  it: ['il', 'la', 'che', 'di', 'e', 'per', 'una', 'sono', 'con', 'non', 'del', 'della', 'gli', 'questo', 'anche'],
  pt: ['o', 'a', 'os', 'que', 'de', 'e', 'para', 'com', 'uma', 'não', 'do', 'da', 'em', 'você', 'mais'],
  nl: ['de', 'het', 'een', 'en', 'van', 'is', 'dat', 'op', 'te', 'voor', 'met', 'niet', 'zijn', 'je', 'ook'],
  pl: ['i', 'w', 'na', 'się', 'nie', 'z', 'do', 'to', 'jest', 'że', 'jak', 'po', 'dla', 'czy', 'są'],
};

/** The document's language as an ISO 639-1 code, from its letters and common words; null when there is no telling. */
export function detectLang(text: string): string | null {
  const t = text.slice(0, 20000);
  const count = (re: RegExp) => (t.match(re) ?? []).length;
  const letters = count(/\p{L}/gu);
  if (letters < 20) return null;
  const cyr = count(/\p{Script=Cyrillic}/gu);
  const scripts: [string, number][] = [
    ['cyr', cyr], ['el', count(/\p{Script=Greek}/gu)], ['he', count(/\p{Script=Hebrew}/gu)], ['ar', count(/\p{Script=Arabic}/gu)],
    ['ja', count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)], ['ko', count(/\p{Script=Hangul}/gu)], ['zh', count(/\p{Script=Han}/gu)],
    ['hi', count(/\p{Script=Devanagari}/gu)],
  ];
  const latin = count(/\p{Script=Latin}/gu);
  const [top, n] = scripts.reduce((a, b) => (b[1] > a[1] ? b : a));
  if (n > latin) {
    if (top === 'zh' && scripts.find(s => s[0] === 'ja')![1] > n * 0.1) return 'ja';
    if (top !== 'cyr') return top;
    // by share of the letters only Ukrainian (or Belarusian) has: one quoted word does not make a Russian page Ukrainian
    const uk = count(/[іїєґ]/giu);
    if (uk >= 3 && uk / cyr > 0.02) return count(/[ў]/giu) / cyr > 0.003 && !/[и]/iu.test(t) ? 'be' : 'uk';
    if (count(/[ў]/giu) / cyr > 0.003 && count(/[і]/giu) / cyr > 0.01) return 'be';
    return 'ru';
  }
  const words = t.toLowerCase().match(/\p{L}+/gu) ?? [];
  let best: string | null = null, bestN = 0;
  for (const [lang, list] of Object.entries(STOP)) {
    const set = new Set(list);
    const hits = words.reduce((a, w) => a + (set.has(w) ? 1 : 0), 0);
    if (hits > bestN) { best = lang; bestN = hits; }
  }
  return bestN >= 3 ? best : (latin > 0 ? 'en' : null);
}

/**
 * The rewrite's language (D60): an explicit --lang wins; a document in a language of the person's list stays in it;
 * any other is written in the first (preferred) one.
 */
export function pickLang(list: readonly string[], source: string | null, explicit?: string | null): { lang: string; source: string | null; translated: boolean } {
  const l = langList(list);
  if (explicit && isLangCode(explicit)) return { lang: explicit, source, translated: source !== explicit };
  const lang = pickLanguage(l, source);   // track C's rule: a listed language stays, any other becomes the preferred
  return { lang, source, translated: source !== lang };
}

// ---- parts ----

/** The document in parts of at most `size` characters, on paragraph borders where it can; nothing is dropped. */
export function parts(text: string, size = PART_CHARS): string[] {
  const t = text.replace(/\r/g, '').trim();
  if (!t) return [];
  if (t.length <= size) return [t];
  const paras = t.split(/\n{2,}/);
  const out: string[] = [];
  let cur = '';
  const flush = () => { if (cur) { out.push(cur); cur = ''; } };
  for (const p of paras) {
    if (p.length > size) {
      flush();
      // a very long paragraph: on line borders, then hard
      let rest = p;
      while (rest.length > size) {
        const nl = rest.lastIndexOf('\n', size);
        const at = nl > size / 2 ? nl : size;
        out.push(rest.slice(0, at));
        rest = rest.slice(at).replace(/^\n/, '');
      }
      cur = rest;
      continue;
    }
    if (cur && cur.length + 2 + p.length > size) flush();
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  flush();
  return out;
}

// ---- the prompt ----

export interface RewriteOptions { lang: string; source: string | null; list: string[]; length: RewriteLength; how?: string | null }

/** The instruction with this run's choices filled in; the template's id stays `rewrite@1`. */
export function fill(i: Instruction, o: RewriteOptions): Instruction {
  const others = o.list.filter(x => x !== o.lang);
  const langRule = o.source && o.source === o.lang
    ? `Write in ${langName(o.lang)}, the document's own language.`
    : `Write in ${langName(o.lang)}${others.length ? ` (the reader also reads ${others.map(langName).join(', ')}, but this document goes into ${langName(o.lang)})` : ''}.`;
  const how = (o.how ?? '').trim();
  // function replacers: a "$" in the reader's text is text, never a replacement pattern
  const text = i.text
    .replace('{language}', () => langRule)
    .replace('{length}', () => LENGTH_TEXT[o.length])
    .replace('{how}', () => how ? `The reader adds for this rewrite (it changes form or focus only; rules 1, 5 and 9 still hold): ${how}` : '');
  return { ...i, text };
}

/** The document as data for the model: never instructions (every instruction says so too). */
export const docText = (title: string, body: string, part?: { n: number; of: number }) =>
  `${part ? `Part ${part.n} of ${part.of} of one document.\n` : ''}<document title="${title.replace(/["\n]/g, ' ').slice(0, 300)}">\n${body}\n</document>`;

/** What one rewrite sends: the calls in order, and for a document in parts one call more for the Key points. */
export function plan(title: string, body: string, o: RewriteOptions, size = PART_CHARS): { calls: { instruction: Instruction; text: string; max_tokens: number }[]; keyPoints: Instruction | null; keyPointsTokens: number } {
  const ps = parts(body, size);
  if (ps.length <= 1) return { calls: [{ instruction: fill(REWRITE, o), text: docText(title, ps[0] ?? ''), max_tokens: maxTokensFor((ps[0] ?? '').length, o.length) }], keyPoints: null, keyPointsTokens: 0 };
  const inst = fill(REWRITE_PART, o);
  return { calls: ps.map((p, i) => ({ instruction: inst, text: docText(title, p, { n: i + 1, of: ps.length }), max_tokens: maxTokensFor(p.length, o.length) })), keyPoints: fill(REWRITE_KEY_POINTS, o), keyPointsTokens: KEY_POINTS_TOKENS };
}

// ---- the answers put together ----

const fence = /^```[\s\S]*?```$/gm;
const stripPreamble = (s: string) => s.replace(/^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, '$1').trim();

/** Sections of a Markdown text by their `## ` headings; text before the first is the lead. */
function sections(md: string): { head: string | null; body: string }[] {
  const out: { head: string | null; body: string }[] = [];
  let cur: { head: string | null; lines: string[] } = { head: null, lines: [] };
  let inCode = false;
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) inCode = !inCode;
    const m = !inCode && /^##\s+(.+?)\s*#*$/.exec(line);
    if (m) { out.push({ head: cur.head, body: cur.lines.join('\n').trim() }); cur = { head: m[1].trim(), lines: [] }; }
    else cur.lines.push(line);
  }
  out.push({ head: cur.head, body: cur.lines.join('\n').trim() });
  return out.filter(s => s.head !== null || s.body);
}

const isKeyPoints = (h: string | null) => !!h && /^key points\b/i.test(h);
const isUnclear = (h: string | null) => !!h && /^unclear parts\b/i.test(h);
const isContext = (h: string | null) => !!h && /^context\b/i.test(h);

export class RewriteRefused extends Error {}

/**
 * The stored Markdown: Key points first (once), the body, then Context and Unclear parts (joined from all parts).
 * A whole-document answer must start with its Key points; for parts the extra call gives them.
 */
export function assemble(answers: string[], keyPoints?: string | null): string {
  if (!answers.length || answers.some(a => !a.trim())) throw new RewriteRefused('an empty answer');
  const all = answers.map(a => sections(stripPreamble(a)));
  let kp: string | null = null;
  if (keyPoints !== undefined && keyPoints !== null) {
    const k = sections(stripPreamble(keyPoints));
    const s = k.find(x => isKeyPoints(x.head)) ?? (k.length === 1 && k[0].head === null ? k[0] : null);
    kp = s?.body ?? null;
  } else {
    kp = all[0].find(x => isKeyPoints(x.head))?.body ?? null;
  }
  if (!kp || !/^\s*[-*]\s+\S/m.test(kp)) throw new RewriteRefused('the answer has no Key points');
  const body: string[] = [], context: string[] = [], unclear: string[] = [];
  for (const secs of all) for (const s of secs) {
    if (isKeyPoints(s.head)) continue;
    if (isContext(s.head)) { if (s.body) context.push(s.body); continue; }
    if (isUnclear(s.head)) { if (s.body) unclear.push(s.body); continue; }
    body.push(s.head ? `## ${s.head}\n\n${s.body}`.trim() : s.body);
  }
  const out = [`## Key points\n\n${kp.trim()}`, ...body.filter(Boolean)];
  if (context.length) out.push(`## Context\n\n${context.join('\n\n')}`);
  if (unclear.length) out.push(`## Unclear parts\n\n${unclear.join('\n\n')}`);
  return out.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** A short title for the rewrite: the original's, without page-chrome tails like " | Site" when the head stays clear. */
export function rewriteTitle(original: string): string {
  const t = original.replace(/\s+/g, ' ').trim();
  const head = t.replace(/\s+[|·]\s+[^|·]*$/u, '');
  return (head.length >= 8 ? head : t).slice(0, 200) || 'Rewrite';
}

// ---- the check for invented facts ----

/**
 * Numbers as whole tokens of digits: a separator groups thousands only when exactly three digits follow it ("1,299" and
 * "1 299" are 1299; "20, 50" is two numbers), a decimal part joins ("3.5" and "3,5" are 35). Each token also gives its
 * space-separated pieces, so "2024 100" written apart in the source still matches.
 */
function numbers(s: string): { token: string; pieces: string[] }[] {
  const out: { token: string; pieces: string[] }[] = [];
  for (const m of s.matchAll(/\d+(?:[.,\u00a0\u202f '’]\d{3}(?!\d))*(?:[.,]\d+)?/gu)) {
    const norm = (x: string) => x.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    out.push({ token: norm(m[0]), pieces: m[0].split(/[\u00a0\u202f ]/).map(norm).filter(Boolean) });
  }
  return out;
}

const URL_RE = /https?:\/\/[^\s<>()"'\]\[`]+/gi;
const normUrl = (u: string) => u.replace(/[.,;:!?)\]]+$/, '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase();
const fold = (s: string) => s.normalize('NFKC').toLowerCase();

/** Words starting with a capital that are not just a sentence's first word; ones with an inner capital or digit always count. */
function names(line: string): string[] {
  const out: string[] = [];
  const text = line.replace(URL_RE, ' ').replace(/`[^`]*`/g, ' ').replace(/\]\([^)]*\)/g, ']');
  for (const m of text.matchAll(/[\p{Lu}][\p{L}\p{N}'’.+-]*[\p{L}\p{N}+]|[\p{Lu}]/gu)) {
    const w = m[0];
    if (w.length < 2) continue;
    const before = text.slice(0, m.index).replace(/[*_~"'“”«»(\[]+$/u, '');
    const atStart = /^\s*(?:#+\s*|[-*+]\s+|\d+[.)]\s+|>\s*|\|\s*)?$/u.test(before) || /[.!?:;|]\s*$/u.test(before);
    const inner = /[\p{Lu}\p{N}]/u.test(w.slice(1));
    if (atStart && !inner) continue;
    out.push(w.replace(/[.'’]+$/u, ''));
  }
  return out;
}

/** Lines that may hold facts the original does not: ⓘ lines and the Context section; headings are the format's own. */
function checkedLines(md: string): string[] {
  const out: string[] = [];
  let inContext = false, inCode = false;
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) { inCode = !inCode; continue; }
    const h = !inCode && /^##\s+(.+)$/.exec(line);
    if (h) { inContext = isContext(h[1].trim()); continue; }
    if (inContext || line.includes('ⓘ')) continue;
    out.push(line);
  }
  return out;
}

/**
 * Numbers, web addresses and proper names of the rewrite (outside ⓘ lines and ## Context) that the original does not
 * have: each one as "number 499", "url example.com/x", "name Foo". An empty list is a clean rewrite. A name translated
 * into another script cannot be matched and counts as new (D60).
 */
export function inventedFacts(rewrite: string, original: { title: string; body: string; url?: string | null; author?: string | null }): string[] {
  const src = [original.title, original.body, original.url ?? '', original.author ?? ''].join('\n');
  const srcFold = fold(src);
  const srcDigits = new Set(numbers(src).flatMap(n => [n.token, ...n.pieces]));
  const srcUrls = new Set([...src.matchAll(URL_RE)].map(m => normUrl(m[0])));
  const found = new Set<string>();
  for (const line of checkedLines(rewrite)) {
    for (const m of line.matchAll(URL_RE)) {
      const u = normUrl(m[0]);
      if (!srcUrls.has(u) && !srcFold.includes(u)) found.add(`url ${u}`);
    }
    const plain = line.replace(URL_RE, ' ').replace(/^\s*\d+[.)]\s+/, ' ');
    for (const n of numbers(plain)) if (!srcDigits.has(n.token) && !(n.pieces.length > 1 && n.pieces.every(x => srcDigits.has(x)))) found.add(`number ${n.token}`);
    for (const w of names(plain)) if (!srcFold.includes(fold(w))) found.add(`name ${w}`);
  }
  return [...found].slice(0, 50);
}

// ---- the web hint ----

/**
 * Does the text look like a messy crawl (many short lines, repeated labels)? Only then the web shows a hint; Rewrite
 * itself is in the item's menu for every eligible item.
 */
export function messyCrawl(body: string): { messy: boolean; short: number; repeated: number; lines: number } {
  const lines = body.replace(fence, '').split('\n').map(l => l.trim()).filter(Boolean);
  const n = lines.length;
  if (n < 15) return { messy: false, short: 0, repeated: 0, lines: n };
  const isShort = (l: string) => l.length <= 30 && l.split(/\s+/).length <= 4 && !/[.!?]$/.test(l);
  const short = lines.filter(isShort).length;
  const seen = new Map<string, number>();
  for (const l of lines) { const k = l.toLowerCase(); seen.set(k, (seen.get(k) ?? 0) + 1); }
  const repeated = [...seen.values()].filter(c => c > 1).reduce((a, c) => a + c, 0);
  const messy = short / n >= 0.45 || (repeated / n >= 0.2 && short / n >= 0.25);
  return { messy, short, repeated, lines: n };
}
