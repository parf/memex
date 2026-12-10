// M31 part B: suggest categories. Counting is free; one call only on go, once per set of items and list;
// only the AI title and the summary's first sentence go out, never the body, and only from eligible
// items; the answer is checked; proposals are never applied by themselves; accept, edit, reject, apply.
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
import { checkProposals } from './suggest';
import { loadCategories } from './categories';
import { handleExecutorMessage, type Doors } from '../bus/executor';
import { cliRequest } from '../cli/cli';

const admin = adminPrincipal('owner');
const O = { maxOriginalBytes: 1e6 };
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string, externalModels = true): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels, acceptsResearch: true });
const GOOD = JSON.stringify({
  proposals: [
    { name: 'tea', description: 'Tea, its kinds and brewing', examples: [1, '#2', 999], estimated_count: 2 },
    { name: 'gardening', description: 'Plants and gardens', examples: [3], estimated_count: 1 },
    { name: 'travel', description: 'Trips and places', examples: [], estimated_count: 0 },
  ],
  renames: [{ from: 'news', to: 'current-events' }, { from: 'nope', to: 'x' }],
  merges: [{ from: ['science', 'health'], to: 'science-health' }],
});

async function setup(o: { limit?: number; answer?: string } = {}) {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  for (const n of ['note', 'off']) await connectors.ensureSource(n, 'note', 'owner');
  await store.db.query(`update sources set external_models=false where name='off'`);
  const inputs: string[] = [];
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => o.limit ?? 1), maxOriginalBytes: 1 << 20,
    suggestCategories: async input => { inputs.push(input); await store.usage.record({ purpose: 'suggest-categories', model: 'm', cost: 0.01, itemId: null } as any); return { text: o.answer ?? GOOD, model: 'm', cost: 0.01 }; } });
  const note = async (key: string, summary: string | null, o2: { source?: string; title?: string } = {}) => {
    const source = o2.source ?? 'note';
    const id = (await ingest(store, { kind: 'note', source, sourceKey: key, title: key, text: `SECRETBODY ${key} body text`, original: enc(key) }, pol(source), O)).id!;
    await store.db.query(`update jobs set state='done' where item_id=$1 and step='triage'`, [id]);
    if (summary !== null) await store.db.query(`update items set extra = jsonb_set(extra, '{enrich}', jsonb_build_object('summarize', $2::jsonb)) where id=$1`, [id, JSON.stringify({ title: o2.title ?? `AI ${key}`, summary })]);
    return id;
  };
  const call = async (op: string, args: Record<string, unknown> = {}) => { const r: any = await api.call(admin, op, args); if (!r.ok) throw new Error(`${op}: ${r.message}`); return r.data; };
  return { store, api, inputs, note, call };
}

test('the count is free; go makes one call with AI titles and first sentences only, from eligible uncategorized or weak items; the same set is not sent twice', async () => {
  const x = await setup();
  const a = await x.note('a', 'Oolong is a tea. Second sentence stays home.');
  const b = await x.note('b', 'Roses need sun.');
  const c = await x.note('c', null);                                                         // not summarized: counted, not sent
  const off = await x.note('off', 'From a source without external models.', { source: 'off' });
  const strong = await x.note('strong', 'Well categorized.');
  await x.store.db.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb) where id=$1`, [strong, JSON.stringify({ category: 'news', list: [{ category: 'news', weight: 0.9 }] })]);
  await x.store.db.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb) where id=$1`, [b, JSON.stringify({ category: 'news', list: [{ category: 'news', weight: 0.4 }] })]);
  const count = await x.call('categorysuggest');
  expect(count).toMatchObject({ uncategorized: 2, low: 1, with_summary: 2, not_summarized: 1, selected: 2, cost_usd: 0.02, state: 'can-suggest' });
  expect(x.inputs).toHaveLength(0);
  const r = await x.call('categorysuggest', { go: true });
  expect(x.inputs).toHaveLength(1);
  const sent = x.inputs[0];
  expect(sent).toContain(`#${a} AI a — Oolong is a tea.`);
  expect(sent).toContain(`#${b} AI b — Roses need sun.`);
  expect(sent).not.toContain('Second sentence');
  expect(sent).not.toContain('SECRETBODY');
  expect(sent).not.toContain(`#${off} `);
  expect(sent).not.toContain(`#${strong} `);
  expect(sent).not.toContain(`#${c} `);
  expect(r.proposals.sent).toEqual([b, a]);                                                  // newest first
  expect(r.cached).toBe(false);
  // the same items and list: the stored proposals, no second call
  expect((await x.call('categorysuggest', { go: true })).cached).toBe(true);
  expect((await x.call('categorysuggest')).state).toBe('ready');
  expect(x.inputs).toHaveLength(1);
  // a changed list is a new set: a new call
  await x.call('setcategories', { yaml: 'ai: AI\nnews: News\nscience: Science\nhealth: Health\n' });
  await x.call('categorysuggest', { go: true });
  expect(x.inputs).toHaveLength(2);
  await x.store.close();
});

