// M33: tags in one spelling (at write and once at start), an index for tag membership, Top and New tags
// under the same filters and visibility as the other facets, and the /tags list; 10,000 items under 1s.
import { test, expect, afterAll } from 'bun:test';
import type { Store } from './db';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { normTag, normTags } from '../core/tags';
import { checkSummary } from '../models/guard';
import { adminPrincipal, type Principal } from '../core/model';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';

const admin = adminPrincipal('owner');
const client: Principal = { name: 'c', user: 'owner', role: 'client', seesPrivate: false, mayResearch: false };

/** Items straight into the table: tags as given, created `daysAgo` days ago. */
async function put(s: Store, rows: { tags: unknown; daysAgo?: number; visibility?: string; source?: string; archived?: boolean; owner?: string }[], start = 0) {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    await s.db.query(
      `insert into items(kind, source, source_key, content_hash, title, body, extra, owner, visibility, created_at, archived_at)
       values ('note', $1, $2, $2, 't', 'b', $3::jsonb, $4, $5, now() - make_interval(days => $6), case when $7 then now() else null end)`,
      [r.source ?? 'note', `k${start + i}`, JSON.stringify({ enrich: { summarize: { title: 't', summary: 's', tags: r.tags } } }), r.owner ?? 'owner', r.visibility ?? 'public', r.daysAgo ?? 0, Boolean(r.archived)]);
  }
}

test('one spelling: lowercase, trimmed, no leading #, runs of spaces, hyphens or underscores one hyphen; repeats dropped', () => {
  expect(normTag('Machine Learning')).toBe('machine-learning');
  expect(normTag('machine--learning')).toBe('machine-learning');
  expect(normTag(' #AI ')).toBe('ai');
  expect(normTag('Large_Language  Models')).toBe('large-language-models');
  expect(normTag(' - ')).toBe('');
  expect(normTag('Ｔｅａ')).toBe('tea');                                             // NFKC
  expect(normTags(['Tea', 'tea', ' TEA ', '', 3, 'green tea'])).toEqual(['tea', 'green-tea']);
  expect(checkSummary(JSON.stringify({ title: 'T', summary: 'S.', tags: ['Machine Learning', 'machine-learning', 'AI'] })).tags).toEqual(['machine-learning', 'ai']);
});

test('the start backfill writes old tags in one spelling once, logs it, and a second start changes nothing', async () => {
  const s = await db.open();
  await put(s, [{ tags: ['Machine Learning', 'machine-learning', 'AI'] }, { tags: ['tea'] }, { tags: ['#Tea', 'Green  Tea'] }]);
  const logs: string[] = [];
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, bus, m => logs.push(m), s);
  expect(logs).toContain("tags: 2 items' tags written in one spelling");
  const tags = (await s.db.query<{ t: string[] }>(`select extra #> '{enrich,summarize,tags}' t from items order by id`)).rows.map(r => r.t);
  expect(tags).toEqual([['machine-learning', 'ai'], ['tea'], ['tea', 'green-tea']]);
  expect(await s.items.normalizeTags()).toBe(0);
  logs.length = 0;
  await core.init();
  expect(logs.some(l => l.startsWith('tags:'))).toBe(false);
  await core.close();
});

test('Top and New tags: last 3 months, first seen in 2 weeks and not in the top 10, visibility, archived left out, other filters apply', async () => {
  const s = await db.open();
  const rows: Parameters<typeof put>[1] = [];
  for (let k = 0; k < 11; k++) for (let n = 0; n <= 11 - k; n++) rows.push({ tags: [`top-${k}`], daysAgo: 30 });   // top-0 used 12 times … top-10 twice
  rows.push({ tags: ['old'], daysAgo: 120 }, { tags: ['old'], daysAgo: 120 });                // outside the 3 months
  rows.push({ tags: ['fresh-a'], daysAgo: 3 }, { tags: ['fresh-a'], daysAgo: 2 }, { tags: ['fresh-b'], daysAgo: 1 }); // new (fresh-a has count 2, fresh-b & mailtag tie at 1)
  rows.push({ tags: ['top-0'], daysAgo: 2 });                                                 // recent, but long known and top: not new
  rows.push({ tags: ['top-10'], daysAgo: 1 });                                                // top-10 is 11th: may be new? first seen 30 days ago: no
  rows.push({ tags: ['secret'], daysAgo: 1, visibility: 'private' });                         // the client may not see it
  rows.push({ tags: ['gone'], daysAgo: 1, archived: true });
  rows.push({ tags: ['mailtag'], daysAgo: 1, source: 'mail' }, { tags: ['mailtag'], daysAgo: 2, source: 'mail' }); // M52: count >= 2 to appear in topTags
  await put(s, rows);
  const f = await s.items.facets(client, {});
  expect(f.topTags.slice(0, 3)).toEqual([{ name: 'top-0', count: 13 }, { name: 'top-1', count: 11 }, { name: 'top-2', count: 10 }]);
  expect(f.topTags.map(t => t.name)).not.toContain('old');
  expect(f.topTags.map(t => t.name)).not.toContain('secret');
  expect(f.topTags.map(t => t.name)).not.toContain('gone');
  expect(f.newTags.map(t => `${t.name}:${t.count}`)).toEqual(['fresh-a:2', 'mailtag:2', 'fresh-b:1']);
  expect((await s.items.facets(admin, {})).newTags.map(t => t.name)).toContain('secret');
  // another filter narrows the counts
  const m = await s.items.facets(client, { source: 'mail' });
  expect(m.topTags).toEqual([{ name: 'mailtag', count: 2 }]);
  expect(m.newTags).toEqual([]);                                                              // mailtag is in its top 10
  await s.close();
});

