// Local Tabler Icons helper (@tabler/icons, MIT) for Memex Web.
// One helper `icon(name, filled?)` used by feed, item page, nav, and dropdown.
// Resolution order:
//   1. <module dir>/assets/icons.json — built by `bun run build:web` into packages/memex-web/dist/assets/
//      so the standalone runner package serves icons without node_modules.
//   2. node_modules/@tabler/icons/icons/{outline,filled}/<name>.svg — used directly in dev and `bun test`.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type IconName =
  | 'star'
  | 'thumb-up'
  | 'thumb-down'
  | 'eye'
  | 'eye-off'
  | 'archive'
  | 'archive-off'
  | 'trash'
  | 'plus'
  | 'flask'
  | 'chevron-down'
  | 'mail'
  | 'message'
  | 'file-text'
  | 'world'
  | 'note'
  | 'report'
  | 'menu-2'
  | 'layout-sidebar-left-collapse'
  | 'layout-sidebar-left-expand'
  | 'search'
  | 'checks'
  | 'x'
  | 'settings'
  | 'arrows-horizontal'
  | 'external-link'
  | 'copy'
  | 'check'
  | 'help'
  | 'layout-grid'
  | 'list'
  | 'bulb'
  | 'pencil';

export const FILLED_ICONS = new Set<IconName>(['star', 'thumb-up', 'thumb-down', 'archive']);

export const ALL_ICON_KEYS: readonly { name: IconName; filled: boolean }[] = [
  { name: 'star', filled: false },
  { name: 'star', filled: true },
  { name: 'thumb-up', filled: false },
  { name: 'thumb-up', filled: true },
  { name: 'thumb-down', filled: false },
  { name: 'thumb-down', filled: true },
  { name: 'eye', filled: false },
  { name: 'eye-off', filled: false },
  { name: 'archive', filled: false },
  { name: 'archive', filled: true },
  { name: 'archive-off', filled: false },
  { name: 'trash', filled: false },
  { name: 'plus', filled: false },
  { name: 'flask', filled: false },
  { name: 'chevron-down', filled: false },
  { name: 'mail', filled: false },
  { name: 'message', filled: false },
  { name: 'file-text', filled: false },
  { name: 'world', filled: false },
  { name: 'note', filled: false },
  { name: 'report', filled: false },
  { name: 'menu-2', filled: false },
  { name: 'layout-sidebar-left-collapse', filled: false },
  { name: 'layout-sidebar-left-expand', filled: false },
  { name: 'search', filled: false },
  { name: 'checks', filled: false },
  { name: 'x', filled: false },
  { name: 'settings', filled: false },
  { name: 'arrows-horizontal', filled: false },
  { name: 'external-link', filled: false },
  { name: 'copy', filled: false },
  { name: 'check', filled: false },
  { name: 'help', filled: false },
  { name: 'layout-grid', filled: false },
  { name: 'list', filled: false },
  { name: 'bulb', filled: false },
];

const iconKey = (name: IconName, filled: boolean) => `${filled ? 'filled' : 'outline'}/${name}`;

let bundleCache: Record<string, string> | null | undefined;
const svgCache = new Map<string, string>();

function loadBundle(): Record<string, string> | null {
  if (bundleCache !== undefined) return bundleCache;
  const p = join(import.meta.dir, 'assets', 'icons.json');
  if (existsSync(p)) {
    try {
      bundleCache = JSON.parse(readFileSync(p, 'utf8')) as Record<string, string>;
      return bundleCache;
    } catch {
      bundleCache = null;
      return null;
    }
  }
  bundleCache = null;
  return null;
}

export function normalizeTablerSvg(raw: string, name: IconName, filled: boolean): string {
  const cls = `memex-icon icon-tabler-${name}${filled ? ' memex-icon-filled' : ''}`;
  return raw
    .replace(/\r?\n\s*/g, ' ')
    .replace(/\s+>/g, '>')
    .replace(/>\s+</g, '><')
    .replace(/width="24"/, 'width="16"')
    .replace(/height="24"/, 'height="16"')
    .replace(/class="[^"]*"/, `class="${cls}" aria-hidden="true" focusable="false"`)
    .trim();
}

function loadFromPackage(name: IconName, filled: boolean): string {
  const subdir = filled ? 'filled' : 'outline';
  const candidates = [
    resolve(import.meta.dir, '../../node_modules/@tabler/icons/icons', subdir, `${name}.svg`),
    resolve(process.cwd(), 'node_modules/@tabler/icons/icons', subdir, `${name}.svg`),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return normalizeTablerSvg(readFileSync(p, 'utf8'), name, filled);
  }
  throw new Error(`memex icon not found: ${subdir}/${name}.svg (searched ${candidates.join(', ')})`);
}

/** Build the pre-normalized JSON map written by `bun run build:web`. */
export function buildIconBundle(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, filled } of ALL_ICON_KEYS) {
    out[iconKey(name, filled)] = loadFromPackage(name, filled);
  }
  return out;
}

/** Render a Tabler SVG icon inline from @tabler/icons (no CDN, CSP-safe). */
export function icon(name: IconName, filled = false): string {
  const useFilled = filled && FILLED_ICONS.has(name);
  const k = iconKey(name, useFilled);
  const cached = svgCache.get(k);
  if (cached !== undefined) return cached;
  const bundle = loadBundle();
  const svg = bundle?.[k] ?? loadFromPackage(name, useFilled);
  svgCache.set(k, svg);
  return svg;
}
