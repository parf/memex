// M37 through the API: who may run, another person's run, the generic confirm, review and decide (all or nothing),
// and the privacy of the waiting answers everywhere jobs and runs show. Made-up model answers only.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { advance, runInline, type ModelCall, type IdeaRunSettings } from './idea-run';
import type { Principal } from './model';

const db = sharedStore();
afterAll(() => db.close());

const owner: Principal = { name: 'owner', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
const kim: Principal = { name: 'kim', user: 'kim', role: 'admin', seesPrivate: true, mayResearch: true };
const busAdmin: Principal = { name: '#ops/x@t', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
const client: Principal = { name: 'tok-client', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
const S: IdeaRunSettings = { topicModel: 'small', joinModel: 'strong', maxDocs: 400, maxModelChars: 12000, ownPlaces: ['note:own/'], exclude: [], joinTimeoutMs: 1000 };

const PHRASES = ['zebra caching', 'quokka routing', 'narwhal indexing'];
const fake: ModelCall = async o => {
  const usage = [{ purpose: o.purpose, model: o.model, cost: 0.0001, inputChars: o.text.length, cut: false, messageId: null } as any];
  const low = o.text.toLowerCase();
  let out: unknown = { pairs: [] };
  if (o.purpose === 'idea-topics') out = { topics: PHRASES.filter(p => low.includes(p)) };
  if (o.purpose === 'idea-join') out = { topics: [...new Set(o.text.split('TOPICS:\n')[1].split('\n').map(l => l.replace(/^\[own\] /, '').replace(/ \(.*$/, '')).filter(Boolean))].map(name => ({ name, meaning: `about ${name}`, aka: [] })) };
  if (o.purpose === 'idea-check') {
    const [head, doc] = o.text.split('\n\n<document');
    const lines = head.split('\n').slice(1).map(l => /^(\d+)\. ([^:]+)/.exec(l)).filter(Boolean) as RegExpExecArray[];
    out = { topics: lines.filter(m => doc.toLowerCase().includes(m[2])).map(m => ({ n: Number(m[1]), quote: m[2] })) };
  }
  return { text: JSON.stringify(out), model: o.model, usage };
};

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => 5), maxOriginalBytes: 1 << 20, ideaRun: S });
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
  const doc = async (title: string, text: string, o: { key?: string } = {}) => {
    const id = (await ingest(store, { kind: 'note', source: 'note', sourceKey: o.key ?? `k${++n}`, title, text, original: new TextEncoder().encode(`${title}${++n}`) },
      { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 })).id!;
    await store.db.query(`update items set route='content' where id=$1`, [id]);
    return id;
  };
  const deps = { store, call: fake, settings: S, limitUsd: () => 5 };
  const drive = async () => { for (let i = 0; i < 20; i++) { const ran = await runInline(deps); const ph = await advance(deps); if (!ran && (ph === null || ph === 'done')) break; } };
  /** a run to the end through the API; the proposals by name */
  const fullRun = async () => {
    const s = await call(owner, 'idea', { action: 'suggest' });
    await call(owner, 'idea', { action: 'suggest-go', run: s.run });
    await drive();
    const pr = await call(owner, 'idea', { action: 'proposals' });
    return { run: s.run as number, by: Object.fromEntries(pr.proposals.map((x: any) => [x.name, x])) as Record<string, any>, all: pr };
  };
  return { store, api, call, fail, doc, drive, fullRun };
}

test('only a person runs it; another person sees only that a run is going; the generic confirm does not start it', async () => {
  const x = await setup();
  await x.doc('A', 'zebra caching');
  for (const p of [busAdmin, client]) expect((await x.fail(p, 'idea', { action: 'suggest' })).error).toBe('denied');
  const s = await x.call(owner, 'idea', { action: 'suggest' });
  expect(s).toMatchObject({ state: 'waiting', items: 1, confirm: `idea suggest-go run=${s.run}` });
  expect(await x.call(kim, 'idea', { action: 'suggest' })).toEqual({ run: null, state: 'busy', note: expect.any(String) });
  for (const action of ['suggest-status', 'suggest-stop', 'suggest-go']) expect((await x.fail(kim, 'idea', { action, run: s.run })).error).toBe('not-found');
  for (const p of [owner, busAdmin]) expect((await x.fail(p, 'confirm', { estimate: s.run, yes: true })).message).toContain('suggest-go');
  expect((await x.call(owner, 'idea', { action: 'suggest-status' })).state).toBe('waiting');
  const stopped = await x.call(owner, 'idea', { action: 'suggest-stop', run: s.run });
  expect(stopped.state).toBe('stopped');
  expect((await x.fail(owner, 'idea', { action: 'suggest-go', run: s.run })).message).toContain('count again');
});

