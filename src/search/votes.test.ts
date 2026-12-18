// M29 tests: votes rank items for everyone, stars stay personal and count as their person's upvote,
// a demoted item comes after every other one in search and in both feed orders (paging included) but
// is still found, a vote can be taken back, and with no votes and no stars nothing changes.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { Store } from '../storage/db';
import { MIGRATIONS, SCHEMA_VERSION } from '../storage/schema';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { parseCommand } from '../bus/commands';
import { cliRequest } from '../cli/cli';
import { search, feed, similar, VOTES, hnScore, type Hit } from './search';
import { runSearch } from '../core/golden';
import { adminPrincipal, type Principal } from '../core/model';
import type { NewItem } from '../storage/items';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const admin = adminPrincipal('owner');
const other: Principal = { name: 'other', user: 'other-user', role: 'admin', seesPrivate: true, mayResearch: true };
const enc = (s: string) => new TextEncoder().encode(s);
const mk = (key: string, body: string, over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: key, contentHash: 'h' + key, title: 'T ' + key, body, owner: 'owner', visibility: 'private',
  trust: 'trusted', original: { bytes: enc(body), truncated: false }, ...over,
});

/** Five items alike in every signal; newer ids come first when nothing else differs. */
async function corpus() {
  const s = await db.open();
  const ids: number[] = [];
  for (const k of ['a', 'b', 'c', 'd', 'e']) ids.push((await s.items.store(mk(k, `oolong notes ${k}`))).id);
  return { s, ids };
}
const order = (hs: Hit[]) => hs.map(h => h.id);
const shape = (hs: Hit[]) => hs.map(h => [h.id, h.score, h.via.join(',')]);

test('with no votes and no stars nothing changes; a vote taken back and a star removed restore the same output', async () => {
  const { s, ids } = await corpus();
  const before = { search: shape(await search(s, admin, 'oolong')), newest: shape(await feed(s, admin)), important: shape(await feed(s, admin, { order: 'important' })) };
  // the same order and scores as without votes: newest first on equal signals, HN gravity score on important
  expect(before.newest.map(x => x[0])).toEqual([...ids].reverse());
  expect(before.important.every(x => typeof x[1] === 'number' && x[1] > 0 && x[1] <= 0.3)).toBe(true);
  for (const h of await search(s, admin, 'oolong')) expect(h).toMatchObject({ votes: { up: 0, down: 0, mine: null }, demoted: false });
  await s.votes.set('owner', ids[0], 'up');
  await s.votes.set('owner', ids[1], 'down');
  await s.items.setUserState('owner', ids[2], { starred: true });
  expect(shape(await search(s, admin, 'oolong'))).not.toEqual(before.search);
  await s.votes.set('owner', ids[0], null);
  await s.votes.set('owner', ids[1], null);
  await s.items.setUserState('owner', ids[2], { starred: false });
  expect({ search: shape(await search(s, admin, 'oolong')), newest: shape(await feed(s, admin)), important: shape(await feed(s, admin, { order: 'important' })) }).toEqual(before);
  // the golden score of the M18 test corpus is computed the same way as before
  const g = await runSearch(s, admin, { name: 't', queries: [{ q: 'oolong', expect: ['e'] }] }, null);
  expect(g.scores).toMatchObject({ recallAt10: 1, mrr: 1 });
  await s.close();
});

test('an upvoted or starred item ranks above an otherwise equal item, in search and in the important feed', async () => {
  const { s, ids } = await corpus();
  const [a, , , , e] = ids;
  expect(order(await search(s, admin, 'oolong'))[0]).toBe(e);
  await s.votes.set('owner', a, 'up');
  expect(order(await search(s, admin, 'oolong'))[0]).toBe(a);
  expect(order(await feed(s, admin, { order: 'important' }))[0]).toBe(a);
  const top = (await search(s, admin, 'oolong'))[0];
  expect(top.votes).toEqual({ up: 1, down: 0, mine: 'up' });
  await s.votes.set('owner', a, null);
  await s.items.setUserState('owner', ids[1], { starred: true });   // a star is its person's upvote
  expect(order(await search(s, admin, 'oolong'))[0]).toBe(ids[1]);
  expect(order(await feed(s, admin, { order: 'important' }))[0]).toBe(ids[1]);
  expect((await search(s, admin, 'oolong'))[0]).toMatchObject({ starred: true, votes: { up: 1, down: 0, mine: null } });
  // the bonus is capped: weights are named in one place
  expect(VOTES).toEqual({ searchWeight: 0.004, importance: 1, cap: 3 });
  await s.close();
});

