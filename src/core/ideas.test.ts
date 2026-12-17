// M36 (D58): IDEAs through the API. The contract is core/ideas-api.ts; no model call anywhere here.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { phrasePattern, shows } from './ideas';
import type { Principal } from './model';
import type { Store } from '../storage/db';

const db = sharedStore();
afterAll(() => db.close());

const owner: Principal = { name: 'owner', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
const ownerNoPrivate: Principal = { ...owner, name: 'owner-web-2', seesPrivate: false };
const other: Principal = { name: 'kim', user: 'kim', role: 'admin', seesPrivate: true, mayResearch: true };
const busAdmin: Principal = { name: '#ops/x@t', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
const client: Principal = { name: 'tok-client', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
const agent: Principal = { name: '#helper@t', user: 'owner', role: 'agent', seesPrivate: false, mayResearch: false, grant: true };
const capture: Principal = { name: 'tok-cap', user: 'owner', role: 'capture', seesPrivate: false, mayResearch: false };
const reader: Principal = { name: 'tok-read', user: 'owner', role: 'reader', seesPrivate: false, mayResearch: false };

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20 });
  const call = async (p: Principal, op: string, args: Record<string, unknown> = {}) => {
    const r: any = await api.call(p, op, args);
    if (!r.ok) throw new Error(`${r.error}: ${r.message}`);
    return r.data;
  };
  const fail = async (p: Principal, op: string, args: Record<string, unknown> = {}) => {
    const r: any = await api.call(p, op, args);
    expect(r.ok).toBe(false);
    return { error: r.error as string, message: r.message as string };
  };
  let n = 0;
  const doc = async (title: string, text: string, o: { visibility?: string; days?: number; category?: string; held?: boolean; kind?: string } = {}) => {
    const id = (await ingest(store, { kind: (o.kind ?? 'note') as any, source: 'note', sourceKey: `k${++n}`, title, text, original: new TextEncoder().encode(`${title}${n}`) },
      { name: 'note', owner: 'owner', visibility: (o.visibility ?? 'private') as any, externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 })).id!;
    await store.db.query(`update items set route='content', created_at = now() - make_interval(days => $2::int), held=$3 where id=$1`, [id, o.days ?? 0, o.held ?? false]);
    if (o.category) await store.db.query(`update items set extra = jsonb_set(extra, '{enrich}', coalesce(extra->'enrich','{}'::jsonb) || jsonb_build_object('categorize', jsonb_build_object('category', $2::text, 'list', jsonb_build_array(jsonb_build_object('category', $2::text, 'weight', 1)))))`
      .replace('where', 'where') + ` where id=$1`, [id, o.category]);
    return id;
  };
  const idea = async (name: string, extra: Record<string, unknown> = {}) => (await call(owner, 'idea', { action: 'create', name, ...extra })).idea.id as number;
  const add = (id: number, item: number, quote?: string) => call(owner, 'idea', { action: 'add-item', id, item, ...(quote ? { quote } : {}) });
  const count = async (id: number, args: Record<string, unknown> = {}, p = owner) => ((await call(p, 'ideas', args)).ideas.find((x: any) => x.id === id)?.count ?? 0) as number;
  const feedTotal = async (args: Record<string, unknown>, p = owner) => (await call(p, 'facets', args)).total as number;
  return { store, api, call, fail, doc, idea, add, count, feedTotal };
}

// ---- who ----

test('only a person reads or changes IDEAs: client, agent, capture, reader and a bus agent with an admin row are refused', async () => {
  const x = await setup();
  const id = await x.idea('persistent agent memory');
  const it = await x.doc('Memo', 'about persistent agent memory', { visibility: 'public' });
  await x.add(id, it);
  for (const p of [client, agent, capture, reader, busAdmin]) {
    expect((await x.fail(p, 'ideas')).error).toBe('denied');
    expect((await x.fail(p, 'idea', { action: 'get', id })).error).toBe('denied');
    expect((await x.fail(p, 'idea', { action: 'create', name: 'x' })).error).toBe('denied');
  }
  for (const p of [client, agent, busAdmin]) {
    expect((await x.fail(p, 'feed', { idea: id })).error).toBe('denied');
    const feed = await x.api.call(p, 'feed', {});
    if ((feed as any).ok) for (const h of (feed as any).data) expect(h.ideas).toBeUndefined();
    const got: any = await x.api.call(p, 'get', { id: it });
    if (got.ok) expect('ideas' in got.data).toBe(false);
  }
  expect('idea_suggestions' in (await x.call(busAdmin, 'status'))).toBe(false);
  expect(typeof (await x.call(owner, 'status')).idea_suggestions).toBe('number');
});

