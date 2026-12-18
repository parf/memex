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
import { cleanMarkdown, htmlToMarkdown, markdownInHtml, pageText, tidy } from './pagetext.js';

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

/** Size max_tokens from input length, bounded within [512, 8000]. */
export function extractMaxTokens(inputChars: number): number {
  return Math.max(MIN_EXTRACT_TOKENS, Math.min(MAX_EXTRACT_TOKENS, Math.ceil((inputChars / CHARS_PER_TOKEN) * 1.25) + 400));
}

function normForMatch(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s<>()"'\]\[`]+/gi, ' ')
    .replace(/[`*_~#>|]+/g, ' ')
    .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/gm, ' ')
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
const normUrl = (u: string) => u.replace(/[.,;:!?)\]]+$/, '').replace(/\/+$/, '').toLowerCase();

export const MAX_UNMATCHED_LINES = 3;
const MIN_ORDER_RATIO = 0.9;
const MIN_PARAGRAPH_WORDS = 8;
const MIN_PARAGRAPH_WORD_MATCH = 0.6;

/** Length of the longest non-decreasing subsequence (for checking line order). */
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

export interface VerifyResult {
  ok: boolean;
  reason?: string;
  matchedRatio: number;
  keptRatio: number;
  orderRatio: number;
}

/**
 * Code verification of Step 2 model output (M46 / D69):
 * 1. Line grounding: >= minLineRatio (default 0.95) of non-empty output lines must appear in the
 *    input text, with an absolute cap of at most 3 unmatched lines regardless of page length, and
 *    every URL must appear in the input.
 * 2. Order: matched output lines' positions in the input must be mostly in order
 *    (longest non-decreasing subsequence >= 0.9 of matched lines).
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
  if (!trimmed) return { ok: false, reason: 'empty extract answer', matchedRatio: 0, keptRatio: 0, orderRatio: 0 };

  const primaryCorpus = normForMatch(step1Markdown);
  const rawCorpus = normForMatch(rawText);
  const rawLower = `${rawText}\n${step1Markdown}`.toLowerCase();

  let total = 0;
  let matched = 0;
  let lastPos = 0;
  const positions: number[] = [];
  let inFence = false;
  for (const rawLine of trimmed.replace(/\r\n?/g, '\n').split('\n')) {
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
    let pos = -1;
    if (!norm) {
      pos = lastPos;
    } else {
      pos = primaryCorpus.indexOf(norm, lastPos);
      if (pos === -1) pos = primaryCorpus.indexOf(norm);
      if (pos === -1) {
        const rp = rawCorpus.indexOf(norm);
        if (rp !== -1) pos = rp;
      }
    }
    if (pos !== -1 && urlsOk) {
      matched++;
      positions.push(pos);
      if (pos >= lastPos) lastPos = pos;
    }
  }

  const matchedRatio = total > 0 ? Number((matched / total).toFixed(4)) : 0;
  const unmatched = total - matched;
  const orderRatio = positions.length >= 3 ? Number((longestNonDecreasing(positions) / positions.length).toFixed(4)) : 1;
  const para = paragraphCoverage(step1Markdown, trimmed);
  const keptRatio = para.total > 0 ? para.ratio : wordRatio(step1Markdown, trimmed);

  if (total === 0) return { ok: false, reason: 'extract answer had no content lines', matchedRatio: 0, keptRatio: 0, orderRatio: 0 };
  if (unmatched > MAX_UNMATCHED_LINES) {
    return {
      ok: false,
      reason: `extract exceeded unmatched line cap (${unmatched} unmatched lines, max ${MAX_UNMATCHED_LINES})`,
      matchedRatio,
      keptRatio,
      orderRatio,
    };
  }
  if (matchedRatio < minLineRatio) {
    return {
      ok: false,
      reason: `extract failed grounding check (${matched}/${total} lines matched, need >= ${Math.round(minLineRatio * 100)}%)`,
      matchedRatio,
      keptRatio,
      orderRatio,
    };
  }
  if (positions.length >= 3 && orderRatio < MIN_ORDER_RATIO) {
    return {
      ok: false,
      reason: `extract reordered content (order ratio ${Math.round(orderRatio * 100)}%, need >= ${Math.round(MIN_ORDER_RATIO * 100)}%)`,
      matchedRatio,
      keptRatio,
      orderRatio,
    };
  }
  if (opts.clearArticle && para.total > 0 && para.ratio < minParagraphRatio) {
    return {
      ok: false,
      reason: `extract dropped too much of the article (kept ${para.kept}/${para.total} paragraphs, need >= ${Math.round(minParagraphRatio * 100)}%)`,
      matchedRatio,
      keptRatio,
      orderRatio,
    };
  }
  return { ok: true, matchedRatio, keptRatio, orderRatio };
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
}

/**
 * Extract main content of a fetched page as Markdown.
 * Step 1 (free) always runs; Step 2 (paid) runs when `opts.callModel` is given and is verified in code.
 * Refused or cut Step 2 output falls back to Step 1.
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
  const instr = opts.instruction ?? EXTRACT;
  const maxTokens = extractMaxTokens(s1.markdown.length);
  const user = `<page url="${url}">\n${s1.markdown}\n</page>`;
  const out = await opts.callModel({ system: instr.text, user, maxTokens, inputChars: s1.markdown.length });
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
  const v = verifyExtract(s1.rawText, s1.markdown, out.text, {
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
    };
  }
  return {
    markdown: cleanMarkdown(out.text),
    how: 'model',
    title: s1.title,
    model: out.model,
    instruction: instrId(instr),
    input_hash: s1.input_hash,
    kept_ratio: v.keptRatio,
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
      return {
        url,
        text: s1.markdown,
        raw_hash: s1.input_hash,
        clear_article: s1.clear_article,
        model: o.model,
        instruction: EXTRACT,
        max_tokens: extractMaxTokens(s1.markdown.length),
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
      const v = verifyExtract(s1.rawText, s1.markdown, String(r?.text ?? ''), {
        minLineRatio,
        minParagraphRatio,
        clearArticle: s1.clear_article,
      });
      if (!v.ok) {
        await ctx.store.items.mergeExtra(ctx.item.id, {
          extract: {
            how: 'code',
            model: r?.model ?? o.model,
            instruction: instrId(EXTRACT),
            input_hash: s1.input_hash,
            kept_ratio: s1.kept_ratio,
            refused: v.reason,
          },
        });
        throw new ExtractRefused(v.reason ?? 'extract refused');
      }
      const cleaned = cleanMarkdown(String(r.text));
      const linkNote = (ctx.item.extra as any)?.link?.note;
      const body = [linkNote, cleaned].filter(Boolean).join('\n\n');
      const contentHash = sha256(`${ctx.item.title}\n${body}`);
      await ctx.store.items.setExtractedBody(ctx.item.id, body, contentHash, {
        how: 'model',
        model: String(r.model ?? o.model),
        instruction: instrId(EXTRACT),
        input_hash: s1.input_hash,
        kept_ratio: v.keptRatio,
      });
      await ctx.store.jobs.add(ctx.item.id, 'free');
      await queueEnrichAfterExtract(ctx.store, ctx.item.id);
    },
    async refused(ctx) {
      await queueEnrichAfterExtract(ctx.store, ctx.item.id);
    },
    async parked(ctx, error) {
      const prev = (ctx.item.extra as any)?.extract ?? {};
      if (prev.how !== 'model') {
        await ctx.store.items.mergeExtra(ctx.item.id, {
          extract: { ...prev, how: 'code', refused: error.slice(0, 200) },
        });
      }
      await queueEnrichAfterExtract(ctx.store, ctx.item.id);
    },
  };
}
