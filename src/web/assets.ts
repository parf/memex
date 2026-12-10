// Local static assets for Memex Web (M26 T1, D50): Tabler CSS/JS from @tabler/core (MIT) plus
// a tiny Memex stylesheet. Served locally with no CDN and no remote fonts.
// Resolution order:
//   1. <module dir>/assets/<file> — populated by `bun run build:web` into packages/memex-web/dist/assets/
//      so the runner package (which only sees its own directory) serves assets without node_modules.
//   2. node_modules/@tabler/core/dist/<subdir>/<file> — used directly in dev and `bun test`.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface AssetSpec {
  contentType: string;
  body: () => string | Uint8Array<ArrayBuffer>;
}

const MEMEX_CSS = `.memex-body {
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--tblr-font-sans-serif);
  font-size: 0.9375rem;
  line-height: 1.6;
  border-left: 3px solid var(--tblr-border-color);
  padding-left: 1rem;
  background: transparent;
}
.memex-pre {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.85rem;
}
.memex-inline {
  display: inline;
}
.memex-hero-svg {
  width: 100%;
  max-width: 320px;
  height: auto;
  display: block;
}
.memex-login-cmd {
  display: block;
  padding: 0.5rem 0.75rem;
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
  font-size: 0.8125rem;
  word-break: break-all;
}
.memex-user-menu {
  position: relative;
}
.memex-user-menu > summary {
  list-style: none;
  cursor: pointer;
}
.memex-user-menu > summary::-webkit-details-marker {
  display: none;
}
.memex-user-menu[open] > .memex-user-dropdown {
  display: block;
  position: absolute;
  right: 0;
  top: calc(100% + 0.25rem);
  min-width: 11rem;
  z-index: 1050;
}
.memex-user-menu:not([open]) > .memex-user-dropdown {
  display: none;
}
.memex-md {
  font-size: 0.9375rem;
  line-height: 1.65;
  word-break: break-word;
}
.memex-md > :last-child {
  margin-bottom: 0;
}
.memex-md h1, .memex-md h2, .memex-md h3, .memex-md h4, .memex-md h5, .memex-md h6 {
  margin-top: 1.25rem;
  margin-bottom: 0.5rem;
  font-weight: 600;
}
.memex-md > h1:first-child, .memex-md > h2:first-child, .memex-md > h3:first-child {
  margin-top: 0;
}
.memex-md h1 { font-size: 1.4rem; }
.memex-md h2 { font-size: 1.2rem; }
.memex-md h3 { font-size: 1.05rem; }
.memex-md blockquote {
  border-left: 3px solid var(--tblr-border-color);
  padding-left: 1rem;
  margin: 0.75rem 0;
  color: var(--tblr-secondary);
}
.memex-md pre {
  padding: 0.75rem 1rem;
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
  overflow-x: auto;
}
.memex-md code {
  font-size: 0.85em;
}
.memex-md .memex-cite {
  font-size: 0.8em;
  vertical-align: super;
  text-decoration: none;
  font-weight: 600;
}
.memex-brand-mark {
  display: block;
  flex-shrink: 0;
}
.memex-icon {
  display: inline-block;
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  vertical-align: -0.125em;
}
.memex-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
}
.memex-card-actions {
  opacity: 0;
  transition: opacity 0.12s ease-in-out;
}
.list-group-item:hover .memex-card-actions,
.list-group-item:focus-within .memex-card-actions,
.memex-card-actions:focus-within {
  opacity: 1;
}
@media (hover: none) {
  .memex-card-actions {
    opacity: 1;
  }
}
`;

const MEMEX_JS = `// Self-hosted progressive enhancement for Memex Web (script-src 'self', no inline handlers).
document.addEventListener('change', function (e) {
  var t = e.target;
  if (!(t instanceof HTMLElement) || !t.matches('[data-autosubmit]')) return;
  var form = t.closest('form');
  if (!form) return;
  if (typeof form.requestSubmit === 'function') form.requestSubmit();
  else form.submit();
});
`;

function loadTablerFile(subdir: 'css' | 'js', filename: string): string {
  const candidates = [
    join(import.meta.dir, 'assets', filename),
    resolve(import.meta.dir, '../../node_modules/@tabler/core/dist', subdir, filename),
    resolve(process.cwd(), 'node_modules/@tabler/core/dist', subdir, filename),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, 'utf8');
  }
  throw new Error(`memex web asset not found: ${filename} (searched ${candidates.join(', ')})`);
}

function loadLocalAsset(filename: string): Uint8Array<ArrayBuffer> {
  const candidates = [
    join(import.meta.dir, 'assets', filename),
    resolve(process.cwd(), 'src/web/assets', filename),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      const raw = readFileSync(p);
      const out = new Uint8Array(raw.byteLength);
      out.set(raw);
      return out;
    }
  }
  throw new Error(`memex web asset not found: ${filename} (searched ${candidates.join(', ')})`);
}

const cache = new Map<string, string | Uint8Array<ArrayBuffer>>();

const ASSETS: Record<string, AssetSpec> = {
  'tabler.min.css': {
    contentType: 'text/css; charset=utf-8',
    body: () => loadTablerFile('css', 'tabler.min.css'),
  },
  'tabler.min.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => loadTablerFile('js', 'tabler.min.js'),
  },
  'memex.css': {
    contentType: 'text/css; charset=utf-8',
    body: () => MEMEX_CSS,
  },
  'memex-mark.svg': {
    contentType: 'image/svg+xml; charset=utf-8',
    body: () => loadLocalAsset('memex-mark.svg'),
  },
  'apple-touch-icon.png': {
    contentType: 'image/png',
    body: () => loadLocalAsset('apple-touch-icon.png'),
  },
  'memex.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => MEMEX_JS,
  },
};

export function serveAsset(pathname: string): Response | null {
  if (!pathname.startsWith('/assets/')) return null;
  const name = pathname.slice('/assets/'.length);
  const spec = Object.prototype.hasOwnProperty.call(ASSETS, name) ? ASSETS[name] : undefined;
  if (!spec) return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  let body = cache.get(name);
  if (body === undefined) {
    body = spec.body();
    cache.set(name, body);
  }
  return new Response(body, {
    headers: {
      'content-type': spec.contentType,
      'cache-control': 'private, max-age=3600',
    },
  });
}
