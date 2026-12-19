// M52 (D76): no junk tags. Tests for filterTags, the tag-cleanup pass, Top tags count-1 hiding,
// and the SUMMARIZE instruction bump.
import { test, expect, afterAll } from 'bun:test';
import { normTag, normTags, filterTags, GENERIC_TAGS, TAG_TRANSLATIONS, TAG_SYNONYMS } from './tags';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { adminPrincipal, type SourcePolicy } from './model';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { researchSteps } from '../research/steps';
import { enrichSteps } from '../enrichment/enrichers';
import { categorizeStep } from './recategorize';
import { SUMMARIZE, ESTIMATE_USD } from '../models/instructions';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true });
const db = sharedStore();
afterAll(() => db.close());

// --- filterTags unit tests ---

test('filterTags: drops generic tags', () => {
  expect(filterTags(['documentation', 'kubernetes', 'readme'])).toEqual(['kubernetes']);
});

test('filterTags: drops long-segment paths, joins short-segment paths with hyphen', () => {
  expect(filterTags(['fs/favorites', 'docs/api/x', 'kubernetes'])).toEqual(['kubernetes']);
  expect(filterTags(['ci/cd', 'tcp/ip', 'i/o', 'a/b'])).toEqual(['ci-cd', 'tcp-ip', 'i-o', 'a-b']);
});

test('filterTags: drops document/config extensions, keeps tech names', () => {
  expect(filterTags(['config.yaml', 'notes.md', 'readme.txt', 'kubernetes'])).toEqual(['kubernetes']);
  expect(filterTags(['node.js', 'vue.js', 'next.js', 'd3.js', 'three.js'])).toEqual(['node.js', 'vue.js', 'next.js', 'd3.js', 'three.js']);
  expect(filterTags(['c++', 'rust'])).toEqual(['c++', 'rust']);
});

test('filterTags: translates known Russian tags then drops if generic', () => {
  expect(filterTags(['документация', 'kubernetes'])).toEqual(['kubernetes']);
});

test('filterTags: translates known Russian topic tags', () => {
  expect(filterTags(['недвижимость', 'kubernetes'])).toEqual(['real-estate', 'kubernetes']);
});

test('filterTags: drops non-ASCII tags not in translation map', () => {
  expect(filterTags(['кубернетес', 'kubernetes'])).toEqual(['kubernetes']);
});

test('filterTags: drops item kind and source name', () => {
  expect(filterTags(['mail', 'tax-filing'], { kind: 'mail', source: 'gmail' })).toEqual(['tax-filing']);
  expect(filterTags(['gmail', 'tax-filing'], { kind: 'mail', source: 'gmail' })).toEqual(['tax-filing']);
});

test('filterTags: drops item category name', () => {
  expect(filterTags(['real-estate', 'tax-filing'], { category: 'real-estate' })).toEqual(['tax-filing']);
});

test('filterTags: merges explicit synonyms', () => {
  expect(filterTags(['ai-agents', 'kubernetes'])).toEqual(['agents', 'kubernetes']);
});

test('filterTags: fixpoint — f(f(x)) === f(x)', () => {
  const tags = ['документация', 'fs/data', 'notes.md', 'kubernetes', 'readme', 'tax-filing', 'кубернетес', 'ai-agents', 'ci/cd', 'node.js'];
  const once = filterTags(tags);
  const twice = filterTags(once);
  expect(twice).toEqual(once);
});

test('filterTags: keeps real topic tags', () => {
  expect(filterTags(['kubernetes', 'tax-filing', 'circuit-design'])).toEqual(['kubernetes', 'tax-filing', 'circuit-design']);
});

test('SUMMARIZE instruction is version 4', () => {
  expect(SUMMARIZE.version).toBe(4);
  expect(SUMMARIZE.text).toContain('English');
  expect(SUMMARIZE.text).toContain('generic tags');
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
  const triageAnswer = (overrides?: Record<string, unknown>) => JSON.stringify({
    ok: true,
    result: { route: 'note', category: 'other', scores: { route: { note: 0.9 }, category: { other: 0.6, news: 0.4 } }, model: 'jev', ...(overrides ?? {}) },
    usage: [{ purpose: 'triage', model: 'jev', cost: 0.002 }],
  });
  const enrichAnswer = (tags: string[]) => JSON.stringify({
    ok: true,
    result: {
      summary: { title: 'Test', summary: 'Test summary', tags },
      chunks: [{ ord: 0, text: 'chunk', vector: Array(768).fill(0.1) }],
      text_model: 'jev', embed_model: 'jev',
    },
    usage: [{ purpose: 'summarize', model: 'jev', cost: 0.003 }],
  });
  const rSteps = researchSteps({
    triageExecutor: '#t', researchExecutor: '#r',
    triageModel: 'jev', searchModel: 'jev', textModel: 'jev', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2,
  });
  const eSteps = enrichSteps({
    enrichExecutor: '#e', nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: 8000, textModel: 'jev', embedModel: 'jev',
  });
  const catStep = categorizeStep({ executor: '#t', model: 'jev', maxModelChars: 8000 });
  const w = new Worker(store, budget, t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} },
    [...rSteps, ...eSteps, catStep]);
  return { store, api, w, sent, triageAnswer, enrichAnswer };
}