test('another owner\'s IDEA does not exist for anyone else: the same answer as a wrong id, in every op, list and filter', async () => {
  const x = await setup();
  const mine = await x.idea('coding agent permissions');
  const wrong = 999999;
  for (const id of [mine, wrong]) {
    for (const a of [{ action: 'get', id }, { action: 'rename', id, name: 'y' }, { action: 'add-item', id, item: 1 }, { action: 'archive', id }]) {
      const r = await x.fail(other, 'idea', a);
      expect(r.error).toBe('not-found');
      expect(r.message).toBe(`no IDEA ${id}`.replace(String(mine), String(id)));
    }
    expect(await x.fail(other, 'feed', { idea: id })).toEqual({ error: 'not-found', message: `no IDEA ${id}` });
  }
  expect((await x.call(other, 'ideas')).ideas).toEqual([]);
  expect((await x.call(other, 'ideas')).any_ideas).toBe(false);
  // the same name is free for another owner
  expect((await x.call(other, 'idea', { action: 'create', name: 'coding agent permissions' })).idea.name).toBe('coding agent permissions');
});

// ---- by hand ----

test('by hand: final at once; the answer says when no visible document has the name; a quote must be in the masked text', async () => {
  const x = await setup();
  const it = await x.doc('Notes', 'We call it compiled truth in the team.');
  const r = await x.call(owner, 'idea', { action: 'create', name: 'compiled truth', item: it, quote: 'call it  COMPILED truth', meaning: 'one line' });
  expect(r.idea).toMatchObject({ state: 'final', count: 1, meaning: 'one line', merged_into: null });
  expect(r.documents_with_name).toBe(1);
  expect((await x.call(owner, 'idea', { action: 'create', name: 'nowhere at all' })).documents_with_name).toBe(0);
  expect((await x.fail(owner, 'idea', { action: 'create', name: 'other', item: it, quote: 'not in the text' })).message).toBe(`the quote is not in the text of item ${it}`);
  // the original holds the secret; the masked body does not: a quote from the original is refused
  await x.store.db.query(`update items set body = 'masked: [secret]' where id=$1`, [it]);
  expect((await x.fail(owner, 'idea', { action: 'add-item', id: r.idea.id, item: it, quote: 'compiled truth in the team' })).error).toBe('bad-request');
  // the same name again: refused, naming the IDEA by id only
  const dup = await x.fail(owner, 'idea', { action: 'create', name: '  Compiled   TRUTH ' });
  expect(dup.message).toBe(`the name is already an IDEA: ${r.idea.id}`);
});

test('a quote whose text changed later is not shown; a held item gives neither title nor quote; the audit keeps ids only', async () => {
  const x = await setup();
  const a = await x.doc('Alpha', 'the versioned knowledge histories idea');
  const h = await x.doc('Held one', 'versioned knowledge histories in a held item');
  const id = await x.idea('versioned knowledge histories', { meaning: 'secret meaning words' });
  await x.add(id, a, 'versioned knowledge histories idea');
  await x.add(id, h, 'in a held item');
  await x.store.db.query(`update items set held=true where id=$1`, [h]);
  await x.store.db.query(`update items set body='rewritten' where id=$1`, [a]);
  const g = await x.call(owner, 'idea', { action: 'get', id });
  const da = g.documents.find((d: any) => d.item === a), dh = g.documents.find((d: any) => d.item === h);
  expect(da).toMatchObject({ quote: null, quote_changed: true, title: 'Alpha' });
  expect(dh).toMatchObject({ title: null, quote: null });
  const audit = JSON.stringify(await x.store.access.auditLog(100));
  for (const secret of ['versioned knowledge', 'secret meaning', 'held item']) expect(audit).not.toContain(secret);
  expect(audit).toContain('"action":"create"');
});

// ---- matching and suggestions ----