test('/tags: every visible tag with count and first seen; sort by count, name, newest; prefix search in one spelling; paged', async () => {
  const s = await db.open();
  await put(s, [{ tags: ['tea', 'green-tea'], daysAgo: 10 }, { tags: ['tea'], daysAgo: 5 }, { tags: ['coffee'], daysAgo: 3 }, { tags: ['tea'], visibility: 'private' }, { tags: ['test-kit'], daysAgo: 1 }, { tags: ['gone'], archived: true }]);
  const all = await s.items.tags(client, {});
  expect(all.tags.map(t => `${t.name}:${t.count}`)).toEqual(['tea:2', 'coffee:1', 'green-tea:1', 'test-kit:1']);
  expect(all.total).toBe(4);
  expect(all.tags[0].first_seen).toBe(all.tags.find(t => t.name === 'green-tea')!.first_seen);     // tea first seen with green-tea
  expect((await s.items.tags(client, { sort: 'name' })).tags.map(t => t.name)).toEqual(['coffee', 'green-tea', 'tea', 'test-kit']);
  expect((await s.items.tags(client, { sort: 'newest' })).tags.map(t => t.name)).toEqual(['test-kit', 'coffee', 'green-tea', 'tea']);
  expect((await s.items.tags(client, { prefix: 'Green Te' })).tags.map(t => t.name)).toEqual(['green-tea']);
  expect((await s.items.tags(client, { prefix: 'TE' })).tags.map(t => t.name)).toEqual(['tea', 'test-kit']);
  expect((await s.items.tags(client, { prefix: '%' })).tags).toEqual([]);                         // a wildcard is a character
  const page = await s.items.tags(client, { sort: 'name', limit: 2, offset: 2 });
  expect(page).toMatchObject({ total: 4, tags: [{ name: 'tea' }, { name: 'test-kit' }] });
  expect((await s.items.tags(admin, {})).tags.find(t => t.name === 'tea')!.count).toBe(3);
  await s.close();
});

test('10,000 items: the facets with tags take under a second; the tag filter uses the index', async () => {
  const s = await db.open();
  await s.db.query(
    `insert into items(kind, source, source_key, content_hash, title, body, extra, visibility, created_at)
     select 'note', case when g % 3 = 0 then 'mail' else 'note' end, 'k' || g, 'h' || g, 'title ' || g, 'body ' || g,
       jsonb_build_object('enrich', jsonb_build_object('summarize', jsonb_build_object('tags',
         jsonb_build_array('tag-' || (g % 200), 'topic-' || (g % 37), 'x-' || (g % 1000))))),
       'public', now() - make_interval(days => g % 100)
     from generate_series(1, 10000) g`);
  await s.db.query('analyze items');
  await s.items.facets(admin, {});                                                            // warm
  const t0 = performance.now();
  const f = await s.items.facets(client, {});
  const ms = performance.now() - t0;
  expect(f.total).toBe(10000);
  expect(f.topTags.length).toBe(50);
  expect(ms).toBeLessThan(1000);
  // the filter can use the index (at 10k rows the planner may still pick a scan for a common tag: its choice)
  await s.db.query('set enable_seqscan = off');
  const plan = (await s.db.query<{ 'QUERY PLAN': string }>(`explain select count(*) from items i where i.extra #> '{enrich,summarize,tags}' @> jsonb_build_array('x-7'::text)`)).rows.map(r => r['QUERY PLAN']).join('\n');
  await s.db.query('set enable_seqscan = on');
  expect(plan).toContain('Bitmap Index Scan on items_tags');
  const t1 = performance.now();
  const n = (await s.db.query<{ n: number }>(`select count(*)::int n from items i where i.extra #> '{enrich,summarize,tags}' @> jsonb_build_array('x-7'::text)`)).rows[0].n;
  expect(n).toBe(10);
  expect(performance.now() - t1).toBeLessThan(1000);
  console.log(`facets at 10k items: ${ms.toFixed(0)} ms`);
  await s.close();
});

test('the tags op: readers that see facets get it; a bad sort or limit is refused', async () => {
  const { Api } = await import('../api/api');
  const { Access } = await import('../access/access');
  const { Budget } = await import('../models/budget');
  const { Connectors } = await import('../connectors/contract');
  const s = await db.open();
  await put(s, [{ tags: ['tea'] }, { tags: ['tea'] }]); // M52: count >= 2 to show in topTags
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: new Connectors(s, []), budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20 });
  expect(await api.call(client, 'tags', { sort: 'name' })).toMatchObject({ ok: true, data: { total: 1, tags: [{ name: 'tea', count: 2 }] } });
  expect(await api.call(client, 'tags', { sort: 'random' })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(client, 'tags', { limit: 0 })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call({ ...client, role: 'capture' }, 'tags', {})).toMatchObject({ ok: false, error: 'denied' });
  const f: any = await api.call(client, 'facets', {});
  expect(f.data.topTags).toEqual([{ name: 'tea', count: 2 }]);
  await s.close();
});
