// M48 (D71): a source sets the category of its items. Resolver, triage integration, categorize skip,
// feed filter, person's pick preserved, add mode, longest-prefix rule, and the apply pass.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { adminPrincipal, type SourcePolicy } from './model';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport, type StepSpec } from '../enrichment/worker';
import { researchSteps } from '../research/steps';
import { categorizeStep } from './recategorize';
import { loadCategories, CATEGORIES_META_KEY } from './categories';
import { cliRequest } from '../cli/cli';
import { resolveSourceCategories, sourceCatEntries, mergeSourceAndModel } from './source-categories';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string, externalModels = true): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels, acceptsResearch: true });
const db = sharedStore();
afterAll(() => db.close());

// --- resolver unit tests ---

test('resolveSourceCategories: null when no categories', () => {
  expect(resolveSourceCategories(null)).toBeNull();
  expect(resolveSourceCategories({})).toBeNull();
  expect(resolveSourceCategories({ categories: [] })).toBeNull();
});

test('resolveSourceCategories: returns categories with default fixed mode', () => {
  const r = resolveSourceCategories({ categories: ['real-estate'] });
  expect(r).toEqual({ categories: ['real-estate'], mode: 'fixed' });
});

test('resolveSourceCategories: add mode', () => {
  const r = resolveSourceCategories({ categories: ['real-estate'], category_mode: 'add' });
  expect(r).toEqual({ categories: ['real-estate'], mode: 'add' });
});

test('resolveSourceCategories: longest prefix wins', () => {
  const settings = {
    categories: ['docs'],
    category_rules: { 'contracts/': ['legal'], 'contracts/international/': ['legal', 'intl'] },
  };
  expect(resolveSourceCategories(settings, 'contracts/international/treaty.md')).toEqual({ categories: ['legal', 'intl'], mode: 'fixed' });
  expect(resolveSourceCategories(settings, 'contracts/lease.md')).toEqual({ categories: ['legal'], mode: 'fixed' });
  expect(resolveSourceCategories(settings, 'readme.md')).toEqual({ categories: ['docs'], mode: 'fixed' });
});

test('sourceCatEntries: weight 1 and by source', () => {
  expect(sourceCatEntries(['a', 'b'])).toEqual([
    { category: 'a', weight: 1, by: 'source' },
    { category: 'b', weight: 1, by: 'source' },
  ]);
});

test('mergeSourceAndModel: source first, model duplicates removed', () => {
  const model = [{ category: 'a', weight: 0.6 }, { category: 'b', weight: 0.4 }];
  const r = mergeSourceAndModel(['a', 'c'], model);
  expect(r[0]).toEqual({ category: 'a', weight: 1, by: 'source' });
  expect(r[1]).toEqual({ category: 'c', weight: 1, by: 'source' });
  expect(r[2]).toEqual({ category: 'b', weight: 0.4 });
  expect(r).toHaveLength(3);
});

// --- integration tests ---

async function setup() {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('realty-doc', 'note', 'owner');
  await connectors.ensureSource('wiki', 'note', 'owner');
  const budget = new Budget(store, () => 1);
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget, maxOriginalBytes: 1 << 20 });
  const sent: { id: number; step: string; answered?: boolean }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ id: jobIdOf(topic)!, step: JSON.parse(body).step }); return { ok: true }; } };
  const triageScores = { route: { note: 0.9 }, category: { other: 0.6, news: 0.4 } };
  const triageAnswer = (overrides?: Record<string, unknown>) => JSON.stringify({
    ok: true,
    result: { route: 'note', category: 'other', scores: triageScores, model: 'jev', ...(overrides ?? {}) },
    usage: [{ purpose: 'triage', model: 'jev', cost: 0.002 }],
  });
  const rSteps = researchSteps({
    triageExecutor: '#t', researchExecutor: '#r',
    triageModel: 'jev', searchModel: 'jev', textModel: 'jev', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2,
  });
  const catStep = categorizeStep({ executor: '#t', model: 'jev', maxModelChars: 8000 });
  const w = new Worker(store, budget, t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} },
    [...rSteps, catStep]);
  return { store, api, w, sent, triageAnswer, connectors };
}