test('matching: every name as a whole phrase, then vectors; stored as suggestions, nothing in the feed before accepted; a rejection never comes back', async () => {
  const x = await setup();
  const hit = await x.doc('On memory', 'Persistent agent memory makes the agent remember.');
  const hit2 = await x.doc('Other words', 'Long-lived agent recall, as we name it.');
  const miss = await x.doc('Near miss', 'persistent agent memoryless design');           // not the whole phrase
  const priv = await x.doc('Private', 'persistent agent memory in a private note');
  await x.store.db.query(`update items set owner='kim' where id=$1`, [priv]);           // not the caller's to see
  const r = await x.call(owner, 'idea', { action: 'create', name: 'persistent agent memory', other_names: ['long-lived agent recall'] });
  expect(r.suggested).toBe(2);
  const id = r.idea.id;
  const s = await x.call(owner, 'idea', { action: 'suggestions', id });
  expect(s.suggestions.map((q: any) => q.item).sort()).toEqual([hit, hit2].sort());
  expect(s.suggestions.every((q: any) => q.how === 'name' && q.quote)).toBe(true);
  expect(s.suggestions.map((q: any) => q.item)).not.toContain(miss);
  // suggested: nowhere else
  expect(await x.call(owner, 'feed', { idea: id })).toEqual([]);
  expect(r.idea.count).toBe(0);
  expect((await x.call(owner, 'get', { id: hit })).ideas).toBeUndefined();
  expect((await x.call(owner, 'status')).idea_suggestions).toBe(2);
  // accept one, reject the other
  expect(await x.call(owner, 'idea', { action: 'accept', pairs: [{ idea: id, item: hit }] })).toEqual({ accepted: 1, skipped: 0 });
  expect(await x.call(owner, 'idea', { action: 'reject', pairs: [{ idea: id, item: hit2 }, { idea: id, item: 424242 }] })).toEqual({ rejected: 1, skipped: 1 });
  expect((await x.call(owner, 'feed', { idea: id })).map((h: any) => h.id)).toEqual([hit]);
  expect((await x.call(owner, 'feed', {})).find((h: any) => h.id === hit).ideas).toEqual([{ id, name: 'persistent agent memory' }]);
  expect((await x.call(owner, 'feed', {})).find((h: any) => h.id === miss).ideas).toBeUndefined();
  expect((await x.call(owner, 'get', { id: hit })).ideas).toEqual([{ id, name: 'persistent agent memory' }]);
  // matching again brings back neither the rejected nor the accepted one
  expect(await x.call(owner, 'idea', { action: 'match', id })).toEqual({ suggested: 0 });
  // removing keeps the pair rejected: never suggested again
  await x.call(owner, 'idea', { action: 'remove-item', id, item: hit });
  expect(await x.call(owner, 'idea', { action: 'match', id })).toEqual({ suggested: 0 });
  expect(await x.call(owner, 'feed', { idea: id })).toEqual([]);
});

test('the phrase pattern: whole words, any whitespace, regex characters taken literally; quotes compare without case and spacing', () => {
  const re = (name: string) => new RegExp(phrasePattern(name).replaceAll('[^[:alnum:]_]', '[^\\w]').replaceAll('[[:space:]]', '\\s'), 'i');
  expect(re('agent memory').test('an Agent\n  memory here')).toBe(true);
  expect(re('agent memory').test('agent memoryless')).toBe(false);
  expect(re('c++ tips').test('some c++ tips')).toBe(true);
  expect(re('a.b').test('axb')).toBe(false);
  expect(shows({ kind: 'mail', title: 'T', body: 'one  Two\nthree' }, 'two three')).toBe(true);
});

// ---- nesting, join, archive ----