async function driveEnrichment(w: Worker, sent: { id: number; step: string; answered?: boolean }[], triageAnswer: () => string, enrichAnswer: (tags: string[]) => string, tags: string[]) {
  // free step (local, no transport)
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(10); }
  // triage step (via transport)
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(10); }
  for (const j of sent.filter(x => x.step === 'triage' && !x.answered)) { j.answered = true; await w.onResult(j.id, triageAnswer()); }
  // enrich step (via transport)
  for (let i = 0; i < 4; i++) { await w.tick(); await Bun.sleep(10); }
  for (const j of sent.filter(x => x.step === 'enrich' && !x.answered)) {
    j.answered = true;
    await w.onResult(j.id, enrichAnswer(tags));
  }
}

test('Russian realty-doc item gets no Cyrillic tag after enrichment', async () => {
  const { store, w, sent, triageAnswer, enrichAnswer } = await setup();

  await ingest(store, { kind: 'note', source: 'realty-doc', sourceKey: 'ru-1', title: 'Квартира в центре', text: 'Описание квартиры в центре города для продажи', original: enc('ru-1') }, pol('realty-doc'), { maxOriginalBytes: 1e6, by: admin });

  await driveEnrichment(w, sent, () => triageAnswer(), enrichAnswer, ['документация', 'недвижимость', 'real-estate', 'fs/favorites', 'readme']);

  const item = await store.db.query(`select extra from items where source='realty-doc'`);
  for (const row of item.rows) {
    const tags: string[] = (row as any).extra?.enrich?.summarize?.tags ?? [];
    for (const t of tags) {
      expect(/[^\x00-\x7f]/.test(t)).toBe(false);
      expect(t).not.toContain('/');
      expect(GENERIC_TAGS.has(t)).toBe(false);
    }
    expect(tags).toContain('real-estate');
  }

  await store.close();
});

test('wiki/readme item gets no generic or path tag', async () => {
  const { store, w, sent, triageAnswer, enrichAnswer } = await setup();

  await ingest(store, { kind: 'file', source: 'wiki', sourceKey: 'readme-1', title: 'README.md', text: 'Project readme with setup instructions', original: enc('readme-1') }, pol('wiki'), { maxOriginalBytes: 1e6, by: admin });

  await driveEnrichment(w, sent, () => triageAnswer(), enrichAnswer, ['readme', 'documentation', 'setup', 'file', 'wiki', 'config.yaml']);

  const item = await store.db.query(`select extra from items where source='wiki'`);
  for (const row of item.rows) {
    const tags: string[] = (row as any).extra?.enrich?.summarize?.tags ?? [];
    expect(tags).not.toContain('readme');
    expect(tags).not.toContain('documentation');
    expect(tags).not.toContain('file');
    expect(tags).not.toContain('wiki');
    expect(tags).not.toContain('config.yaml');
    expect(tags).toContain('setup');
  }

  await store.close();
});

test('tag-cleanup dry run changes nothing; --yes is idempotent', async () => {
  const { store, api } = await setup();

  // Insert items with stale (pre-M52) tags directly — simulating items enriched before filterTags existed
  await store.db.query(
    `insert into items (kind, source, source_key, content_hash, title, body, trust, extra)
     values ('note', 'realty-doc', 'stale-1', 'h1', 'Tax Doc', 'body', 'trusted', $1::jsonb)`,
    [JSON.stringify({ enrich: { summarize: { title: 'Tax Doc', summary: 'x', tags: ['документация', 'tax-filing', 'readme'], instruction: 'summarize@3' } } })]);

  // dry run should find tags to drop
  const dry = await api.call(admin, 'tagcleanup', {}, 'cli') as any;
  expect(dry.ok).toBe(true);
  expect(dry.data.applied).toBe(false);
  expect(dry.data.items_touched).toBeGreaterThan(0);

  // items unchanged after dry run
  const before = await store.db.query(`select extra from items where source_key='stale-1'`);
  const tagsBefore = (before.rows[0] as any)?.extra?.enrich?.summarize?.tags;
  expect(tagsBefore).toContain('документация');

  // apply
  const apply = await api.call(admin, 'tagcleanup', { yes: true }, 'cli') as any;
  expect(apply.ok).toBe(true);
  expect(apply.data.applied).toBe(true);
  expect(apply.data.items_changed).toBeGreaterThan(0);

  // verify tags cleaned
  const after = await store.db.query(`select extra from items where source_key='stale-1'`);
  const tagsAfter = (after.rows[0] as any)?.extra?.enrich?.summarize?.tags;
  expect(tagsAfter).toContain('tax-filing');
  expect(tagsAfter).not.toContain('документация');
  expect(tagsAfter).not.toContain('readme');

  // second apply is idempotent
  const apply2 = await api.call(admin, 'tagcleanup', { yes: true }, 'cli') as any;
  expect(apply2.ok).toBe(true);
  expect(apply2.data.items_changed).toBe(0);

  await store.close();
});

