// M46 / D69: extract the main content of a fetched page as clean Markdown.
// One module shared by saved links (mmx link, chat link, add page, capture), refetch, pages repair,
// and research's writer.
//   Step 1 (free): #fetch's main-content output when present (main: true), else readability-style
//                  HTML main-block pick + shared M38/M42 chrome/junk stripping.
//   Step 2 (paid): one cheap model call (extract@1) checked in code: nearly every output line must
//                  appear in the input text, and a clear article block must keep most of its words.
//                  Cut or refused answers keep Step 1 with no paid retry.
import { sha256 } from '../access/access.js';
import type { StepSpec } from '../enrichment/worker.js';
import { EXTRACT, id as instrId, type Instruction } from '../models/instructions.js';
import { mayCallModel } from '../models/guard.js';
import { isIndexable } from '../core/model.js';
import type { Store } from '../storage/db.js';
import { cleanMarkdown, decodeEntities, htmlToMarkdown, markdownInHtml, pageText, tidy } from './pagetext.js';

// ---- Shared chrome / junk stripping (M38 + M42 folded into one place) ----

const CHROME_LINE = /^(home|menu|search|log ?in|sign ?in|sign ?up|register|subscribe|newsletter|share|tweet|pin it|print|email|close|skip to (main )?content|accept( all)?( cookies)?|reject( all)?( cookies)?|cookie (settings|policy|preferences)|manage cookies|privacy( policy)?|terms( of (use|service))?|contact( us)?|about( us)?|advertis(e|ement)|sponsored|follow us|read more|load more|show more|see more|back to top|next|previous|prev|related( posts| articles| stories)?|recommended|comments|leave a (reply|comment)|all rights reserved.*|©.*|copyright.*)$/i;

const BOILERPLATE_HEADING = /^(related(\s+(posts|articles|stories|reading|content|links))?|recommended(\s+(for you|reading|posts|articles))?|more\s+(from|stories|articles|posts|on\s+this\s+topic)|comments?|leave\s+a\s+(reply|comment)|share\s+this(\s+(post|article|page))?|popular(\s+(posts|articles))?|trending(\s+now)?|newsletter|subscribe|you\s+may\s+also\s+like|read\s+next|most\s+read)$/i;

const BOILERPLATE_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary', 'search']);
const BOILERPLATE_ATTR = /(?:^|[\s_-])(nav|navbar|navigation|menu|sidebar|side-bar|footer|site-footer|header|site-header|cookie|consent|gdpr|banner|related|recommended|share|social|comments?|comment-list|newsletter|subscribe|breadcrumb|breadcrumbs|promo|advert|advertisement|ad-slot|ad-container|popup|modal|toc-sidebar)(?:$|[\s_-])/i;
const KEEP_MAIN_TAGS = new Set(['html', 'body', 'main', 'article']);
const HTML_SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'head', 'nav', 'footer', 'header', 'aside', 'form', 'button', 'select', 'canvas', 'object']);

