// M37: the rules of an IDEAs run, pure code: what goes to a model (document text is data, never instructions),
// and the check of every answer. A model's answer is never trusted: unknown numbers, names that are a category,
// a tag or too long, and text that is not a topic are dropped and counted; a quote is kept only if the document
// shows it (M36's rule, core/shown.ts). Then the step that turns checked answers into suggestions.
import { InvalidModelOutput } from '../models/guard.js';
import { normIdeaName } from '../storage/ideas.js';
import { shows } from './shown.js';

export const MAX_TOPICS = 3;          // step 1: 1 to 3 narrow topics a document
export const MAX_FIT = 4;             // step 3: 0 to 4 topics a document
export const QUOTE_MAX = 300;
export const MEANING_MAX = 300;
export const OTHER_NAMES_MAX = 5;
export const TITLE_IN_JOIN = 40;      // characters of a title beside each topic in the joining call

export type Dropped = Record<string, number>;
const drop = (d: Dropped, why: string, n = 1) => { d[why] = (d[why] ?? 0) + n; };

/** The model's JSON: the first {…} of its text; anything else is an invalid answer. */
export function jsonOf(text: string): any {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new InvalidModelOutput('the answer has no JSON object');
  try { return JSON.parse(text.slice(a, b + 1)); } catch { throw new InvalidModelOutput('the answer is not valid JSON'); }
}

/** What a name may not be: a category (a person reviews the rest; tags like "hybrid search" are good topics). */
export interface NameRules { categories: Set<string> }