test('Art. 4: tag-cleanup --undo restores original tags', async () => {
  const { store, api } = await setup();

  await store.db.query(
    `insert into items (kind, source, source_key, content_hash, title, body, trust, extra)
     values ('note', 'realty-doc', 'undo-1', 'hu1', 'Undo Doc', 'body', 'trusted', $1::jsonb)`,
    [JSON.stringify({ enrich: { summarize: { title: 'Undo Doc', summary: 'x', tags: ['документация', 'tax-filing', 'readme'], instruction: 'summarize@3' } } })]);

  // capture original tags
  const orig = await store.db.query(`select extra from items where source_key='undo-1'`);
  const origTags = (orig.rows[0] as any)?.extra?.enrich?.summarize?.tags as string[];

  // apply cleanup
  const apply = await api.call(admin, 'tagcleanup', { yes: true }, 'cli') as any;
  expect(apply.ok).toBe(true);
  expect(apply.data.items_changed).toBeGreaterThan(0);

  // tags_before stored
  const cleaned = await store.db.query(`select extra from items where source_key='undo-1'`);
  const tb = (cleaned.rows[0] as any)?.extra?.enrich?.summarize?.tags_before;
  expect(tb).toBeTruthy();
  expect(tb.tags).toEqual(origTags);
  expect(tb.pass).toBeTruthy();
  expect(tb.at).toBeTruthy();

  // undo dry run
  const undoDry = await api.call(admin, 'tagcleanup', { undo: true }, 'cli') as any;
  expect(undoDry.ok).toBe(true);
  expect(undoDry.data.items_undoable).toBeGreaterThan(0);
  expect(undoDry.data.applied).toBe(false);

  // undo apply
  const undo = await api.call(admin, 'tagcleanup', { undo: true, yes: true }, 'cli') as any;
  expect(undo.ok).toBe(true);
  expect(undo.data.items_restored).toBeGreaterThan(0);
  expect(undo.data.applied).toBe(true);

  // tags restored to original
  const restored = await store.db.query(`select extra from items where source_key='undo-1'`);
  const restoredExtra = (restored.rows[0] as any)?.extra?.enrich?.summarize;
  expect(restoredExtra.tags).toEqual(origTags);
  expect(restoredExtra.tags_before).toBeUndefined();

  // second undo is a no-op
  const undo2 = await api.call(admin, 'tagcleanup', { undo: true, yes: true }, 'cli') as any;
  expect(undo2.ok).toBe(true);
  expect(undo2.data.items_restored).toBe(0);

  await store.close();
});

test('Art. 7: dry run shows person path tags as not changed', async () => {
  const { store, api } = await setup();

  await store.db.query(
    `insert into items (kind, source, source_key, content_hash, title, body, trust, extra)
     values ('note', 'note', 'person-1', 'hp1', 'My Note', 'body', 'trusted', $1::jsonb)`,
    [JSON.stringify({ enrich: { summarize: { title: 'My Note', summary: 'x', tags: ['projects/alpha', 'coding'], instruction: 'summarize@4', by_person: true } } })]);

  const dry = await api.call(admin, 'tagcleanup', {}, 'cli') as any;
  expect(dry.ok).toBe(true);
  expect(dry.data.person_path_tags).toEqual([{ tag: 'projects/alpha', count: 1 }]);
  expect(dry.data.person_path_note).toBe('your own tags (not changed)');

  await store.close();
});

test('Top tags hides count-1 tags', async () => {
  const { store } = await setup();

  for (let i = 1; i <= 2; i++) {
    await store.db.query(
      `insert into items (kind, source, source_key, content_hash, title, body, trust, extra)
       values ('note', 'realty-doc', $1, $1, $2, 'body', 'trusted', $3::jsonb)`,
      [`top-${i}`, `Item ${i}`, JSON.stringify({ enrich: { summarize: { title: `Item ${i}`, summary: 'x', tags: ['popular', ...(i === 1 ? ['rare'] : [])], instruction: 'summarize@4' } } })]);
  }

  const facets = await store.items.facets(admin, {});
  const topNames = facets.topTags.map(t => t.name);
  expect(topNames).toContain('popular');
  expect(topNames).not.toContain('rare');

  await store.close();
});