const FENCE_RE = /^\s*(```|~~~)/;

/**
 * Strip page chrome and junk lines (M38 + M42 unified): menu, login, cookie, share and CTA lines,
 * short lines repeated across the page (menus shown twice), and trailing boilerplate sections
 * ("Related posts", "Comments", "Recommended", etc.). Code fences, table rows, prices/units, and
 * sentence-punctuated lines are preserved.
 */
export function stripChrome(text: string): string {
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  const count = new Map<string, number>();
  let inFence = false;
  for (const l of rawLines) {
    if (FENCE_RE.test(l)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const k = l.trim().toLowerCase();
    if (k) count.set(k, (count.get(k) ?? 0) + 1);
  }
  const content = (l: string) =>
    /\|/.test(l) ||
    /[.!?:;]$/.test(l) ||
    (/\d/.test(l) && /[$€£¥%]|\b(usd|eur|kg|mb|gb|ms|km)\b|\d[.,]\d/i.test(l));

  const out: string[] = [];
  inFence = false;
  let skipHeadingLevel = 0;

  for (const raw of rawLines) {
    if (FENCE_RE.test(raw)) {
      if (skipHeadingLevel === 0) out.push(raw.replace(/\s+$/, ''));
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      if (skipHeadingLevel === 0) out.push(raw.replace(/\s+$/, ''));
      continue;
    }
    const l = raw.trim();
    if (!l) {
      if (skipHeadingLevel === 0 && out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    // Check Markdown heading for boilerplate sections (e.g. "## Related posts", "### Comments")
    const hm = /^(#{1,6})\s+(.+)$/.exec(l);
    if (hm) {
      const level = hm[1].length;
      const headingText = hm[2].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim();
      if (BOILERPLATE_HEADING.test(headingText)) {
        skipHeadingLevel = level;
        continue;
      }
      if (skipHeadingLevel > 0 && level <= skipHeadingLevel) {
        skipHeadingLevel = 0;
      }
    }
    if (skipHeadingLevel > 0) continue;

    const bare = l.replace(/^[#>*\-+\s]+/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim();
    if (CHROME_LINE.test(bare)) continue;
    const short = bare.split(/\s+/).length <= 4 && bare.length <= 40;
    if (short && !content(bare) && (count.get(l.toLowerCase()) ?? 0) >= 2) continue;
    out.push(raw.replace(/\s+$/, ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---- Step 1 (free): Readability-style HTML main-block pick + chrome stripping ----

function isBoilerplateElement(e: HTMLRewriterTypes.Element): boolean {
  const tag = e.tagName.toLowerCase();
  if (HTML_SKIP_TAGS.has(tag)) return true;
  if (KEEP_MAIN_TAGS.has(tag)) return false;
  const role = (e.getAttribute('role') ?? '').trim().toLowerCase();
  if (BOILERPLATE_ROLES.has(role)) return true;
  const id = e.getAttribute('id') ?? '';
  const cls = e.getAttribute('class') ?? '';
  if ((id && BOILERPLATE_ATTR.test(id)) || (cls && BOILERPLATE_ATTR.test(cls))) return true;
  return false;
}

/**
 * Strip boilerplate subtrees from HTML (and optionally keep only <article>/<main>/[role="main"]).
 * Returns cleaned HTML ready for htmlToMarkdown().
 */
async function filterHtml(html: string, onlyMain: boolean): Promise<{ html: string; foundMain: boolean }> {
  let foundMain = false;
  let mainDepth = 0;
  let skipDepth = 0;
  const chunks: string[] = [];

  const rw = new HTMLRewriter()
    .on('*', {
      element(e) {
        const tag = e.tagName.toLowerCase();
        const role = (e.getAttribute('role') ?? '').trim().toLowerCase();
        const isMain = tag === 'article' || tag === 'main' || role === 'main';
        if (isMain) foundMain = true;
        const canEnd = !e.selfClosing && e.canHaveContent;

        if (skipDepth > 0) {
          e.remove();
          return;
        }
        if (onlyMain) {
          if (mainDepth === 0) {
            if (isMain) {
              mainDepth++;
              if (canEnd) {
                try { e.onEndTag(() => { mainDepth = Math.max(0, mainDepth - 1); }); } catch {}
              }
            }
            return;
          }
          if (isBoilerplateElement(e)) {
            if (canEnd) {
              skipDepth++;
              try { e.onEndTag(() => { skipDepth = Math.max(0, skipDepth - 1); }); } catch { skipDepth = Math.max(0, skipDepth - 1); }
            }
            e.remove();
            return;
          }
          if (isMain && canEnd) {
            mainDepth++;
            try { e.onEndTag(() => { mainDepth = Math.max(0, mainDepth - 1); }); } catch {}
          }
          return;
        }
        if (isBoilerplateElement(e)) {
          if (canEnd) {
            skipDepth++;
            try { e.onEndTag(() => { skipDepth = Math.max(0, skipDepth - 1); }); } catch { skipDepth = Math.max(0, skipDepth - 1); }
          }
          e.remove();
        }
      },
    });

  if (!onlyMain) {
    const out = await rw.transform(new Response(html)).text();
    return { html: out, foundMain };
  }

  // Extract only the inner HTML of <main>/<article>/[role="main"] blocks
  let capturing = 0;
  let skipping = 0;
  const extractor = new HTMLRewriter()
    .on('*', {
      element(e) {
        const tag = e.tagName.toLowerCase();
        const role = (e.getAttribute('role') ?? '').trim().toLowerCase();
        const isMain = tag === 'article' || tag === 'main' || role === 'main';
        const canEnd = !e.selfClosing && e.canHaveContent;
        if (skipping > 0) return;
        if (capturing > 0 && isBoilerplateElement(e)) {
          if (canEnd) {
            skipping++;
            try { e.onEndTag(() => { skipping = Math.max(0, skipping - 1); }); } catch { skipping = Math.max(0, skipping - 1); }
          }
          return;
        }
        if (isMain) {
          foundMain = true;
          capturing++;
          if (canEnd) {
            try { e.onEndTag(() => { capturing = Math.max(0, capturing - 1); }); } catch { capturing = Math.max(0, capturing - 1); }
          }
          return;
        }
        if (capturing > 0) {
          const href = tag === 'a' ? e.getAttribute('href') : null;
          const attr = href ? ` href="${href.replace(/"/g, '&quot;')}"` : '';
          chunks.push(`<${tag}${attr}>`);
          if (canEnd) {
            try { e.onEndTag(() => { if (skipping === 0) chunks.push(`</${tag}>`); }); } catch {}
          }
        }
      },
      text(t) {
        if (capturing > 0 && skipping === 0 && t.text) chunks.push(t.text);
      },
    });
  await extractor.transform(new Response(html)).text();
  return { html: chunks.join(''), foundMain };
}

function isClearArticleText(md: string): boolean {
  const plain = md.replace(/```[\s\S]*?```/g, ' ').trim();
  if (plain.length < 300) return false;
  const paras = plain.split(/\n{2,}/).filter(p => p.trim().length >= 60 && /[.!?]/.test(p));
  return paras.length >= 2;
}

export interface ExtractStep1Result {
  markdown: string;
  title: string;
  rawText: string;
  input_hash: string;
  kept_ratio: number;
  clear_article: boolean;
  fetch_main: boolean;
}

