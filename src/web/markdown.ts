// Safe server-side Markdown rendering for Memex Web (/item/N).
// Uses `marked` with a locked-down renderer:
//   - Raw HTML (block and inline) is always escaped, never passed through.
//   - Only http:, https:, mailto:, and relative URLs (excluding protocol-relative //) are allowed.
//   - All rendered links receive rel="noopener noreferrer".
//   - Images are never loaded as <img> (CSP img-src 'self' stays intact); they render as safe links.
//   - Code blocks are preformatted with escaped text; tables use Tabler table markup.
//   - Optional report citations [n] (1..citationCount) link to #cite-n anchors in the Sources card.
import { Marked, type Tokens } from 'marked';

export interface MarkdownOptions {
  /** Number of entries in the item's Sources list; when > 0, [1]..[n] link to #cite-n. */
  citationCount?: number;
}

const ESC_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ESC_MAP[c]);
}

const NAMED_ENTITIES: Record<string, string> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Decode HTML character references enough to defeat obfuscated URL schemes like `&#x6a;avascript:`. */
function decodeEntitiesForSchemeCheck(s: string): string {
  return s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));?/g, (m, hex, dec, named) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    const low = String(named).toLowerCase();
    return low in NAMED_ENTITIES ? NAMED_ENTITIES[low] : m;
  });
}

/**
 * Validate a Markdown link/image URL.
 * Allows http:, https:, mailto:, and relative URLs (fragment, root-relative, or relative path).
 * Drops javascript:, data:, vbscript:, protocol-relative //, backslash-relative /\, control chars,
 * and entity-obfuscated variants.
 */
