// M31 part A: categorize again. Eligibility (no item from a source without external models, no person's
// pick, no archived, held, research-made or unfetched link), the category-only step, one click under the
// threshold, the run's ceiling, the per-step cap, stop, a changed list stops the run, rename and merge.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { Access } from '../access/access';
import { adminPrincipal, type SourcePolicy } from './model';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport, type StepSpec } from '../enrichment/worker';
import { categorizeStep, scopeIds, costPerItem } from './recategorize';
import { cliRequest, format as cliText } from '../cli/cli';

const admin = adminPrincipal('owner');
const O = { maxOriginalBytes: 1e6 };
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string, externalModels = true): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels, acceptsResearch: true });
const db = sharedStore();
afterAll(() => db.close());

async function setup(o: { confirmAbove?: number; cap?: number; limit?: number } = {}) {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  for (const n of ['note', 'off', 'gone', 'link']) await connectors.ensureSource(n, n === 'link' ? 'link' : 'note', 'owner');
  await store.db.query(`update sources set external_models=false where name in ('off','gone')`);
  const budget = new Budget(store, () => o.limit ?? 1);
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget, maxOriginalBytes: 1 << 20, recategorizeConfirmAboveUsd: o.confirmAbove });
  const sent: { id: number; step: string; answered?: boolean }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ id: jobIdOf(topic)!, step: JSON.parse(body).step }); return { ok: true }; } };
  const other: StepSpec = { name: 'other', paid: false, executor: '#x', leaseSec: 60, async build() { return {}; } };
  const w = new Worker(store, budget, t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {}, stepCaps: { categorize: o.cap ?? 8 } },
    [categorizeStep({ executor: '#t', model: 'jev', maxModelChars: 8000 }), other]);
  const answer = (scores: Record<string, number>, cost = 0.001) => JSON.stringify({ ok: true, result: { category: Object.keys(scores)[0], scores, model: 'jev' }, usage: [{ purpose: 'categorize', model: 'jev', cost }] });
  /** tick and answer every categorize job sent, until nothing more is sent */
  const drain = async (scores: Record<string, number>, cost = 0.001) => {
    for (let i = 0; i < 30; i++) {
      await w.tick(); await Bun.sleep(5);
      const open = sent.filter(x => !x.answered && x.step === 'categorize');
      if (!open.length && i > 2) break;
      for (const x of open) { x.answered = true; await w.onResult(x.id, answer(scores, cost)); }
    }
  };
  /** a note whose own triage has run (its arrival job done) */
  const note = async (key: string, source = 'note', externalModels = true, extra: Record<string, unknown> = {}) => {
    const id = (await ingest(store, { kind: 'note', source, sourceKey: key, title: key, text: `about ${key}`, original: enc(key), extra }, pol(source, externalModels), O)).id!;
    await store.db.query(`update jobs set state='done' where item_id=$1 and step='triage'`, [id]);
    return id;
  };
  const setCat = (id: number, c: unknown) => store.db.query(`update items set extra = jsonb_set(extra, '{enrich}', jsonb_build_object('categorize', $2::jsonb)) where id=$1`, [id, JSON.stringify(c)]);
  const cat = async (id: number) => ((await store.items.internal(id))!.extra as any).enrich?.categorize;
  const call = async (op: string, args: Record<string, unknown> = {}) => { const r: any = await api.call(admin, op, args); if (!r.ok) throw new Error(`${op}: ${r.message}`); return r.data; };
  return { store, api, w, sent, drain, note, setCat, cat, call };
}