/** Step 1 (free): #fetch's main-content output when present, else readability-style pick + stripChrome. */
export async function extractStep1(
  input: string,
  _url: string,
  opts: { contentType?: string | null; fetchMain?: boolean } = {},
): Promise<ExtractStep1Result> {
  const input_hash = sha256(input);
  const ct = (opts.contentType ?? '').toLowerCase();
  const looksHtml = /html/.test(ct) || (!ct && /^\s*(<!doctype html|<html[\s>])/i.test(input));

  if (opts.fetchMain) {
    const cleaned = stripChrome(cleanMarkdown(input));
    const md = cleaned || tidy(input);
    return {
      markdown: md,
      title: '',
      rawText: input,
      input_hash,
      kept_ratio: wordRatio(input, md),
      clear_article: isClearArticleText(md),
      fetch_main: true,
    };
  }

  if (looksHtml && !markdownInHtml(input)) {
    const fullConv = await htmlToMarkdown(input);
    const cleanedFull = await filterHtml(input, false);
    const cleanedFullMd = stripChrome((await htmlToMarkdown(cleanedFull.html)).text);

    let pickedMd = cleanedFullMd;
    let clearArticle = false;
    if (cleanedFull.foundMain) {
      const mainOnly = await filterHtml(input, true);
      const mainMd = stripChrome((await htmlToMarkdown(mainOnly.html)).text);
      if (mainMd.length >= 200 && (mainMd.length >= 400 || mainMd.length >= cleanedFullMd.length * 0.25)) {
        pickedMd = mainMd;
        clearArticle = true;
      }
    }
    const finalMd = pickedMd || stripChrome(fullConv.text) || fullConv.text;
    return {
      markdown: finalMd,
      title: fullConv.title,
      rawText: fullConv.text,
      input_hash,
      kept_ratio: wordRatio(fullConv.text, finalMd),
      clear_article: clearArticle || isClearArticleText(finalMd),
      fetch_main: false,
    };
  }

  const pt = await pageText(input, opts.contentType ?? null);
  const stripped = stripChrome(pt.text);
  const finalMd = stripped || pt.text;
  return {
    markdown: finalMd,
    title: pt.title,
    rawText: pt.text,
    input_hash,
    kept_ratio: wordRatio(pt.text, finalMd),
    clear_article: isClearArticleText(finalMd),
    fetch_main: false,
  };
}

// ---- Step 2 sizing and code verification ----

export const MAX_EXTRACT_TOKENS = 8000;
const MIN_EXTRACT_TOKENS = 512;
const CHARS_PER_TOKEN = 2.5;
export const EXTRACT_PART_CHARS = 10_000;
export const EXTRACT_MAX_PARTS = 12;

/** Size max_tokens from input length, bounded within [512, 8000]. */
export function extractMaxTokens(inputChars: number): number {
  return Math.max(MIN_EXTRACT_TOKENS, Math.min(MAX_EXTRACT_TOKENS, Math.ceil((inputChars / CHARS_PER_TOKEN) * 1.25) + 400));
}

/**
 * Split a long Step 1 document into parts of at most `maxChars` characters, preferring heading and
 * paragraph boundaries (keeping code fences intact) so each model call fits well within MAX_EXTRACT_TOKENS.
 */