test('realty-doc: set category, all items categorised with count, person\'s pick kept', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();

  // create 3 items for realty-doc
  for (let i = 1; i <= 3; i++) {
    await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: `doc-${i}`, title: `Doc ${i}`, text: `Realty doc ${i}`, original: enc(`doc${i}`) }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  }

  // triage them (they get the model's category "general")
  for (let i = 0; i < 6; i++) { await w.tick(); await Bun.sleep(5); }
  const triageJobs = sent.filter(x => x.step === 'triage' && !x.answered);
  for (const j of triageJobs) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  // set a person's pick on doc-1 before source categories
  const doc1 = await store.items.findByKey('realty-doc', 'doc-1');
  await store.items.setCategory(doc1!, 'personal-pick', {}, 'owner');

  // set source category: dry run first
  const dry = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'] }, 'cli');
  expect(dry.ok).toBe(true);
  const dryD = (dry as any).data;
  expect(dryD.items).toBe(2); // 3 items minus 1 person pick
  expect(dryD.applied).toBe(false);

  // the category "real-estate" was created
  const cats = await loadCategories(store);
  expect('real-estate' in cats).toBe(true);

  // apply with --yes
  const apply = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');
  expect(apply.ok).toBe(true);
  const applyD = (apply as any).data;
  expect(applyD.items).toBe(2);
  expect(applyD.applied).toBe(true);

  // the 2 non-person items are now in real-estate
  const doc2 = await store.items.findByKey('realty-doc', 'doc-2');
  const doc2Item = await store.items.internal(doc2!);
  const doc2Cat = (doc2Item!.extra as any).enrich?.categorize;
  expect(doc2Cat.category).toBe('real-estate');
  expect(doc2Cat.list[0]).toMatchObject({ category: 'real-estate', weight: 1, by: 'source' });

  // person's pick on doc-1 is kept
  const doc1Item = await store.items.internal(doc1!);
  const doc1Cat = (doc1Item!.extra as any).enrich?.categorize;
  expect(doc1Cat.by_person).toBe('owner');
  expect(doc1Cat.category).toBe('personal-pick');

  await store.close();
});

test('triage apply uses source category (fixed) instead of model category', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');

  await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: 'new-doc', title: 'New Doc', text: 'A new realty doc', original: enc('newdoc') }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });

  // triage still runs for the route, but categories come from source
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(5); }
  const triageJobs = sent.filter(x => x.step === 'triage' && !x.answered);
  for (const j of triageJobs) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  const id = await store.items.findByKey('realty-doc', 'new-doc');
  const it = await store.items.internal(id!);
  const cat = (it!.extra as any).enrich?.categorize;
  expect(cat.category).toBe('real-estate');
  expect(cat.list[0]).toMatchObject({ category: 'real-estate', weight: 1, by: 'source' });
  expect(cat.scores).toBeNull();
  expect(cat.by).toBe('source');

  await store.close();
});

test('models-off source with fixed categories: no model call, category still set', async () => {
  const { store, api, w, sent } = await setup();
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');
  // turn off external models
  await store.db.query(`update sources set external_models=false where name='realty-doc'`);

  await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: 'off-doc', title: 'Off Doc', text: 'Models off', original: enc('offdoc') }, pol('realty-doc', false), { maxOriginalBytes: 1e6, by: admin });

  // tick — triage is refused (models off), but source category should still be set
  for (let i = 0; i < 8; i++) { await w.tick(); await Bun.sleep(10); }

  // no triage job sent to the executor (refused, not sent)
  const triageSent = sent.filter(x => x.step === 'triage');
  expect(triageSent).toHaveLength(0);

  const id = await store.items.findByKey('realty-doc', 'off-doc');
  const it = await store.items.internal(id!);
  const cat = (it!.extra as any).enrich?.categorize;
  expect(cat.category).toBe('real-estate');
  expect(cat.list[0]).toMatchObject({ category: 'real-estate', weight: 1, by: 'source' });

  await store.close();
});

test('categorize step (recategorize) skips fixed-mode items', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');

  // ingest + triage
  await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: 'skip-test', title: 'Skip', text: 'Fixed cat', original: enc('skip') }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(5); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  // queue a categorize job manually (as recategorize would)
  const id = await store.items.findByKey('realty-doc', 'skip-test');
  await store.jobs.add(id!, 'categorize');

  // tick — the categorize job should be skipped (never sent to executor)
  const catBefore = sent.filter(x => x.step === 'categorize').length;
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(5); }
  const catAfter = sent.filter(x => x.step === 'categorize').length;
  expect(catAfter).toBe(catBefore);

  // the job finished with the skip reason
  const catJobs = await store.db.query<{ state: string; result: any }>(`select state, result from jobs where item_id=$1 and step='categorize'`, [id]);
  expect(catJobs.rows[0].state).toBe('done');
  expect(catJobs.rows[0].result).toMatchObject({ skipped: 'source has fixed categories' });

  await store.close();
});

