// Predefined categories (M26 T3b): stored in the `meta` table as JSON, defaulting to
// DEFAULT_LABELS.category when unset. Edited as YAML with strict validation and impact preview.
import { DEFAULT_LABELS } from '../models/instructions.js';
import type { Store } from '../storage/db.js';
import { visibleSql } from '../storage/items.js';
import type { Principal } from './model.js';

export type CategoryMap = Record<string, string>;

export const CATEGORIES_META_KEY = 'categories';
const MAX_YAML_CHARS = 32_768;
const MAX_CATEGORIES = 100;
const MAX_NAME_CHARS = 50;
const MAX_DESC_CHARS = 300;

export function defaultCategories(): CategoryMap {
  return { ...DEFAULT_LABELS.category };
}

/** Load the stored category map, falling back to the built-in defaults when unset. */
export async function loadCategories(store: Pick<Store, 'getMeta'>): Promise<CategoryMap> {
  const raw = await store.getMeta(CATEGORIES_META_KEY);
  if (!raw) return defaultCategories();
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultCategories();
    const out: CategoryMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) out[k] = v;
    }
    return Object.keys(out).length ? out : defaultCategories();
  } catch {
    return defaultCategories();
  }
}

/** Known category names: from stored settings when a store is passed, else built-in defaults. */
export async function knownCategories(store?: Pick<Store, 'getMeta'>): Promise<string[]> {
  return Object.keys(store ? await loadCategories(store) : DEFAULT_LABELS.category);
}

const NEEDS_QUOTE = /(?:^[\s&*!|>'"%@`{[\],?#-]|\s$|:\s|:$|\s#|[\r\n\t]|^(?:true|false|null|yes|no|on|off|~|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)$)/i;

function yamlScalar(s: string): string {
  return !s || NEEDS_QUOTE.test(s) ? JSON.stringify(s) : s;
}

/** Render a category map as clean, round-trippable YAML. */
export function formatCategoriesYaml(cats: CategoryMap): string {
  return Object.entries(cats).map(([k, v]) => `${yamlScalar(k)}: ${yamlScalar(v)}`).join('\n') + '\n';
}

/** Find duplicate top-level YAML keys (Bun.YAML.parse silently overwrites duplicates). */
function findDuplicateTopLevelKey(yamlText: string): string | null {
  const seen = new Set<string>();
  for (const line of yamlText.split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || /^\s*#/.test(line) || line === '---' || line === '...') continue;
    let key: string | null = null;
    if (line.startsWith('"')) {
      const m = line.match(/^"((?:\\.|[^"\\])*)"\s*:/);
      if (m) { try { key = JSON.parse(`"${m[1]}"`); } catch { key = m[1]; } }
    } else if (line.startsWith("'")) {
      const m = line.match(/^'((?:''|[^'])*)'\s*:/);
      if (m) key = m[1].replace(/''/g, "'");
    } else {
      const idx = line.indexOf(':');
      if (idx > 0 && (idx + 1 === line.length || /\s/.test(line[idx + 1]))) key = line.slice(0, idx).trim();
    }
    if (key !== null) {
      if (seen.has(key)) return key;
      seen.add(key);
    }
  }
  return null;
}

