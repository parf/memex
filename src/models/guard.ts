// Models: the check before every call, cutting to the model-input cap, and validation of what a
// model returns (Models.md, H34, H36, H48).

export interface ModelTarget { trust: string; held: boolean; extra: Record<string, unknown> }

/** The item's source must allow external models and the item must be trusted (and not held back). */
export function mayCallModel(it: ModelTarget): { ok: true } | { ok: false; reason: string } {
  if (it.trust !== 'trusted') return { ok: false, reason: 'item is not trusted' };
  if (it.held) return { ok: false, reason: 'item is held back by the secret scan' };
  const allowed = (it.extra as any)?.ingest?.external_models;
  if (allowed === false) return { ok: false, reason: 'external models are off for its source' };
  return { ok: true };
}

export function cut(text: string, max: number): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}

export class InvalidModelOutput extends Error {}

/** A choice must be one of the configured labels. */
export function checkChoice(v: unknown, allowed: readonly string[], what: string): string {
  if (typeof v !== 'string' || !allowed.includes(v)) throw new InvalidModelOutput(`${what}: "${String(v).slice(0, 40)}" is not one of the configured labels`);
  return v;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'was', 'were',
  'be', 'by', 'at', 'as', 'it', 'its', 'this', 'that', 'with', 'from', 'about', 'into',
  'over', 'after', 'new', 'via',
]);

const FILLER_OPENER = /^(?:this\s+(?:email|mail|article|post|note|page|document|message|report|item|link|thread|file)\s+(?:is\s+about|discusses|covers|describes|explains|summarizes|mentions|contains|shows|details)\s+|an?\s+(?:email|article|post|note|page|document|message|report)\s+(?:about|on|discussing|covering)\s+)/i;

