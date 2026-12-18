// IDEAs (M36, D58): the rules on top of storage. The contract is ideas-api.ts. Only a person reaches this code
// (the API checks it); every IDEA read or changed is the caller's own (p.user). Errors carry ids, never names,
// meanings or quotes (they may be logged).
import type { Store } from '../storage/db.js';
import type { Principal } from './model.js';
import { IdeaNameTaken, normIdeaName, type IdeaRow, type NameRow } from '../storage/ideas.js';
import { facetWhere, type ListOptions } from '../storage/items.js';
import type { IdeaBrief, IdeaDocument, IdeaSuggestion, IdeaPeriod } from './ideas-api.js';
import { scopeDays } from './scope.js';
import { shows, plainOfMarkdown } from './shown.js';
import { shouldRenderMarkdown } from '../web/markdown.js';
import { DEFAULT_WEIGHTS } from '../search/search.js';

export class IdeaRefused extends Error {
  constructor(readonly code: 'bad-request' | 'not-found' | 'denied', msg: string) { super(msg); }
}

/** Reads and changes of IDEAs: role admin and a person's name (a bus agent's name starts with '#'). */
export const isPerson = (p: Principal) => p.role === 'admin' && !p.name.startsWith('#');

export const MAX_NAME = 120, MAX_MEANING = 400, MAX_QUOTE = 600, MATCH_CAP = 50;

/** The quote rule (saving and reading): the item still shows it, in the text the owner sees (core/shown.ts). */
export { shows } from './shown.js';

/** A name as a whole phrase, case aside, whitespace runs as any whitespace: a Postgres regular expression. */
export function phrasePattern(name: string): string {
  const words = normIdeaName(name).split(' ').map(w => w.replace(/[\\.^$|?*+()[\]{}]/g, '\\$&'));
  return `(^|[^[:alnum:]_])${words.join('[[:space:]]+')}($|[^[:alnum:]_])`;
}