test('the answer is checked: bad names, used names, unknown ids, more than 10, renames of unknown names are dropped; not JSON stores nothing', async () => {
  const cats = { ai: 'AI', news: 'News' };
  const many = { proposals: Array.from({ length: 12 }, (_, i) => ({ name: `topic-${i}`, description: `Topic ${i}`, examples: [1] })) };
  const c = checkProposals(JSON.stringify({
    proposals: [...many.proposals.slice(0, 9), { name: 'ai', description: 'dup' }, { name: 'Bad Name: x', description: 'y' }, { name: 'long', description: 'z'.repeat(201) }, { name: 'tea', description: 'Tea', examples: [1, 77] }, { name: 'eleventh', description: 'too many' }],
    renames: [{ from: 'news', to: 'current-events' }, { from: 'gone', to: 'x' }],
    merges: [{ from: ['ai', 'news'], to: 'tech' }, { from: ['ai', 'zz'], to: 'q' }],
  }), cats, [1, 2]);
  expect(c.proposals.map(p => p.name)).toEqual([...many.proposals.slice(0, 9).map(p => p.name), 'tea']);
  expect(c.proposals.find(p => p.name === 'tea')!.examples).toEqual([1]);
  expect(c.dropped.join('\n')).toContain('ai: already a category');
  expect(c.dropped.join('\n')).toContain('description over 200');
  expect(c.dropped.join('\n')).toContain('more than 10');
  expect(c.dropped.join('\n')).toContain('not a stored category: gone');
  expect(c.renames.map(r => `${r.id} ${r.from.join('+')}>${r.to}`)).toEqual(['r1 news>current-events', 'm1 ai+news>tech']);
  expect(c.proposals.every(p => p.state === 'open')).toBe(true);
  expect(checkProposals('```json\n{"proposals":[]}\n```', cats, []).dropped).toContain('only 0 usable proposals (3 to 10 asked)');
  expect(() => checkProposals('sorry, no', cats, [])).toThrow('not JSON');
  const x = await setup({ answer: 'I cannot help' });
  await x.note('a', 'Oolong is a tea.');
  const r: any = await x.api.call(admin, 'categorysuggest', { go: true });
  expect(r).toMatchObject({ ok: false, error: 'failed' });
  expect(r.message).toContain('nothing stored');
  expect(await x.api.call(admin, 'categoryproposals', {})).toMatchObject({ ok: false, error: 'not-found' });
  await x.store.close();
});