test('one level: the wider IDEA counts its own and its children\'s documents once; a document held through a child is removed on the child', async () => {
  const x = await setup();
  const [d1, d2, d3] = [await x.doc('a', 'x'), await x.doc('b', 'y'), await x.doc('c', 'z')];
  const wide = await x.idea('agent design');
  const narrow = await x.idea('agent permissions');
  const leaf = await x.idea('sandbox escapes');
  await x.add(wide, d1); await x.add(narrow, d1); await x.add(narrow, d2); await x.add(leaf, d3);
  const nested = await x.call(owner, 'idea', { action: 'nest', id: narrow, parent: wide });
  expect(nested.parent).toEqual({ id: wide, name: 'agent design' });
  expect(await x.count(wide)).toBe(2);                                                  // d1 once, d2
  expect((await x.fail(owner, 'idea', { action: 'nest', id: leaf, parent: narrow })).message).toBe(`IDEA ${narrow} is inside ${wide}: one level only`);
  expect((await x.fail(owner, 'idea', { action: 'nest', id: wide, parent: leaf })).message).toBe(`IDEA ${wide} has IDEAs inside it: one level only`);
  const g = await x.call(owner, 'idea', { action: 'get', id: wide });
  expect(g.documents.find((d: any) => d.item === d2).via).toEqual({ id: narrow, name: 'agent permissions', kind: 'child' });
  expect(g.documents.find((d: any) => d.item === d1).via).toBeNull();
  expect((await x.fail(owner, 'idea', { action: 'remove-item', id: wide, item: d2 })).message).toBe(`item ${d2} is a document of IDEA ${narrow}, inside ${wide}: remove it there`);
  await x.call(owner, 'idea', { action: 'remove-item', id: narrow, item: d2 });
  expect(await x.count(wide)).toBe(1);
  // an archived parent: its child stays final and shows no parent
  await x.call(owner, 'idea', { action: 'archive', id: wide });
  expect((await x.call(owner, 'ideas')).ideas.find((i: any) => i.id === narrow)).toMatchObject({ state: 'final', parent: null });
});

test('join: the joined IDEA\'s rows stay its own and are read through it; a removal on into wins while joined; undo restores it exactly', async () => {
  const x = await setup();
  const [d1, d2, d3] = [await x.doc('a', 'x'), await x.doc('b', 'y'), await x.doc('c', 'z')];
  const into = await x.idea('agent memory');
  const from = await x.idea('persistent memory', { other_names: ['memory that lasts'] });
  await x.add(into, d1); await x.add(from, d1, undefined); await x.add(from, d2); await x.add(from, d3);
  const rows = async () => JSON.stringify((await x.store.db.query(`select idea_id, item_id, state, quote from idea_items where idea_id=$1 order by item_id`, [from])).rows);
  const before = await rows();
  const j = await x.call(owner, 'idea', { action: 'join', into, from });
  expect(j).toMatchObject({ count: 3, joined: [{ id: from, name: 'persistent memory' }] });
  // the joined IDEA answers get, refuses changes, keeps its names reserved
  expect((await x.call(owner, 'idea', { action: 'get', id: from })).idea.merged_into).toEqual({ id: into, name: 'agent memory' });
  expect((await x.fail(owner, 'idea', { action: 'rename', id: from, name: 'q' })).message).toBe(`IDEA ${from} is joined into ${into}: undo the join first`);
  expect((await x.fail(owner, 'idea', { action: 'create', name: 'Memory that lasts' })).message).toBe(`the name is already an IDEA: ${from}`);
  // remove a document that comes through the join: a rejected row on into, the joined IDEA's row unchanged
  const g = await x.call(owner, 'idea', { action: 'get', id: into });
  expect(g.documents.find((d: any) => d.item === d2).via).toEqual({ id: from, name: 'persistent memory', kind: 'joined' });
  await x.call(owner, 'idea', { action: 'remove-item', id: into, item: d2 });
  expect(await x.count(into)).toBe(2);
  expect(await rows()).toBe(before);
  // the feed agrees
  expect((await x.call(owner, 'feed', { idea: into })).map((h: any) => h.id).sort()).toEqual([d1, d3].sort());
  // undo: exactly as before
  const u = await x.call(owner, 'idea', { action: 'unjoin', id: from });
  expect(u.restored).toMatchObject({ id: from, count: 3, merged_into: null });
  expect(u.from).toMatchObject({ id: into, count: 1, joined: [] });
  expect(await rows()).toBe(before);
});