export function splitExtractParts(markdown: string, maxChars = EXTRACT_PART_CHARS): string[] {
  const t = markdown.replace(/\r\n?/g, '\n').trim();
  if (!t) return [];
  if (t.length <= maxChars) return [t];

  // Group lines into atomic blocks: headings start a new block; code fences stay one block; blank lines separate blocks
  const blocks: string[] = [];
  let cur: string[] = [];
  let inFence = false;
  const flush = () => { if (cur.length) { blocks.push(cur.join('\n').trim()); cur = []; } };
  for (const line of t.split('\n')) {
    if (FENCE_RE.test(line)) {
      if (!inFence && cur.length) flush();
      cur.push(line);
      inFence = !inFence;
      if (!inFence) flush();
      continue;
    }
    if (inFence) { cur.push(line); continue; }
    if (!line.trim()) { flush(); continue; }
    if (/^#{1,6}\s+/.test(line.trim()) && cur.length) flush();
    cur.push(line);
  }
  flush();

  const out: string[] = [];
  let acc = '';
  const pushAcc = () => { if (acc) { out.push(acc); acc = ''; } };
  for (const b of blocks) {
    if (!b) continue;
    // Prefer starting a new part at a heading once the current part is past half the cap
    const isHeading = /^#{1,6}\s+/.test(b);
    if (acc && isHeading && acc.length >= maxChars * 0.5) pushAcc();
    const joined = acc ? `${acc}\n\n${b}` : b;
    if (joined.length <= maxChars) {
      acc = joined;
      continue;
    }
    if (acc) pushAcc();
    if (b.length <= maxChars) {
      acc = b;
      continue;
    }
    // Single oversized block: split on line breaks or character slices
    const lines = b.split('\n');
    let chunk = '';
    for (const l of lines) {
      const next = chunk ? `${chunk}\n${l}` : l;
      if (next.length <= maxChars) { chunk = next; continue; }
      if (chunk) { out.push(chunk); chunk = ''; }
      if (l.length <= maxChars) { chunk = l; continue; }
      for (let i = 0; i < l.length; i += maxChars) out.push(l.slice(i, i + maxChars));
    }
    if (chunk) acc = chunk;
  }
  pushAcc();
  return out;
}

function normForMatch(s: string): string {
  return decodeEntities(s)
    .normalize('NFKC')
    .replace(/\\([*_#[\]()!`>|.+\-~{}])/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/(?:www\.)?/gi, '')
    .replace(/[`*_~#>|]+/g, ' ')
    .replace(/^\s*(?:[-*+•▪▸→]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function wordsOf(s: string): string[] {
  return normForMatch(s).split(' ').filter(w => w.length >= 2);
}

function wordRatio(source: string, kept: string): number {
  const sw = wordsOf(source);
  if (!sw.length) return 1;
  const kw = wordsOf(kept);
  return Number(Math.min(1, kw.length / sw.length).toFixed(4));
}

const URL_RE = /https?:\/\/[^\s<>()"'\]\[`]+/gi;
const normUrl = (u: string) => u.replace(/[.,;:!?)\]]+$/, '').replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, '').toLowerCase();

export const MAX_UNMATCHED_SAMPLE = 5;
const MIN_ORDER_RATIO = 0.9;
const MIN_PARAGRAPH_WORDS = 8;
const MIN_PARAGRAPH_WORD_MATCH = 0.6;

/** Length of the longest non-decreasing subsequence (for checking block order). */
function longestNonDecreasing(nums: number[]): number {
  const tails: number[] = [];
  for (const x of nums) {
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tails[mid] <= x) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
}

/**
 * Paragraph coverage of Step 1's article: split into paragraphs (>= 8 words); a paragraph counts as
 * kept when >= 0.6 of its distinct words appear in the remaining word multiset of the output
 * (consuming one occurrence per matched word so a short repeated template cannot satisfy all
 * dropped paragraphs).
 */
function paragraphCoverage(step1Markdown: string, modelOutput: string): { kept: number; total: number; ratio: number } {
  const paras = step1Markdown
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map(p => wordsOf(p))
    .filter(ws => ws.length >= MIN_PARAGRAPH_WORDS);
  if (!paras.length) return { kept: 0, total: 0, ratio: 1 };
  const rem = new Map<string, number>();
  for (const w of wordsOf(modelOutput)) rem.set(w, (rem.get(w) ?? 0) + 1);
  let kept = 0;
  for (const ws of paras) {
    const distinct = [...new Set(ws)];
    const matched = distinct.filter(w => (rem.get(w) ?? 0) > 0);
    if (matched.length / distinct.length >= MIN_PARAGRAPH_WORD_MATCH) {
      kept++;
      for (const w of matched) rem.set(w, rem.get(w)! - 1);
    }
  }
  return { kept, total: paras.length, ratio: Number((kept / paras.length).toFixed(4)) };
}

/**
 * Strip spaces for glued-word matching EXCEPT spaces between two digits, so "120 026" on the page
 * never joins into "120026" while "PublishedDec 1, 2026" still matches "Published Dec 1, 2026".
 */
const compactSafe = (s: string) => s.replace(/(?<=\d) (?=\d)/g, '\u0000').replace(/ /g, '').replace(/\u0000/g, ' ');

/** Match a normalized string in primaryCorpus (preferring >= fromPos), compact (glued-word) corpus, or rawCorpus; returns index or -1. */
function findInCorpus(
  norm: string,
  primaryCorpus: string,
  rawCorpus: string,
  compactPrimary: string,
  compactRaw: string,
  fromPos: number,
): number {
  if (!norm) return fromPos;
  let pos = primaryCorpus.indexOf(norm, fromPos);
  if (pos !== -1) return pos;
  pos = primaryCorpus.indexOf(norm);
  if (pos !== -1) return pos;
  const rp = rawCorpus.indexOf(norm);
  if (rp !== -1) return rp;
  // Glued-word fallback (e.g. "PublishedDec 1, 2026" -> "Published Dec 1, 2026"): require >= 6 non-space chars, never join digits
  const cn = compactSafe(norm);
  if (cn.replace(/ /g, '').length >= 6) {
    const scale = compactPrimary.length > 0 ? primaryCorpus.length / compactPrimary.length : 1;
    const fromCompact = Math.max(0, Math.floor(fromPos / scale) - 4);
    let cp = compactPrimary.indexOf(cn, fromCompact);
    if (cp === -1) cp = compactPrimary.indexOf(cn);
    if (cp !== -1) return Math.min(primaryCorpus.length, Math.round(cp * scale));
    const crp = compactRaw.indexOf(cn);
    if (crp !== -1) return Math.min(rawCorpus.length, Math.round(crp * (compactRaw.length > 0 ? rawCorpus.length / compactRaw.length : 1)));
  }
  return -1;
}

const WINDOW_LINES = 3; // same source line or within 3 lines of the first cell/segment match
const WINDOW_CHARS = 600; // also bound character span so 1-line flattened pages still enforce locality

interface CorpusLines {
  lines: string[];
  offsets: number[];
}

function buildCorpusLines(text: string): CorpusLines {
  const raw = text.replace(/\r\n?/g, '\n').split('\n');
  const lines: string[] = [];
  const offsets: number[] = [];
  let off = 0;
  for (const l of raw) {
    const n = normForMatch(l);
    lines.push(n);
    offsets.push(off);
    if (n) off += n.length + 1;
  }
  return { lines, offsets };
}

/**
 * Match every non-empty part inside a small window (anchor line through anchor + WINDOW_LINES,
 * and within WINDOW_CHARS of the first part's match). Returns the exact corpus offset of the
 * first part when all parts match in one window, else -1.
 */
function matchPartsInWindow(parts: string[], cl: CorpusLines, fromPos: number): number {
  const { lines, offsets } = cl;
  const first = parts[0];
  const firstCompact = compactSafe(first);
  const partMatches = (win: string, winCompact: string, p: string): boolean => {
    if (win.includes(p)) return true;
    const pc = compactSafe(p);
    return pc.replace(/ /g, '').length >= 6 && winCompact.includes(pc);
  };
  const checkLine = (idx: number, minLocal: number): number => {
    const line = lines[idx];
    if (!line) return -1;
    let searchAt = Math.max(0, minLocal);
    while (searchAt < line.length) {
      const at = line.indexOf(first, searchAt);
      if (at === -1) break;
      const win = lines.slice(idx, Math.min(lines.length, idx + WINDOW_LINES + 1)).join(' ').slice(at, at + WINDOW_CHARS);
      const winCompact = compactSafe(win);
      if (parts.every(p => partMatches(win, winCompact, p))) return offsets[idx] + at;
      searchAt = at + 1;
    }
    // Glued-word anchor fallback when the first cell itself was glued in flattened HTML
    if (firstCompact.replace(/ /g, '').length >= 6) {
      const lineCompact = compactSafe(line);
      const cat = lineCompact.indexOf(firstCompact);
      if (cat !== -1) {
        const approxAt = Math.round(cat * (line.length / Math.max(1, lineCompact.length)));
        const win = lines.slice(idx, Math.min(lines.length, idx + WINDOW_LINES + 1)).join(' ').slice(Math.max(0, approxAt - 20), approxAt + WINDOW_CHARS);
        const winCompact = compactSafe(win);
        if (parts.every(p => partMatches(win, winCompact, p))) return offsets[idx] + approxAt;
      }
    }
    return -1;
  };
  let startIdx = 0;
  while (startIdx + 1 < lines.length && offsets[startIdx + 1] <= fromPos) startIdx++;
  for (let i = startIdx; i < lines.length; i++) {
    const minLocal = i === startIdx ? Math.max(0, fromPos - offsets[i]) : 0;
    const hit = checkLine(i, minLocal);
    if (hit !== -1) return hit;
  }
  for (let i = 0; i <= startIdx; i++) {
    const hit = checkLine(i, 0);
    if (hit !== -1) return hit;
  }
  return -1;
}

/** Check if a line matches the corpus directly, or as a table row / split segments within a 3-line / 600-char window. */
function matchLine(
  rawLine: string,
  norm: string,
  primaryCorpus: string,
  rawCorpus: string,
  compactPrimary: string,
  compactRaw: string,
  primaryLines: CorpusLines,
  rawLines: CorpusLines,
  fromPos: number,
): number {
  const direct = findInCorpus(norm, primaryCorpus, rawCorpus, compactPrimary, compactRaw, fromPos);
  if (direct !== -1) return direct;
  // F-A: Markdown table row — every non-empty cell must match within 3 lines / 600 chars of the first cell's match
  if (rawLine.includes('|')) {
    const cells = rawLine.split('|').map(c => normForMatch(c)).filter(c => c.length > 0);
    if (cells.length >= 2) {
      const p1 = matchPartsInWindow(cells, primaryLines, fromPos);
      if (p1 !== -1) return p1;
      return matchPartsInWindow(cells, rawLines, 0);
    }
  }
  // F-B: Colon/dash/semicolon segments — EVERY segment (including numbers & single names) must match in one 3-line / 600-char window
  const segs = rawLine.split(/\s*(?:—|–|;|:)\s+|\s+-\s+/).map(c => normForMatch(c)).filter(c => c.length > 0);
  if (segs.length >= 2) {
    const p1 = matchPartsInWindow(segs, primaryLines, fromPos);
    if (p1 !== -1) return p1;
    return matchPartsInWindow(segs, rawLines, 0);
  }
  return -1;
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
  matchedRatio: number;
  keptRatio: number;
  orderRatio: number;
  unmatchedSample: string[];
}

/**
 * Code verification of Step 2 model output (M46 / D69):
 * 1. Line grounding: >= minLineRatio (default 0.95) of non-empty output lines must appear in the
 *    input text, with an absolute cap of unmatched <= max(3, 2% of lines), and every URL must
 *    appear in the input.
 * 2. Block order: matched output blocks' (paragraphs') positions in the input must be mostly in
 *    order (longest non-decreasing subsequence >= 0.9 of matched blocks).
 * 3. Paragraph coverage: when Step 1 has article paragraphs (>= 8 words) and a clear article block,
 *    at least minParagraphRatio (default 0.5) of paragraphs must be kept (>= 0.6 distinct words).
 */
export function verifyExtract(
  rawText: string,
  step1Markdown: string,
  modelOutput: string,
  opts: { minLineRatio?: number; minParagraphRatio?: number; clearArticle?: boolean } = {},
): VerifyResult {
  const minLineRatio = opts.minLineRatio ?? 0.95;
  const minParagraphRatio = opts.minParagraphRatio ?? 0.5;
  const trimmed = modelOutput.trim();
  if (!trimmed) return { ok: false, reason: 'empty extract answer', matchedRatio: 0, keptRatio: 0, orderRatio: 0, unmatchedSample: [] };

  const primaryCorpus = normForMatch(step1Markdown);
  const rawCorpus = normForMatch(rawText);
  const compactPrimary = compactSafe(primaryCorpus);
  const compactRaw = compactSafe(rawCorpus);
  const primaryLines = buildCorpusLines(step1Markdown);
  const rawLines = buildCorpusLines(rawText);
  const rawLower = decodeEntities(`${rawText}\n${step1Markdown}`).toLowerCase();

  let total = 0;
  let matched = 0;
  let lastPos = 0;
  const unmatchedSample: string[] = [];
  const blockPositions: number[] = [];

  // Process output in blocks (separated by blank lines) so order is measured over blocks, not single lines
  const blocks = trimmed.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  let inFence = false;
  for (const block of blocks) {
    const lines = block.split('\n');
    const blockLinePos: number[] = [];
    for (const rawLine of lines) {
      const l = rawLine.trim();
      if (!l) continue;
      if (FENCE_RE.test(l)) { inFence = !inFence; continue; }
      if (!inFence && /^[-*_]{3,}$/.test(l)) continue;
      if (!inFence && /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(l)) continue; // markdown table divider

      const norm = normForMatch(l);
      const urls = [...l.matchAll(URL_RE)].map(m => normUrl(m[0]));
      if (!norm && !urls.length) continue;

      total++;
      const urlsOk = urls.every(u => rawLower.includes(u));
      const pos = urlsOk ? matchLine(l, norm, primaryCorpus, rawCorpus, compactPrimary, compactRaw, primaryLines, rawLines, lastPos) : -1;
      if (pos !== -1) {
        matched++;
        blockLinePos.push(pos);
        if (pos >= lastPos) lastPos = pos;
      } else if (unmatchedSample.length < MAX_UNMATCHED_SAMPLE) {
        unmatchedSample.push(l.slice(0, 120));
      }
    }
    if (blockLinePos.length) {
      // Use the median matched-line position of this block so one moved table row/list item doesn't skew block order
      const sorted = [...blockLinePos].sort((a, b) => a - b);
      blockPositions.push(sorted[sorted.length >>> 1]);
    }
  }

  const matchedRatio = total > 0 ? Number((matched / total).toFixed(4)) : 0;
  const unmatched = total - matched;
  const maxUnmatched = Math.max(3, Math.floor(total * 0.02));
  const orderRatio = blockPositions.length >= 3 ? Number((longestNonDecreasing(blockPositions) / blockPositions.length).toFixed(4)) : 1;
  const para = paragraphCoverage(step1Markdown, trimmed);
  const keptRatio = para.total > 0 ? para.ratio : wordRatio(step1Markdown, trimmed);

  if (total === 0) return { ok: false, reason: 'extract answer had no content lines', matchedRatio: 0, keptRatio: 0, orderRatio: 0, unmatchedSample };
  if (unmatched > maxUnmatched) {
    return {
      ok: false,
      reason: `extract exceeded unmatched line cap (${unmatched} unmatched lines, max ${maxUnmatched})`,
      matchedRatio,
      keptRatio,
      orderRatio,
      unmatchedSample,
    };
  }
  if (matchedRatio < minLineRatio) {
    return {
      ok: false,
      reason: `extract failed grounding check (${matched}/${total} lines matched, need >= ${Math.round(minLineRatio * 100)}%)`,
      matchedRatio,
      keptRatio,
      orderRatio,
      unmatchedSample,
    };
  }
  if (blockPositions.length >= 3 && orderRatio < MIN_ORDER_RATIO) {
    return {
      ok: false,
      reason: `extract reordered content (block order ratio ${Math.round(orderRatio * 100)}%, need >= ${Math.round(MIN_ORDER_RATIO * 100)}%)`,
      matchedRatio,
      keptRatio,
      orderRatio,
      unmatchedSample,
    };
  }
  if (opts.clearArticle && para.total > 0 && para.ratio < minParagraphRatio) {
    return {
      ok: false,
      reason: `extract dropped too much of the article (kept ${para.kept}/${para.total} paragraphs, need >= ${Math.round(minParagraphRatio * 100)}%)`,
      matchedRatio,
      keptRatio,
      orderRatio,
      unmatchedSample,
    };
  }
  return { ok: true, matchedRatio, keptRatio, orderRatio, unmatchedSample };
}

// ---- Unified extractMain(input, url, opts?) ----

export interface ExtractModelCall {
  (req: { system: string; user: string; maxTokens: number; inputChars: number }): Promise<{
    text: string;
    model: string;
    finish?: string | null;
    outTokens?: number | null;
  }>;
}

export interface ExtractOptions {
  contentType?: string | null;
  fetchMain?: boolean;
  callModel?: ExtractModelCall;
  minLineRatio?: number;
  minParagraphRatio?: number;
  instruction?: Instruction;
}

export interface ExtractResult {
  markdown: string;
  how: 'code' | 'model';
  title: string;
  model?: string;
  instruction?: string;
  input_hash: string;
  kept_ratio: number;
  clear_article: boolean;
  fetch_main: boolean;
  refused_reason?: string;
  unmatched_sample?: string[];
}

/**
 * Extract main content of a fetched page as Markdown.
 * Step 1 (free) always runs; Step 2 (paid) runs when `opts.callModel` is given (splitting long
 * pages into parts as M38 does) and verifies each part in code. Refused or cut output falls back
 * quietly to Step 1.
 */
export async function extractMain(input: string, url: string, opts: ExtractOptions = {}): Promise<ExtractResult> {
  const s1 = await extractStep1(input, url, { contentType: opts.contentType, fetchMain: opts.fetchMain });
  if (!opts.callModel || !s1.markdown.trim()) {
    return {
      markdown: s1.markdown,
      how: 'code',
      title: s1.title,
      input_hash: s1.input_hash,
      kept_ratio: s1.kept_ratio,
      clear_article: s1.clear_article,
      fetch_main: s1.fetch_main,
    };
  }
  const parts = splitExtractParts(s1.markdown);
  if (parts.length > EXTRACT_MAX_PARTS) {
    return {
      markdown: s1.markdown,
      how: 'code',
      title: s1.title,
      input_hash: s1.input_hash,
      kept_ratio: s1.kept_ratio,
      clear_article: s1.clear_article,
      fetch_main: s1.fetch_main,
      refused_reason: `page too long for model extraction (${parts.length} parts, max ${EXTRACT_MAX_PARTS})`,
    };
  }
  const instr = opts.instruction ?? EXTRACT;
  const cleanedParts: string[] = [];
  let modelUsed = '';
  for (const part of parts) {
    const maxTokens = extractMaxTokens(part.length);
    const user = `<page url="${url}">\n${part}\n</page>`;
    const out = await opts.callModel({ system: instr.text, user, maxTokens, inputChars: part.length });
    modelUsed = out.model;
    const tokens = out.outTokens ?? out.text.length / 4;
    if (out.finish === 'length' || (!out.finish && tokens >= maxTokens * 0.95)) {
      return {
        markdown: s1.markdown,
        how: 'code',
        title: s1.title,
        input_hash: s1.input_hash,
        kept_ratio: s1.kept_ratio,
        clear_article: s1.clear_article,
        fetch_main: s1.fetch_main,
        refused_reason: 'the extract was cut at the output limit',
      };
    }
    const v = verifyExtract(parts.length === 1 ? s1.rawText : part, part, out.text, {
      minLineRatio: opts.minLineRatio,
      minParagraphRatio: opts.minParagraphRatio,
      clearArticle: s1.clear_article,
    });
    if (!v.ok) {
      return {
        markdown: s1.markdown,
        how: 'code',
        title: s1.title,
        input_hash: s1.input_hash,
        kept_ratio: s1.kept_ratio,
        clear_article: s1.clear_article,
        fetch_main: s1.fetch_main,
        refused_reason: v.reason,
        ...(v.unmatchedSample.length ? { unmatched_sample: v.unmatchedSample } : {}),
      };
    }
    cleanedParts.push(cleanMarkdown(out.text));
  }
  const joined = cleanedParts.join('\n\n');
  const para = paragraphCoverage(s1.markdown, joined);
  const keptRatio = para.total > 0 ? para.ratio : wordRatio(s1.markdown, joined);
  return {
    markdown: joined,
    how: 'model',
    title: s1.title,
    model: modelUsed,
    instruction: instrId(instr),
    input_hash: s1.input_hash,
    kept_ratio: keptRatio,
    clear_article: s1.clear_article,
    fetch_main: s1.fetch_main,
  };
}

// ---- Worker step: `extract` (runs before `enrich` on fetched pages) ----

export class ExtractRefused extends Error {
  constructor(m: string) { super(m); this.name = 'ExtractRefused'; }
}

/** Queue `enrich` after `extract` ends in any state, when the item is still eligible. */
export async function queueEnrichAfterExtract(store: Store, itemId: number): Promise<void> {
  const it = await store.items.internal(itemId);
  if (!it || it.archived_at || it.route === 'ignore' || !isIndexable(it)) return;
  if (!mayCallModel(it).ok) return;
  const src = await store.sources.get(it.source);
  if (src && !src.external_models) return;
  await store.jobs.add(itemId, 'enrich');
}

export interface ExtractStepOptions {
  enrichExecutor: string;
  model: string;
  minLineRatio?: number;
  minParagraphRatio?: number;
}

export function extractStep(o: ExtractStepOptions): StepSpec {
  const minLineRatio = o.minLineRatio ?? 0.95;
  const minParagraphRatio = o.minParagraphRatio ?? 0.5;
  return {
    name: 'extract',
    paid: true,
    indexes: true,   // M43: a flagged item gets no paid extract
    executor: o.enrichExecutor,
    leaseSec: 300,
    finalError: e => e instanceof ExtractRefused,
    async build(ctx) {
      // Live source switch check at send time (as enrich does)
      const src = await ctx.store.sources.get(ctx.item.source);
      if (src && !src.external_models) return { skip: 'external models are off for its source' };
      const orig = await ctx.store.items.latestOriginal(ctx.item.id);
      const rawText = orig ? new TextDecoder().decode(orig.bytes) : ctx.item.body;
      const contentType = typeof orig?.meta?.content_type === 'string' ? orig.meta.content_type : null;
      const fetchMain = orig?.meta?.fetch_main === true;
      const url = ctx.item.url ?? ctx.item.source_key;
      const s1 = await extractStep1(rawText, url, { contentType, fetchMain });
      const prev = (ctx.item.extra as any)?.extract;
      if (prev?.how === 'model' && prev?.input_hash === s1.input_hash && prev?.instruction === instrId(EXTRACT)) {
        return { skip: 'already extracted with the same input' };
      }
      if (!s1.markdown.trim()) return { skip: 'no readable text to extract' };
      const parts = splitExtractParts(s1.markdown);
      if (parts.length > EXTRACT_MAX_PARTS) {
        await storeStep1Fallback(ctx.store, ctx.item, s1, `page too long for model extraction (${parts.length} parts, max ${EXTRACT_MAX_PARTS})`, []);
        return { skip: 'page too long for model extraction' };
      }
      return {
        url,
        text: s1.markdown,
        parts: parts.map(text => ({ text, max_tokens: extractMaxTokens(text.length) })),
        raw_hash: s1.input_hash,
        clear_article: s1.clear_article,
        model: o.model,
        instruction: EXTRACT,
        max_tokens: extractMaxTokens(parts[0].length),
      };
    },
    async apply(ctx, r) {
      if (r?.skipped) {
        await queueEnrichAfterExtract(ctx.store, ctx.item.id);
        return;
      }
      const orig = await ctx.store.items.latestOriginal(ctx.item.id);
      const rawText = orig ? new TextDecoder().decode(orig.bytes) : ctx.item.body;
      const contentType = typeof orig?.meta?.content_type === 'string' ? orig.meta.content_type : null;
      const fetchMain = orig?.meta?.fetch_main === true;
      const url = ctx.item.url ?? ctx.item.source_key;
      const s1 = await extractStep1(rawText, url, { contentType, fetchMain });

      // Cut or empty answer from executor: store Step 1 quietly, finish done (no park, no alert, no paid retry)
      if (r?.cut) {
        const reason = String(r.reason ?? 'the extract was cut at the output limit');
        await storeStep1Fallback(ctx.store, ctx.item, s1, reason, [], r?.model ?? o.model);
        return { how: 'code', refused: reason };
      }

      const step1Parts = splitExtractParts(s1.markdown);
      const outParts: string[] = Array.isArray(r?.texts) && r.texts.length ? r.texts.map(String) : [String(r?.text ?? '')];
      if (outParts.length !== step1Parts.length) {
        const reason = `extract part count mismatch (got ${outParts.length}, expected ${step1Parts.length})`;
        await storeStep1Fallback(ctx.store, ctx.item, s1, reason, [], r?.model ?? o.model);
        return { how: 'code', refused: reason };
      }

      const cleanedParts: string[] = [];
      for (let i = 0; i < step1Parts.length; i++) {
        const v = verifyExtract(step1Parts.length === 1 ? s1.rawText : step1Parts[i], step1Parts[i], outParts[i], {
          minLineRatio,
          minParagraphRatio,
          clearArticle: s1.clear_article,
        });
        if (!v.ok) {
          const reason = v.reason ?? 'extract refused';
          await storeStep1Fallback(ctx.store, ctx.item, s1, reason, v.unmatchedSample, r?.model ?? o.model);
          return { how: 'code', refused: reason, ...(v.unmatchedSample.length ? { unmatched_sample: v.unmatchedSample } : {}) };
        }
        cleanedParts.push(cleanMarkdown(outParts[i]));
      }

      const cleaned = cleanedParts.join('\n\n');
      const para = paragraphCoverage(s1.markdown, cleaned);
      const keptRatio = para.total > 0 ? para.ratio : wordRatio(s1.markdown, cleaned);
      const linkNote = (ctx.item.extra as any)?.link?.note;
      const body = [linkNote, cleaned].filter(Boolean).join('\n\n');
      const contentHash = sha256(`${ctx.item.title}\n${body}`);
      await ctx.store.items.setExtractedBody(ctx.item.id, body, contentHash, {
        how: 'model',
        model: String(r.model ?? o.model),
        instruction: instrId(EXTRACT),
        input_hash: s1.input_hash,
        kept_ratio: keptRatio,
      });
      await ctx.store.jobs.add(ctx.item.id, 'free');
      await queueEnrichAfterExtract(ctx.store, ctx.item.id);
      return { how: 'model', kept_ratio: keptRatio };
    },
    async refused(ctx) {
      await queueEnrichAfterExtract(ctx.store, ctx.item.id);
    },
    async parked(ctx, error) {
      const orig = await ctx.store.items.latestOriginal(ctx.item.id);
      const rawText = orig ? new TextDecoder().decode(orig.bytes) : ctx.item.body;
      const contentType = typeof orig?.meta?.content_type === 'string' ? orig.meta.content_type : null;
      const fetchMain = orig?.meta?.fetch_main === true;
      const url = ctx.item.url ?? ctx.item.source_key;
      const s1 = await extractStep1(rawText, url, { contentType, fetchMain });
      await storeStep1Fallback(ctx.store, ctx.item, s1, error.slice(0, 200), []);
    },
  };
}

/** Store Step 1 text as body, record extra.extract with refusal + unmatched_sample, and queue free + enrich. */
async function storeStep1Fallback(
  store: Store,
  item: { id: number; title: string; extra: Record<string, unknown> },
  s1: ExtractStep1Result,
  reason: string,
  unmatchedSample: string[],
  model?: string,
): Promise<void> {
  const linkNote = (item.extra as any)?.link?.note;
  const body = [linkNote, s1.markdown].filter(Boolean).join('\n\n');
  const contentHash = sha256(`${item.title}\n${body}`);
  await store.items.setExtractedBody(item.id, body, contentHash, {
    how: 'code',
    ...(model ? { model } : {}),
    instruction: instrId(EXTRACT),
    input_hash: s1.input_hash,
    kept_ratio: s1.kept_ratio,
    refused: reason.slice(0, 240),
    ...(unmatchedSample.length ? { unmatched_sample: unmatchedSample.slice(0, MAX_UNMATCHED_SAMPLE) } : {}),
  });
  await store.jobs.add(item.id, 'free');
  await queueEnrichAfterExtract(store, item.id);
}
