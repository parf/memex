// M37: the suggested IDEAs for review (`proposals`) and one call that decides several at once (`decide`), all of it
// or nothing. Reads and errors carry ids only; a document the person no longer sees is left out (proposals) or
// skipped and counted (decide), never accepted.
import type { Store } from '../storage/db.js';
import type { Principal } from './model.js';
import type { DecidePlan } from '../storage/idea-runs.js';
import { normIdeaName } from '../storage/ideas.js';
import { IdeaRefused, cleanName, cleanMeaning } from './ideas.js';
import { shows } from './shown.js';
import type { IdeaProposal, IdeaDecision } from './ideas-api.js';

const MAX_DECISIONS = 200;

/** Waiting suggestions, each with its documents ticked; children right after their proposed parent, bigger first. */
export async function proposals(store: Store, p: Principal, limit: number, offset: number): Promise<{ proposals: IdeaProposal[]; total: number }> {
  const rows = await store.ideaRuns.proposals(p.user);
  const seen = await store.ideaReview.seen(p, [...new Set(rows.flatMap(r => r.docs.map(d => d.item)))]);
  const own = await store.ideaReview.ownOfRuns([...new Set(rows.map(r => r.run).filter((x): x is number => x !== null))]);
  const byId = new Map(rows.map(r => [r.id, r]));
  const parents = new Map<number, { id: number; name: string; state: 'final' | 'suggested' }>();
  for (const r of rows) {
    if (r.parent === null) continue;
    const s = byId.get(r.parent);
    if (s) { parents.set(r.id, { id: s.id, name: s.name, state: 'suggested' }); continue; }
    const f = await store.ideas.get(p.user, r.parent);
    if (f && f.state === 'final' && !f.merged_into) parents.set(r.id, { id: f.id, name: f.name, state: 'final' });
  }
  const all: IdeaProposal[] = rows.map(r => ({
    id: r.id, name: r.name, other_names: r.others, meaning: r.meaning ?? '', parent: parents.get(r.id) ?? null,
    documents: r.docs.filter(d => seen.has(d.item)).map(d => {
      const it = seen.get(d.item)!;
      const quote = !it.held && d.quote && shows(it, d.quote) ? d.quote : null;
      return { item: d.item, title: it.held ? null : it.title, kind: it.kind, created_at: it.created_at, quote, own_note: own.has(d.item) };
    }),
    why: (r.why ?? 'sources') as 'sources' | 'own-note', run: r.run ?? 0, created_at: r.created_at,
  }));
  // narrow topics first (the only kind for now): the biggest top-level suggestion, then its children
  const size = (x: IdeaProposal) => x.documents.length;
  const top = all.filter(x => !x.parent || x.parent.state === 'final' || !byId.has(x.parent.id)).sort((a, b) => size(b) - size(a) || a.id - b.id);
  const ordered: IdeaProposal[] = [];
  for (const t of top) {
    ordered.push(t);
    for (const c of all.filter(x => x.parent?.id === t.id && x.parent.state === 'suggested').sort((a, b) => size(b) - size(a) || a.id - b.id)) ordered.push(c);
  }
  return { proposals: ordered.slice(offset, offset + limit), total: ordered.length };
}

const ids = (v: unknown, what: string): number[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 1000 || !v.every(x => Number.isSafeInteger(x) && x > 0)) throw new IdeaRefused('bad-request', `${what} is a list of item ids`);
  return v as number[];
};