test('join refusals: parent and child, two levels by way of a join; nest sees children read through a join', async () => {
  const x = await setup();
  const p1 = await x.idea('p1'), c1 = await x.idea('c1'), p2 = await x.idea('p2'), c2 = await x.idea('c2'), solo = await x.idea('solo');
  await x.call(owner, 'idea', { action: 'nest', id: c1, parent: p1 });
  await x.call(owner, 'idea', { action: 'nest', id: c2, parent: p2 });
  expect((await x.fail(owner, 'idea', { action: 'join', into: p1, from: c1 })).message).toBe(`IDEA ${c1} and ${p1} are parent and child: un-nest first`);
  expect((await x.fail(owner, 'idea', { action: 'join', into: c1, from: p2 })).message).toBe(`IDEA ${c1} is inside ${p1} and ${p2} has IDEAs inside it: one level only`);
  // solo gets p2's child by joining p2 into it: solo may then not be nested
  await x.call(owner, 'idea', { action: 'join', into: solo, from: p2 });
  expect((await x.call(owner, 'idea', { action: 'get', id: solo })).idea.children).toEqual([{ id: c2, name: 'c2' }]);
  expect((await x.fail(owner, 'idea', { action: 'nest', id: solo, parent: p1 })).message).toBe(`IDEA ${solo} has IDEAs inside it: one level only`);
});

test('archive frees the names of the IDEA and of those joined into it; unarchive and unjoin refuse with the id of the IDEA that has the name now', async () => {
  const x = await setup();
  const a = await x.idea('alpha topic'), b = await x.idea('beta topic');
  await x.call(owner, 'idea', { action: 'join', into: a, from: b });
  await x.call(owner, 'idea', { action: 'archive', id: a });
  const a2 = await x.idea('Alpha Topic');
  const b2 = await x.idea('beta topic');
  expect((await x.fail(owner, 'idea', { action: 'unarchive', id: a })).message).toBe(`the name is already an IDEA: ${a2}`);
  await x.call(owner, 'idea', { action: 'archive', id: a2 });
  // a unarchived: its own name free again, but beta (joined) is held by b2
  expect((await x.fail(owner, 'idea', { action: 'unarchive', id: a })).message).toBe(`the name is already an IDEA: ${b2}`);
  await x.call(owner, 'idea', { action: 'archive', id: b2 });
  expect((await x.call(owner, 'idea', { action: 'unarchive', id: a })).state).toBe('final');
  // unjoin after the into was archived and its joined names taken
  const c = await x.idea('gamma'), d = await x.idea('delta');
  await x.call(owner, 'idea', { action: 'join', into: c, from: d });
  await x.call(owner, 'idea', { action: 'archive', id: c });
  const d2 = await x.idea('delta');
  expect((await x.fail(owner, 'idea', { action: 'unjoin', id: d })).message).toBe(`the name is already an IDEA: ${d2}`);
  // the database itself keeps a name unique among live IDEAs
  await expect(x.store.db.query(`insert into idea_names(idea_id, owner, name, norm, main, live) values($1, 'owner', 'delta', 'delta', false, true)`, [a])).rejects.toThrow();
});

// ---- counts, periods, filters ----

test('a count equals the feed\'s total for the same arguments: child, join, period and filters; with idea= the others count shared documents', async () => {
  const x = await setup();
  const old = await x.doc('old one', 'an old document', { days: 800, category: 'ai', visibility: 'public' });
  const mid = await x.doc('mid one', 'a mid document', { days: 200, category: 'science', kind: 'mail', visibility: 'public' });
  const now = await x.doc('new one', 'a new document', { category: 'ai', visibility: 'public' });
  const hidden = await x.doc('hidden', 'private, seen only with the private scope', { category: 'ai' });
  const wide = await x.idea('wide'), child = await x.idea('child'), joined = await x.idea('joined'), other2 = await x.idea('other');
  await x.add(wide, old); await x.add(child, mid); await x.add(child, old); await x.add(joined, now); await x.add(joined, hidden); await x.add(other2, now); await x.add(other2, mid);
  await x.call(owner, 'idea', { action: 'nest', id: child, parent: wide });
  await x.call(owner, 'idea', { action: 'join', into: wide, from: joined });
  const cases: Record<string, unknown>[] = [{}, { since: '1y' }, { since: '2y' }, { since: '5y' }, { since: 'all' }, { category: 'ai' }, { kind: 'mail' }, { since: '1y', category: 'ai' }];
  for (const args of cases) {
    for (const p of [owner, ownerNoPrivate]) {
      const counted = await x.count(wide, args, p);
      expect(counted).toBe(await x.feedTotal({ ...args, idea: wide }, p));
      expect((await x.call(p, 'feed', { ...args, idea: wide, limit: 100 })).length).toBe(counted);
    }
  }
  expect(await x.count(wide)).toBe(4);
  expect(await x.count(wide, {}, ownerNoPrivate)).toBe(3);
  expect(await x.count(wide, { since: '1y' })).toBe(3);
  expect(await x.count(wide, { since: '2y' })).toBe(3);
  expect(await x.count(wide, { since: '5y' })).toBe(4);
  // with idea= active, the others count the documents both have; the active one its own
  expect(await x.count(wide, { idea: other2 })).toBe(2);                                // now and mid, shared
  expect(await x.count(other2, { idea: other2 })).toBe(2);
  expect(await x.count(child, { idea: other2 })).toBe(1);                               // mid
  const list = await x.call(owner, 'ideas', { sort: 'count' });
  expect(list.any_ideas).toBe(true);
  expect(list.ideas.find((i: any) => i.id === wide)).toMatchObject({ first_added: expect.any(String), last_added: expect.any(String), children: [{ id: child, name: 'child' }] });
  // made_since: IDEAs made in the period, counted over all dates
  await x.store.db.query(`update ideas set decided_at = now() - interval '400 days' where id=$1`, [other2]);
  const recent = await x.call(owner, 'ideas', { made_since: '3m', sort: 'newest' });
  expect(recent.ideas.map((i: any) => i.id)).not.toContain(other2);
  expect(recent.ideas.find((i: any) => i.id === wide).count).toBe(4);
  expect((await x.call(owner, 'ideas', { since: '1w' })).any_ideas).toBe(true);
});

