// Storage tests (M2 acceptance).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { Store } from './db';
import { MIGRATIONS, SCHEMA_VERSION } from './schema';
import type { NewItem } from './items';
import { adminPrincipal, type Principal } from '../core/model';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'memex-st-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const item = (key: string, body = 'alpha beta', over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: key, contentHash: 'h-' + key, title: 'T ' + key, body,
  owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: enc(body), truncated: false }, ...over,
});

test('SCHEMA_VERSION equals MIGRATIONS.length; no empty or placeholder entries', () => {
  expect(SCHEMA_VERSION).toBe(MIGRATIONS.length);
  for (let i = 0; i < MIGRATIONS.length; i++) {
    const m = MIGRATIONS[i].trim();
    expect(m.length).toBeGreaterThan(10);
  }
});

test('fresh start creates the database; a second start changes nothing', async () => {
  const d = tmp();
  let s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  await s.items.store(item('a'), [{ step: 'triage' }]);
  await s.close();
  s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(await s.items.count(admin)).toBe(1);
  expect((await s.jobs.counts()).ready).toBe(1);
  await s.close();
});

test('a v1 database is upgraded in place, keeping its items', async () => {
  const d = tmp();
  const old = await PGlite.create(join(d, 'pg'));
  await old.exec(MIGRATIONS[0]);
  await old.query(`insert into meta(key,value) values('schema','1')`);
  await old.query(`insert into items(kind,source,source_key,content_hash,title,body) values('mail','mail','<m1>','abc','Hi','body')`);
  await old.query(`insert into originals(item_id,bytes,size) values(1,'\\x00'::bytea,1)`);
  await old.close();
  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  const it = await s.items.get(admin, 1);
  expect(it?.title).toBe('Hi');
  expect(it?.trust).toBe('trusted');
  expect(await s.items.findByHash('abc', 1)).toBe(1);
  await s.close();
});

test('the same source key stored twice leaves one item, also via a sighting', async () => {
  const s = await db.open();
  const a = await s.items.store(item('k1'));
  const b = await s.items.store(item('k1', 'other text'));
  expect(a.created).toBe(true);
  expect(b).toEqual({ id: a.id, created: false });
  await s.items.sighting(a.id, 'link', 'https://x.test/');
  const c = await s.items.store(item('https://x.test/', 'x', { source: 'link' }));
  expect(c).toEqual({ id: a.id, created: false });
  expect(await s.items.count(admin)).toBe(1);
  await s.close();
});

test('an update adds an original and alters none', async () => {
  const s = await db.open();
  const { id } = await s.items.store(item('u', 'v1 text'));
  await s.items.update(id, { contentHash: 'h2', title: 'T2', body: 'v2 text', original: { bytes: enc('v2 text'), truncated: false } });
  const os = await s.items.originals(admin, id);
  expect(os.length).toBe(2);
  expect(os[0].content_hash).toBe('h-u');
  const first = await s.db.query<{ bytes: Uint8Array }>(`select bytes from originals where id=$1`, [os[0].id]);
  expect(new TextDecoder().decode(first.rows[0].bytes)).toBe('v1 text');
  expect((await s.items.get(admin, id))?.body).toBe('v2 text');
  await s.close();
});

test('item and first jobs are one step: a failure stores neither', async () => {
  const s = await db.open();
  // a job row that violates the schema (step null) makes the whole store fail
  await expect(s.items.store(item('atomic'), [{ step: null as unknown as string }])).rejects.toThrow();
  expect(await s.items.count(admin)).toBe(0);
  expect((await s.jobs.counts()).ready).toBe(0);
  await s.close();
});

test('the read function hides another user\'s items, private items from a narrow scope, and held items', async () => {
  const s = await db.open();
  await s.items.store(item('mine', 'zebra one'));
  await s.items.store(item('theirs', 'zebra two', { owner: 'test-hidden' }));
  await s.items.store(item('held', 'zebra three', { held: true }));
  const client: Principal = { name: 'tok1', user: 'owner', role: 'client', seesPrivate: false, mayResearch: false };
  const wide: Principal = { ...client, seesPrivate: true };
  expect((await s.items.searchText(admin, 'zebra')).map(r => r.source_key).sort()).toEqual(['held', 'mine']);
  expect(await s.items.count(admin)).toBe(2);
  expect(await s.items.count(client)).toBe(0);
  expect((await s.items.searchText(wide, 'zebra')).map(r => r.source_key)).toEqual(['mine']);
  const hidden = await s.items.findByKey('note', 'theirs');
  expect(await s.items.get(admin, hidden!)).toBeNull();
  await s.close();
});

