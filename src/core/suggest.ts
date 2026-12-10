// M31 part B: suggest categories from what has none (or only weak ones). Counting is free; one chat call
// through #ai only on the admin's go. Only each item's AI title and the first sentence of its AI summary
// go out, never its body. The answer is untrusted text: checked, stored as proposals, never applied by
// itself. Design: /var/tmp/mx-w1/m31-design.md §7.
import { createHash } from 'node:crypto';
import type { Store } from '../storage/db.js';
import { ELIGIBLE_SQL, UNCATEGORIZED_SQL, LOW_SQL } from './recategorize.js';
import { loadCategories, formatCategoriesYaml, parseCategoriesYaml } from './categories.js';
import { SUGGEST_CATEGORIES, id as instrId } from '../models/instructions.js';
import { firstSentence } from '../models/guard.js';

export const SUGGEST_LIMIT = 300;
export const PROPOSALS_META_KEY = 'category_proposals';
const SENTENCE_CHARS = 300;

export type SuggestMode = 'new' | 'expand';
/** A category's main-category count and its share of all items (archived left out). */
export interface CategoryStat { name: string; count: number; share: number }
/** A category holding more than about this share is one an expansion may split. */
export const SPLIT_SHARE = 0.3;

export interface SuggestSelection {
  mode: SuggestMode; uncategorized: number; low: number; with_summary: number; not_summarized: number;
  ids: number[]; lines: string[]; key: string; categories: Record<string, string>; stats: CategoryStat[]; big: string[];
}

/** Every stored category's count as the main (first) category of an item, and its share of all items. */
export async function categoryStats(store: Store, categories: Record<string, string>): Promise<CategoryStat[]> {
  const r = await store.db.query<{ name: string; n: number; total: number }>(
    `select i.extra #> '{enrich,categorize,list}' -> 0 ->> 'category' name, count(*)::int n, sum(count(*)) over ()::int total
     from items i where i.archived_at is null group by 1`);
  const total = Number(r.rows[0]?.total ?? 0);
  const by = new Map(r.rows.filter(x => x.name).map(x => [x.name, Number(x.n)]));
  return Object.keys(categories).map(name => {
    const count = by.get(name) ?? 0;
    return { name, count, share: total ? Number((count / total).toFixed(3)) : 0 };
  });
}

