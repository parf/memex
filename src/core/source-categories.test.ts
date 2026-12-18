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
import { categorizeStep, renameCategories } from './recategorize';
import { loadCategories, formatCategoriesYaml, CATEGORIES_META_KEY } from './categories';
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

  // gap 3: drop a rule with prefix=
  const r5 = cliRequest(['source', 'set', 'realty-doc', '--category', 'a', '--category-rule', 'docs/=']);
  expect(r5.cmd.args.category_rules).toEqual({ 'docs/': [] });
});

// --- gap 1: recategorize estimate skips fixed-source items ---

test('recategorize eligibleIds excludes fixed-source items', async () => {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('fixed-src', 'note', 'owner');
  await connectors.ensureSource('open-src', 'note', 'owner');
  const budget = new Budget(store, () => 1);
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget, maxOriginalBytes: 1 << 20 });

  // set fixed categories on one source
  await api.call(admin, 'source', { action: 'set', name: 'fixed-src', categories: ['real-estate'], yes: true }, 'cli');

  // ingest items into both sources (mark triage done so they're eligible)
  for (const src of ['fixed-src', 'open-src']) {
    const { id } = await ingest(store, { kind: 'note', source: src, sourceKey: `elig-${src}`, title: src, text: src, original: enc(src) }, pol(src), { maxOriginalBytes: 1e6, by: admin });
    await store.db.query(`update jobs set state='done' where item_id=$1 and step='triage'`, [id]);
    // give them a model categorize so they appear as categorized
    await store.items.setCategorizeUnlessPerson(id!, { category: 'other', list: [{ category: 'other', weight: 0.5 }], scores: { other: 0.5 }, at: new Date().toISOString() });
  }

  const ids = await store.categories.eligibleIds({ kind: 'all' });
  const fixedId = await store.items.findByKey('fixed-src', 'elig-fixed-src');
  const openId = await store.items.findByKey('open-src', 'elig-open-src');

  expect(ids).not.toContain(fixedId!);
  expect(ids).toContain(openId!);

  await store.close();
});

// --- gap 2: removing source categories strips by:'source' entries ---

test('removing source category: dry-run count, --yes strips by:source entries', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();

  // set source category and apply
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');
  await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: 'rm-test', title: 'RM', text: 'Remove', original: enc('rm') }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(5); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  const id = await store.items.findByKey('realty-doc', 'rm-test');
  const before = ((await store.items.internal(id!))!.extra as any).enrich.categorize;
  expect(before.by).toBe('source');

  // dry-run removal
  const dry = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: [] }, 'cli');
  expect(dry.ok).toBe(true);
  expect((dry as any).data.items).toBe(1);
  expect((dry as any).data.applied).toBe(false);

  // apply removal
  const rm = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: [], yes: true }, 'cli');
  expect(rm.ok).toBe(true);
  expect((rm as any).data.applied).toBe(true);

  // source settings cleared
  const src = await store.sources.get('realty-doc');
  expect((src!.settings as any).categories).toBeUndefined();

  // by:'source' entries stripped; item falls back to model's (empty list since fixed mode nulled scores)
  const after = ((await store.items.internal(id!))!.extra as any).enrich.categorize;
  expect(after.by).toBeUndefined();
  expect(after.list.every((e: any) => e.by !== 'source')).toBe(true);

  await store.close();
});

// --- gap 3: drop a single rule ---

test('dropping a single rule with --category-rule prefix=', async () => {
  const { store, api } = await setup();
  await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc',
    categories: ['real-estate'],
    category_rules: { 'docs/': ['ref'], 'contracts/': ['legal'] },
  }, 'cli');
  let src = await store.sources.get('realty-doc');
  expect((src!.settings as any).category_rules).toEqual({ 'docs/': ['ref'], 'contracts/': ['legal'] });

  // remove one rule
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', category_rules: { 'docs/': [] } }, 'cli');
  src = await store.sources.get('realty-doc');
  expect((src!.settings as any).category_rules).toEqual({ 'contracts/': ['legal'] });

  await store.close();
});