test('idea get: the count is exactly the documents over all pages, held items included for the owner', async () => {
  const x = await setup();
  const id = await x.idea('paged');
  for (let i = 0; i < 7; i++) await x.add(id, await x.doc(`d${i}`, 'text', { held: i === 3, days: i }));
  const seen: number[] = [];
  for (let off = 0; off < 10; off += 3) seen.push(...(await x.call(owner, 'idea', { action: 'get', id, limit: 3, offset: off })).documents.map((d: any) => d.item));
  const g = await x.call(owner, 'idea', { action: 'get', id, limit: 3 });
  expect(g.idea.count).toBe(7);
  expect(new Set(seen).size).toBe(7);
  expect((await x.call(owner, 'idea', { action: 'get', id, since: '2w' })).idea.count).toBe(7);
});

test('removing an item for good removes its IDEA rows and quotes', async () => {
  const x = await setup();
  const it = await x.doc('gone', 'a quote to forget');
  const id = await x.idea('forgettable', { item: it, quote: 'a quote to forget' });
  expect(await x.store.items.purge(it)).toBe(true);
  expect((await x.store.db.query(`select count(*)::int n from idea_items where item_id=$1`, [it])).rows[0]).toEqual({ n: 0 });
  expect(await x.count(id)).toBe(0);
});

test('matching by stored vectors: items near the accepted documents, within search\'s distance, never a held one', async () => {
  const x = await setup();
  const base = await x.doc('base', 'the accepted one');
  const near = await x.doc('near', 'different words entirely');
  const far = await x.doc('far', 'unrelated');
  const held = await x.doc('held near', 'also different', { held: true });
  const put = (id: number, v: number[]) => x.store.vectors.putChunks(id, 'm1', 'x', [{ ord: 0, text: 'x', vector: v }]);
  await put(base, [1, 0, 0]); await put(near, [0.95, 0.1, 0]); await put(far, [0, 0, 1]); await put(held, [0.99, 0.01, 0]);
  const id = await x.idea('a name no text has', { item: base });
  const s = (await x.call(owner, 'idea', { action: 'suggestions', id })).suggestions;
  expect(s.map((q: any) => q.item)).toEqual([near]);                                   // far is past search's vector distance
  expect(s[0]).toMatchObject({ how: 'vector', quote: null });
});