/** Reject YAML anchors (&name) and aliases (*name) outside quoted strings and comments before parsing. */
function hasYamlAnchorOrAlias(yamlText: string): boolean {
  for (const line of yamlText.split(/\r?\n/)) {
    let unquoted = '';
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (ch === '#') break;
      if (ch === '"') {
        i++;
        while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
        i++;
        unquoted += ' ';
        continue;
      }
      if (ch === "'") {
        i++;
        while (i < line.length) {
          if (line[i] === "'" && line[i + 1] === "'") { i += 2; continue; }
          if (line[i] === "'") { i++; break; }
          i++;
        }
        unquoted += ' ';
        continue;
      }
      unquoted += ch;
      i++;
    }
    if (/(?:^|[\s:\[,{])[&*][^\s,\[\]{}#]+/.test(unquoted)) return true;
  }
  return false;
}

export type ParseCategoriesResult =
  | { ok: true; categories: CategoryMap }
  | { ok: false; error: string };

/** Parse and strictly validate a YAML mapping of category name -> description. */
export function parseCategoriesYaml(yamlText: string): ParseCategoriesResult {
  if (typeof yamlText !== 'string' || !yamlText.trim()) return { ok: false, error: 'categories YAML cannot be empty' };
  if (yamlText.length > MAX_YAML_CHARS) return { ok: false, error: `categories YAML is too large (max ${MAX_YAML_CHARS} characters)` };
  if (hasYamlAnchorOrAlias(yamlText)) return { ok: false, error: 'YAML anchors and aliases are not allowed' };

  const dup = findDuplicateTopLevelKey(yamlText);
  if (dup !== null) return { ok: false, error: `duplicate category "${dup}"` };

  let parsed: unknown;
  try {
    parsed = (globalThis as any).Bun.YAML.parse(yamlText);
  } catch (e) {
    return { ok: false, error: `invalid YAML: ${String((e as Error)?.message ?? e).slice(0, 160)}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'categories must be a YAML mapping of name: description' };
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (!entries.length) return { ok: false, error: 'at least one category is required' };
  if (entries.length > MAX_CATEGORIES) return { ok: false, error: `at most ${MAX_CATEGORIES} categories are allowed` };

  const out: CategoryMap = {};
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim();
    if (!key) return { ok: false, error: 'category names must be non-empty' };
    if (key !== rawKey) return { ok: false, error: `category "${key}" must not have leading or trailing spaces` };
    if (key.length > MAX_NAME_CHARS) return { ok: false, error: `category "${key.slice(0, 20)}…" is too long (max ${MAX_NAME_CHARS} characters)` };
    if (/[\x00-\x1f\x7f:/]/.test(key)) return { ok: false, error: `category "${key}" contains invalid characters` };
    if (key in out) return { ok: false, error: `duplicate category "${key}"` };

    if (typeof rawVal !== 'string') return { ok: false, error: `description for "${key}" must be text` };
    const desc = rawVal.trim();
    if (!desc) return { ok: false, error: `description for "${key}" must be non-empty` };
    if (desc.length > MAX_DESC_CHARS) return { ok: false, error: `description for "${key}" is too long (max ${MAX_DESC_CHARS} characters)` };
    if (/[\x00-\x1f\x7f]/.test(desc)) return { ok: false, error: `description for "${key}" must be a single line of plain text` };
    out[key] = desc;
  }

  return { ok: true, categories: out };
}

export interface CategoryPreview {
  removed: string[];
  affected_items: number;
  by_category: Record<string, number>;
}

/**
 * Count the non-archived items the caller may see that list a category which would no longer exist
 * under `next` (M30: any entry of the list, not only the first). The same visibility filter as the feed
 * and search: hidden items are not counted. `by_category` counts list entries, so an item listing two
 * removed categories counts under both and once in `affected_items`.
 */
export async function previewCategoryImpact(store: Store, p: Principal, next: CategoryMap): Promise<CategoryPreview> {
  const cur = await loadCategories(store);
  const params: unknown[] = [];
  const vis = visibleSql(p, params, 'i');
  const r = await store.db.query<{ id: number; cat: string }>(
    `select i.id, e->>'category' as cat
     from items i, jsonb_array_elements(case when jsonb_typeof(i.extra #> '{enrich,categorize,list}') = 'array' then i.extra #> '{enrich,categorize,list}' else '[]'::jsonb end) e
     where ${vis} and i.archived_at is null and coalesce(e->>'category', '') <> ''`,
    params,
  );
  const by_category: Record<string, number> = {};
  const items = new Set<number>();
  for (const row of r.rows) {
    if (row.cat in next) continue;
    by_category[row.cat] = (by_category[row.cat] ?? 0) + 1;
    items.add(Number(row.id));
  }
  const removed = [...new Set([
    ...Object.keys(cur).filter(k => !(k in next)),
    ...Object.keys(by_category),
  ])].sort();
  return { removed, affected_items: items.size, by_category };
}