test('a demoted item comes after every other item in search and both feed orders, paging included, and is still found', async () => {
  const { s, ids } = await corpus();
  const e = ids[4];                                       // the newest: first until demoted
  await s.votes.set('owner', e, 'down');
  await s.votes.set('owner', ids[0], 'up');
  // M41: viewer-downvoted items are hidden by default in search, and placed last when includeAll is true
  const hitsDefault = await search(s, admin, 'oolong');
  expect(order(hitsDefault)).not.toContain(e);
  const hits = await search(s, admin, 'oolong', { includeAll: true });
  expect(order(hits).at(-1)).toBe(e);
  expect(hits.at(-1)).toMatchObject({ demoted: true, votes: { up: 0, down: 1, mine: 'down' } });
  expect(order(await search(s, admin, 'notes e', { includeAll: true }))).toContain(e);   // found with includeAll
  expect(order(await feed(s, admin)).at(-1)).toBe(e);
  expect(order(await feed(s, admin, { order: 'important' })).at(-1)).toBe(e);
  // paging across the demoted boundary: no item twice, none lost, the demoted one on the last page
  const pages = [...await feed(s, admin, { limit: 2, offset: 0 }), ...await feed(s, admin, { limit: 2, offset: 2 }), ...await feed(s, admin, { limit: 2, offset: 4 })];
  expect(order(pages)).toEqual([ids[3], ids[2], ids[1], ids[0], e]);
  const ipages = [...await feed(s, admin, { order: 'important', limit: 3 }), ...await feed(s, admin, { order: 'important', limit: 3, offset: 3 })];
  expect(order(ipages)).toEqual([ids[0], ids[3], ids[2], ids[1], e]);
  // a star with an explicit down is a down; with an explicit up it counts once
  await s.items.setUserState('owner', e, { starred: true });
  expect((await s.votes.tally('owner', e))).toEqual({ up: 0, down: 1, mine: 'down' });
  await s.items.setUserState('owner', ids[0], { starred: true });
  expect((await s.votes.tally('owner', ids[0]))).toEqual({ up: 1, down: 0, mine: 'up' });
  // taken back: the star counts again as an up, and the item is no longer demoted
  await s.votes.set('owner', e, null);
  expect(order(await feed(s, admin))[0]).toBe(e);
  await s.close();
});

test('votes count for everyone who can see the item; a star and its vote belong to their person', async () => {
  const { s, ids } = await corpus();
  const pub = (await s.items.store(mk('pub', 'oolong shared', { visibility: 'public' }))).id;
  await s.votes.set('other-user', pub, 'down');
  await s.items.setUserState('other-user', ids[0], { starred: true });   // not visible to other-user: their star stays theirs
  const mine = (await search(s, admin, 'oolong')).find(h => h.id === pub)!;
  expect(mine).toMatchObject({ votes: { up: 0, down: 1, mine: null }, demoted: true, starred: false });
  const theirs = (await search(s, other, 'shared', { includeAll: true })).find(h => h.id === pub)!;
  expect(theirs.votes?.mine).toBe('down');
  await s.items.setUserState('owner', pub, { starred: true });
  expect((await search(s, admin, 'shared'))[0]).toMatchObject({ votes: { up: 1, down: 1, mine: null }, demoted: false, starred: true });
  expect((await search(s, other, 'shared', { includeAll: true }))[0]).toMatchObject({ starred: false, votes: { up: 1, down: 1, mine: 'down' } });
  // similar and related carry no vote fields
  for (const h of await similar(s, admin, ids[0])) expect(h.votes).toBeUndefined();
  await s.close();
});

test('the starred filter in search shows only the caller\'s own starred items, by words and by meaning', async () => {
  const { s, ids } = await corpus();
  for (const id of ids) await s.vectors.putChunks(id, 'toy', 'x', [{ ord: 0, text: 'oolong', vector: [1, 0, 0] }]);
  await s.items.setUserState('owner', ids[1], { starred: true });
  await s.items.setUserState('other-user', ids[2], { starred: true });   // someone else's star is not mine
  const embed = async () => ({ model: 'toy', vector: [1, 0, 0] });
  expect(order(await search(s, admin, 'oolong', { starred: true }))).toEqual([ids[1]]);
  expect(order(await search(s, admin, 'tisane', { starred: true }, embed))).toEqual([ids[1]]);   // vector-only hit
  expect(order(await feed(s, admin, { starred: true }))).toEqual([ids[1]]);
  await s.close();
});