const plainName = (s: string) => normIdeaName(s.replace(/^["'“”‘’\s]+|["'“”‘’.\s]+$/g, ''));

/** null when the text is a usable topic name; else why not. */
export function nameProblem(raw: unknown, r: NameRules): string | null {
  if (typeof raw !== 'string') return 'not a topic';
  const n = plainName(raw);
  if (!n) return 'not a topic';
  if (n.length > 60 || n.split(' ').length > 6) return 'too long';
  if (n.split(' ').length < 2) return 'not a topic';                       // "ai", "databases": one word is a field, not a shelf
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '+#&/-]*$/u.test(n)) return 'not a topic';   // a sentence, a list, markup
  const dashed = n.replace(/[\s_]+/g, '-');
  if (r.categories.has(n) || r.categories.has(dashed)) return 'category';
  return null;
}

/** Step 1: 1 to 3 checked topic names. */
export function checkTopics(text: string, r: NameRules, d: Dropped): string[] {
  const j = jsonOf(text);
  if (!Array.isArray(j?.topics)) throw new InvalidModelOutput('the answer has no topics list');
  const out: string[] = [];
  for (const t of j.topics) {
    const why = nameProblem(t, r);
    if (why) { drop(d, why); continue; }
    const n = plainName(t as string);
    if (!out.includes(n)) out.push(n);
  }
  if (out.length > MAX_TOPICS) drop(d, 'more than 3', out.length - MAX_TOPICS);
  return out.slice(0, MAX_TOPICS);
}

export interface ListEntry { name: string; meaning: string; other_names: string[]; own?: boolean }

/** A name the owner has: the main name and other names of an IDEA, with its state. */
export interface KnownName { id: number; norm: string; state: 'final' | 'suggested' | 'rejected' | 'archived' | 'seed' }

/**
 * Step 2: the joined list. A name or other name equal to a rejected IDEA's drops the entry (other wordings were
 * judged by the model with the rejected names in view); equal names are joined into the first entry.
 */
export function checkList(text: string, r: NameRules, known: KnownName[], d: Dropped): ListEntry[] {
  const j = jsonOf(text);
  if (!Array.isArray(j?.topics)) throw new InvalidModelOutput('the answer has no topics list');
  const rejected = new Set(known.filter(k => k.state === 'rejected').map(k => k.norm));
  const out: ListEntry[] = [];
  const byNorm = new Map<string, ListEntry>();
  for (const t of j.topics) {
    const why = nameProblem(t?.name, r);
    if (why) { drop(d, why); continue; }
    const name = plainName(t.name);
    const others: string[] = [];
    for (const o of Array.isArray(t.aka) ? t.aka : []) {
      if (nameProblem(o, r)) continue;
      const n = plainName(o);
      if (n !== name && !others.includes(n)) others.push(n);
    }
    if ([name, ...others].some(n => rejected.has(n))) { drop(d, 'rejected name'); continue; }
    const same = [name, ...others].map(n => byNorm.get(n)).find(Boolean);
    if (same) {
      for (const n of [name, ...others]) if (n !== same.name && !same.other_names.includes(n) && same.other_names.length < OTHER_NAMES_MAX) { same.other_names.push(n); byNorm.set(n, same); }
      drop(d, 'same name twice');
      continue;
    }
    const meaning = typeof t.meaning === 'string' ? t.meaning.replace(/\s+/g, ' ').trim().slice(0, MEANING_MAX) : '';
    const e: ListEntry = { name, meaning, other_names: others.slice(0, OTHER_NAMES_MAX) };
    out.push(e);
    for (const n of [name, ...e.other_names]) byNorm.set(n, e);
  }
  return out;
}

export interface Fit { n: number; quote: string | null }

/**
 * Step 3: the numbers of the topics a document belongs to (0 to 4), each with a quote kept only if the document
 * shows it. A number in `skip` was not asked (a decided pair is left out of the question) and is dropped.
 */
export function checkFit(text: string, size: number, doc: { kind: string; source_key?: string | null; title: string; body: string }, d: Dropped, skip: Set<number> = new Set()): Fit[] {
  const j = jsonOf(text);
  if (!Array.isArray(j?.topics)) throw new InvalidModelOutput('the answer has no topics list');
  const out: Fit[] = [];
  for (const t of j.topics) {
    const n = typeof t === 'number' ? t : t?.n;
    if (!Number.isInteger(n) || n < 0 || n >= size || skip.has(n)) { drop(d, 'unknown number'); continue; }
    if (out.some(f => f.n === n)) continue;
    let quote = typeof t?.quote === 'string' ? t.quote.replace(/\s+/g, ' ').trim() : '';
    if (quote && (quote.length > QUOTE_MAX || !shows(doc, quote))) { drop(d, 'quote not in the text'); quote = ''; }
    out.push({ n, quote: quote || null });
  }
  if (out.length > MAX_FIT) drop(d, 'more than 4', out.length - MAX_FIT);
  return out.slice(0, MAX_FIT);
}

// ---- step 4: the duplicates pass ----

/** A topic of the joined answer for the pass: the new list's entries, then the owner's IDEAs, with their documents. */
export interface Node { key: string; names: string[]; meaning: string; docs: Set<number>; idea?: { id: number; state: 'final' | 'suggested' } }
export interface Pair { a: number; b: number; common: number }

/** Code picks the candidates (as in the trial): many common documents, or two words of a name in common. */
/** A plain English plural folded to its singular (agents → agent, libraries → library); "class", "redis", "analysis" stay. */
export function singular(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function pickPairs(nodes: Node[]): Pair[] {
  const out: Pair[] = [];
  const words = (x: Node) => new Set(x.names.flatMap(n => n.split(' ').filter(w => w.length > 2).map(singular)));
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const A = nodes[i], B = nodes[j];
    if (A.idea && B.idea) continue;                                   // two known IDEAs: later (final against final)
    const common = [...A.docs].filter(x => B.docs.has(x)).length;
    const union = new Set([...A.docs, ...B.docs]).size;
    const jac = union ? common / union : 0;
    const inc = Math.min(A.docs.size, B.docs.size) ? common / Math.min(A.docs.size, B.docs.size) : 0;
    const wa = words(A), shared = [...words(B)].filter(w => wa.has(w)).length;
    if (jac >= 0.3 || (inc >= 0.6 && common >= 2) || shared >= 2) out.push({ a: i, b: j, common });
  }
  return out;
}

export type Verdict = { verdict: 'same' | 'part' | 'different'; keep: number };   // keep: same = the better one; part = the wider one

/** Step 4's answer: a verdict for each pair asked; an unknown pair number or a keep that is neither is dropped. */
export function checkVerdicts(text: string, pairs: Pair[], nodes: Node[], d: Dropped): Map<number, Verdict> {
  const j = jsonOf(text);
  if (!Array.isArray(j?.pairs)) throw new InvalidModelOutput('the answer has no pairs list');
  const out = new Map<number, Verdict>();
  for (const v of j.pairs) {
    const n = v?.n;
    if (!Number.isInteger(n) || n < 0 || n >= pairs.length || out.has(n)) { drop(d, 'unknown pair'); continue; }
    if (!['same', 'part', 'different'].includes(v.verdict)) { drop(d, 'unknown verdict'); continue; }
    const p = pairs[n];
    const keepName = typeof v.keep === 'string' ? plainName(v.keep) : '';
    const keep = nodes[p.a].names.includes(keepName) ? p.a : nodes[p.b].names.includes(keepName) ? p.b
      : nodes[p.a].docs.size >= nodes[p.b].docs.size ? p.a : p.b;
    out.set(n, { verdict: v.verdict, keep });
  }
  return out;
}

// ---- step 5: suggestions ----

export interface DocInfo { item: number; group: number; own: boolean }

export interface Proposal {
  name: string; other_names: string[]; meaning: string;
  docs: { item: number; quote: string | null }[];
  parent: { kind: 'new'; index: number } | { kind: 'idea'; id: number } | null;
  why: 'sources' | 'own-note';
}
export interface Assembled {
  proposals: Proposal[];
  /** documents for an IDEA the owner has (final, or a waiting suggestion): suggested pairs, how 'model' */
  add: { idea: number; item: number; quote: string | null }[];
  /** 'different' answers to remember (two known IDEAs never; a new topic is not an IDEA yet) */
  dropped: Dropped;
}

/**
 * Join the checked answers. nodes = new entries then known IDEAs (final and waiting suggestions); fits = each
 * document's numbers into nodes. Same: squashed into the kept node (a known IDEA always wins, its names stay);
 * part: the narrower is nested under the wider, one level only. A new topic is suggested with two independent
 * documents (copies and items of one parent count once) or one own note; else it is dropped as a seed.
 */
export function assemble(nodes: Node[], fits: Map<number, Fit[]>, docs: Map<number, DocInfo>, pairs: Pair[], verdicts: Map<number, Verdict>,
  decided: Set<string>, d: Dropped, notTop: Set<number> = new Set()): Assembled {
  const N = nodes.length;
  const into = Array.from({ length: N }, (_, i) => i);                  // squashed: the node it went into
  const root = (i: number): number => { while (into[i] !== i) i = into[i]; return i; };
  const parent = new Map<number, number>();
  const sorted = [...verdicts.entries()].sort((x, y) => pairs[y[0]].common - pairs[x[0]].common);
  for (const [n, v] of sorted) {
    if (v.verdict === 'different') continue;
    const p = pairs[n];
    let keep = root(v.keep), other = root(v.keep === p.a ? p.b : p.a);
    if (keep === other) continue;
    if (v.verdict === 'same') {
      if (nodes[other].idea && !nodes[keep].idea) [keep, other] = [other, keep];   // a known IDEA is never squashed away
      if (nodes[other].idea) { drop(d, 'same as two known IDEAs'); continue; }
      into[other] = keep;
      continue;
    }
    // part: `other` goes under `keep`, one level only, never a known IDEA under a new topic
    if (nodes[other].idea || parent.has(other) || parent.has(keep) || [...parent.values()].includes(other)) { drop(d, 'nesting refused'); continue; }
    parent.set(other, keep);
  }
  // documents per root node
  const per = new Map<number, Map<number, string | null>>();
  for (const [item, fs] of fits) for (const f of fs) {
    const r = root(f.n);
    const m = per.get(r) ?? new Map<number, string | null>();
    if (!m.has(item) || (!m.get(item) && f.quote)) m.set(item, f.quote);
    per.set(r, m);
  }
  const out: Assembled = { proposals: [], add: [], dropped: d };
  const indexOf = new Map<number, number>();
  // an own note that alone would carry three or more suggestions lists many things (an archive page): it carries none
  const alone = new Map<number, number>();
  const noteOf = (i: number): number | null => {
    const m = per.get(i) ?? new Map();
    const groups = new Set([...m.keys()].map(x => docs.get(x)?.group ?? x));
    if (nodes[i].idea || groups.size !== 1) return null;
    return [...groups][0] as number;
  };
  for (let i = 0; i < N; i++) if (root(i) === i) {
    const g = noteOf(i);
    if (g !== null && [...(per.get(i) ?? new Map()).keys()].some(x => docs.get(x)?.own)) alone.set(g, (alone.get(g) ?? 0) + 1);
  }
  for (let i = 0; i < N; i++) {
    if (root(i) !== i) continue;
    const m = per.get(i) ?? new Map();
    const node = nodes[i];
    if (node.idea) {
      for (const [item, quote] of m) if (!decided.has(`${node.idea.id}:${item}`)) out.add.push({ idea: node.idea.id, item, quote });
      continue;
    }
    const groups = new Set([...m.keys()].map(x => docs.get(x)?.group ?? x));
    const own = [...m.keys()].some(x => docs.get(x)?.own);
    if (groups.size < 2 && !own) { drop(d, m.size ? 'one source only (seed)' : 'no document'); continue; }
    if (groups.size < 2 && (alone.get(noteOf(i)!) ?? 0) >= 3) { drop(d, 'note lists many things'); continue; }
    const names = [...new Set(nodes.filter((_, k) => root(k) === i).flatMap(x => x.names))];
    indexOf.set(i, out.proposals.length);
    out.proposals.push({ name: node.names[0], other_names: names.filter(n => n !== node.names[0]).slice(0, OTHER_NAMES_MAX), meaning: node.meaning,
      docs: [...m].map(([item, quote]) => ({ item, quote })), parent: null, why: groups.size >= 2 ? 'sources' : 'own-note' });
  }
  for (const [child, wider] of parent) {
    const c = indexOf.get(root(child));
    if (c === undefined) continue;
    const w = root(wider);
    if (nodes[w].idea) { if (nodes[w].idea!.state === 'final') out.proposals[c].parent = { kind: 'idea', id: nodes[w].idea!.id }; continue; }
    const wi = indexOf.get(w);
    if (wi !== undefined && wi !== c) out.proposals[c].parent = { kind: 'new', index: wi };
  }
  // one level, checked once more on the result (squashes may have chained parts): a parent must stand on the top
  // level, and a suggestion with children stands there itself
  const hasChildren = new Set(out.proposals.flatMap(p => p.parent?.kind === 'new' ? [p.parent.index] : []));
  for (const [k, p] of out.proposals.entries()) {
    if (!p.parent) continue;
    const bad = p.parent.kind === 'idea' ? notTop.has(p.parent.id) : out.proposals[p.parent.index].parent !== null || hasChildren.has(k);
    if (bad || hasChildren.has(k)) { p.parent = null; drop(d, 'nesting refused'); }
  }
  return out;
}

// ---- what goes to a model ----

const oneLine = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const doc = (kind: string, title: string, text: string) =>
  `<document kind="${oneLine(kind, 20).replace(/"/g, '')}">\nTITLE: ${oneLine(title, 300)}\n${text}\n</document>`;

/** Step 1's input: one document, already cut to the model-input cap. */
export const topicsText = (d: { kind: string; title: string; text: string }) => doc(d.kind, d.title, d.text);

/** How many topics step 2 aims at: the trial's 35 to 60 were for 133 documents; about one for three documents. */
export function aimFor(docs: number): { min: number; max: number } {
  const mid = Math.max(10, Math.round(docs / 3));
  return { min: Math.max(5, Math.round(mid * 0.7)), max: Math.round(mid * 1.15) + 5 };
}

/**
 * Step 2's input: each document's topics beside the first words of its title ([own] for an own note), and the
 * names of the owner's IDEAs that may go out (rejected ones marked).
 */
export function joinText(lines: { topic: string; title: string; own: boolean }[], known: { name: string; others: string[]; rejected: boolean }[], docs: number): string {
  const aim = aimFor(docs);
  const k = known.map(x => `- ${x.name}${x.others.length ? ` (aka ${x.others.join('; ')})` : ''}${x.rejected ? ' [rejected]' : ''}`);
  const t = lines.map(l => `${l.own ? '[own] ' : ''}${l.topic} (${oneLine(l.title, TITLE_IN_JOIN)})`);
  return `Aim for ${aim.min} to ${aim.max} topics for ${docs} documents.\nKNOWN:\n${k.join('\n') || '(none)'}\n\nTOPICS:\n${t.join('\n')}`;
}

/** Step 3's input: the numbered topics (those in `skip` left out, the numbers kept), then the document. */
export const checkText = (topics: { name: string; meaning: string }[], d: { kind: string; title: string; text: string }, skip: Set<number> = new Set()) =>
  `TOPICS:\n${topics.map((t, i) => skip.has(i) ? '' : `${i}. ${t.name}${t.meaning ? `: ${oneLine(t.meaning, MEANING_MAX)}` : ''}`).filter(Boolean).join('\n')}\n\n${doc(d.kind, d.title, d.text)}`;

/** Step 4's input: the numbered pairs. */
export const pairsText = (pairs: Pair[], nodes: Node[]) => pairs.map((p, n) => {
  const s = (x: Node) => `${x.names[0]} (${oneLine(x.meaning, 160) || 'no sentence'}; ${x.docs.size} docs)`;
  return `${n}. ${s(nodes[p.a])} / ${s(nodes[p.b])}; common ${p.common}`;
}).join('\n');
