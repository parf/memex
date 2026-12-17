// M31 (parf, 2026-12-09): review a chosen number of items under the current feed filters, and suggest's
// expansion mode. The ids are the first N of the feed query, in its order, through the feed/search path;
// then only the eligible ones (the rest counted); a person's pick never changes; the same estimate rule.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { adminPrincipal, type SourcePolicy } from './model';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { checkProposals, categoryStats } from './suggest';
import { loadCategories } from './categories';
import { cliRequest } from '../cli/cli';

const admin = adminPrincipal('owner');
const O = { maxOriginalBytes: 1e6 };
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string, externalModels = true): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels, acceptsResearch: true });

async function setup(answer = '{}') {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  for (const n of ['note', 'off']) await connectors.ensureSource(n, 'note', 'owner');
  await store.db.query(`update sources set external_models=false where name='off'`);
  const inputs: string[] = [];
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20,
    suggestCategories: async input => { inputs.push(input); return { text: answer, model: 'm', cost: 0.01 }; } });
  let n = 0;
  const note = async (key: string, o: { source?: string; cat?: string; person?: boolean; text?: string } = {}) => {
    const source = o.source ?? 'note';
    const id = (await ingest(store, { kind: 'note', source, sourceKey: key, title: key, text: o.text ?? `${key} body`, original: enc(key) }, pol(source), O)).id!;
    await store.db.query(`update jobs set state='done' where item_id=$1 and step='triage'`, [id]);
    await store.db.query(`update items set created_at = now() - make_interval(mins => $2), extra = jsonb_set(extra, '{enrich}', jsonb_build_object('summarize', $3::jsonb)) where id=$1`,
      [id, 1000 - ++n, JSON.stringify({ title: `AI ${key}`, summary: `About ${key}.` })]);
    if (o.cat) await store.db.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb) where id=$1`,
      [id, JSON.stringify({ category: o.cat, list: [{ category: o.cat, weight: 0.9 }], ...(o.person ? { by_person: 'owner' } : {}) })]);
    return id;
  };
  const call = async (op: string, args: Record<string, unknown> = {}) => { const r: any = await api.call(admin, op, args); if (!r.ok) throw new Error(`${op}: ${r.error}: ${r.message}`); return r.data; };
  const fail = async (op: string, args: Record<string, unknown>) => { const r: any = await api.call(admin, op, args); expect(r.ok).toBe(false); return r.message as string; };
  const held = async (run: number) => (await store.db.query<{ item_id: number }>(`select item_id from jobs where step='categorize' and estimate_id=$1 order by item_id`, [run])).rows.map(r => Number(r.item_id));
  return { store, inputs, note, call, fail, held };
}

test('recategorize --filter: the first N of the feed in its order; then only eligible ones (the rest counted); a person\'s pick never changes', async () => {
  const x = await setup();
  await x.call('setcategories', { yaml: 'news: News\ntea: Tea\n' });
  const a = await x.note('a');                                         // oldest
  const b = await x.note('b', { source: 'off' });                      // no external models
  const c = await x.note('c', { cat: 'news', person: true });          // a person's pick
  const d = await x.note('d', { cat: 'news' });
  const e = await x.note('e');                                         // newest
  // the feed, newest first: e d c b a; the first 4 are e d c b; c and b are not eligible
  const r = await x.call('recategorize', { filter: 'order=newest', limit: 4 });
  expect(r).toMatchObject({ scope: 'filter: order=newest, 4 items', selected: 4, items: 2, state: 'confirmed' });
  expect(r.not_eligible).toMatchObject({ 'a person chose its category': 1, 'external models off': 1 });
  expect(await x.held(r.run)).toEqual([d, e]);
  expect((await x.call('recatstatus', { run: r.run })).scope).toBe('filter: order=newest, 4 items');
  await x.call('recatstop', { run: r.run });
  // other filters: the feed's own Uncategorized and a source; and a feed page URL works, its page ignored
  const u = await x.call('recategorize', { filter: '/?category=__uncategorized__&source=note&page=3' });
  expect(u).toMatchObject({ scope: 'filter: category=__uncategorized__&source=note, 50 items', selected: 2 });
  expect(await x.held(u.run)).toEqual([a, e]);
  await x.call('recatstop', { run: u.run });
  // search words go through search: only what it finds
  const s = await x.call('recategorize', { filter: 'q=d', limit: 10 });
  expect(await x.held(s.run)).toEqual([d]);
  await x.call('recatstop', { run: s.run });
  const cat = (await x.store.db.query<{ c: any }>(`select extra #> '{enrich,categorize}' c from items where id=$1`, [c])).rows[0].c;
  expect(cat.by_person).toBe('owner');
  expect(b).toBeGreaterThan(0);
});