test('filters: kind, read, starred, archived', async () => {
  const s = await db.open();
  const a = await s.items.store(item('f1'));
  await s.items.store(item('f2', 'x', { kind: 'mail' }));
  await s.items.setUserState('owner', a.id, { starred: true });
  expect((await s.items.list(admin, { kind: 'mail' })).length).toBe(1);
  expect((await s.items.list(admin, { starred: true })).map(r => r.id)).toEqual([a.id]);
  expect((await s.items.list(admin, { read: false })).length).toBe(2);
  await s.items.archive(a.id);
  expect(await s.items.count(admin)).toBe(1);
  expect(await s.items.count(admin, { includeArchived: true })).toBe(2);
  await s.close();
});

test('a person\'s route sticks against a model', async () => {
  const s = await db.open();
  const { id } = await s.items.store(item('r'));
  await s.items.setRoute(id, 'ignore', { by: 'me' }, true);
  expect(await s.items.setRoute(id, 'content', { model: 'm' })).toBe(false);
  expect((await s.items.get(admin, id))?.route).toBe('ignore');
  await s.close();
});

test('jobs: lease, retry with delay, park, lease sweep, late result ignored, coalesce', async () => {
  const s = await db.open();
  const { id } = await s.items.store(item('j'), [{ step: 'enrich' }]);
  let j = await s.jobs.lease(60);
  expect(j?.step).toBe('enrich');
  expect(await s.jobs.fail(j!.id, 'boom', 2, 0)).toBe('retry');
  j = await s.jobs.lease(60);
  expect(j?.attempts).toBe(2);
  expect(await s.jobs.fail(j!.id, 'boom', 2, 0)).toBe('parked');
  expect((await s.jobs.parked()).length).toBe(1);
  expect(await s.jobs.retry(j!.id)).toBe(true);
  // lease sweep
  j = await s.jobs.lease(0);
  await Bun.sleep(5);
  expect(await s.jobs.sweep()).toBe(1);
  j = await s.jobs.lease(60);
  expect(await s.jobs.finish(j!.id, { ok: 1 })).toBe(true);
  expect(await s.jobs.finish(j!.id, { ok: 2 })).toBe(false); // written once
  // ten changes in a row while ready: still one job
  for (let i = 0; i < 10; i++) await s.jobs.add(id, 'enrich');
  expect((await s.jobs.ofItem(id)).length).toBe(1);
  // a change while running: the job runs once more after it finishes
  j = await s.jobs.lease(60);
  await s.jobs.add(id, 'enrich');
  await s.jobs.finish(j!.id, {});
  expect((await s.jobs.counts()).ready).toBe(1);
  expect((await s.jobs.history(id)).length).toBeGreaterThan(3);
  await s.close();
});

test('purge removes an item everywhere', async () => {
  const s = await db.open();
  const { id } = await s.items.store(item('p', 'canary text'), [{ step: 'triage' }]);
  const child = await s.items.store(item('c', 'child', { parentId: id }));
  await s.usage.record({ purpose: 'triage', cost: 0.001, itemId: id });
  await s.items.setUserState('owner', id, { read: true });
  await s.items.sighting(id, 'link', 'x');
  expect(await s.items.purge(id)).toBe(true);
  for (const t of ['items', 'originals', 'jobs', 'user_state', 'sightings']) {
    const col = t === 'items' ? 'id' : 'item_id';
    const r = await s.db.query<{ n: number }>(`select count(*)::int n from ${t} where ${col}=$1`, [id]);
    expect(r.rows[0].n).toBe(0);
  }
  expect((await s.usage.ofItem(id)).length).toBe(0);
  expect((await s.items.get(admin, child.id))?.parent_id).toBeNull();
  expect((await s.items.searchText(admin, 'canary')).length).toBe(0);
  await s.close();
});