test('done when: an IDEA made from a two-year-old item is listed at all time and its click (feed over all dates) shows that item', async () => {
  const x = await setup();
  const it = await x.doc('Old essay', 'on compiled truth', { days: 760 });
  const id = await x.idea('compiled truth', { item: it, quote: 'compiled truth' });
  const top = await x.call(owner, 'ideas', { since: 'all' });
  expect(top.ideas.find((i: any) => i.id === id).count).toBe(1);
  expect((await x.call(owner, 'ideas', { since: '1y' })).ideas.find((i: any) => i.id === id)).toBeUndefined();   // no document there: left out
  const fresh = await x.call(owner, 'ideas', { made_since: '1w', sort: 'newest' });
  expect(fresh.ideas.find((i: any) => i.id === id).count).toBe(1);
  expect((await x.call(owner, 'feed', { idea: id })).map((h: any) => h.id)).toEqual([it]);
  expect((await x.call(owner, 'feed', { idea: id, since: '5y' })).map((h: any) => h.id)).toEqual([it]);
});

test('join and suggestions: a suggestion on into never hides a joined document; joined suggestions are listed and decided under the head, the joined IDEA\'s rows untouched', async () => {
  const x = await setup();
  const d1 = await x.doc('one', 'the topic word here');
  const d2 = await x.doc('two', 'beta words');
  const into = await x.idea('topic word');                                              // matching suggests d1 on into
  expect((await x.call(owner, 'idea', { action: 'suggestions', id: into })).suggestions.map((s: any) => s.item)).toEqual([d1]);
  const from = await x.idea('beta words');                                              // suggests d2 on from
  await x.add(from, d1);                                                                // from has d1 accepted
  const rows = async () => JSON.stringify((await x.store.db.query(`select item_id, state, quote, how from idea_items where idea_id=$1 order by item_id`, [from])).rows);
  const before = await rows();
  await x.call(owner, 'idea', { action: 'join', into, from });
  // d1: suggested on into, accepted on from: counted
  expect(await x.count(into)).toBe(1);
  expect((await x.call(owner, 'feed', { idea: into })).map((h: any) => h.id)).toEqual([d1]);
  // d2: from's suggestion, listed under into; d1 is not waiting any more (decided through from)
  const s = await x.call(owner, 'idea', { action: 'suggestions' });
  expect(s.suggestions.map((q: any) => [q.idea.id, q.item])).toEqual([[into, d2]]);
  expect((await x.call(owner, 'status')).idea_suggestions).toBe(1);
  // deciding a joined IDEA's own id is skipped (not a head); on the head it is a row on the head
  expect(await x.call(owner, 'idea', { action: 'accept', pairs: [{ idea: from, item: d2 }] })).toEqual({ accepted: 0, skipped: 1 });
  expect(await x.call(owner, 'idea', { action: 'accept', pairs: [{ idea: into, item: d2 }] })).toEqual({ accepted: 1, skipped: 0 });
  expect(await x.count(into)).toBe(2);
  expect(await rows()).toBe(before);
  await x.call(owner, 'idea', { action: 'remove-item', id: into, item: d2 });
  expect(await rows()).toBe(before);
  // undo: from as it was, its suggestion of d2 waiting under it again
  await x.call(owner, 'idea', { action: 'unjoin', id: from });
  expect(await rows()).toBe(before);
  expect((await x.call(owner, 'idea', { action: 'suggestions', id: from })).suggestions.map((q: any) => q.item)).toEqual([d2]);
  expect(await x.count(from)).toBe(1);
});

test('undoing a join refuses to make two levels: the parent was nested meanwhile, or the IDEA has children now', async () => {
  const x = await setup();
  const parent = await x.idea('parent'), child = await x.idea('child'), into = await x.idea('into'), q = await x.idea('q');
  await x.call(owner, 'idea', { action: 'nest', id: child, parent });
  await x.call(owner, 'idea', { action: 'join', into, from: child });
  // while child is away, parent has no children and may be nested under q
  await x.call(owner, 'idea', { action: 'nest', id: parent, parent: q });
  expect((await x.fail(owner, 'idea', { action: 'unjoin', id: child })).message).toBe(`undoing the join would put IDEA ${child} inside ${parent}, which is inside ${q} now: one level only`);
  await x.call(owner, 'idea', { action: 'nest', id: parent, parent: null });
  expect((await x.call(owner, 'idea', { action: 'unjoin', id: child })).restored.parent).toEqual({ id: parent, name: 'parent' });
});