const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The items a suggestion is made from, all eligible (part A's rule) and with an AI summary, at most 300:
 * - mode new, no ids: uncategorized or low, newest first;
 * - mode expand, no ids: items whose main category holds more than 30% of all items, newest first;
 * - ids (the first N of a feed query, in its order): those of them, in that order, in either mode.
 */
export async function selectForSuggest(store: Store, o: { ids?: number[]; mode?: SuggestMode } = {}): Promise<SuggestSelection> {
  const mode: SuggestMode = o.mode ?? 'new';
  const categories = await loadCategories(store);
  const stats = await categoryStats(store, categories);
  const big = stats.filter(s => s.share > SPLIT_SHARE).map(s => s.name);
  const params: unknown[] = [];
  let where: string, order: string;
  if (o.ids) { params.push(o.ids); where = `i.id = any($1::bigint[])`; order = `array_position($1::bigint[], i.id)`; }
  else if (mode === 'expand') { params.push(big); where = `(i.extra #> '{enrich,categorize,list}' -> 0 ->> 'category') = any($1::text[])`; order = 'i.id desc'; }
  else { where = `(${UNCATEGORIZED_SQL} or ${LOW_SQL})`; order = 'i.id desc'; }
  const counts = (await store.db.query<{ u: number; l: number; s: number }>(
    `select count(*) filter (where ${UNCATEGORIZED_SQL})::int u, count(*) filter (where ${LOW_SQL})::int l,
            count(*) filter (where coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> '')::int s, count(*)::int n
     from items i left join sources s on s.name = i.source where ${ELIGIBLE_SQL} and ${where}`, params)).rows[0] as any;
  const rows = (await store.db.query<{ id: number; t: string | null; s: string; c: string | null }>(
    `select i.id, i.extra #>> '{enrich,summarize,title}' t, i.extra #>> '{enrich,summarize,summary}' s, i.extra #> '{enrich,categorize,list}' -> 0 ->> 'category' c
     from items i left join sources s on s.name = i.source
     where ${ELIGIBLE_SQL} and ${where} and coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> ''
     order by ${order} limit ${SUGGEST_LIMIT}`, params)).rows;
  const ids = rows.map(r => Number(r.id));
  const lines = rows.map(r => {
    const title = one(r.t);
    const sentence = one(firstSentence(one(r.s))).slice(0, SENTENCE_CHARS);
    return `#${Number(r.id)} ${mode === 'expand' && r.c ? `[${r.c}] ` : ''}${title ? `${title} — ` : ''}${sentence}`;
  });
  const key = createHash('sha256').update(mode).update('\n').update(ids.join(',')).update('\n').update(formatCategoriesYaml(categories)).update('\n')
    .update(stats.map(s => `${s.name}:${s.count}`).join(',')).update('\n').update(instrId(SUGGEST_CATEGORIES)).digest('hex');
  return { mode, uncategorized: Number(counts.u), low: Number(counts.l), with_summary: Number(counts.s), not_summarized: Number(counts.n) - Number(counts.s),
    ids, lines, key, categories, stats, big };
}

/** The user message of the call: the mode, the current categories with count and share, one line per item. */
export function suggestInput(sel: Pick<SuggestSelection, 'categories' | 'lines' | 'mode' | 'stats'>): string {
  const st = new Map(sel.stats.map(s => [s.name, s]));
  const cats = Object.entries(sel.categories).map(([k, v]) => {
    const s = st.get(k);
    return `- ${k}: ${one(v)} (${s?.count ?? 0} items, ${Math.round((s?.share ?? 0) * 100)}%)`;
  }).join('\n');
  return `Mode: ${sel.mode}\n\nCurrent categories:\n${cats}\n\nItems (id, ${sel.mode === 'expand' ? '[main category], ' : ''}AI title — first sentence of the AI summary):\n${sel.lines.join('\n')}`;
}

export type ProposalState = 'open' | 'accepted' | 'rejected' | 'applied';
export interface Proposal { id: string; name: string; description: string; examples: number[]; estimated_count: number | null; state: ProposalState }
export interface RenameProposal { id: string; from: string[]; to: string; kind: 'rename' | 'merge'; state: ProposalState }
/** Split a category that holds too much into narrower new ones; the category itself stays. */
export interface SplitProposal { id: string; category: string; into: { name: string; description: string; examples: number[] }[]; state: ProposalState }
export interface Proposals {
  key: string; at: string; model: string; cost_usd: number; sent: number[];
  proposals: Proposal[]; renames: RenameProposal[]; splits?: SplitProposal[]; mode?: SuggestMode; dropped: string[];
}

/** A name and description pass the same rules as a saved category list. */
export function checkCategory(name: string, description: string): string | null {
  const r = parseCategoriesYaml(formatCategoriesYaml({ [name]: description }));
  if (!r.ok) return r.error;
  if (!(name in r.categories)) return 'the name changes when saved';
  return null;
}

/**
 * The model's answer, checked: JSON; 3–10 new categories (name rules as a saved list, not already used,
 * unique, description ≤ 200 chars, example ids only from the items sent); renames and merges of stored
 * categories only. What fails is dropped and named in `dropped`. Throws when the answer is not JSON.
 */
export function checkProposals(text: string, categories: Record<string, string>, sent: number[], o: { mode?: SuggestMode; stats?: CategoryStat[] } = {}): Omit<Proposals, 'key' | 'at' | 'model' | 'cost_usd' | 'sent'> {
  const raw = String(text ?? '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  let d: any;
  try { d = JSON.parse(raw.slice(a, b + 1)); } catch { throw new Error('the answer is not JSON'); }
  if (!d || typeof d !== 'object') throw new Error('the answer is not a JSON object');
  const dropped: string[] = [];
  const sentSet = new Set(sent);
  const known = new Set(Object.keys(categories));
  const proposals: Proposal[] = [];
  for (const p of Array.isArray(d.proposals) ? d.proposals : []) {
    const name = one(p?.name), description = one(p?.description);
    if (proposals.length >= 10) { dropped.push(`${name.slice(0, 40)}: more than 10 proposals`); continue; }
    const bad = !name ? 'no name' : known.has(name) ? 'already a category' : proposals.some(x => x.name === name) ? 'proposed twice'
      : !description ? 'no description' : description.length > 200 ? 'description over 200 characters' : checkCategory(name, description);
    if (bad) { dropped.push(`${name.slice(0, 40) || '(no name)'}: ${bad}`); continue; }
    const ex = (Array.isArray(p.examples) ? p.examples : []).map((x: unknown) => Number(String(x).replace(/^#/, '')));
    const examples = [...new Set(ex.filter((x: number) => sentSet.has(x)))] as number[];
    if (examples.length < ex.length) dropped.push(`${name}: example ids not among the items sent were removed`);
    const n = Number(p.estimated_count);
    proposals.push({ id: `p${proposals.length + 1}`, name, description, examples: examples.slice(0, 10), estimated_count: Number.isFinite(n) && n >= 0 ? Math.round(n) : null, state: 'open' });
  }
  if ((o.mode ?? 'new') === 'new' && proposals.length < 3) dropped.push(`only ${proposals.length} usable proposals (3 to 10 asked)`);
  // splits (expand): a stored category over about 30% (25% accepted: "about"), into 2 to 5 new names
  const splits: SplitProposal[] = [];
  const shares = new Map((o.stats ?? []).map(s => [s.name, s.share]));
  const taken = new Set(proposals.map(p => p.name));
  for (const sp of Array.isArray(d.splits) ? d.splits.slice(0, 10) : []) {
    const cat = one(sp?.category);
    const parts = Array.isArray(sp?.into) ? sp.into : [];
    let bad = !known.has(cat) ? `not a stored category: ${cat.slice(0, 40)}` : (shares.get(cat) ?? 0) < 0.25 ? `${cat} holds ${Math.round((shares.get(cat) ?? 0) * 100)}% of items, not over about 30%`
      : parts.length < 2 || parts.length > 5 ? 'a split has 2 to 5 parts' : null;
    const into: SplitProposal['into'] = [];
    for (const part of bad ? [] : parts) {
      const name = one(part?.name), description = one(part?.description);
      const why = !name ? 'no name' : known.has(name) ? 'already a category' : taken.has(name) || into.some(x => x.name === name) ? 'proposed twice'
        : !description ? 'no description' : description.length > 200 ? 'description over 200 characters' : checkCategory(name, description);
      if (why) { bad = `${name.slice(0, 40) || '(no name)'}: ${why}`; break; }
      const ex = (Array.isArray(part.examples) ? part.examples : []).map((x: unknown) => Number(String(x).replace(/^#/, '')));
      into.push({ name, description, examples: [...new Set(ex.filter((x: number) => sentSet.has(x)))].slice(0, 10) as number[] });
    }
    if (bad) { dropped.push(`split ${cat.slice(0, 40)}: ${bad}`); continue; }
    for (const x of into) taken.add(x.name);
    splits.push({ id: `s${splits.length + 1}`, category: cat, into, state: 'open' });
  }
  const renames: RenameProposal[] = [];
  const add = (from: string[], to: string, kind: 'rename' | 'merge') => {
    const f = from.map(one).filter(Boolean);
    const t = one(to);
    const unknown = f.filter(x => !known.has(x));
    const bad = !f.length || !t ? 'incomplete' : unknown.length ? `not a stored category: ${unknown.join(', ').slice(0, 60)}`
      : kind === 'rename' && f.length !== 1 ? 'a rename has one name' : f.includes(t) && f.length === 1 ? 'the same name'
      : !known.has(t) ? checkCategory(t, categories[f[0]] ?? t) : null;
    if (bad) { dropped.push(`${kind} ${f.join('+').slice(0, 40)} → ${t.slice(0, 40)}: ${bad}`); return; }
    renames.push({ id: `${kind === 'rename' ? 'r' : 'm'}${renames.filter(x => x.kind === kind).length + 1}`, from: f, to: t, kind, state: 'open' });
  };
  for (const r of Array.isArray(d.renames) ? d.renames.slice(0, 10) : []) add([r?.from], r?.to, 'rename');
  for (const m of Array.isArray(d.merges) ? d.merges.slice(0, 10) : []) add(Array.isArray(m?.from) ? m.from : [m?.from], m?.to, 'merge');
  return { proposals, renames, splits, ...(o.mode ? { mode: o.mode } : {}), dropped };
}

export async function storedProposals(store: Store): Promise<Proposals | null> {
  const raw = await store.getMeta(PROPOSALS_META_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw) as Proposals; } catch { return null; }
}

export async function saveProposals(store: Store, p: Proposals): Promise<void> {
  await store.setMeta(PROPOSALS_META_KEY, JSON.stringify(p));
}