test('eligibility: no item from a source without external models, no person\'s pick, archived, held, research-made or unfetched link', async () => {
  const x = await setup();
  const ok = await x.note('ok');
  const flagOff = await x.note('flag-off', 'note', false);
  const srcOff = await x.note('src-off', 'off');                                // its flag is true, the source is off now
  const person = await x.note('person'); await x.store.items.setCategory(person, 'home', {}, 'admin', ['home']);
  const archived = await x.note('archived'); await x.store.db.query(`update items set archived_at=now() where id=$1`, [archived]);
  const held = await x.note('held'); await x.store.db.query(`update items set held=true where id=$1`, [held]);
  const untrusted = await x.note('untrusted'); await x.store.db.query(`update items set trust='untrusted' where id=$1`, [untrusted]);
  const link = (await ingest(x.store, { kind: 'page', source: 'link', sourceKey: 'https://example.org/a', title: 'a', text: '', url: 'https://example.org/a', original: enc('a'),
    extra: { link: { state: 'to-fetch' } } }, pol('link'), O)).id!;
  const fetched = (await ingest(x.store, { kind: 'page', source: 'link', sourceKey: 'https://example.org/b', title: 'b', text: 'b page', url: 'https://example.org/b', original: enc('b'),
    extra: { link: { state: 'fetched' } } }, pol('link'), O)).id!;
  await x.store.db.query(`update jobs set state='done' where item_id=$1 and step='triage'`, [fetched]);
  const rep = (await ingest(x.store, { kind: 'report', source: 'research', sourceKey: 'run:1:report', title: 'r', text: 'r', original: enc('r'), inheritFrom: ok, extra: { request_item: ok } },
    { ...pol('research'), acceptsResearch: false }, O)).id!;
  const ignored = await x.note('ignored'); await x.store.db.query(`update items set route='ignore' where id=$1`, [ignored]);
  const untriaged = (await ingest(x.store, { kind: 'note', source: 'note', sourceKey: 'untriaged', title: 'u', text: 'u', original: enc('u') }, pol('note'), O)).id!;   // its own triage still queued
  const all = await scopeIds(x.store, { kind: 'all' });
  expect(all).toEqual([ok, fetched]);
  for (const id of [flagOff, srcOff, person, archived, held, untrusted, link, rep, ignored, untriaged]) expect(all).not.toContain(id);
  // "uncategorized" is the feed's own: the eligible part of the feed's uncategorized list
  await x.setCat(fetched, { category: 'news', list: [{ category: 'news', weight: 0.9 }] });
  const feedUncat = (await x.store.items.list(admin, { category: '__uncategorized__', limit: 100 } as any)).map((i: any) => i.id);
  expect(await scopeIds(x.store, { kind: 'uncategorized' })).toEqual(feedUncat.filter((id: number) => all.includes(id)).sort((a: number, b: number) => a - b));
  expect(await scopeIds(x.store, { kind: 'uncategorized' })).toEqual([ok]);
  // "low": top weight under 0.50, never a person's pick
  await x.setCat(ok, { category: 'ai', list: [{ category: 'ai', weight: 0.45 }, { category: 'news', weight: 0.35 }] });
  expect(await scopeIds(x.store, { kind: 'low' })).toEqual([ok]);
  expect(await scopeIds(x.store, { kind: 'category', category: 'news' })).toEqual([ok, fetched]);
  expect(await scopeIds(x.store, { kind: 'source', source: 'link' })).toEqual([fetched]);
  await x.store.close();
});

test('a run under the threshold starts on one click; it writes M30 lists only, keeps a pick made while queued, and inherited children follow', async () => {
  const x = await setup();
  const a = await x.note('a'), b = await x.note('b');
  await x.store.db.query(`update items set route='content' where id in ($1,$2)`, [a, b]);
  const kid = (await ingest(x.store, { kind: 'report', source: 'research', sourceKey: 'run:1:report', title: 'r', text: 'r', original: enc('r'), inheritFrom: a, extra: { request_item: a } },
    { ...pol('research'), acceptsResearch: false }, O)).id!;
  const kid2 = (await ingest(x.store, { kind: 'report', source: 'research', sourceKey: 'run:2:report', title: 'r2', text: 'r2', original: enc('r2'), inheritFrom: a, extra: { request_item: a } },
    { ...pol('research'), acceptsResearch: false }, O)).id!;
  await x.setCat(a, { category: 'news', list: [{ category: 'news', weight: 0.4 }] });
  await x.store.items.inheritCategories();
  await x.store.items.setCategory(kid2, 'health', {}, 'admin', ['health']);
  const r = await x.call('recategorize', {});
  expect(r).toMatchObject({ items: 2, state: 'confirmed', scope: 'all', cost_usd: 0.01, per_item_usd: 0.002 });   // 0.004, shown and kept as the 0.01 floor
  await x.store.items.setCategory(b, 'home', {}, 'admin', ['home']);              // a person's pick while queued
  await x.drain({ science: 0.7, ai: 0.3 });
  expect(await x.cat(a)).toMatchObject({ category: 'science', list: [{ category: 'science', weight: 0.7 }, { category: 'ai', weight: 0.3 }], instruction: 'categorize@1' });
  expect((await x.cat(b)).by_person).toBe('admin');
  expect((await x.cat(b)).category).toBe('home');
  expect(await x.cat(kid)).toMatchObject({ category: 'science', inherited_from: a });
  expect((await x.cat(kid2)).category).toBe('health');
  const it = (await x.store.items.internal(a))!;
  expect(it.route).toBe('content');
  expect((it.extra as any).research).toBeUndefined();
  // no enrich and no triage from it: the item's own triage job from its arrival is untouched
  expect((await x.store.jobs.ofItem(a)).map(j => `${j.step}:${j.state}`).sort()).toEqual(['categorize:done', 'free:ready', 'triage:done']);
  expect(await x.call('recatstatus', { run: r.run })).toMatchObject({ run: r.run, state: 'done', jobs: { done: 2 } });   // b: skipped, a person chose
  await x.store.close();
});