test('add mode: source categories merged with model\'s', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], category_mode: 'add' }, 'cli');

  await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: 'add-test', title: 'Add', text: 'Add mode', original: enc('add') }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(5); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  const id = await store.items.findByKey('realty-doc', 'add-test');
  const it = await store.items.internal(id!);
  const cat = (it!.extra as any).enrich?.categorize;
  // source category first, then model's
  expect(cat.list[0]).toMatchObject({ category: 'real-estate', weight: 1, by: 'source' });
  expect(cat.list.length).toBeGreaterThan(1);
  // model's scores are kept in add mode
  expect(cat.scores).not.toBeNull();

  // M48: recategorize apply preserves source categories in add mode
  await store.jobs.add(id!, 'categorize');
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(5); }
  const catJobs = sent.filter(x => x.step === 'categorize' && !x.answered);
  expect(catJobs.length).toBeGreaterThan(0);
  for (const j of catJobs) {
    j.answered = true;
    await w.onResult(j.id, JSON.stringify({
      ok: true,
      result: { category: 'news', scores: { news: 0.7, other: 0.3 }, model: 'jev' },
      usage: [{ purpose: 'categorize', model: 'jev', cost: 0.001 }],
    }));
  }
  const it2 = await store.items.internal(id!);
  const cat2 = (it2!.extra as any).enrich?.categorize;
  expect(cat2.list[0]).toMatchObject({ category: 'real-estate', weight: 1, by: 'source' });
  expect(cat2.list.some((e: any) => e.category === 'news')).toBe(true);

  await store.close();
});

test('longest-prefix category rule with folder path', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();

  // set up rules: contracts/ → legal, contracts/international/ → legal+intl, fallback → real-estate
  await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc',
    categories: ['real-estate'],
    category_rules: { 'contracts/': ['legal'], 'contracts/international/': ['legal', 'intl'] },
    yes: true,
  }, 'cli');

  // ingest items with paths in extra
  const items = [
    { key: 'path-top', extra: { path: 'readme.md' } },
    { key: 'path-contracts', extra: { path: 'contracts/lease.md' } },
    { key: 'path-intl', extra: { path: 'contracts/international/treaty.md' } },
  ];
  for (const it of items) {
    await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: it.key, title: it.key, text: it.key, original: enc(it.key), extra: it.extra }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  }
  for (let i = 0; i < 6; i++) { await w.tick(); await Bun.sleep(5); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  // check categories
  const topId = await store.items.findByKey('realty-doc', 'path-top');
  const topCat = ((await store.items.internal(topId!))!.extra as any).enrich.categorize;
  expect(topCat.category).toBe('real-estate');

  const contractsId = await store.items.findByKey('realty-doc', 'path-contracts');
  const contractsCat = ((await store.items.internal(contractsId!))!.extra as any).enrich.categorize;
  expect(contractsCat.category).toBe('legal');

  const intlId = await store.items.findByKey('realty-doc', 'path-intl');
  const intlCat = ((await store.items.internal(intlId!))!.extra as any).enrich.categorize;
  expect(intlCat.category).toBe('legal');
  expect(intlCat.list).toHaveLength(2);
  expect(intlCat.list[1]).toMatchObject({ category: 'intl', weight: 1, by: 'source' });

  await store.close();
});

test('CLI: source set --category parses correctly, --yes accepted', () => {
  const r1 = cliRequest(['source', 'set', 'realty-doc', '--category', 'real-estate']);
  expect(r1.cmd).toMatchObject({ op: 'source', args: { action: 'set', name: 'realty-doc', categories: ['real-estate'] } });
  expect(r1.cmd.args.yes).toBeUndefined();

  const r2 = cliRequest(['source', 'set', 'realty-doc', '--category', 'real-estate,legal', '--yes']);
  expect(r2.cmd).toMatchObject({ op: 'source', args: { action: 'set', name: 'realty-doc', categories: ['real-estate', 'legal'], yes: true } });

  const r3 = cliRequest(['source', 'set', 'realty-doc', '--category', 'a', '--category-mode', 'add']);
  expect(r3.cmd.args.category_mode).toBe('add');

  const r4 = cliRequest(['source', 'set', 'realty-doc', '--category', 'a', '--category-rule', 'docs/=ref,guide']);
  expect(r4.cmd.args.category_rules).toEqual({ 'docs/': ['ref', 'guide'] });
});