export function safeHref(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Decode entities and strip control characters / whitespace to inspect the true scheme
  const decoded = decodeEntitiesForSchemeCheck(trimmed);
  // Reject raw control characters anywhere in the URL
  if (/[\u0000-\u001f\u007f]/.test(trimmed) || /[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const compact = decoded.replace(/\s+/g, '');
  if (!compact) return null;
  // Reject protocol-relative URLs (//evil.example) and backslash tricks (/\evil.example or \\evil)
  if (compact.startsWith('//') || compact.startsWith('/\\') || compact.startsWith('\\')) return null;
  // Fragment-only or root-relative or dot-relative
  if (compact.startsWith('#') || compact.startsWith('/') || compact.startsWith('./') || compact.startsWith('../')) {
    return trimmed;
  }
  // Check for an explicit scheme before any '/', '?', or '#'
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(compact);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') return trimmed;
    return null;
  }
  // Any colon before '/', '?', '#' that didn't match a clean scheme (e.g. weird prefix) is rejected
  const firstSep = compact.search(/[/?#]/);
  const head = firstSep === -1 ? compact : compact.slice(0, firstSep);
  if (head.includes(':')) return null;
  // Plain relative path (e.g. "docs/guide.md")
  return trimmed;
}

/** Whether an item's body should be rendered as Markdown on /item/N. */
export function shouldRenderMarkdown(it: { kind?: unknown; source_key?: unknown; title?: unknown; extra?: unknown }): boolean {
  if ((it.extra as { rewrite?: unknown } | undefined)?.rewrite) return true;
  if (it.kind === 'report' || it.kind === 'note' || it.kind === 'page' || it.kind === 'link') return true;
  if (it.kind === 'file') {
    const key = typeof it.source_key === 'string' ? it.source_key : '';
    const title = typeof it.title === 'string' ? it.title : '';
    return /\.(?:md|markdown)$/i.test(key) || /\.(?:md|markdown)$/i.test(title);
  }
  return false;
}

const ALIGN_CLASS: Record<string, string> = {
  left: 'text-start',
  center: 'text-center',
  right: 'text-end',
};

/** Render Markdown source to safe HTML for embedding in a Memex web page. */
export function renderMarkdown(src: string, opts: MarkdownOptions = {}): string {
  const citationCount = Math.max(0, Math.trunc(opts.citationCount ?? 0));
  let inLink = 0;

  const instance = new Marked({
    gfm: true,
    breaks: false,
    pedantic: false,
    async: false,
  });

  if (citationCount > 0) {
    instance.use({
      extensions: [{
        name: 'citation',
        level: 'inline',
        start(text: string) {
          const idx = text.indexOf('[');
          return idx >= 0 ? idx : undefined;
        },
        tokenizer(text: string) {
          const m = /^\[(\d+)\](?!\(|\[)/.exec(text);
          if (!m) return undefined;
          const n = Number(m[1]);
          if (!Number.isInteger(n) || n < 1 || n > citationCount) return undefined;
          return { type: 'citation', raw: m[0], n };
        },
        renderer(token: Tokens.Generic) {
          const n = Number(token.n);
          if (inLink > 0) return `[${n}]`;
          return `<a href="#cite-${n}" class="memex-cite">[${n}]</a>`;
        },
      }],
    });
  }

  instance.use({
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag) {
        return escHtml(text);
      },
      code({ text, lang }: Tokens.Code) {
        const cleanLang = typeof lang === 'string' ? lang.trim().match(/^[a-zA-Z0-9_-]{1,32}$/)?.[0] : undefined;
        const cls = cleanLang ? ` class="language-${cleanLang}"` : '';
        return `<pre class="memex-pre"><code${cls}>${escHtml(text)}</code></pre>\n`;
      },
      heading({ tokens, depth }: Tokens.Heading) {
        const level = Math.min(6, Math.max(1, Math.trunc(depth)));
        return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
      },
      table(token: Tokens.Table) {
        let headCells = '';
        for (const cell of token.header) headCells += this.tablecell(cell);
        const header = `<thead><tr>${headCells}</tr></thead>`;
        let bodyRows = '';
        for (const row of token.rows) {
          let rowCells = '';
          for (const cell of row) rowCells += this.tablecell(cell);
          bodyRows += `<tr>${rowCells}</tr>`;
        }
        const body = bodyRows ? `<tbody>${bodyRows}</tbody>` : '';
        return `<div class="table-responsive mb-3"><table class="table table-vcenter table-sm card-table">${header}${body}</table></div>\n`;
      },
      tablecell(cell: Tokens.TableCell) {
        const tag = cell.header ? 'th' : 'td';
        const alignCls = cell.align && cell.align in ALIGN_CLASS ? ` class="${ALIGN_CLASS[cell.align]}"` : '';
        return `<${tag}${alignCls}>${this.parser.parseInline(cell.tokens)}</${tag}>`;
      },
      checkbox({ checked }: Tokens.Checkbox) {
        return `<input class="form-check-input me-1" type="checkbox" disabled${checked ? ' checked' : ''}>`;
      },
      link({ href, title, text, tokens, autolink }: Tokens.Link) {
        inLink++;
        let label: string;
        try {
          label = autolink ? escHtml(text) : this.parser.parseInline(tokens);
        } finally {
          inLink--;
        }
        const safe = safeHref(href);
        if (!safe) return label;
        const titleAttr = title ? ` title="${escHtml(title)}"` : '';
        return `<a href="${escHtml(safe)}"${titleAttr} rel="noopener noreferrer">${label}</a>`;
      },
      image({ href, title, text, tokens }: Tokens.Image) {
        const rawAlt = tokens?.length ? this.parser.parseInline(tokens, this.parser.textRenderer) : text;
        const alt = escHtml((rawAlt ?? '').trim() || 'image');
        const safe = safeHref(href);
        if (!safe || inLink > 0) return `[image: ${alt}]`;
        const titleAttr = title ? ` title="${escHtml(title)}"` : '';
        return `<a href="${escHtml(safe)}"${titleAttr} rel="noopener noreferrer">[image: ${alt}]</a>`;
      },
    },
  });

  return instance.parse(src, { async: false });
}
