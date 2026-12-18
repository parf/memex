// M30: an item's category is a list with weights (design: W5, approved with the owner's answers).
// Kept in `extra.enrich.categorize.list`, highest first; `category` stays as the first entry (or null).
// The model's probabilities are normalised over the known categories and cut at 0.30, with no second
// normalising, so a weight is the model's real share; a person's choice is pinned first at 1.0.

export interface CatEntry { category: string; weight: number; by_person?: string; by?: string }

/** The cut: an entry below this share is not kept. */
export const CAT_MIN = 0.30;
/** An old model-chosen item with no stored probabilities: visibly "not sure". */
export const CAT_UNSCORED = 0.5;

const round2 = (x: number) => Math.round(x * 100) / 100;
const byWeight = (a: CatEntry, b: CatEntry) => b.weight - a.weight || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0);

/**
 * The list from the model's probabilities: over the known categories only, normalised to 1, entries
 * below 0.30 dropped (at most three remain), rounded to two decimals, highest first. A person's
 * choice, when given, goes first at 1.0 and the model's other entries follow.
 */
export function categoryList(scores: Record<string, unknown> | null | undefined, known: readonly string[], person?: { category: string; by: string }): CatEntry[] {
  const knownSet = new Set(known);
  const kept = Object.entries(scores ?? {})
    .filter(([k, v]) => knownSet.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) as [string, number][];
  const sum = kept.reduce((a, [, v]) => a + v, 0);
  const model = sum > 0
    ? kept.map(([category, v]) => ({ category, share: v / sum })).filter(x => x.share >= CAT_MIN).map(x => ({ category: x.category, weight: round2(x.share) })).sort(byWeight)
    : [];
  return person ? pin(model, person) : model;
}

/** A person's choice first at 1.0; the model's entries (never a person's) other than it behind. */
export function pin(list: readonly CatEntry[], person: { category: string; by: string }): CatEntry[] {
  const rest = list.filter(e => !e.by_person && e.category !== person.category).map(e => ({ category: e.category, weight: e.weight }));
  return [{ category: person.category, weight: 1, by_person: person.by }, ...rest.sort(byWeight)];
}

/**
 * The list of a stored `categorize` object. Its `list` when it has one; otherwise the old form read the
 * way the backfill reads it: a person's choice at 1.0, model probabilities through categoryList, a
 * model choice with no probabilities at 0.5.
 */
export function listOf(c: any, known?: readonly string[]): CatEntry[] {
  if (!c || typeof c !== 'object') return [];
  if (Array.isArray(c.list)) {
    return c.list.filter((e: any) => e && typeof e.category === 'string' && typeof e.weight === 'number')
      .map((e: any) => ({ category: e.category, weight: e.weight, ...(typeof e.by_person === 'string' && e.by_person ? { by_person: e.by_person } : {}), ...(typeof e.by === 'string' && e.by ? { by: e.by } : {}) }));
  }
  const cat = typeof c.category === 'string' && c.category ? c.category : null;
  const by = typeof c.by_person === 'string' && c.by_person && c.by_person !== 'false' ? c.by_person : null;
  if (cat && by) return [{ category: cat, weight: 1, by_person: by }];
  if (c.scores && typeof c.scores === 'object') return categoryList(c.scores, known ?? Object.keys(c.scores));
  return cat ? [{ category: cat, weight: CAT_UNSCORED }] : [];
}