test('a dump restores with the same item count; the lock refuses a second owner', async () => {
  const d = tmp();
  const s = await Store.open(d);
  await s.items.store(item('d1'));
  await s.items.store(item('d2'));
  await expect(Store.open(d)).rejects.toThrow(/in use/);
  const dump = await s.dump();
  const r = await Store.fromDump(dump);
  expect(await r.items.count(admin)).toBe(2);
  await r.close();
  await s.close();
});

test('vectors: same-model search inside the filter, similar, related both ways, near copies', async () => {
  const s = await db.open();
  const a = await s.items.store(item('va', 'a'));
  const b = await s.items.store(item('vb', 'b'));
  const h = await s.items.store(item('vh', 'h', { owner: 'test-hidden' }));
  await s.vectors.putChunks(a.id, 'm1', 'x', [{ ord: 0, text: 'a', vector: [1, 0, 0] }]);
  await s.vectors.putChunks(b.id, 'm1', 'x', [{ ord: 0, text: 'b', vector: [0.9, 0.1, 0] }, { ord: 1, text: 'b2', vector: [0, 1, 0] }]);
  await s.vectors.putChunks(h.id, 'm1', 'x', [{ ord: 0, text: 'h', vector: [1, 0, 0] }]);
  await s.vectors.putChunks(b.id, 'm2', 'x', [{ ord: 0, text: 'b', vector: [1, 0, 0] }]);
  const r = await s.vectors.search(admin, 'm1', [1, 0, 0]);
  expect(r.map(x => x.id)).toEqual([a.id, b.id]); // hidden user's item is not there; b once
  expect((await s.vectors.similar(admin, a.id)).map(x => x.id)).toEqual([b.id]);
  await s.vectors.setRelated(a.id, 'vector', [{ id: b.id, score: 0.9 }]);
  expect((await s.vectors.related(admin, b.id)).map(x => x.id)).toEqual([a.id]);
  await s.vectors.setFingerprint(a.id, 0b1011n);
  await s.vectors.setFingerprint(b.id, 0b1001n);
  expect(await s.vectors.nearCopies(b.id, 0b1001n, 3)).toEqual([{ item_id: a.id, dist: 1 }]);
  expect(await s.items.purge(a.id)).toBe(true);
  expect((await s.vectors.related(admin, b.id)).length).toBe(0);
  await s.close();
});

test('M6 migration v12 -> v13 adds held_deliveries and cascades on source removal', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const d = tmp();
  const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
  for (let v = 0; v < 12; v++) {
    await old.exec(MIGRATIONS[v]);
    await old.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
  }
  await old.query(
    `insert into sources(name,connector,settings,owner,visibility,external_models,accepts_research) values('team','chat','{}','owner','private',false,true)`,
  );
  await old.close();

  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(MIGRATIONS[12]).toContain('create table if not exists held_deliveries');   // v13 is M6's table
  expect(await s.sources.holdDelivery('team', { from: '#telegram/o@t', topic: 'telegram', tag: '-100', messageId: 'm1', body: '{"chat":"-100","message_id":1,"text":"hi"}' })).toBe('held');
  expect(await s.sources.heldCount('team')).toBe(1);
  await s.sources.remove('team');
  expect(await s.sources.heldCount('team')).toBe(0);
  await s.close();
});

test('golden migration v13 -> v14 adds golden_runs to a real v13 database and keeps its data', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const d = tmp();
  const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
  for (let v = 0; v < 13; v++) {
    await old.exec(MIGRATIONS[v]);
    await old.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
  }
  await old.query(`insert into sources(name,connector,settings,owner,visibility,external_models,accepts_research) values('team','chat','{}','owner','private',false,true)`);
  expect((await old.query(`select to_regclass('golden_runs') r`)).rows).toEqual([{ r: null }]);
  await old.close();

  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(14);
  expect(MIGRATIONS[13]).toContain('create table if not exists golden_runs');
  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(await s.sources.holdDelivery('team', { from: '#telegram/o@t', topic: 'telegram', tag: '-100', messageId: 'm1', body: '{"chat":"-100","message_id":1,"text":"hi"}' })).toBe('held');
  const id = await s.golden.start({ kind: 'items', setName: 's', setHash: 'h', cases: 1, model: 'm', instruction: 'triage@2', weights: null, by: 'owner' });
  expect(await s.golden.running()).toBe(id);
  await s.close();
});