// --- gap 4: rename/merge rewrites source settings; removal refused ---

test('renaming a category rewrites source settings', async () => {
  const { store, api } = await setup();
  await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc',
    categories: ['real-estate'],
    category_rules: { 'contracts/': ['real-estate'] },
  }, 'cli');

  // rename real-estate → property
  await renameCategories(store, ['real-estate'], 'property');
  const src = await store.sources.get('realty-doc');
  expect((src!.settings as any).categories).toEqual(['property']);
  expect((src!.settings as any).category_rules).toEqual({ 'contracts/': ['property'] });

  await store.close();
});

test('removing a category is refused while a source names it', async () => {
  const { store, api } = await setup();
  await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc',
    categories: ['real-estate'],
  }, 'cli');
  const cats = await loadCategories(store);
  const without = { ...cats };
  delete without['real-estate'];
  const yaml = formatCategoriesYaml(without);

  const r = await api.call(admin, 'setcategories', { yaml }, 'cli');
  expect(r.ok).toBe(false);
  expect((r as any).message).toContain('realty-doc');

  await store.close();
});

// --- gap 5: feed filter and facets ---

test('feed filter by source category returns items and facets include them', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');

  for (let i = 1; i <= 2; i++) {
    await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: `feed-${i}`, title: `Feed ${i}`, text: `Feed item ${i}`, original: enc(`feed${i}`) }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  }
  for (let i = 0; i < 6; i++) { await w.tick(); await Bun.sleep(5); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  // the feed filtered by real-estate returns both items
  const feed = await api.call(admin, 'feed', { category: 'real-estate' }, 'cli');
  expect(feed.ok).toBe(true);
  const items = (feed as any).data;
  expect(Array.isArray(items)).toBe(true);
  expect(items.length).toBe(2);
  for (const it of items) {
    expect(it.categories?.[0]?.category ?? (it.extra as any)?.enrich?.categorize?.category).toBe('real-estate');
  }

  await store.close();
});

// --- nit N-1: rule prefix starting with '../' or '/' is refused ---

test('N-1: rule prefix starting with ../ or / is refused at set time', async () => {
  const { store, api } = await setup();
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['docs'] }, 'cli');

  const r1 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', category_rules: { '/etc/': ['hack'] } }, 'cli');
  expect(r1.ok).toBe(false);
  expect((r1 as any).message).toContain('rule prefix must be relative');

  const r2 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', category_rules: { '../escape/': ['hack'] } }, 'cli');
  expect(r2.ok).toBe(false);
  expect((r2 as any).message).toContain('rule prefix must be relative');

  // a valid relative prefix succeeds
  const r3 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', category_rules: { 'contracts/': ['legal'] } }, 'cli');
  expect(r3.ok).toBe(true);

  await store.close();
});

// --- nit N-2: __proto__ and constructor category ids refused ---

test('N-2: __proto__ and constructor category ids are refused', async () => {
  const { store, api } = await setup();

  const r1 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['__proto__'] }, 'cli');
  expect(r1.ok).toBe(false);
  expect((r1 as any).message).toContain('invalid category id');

  const r2 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['constructor'] }, 'cli');
  expect(r2.ok).toBe(false);
  expect((r2 as any).message).toContain('invalid category id');

  // in rules values too
  const r3 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['safe'], category_rules: { 'x/': ['__proto__'] } }, 'cli');
  expect(r3.ok).toBe(false);
  expect((r3 as any).message).toContain('invalid category id');

  // a normal id succeeds
  const r4 = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');
  expect(r4.ok).toBe(true);

  // source settings and category list are consistent: __proto__ never got stored
  const known = await loadCategories(store);
  expect(Object.hasOwn(known, '__proto__')).toBe(false);
  expect(Object.hasOwn(known, 'constructor')).toBe(false);

  await store.close();
});