test('above the threshold the run waits for a confirm; a second click joins it, another scope is refused; stop drops its jobs', async () => {
  const x = await setup({ confirmAbove: 0.001 });
  await x.note('a'); await x.note('b');
  const r = await x.call('recategorize', { scope: 'uncategorized' });
  expect(r).toMatchObject({ state: 'waiting', items: 2, confirm: `confirm estimate ${r.run} yes` });
  expect((await x.call('recategorize', { scope: 'uncategorized' })).run).toBe(r.run);
  const other: any = await x.api.call(admin, 'recategorize', { scope: 'all' });
  expect(other).toMatchObject({ ok: false });
  const st = await x.call('recatstop', { run: r.run });
  expect(st).toMatchObject({ state: 'stopped', dropped: 2, jobs: { dropped: 2 } });
  await x.w.tick(); await Bun.sleep(5);
  expect(x.sent).toHaveLength(0);
  // more than today's remaining budget waits too
  const y = await setup({ limit: 0.003 });
  await y.note('a'); await y.note('b');
  expect(await y.call('recategorize', {})).toMatchObject({ state: 'waiting', reason: "more than today's remaining budget" });
  await x.store.close(); await y.store.close();
});

test('checked again at send: a source turned off, an item archived, ignored, held or untrusted after the hold is not sent; a bad answer is refused, not stored', async () => {
  const x = await setup({ confirmAbove: 0 });
  const a = await x.note('a'), b = await x.note('b'), c = await x.note('c'), d = await x.note('d');
  await x.setCat(d, { category: 'news', list: [{ category: 'news', weight: 0.9 }], scores: { news: 0.9 } });
  const r = await x.call('recategorize', {});
  await x.store.db.query(`update sources set external_models=false where name='note'`);
  await x.call('confirm', { estimate: r.run, yes: true });
  await x.drain({ ai: 1 });
  expect(x.sent).toHaveLength(0);
  await x.store.db.query(`update sources set external_models=true where name='note'`);
  const y = await setup({ confirmAbove: 0 });
  const e = await y.note('e'), f = await y.note('f'), g = await y.note('g'), h = await y.note('h'), u = await y.note('u');
  await y.setCat(g, { category: 'news', list: [{ category: 'news', weight: 0.9 }], scores: { news: 0.9 } });
  const r2 = await y.call('recategorize', {});
  expect(r2.items).toBe(5);
  await y.store.db.query(`update items set archived_at=now() where id=$1`, [e]);
  await y.store.db.query(`update items set route='ignore' where id=$1`, [f]);
  await y.store.db.query(`update items set held=true where id=$1`, [h]);          // a new secret pattern holds it while it waits
  await y.store.db.query(`update items set trust='untrusted' where id=$1`, [u]);
  await y.call('confirm', { estimate: r2.run, yes: true });
  await y.w.tick(); await Bun.sleep(5);
  const sentIds = y.sent.map(s => s.id);
  expect(sentIds).toHaveLength(1);                                                // only g
  await y.w.onResult(sentIds[0], JSON.stringify({ ok: true, result: { category: 'gardening', scores: null, model: 'jev' }, usage: [] }));
  expect(await y.cat(g)).toMatchObject({ category: 'news', list: [{ category: 'news', weight: 0.9 }] });   // kept
  expect((await y.store.jobs.ofItem(g)).find(j => j.step === 'categorize')!.state).toBe('ready');          // retries
  void a; void b; void c;
  await x.store.close(); await y.store.close();
});

