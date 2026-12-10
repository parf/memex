// M30 follow-up: research-made items (a report and the pages it fetched) have no triage of their own
// (H26); they take their request item's categories: at ingest, after the request's own triage when the
// run finished first, and by a backfill at start. A person's mark is never copied; a later pick on the
// request does not cascade; a person can still set a report's category.
import { test, expect, afterAll } from 'bun:test';
import type { Store } from '../storage/db';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { ingest } from '../ingest/ingest';
import { researchSteps } from './steps';
import { adminPrincipal, type SourcePolicy } from '../core/model';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const research: SourcePolicy = { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false };
const O = { maxOriginalBytes: 1e6 };
const cat = async (s: Store, id: number) => ((await s.items.internal(id))!.extra as any).enrich?.categorize;

async function request(s: Store, key = 'req', over: Record<string, unknown> = {}) {
  return (await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title: 'oolong origins', text: 'research: oolong origins', original: enc(key), ...over }, note, O)).id!;
}
/** What the research step stores: a report on the request, and a fetched page under the report. */
async function made(s: Store, req: number, run = 1) {
  const rep = (await ingest(s, { kind: 'report', source: 'research', sourceKey: `run:${run}:report`, title: 'Research: oolong', text: `report ${run}`, original: enc(`r${run}`),
    parentId: req, inheritFrom: req, extra: { research_run: run, request_item: req } }, research, O)).id!;
  const page = (await ingest(s, { kind: 'page', source: 'research', sourceKey: `https://example.org/${run}`, title: 'page', text: `page ${run}`, url: `https://example.org/${run}`, original: enc(`p${run}`),
    parentId: rep, inheritFrom: req, extra: { cited_by_report: rep, research_run: run } }, research, O)).id!;
  return { rep, page };
}
async function triage(s: Store, id: number, scores: Record<string, number>) {
  const t = researchSteps({ triageExecutor: '#t', researchExecutor: '#r', triageModel: 'jev', searchModel: 's', textModel: 't', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2 }).find(x => x.name === 'triage')!;
  await t.apply!({ store: s, item: (await s.items.internal(id))!, job: {} as any }, { route: 'note', category: Object.keys(scores)[0], model: 'jev', scores: { route: { note: 0.9 }, category: scores } });
}

test('a new report and its pages take the request\'s categories, marked as inherited; visibility as before', async () => {
  const s = await db.open();
  const req = await request(s);
  await triage(s, req, { software: 0.69, ai: 0.31 });
  const { rep, page } = await made(s, req);
  for (const id of [rep, page]) {
    expect(await cat(s, id)).toMatchObject({ category: 'software', list: [{ category: 'software', weight: 0.69 }, { category: 'ai', weight: 0.31 }], scores: { software: 0.69, ai: 0.31 }, inherited_from: req });
    expect((await s.items.internal(id))!).toMatchObject({ owner: 'owner', visibility: 'private' });
  }
  expect((await s.items.list(admin, { category: 'ai' })).map(i => i.id).sort((a, b) => a - b)).toEqual([req, rep, page]);
  await s.close();
});

test('a person\'s mark on the request is not copied; a later pick on the request does not cascade; a report can be set by hand', async () => {
  const s = await db.open();
  const req = await request(s);
  await triage(s, req, { software: 0.69, ai: 0.31 });
  await s.items.setCategory(req, 'home', {}, 'admin', ['software', 'ai', 'home']);
  const { rep, page } = await made(s, req);
  const c = await cat(s, rep);
  expect(c.by_person).toBeUndefined();
  expect(c.list.every((e: any) => e.by_person === undefined)).toBe(true);
  expect(c.category).toBe('home');
  await s.items.setCategory(req, 'ai', {}, 'admin', ['software', 'ai', 'home']);
  expect((await cat(s, rep)).category).toBe('home');                                    // no cascade
  expect(await s.items.setCategory(rep, 'science', {}, 'admin', ['science'])).toBe(true);
  expect(await cat(s, rep)).toMatchObject({ category: 'science', by_person: 'admin' });
  expect((await cat(s, page)).category).toBe('home');
  await s.close();
});

test('research finished before the request\'s triage: the triage fills its report and pages, not another request\'s', async () => {
  const s = await db.open();
  const req = await request(s); const other = await request(s, 'other');
  const a = await made(s, req, 1); const b = await made(s, other, 2);
  expect(await cat(s, a.rep)).toBeUndefined();
  await triage(s, req, { news: 0.8, science: 0.2 });
  expect(await cat(s, a.rep)).toMatchObject({ category: 'news', inherited_from: req });
  expect(await cat(s, a.page)).toMatchObject({ category: 'news', inherited_from: req });
  expect(await cat(s, b.rep)).toBeUndefined();
  await s.close();
});

test('the backfill at start fills old reports and pages, says how many, and a second start changes nothing', async () => {
  const s = await db.open();
  const req = await request(s); const none = await request(s, 'none');
  const old = await made(s, req, 1); const orphan = await made(s, none, 2);
  // as before this change: the request was triaged, its research items have no category
  await s.db.query(`update items set extra = jsonb_set(extra, '{enrich}', jsonb_build_object('categorize', $2::jsonb)) where id=$1`,
    [req, JSON.stringify({ category: 'health', list: [{ category: 'health', weight: 0.8 }], scores: { health: 0.8 } })]);
  const logs: string[] = [];
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, bus, m => logs.push(m), s);
  expect(logs).toContain('categories: 2 research items given their request\'s categories');
  for (const id of [old.rep, old.page]) expect(await cat(s, id)).toMatchObject({ category: 'health', inherited_from: req });
  for (const id of [orphan.rep, orphan.page]) expect(await cat(s, id)).toBeUndefined();          // its request has no category
  const snap = JSON.stringify((await s.db.query(`select id, owner, visibility, extra from items order by id`)).rows);
  logs.length = 0;
  await core.init();
  expect(logs.some(l => l.includes('research items'))).toBe(false);
  expect(JSON.stringify((await s.db.query(`select id, owner, visibility, extra from items order by id`)).rows)).toBe(snap);
  await core.close();
});