test('proposals are never applied by themselves; accept (with an edit), reject, apply adds names and runs renames and merges, then offers the count and cost', async () => {
  const x = await setup();
  for (const k of ['a', 'b', 'c']) await x.note(k, `${k} is a thing.`);
  const before = await loadCategories(x.store);
  await x.call('categorysuggest', { go: true });
  expect(await loadCategories(x.store)).toEqual(before);                                     // nothing applied
  await x.call('categoryproposals', { action: 'accept', id: 'p1', name: 'tea-and-coffee', description: 'Tea and coffee' });
  await x.call('categoryproposals', { action: 'reject', id: 'p2' });
  await x.call('categoryproposals', { action: 'accept', id: 'r1' });
  await x.call('categoryproposals', { action: 'accept', id: 'm1' });
  const bad: any = await x.api.call(admin, 'categoryproposals', { action: 'accept', id: 'p3', name: 'ai' });
  expect(bad).toMatchObject({ ok: false, error: 'bad-request' });
  const r = await x.call('categoryproposals', { action: 'apply' });
  expect(r.added).toEqual(['tea-and-coffee']);
  expect(r.renamed).toEqual(['news → current-events', 'science+health → science-health']);
  expect(r.next).toMatchObject({ recategorize: 'uncategorized', items: 3 });
  const cats = await loadCategories(x.store);
  expect(cats['tea-and-coffee']).toBe('Tea and coffee');
  expect(Object.keys(cats)).toContain('current-events');
  expect(Object.keys(cats)).toContain('science-health');
  for (const gone of ['gardening', 'news', 'science', 'health']) expect(Object.keys(cats)).not.toContain(gone);
  const st = await x.call('categoryproposals');
  expect(st.proposals.map((p: any) => p.state)).toEqual(['applied', 'rejected', 'open']);
  expect(st.renames.map((p: any) => p.state)).toEqual(['applied', 'applied']);
  expect((await x.api.call(admin, 'categoryproposals', { action: 'apply' }) as any).ok).toBe(false);   // nothing accepted left
  await x.store.close();
});

test('no call when today\'s remaining budget is below the cost; admin only; the executor answers on the enrich role; the CLI words', async () => {
  const x = await setup({ limit: 0.01 });
  await x.note('a', 'Oolong is a tea.');
  const r: any = await x.api.call(admin, 'categorysuggest', { go: true });
  expect(r).toMatchObject({ ok: false, error: 'failed' });
  expect(x.inputs).toHaveLength(0);
  const client = { name: 'c', user: 'owner', role: 'client' as const, seesPrivate: false, mayResearch: false };
  for (const op of ['categorysuggest', 'categoryproposals']) expect(await x.api.call(client, op, {})).toMatchObject({ ok: false, error: 'denied' });
  const doors = { chat: async (_m: string, system: string, user: string) => ({ text: `${system.slice(0, 10)}|${user}`, citations: [], cost: 0.01, model: 'm', messageId: 'x' }) } as unknown as Doors;
  const ans = JSON.parse((await handleExecutorMessage('enrich', '#memex@t', doors, { from: '#memex@t', body: JSON.stringify({ suggest_categories: true, text: 'lines', model: 'm', instruction: { name: 'suggest-categories', version: 1, text: 'You organize' } }), message_id: '1' }, 'e'))!);
  expect(ans).toMatchObject({ ok: true, text: 'You organi|lines', usage: [{ purpose: 'suggest-categories', cost: 0.01 }] });
  expect(cliRequest(['categories', 'suggest']).cmd).toEqual({ op: 'categorysuggest', args: {} });
  expect(cliRequest(['categories', 'suggest', 'go']).cmd).toEqual({ op: 'categorysuggest', args: { go: true } });
  expect(cliRequest(['categories', 'accept', 'p1', 'tea']).cmd).toEqual({ op: 'categoryproposals', args: { action: 'accept', id: 'p1', name: 'tea' } });
  expect(cliRequest(['categories', 'reject', 'r1']).cmd).toEqual({ op: 'categoryproposals', args: { action: 'reject', id: 'r1' } });
  expect(cliRequest(['categories', 'apply']).cmd).toEqual({ op: 'categoryproposals', args: { action: 'apply' } });
  await x.store.close();
});
