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

export interface SuggestSelection {
  uncategorized: number; low: number; with_summary: number; not_summarized: number;
  ids: number[]; lines: string[]; key: string; categories: Record<string, string>;
}

const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The items a suggestion is made from: eligible, uncategorized or low, with an AI summary; newest first, at most 300. */
export async function selectForSuggest(store: Store): Promise<SuggestSelection> {
  const counts = (await store.db.query<{ u: number; l: number; s: number }>(
    `select count(*) filter (where ${UNCATEGORIZED_SQL})::int u, count(*) filter (where ${LOW_SQL})::int l,
            count(*) filter (where coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> '')::int s
     from items i join sources s on s.name = i.source where ${ELIGIBLE_SQL} and (${UNCATEGORIZED_SQL} or ${LOW_SQL})`)).rows[0];
  const rows = (await store.db.query<{ id: number; t: string | null; s: string }>(
    `select i.id, i.extra #>> '{enrich,summarize,title}' t, i.extra #>> '{enrich,summarize,summary}' s
     from items i join sources s on s.name = i.source
     where ${ELIGIBLE_SQL} and (${UNCATEGORIZED_SQL} or ${LOW_SQL}) and coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> ''
     order by i.id desc limit ${SUGGEST_LIMIT}`)).rows;
  const ids = rows.map(r => Number(r.id));
  const lines = rows.map(r => {
    const title = one(r.t);
    const sentence = one(firstSentence(one(r.s))).slice(0, SENTENCE_CHARS);
    return `#${Number(r.id)} ${title ? `${title} — ` : ''}${sentence}`;
  });
  const categories = await loadCategories(store);
  const key = createHash('sha256').update([...ids].sort((a, b) => a - b).join(',')).update('\n').update(formatCategoriesYaml(categories)).update('\n').update(instrId(SUGGEST_CATEGORIES)).digest('hex');
  return { uncategorized: Number(counts.u), low: Number(counts.l), with_summary: Number(counts.s), not_summarized: Number(counts.u) + Number(counts.l) - Number(counts.s),
    ids, lines, key, categories };
}

/** The user message of the call: the current categories and one line per item. */
export function suggestInput(sel: Pick<SuggestSelection, 'categories' | 'lines'>): string {
  const cats = Object.entries(sel.categories).map(([k, v]) => `- ${k}: ${one(v)}`).join('\n');
  return `Current categories:\n${cats}\n\nItems (id, AI title — first sentence of the AI summary):\n${sel.lines.join('\n')}`;
}

export type ProposalState = 'open' | 'accepted' | 'rejected' | 'applied';
export interface Proposal { id: string; name: string; description: string; examples: number[]; estimated_count: number | null; state: ProposalState }
export interface RenameProposal { id: string; from: string[]; to: string; kind: 'rename' | 'merge'; state: ProposalState }
export interface Proposals {
  key: string; at: string; model: string; cost_usd: number; sent: number[];
  proposals: Proposal[]; renames: RenameProposal[]; dropped: string[];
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
export function checkProposals(text: string, categories: Record<string, string>, sent: number[]): Omit<Proposals, 'key' | 'at' | 'model' | 'cost_usd' | 'sent'> {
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
  if (proposals.length < 3) dropped.push(`only ${proposals.length} usable proposals (3 to 10 asked)`);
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
  return { proposals, renames, dropped };
}

export async function storedProposals(store: Store): Promise<Proposals | null> {
  const raw = await store.getMeta(PROPOSALS_META_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw) as Proposals; } catch { return null; }
}

export async function saveProposals(store: Store, p: Proposals): Promise<void> {
  await store.setMeta(PROPOSALS_META_KEY, JSON.stringify(p));
}