test('the run stops at its ceiling (the confirmed cost); the rest is dropped; spend overshoots by at most the calls in flight', async () => {
  const x = await setup({ cap: 1 });
  for (const k of ['a', 'b', 'c', 'd', 'e']) await x.note(k);
  const r = await x.call('recategorize', {});
  expect(r).toMatchObject({ items: 5, cost_usd: 0.01, state: 'confirmed' });
  await x.drain({ news: 1 }, 0.004);                                              // each call costs twice the estimate
  const st = await x.call('recatstatus', { run: r.run });
  expect(st.state).toBe('capped');
  expect(st.jobs.dropped).toBeGreaterThan(0);
  expect(st.spent_usd).toBeLessThanOrEqual(0.01 + 1e-9);                         // each call reserves the costliest so far
  expect(st.jobs.done).toBe(2);
  await x.store.close();
});

test('at most `cap` categorize jobs run at once, and other steps still start meanwhile', async () => {
  const x = await setup({ cap: 3 });
  const ids: number[] = [];
  for (let i = 0; i < 8; i++) ids.push(await x.note(`n${i}`));
  await x.call('recategorize', {});
  await x.store.jobs.add(ids[0], 'other');
  for (let i = 0; i < 5; i++) { await x.w.tick(); await Bun.sleep(5); }
  expect(x.sent.filter(s => s.step === 'categorize')).toHaveLength(3);
  expect(x.sent.some(s => s.step === 'other')).toBe(true);
  await x.store.close();
});

test('saving the category list or renaming stops the run; rename and merge keep a person\'s pick and sum weights and scores', async () => {
  const x = await setup({ confirmAbove: 0 });
  const a = await x.note('a'), b = await x.note('b');
  const r = await x.call('recategorize', {});
  expect(r.state).toBe('waiting');
  const saved = await x.call('setcategories', { yaml: 'ai: AI\nsoftware: Software\nnews: News\nhome: Home\nscience: Science\n' });
  expect(saved.stopped_run).toBe(r.run);
  expect((await x.call('recatstatus', { run: r.run })).state).toBe('stopped');
  await x.setCat(a, { category: 'ai', list: [{ category: 'ai', weight: 0.4 }, { category: 'software', weight: 0.35 }], scores: { ai: 0.4, software: 0.35, news: 0.25 } });
  await x.store.items.setCategory(b, 'software', {}, 'admin', ['ai', 'software', 'news', 'home', 'science']);
  const m = await x.call('renamecategory', { from: ['ai', 'software'], to: 'tech', description: 'Technology' });
  expect(m.items).toBe(2);
  expect(Object.keys(m.categories).sort()).toEqual(['home', 'news', 'science', 'tech']);
  expect(await x.cat(a)).toMatchObject({ category: 'tech', list: [{ category: 'tech', weight: 0.75 }], scores: { tech: 0.75, news: 0.25 } });
  const cb = await x.cat(b);
  expect(cb).toMatchObject({ category: 'tech', by_person: 'admin' });
  expect(cb.list[0]).toMatchObject({ category: 'tech', weight: 1, by_person: 'admin' });
  // a person's next pick still sees the model's entries under the new name
  await x.store.items.setCategory(a, 'home', {}, 'admin', Object.keys(m.categories));
  expect((await x.cat(a)).list.map((e: any) => e.category)).toEqual(['home', 'tech']);
  const bad: any = await x.api.call(admin, 'renamecategory', { from: ['nope'], to: 'x' });
  expect(bad).toMatchObject({ ok: false, error: 'bad-request' });
  await x.store.close();
});