// --- nit N-3: rules-only change re-runs apply pass ---

test('N-3: rules-only change triggers apply pass with dry-run count', async () => {
  const { store, api, w, sent, triageAnswer } = await setup();

  // set base categories
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['docs'], yes: true }, 'cli');

  // ingest items with paths (path goes in extra)
  for (const p of ['contracts/lease.pdf', 'readme.md']) {
    await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: `nr-${p}`, title: p, text: `Content ${p}`, original: enc(p), extra: { path: p } }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  }
  for (let i = 0; i < 6; i++) { await w.tick(); await Bun.sleep(5); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }

  // dry run: rules-only change without --yes returns count
  const dry = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', category_rules: { 'contracts/': ['legal'] } }, 'cli');
  expect(dry.ok).toBe(true);
  expect((dry as any).data.applied).toBe(false);
  expect(typeof (dry as any).data.items).toBe('number');

  // apply with --yes
  const apply = await api.call(admin, 'source', { action: 'set', name: 'realty-doc', category_rules: { 'contracts/': ['legal'] }, yes: true }, 'cli');
  expect(apply.ok).toBe(true);
  expect((apply as any).data.applied).toBe(true);

  // verify: the item under contracts/ got the rule's category
  const items = await store.db.query('select extra from items where source=$1', ['realty-doc']);
  for (const row of items.rows) {
    const extra = (row as any).extra;
    const cat = extra?.enrich?.categorize;
    if (!cat) continue;
    const path = extra?.path ?? '';
    if (path.startsWith('contracts/')) {
      const sourceEntries = (cat.list ?? []).filter((e: any) => e.by === 'source');
      expect(sourceEntries.some((e: any) => e.category === 'legal')).toBe(true);
    }
  }

  // CLI: --category-rule with --yes passes without error
  const cli = cliRequest(['source', 'set', 'realty-doc', '--category-rule', 'sales/=deals', '--yes']);
  expect(cli.cmd.args.yes).toBe(true);
  expect(cli.cmd.args.category_rules).toEqual({ 'sales/': ['deals'] });

  await store.close();
});

// --- nit N-4: rules-only save on a source with NO categories ---

test('N-4: rules-only save on a source with no categories saves rules, dry-runs, and applies', async () => {
  const { store, api } = await setup();

  // Ingest two items into realty-doc (which has NO settings.categories)
  const lease = await ingest(store, {
    kind: 'note', source: 'realty-doc', sourceKey: 'n4-lease', title: 'Lease',
    text: 'Lease agreement', original: enc('lease'), extra: { path: 'contracts/lease.pdf' },
  }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });
  const readme = await ingest(store, {
    kind: 'note', source: 'realty-doc', sourceKey: 'n4-readme', title: 'Readme',
    text: 'General readme', original: enc('readme'), extra: { path: 'readme.md' },
  }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });

  // 1. Dry-run rules-only save (no categories on source): saves rules + mode, returns { items, applied: false }
  const dry = await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc', category_mode: 'fixed', category_rules: { 'contracts/': ['legal'] },
  }, 'cli');
  expect(dry.ok).toBe(true);
  expect((dry as any).data.applied).toBe(false);
  expect((dry as any).data.items).toBe(2);
  expect((dry as any).data.settings.categories).toBeUndefined();
  expect((dry as any).data.settings.category_rules).toEqual({ 'contracts/': ['legal'] });
  expect((dry as any).data.settings.category_mode).toBe('fixed');
  // Not applied yet
  expect(((await store.items.internal(lease.id!))?.extra as any)?.enrich?.categorize).toBeUndefined();

  // 2. Confirm (yes: true): applies rule to contracts/ item only; non-matching item stays untouched
  const applied = await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc', category_rules: { 'contracts/': ['legal'] }, yes: true,
  }, 'cli');
  expect(applied.ok).toBe(true);
  expect((applied as any).data.applied).toBe(true);
  expect(((await store.items.internal(lease.id!))?.extra as any)?.enrich?.categorize?.category).toBe('legal');
  expect(((await store.items.internal(readme.id!))?.extra as any)?.enrich?.categorize).toBeUndefined();

  // 3. Dropping the last rule strips by:'source' entries on --yes
  const cleared = await api.call(admin, 'source', {
    action: 'set', name: 'realty-doc', category_rules: { 'contracts/': [] }, yes: true,
  }, 'cli');
  expect(cleared.ok).toBe(true);
  expect((cleared as any).data.applied).toBe(true);
  expect((cleared as any).data.settings.category_rules).toBeUndefined();
  expect((cleared as any).data.settings.category_mode).toBeUndefined();
  expect(((await store.items.internal(lease.id!))?.extra as any)?.enrich?.categorize?.category).toBeNull();

  await store.close();
});