test('the vote operation: admin and client vote, reader and agent may not; bad values and hidden items are refused; get shows the votes', async () => {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20 });
  const p = (role: Principal['role']): Principal => ({ name: role, user: 'owner', role, seesPrivate: true, mayResearch: false });
  const id = ((await api.call(admin, 'add', { text: 'oolong vote me' }, 'cli')) as any).data.id;
  expect(await api.call(admin, 'vote', { id, value: 'up' })).toEqual({ ok: true, data: { id, votes: { up: 1, down: 0, mine: 'up' }, starred: false, demoted: false } });
  // one owner today: a client token's vote is the same person's slot as the admin's (MVP)
  expect(await api.call(p('client'), 'vote', { id, value: 'down' })).toMatchObject({ ok: true, data: { votes: { up: 0, down: 1, mine: 'down' }, demoted: true } });
  for (const r of ['reader', 'agent'] as const) expect(await api.call(p(r), 'vote', { id, value: 'up' })).toMatchObject({ ok: false, error: 'denied' });
  expect(await api.call(admin, 'vote', { id, value: 'maybe' })).toEqual({ ok: false, error: 'bad-request', message: 'value is up, down or none' });
  expect(await api.call(admin, 'vote', { id })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(p('client'), 'vote', { id: 9999, value: 'up' })).toEqual({ ok: false, error: 'not-found', message: 'no item 9999' });
  const narrow: Principal = { ...p('client'), seesPrivate: false };
  expect(await api.call(narrow, 'vote', { id, value: 'up' })).toMatchObject({ ok: false, error: 'not-found' });
  await api.call(admin, 'mark', { id, starred: true });
  expect(await api.call(admin, 'vote', { id, value: 'none' })).toMatchObject({ ok: true, data: { votes: { up: 1, down: 0, mine: null }, starred: true, demoted: false } });
  expect(((await api.call(admin, 'get', { id })) as any).data).toMatchObject({ votes: { up: 1, down: 0, mine: null }, demoted: false, state: { starred: true } });
  expect(((await api.call(admin, 'help', {})) as any).data.operations).toContain('vote');
  expect(parseCommand('vote 12 down')).toEqual({ op: 'vote', args: { id: 12, value: 'down' } });
  expect(() => parseCommand('vote 12 sideways')).toThrow('usage: vote');
  expect(cliRequest(['vote', '7', 'none']).cmd).toEqual({ op: 'vote', args: { id: 7, value: 'none' } });
  // purge takes the votes with the item
  await api.call(admin, 'vote', { id, value: 'up' });
  await api.call(admin, 'purge', { id });
  expect((await store.db.query(`select 1 from votes where item_id=$1`, [id])).rows.length).toBe(0);
  await store.close();
});

test('a v7 database is upgraded to v8, keeping its items and stars; a kept star counts as an upvote', async () => {
  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(8);
  const d = mkdtempSync(join(tmpdir(), 'memex-m29-')); dirs.push(d);
  const old = await PGlite.create(join(d, 'pg'), { extensions: { vector } });
  for (const m of MIGRATIONS.slice(0, 7)) await old.exec(m);
  await old.query(`insert into meta(key,value) values('schema','7')`);
  await old.query(`insert into items(kind,source,source_key,content_hash,title,body,owner) values('note','note','k1','abc','Hi','oolong body','owner')`);
  await old.query(`insert into user_state(user_name,item_id,read,starred) values('owner',1,false,true)`);
  await old.close();
  const s = await Store.open(d);
  expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
  expect((await s.items.get(admin, 1))?.title).toBe('Hi');
  expect(await s.votes.tally('owner', 1)).toEqual({ up: 1, down: 0, mine: null });
  await s.votes.set('owner', 1, 'down');
  expect((await search(s, admin, 'oolong', { includeAll: true }))[0]).toMatchObject({ id: 1, demoted: true, starred: true });
  await s.close();
});

test('M34 Important order uses HN gravity score (points - demote) / (age_hours + 2)^1.8 and demoted goes last', async () => {
  const now = Date.UTC(2026, 11, 10, 12, 0, 0);
  const freshIso = new Date(now).toISOString();
  const sixHoursAgo = new Date(now - 6 * 3600_000).toISOString();
  const twoDaysAgo = new Date(now - 48 * 3600_000).toISOString();
  // Unit checks on hnScore
  expect(hnScore(freshIso, undefined, now)).toBeCloseTo(1 / Math.pow(2, 1.8), 5);
  expect(hnScore(freshIso, { up: 1, down: 0 }, now)).toBeCloseTo(2 / Math.pow(2, 1.8), 5);
  expect(hnScore(sixHoursAgo, { up: 15, down: 0 }, now)).toBeGreaterThan(hnScore(freshIso, undefined, now));
  expect(hnScore(freshIso, undefined, now)).toBeGreaterThan(hnScore(twoDaysAgo, undefined, now));

  const { s, ids } = await corpus();
  const [oldUnvoted, oldHot, freshUnvoted, starredFresh, demotedHot] = ids;
  await s.db.query(`update items set created_at = now() - interval '48 hours' where id = $1`, [oldUnvoted]);
  await s.db.query(`update items set created_at = now() - interval '6 hours' where id = $1`, [oldHot]);
  // Give oldHot many upvotes so it outranks a brand-new unvoted item
  for (let i = 0; i < 15; i++) await s.votes.set(`u${i}`, oldHot, 'up');
  // Star starredFresh (counts as reader's upvote)
  await s.items.setUserState('owner', starredFresh, { starred: true });
  // Downvote demotedHot so it is demoted -> must land last
  await s.votes.set('owner', demotedHot, 'down');

  const ranked = await feed(s, admin, { order: 'important' });
  const ord = order(ranked);
  expect(ord.indexOf(starredFresh)).toBeLessThan(ord.indexOf(freshUnvoted));
  expect(ord.indexOf(oldHot)).toBeLessThan(ord.indexOf(freshUnvoted));
  expect(ord.indexOf(freshUnvoted)).toBeLessThan(ord.indexOf(oldUnvoted));
  expect(ord.at(-1)).toBe(demotedHot);
  await s.close();
});
