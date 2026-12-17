// The text a person sees of an item (M36 quotes): for a kind the web shows as Markdown, its plain words without
// the marks the renderer takes away (emphasis, code, links to their text, headings, lists, quotes, tables,
// escapes, entities); for any other kind the stored text as it is. A link's address is not shown, so it is not
// here. One function for saving a quote and for reading it, so a saved quote never turns into quote_changed.
import { Marked, type Token, type Tokens } from 'marked';
import { shouldRenderMarkdown } from '../web/markdown.js';

const lexer = new Marked({ gfm: true, breaks: false, pedantic: false, async: false });

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  }
  return ENTITY[e.toLowerCase()] ?? m;
});

function walk(tokens: Token[] | undefined, out: string[]): void {
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'space': case 'hr': case 'br': case 'def': out.push(' '); break;
      case 'code': out.push(` ${(t as Tokens.Code).text} `); break;     // a block
      case 'codespan': out.push((t as Tokens.Codespan).text); break;    // inline: no space added
      case 'html': out.push((t as Tokens.HTML).text); break;          // shown escaped, as text
      case 'escape': out.push((t as Tokens.Escape).text); break;
      case 'image': out.push(` [image: ${(t as Tokens.Image).text}] `); break;
      case 'link': walk((t as Tokens.Link).tokens, out); break;        // its text, never its address
      case 'list': for (const it of (t as Tokens.List).items) { out.push(' '); walk(it.tokens, out); out.push(' '); } break;
      case 'table': {
        const tb = t as Tokens.Table;
        for (const c of tb.header) { out.push(' '); walk(c.tokens, out); out.push(' '); }
        for (const row of tb.rows) for (const c of row) { out.push(' '); walk(c.tokens, out); out.push(' '); }
        break;
      }
      case 'checkbox': break;
      default: {
        const g = t as Tokens.Generic;
        const block = ['paragraph', 'heading', 'blockquote'].includes(t.type);
        if (block) out.push(' ');
        if (g.tokens?.length) walk(g.tokens, out);
        else if (typeof g.text === 'string') out.push(decode(g.text));
        if (block) out.push(' ');
      }
    }
  }
}

/** Markdown source to the plain words the web shows. */
export function plainOfMarkdown(src: string): string {
  const out: string[] = [];
  walk(lexer.lexer(src), out);
  return out.join('');
}

/** Whitespace runs and case aside: the form two texts are compared in. */
export const flat = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** What the person sees of an item's text (masked body), in the compare form; the title as it is. */
export function shownText(it: { kind: string; source_key?: string | null; title: string; body: string }): string {
  const md = shouldRenderMarkdown({ kind: it.kind, source_key: it.source_key ?? '', title: it.title });
  return flat(`${it.title}\n${md ? plainOfMarkdown(it.body) : it.body}`);
}

/**
 * Does the item show the quote? The quote is compared as plain words too, so a selection made on the rendered
 * page and one copied from the Markdown both count; text only in a link's address does not.
 */
export function shows(it: { kind: string; source_key?: string | null; title: string; body: string }, quote: string): boolean {
  const text = shownText(it);
  const q = flat(quote);
  if (!q) return false;
  if (text.includes(q)) return true;
  const plain = flat(plainOfMarkdown(quote));
  return plain.length > 0 && text.includes(plain);
}