// --- M48 follow-up: categories describe + source set --description ---

test('categories describe: admin-only, audited, trimmed/capped at 200, refused for unknown id', async () => {
  const { store, api } = await setup();
  const { format } = await import('../cli/cli');

  // Create a category first via source set
  await api.call(admin, 'source', { action: 'set', name: 'realty-doc', categories: ['real-estate'], yes: true }, 'cli');
  expect((await loadCategories(store))['real-estate']).toBe('real-estate');

  // CLI parsing
  const parsed = cliRequest(['categories', 'describe', 'real-estate', 'Properties,', 'leases', 'and', 'mortgages']);
  expect(parsed.cmd).toEqual({ op: 'describecategory', args: { id: 'real-estate', description: 'Properties, leases and mortgages' } });

  // Non-admin refused
  const client = { name: 'guest', user: 'guest', role: 'client' as const, seesPrivate: false, mayResearch: false };
  expect(await api.call(client, 'describecategory', { id: 'real-estate', description: 'Nope' })).toMatchObject({ ok: false, error: 'denied' });

  // Unknown id refused
  expect(await api.call(admin, 'describecategory', { id: 'no-such-cat', description: 'Desc' })).toMatchObject({ ok: false, error: 'not-found' });

  // Empty description refused
  expect(await api.call(admin, 'describecategory', { id: 'real-estate', description: '   ' })).toMatchObject({ ok: false, error: 'bad-request' });

  // Trimmed and capped at 200 chars, stored and audited
  const longDesc = `   ${'x'.repeat(250)}   `;
  const ok = await api.call(admin, 'describecategory', { id: 'real-estate', description: longDesc }, 'cli');
  expect(ok.ok).toBe(true);
  expect((ok as any).data).toEqual({ id: 'real-estate', description: 'x'.repeat(200) });
  expect((await loadCategories(store))['real-estate']).toBe('x'.repeat(200));
  expect(format('describecategory', (ok as any).data)).toBe(`real-estate: ${'x'.repeat(200)}`);

  const audit = await store.access.auditLog(10);
  expect(audit.some(e => e.op === 'describecategory')).toBe(true);

  await store.close();
});

test('CLI source set --description: sets description for newly created single category, refuses multi/missing', async () => {
  const { store, api } = await setup();

  const r1 = cliRequest(['source', 'set', 'realty-doc', '--category', 'real-estate', '--description', 'Properties and leases', '--yes']);
  expect(r1.cmd.args.categories).toEqual(['real-estate']);
  expect(r1.cmd.args.category_descriptions).toEqual({ 'real-estate': 'Properties and leases' });

  const res = await api.call(admin, r1.cmd.op, r1.cmd.args, 'cli');
  expect(res.ok).toBe(true);
  expect((await loadCategories(store))['real-estate']).toBe('Properties and leases');

  // Refused with multiple categories or without --category
  expect(() => cliRequest(['source', 'set', 'realty-doc', '--category', 'a,b', '--description', 'Two cats'])).toThrow('single --category');
  expect(() => cliRequest(['source', 'set', 'realty-doc', '--description', 'No cat'])).toThrow('single --category');

  await store.close();
});