test('filter and limit are checked: unknown keys, a bad order, limit 1 to 500, one scope only, a tag that is no tag name', async () => {
  const x = await setup();
  await x.note('a');
  expect(await x.fail('recategorize', { filter: 'colour=red' })).toContain('not a feed filter');
  expect(await x.fail('recategorize', { filter: 'order=relevant' })).toContain('order is newest or important');
  expect(await x.fail('recategorize', { filter: '', limit: 0 })).toContain('limit is 1 to 500');
  expect(await x.fail('recategorize', { filter: '', limit: 501 })).toContain('limit is 1 to 500');
  expect(await x.fail('recategorize', { filter: '', category: 'news' })).toContain('give one scope');
  expect(await x.fail('categorysuggest', { filter: 'tag=%23%23' })).toContain('tag is not a tag name');
  expect(await x.fail('categorysuggest', { mode: 'wide' })).toContain('mode is new or expand');
  expect((await x.call('recategorize', { filter: '', limit: 1 })).scope).toBe('filter: (none), 1 items');
});

test('categorysuggest --filter sends only the filtered items, in the feed\'s order', async () => {
  const x = await setup(JSON.stringify({ proposals: [] }));
  const a = await x.note('a', { cat: 'news' });
  const b = await x.note('b');
  const c = await x.note('c', { source: 'off' });
  const r = await x.call('categorysuggest', { filter: 'source=note', limit: 1 });
  expect(r).toMatchObject({ scope: 'filter: source=note, 1 items', filtered: 1, selected: 1, state: 'can-suggest' });
  const g = await x.call('categorysuggest', { filter: 'order=newest', limit: 3, go: true });
  expect(g.proposals.sent).toEqual([b, a]);                            // c is not eligible
  expect(x.inputs[0]).not.toContain(`#${c} `);
});