function normPlain(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function contentWords(s: string): string[] {
  const words = s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const filtered = words.filter(w => !STOPWORDS.has(w));
  return filtered.length ? filtered : words;
}

const ABBREV_END = /(?:^|[\s(\["'])(?:e\.g|i\.e|dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|fig|no|vol|approx|est|inc|ltd|corp|dept|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.$/i;

function splitSentencesFallback(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
    if (/[.!?…？！。]/.test(ch)) {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
      }
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Split text into sentences using Intl.Segmenter (granularity: 'sentence') with a small
 * abbreviation-rejoin pass (e.g., Dr., Nov., etc.), falling back to regex when unavailable.
 */
export function splitSentences(text: string, locale?: string): string[] {
  const t = text.trim();
  if (!t) return [];
  let raw: string[];
  const Seg = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (typeof Seg === 'function') {
    const seg = new Seg(locale || 'en', { granularity: 'sentence' });
    raw = [];
    for (const line of t.split(/\r?\n+/)) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;
      for (const part of seg.segment(trimmedLine)) {
        const s = part.segment.trim();
        if (!s) continue;
        // UAX #29 SB8 does not break when a new sentence starts with currency/number + lowercase (e.g. "invoice. $412 is...")
        const pieces = s.split(/(?<=\p{L}{3}\.)\s+(?=[$€£¥₹\d])/u);
        for (const piece of pieces) if (piece.trim()) raw.push(piece.trim());
      }
    }
  } else {
    raw = splitSentencesFallback(t);
  }
  // Rejoin segments cut at common abbreviations (e.g., Dr., Nov., etc.) or unclosed parens
  const out: string[] = [];
  for (const s of raw) {
    const prev = out[out.length - 1];
    if (prev && (ABBREV_END.test(prev) || (prev.includes('(') && !prev.includes(')') && prev.endsWith('.')))) {
      out[out.length - 1] = `${prev} ${s}`;
    } else {
      out.push(s);
    }
  }
  return out;
}

/** The first sentence of a summary (used to judge front-loading). */
export function firstSentence(text: string, locale?: string): string {
  return splitSentences(text, locale)[0] ?? '';
}

function isSubstantive(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const cw = contentWords(t);
  if (cw.length >= 3) return true;
  // Compact/CJK scripts without spaces: check non-space character count
  const compact = t.replace(/[\s\p{P}]+/gu, '');
  return compact.length >= 12;
}

function isTitleCopy(title: string, text: string): boolean {
  const nt = normPlain(title);
  const stripped = text.trim().replace(FILLER_OPENER, '');
  const ns = normPlain(stripped);
  if (!ns) return true;
  if (!nt) return false;
  // Starts with the title (when title is non-trivial) or exact echo
  const tw = contentWords(title);
  const sw = contentWords(stripped);
  if (!sw.length) return true;
  if ((tw.length >= 2 || nt.length >= 8) && (ns === nt || ns.startsWith(`${nt} `))) return true;
  if (sw.length <= tw.length && (nt === ns || nt.startsWith(`${ns} `))) return true;
  // Overlap: >= 60% of the summary's content words appear in the title
  const titleSet = new Set(tw);
  let hits = 0;
  for (const w of sw) if (titleSet.has(w)) hits++;
  return hits / sw.length >= 0.6;
}

/**
 * Guard against title-repeating summaries (M32):
 * - If the summary (or its first sentence) is a near-copy of the title, drop the first sentence
 *   when the remaining text is substantive (and its new first sentence is substantive and not a
 *   title copy); otherwise return an empty string.
 */
export function cleanSummary(title: string, summary: string, itemTitle?: string): string {
  const trimmed = summary.trim();
  if (!trimmed) return '';
  const copies = (s: string) => isTitleCopy(title, s) || (Boolean(itemTitle && itemTitle !== title) && isTitleCopy(itemTitle!, s));
  const sents = splitSentences(trimmed);
  if (!sents.length) return '';

  if (copies(trimmed) || copies(sents[0])) {
    if (sents.length <= 1) return '';
    const rest = sents.slice(1).join(' ').trim();
    const newFirst = sents[1];
    if (!isSubstantive(newFirst) || copies(newFirst) || copies(rest)) return '';
    return rest;
  }
  return trimmed;
}

/** Fallback snippet from item body when summary is empty; strips a leading line that repeats the title. */
export function bodySnippet(body: string | null | undefined, title?: string, max = 240): string {
  const raw = String(body ?? '').trim();
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start++;
  if (title && start < lines.length) {
    const firstLine = lines[start].replace(/^#+\s*/, '').trim();
    if (firstLine && isTitleCopy(title, firstLine)) {
      start++;
      while (start < lines.length && !lines[start].trim()) start++;
    }
  }
  const rest = lines.slice(start).join(' ').replace(/\s+/g, ' ').trim();
  if (!rest) return '';
  if (title && isTitleCopy(title, rest)) return '';
  return rest.slice(0, max);
}

/** Title, summary and tags: fixed shapes and lengths. */
export function checkSummary(raw: string, itemTitle?: string): { title: string; summary: string; tags: string[] } {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new InvalidModelOutput('summary: no JSON object');
  let o: any;
  try { o = JSON.parse(m[0]); } catch { throw new InvalidModelOutput('summary: not JSON'); }
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  if (o.summary !== undefined && o.summary !== null && typeof o.summary !== 'string') throw new InvalidModelOutput('summary: bad summary');
  const rawSummary = typeof o.summary === 'string' ? o.summary.trim() : '';
  if (!title || title.length > 140) throw new InvalidModelOutput('summary: bad title');
  if (rawSummary.length > 800) throw new InvalidModelOutput('summary: bad summary');
  const cleanTitle = title.slice(0, 90);
  const summary = cleanSummary(cleanTitle, rawSummary, itemTitle);
  const tags = Array.isArray(o.tags) ? o.tags.filter((t: unknown) => typeof t === 'string').map((t: string) => t.trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 5) : [];
  return { title: cleanTitle, summary, tags };
}

/** A vector: numbers only, the expected size. */
export function checkVector(v: unknown, dims?: number): number[] {
  if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'number' && Number.isFinite(x))) throw new InvalidModelOutput('embed: not a vector');
  if (dims && v.length !== dims) throw new InvalidModelOutput(`embed: ${v.length} dimensions, expected ${dims}`);
  return v as number[];
}
