// Search tests (M18 acceptance) with synthetic items and toy vectors.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { search, feed, similar, type EmbedQuery } from './search';
import { runSearch } from '../core/golden';
import { adminPrincipal, type Principal } from '../core/model';
import type { NewItem } from '../storage/items';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const mk = (key: string, title: string, body: string, over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: key, contentHash: 'h' + key, title, body, owner: 'owner', visibility: 'private', trust: 'trusted',
  original: { bytes: enc(body), truncated: false }, ...over,
});
// toy embedding: topic axes
const AX: Record<string, number> = { tea: 0, coffee: 0, beverage: 0, drink: 0, database: 1, postgres: 1, storage: 1, queue: 2, jobs: 2, worker: 2 };
const toy = (t: string) => { const v = [0.01, 0.01, 0.01]; for (const w of t.toLowerCase().split(/\W+/)) if (w in AX) v[AX[w]] += 1; return v; };
const embed: EmbedQuery = async q => ({ model: 'toy', vector: toy(q) });

async function corpus() {
  const s = await db.open();
  const ids: Record<string, number> = {};
  const add = async (k: string, t: string, b: string, over: Partial<NewItem> = {}) => {
    const r = await s.items.store(mk(k, t, b, over));
    ids[k] = r.id;
    await s.vectors.putChunks(r.id, 'toy', 'x', [{ ord: 0, text: b, vector: toy(`${t} ${b}`) }]);
  };
  await add('tea', 'Green tea', 'Notes on tea and how to brew it');
  await add('pg', 'Embedded Postgres', 'database storage in one file');
  await add('q', 'Job queue', 'a worker takes jobs with a lease');
  await add('mail', 'Mail about tea', 'tea tasting next week', { kind: 'mail', source: 'mail' });
  await add('dup', 'Green tea', 'Notes on tea and how to brew it again', { extra: { enrich: { dedup: { near_copy_of: 1 } } } });
  await add('hidden', 'Secret tea', 'tea of another user', { owner: 'test-hidden' });
  return { s, ids };
}

test('keyword search works without vectors; hybrid finds a query in other words', async () => {
  const { s, ids } = await corpus();
  expect((await search(s, admin, 'brew')).map(h => h.id)).toEqual([ids.tea, ids.dup]);
  const hybrid = await search(s, admin, 'beverage', {}, embed); // no item says "beverage"
  expect(hybrid[0].id === ids.tea || hybrid[0].id === ids.mail).toBe(true);
  expect(hybrid[0].via).toEqual(['vector']);
  await s.close();
});

test('a duplicate ranks below its original; filters narrow as named', async () => {
  const { s, ids } = await corpus();
  const r = await search(s, admin, 'green tea brew', {}, embed);
  expect(r.findIndex(h => h.id === ids.tea)).toBeLessThan(r.findIndex(h => h.id === ids.dup));
  expect((await search(s, admin, 'tea', { kind: 'mail' }, embed)).map(h => h.id)).toEqual([ids.mail]);
  expect((await search(s, admin, 'tea', { source: 'mail' })).map(h => h.id)).toEqual([ids.mail]);
  await s.close();
});

test('nothing hidden is returned, counted or used as similar', async () => {
  const { s, ids } = await corpus();
  for (const h of await search(s, admin, 'tea', {}, embed)) expect(h.id).not.toBe(ids.hidden);
  expect((await similar(s, admin, ids.tea)).map(h => h.id)).not.toContain(ids.hidden);
  const narrow: Principal = { name: 'c', user: 'owner', role: 'client', seesPrivate: false, mayResearch: false };
  expect(await search(s, narrow, 'tea', {}, embed)).toEqual([]);
  expect(await similar(s, narrow, ids.tea)).toEqual([]);
  await s.close();
});

test('feed: newest first, or important first; similar finds the topic neighbour', async () => {
  const { s, ids } = await corpus();
  expect((await feed(s, admin, { limit: 2 })).map(h => h.id)).toEqual([ids.dup, ids.mail]);
  expect((await similar(s, admin, ids.tea, 3))[0].id === ids.dup || (await similar(s, admin, ids.tea, 3))[0].id === ids.mail).toBe(true);
  await s.close();
});

test('golden set: recall@10 and MRR are computed; a miss is named by its position, never its query', async () => {
  const { s } = await corpus();
  const g = await runSearch(s, admin, { name: 't', queries: [{ q: 'postgres', expect: ['pg'] }, { q: 'lease', expect: ['q'] }, { q: 'nothingmatches', expect: ['tea'] }] }, null);
  expect(g.scores.queries).toBe(3);
  expect(g.scores.mrr).toBeCloseTo(2 / 3, 2);
  expect(g.misses).toEqual([{ position: 3, found: 0, of: 1 }]);
  expect(JSON.stringify(g)).not.toContain('nothingmatches');
  await s.close();
});

test('M10: an untrusted item is still found by keyword search', async () => {
  const s = await db.open();
  const r = await s.items.store({
    kind: 'page', source: 'link', sourceKey: 'untrusted-1', contentHash: 'hu1',
    title: 'External Page', body: 'quinoa sourdough starter instructions',
    owner: 'owner', visibility: 'private', trust: 'untrusted',
    original: { bytes: new TextEncoder().encode('quinoa'), truncated: false },
  });
  const hits = await search(s, admin, 'quinoa', {}, null);
  expect(hits.map(h => h.id)).toContain(r.id);
  await s.close();
});