test('admin only, and the CLI words', async () => {
  const x = await setup();
  const client = { name: 'c', user: 'owner', role: 'client' as const, seesPrivate: false, mayResearch: false };
  for (const op of ['recategorize', 'recatstatus', 'recatstop', 'renamecategory']) expect(await x.api.call(client, op, {})).toMatchObject({ ok: false, error: 'denied' });
  expect(cliRequest(['categories', 'recategorize', 'uncategorized']).cmd).toEqual({ op: 'recategorize', args: { scope: 'uncategorized' } });
  expect(cliRequest(['categories', 'recategorize', '--source', 'mail']).cmd).toEqual({ op: 'recategorize', args: { source: 'mail' } });
  expect(cliRequest(['categories', 'recategorize', '--uncategorized']).cmd).toEqual({ op: 'recategorize', args: { scope: 'uncategorized' } });
  expect(cliRequest(['categories', 'recategorize', '--low']).cmd).toEqual({ op: 'recategorize', args: { scope: 'low' } });
  expect(cliRequest(['categories', 'status', '7']).cmd).toEqual({ op: 'recatstatus', args: { run: 7 } });
  expect(cliRequest(['categories', 'stop', '7']).cmd).toEqual({ op: 'recatstop', args: { run: 7 } });
  expect(cliRequest(['categories', 'rename', 'ai,software', 'tech']).cmd).toEqual({ op: 'renamecategory', args: { from: ['ai', 'software'], to: 'tech' } });
  await x.store.close();
});

test('a person\'s pick made while the call is out wins over the answer', async () => {
  const x = await setup();
  const a = await x.note('a');
  await x.call('recategorize', {});
  await x.w.tick(); await Bun.sleep(5);
  expect(x.sent.filter(s => s.step === 'categorize')).toHaveLength(1);           // sent, not answered yet
  await x.store.items.setCategory(a, 'home', {}, 'admin', ['home', 'news']);
  await x.drain({ news: 1 });
  expect(await x.cat(a)).toMatchObject({ category: 'home', by_person: 'admin' });
  await x.store.close();
});

test('M31 fixes (a): no triage job, or a triage held or waiting, does not block; only one about to run does; the answer says why the rest is out', async () => {
  const x = await setup({ confirmAbove: 0 });
  const noJob = await x.note('no-job'); await x.store.db.query(`delete from jobs where item_id=$1 and step='triage'`, [noJob]);
  const heldTriage = await x.note('held-triage'); await x.store.db.query(`update jobs set state='held' where item_id=$1 and step='triage'`, [heldTriage]);
  const waitTriage = await x.note('wait-triage'); await x.store.db.query(`update jobs set state='waiting' where item_id=$1 and step='triage'`, [waitTriage]);
  const dueTriage = await x.note('due-triage'); await x.store.db.query(`update jobs set state='ready' where item_id=$1 and step='triage'`, [dueTriage]);
  const off = await x.note('off', 'off');
  const link = (await ingest(x.store, { kind: 'page', source: 'link', sourceKey: 'https://example.org/a', title: 'a', text: '', url: 'https://example.org/a', original: enc('a'),
    extra: { link: { state: 'could-not-be-fetched' } } }, pol('link'), O)).id!;
  await x.store.db.query(`delete from jobs where item_id=$1 and step='triage'`, [link]);
  // a report whose request has no category yet: it follows its request; one whose request has one takes it now, free
  const req = await x.note('req'); await x.store.db.query(`update jobs set state='ready' where item_id=$1 and step='triage'`, [req]);
  const rep = (await ingest(x.store, { kind: 'report', source: 'research', sourceKey: 'run:1:report', title: 'r', text: 'r', original: enc('r'), inheritFrom: req, extra: { request_item: req } },
    { ...pol('research'), acceptsResearch: false }, O)).id!;
  const req2 = await x.note('req2');
  await x.store.db.query(`update items set extra = jsonb_set(extra, '{enrich}', jsonb_build_object('categorize', $2::jsonb)) where id=$1`, [req2, JSON.stringify({ category: 'home', list: [{ category: 'home', weight: 0.8 }] })]);
  const rep2 = (await ingest(x.store, { kind: 'report', source: 'research', sourceKey: 'run:2:report', title: 'r2', text: 'r2', original: enc('r2'), inheritFrom: req2, extra: { request_item: req2 } },
    { ...pol('research'), acceptsResearch: false }, O)).id!;
  await x.store.db.query(`update items set extra = extra #- '{enrich,categorize}' where id=$1`, [rep2]);       // as before the inherit fix
  const r = await x.call('recategorize', { scope: 'uncategorized' });
  expect(r.items).toBe(3);
  expect(await scopeIds(x.store, { kind: 'uncategorized' })).toEqual([noJob, heldTriage, waitTriage]);
  expect(r.inherited).toBe(1);
  expect((await x.cat(rep2)).category).toBe('home');
  expect(r.not_eligible).toEqual({ 'its own triage is about to run': 2, 'external models off': 1, 'link page not fetched': 1, 'research outputs follow their request': 1 });
  expect((await x.call('recatstatus', { run: r.run })).not_eligible['external models off']).toBe(1);
  void off; void dueTriage; void rep;
  await x.store.close();
});

