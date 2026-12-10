// Predefined categories tests (M26 T3b): defaults, YAML round-trip, validation errors.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { ingest } from '../ingest/ingest';
import { adminPrincipal } from './model';
import {
  defaultCategories, loadCategories, knownCategories,
  formatCategoriesYaml, parseCategoriesYaml, previewCategoryImpact, CATEGORIES_META_KEY,
} from './categories';

test('default categories when unset, and stored categories override defaults', async () => {
  const s = await db.open();
  expect(await loadCategories(s)).toEqual(defaultCategories());
  expect(await knownCategories(s)).toEqual(Object.keys(defaultCategories()));
  await s.setMeta(CATEGORIES_META_KEY, JSON.stringify({ tea: 'Tea and brewing', code: 'Software' }));
  expect(await loadCategories(s)).toEqual({ tea: 'Tea and brewing', code: 'Software' });
  expect(await knownCategories(s)).toEqual(['tea', 'code']);
  await s.close();
});

test('YAML format and parse round-trip including special characters', () => {
  const cats = {
    ai: 'AI, models: LLMs & agents #1',
    'ops-infra': 'Servers, "quotes", and backups',
    other: 'Anything else',
  };
  const yaml = formatCategoriesYaml(cats);
  const res = parseCategoriesYaml(yaml);
  expect(res).toEqual({ ok: true, categories: cats });
});

test('parseCategoriesYaml rejects every invalid form', () => {
  expect(parseCategoriesYaml('').ok).toBe(false);
  expect(parseCategoriesYaml('   \n  ').ok).toBe(false);
  expect(parseCategoriesYaml('- a\n- b\n').ok).toBe(false);             // array, not mapping
  expect(parseCategoriesYaml('just a string').ok).toBe(false);           // scalar
  expect(parseCategoriesYaml('{}').ok).toBe(false);                      // empty list
  expect(parseCategoriesYaml('a: one\na: two\n').ok).toBe(false);        // duplicate key
  expect(parseCategoriesYaml('"a": one\n"a": two\n').ok).toBe(false);    // duplicate quoted key
  expect(parseCategoriesYaml('"": empty name\n').ok).toBe(false);        // empty name
  expect(parseCategoriesYaml(`${'x'.repeat(51)}: too long\n`).ok).toBe(false); // name > 50
  expect(parseCategoriesYaml('bad/name: slash\n').ok).toBe(false);       // invalid char
  expect(parseCategoriesYaml('num: 123\n').ok).toBe(false);              // non-string desc
  expect(parseCategoriesYaml('empty: ""\n').ok).toBe(false);             // empty desc
  expect(parseCategoriesYaml(`ok: ${'d'.repeat(301)}\n`).ok).toBe(false);// desc > 300
  const tooMany = Array.from({ length: 101 }, (_, i) => `c${i}: desc ${i}`).join('\n');
  expect(parseCategoriesYaml(tooMany).ok).toBe(false);                   // > 100 categories
  expect(parseCategoriesYaml('a: [unclosed').ok).toBe(false);             // invalid YAML
  expect(parseCategoriesYaml('a: &bomb [lol, lol]\nb: [*bomb, *bomb]\n').ok).toBe(false); // alias bomb rejected before parse
  expect(parseCategoriesYaml('a: |\n  line1\n  line2\n').ok).toBe(false); // multi-line description rejected
  expect(parseCategoriesYaml('a: "hello\\nworld"\n').ok).toBe(false);     // newline control char rejected
  expect(parseCategoriesYaml('ai: AI & models\n').ok).toBe(true);         // plain ampersand with space is fine
});

test('impact preview counts only items the caller may see', async () => {
  const store = await db.open();
  const add = async (owner: string, key: string) => {
    const r = await ingest(store, {
      kind: 'note', source: `${owner}-src`, sourceKey: key, title: key, text: `note ${key}`,
      original: new TextEncoder().encode(`note ${key}`),
    }, { name: `${owner}-src`, owner, visibility: 'private', externalModels: false, acceptsResearch: false }, { maxOriginalBytes: 1e6 });
    await store.db.query(`update items set extra = jsonb_set(extra, '{enrich}', '{"categorize":{"category":"tea","list":[{"category":"tea","weight":0.5}]}}') where id=$1`, [r.id]);
  };
  await add('owner', 'mine');
  await add('other', 'theirs');   // another user's private item: the owner's admin does not see it
  const next = { coffee: 'Coffee' };
  expect(await previewCategoryImpact(store, adminPrincipal('owner'), next))
    .toMatchObject({ affected_items: 1, by_category: { tea: 1 } });
  expect(await previewCategoryImpact(store, adminPrincipal('other'), next))
    .toMatchObject({ affected_items: 1, by_category: { tea: 1 } });
  expect((await previewCategoryImpact(store, adminPrincipal('nobody'), next)).affected_items).toBe(0);
  await store.close();
});