test('names in other scripts and with commas: case aside, whole words; a taken name names its holder', async () => {
  const x = await setup();
  const hit = await x.doc('Заметка', 'Здесь про Постоянную Память агента и ещё.');
  const longer = await x.doc('Другое', 'постоянная памятливость агента');
  const r = await x.call(owner, 'idea', { action: 'create', name: 'постоянную память агента' });
  expect(r.documents_with_name).toBe(1);
  const s = (await x.call(owner, 'idea', { action: 'suggestions', id: r.idea.id })).suggestions;
  expect(s.map((q: any) => q.item)).toEqual([hit]);
  expect(s.map((q: any) => q.item)).not.toContain(longer);
  const comma = await x.idea('memory, agents, and tools');
  expect((await x.fail(owner, 'idea', { action: 'create', name: 'Memory,  agents, and TOOLS' })).message).toBe(`the name is already an IDEA: ${comma}`);
  expect((await x.fail(owner, 'idea', { action: 'add-name', id: r.idea.id, name: 'memory, agents, and tools' })).message).toBe(`the name is already an IDEA: ${comma}`);
});

test('a narrowing period or filter leaves out IDEAs with no document there, total too; no narrowing (made_since alone too) keeps them', async () => {
  const x = await setup();
  const old = await x.doc('old', 'x', { days: 760, category: 'ai' });
  const a = await x.idea('two years back', { item: old });
  const empty = await x.idea('nothing yet');
  const ids = async (args: Record<string, unknown>) => { const r = await x.call(owner, 'ideas', args); return { ids: r.ideas.map((i: any) => i.id).sort(), total: r.total }; };
  expect(await ids({})).toEqual({ ids: [a, empty].sort(), total: 2 });
  expect(await ids({ since: 'all' })).toEqual({ ids: [a, empty].sort(), total: 2 });
  expect(await ids({ since: '1w' })).toEqual({ ids: [], total: 0 });
  expect(await ids({ since: '5y' })).toEqual({ ids: [a], total: 1 });
  expect(await ids({ category: 'ai' })).toEqual({ ids: [a], total: 1 });
  expect(await ids({ made_since: '1w' })).toEqual({ ids: [a, empty].sort(), total: 2 });
  expect(await ids({ made_since: '1w', category: 'ai' })).toEqual({ ids: [a], total: 1 });
  expect((await x.call(owner, 'ideas', { since: '1w' })).any_ideas).toBe(true);
});

test('a late suggestion never replaces a decision: matching that read the items before a rejection does not bring it back', async () => {
  const x = await setup();
  const d = await x.doc('d', 'the late topic here');
  const id = await x.idea('late topic');                                                // suggests d
  await x.call(owner, 'idea', { action: 'reject', pairs: [{ idea: id, item: d }] });
  await x.store.ideas.setPair({ idea: id, item: d, state: 'suggested', how: 'name', origin: 'person', quote: 'q', score: 2 });   // as a match that read earlier
  expect(await x.store.ideas.pair(id, d)).toMatchObject({ state: 'rejected' });
  expect((await x.call(owner, 'idea', { action: 'suggestions', id })).suggestions).toEqual([]);
  await x.add(id, d);
  await x.store.ideas.setPair({ idea: id, item: d, state: 'suggested', how: 'name', origin: 'person' });
  expect(await x.store.ideas.pair(id, d)).toMatchObject({ state: 'accepted' });
});

test('"Review… filtered items" takes idea=: the same ids as the feed, a person\'s own IDEA only', async () => {
  const x = await setup();
  const [d1, d2, d3] = [await x.doc('a', 'x', { days: 3 }), await x.doc('b', 'y', { days: 2 }), await x.doc('c', 'z', { days: 1 })];
  const id = await x.idea('reviewed', { item: d1 });
  await x.add(id, d3);
  const filtered = (p: any, f: string) => (x.api as any).filtered(p, f, 50);
  const feedIds = (await x.call(owner, 'feed', { idea: id })).map((h: any) => h.id);
  expect((await filtered(owner, `idea=${id}&order=newest`)).ids).toEqual(feedIds);
  expect(feedIds).toEqual([d3, d1]);
  expect(feedIds).not.toContain(d2);
  await expect(filtered(other, `idea=${id}`)).rejects.toThrow(`no IDEA ${id}`);
  await expect(filtered(busAdmin, `idea=${id}`)).rejects.toThrow('the idea filter is for a person');
  const r: any = await x.api.call(owner, 'categorysuggest', { filter: `idea=${id}` });
  expect(r.ok && r.data.filtered).toBe(2);
});