test('expand: categories with counts and shares; items of categories over 30%; splits validated; accepting one adds its parts and only offers a re-categorize', async () => {
  const answer = JSON.stringify({
    proposals: [],
    splits: [
      { category: 'news', into: [{ name: 'politics', description: 'Politics and elections', examples: [1, 2, 999] }, { name: 'economy', description: 'Markets and jobs', examples: [] }] },
      { category: 'tea', into: [{ name: 'green-tea', description: 'Green tea' }, { name: 'black-tea', description: 'Black tea' }] },   // tea is small
      { category: 'news', into: [{ name: 'only-one', description: 'One part' }] },
      { category: 'news', into: [{ name: 'tea', description: 'Already a name' }, { name: 'x-y', description: 'X' }] },
    ],
  });
  const x = await setup(answer);
  await x.call('setcategories', { yaml: 'news: News\ntea: Tea\n' });
  const n1 = await x.note('n1', { cat: 'news' }), n2 = await x.note('n2', { cat: 'news' }), n3 = await x.note('n3', { cat: 'news' });
  const t1 = await x.note('t1', { cat: 'tea' });
  await x.note('u1');
  const stats = await categoryStats(x.store, await loadCategories(x.store));
  expect(stats).toEqual([{ name: 'news', count: 3, share: 0.6 }, { name: 'tea', count: 1, share: 0.2 }]);
  const c = await x.call('categorysuggest', { mode: 'expand' });
  expect(c).toMatchObject({ mode: 'expand', over_share: ['news'], selected: 3, state: 'can-suggest' });
  const g = await x.call('categorysuggest', { mode: 'expand', go: true });
  const input = x.inputs[0];
  expect(input).toContain('Mode: expand');
  expect(input).toContain('- news: News (3 items, 60%)');
  expect(input).toContain(`#${n3} [news] AI n3 — About n3.`);
  expect(input).not.toContain(`#${t1} `);
  expect(g.proposals.proposals).toEqual([]);                           // none needed in expand
  expect(g.proposals.splits).toHaveLength(1);
  expect(g.proposals.splits[0]).toMatchObject({ id: 's1', category: 'news', into: [{ name: 'politics' }, { name: 'economy' }] });
  expect(g.proposals.dropped.join('\n')).toContain('tea holds 20% of items');
  expect(g.proposals.dropped.join('\n')).toContain('a split has 2 to 5 parts');
  expect(g.proposals.dropped.join('\n')).toContain('tea: already a category');
  expect(g.proposals.dropped.join('\n')).not.toContain('only 0 usable proposals');
  // a "new" answer still needs 3 proposals
  expect(checkProposals(JSON.stringify({ proposals: [] }), { news: 'News' }, [1]).dropped.join()).toContain('only 0 usable proposals');
  await x.call('categoryproposals', { action: 'accept', id: 's1' });
  const est = Number((await x.store.db.query<{ n: number }>(`select count(*)::int n from estimates`)).rows[0].n);
  const ap = await x.call('categoryproposals', { action: 'apply' });
  expect(ap.added).toEqual(['politics', 'economy']);
  expect(Object.keys(await loadCategories(x.store))).toEqual(expect.arrayContaining(['news', 'tea', 'politics', 'economy']));
  expect(ap.split_offers).toEqual([expect.objectContaining({ recategorize: 'category:news', into: ['politics', 'economy'], items: 3 })]);
  expect(ap.split_offers[0].cost_label).toMatch(/^up to [0-9.]+ USD$/);
  expect(Number((await x.store.db.query<{ n: number }>(`select count(*)::int n from estimates`)).rows[0].n)).toBe(est);   // offered, not started
  // taking the offer: the category scope, the same estimate rule
  const run = await x.call('recategorize', { category: 'news' });
  expect(await x.held(run.run)).toEqual([n1, n2, n3]);
});

test('CLI: --filter and --limit on both; suggest expand go', () => {
  expect(cliRequest(['categories', 'recategorize', '--filter', 'category=__uncategorized__&order=newest', '--limit', '100']).cmd)
    .toEqual({ op: 'recategorize', args: { filter: 'category=__uncategorized__&order=newest', limit: 100 } });
  expect(cliRequest(['categories', 'suggest', 'expand', 'go', '--filter', 'q=tea', '--limit', '25']).cmd)
    .toEqual({ op: 'categorysuggest', args: { go: true, mode: 'expand', filter: 'q=tea', limit: 25 } });
  expect(cliRequest(['categories', 'suggest']).cmd).toEqual({ op: 'categorysuggest', args: {} });
});

test('TRIAGE M1: a tag filter reviews what the feed shows: several tags, each one required', async () => {
  const x = await setup();
  const tag = (id: number, tags: string[]) => x.store.db.query(`update items set extra = jsonb_set(extra, '{enrich,summarize,tags}', $2::jsonb) where id=$1`, [id, JSON.stringify(tags)]);
  const a = await x.note('a'); await tag(a, ['alpha', 'beta']);
  const b = await x.note('b'); await tag(b, ['alpha']);
  const c = await x.note('c'); await tag(c, ['beta']);
  const d = await x.note('d'); await tag(d, ['alpha', 'beta', 'gamma']);
  const feed = ((await x.call('feed', { tag: ['alpha', 'beta'] })) as any[]).map(i => i.id);
  expect(feed.sort()).toEqual([a, d].sort());
  const r = await x.call('recategorize', { filter: 'tag=alpha&tag=beta', limit: 10 });
  expect(r).toMatchObject({ scope: 'filter: tag=alpha&tag=beta, 10 items', selected: 2, items: 2 });
  expect(await x.held(r.run)).toEqual([a, d].sort((m, n) => m - n));
  const one = await x.call('categorysuggest', { filter: 'tag=alpha', limit: 10 });
  expect(one).toMatchObject({ filtered: 3 });
  void b; void c;
});