/** Decide: validated first (ids only in errors), then written in one transaction. */
export async function decide(store: Store, p: Principal, raw: unknown): Promise<{ accepted: number[]; joined: number[]; rejected: number[]; skipped: number }> {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_DECISIONS) throw new IdeaRefused('bad-request', `ideas is a list of 1 to ${MAX_DECISIONS} decisions`);
  const list = raw as IdeaDecision[];
  const waiting = new Map((await store.ideaRuns.proposals(p.user)).map(r => [r.id, r]));
  const seenIds = new Set<number>();
  for (const d of list) {
    if (!d || typeof d !== 'object' || !Number.isSafeInteger(d.id)) throw new IdeaRefused('bad-request', 'each decision has an IDEA id');
    if (seenIds.has(d.id)) throw new IdeaRefused('bad-request', `IDEA ${d.id} is decided twice`);
    seenIds.add(d.id);
    if (!['accept', 'join', 'reject'].includes(d.verdict)) throw new IdeaRefused('bad-request', `IDEA ${d.id}: verdict is accept, join or reject`);
    if (!waiting.has(d.id)) throw new IdeaRefused('not-found', `IDEA ${d.id} is not a waiting suggestion`);
  }
  const verdict = new Map(list.map(d => [d.id, d.verdict]));
  const kept = (id: number) => verdict.get(id) === 'accept';                  // may be a parent: accepted, not joined
  const seen = await store.ideaReview.seen(p, [...new Set([...waiting.values()].flatMap(r => r.docs.map(x => x.item)))]);
  const plans: DecidePlan[] = [];
  let skipped = 0;
  const newNames = new Map<string, number>();
  for (const d of list) {
    const row = waiting.get(d.id)!;
    if (d.verdict === 'reject') { plans.push({ id: d.id, verdict: 'reject', accept: [], reject: [] }); continue; }
    const docs = new Set(row.docs.map(x => x.item));
    const acc = ids(d.accept_items, 'accept_items'), rej = ids(d.reject_items, 'reject_items');
    // an id that is no document now: skipped if the item is gone or hidden since the page was read, else refused
    const gone = [...acc, ...rej].filter(x => !docs.has(x));
    if (gone.length) {
      const still = await store.ideaReview.seen(p, gone);
      for (const x of gone) if (still.has(x)) throw new IdeaRefused('bad-request', `item ${x} is not a document of IDEA ${d.id}`);
    }
    for (const x of acc) if (rej.includes(x)) throw new IdeaRefused('bad-request', `item ${x} of IDEA ${d.id} is in both lists`);
    for (const x of docs) if (!acc.includes(x) && !rej.includes(x)) throw new IdeaRefused('bad-request', `item ${x} of IDEA ${d.id} is in neither list`);
    const visible = (x: number) => { const it = seen.get(x); return Boolean(it && !it.held); };
    const plan: DecidePlan = { id: d.id, verdict: d.verdict, accept: acc.filter(x => docs.has(x) && visible(x)), reject: rej.filter(x => docs.has(x) && visible(x)) };
    skipped += acc.length + rej.length - plan.accept.length - plan.reject.length;
    if (d.name !== undefined) plan.name = cleanName(d.name);
    if (d.meaning !== undefined) plan.meaning = cleanMeaning(d.meaning);
    for (const n of [plan.name ?? row.name]) {
      const k = normIdeaName(n);
      if (newNames.has(k)) throw new IdeaRefused('bad-request', `IDEAs ${newNames.get(k)} and ${d.id} would have one name`);
      newNames.set(k, d.id);
    }
    if (plan.name !== undefined) {
      const holder = await store.ideaReview.nameHolder(p.user, normIdeaName(plan.name), d.id);
      if (holder !== null) throw new IdeaRefused('bad-request', `the name is already an IDEA: ${holder}`);
    }
    // the parent: given, or the proposed one if it is final or accepted in this call
    let parent: number | null;
    if (d.parent !== undefined) parent = d.parent;
    else if (row.parent === null) parent = null;
    else if (waiting.has(row.parent)) {
      if (!kept(row.parent)) throw new IdeaRefused('bad-request', `IDEA ${d.id}: its proposed parent ${row.parent} is not accepted in this call; give parent`);
      parent = row.parent;
    } else parent = row.parent;
    if (parent !== null) {
      if (!Number.isSafeInteger(parent)) throw new IdeaRefused('bad-request', `IDEA ${d.id}: parent is an IDEA id or null`);
      if (parent === d.id) throw new IdeaRefused('bad-request', `IDEA ${d.id} cannot be its own parent`);
      if (waiting.has(parent)) {
        if (!kept(parent)) throw new IdeaRefused('bad-request', `IDEA ${d.id}: parent ${parent} is not accepted in this call`);
        const pp = list.find(x => x.id === parent)!;
        const ppParent = pp.parent !== undefined ? pp.parent : waiting.get(parent)!.parent;
        if (ppParent !== null && ppParent !== undefined) throw new IdeaRefused('bad-request', `IDEA ${d.id}: parent ${parent} is inside another IDEA: one level only`);
      } else {
        const f = await store.ideas.get(p.user, parent);
        if (!f || f.state !== 'final' || f.merged_into) throw new IdeaRefused('not-found', `IDEA ${d.id}: no final IDEA ${parent} to be inside`);
        if (f.parent) throw new IdeaRefused('bad-request', `IDEA ${d.id}: parent ${parent} is inside another IDEA: one level only`);
      }
      if (list.some(x => x.id !== d.id && verdict.get(x.id) !== 'reject' && (x.parent !== undefined ? x.parent : waiting.get(x.id)!.parent) === d.id))
        throw new IdeaRefused('bad-request', `IDEA ${d.id} would be inside ${parent} and have IDEAs inside: one level only`);
    }
    if (d.verdict === 'join') {
      if (!Number.isSafeInteger(d.into)) throw new IdeaRefused('bad-request', `IDEA ${d.id}: join needs into, a final IDEA`);
      const into = await store.ideas.get(p.user, d.into!);
      if (!into || into.state !== 'final') throw new IdeaRefused('not-found', `IDEA ${d.id}: no final IDEA ${d.into}`);
      if (into.merged_into) throw new IdeaRefused('bad-request', `IDEA ${d.id}: IDEA ${into.id} is joined into ${into.merged_into}`);
      if (list.some(x => x.id !== d.id && verdict.get(x.id) !== 'reject' && (x.parent !== undefined ? x.parent : waiting.get(x.id)!.parent) === d.id))
        throw new IdeaRefused('bad-request', `IDEA ${d.id} is joined and has IDEAs inside it in this call`);
      plan.into = into.id;
      plan.parent = null;
    } else plan.parent = parent;
    plans.push(plan);
  }
  try { await store.ideaReview.decideAll(p.user, p.name, plans); }
  catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e;
    throw new IdeaRefused('bad-request', 'a name was taken meanwhile: nothing changed, open the page again');
  }
  return {
    accepted: plans.filter(x => x.verdict === 'accept').map(x => x.id), joined: plans.filter(x => x.verdict === 'join').map(x => x.id),
    rejected: plans.filter(x => x.verdict === 'reject').map(x => x.id), skipped,
  };
}