/** The words around the first hit of a name in a text, for a suggestion's quote. */
export function around(text: string, name: string, width = 90): string | null {
  const words = normIdeaName(name).split(' ').map(w => w.replace(/[\\.^$|?*+()[\]{}]/g, '\\$&'));
  const m = new RegExp(`(^|[^\\p{L}\\p{N}_])(${words.join('\\s+')})(?=$|[^\\p{L}\\p{N}_])`, 'iu').exec(text);
  if (!m) return null;
  const at = m.index + m[1].length;
  const from = Math.max(0, at - width), to = Math.min(text.length, at + m[2].length + width);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`;
}

export const cleanName = (raw: unknown, what = 'name'): string => {
  if (typeof raw !== 'string') throw new IdeaRefused('bad-request', `${what} is text`);
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) throw new IdeaRefused('bad-request', `${what} is empty`);
  if (s.length > MAX_NAME) throw new IdeaRefused('bad-request', `${what} is at most ${MAX_NAME} characters`);
  return s;
};
export const cleanMeaning = (raw: unknown): string | null => {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new IdeaRefused('bad-request', 'meaning is text');
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s.length > MAX_MEANING) throw new IdeaRefused('bad-request', `meaning is at most ${MAX_MEANING} characters`);
  return s || null;
};

export class IdeaService {
  constructor(private store: Store) {}

  private get repo() { return this.store.ideas; }

  // ---- reading ----

  /** An IDEA of the caller, or not-found (another owner's IDEA is not there). */
  async own(p: Principal, id: unknown): Promise<IdeaRow> {
    const n = Number(id);
    const row = Number.isSafeInteger(n) && n > 0 ? await this.repo.get(p.user, n) : null;
    if (!row) throw new IdeaRefused('not-found', `no IDEA ${String(id).slice(0, 20)}`);
    return row;
  }

  /** A row that may be changed: not joined into another. */
  private async changeable(p: Principal, id: unknown): Promise<IdeaRow> {
    const row = await this.own(p, id);
    if (row.merged_into) throw new IdeaRefused('bad-request', `IDEA ${row.id} is joined into ${row.merged_into}: undo the join first`);
    if (row.state !== 'final') throw new IdeaRefused('bad-request', `IDEA ${row.id} is ${row.state}`);
    return row;
  }

  /** The briefs of the owner's IDEAs, counts under `where` (the facets' condition). */
  private async briefs(p: Principal, rows: IdeaRow[], all: { ideas: IdeaRow[]; names: NameRow[] }, o: ListOptions & { q?: string }): Promise<IdeaBrief[]> {
    const byId = new Map(all.ideas.map(r => [r.id, r]));
    const head = (id: number): IdeaRow => { let r = byId.get(id)!; const seen = new Set<number>(); while (r.merged_into && !seen.has(r.id)) { seen.add(r.id); r = byId.get(r.merged_into) ?? r; } return r; };
    const counts = await this.repo.counts(rows.map(r => r.id), params => facetWhere(p, o, params, this.store.items.keyword));
    const others = (id: number) => all.names.filter(n => n.idea_id === id && !n.main).map(n => n.name);
    const brief = (r: IdeaRow): IdeaBrief => {
      const members = new Set([r.id, ...all.ideas.filter(x => x.merged_into !== null && head(x.id).id === r.id && x.id !== r.id).map(x => x.id)]);
      const parentHead = r.parent ? head(r.parent) : null;
      const c = counts.get(r.id);
      return {
        id: r.id, name: r.name, other_names: others(r.id), meaning: r.meaning, state: r.state,
        parent: parentHead && parentHead.id !== r.id && parentHead.state === 'final' && !r.merged_into ? { id: parentHead.id, name: parentHead.name } : null,
        children: all.ideas.filter(x => x.parent !== null && members.has(x.parent) && !x.merged_into && x.state === 'final' && !members.has(x.id)).map(x => ({ id: x.id, name: x.name })),
        joined: all.ideas.filter(x => x.merged_into === r.id).map(x => ({ id: x.id, name: x.name })),
        merged_into: r.merged_into ? { id: r.merged_into, name: byId.get(r.merged_into)?.name ?? '' } : null,
        count: c?.count ?? 0, first_added: c?.first ?? null, last_added: c?.last ?? null, decided_at: r.decided_at,
      };
    };
    return rows.map(brief);
  }

  async brief(p: Principal, id: number, o: ListOptions & { q?: string } = {}): Promise<IdeaBrief> {
    const all = await this.repo.all(p.user);
    const row = all.ideas.find(r => r.id === id);
    if (!row) throw new IdeaRefused('not-found', `no IDEA ${id}`);
    return (await this.briefs(p, [row], all, o))[0];
  }

  /** `ideas`: the caller's final (or archived) IDEAs with counts under the facets' filters. */
  /**
   * Under a period other than all, or any filter, an IDEA with no document there is left out and not counted in
   * `total`, as tags are. With no narrowing (made_since alone included) an IDEA without documents stays listed.
   */
  async list(p: Principal, o: ListOptions & { q?: string }, a: { since?: string; made_since?: string; sort: 'count' | 'name' | 'newest'; state: 'final' | 'archived'; limit: number; offset: number; narrowed: boolean }) {
    const all = await this.repo.all(p.user);
    const made = a.made_since && a.made_since !== 'all' ? scopeDays(a.made_since) : null;
    const after = made !== null ? Date.now() - made * 864e5 : null;
    let rows = all.ideas.filter(r => r.state === a.state && !r.merged_into);
    if (after !== null) rows = rows.filter(r => r.decided_at && Date.parse(r.decided_at) >= after);
    // made_since: the IDEAs decided in the period, counted over all dates
    const counted = { ...o, since: a.made_since ? undefined : a.since };
    let briefs = await this.briefs(p, rows, all, counted);
    if (a.narrowed) briefs = briefs.filter(b => b.count > 0);
    briefs.sort(a.sort === 'name' ? (x, y) => x.name.localeCompare(y.name)
      : a.sort === 'newest' ? (x, y) => String(y.decided_at ?? '').localeCompare(String(x.decided_at ?? '')) || y.id - x.id
      : (x, y) => y.count - x.count || x.name.localeCompare(y.name));
    const total = briefs.length;
    briefs = briefs.slice(a.offset, a.offset + a.limit);
    return { period: ((a.made_since ?? a.since) || 'all') as IdeaPeriod, ideas: briefs, total, any_ideas: all.ideas.some(r => r.state === 'final') };
  }

  /** `idea get`: the IDEA and its documents (count equals all pages of documents for the same filters). */
  async get(p: Principal, id: unknown, o: ListOptions, limit: number, offset: number): Promise<{ idea: IdeaBrief; documents: IdeaDocument[] }> {
    const row = await this.own(p, id);
    const idea = await this.brief(p, row.id, o);
    const all = await this.repo.all(p.user);
    const nameOf = new Map(all.ideas.map(r => [r.id, r.name]));
    const docs = await this.repo.documents(row.id, params => facetWhere(p, o, params, this.store.items.keyword), limit, offset);
    return {
      idea,
      documents: docs.map(d => {
        const keep = d.quote && !d.held && shows(d, d.quote);
        return {
          item: d.item, title: d.held ? null : d.title, kind: d.kind, created_at: d.created_at,
          quote: keep ? d.quote : null, ...(d.quote && !d.held && !keep ? { quote_changed: true as const } : {}),
          via: d.via ? { id: d.via, name: nameOf.get(d.via) ?? '', kind: d.via_kind! } : null,
          how: d.how,
        };
      }),
    };
  }

  // ---- changing ----

  /** Check an item and a quote: the item visible to the caller, the quote in its text (masked) as it is now. */
  private async itemAndQuote(p: Principal, item: unknown, quote: unknown): Promise<{ item: number; quote: string | null }> {
    const n = Number(item);
    const it = Number.isSafeInteger(n) && n > 0 ? await this.repo.visibleItem(p, n) : null;
    if (!it) throw new IdeaRefused('not-found', `no item ${String(item).slice(0, 20)}`);
    if (quote === undefined || quote === null || quote === '') return { item: it.id, quote: null };
    if (typeof quote !== 'string') throw new IdeaRefused('bad-request', 'quote is text');
    const q = quote.replace(/\s+/g, ' ').trim();
    if (q.length > MAX_QUOTE) throw new IdeaRefused('bad-request', `quote is at most ${MAX_QUOTE} characters`);
    if (it.held || !shows(it, q)) throw new IdeaRefused('bad-request', `the quote is not in the text of item ${it.id}`);
    return { item: it.id, quote: q };
  }

  private async named<T>(f: () => Promise<T>): Promise<T> {
    try { return await f(); }
    catch (e) { if (e instanceof IdeaNameTaken) throw new IdeaRefused('bad-request', `the name is already an IDEA: ${e.holder}`); throw e; }
  }

  async create(p: Principal, a: { name: unknown; meaning?: unknown; item?: unknown; quote?: unknown; other_names?: unknown; parent?: unknown }) {
    const name = cleanName(a.name);
    const meaning = cleanMeaning(a.meaning);
    const others = a.other_names === undefined ? [] : Array.isArray(a.other_names) ? a.other_names.slice(0, 20).map(x => cleanName(x, 'other name')) : [cleanName(a.other_names, 'other name')];
    const pick = a.item !== undefined && a.item !== null && a.item !== '' ? await this.itemAndQuote(p, a.item, a.quote) : null;
    if (!pick && a.quote) throw new IdeaRefused('bad-request', 'a quote needs its item');
    let parent: number | null = null;
    if (a.parent !== undefined && a.parent !== null && a.parent !== '') parent = (await this.parentOk(p, null, a.parent)).id;
    const id = await this.named(() => this.repo.create({ owner: p.user, name, others, meaning, state: 'final', origin: 'person', by: p.name, parent }));
    if (pick) await this.repo.setPair({ idea: id, item: pick.item, state: 'accepted', how: 'person', origin: 'person', quote: pick.quote, by: p.name });
    const documents_with_name = await this.repo.phraseCount(p, phrasePattern(name));
    const suggested = await this.match(p, id);
    return { idea: await this.brief(p, id), documents_with_name, suggested };
  }

  async rename(p: Principal, id: unknown, name: unknown, keepOld: boolean) {
    const row = await this.changeable(p, id);
    const n = cleanName(name);
    await this.named(() => this.repo.rename(p.user, row.id, n, keepOld));
    return this.brief(p, row.id);
  }

  async addName(p: Principal, id: unknown, name: unknown) {
    const row = await this.changeable(p, id);
    const n = cleanName(name);
    await this.named(() => this.repo.addName(p.user, row.id, n));
    return this.brief(p, row.id);
  }

  async removeName(p: Principal, id: unknown, name: unknown) {
    const row = await this.changeable(p, id);
    if (!(await this.repo.removeName(row.id, cleanName(name)))) throw new IdeaRefused('bad-request', `that is not another name of IDEA ${row.id} (the main name is changed by rename)`);
    return this.brief(p, row.id);
  }

  async setMeaning(p: Principal, id: unknown, meaning: unknown) {
    const row = await this.changeable(p, id);
    await this.repo.setMeaning(row.id, cleanMeaning(meaning));
    return this.brief(p, row.id);
  }

  /** A parent for `child` (null: a new IDEA): final, not joined, no parent of its own, not the child itself. */
  private async parentOk(p: Principal, child: IdeaRow | null, parentId: unknown): Promise<IdeaRow> {
    const parent = await this.changeable(p, parentId);
    if (parent.parent) throw new IdeaRefused('bad-request', `IDEA ${parent.id} is inside ${parent.parent}: one level only`);
    if (child) {
      if (child.id === parent.id) throw new IdeaRefused('bad-request', 'an IDEA cannot be inside itself');
      if ((await this.repo.childrenOf(child.id)).length) throw new IdeaRefused('bad-request', `IDEA ${child.id} has IDEAs inside it: one level only`);
    }
    return parent;
  }

  async nest(p: Principal, id: unknown, parent: unknown) {
    const row = await this.changeable(p, id);
    if (parent === null || parent === undefined || parent === '') await this.repo.setParent(row.id, null);
    else await this.repo.setParent(row.id, (await this.parentOk(p, row, parent)).id);
    return this.brief(p, row.id);
  }

  async join(p: Principal, intoId: unknown, fromId: unknown) {
    const into = await this.changeable(p, intoId);
    const from = await this.changeable(p, fromId);
    if (into.id === from.id) throw new IdeaRefused('bad-request', 'an IDEA cannot be joined into itself');
    const intoMembers = new Set([into.id, ...(await this.repo.joinedInto(into.id))]);
    const fromMembers = new Set([from.id, ...(await this.repo.joinedInto(from.id))]);
    const parentOf = async (id: number) => (await this.repo.get(p.user, id))?.parent ?? null;
    if ((into.parent && fromMembers.has(into.parent)) || (from.parent && intoMembers.has(from.parent)))
      throw new IdeaRefused('bad-request', `IDEA ${from.id} and ${into.id} are parent and child: un-nest first`);
    for (const m of fromMembers) { const pa = await parentOf(m); if (pa && intoMembers.has(pa)) throw new IdeaRefused('bad-request', `IDEA ${from.id} and ${into.id} are parent and child: un-nest first`); }
    if (into.parent && (await this.repo.childrenOf(from.id)).length) throw new IdeaRefused('bad-request', `IDEA ${into.id} is inside ${into.parent} and ${from.id} has IDEAs inside it: one level only`);
    if (from.parent && (await this.repo.childrenOf(into.id)).length) throw new IdeaRefused('bad-request', `IDEA ${from.id} is inside ${from.parent} and ${into.id} has IDEAs inside it: one level only`);
    await this.repo.join(into.id, from.id);
    return this.brief(p, into.id);
  }

  async unjoin(p: Principal, id: unknown) {
    const from = await this.own(p, id);
    if (!from.merged_into) throw new IdeaRefused('bad-request', `IDEA ${from.id} is not joined into another`);
    const into = from.merged_into;
    // back under its parent: the levels may have changed while it was away (one level only)
    const parent = from.parent ? await this.repo.get(p.user, from.parent) : null;
    if (parent && parent.state === 'final' && !parent.merged_into) {
      if (parent.parent) throw new IdeaRefused('bad-request', `undoing the join would put IDEA ${from.id} inside ${parent.id}, which is inside ${parent.parent} now: one level only`);
      if ((await this.repo.childrenOf(from.id)).length) throw new IdeaRefused('bad-request', `undoing the join would put IDEA ${from.id}, which has IDEAs inside it, inside ${parent.id}: one level only`);
    }
    await this.named(() => this.repo.unjoin(p.user, from.id));
    const intoHead = await this.repo.get(p.user, into);
    return { restored: await this.brief(p, from.id), from: await this.brief(p, intoHead!.id) };
  }

  async addItem(p: Principal, id: unknown, item: unknown, quote: unknown) {
    const row = await this.changeable(p, id);
    const pick = await this.itemAndQuote(p, item, quote);
    await this.repo.setPair({ idea: row.id, item: pick.item, state: 'accepted', how: 'person', origin: 'person', quote: pick.quote, by: p.name });
    return { idea: await this.brief(p, row.id), item: pick.item };
  }

  /** Remove a document: a rejected row on this IDEA (it wins over a joined IDEA's row); through a child: refused. */
  async removeItem(p: Principal, id: unknown, item: unknown) {
    const row = await this.changeable(p, id);
    const n = Number(item);
    const it = Number.isSafeInteger(n) && n > 0 ? await this.repo.visibleItem(p, n) : null;
    if (!it) throw new IdeaRefused('not-found', `no item ${String(item).slice(0, 20)}`);
    const has = (await this.repo.acceptedItems(row.id)).find(x => x.item === it.id);
    if (!has) throw new IdeaRefused('bad-request', `item ${it.id} is not a document of IDEA ${row.id}`);
    if (has.via_kind === 'child') throw new IdeaRefused('bad-request', `item ${it.id} is a document of IDEA ${has.via}, inside ${row.id}: remove it there`);
    const own = await this.repo.pair(row.id, it.id);
    await this.repo.setPair({ idea: row.id, item: it.id, state: 'rejected', how: own?.how ?? 'person', origin: 'person', by: p.name });
    return { idea: await this.brief(p, row.id), item: it.id };
  }

  async archive(p: Principal, id: unknown, archived: boolean) {
    const row = await this.own(p, id);
    if (row.merged_into) throw new IdeaRefused('bad-request', `IDEA ${row.id} is joined into ${row.merged_into}: undo the join first`);
    if (archived && row.state !== 'final') throw new IdeaRefused('bad-request', `IDEA ${row.id} is ${row.state}`);
    if (!archived && row.state !== 'archived') throw new IdeaRefused('bad-request', `IDEA ${row.id} is not archived`);
    await this.named(() => this.repo.setArchived(p.user, row.id, archived, p.name));
    return this.brief(p, row.id);
  }

  // ---- suggestions ----

  /**
   * Free matching: every name of the IDEA (and of IDEAs joined into it) as a whole phrase, best first, then items
   * near its accepted documents by their stored vectors. Only items the caller may see, never held ones, never an
   * item the IDEA has a row for (a rejected pair is not suggested again). Stored as suggestions; returns how many.
   */
  async match(p: Principal, id: number, cap = MATCH_CAP): Promise<number> {
    const members = [id, ...(await this.repo.joinedInto(id))];
    const all = await this.repo.all(p.user);
    const names = all.names.filter(n => members.includes(n.idea_id)).map(n => n.name);
    const accepted = (await this.repo.acceptedItems(id)).map(x => x.item);
    const known = new Set([...(await this.repo.knownItems(members)), ...accepted]);
    const found = new Map<number, { score: number; how: 'name' | 'vector'; quote: string | null }>();
    for (const name of names) {
      const hits = await this.repo.phraseHits(p, phrasePattern(name), [...known], cap);
      for (const h of hits) {
        const text = `${h.title}\n${h.body}`;
        const times = Math.min(10, (text.toLowerCase().match(new RegExp(normIdeaName(name).replace(/[\\.^$|?*+()[\]{}]/g, '\\$&').replace(/ /g, '\\s+'), 'g')) ?? []).length);
        const score = 1 + times / 10;
        const cur = found.get(h.id);
        // the words around the hit as the owner sees them (a Markdown page without its marks)
        const seen = shouldRenderMarkdown({ kind: h.kind, source_key: h.source_key, title: h.title }) ? plainOfMarkdown(h.body) : h.body;
        if (!cur || cur.score < score) found.set(h.id, { score, how: 'name', quote: around(seen, name) ?? around(h.title, name) });
      }
    }
    for (const doc of accepted.slice(0, 20)) {
      for (const n of await this.store.vectors.similar(p, doc, 20)) {
        // as near as search takes a vector hit, no nearer: farther ones are noise
        if (n.distance > DEFAULT_WEIGHTS.maxVectorDistance || known.has(n.id) || found.get(n.id)?.how === 'name') continue;
        const it = await this.repo.visibleItem(p, n.id);
        if (!it || it.held) continue;
        const score = Math.max(0, 1 - n.distance);
        const cur = found.get(n.id);
        if (!cur || cur.score < score) found.set(n.id, { score, how: 'vector', quote: null });
      }
    }
    const best = [...found.entries()].sort((x, y) => y[1].score - x[1].score).slice(0, cap);
    for (const [item, f] of best) await this.repo.setPair({ idea: id, item, state: 'suggested', how: f.how, origin: 'person', quote: f.quote, score: Math.round(f.score * 1000) / 1000 });
    return best.length;
  }

  async suggestions(p: Principal, id: unknown, limit: number, offset: number): Promise<{ suggestions: IdeaSuggestion[]; total: number }> {
    const idea = id === undefined || id === null || id === '' ? null : (await this.own(p, id)).id;
    const r = await this.repo.suggestions(p, p.user, idea, limit, offset);
    return {
      total: r.total,
      suggestions: r.rows.map(s => {
        const keep = s.quote && !s.held && shows(s, s.quote.replace(/^…|…$/g, ''));
        return { idea: { id: s.idea, name: s.name }, item: s.item, title: s.held ? null : s.title, created_at: s.created_at,
          quote: keep ? s.quote : null, how: s.how as 'name' | 'vector' | 'model', score: s.score ?? 0 };
      }),
    };
  }

  async decide(p: Principal, raw: unknown, state: 'accepted' | 'rejected') {
    if (!Array.isArray(raw) || !raw.length) throw new IdeaRefused('bad-request', 'pairs is a list of {idea, item}');
    if (raw.length > 500) throw new IdeaRefused('bad-request', 'at most 500 pairs at once');
    const pairs = raw.map(x => ({ idea: Number((x as any)?.idea), item: Number((x as any)?.item) }));
    if (pairs.some(x => !Number.isSafeInteger(x.idea) || !Number.isSafeInteger(x.item))) throw new IdeaRefused('bad-request', 'pairs is a list of {idea, item}');
    const visible: typeof pairs = [];
    for (const x of pairs) if (await this.repo.visibleItem(p, x.item)) visible.push(x);
    const n = await this.repo.decide(p.user, visible, state, p.name);
    return state === 'accepted' ? { accepted: n, skipped: pairs.length - n } : { rejected: n, skipped: pairs.length - n };
  }

  /** Accepted final IDEAs of a page of items, for a person's hits and item answers. */
  ofItems(p: Principal, items: number[]) { return this.repo.ofItems(p.user, items); }

  suggestionCount(p: Principal) { return this.repo.suggestionCount(p, p.user); }
}