test('proposals: sentence, names, documents ticked with quotes, own notes marked; nothing for another person', async () => {
  const x = await setup();
  const a = await x.doc('A', 'zebra caching at work');
  const b = await x.doc('B', 'more zebra caching');
  const o = await x.doc('mine', 'quokka routing, my own idea', { key: 'own/q.md' });
  const { by, all } = await x.fullRun();
  expect(all.total).toBe(2);
  expect(by['zebra caching']).toMatchObject({ meaning: 'about zebra caching', why: 'sources', parent: null, other_names: [] });
  expect(by['zebra caching'].documents.map((d: any) => [d.item, d.quote, d.own_note]).sort()).toEqual([[a, 'zebra caching', false], [b, 'zebra caching', false]].sort());
  expect(by['quokka routing']).toMatchObject({ why: 'own-note', documents: [{ item: o, own_note: true }] });
  expect((await x.call(kim, 'idea', { action: 'proposals' })).total).toBe(0);
});

test('decide: several at once, accepted and rejected documents, reject remembered; a document held since is skipped', async () => {
  const x = await setup();
  const a = await x.doc('A', 'zebra caching one'), b = await x.doc('B', 'zebra caching two'), c = await x.doc('C', 'zebra caching three');
  const d1 = await x.doc('D', 'narwhal indexing one'), d2 = await x.doc('E', 'narwhal indexing two');
  const { by } = await x.fullRun();
  await x.store.db.query(`update items set held=true where id=$1`, [c]);
  const r = await x.call(owner, 'idea', { action: 'decide', ideas: [
    { id: by['zebra caching'].id, verdict: 'accept', name: 'zebra caches', accept_items: [a, c], reject_items: [b] },
    { id: by['narwhal indexing'].id, verdict: 'reject' },
  ] });
  expect(r).toMatchObject({ rejected: [by['narwhal indexing'].id], skipped: 1 });
  expect(r.accepted[0]).toMatchObject({ name: 'zebra caches', other_names: ['zebra caching'], state: 'final', count: 1 });
  const pairs = (await x.store.db.query<{ item: number; state: string }>(`select item_id::int item, state from idea_items where idea_id=$1 order by 1`, [by['zebra caching'].id])).rows;
  expect(pairs).toEqual([{ item: a, state: 'accepted' }, { item: b, state: 'rejected' }, { item: c, state: 'suggested' }]);
  // the rejected IDEA keeps its names but does not hold them: the owner may still make one by hand
  expect((await x.call(owner, 'idea', { action: 'create', name: 'narwhal indexing' })).idea.name).toBe('narwhal indexing');
  expect((await x.call(owner, 'idea', { action: 'proposals' })).total).toBe(0);
  void d1; void d2;
});

test('decide: a document deleted since the page was read is skipped, not a refusal; an item that never was a document refuses', async () => {
  const x = await setup();
  const a = await x.doc('A', 'zebra caching one'), b = await x.doc('B', 'zebra caching two'), c = await x.doc('C', 'zebra caching three');
  const other = await x.doc('O', 'nothing here');
  const { by } = await x.fullRun();
  const z = by['zebra caching'].id;
  expect((await x.fail(owner, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'accept', accept_items: [a, b, c, other] }] })).message).toBe(`item ${other} is not a document of IDEA ${z}`);
  await x.store.items.purge(c);
  const r = await x.call(owner, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'accept', accept_items: [a, b, c] }] });
  expect(r).toMatchObject({ skipped: 1, accepted: [{ id: z, count: 2 }] });
});

test('decide is all or nothing: one bad decision changes nothing; a document in neither list refuses; errors carry ids only', async () => {
  const x = await setup();
  const a = await x.doc('A', 'zebra caching one'), b = await x.doc('B', 'zebra caching two');
  await x.doc('D', 'narwhal indexing one'); await x.doc('E', 'narwhal indexing two');
  const { by } = await x.fullRun();
  const z = by['zebra caching'].id, nw = by['narwhal indexing'].id;
  const neither = await x.fail(owner, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'accept', accept_items: [a] }] });
  expect(neither.message).toBe(`item ${b} of IDEA ${z} is in neither list`);
  const bad = await x.fail(owner, 'idea', { action: 'decide', ideas: [{ id: nw, verdict: 'reject' }, { id: z, verdict: 'join', into: 999999, accept_items: [a, b] }] });
  expect(bad).toEqual({ error: 'not-found', message: `IDEA ${z}: no final IDEA 999999` });
  expect((await x.call(owner, 'idea', { action: 'proposals' })).total).toBe(2);                 // the reject did not happen
  const taken = await x.call(owner, 'idea', { action: 'create', name: 'taken name' });
  const t = await x.fail(owner, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'accept', name: 'Taken Name', accept_items: [a, b] }] });
  expect(t.message).toBe(`the name is already an IDEA: ${taken.idea.id}`);
  expect((await x.fail(kim, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'reject' }] })).error).toBe('not-found');
  const audit = (await x.store.db.query<{ detail: any }>(`select detail from audit where op='idea' order by id`)).rows.map(r => JSON.stringify(r.detail)).join(' ');
  expect(audit).not.toContain('zebra');
  expect(audit).not.toContain('Taken');
});