test('M31 fixes (b): the estimate per item never drops below the flat one; a run\'s ceiling is at least 0.01 USD', async () => {
  const x = await setup();
  // cheap triage calls (0.00002 each, as live): the mean +20% is far below a categorize call; the flat 0.002 holds
  for (let i = 1; i <= 6; i++) await x.store.usage.record({ purpose: 'triage', model: 'jev', cost: 0.00002, itemId: i } as any);
  expect(await costPerItem(x.store)).toBe(0.002);
  for (let i = 1; i <= 6; i++) await x.store.usage.record({ purpose: 'categorize', model: 'jev', cost: 0.01, itemId: 100 + i } as any);
  expect(await costPerItem(x.store)).toBeGreaterThan(0.002);                    // a costlier mean is used, +20%
  await x.store.close();
  // 3 items at 0.003 a call: 0.009 in all, over 3 × 0.002 but under the 0.01 floor, which is the run's shown cost too: the run finishes
  const y = await setup({ cap: 1 });
  for (const k of ['a', 'b', 'c']) await y.note(k);
  const r = await y.call('recategorize', {});
  expect(r).toMatchObject({ cost_usd: 0.01, per_item_usd: 0.002, cost_label: 'up to 0.01 USD' });
  await y.drain({ news: 1 }, 0.003);
  const st = await y.call('recatstatus', { run: r.run });
  expect(st).toMatchObject({ state: 'done', jobs: { done: 3 } });
  expect(st.spent_usd).toBeCloseTo(0.009, 6);
  await y.store.close();
});

test('M31 fixes (c): estimates read as ceilings, "up to"', async () => {
  const x = await setup({ confirmAbove: 0 });
  await x.note('a');
  const r = await x.call('recategorize', {});
  // the label, the stored estimate and the ceiling are one number (the 0.01 floor for a small run)
  expect(r.cost_label).toBe('up to 0.01 USD');
  expect((await x.call('recatstatus', { run: r.run })).cost_label).toBe('up to 0.01 USD');
  expect(Number((await x.store.db.query<{ c: number }>(`select cost_usd::float8 c from estimates where id=$1`, [r.run])).rows[0].c)).toBe(0.01);
  expect(cliText('recategorize', r)).toContain('up to 0.0100 USD');
  expect(cliText('resummarize', { estimate: 3, items: 2, cost_usd: 0.006, instruction: 'summarize@2' })).toContain('up to 0.0060 USD');
  await x.store.close();
});

test('an item whose source has no row (added through the web or the API) is eligible by its own flag; a source row that says off still wins', async () => {
  const x = await setup();
  const web = await x.note('web-added');
  const webOff = await x.note('web-off', 'note', false);
  await x.store.db.query(`update items set source='web' where id = any($1)`, [[web, webOff]]);   // no 'web' row
  expect(await scopeIds(x.store, { kind: 'all' })).toContain(web);
  expect(await scopeIds(x.store, { kind: 'all' })).not.toContain(webOff);
  const r = await x.call('recategorize', {});
  expect(r.not_eligible).not.toHaveProperty('its source is gone');
  expect(r.not_eligible['external models off']).toBeGreaterThanOrEqual(1);
  await x.drain({ news: 1 });
  expect((await x.cat(web))?.category).toBe('news');                          // built and sent, not skipped
  expect((await x.cat(webOff))?.category).toBeUndefined();
  await x.store.close();
});
