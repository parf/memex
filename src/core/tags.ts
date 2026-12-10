// M33: one spelling per tag. Lowercase, trimmed, a leading '#' dropped, every run of spaces, hyphens or
// underscores one hyphen: "Machine Learning", "machine--learning" and "#machine_learning" are one tag.
// The same function runs at write (enrich), in the start backfill, and on a requested tag filter (W2).

export const TAG_MAX = 30;

export function normTag(s: string): string {
  return String(s ?? '').normalize('NFKC').toLowerCase().trim()
    .replace(/^#+/, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TAG_MAX)
    .replace(/-+$/, '');
}

/** Normalised, without empties and repeats, in their first order. */
export function normTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const n = normTag(t);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