test('join into a final IDEA and nesting under one: one level only; a proposed parent not accepted refuses unless parent is given', async () => {
  const x = await setup();
  const a = await x.doc('A', 'zebra caching one'), b = await x.doc('B', 'zebra caching two');
  const { by } = await x.fullRun();
  const z = by['zebra caching'].id;
  const fin = (await x.call(owner, 'idea', { action: 'create', name: 'caching' })).idea.id;
  const inner = (await x.call(owner, 'idea', { action: 'create', name: 'inner thing', parent: fin })).idea.id;
  expect((await x.fail(owner, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'accept', parent: inner, accept_items: [a, b] }] })).message).toContain('one level only');
  const r = await x.call(owner, 'idea', { action: 'decide', ideas: [{ id: z, verdict: 'join', into: fin, accept_items: [a, b] }] });
  expect(r.joined[0]).toMatchObject({ id: z, merged_into: { id: fin } });
  expect((await x.call(owner, 'ideas')).ideas.find((i: any) => i.id === fin).count).toBe(2);
  // a proposed parent that is a suggestion not accepted in the call
  await x.store.db.query(`insert into ideas(owner,name,state,origin,made_by,why) values('owner','wide one','suggested','model','owner','sources')`);
  const wide = (await x.store.db.query<{ id: number }>(`select id::int id from ideas where name='wide one'`)).rows[0].id;
  await x.store.db.query(`insert into ideas(owner,name,state,origin,made_by,why,parent) values('owner','narrow one','suggested','model','owner','sources',$1)`, [wide]);
  const narrow = (await x.store.db.query<{ id: number }>(`select id::int id from ideas where name='narrow one'`)).rows[0].id;
  expect((await x.fail(owner, 'idea', { action: 'decide', ideas: [{ id: narrow, verdict: 'accept' }] })).message).toBe(`IDEA ${narrow}: its proposed parent ${wide} is not accepted in this call; give parent`);
  expect((await x.call(owner, 'idea', { action: 'decide', ideas: [{ id: narrow, verdict: 'accept', parent: null }] })).accepted[0].parent).toBeNull();
});

test('privacy: topics, quotes and names of a run show in no trace, runs, status, estimates or audit, not to a bus administrator', async () => {
  const x = await setup();
  const a = await x.doc('A', 'zebra caching one');
  await x.doc('B', 'zebra caching two');
  const { run } = await x.fullRun();
  const seen: string[] = [];
  for (const p of [busAdmin, owner]) {
    seen.push(JSON.stringify(await x.call(p, 'trace', { id: a })));
    seen.push(JSON.stringify(await x.call(p, 'status')));
    seen.push(JSON.stringify(await x.api.call(p, 'runs', { id: a })));
    seen.push(JSON.stringify(await x.api.call(p, 'recatstatus', { run })));
  }
  seen.push(JSON.stringify(await x.call(owner, 'idea', { action: 'suggest-status', run })));
  seen.push(JSON.stringify((await x.store.db.query(`select * from audit`)).rows));
  seen.push(JSON.stringify((await x.store.db.query(`select * from estimates`)).rows));
  seen.push(JSON.stringify((await x.store.db.query(`select * from job_history`)).rows));
  for (const s of seen) { expect(s).not.toContain('zebra'); expect(s).not.toContain('about '); }
  // the bus administrator cannot read them through the IDEA ops either
  expect((await x.fail(busAdmin, 'idea', { action: 'proposals' })).error).toBe('denied');
  expect((await x.fail(busAdmin, 'idea', { action: 'suggest-status', run })).error).toBe('denied');
});

test('rejecting or joining a proposed parent: its undecided children follow, the page shows and saves them', async () => {
  const x = await setup();
  const ins = async (name: string, parent: number | null) => (await x.store.db.query<{ id: number }>(`insert into ideas(owner,name,state,origin,made_by,why,parent) values('owner',$1,'suggested','model','owner','sources',$2) returning id::int id`, [name, parent])).rows[0].id;
  const wide = await ins('wide one', null), narrow = await ins('narrow one', wide);
  await x.call(owner, 'idea', { action: 'decide', ideas: [{ id: wide, verdict: 'reject' }] });
  expect((await x.call(owner, 'idea', { action: 'proposals' })).proposals.find((p: any) => p.id === narrow).parent).toBeNull();
  expect((await x.call(owner, 'idea', { action: 'decide', ideas: [{ id: narrow, verdict: 'accept' }] })).accepted[0].parent).toBeNull();
  const top = (await x.call(owner, 'idea', { action: 'create', name: 'top final' })).idea.id;
  const w2 = await ins('wide two', null), n2 = await ins('narrow two', w2);
  await x.call(owner, 'idea', { action: 'decide', ideas: [{ id: w2, verdict: 'join', into: top }] });
  expect((await x.call(owner, 'idea', { action: 'proposals' })).proposals.find((p: any) => p.id === n2).parent).toMatchObject({ id: top, state: 'final' });
});
