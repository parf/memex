// A fetched page's text, readable and in Markdown, with its line breaks kept (fetch-text, 2026-12-10).
// HTML is read with a real parser (Bun's HTMLRewriter), not regexes: headings, lists, paragraphs, line
// breaks, code blocks and links survive; scripts, styles and page furniture are dropped. Markdown from a
// fetch agent is cleaned: escaped characters unescaped, stray tag fragments removed. Only runs of spaces
// or tabs and 3+ blank lines are collapsed, never a line break.

const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'head', 'nav', 'footer', 'header', 'aside', 'form', 'button', 'select', 'canvas', 'object']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'blockquote', 'table', 'tr', 'dl', 'dd', 'dt', 'figure', 'figcaption', 'details', 'summary', 'address', 'center', 'hr']);
/** HTML element names, for removing tag fragments from Markdown without touching "a < b and c > d". */
const TAGS = 'a|abbr|article|aside|b|blockquote|body|br|button|caption|center|code|dd|del|details|div|dl|dt|em|figcaption|figure|font|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|li|link|main|mark|meta|nav|noscript|ol|option|p|pre|s|script|section|select|small|source|span|strong|style|sub|summary|sup|svg|table|tbody|td|tfoot|th|thead|time|title|tr|u|ul|video';
const TAG_RE = new RegExp(`</?(?:${TAGS})(?:\\s[^<>\\n]*)?/?>`, 'gi');
const OPEN_FRAGMENT_RE = new RegExp(`</(?:${TAGS})(?=[\\s<]|$)`, 'gim');

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', times: '×', deg: '°', euro: '€', pound: '£' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Collapse runs of spaces/tabs and 3+ blank lines, outside code fences; trim line ends. */
export function tidy(text: string): string {
  const out: string[] = [];
  let fence = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (FENCE_RE.test(raw)) { fence = !fence; out.push(raw.trimEnd()); continue; }
    if (fence) { out.push(raw.trimEnd()); continue; }
    // indentation of 2+ is kept (nested lists); inside a line, a run of spaces or tabs is one space
    const lead = /^[ \t\u00a0]*/.exec(raw)![0];
    const indent = lead.replace(/\t/g, '  ').replace(/\u00a0/g, ' ');
    const rest = raw.slice(lead.length).replace(/[ \t\u00a0]+/g, ' ').trimEnd();
    out.push(rest ? (indent.length >= 2 ? indent : '') + rest : '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A line this long with no break of its own is taken as Markdown whose line breaks were lost. */
export const LOST_BREAKS_CHARS = 300;

/**
 * Line breaks back into one long line, only where the structure is clear:
 * - a heading: a run of 1-6 '#' with a space on both sides, not at the line start;
 * - list items: " - " or " * " (or "1. ") before a non-space, only when the line holds 3 or more of the
 *   same marker (one " - " is a dash in a sentence, three or more are a list).
 */
export function resplit(line: string): string {
  if (line.length < LOST_BREAKS_CHARS) return line;
  let s = line.replace(/(?<=\S) (#{1,6}) (?=\S)/g, '\n\n$1 ');
  const split: string[] = [];
  for (const mark of ['-', '*']) {
    const re = new RegExp(` \\${mark} (?=\\S)`, 'g');
    if ((s.match(re) ?? []).length >= 3) { s = s.replace(re, `\n${mark} `); split.push(mark); }
  }
  // both markers: a converter's nested list ("- JMAP: * [JMAP for Mail] * …"): '*' items under a '-' item
  if (split.length === 2) s = s.replace(/(^- [^\n]*(?:\n(?:  )?\* [^\n]*)*)/gm, block => block.replace(/\n\* /g, '\n  * '));
  if ((s.match(/ \d{1,2}\. (?=[A-Z[*])/g) ?? []).length >= 3) s = s.replace(/ (\d{1,2})\. (?=[A-Z[*])/g, '\n$1. ');
  // a heading's own line ends where its list starts
  s = s.replace(/^(#{1,6} [^\n]*?) (?=\n[-*] )/gm, '$1');
  // and where its paragraph starts (a heading is short; one this long swallowed its paragraph)
  return s.replace(/^(#{1,6}) ([^\n]{81,})$/gm, (line, h: string, rest: string) => {
    const at = headingEnd(rest);
    return at > 0 ? `${h} ${rest.slice(0, at).trimEnd()}\n\n${rest.slice(at).trimStart()}` : line;
  });
}

/**
 * Where a run-on heading's own words end: after a "?" early on ("Where do I get support? If you…"),
 * before bold or a link ("Features **Stalwart** is…"), or before the capitalised word that starts the
 * sentence ("Presentation Whether you…": Title-case words, the last one is the sentence's). 0: unsure.
 */
function headingEnd(t: string): number {
  const q = t.indexOf('? ');
  if (q > 0 && q < 80) return q + 1;
  const b = t.search(/ (\*\*|\[)/);
  if (b > 0 && b < 60) return b;
  const words = t.split(' ');
  let n = 0, at = 0;
  while (n < words.length && n < 8 && /^[A-Z][\w'’-]*[:]?$/.test(words[n])) n++;
  if (n >= 2 && n < words.length && /^[a-z]/.test(words[n])) {
    for (let i = 0; i < n - 1; i++) at += words[i].length + 1;
    return at - 1;
  }
  return 0;
}

/**
 * Markdown from a fetch agent: \* \_ \# \[ \] (and the like) unescaped, HTML tag fragments removed, line
 * breaks put back into a line that lost them (resplit); code fences kept as they are.
 */
export function cleanMarkdown(md: string): string {
  // one pass over the lines: a line starting with ``` or ~~~ opens or closes a fence; an unclosed fence
  // runs to the end (linear, whatever the page holds)
  const out: string[] = [];
  let prose: string[] = [], fence = false;
  const flush = () => { if (prose.length) out.push(cleanProse(prose.join('\n'))); prose = []; };
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (FENCE_RE.test(line)) { if (!fence) flush(); fence = !fence; out.push(line); continue; }
    if (fence) out.push(line); else prose.push(line);
  }
  flush();
  return tidy(out.join('\n'));
}

const FENCE_RE = /^\s*(```|~~~)/;

function cleanProse(p: string): string {
  return decodeEntities(p.replace(TAG_RE, ' ').replace(OPEN_FRAGMENT_RE, ' '))
    .replace(/\\([*_#[\]()`!>|.+\-~{}])/g, '$1')
    .split('\n').map(l => {
      const lead = /^[ \t]*/.exec(l)![0];                             // a nested item's indentation stays
      return (lead.length >= 2 ? lead : '') + resplit(l.slice(lead.length).replace(/[ \t]+/g, ' ').trim());
    }).join('\n');
}

/** HTML to Markdown text with a real parser. */
export async function htmlToMarkdown(html: string, o: { markdown?: boolean } = {}): Promise<{ title: string; text: string }> {
  // o.markdown: the body is Markdown with some inline HTML (a raw README served as text/html): the text keeps
  // its own line breaks and entities (cleanMarkdown decodes them once), and the elements only add what
  // Markdown has no other way to say: a link, an image's alt text, a <br>
  const md = Boolean(o.markdown);
  const out: string[] = [];
  let skip = 0, pre = 0, title = '', inTitle = false;
  const lists: { ordered: boolean; n: number }[] = [];
  const links: { at: number; href: string }[] = [];
  const push = (s: string) => { if (!skip) out.push(s); };
  /** an http(s) link becomes [text](url) once its element ends */
  const link = (e: HTMLRewriterTypes.Element) => {
    const href = e.getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(href) || e.selfClosing || !e.canHaveContent) return;
    const at = out.length; links.push({ at, href });
    try {
      e.onEndTag(() => {
        const l = links.pop(); if (!l || skip) return;
        const inner = out.splice(l.at).join('').replace(/\s+/g, ' ').trim();
        out.push(inner ? `[${inner}](${l.href})` : '');
      });
    } catch { links.pop(); }
  };
  const rw = new HTMLRewriter()
    .on('title', {
      element(e) { inTitle = true; try { e.onEndTag(() => { inTitle = false; }); } catch { inTitle = false; } },
      text(t) { title += t.text; },
    })
    .on('*', {
      element(e) {
        const tag = e.tagName.toLowerCase();
        const end = (f: () => void) => { if (!e.selfClosing && e.canHaveContent) try { e.onEndTag(f); } catch { /* a void element */ } };
        if (SKIP.has(tag)) { if (!e.selfClosing && e.canHaveContent) { skip++; end(() => { skip--; }); } return; }
        if (skip) return;
        if (md) {
          if (tag === 'br') push('\n');
          else if (tag === 'img') { const alt = (e.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim(); if (alt) push(alt); }
          else if (tag === 'a') link(e);
          return;
        }
        const h = /^h([1-6])$/.exec(tag);
        if (h) { push(`\n\n${'#'.repeat(Number(h[1]))} `); end(() => push('\n\n')); return; }
        switch (tag) {
          case 'br': push('\n'); return;
          case 'hr': push('\n\n---\n\n'); return;
          case 'ul': case 'ol': {
            const top = !lists.length;
            lists.push({ ordered: tag === 'ol', n: 0 }); if (top) push('\n\n');
            end(() => { lists.pop(); if (top) push('\n\n'); }); return;
          }
          case 'li': {
            const l = lists[lists.length - 1];
            const mark = l?.ordered ? `${++l.n}. ` : '- ';
            push(`\n${'  '.repeat(Math.max(0, lists.length - 1))}${mark}`); return;
          }
          case 'pre': push('\n\n```\n'); pre++; end(() => { pre--; push('\n```\n\n'); }); return;
          case 'td': case 'th': push(' '); end(() => push(' |')); return;
          case 'a': link(e); return;
        }
        if (BLOCK.has(tag)) { push('\n\n'); end(() => push('\n\n')); }
      },
    })
    .onDocument({
      // every text, also outside any element
      text(t) {
        if (skip || inTitle || !t.text) return;
        if (md) { out.push(t.text); return; }
        const s = decodeEntities(t.text);
        out.push(pre ? s : s.replace(/\s+/g, ' '));
      },
    });
  await rw.transform(new Response(html)).text();
  if (md) return { title: decodeEntities(title).replace(/\s+/g, ' ').trim(), text: cleanMarkdown(out.join('')) };
  // list items and line starts carry no leading space from the source's indentation
  const text = tidy(out.join(''));
  return { title: decodeEntities(title).replace(/\s+/g, ' ').trim(), text };
}

/**
 * A text/html body that is really Markdown with some inline HTML (a raw README served as HTML): no
 * <html>, <head> or <body> anywhere, and Markdown structure: 2+ lines that start a heading, a list item,
 * a numbered item or a code fence. A real HTML page has its document tags and keeps the HTML path.
 */
export function markdownInHtml(body: string): boolean {
  if (/<(html|head|body)[\s>]/i.test(body)) return false;
  return (body.match(/^[ \t]*(#{1,6} \S|[-*+] \S|\d{1,3}\. \S|```)/gm) ?? []).length >= 2;
}

/** A fetched page's readable text by its content type: HTML converted, Markdown cleaned, other text tidied. */
export async function pageText(body: string, contentType: string | null): Promise<{ title: string; text: string; content_type: string }> {
  const ct = (contentType ?? '').toLowerCase();
  const looksHtml = !ct && /^\s*(<!doctype html|<html[\s>])/i.test(body);
  if (/html/.test(ct) || looksHtml) return { ...(await htmlToMarkdown(body, { markdown: markdownInHtml(body) })), content_type: 'text/markdown' };
  if (/markdown/.test(ct)) return { title: '', text: cleanMarkdown(body), content_type: 'text/markdown' };
  return { title: '', text: tidy(body), content_type: contentType ?? 'text/plain' };
}

/** SQL (alias i): a page item whose text shows the old fetch damage: escaped Markdown, tag fragments, or one long line. */
export const BROKEN_PAGE_SQL = `(i.kind = 'page' and (i.body ~ '\\\\[*_#]' or i.body ~* '</(a|p|div|span|li|ul|h[1-6])[[:space:]<]'
  or (length(i.body) > 1500 and strpos(i.body, E'\\n') = 0) or i.body ~ '[^#\\n] #{2,6} [[:alnum:]*]'))`;

/** The repair's marker on an original it fetched: a newer converter counts pages an older one repaired once more. */
export const REPAIR_MARK = 'fetch-text@2';