test('IDEA migration v14 -> v15 adds the IDEA tables to a real v14 database; golden runs and items still work', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const d = tmp();
  const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
  for (let v = 0; v < 14; v++) {
    await old.exec(MIGRATIONS[v]);
    await old.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
  }
  await old.query(`insert into items(kind,source,source_key,title,body,owner,visibility,trust,content_hash) values('note','note','k1','t','b','owner','private','trusted','h1')`);
  expect((await old.query(`select to_regclass('ideas') r`)).rows).toEqual([{ r: null }]);
  await old.close();

  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(15);
  expect(MIGRATIONS[14]).toContain('create table if not exists ideas');
  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  const run = await s.golden.start({ kind: 'items', setName: 's', setHash: 'h', cases: 1, model: 'm', instruction: 'triage@2', weights: null, by: 'owner' });
  expect(await s.golden.running()).toBe(run);
  const item = Number((await s.db.query<{ id: number }>(`select id from items where source_key='k1'`)).rows[0].id);
  const idea = await s.ideas.create({ owner: 'owner', name: 'kept topic', state: 'final', origin: 'person', by: 'owner' });
  await s.ideas.setPair({ idea, item, state: 'accepted', how: 'person', origin: 'person', by: 'owner' });
  expect((await s.ideas.acceptedItems(idea)).map(x => x.item)).toEqual([item]);
  await s.close();
});

test('M37 migration v15 -> v16 on a real v15 database: idea_runs, ideas.run and why, a run\'s reservation without a job; M36 IDEAs and reservations kept', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const d = tmp();
  const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
  for (let v = 0; v < 15; v++) {
    await old.exec(MIGRATIONS[v]);
    await old.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
  }
  await old.query(`insert into ideas(owner,name,state,origin,made_by) values('owner','kept topic','final','person','owner')`);
  await old.query(`insert into reservations(job_id,purpose,amount_usd) values(7,'categorize',0.01)`);
  expect((await old.query(`select to_regclass('idea_runs') r`)).rows).toEqual([{ r: null }]);
  await old.close();

  expect(SCHEMA_VERSION).toBe(22);
  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(22);
  expect((await s.db.query(`select name, run, why from ideas`)).rows).toEqual([{ name: 'kept topic', run: null, why: null }]);
  expect((await s.db.query(`select job_id::int j, run from reservations`)).rows).toEqual([{ j: 7, run: null }]);
  const e = Number((await s.db.query<{ id: number }>(`insert into estimates(source,reason,items,calls,cost_usd) values('ideas','ideas',0,0,0) returning id`)).rows[0].id);
  const r = await s.usage.reserveForRun(e, 'idea-join', 0.01, 1, { usd: 1, since: new Date(0).toISOString(), purposes: ['idea-join'] });
  expect(typeof r).toBe('number');
  await s.usage.settleReservation(r as number);
  await s.close();
});

test('M38 migration v16 -> v17 adds principals.languages; languages getter/setter round-trips', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const d = tmp();
  const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
  for (let v = 0; v < 16; v++) {
    await old.exec(MIGRATIONS[v]);
    await old.query(`insert into meta(key,value) values('schema',$1) on conflict(key) do update set value=excluded.value`, [String(v + 1)]);
  }
  await old.query(`insert into principals(name,user_name,role,sees_private,may_research) values('admin','owner','admin',true,true)`);
  expect((await old.query(`select column_name from information_schema.columns where table_name='principals' and column_name='languages'`)).rows).toHaveLength(0);
  await old.close();

  expect(SCHEMA_VERSION).toBe(22);
  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(22);
  expect(await s.access.languages('admin')).toEqual(['en']);
  expect(await s.access.setLanguages('admin', ['ru', 'en'])).toBe(true);
  expect(await s.access.languages('admin')).toEqual(['ru', 'en']);
  expect(await s.access.setLanguages('admin', [])).toBe(true);
  expect(await s.access.languages('admin')).toEqual(['en']);
  expect(await s.access.languages('nonexistent')).toEqual(['en']);
  expect(await s.access.setLanguages('nonexistent', ['fr'])).toBe(false);
  await s.close();
});
