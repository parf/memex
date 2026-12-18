// M48 (D71): a source sets the category of its items. The source's settings.categories and
// optional settings.category_rules (folder prefix → category ids) determine what every item
// of the source is filed under. Mode: 'fixed' (default) replaces the model's; 'add' merges.
import type { CatEntry } from './catlist.js';

export interface SourceCategorySettings {
  categories?: string[];
  category_rules?: Record<string, string[]>;
  category_mode?: 'fixed' | 'add';
}

export interface SourceCats { categories: string[]; mode: 'fixed' | 'add' }

/**
 * Resolve the source's category setting for an item. For folder sources, `category_rules`
 * maps path prefixes to category lists; the longest matching prefix wins. Falls back to the
 * source-level `categories`. Returns null when the source has no category setting.
 */
export function resolveSourceCategories(settings: SourceCategorySettings | null | undefined, itemPath?: string | null): SourceCats | null {
  if (!settings) return null;
  const mode: 'fixed' | 'add' = settings.category_mode === 'add' ? 'add' : 'fixed';
  const rules = settings.category_rules;
  if (rules && typeof rules === 'object' && itemPath) {
    let best = '';
    let bestCats: string[] | null = null;
    for (const [prefix, cats] of Object.entries(rules)) {
      if (Array.isArray(cats) && cats.length && itemPath.startsWith(prefix) && prefix.length > best.length) {
        best = prefix;
        bestCats = cats.filter(c => typeof c === 'string' && c);
      }
    }
    if (bestCats && bestCats.length) return { categories: bestCats, mode };
  }
  const cats = settings.categories;
  if (Array.isArray(cats) && cats.length) {
    const valid = cats.filter(c => typeof c === 'string' && c);
    if (valid.length) return { categories: valid, mode };
  }
  return null;
}

/** Build category list entries from a source setting, all at weight 1 with by:'source'. */
export function sourceCatEntries(cats: string[]): CatEntry[] {
  return cats.map(category => ({ category, weight: 1, by: 'source' }));
}

/** Merge source categories with model categories: source first at weight 1, model entries that are not in the source follow. */
export function mergeSourceAndModel(sourceCats: string[], modelList: CatEntry[]): CatEntry[] {
  const sourceSet = new Set(sourceCats);
  const src = sourceCatEntries(sourceCats);
  const model = modelList.filter(e => !sourceSet.has(e.category));
  return [...src, ...model];
}
