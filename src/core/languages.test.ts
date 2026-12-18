import { test, expect } from 'bun:test';
import { validateLanguages, pickLanguage, effectiveLanguages, isLanguageCode, languageOwner } from './languages';

// ---- validateLanguages ----

test('valid codes pass through lowercased and deduplicated', () => {
  const r = validateLanguages(['EN', 'ru', 'De']);
  expect(r).toEqual({ ok: true, codes: ['en', 'ru', 'de'] });
});

test('empty array is valid (means default to en)', () => {
  expect(validateLanguages([])).toEqual({ ok: true, codes: [] });
});

test('rejects more than 3 codes', () => {
  const r = validateLanguages(['en', 'ru', 'de', 'fr']);
  expect(r).toMatchObject({ ok: false });
  expect((r as any).reason).toContain('at most 3');
});

test('rejects unknown code', () => {
  const r = validateLanguages(['en', 'zz']);
  expect(r).toMatchObject({ ok: false });
  expect((r as any).reason).toContain('unknown language code');
});

test('rejects non-string element', () => {
  const r = validateLanguages(['en', 42 as any]);
  expect(r).toMatchObject({ ok: false });
  expect((r as any).reason).toContain('must be a string');
});

test('deduplicates (case-insensitive)', () => {
  const r = validateLanguages(['en', 'EN']);
  expect(r).toEqual({ ok: true, codes: ['en'] });
});

// ---- effectiveLanguages ----

test('empty list defaults to ["en"]', () => {
  expect(effectiveLanguages([])).toEqual(['en']);
});

test('non-empty list stays as is', () => {
  expect(effectiveLanguages(['ru', 'en'])).toEqual(['ru', 'en']);
});

// ---- pickLanguage ----

test('source in the list → keep it', () => {
  expect(pickLanguage(['en', 'ru'], 'ru')).toBe('ru');
});

test('source not in the list → preferred', () => {
  expect(pickLanguage(['en', 'ru'], 'de')).toBe('en');
});

test('empty list defaults to en, source en stays', () => {
  expect(pickLanguage([], 'en')).toBe('en');
});

test('empty list defaults to en, source ru → en', () => {
  expect(pickLanguage([], 'ru')).toBe('en');
});

test('null source → preferred', () => {
  expect(pickLanguage(['ru', 'en'], null)).toBe('ru');
});

test('undefined source → preferred', () => {
  expect(pickLanguage(['ru'], undefined)).toBe('ru');
});

test('case-insensitive source match', () => {
  expect(pickLanguage(['en', 'ru'], 'RU')).toBe('ru');
});

// ---- isLanguageCode ----

test('recognises real ISO 639-1 codes', () => {
  expect(isLanguageCode('en')).toBe(true);
  expect(isLanguageCode('ru')).toBe(true);
  expect(isLanguageCode('zh')).toBe(true);
});

test('rejects fake codes', () => {
  expect(isLanguageCode('zz')).toBe(false);
  expect(isLanguageCode('eng')).toBe(false);
  expect(isLanguageCode('')).toBe(false);
});

// ---- languageOwner ----

test('languageOwner: admin role maps to owner', async () => {
  const store = { access: { principal: async (n: string) => n === 'web-admin' ? { role: 'admin' } : null } };
  expect(await languageOwner(store, 'web-admin', 'parf')).toBe('parf');
  expect(await languageOwner(store, 'admin', 'parf')).toBe('parf');
});

test('languageOwner: client role keeps its own name', async () => {
  const store = { access: { principal: async () => ({ role: 'client' }) } };
  expect(await languageOwner(store, 'claude-code', 'parf')).toBe('claude-code');
});

test('languageOwner: agent (#) maps to owner', async () => {
  const store = { access: { principal: async () => ({ role: 'agent' }) } };
  expect(await languageOwner(store, '#memex/research', 'parf')).toBe('parf');
});

test('languageOwner: null/undefined maps to owner', async () => {
  const store = { access: { principal: async () => null } };
  expect(await languageOwner(store, null, 'parf')).toBe('parf');
  expect(await languageOwner(store, undefined, 'parf')).toBe('parf');
});

test('languageOwner: unknown principal (no row) maps to owner', async () => {
  const store = { access: { principal: async () => null } };
  expect(await languageOwner(store, 'unknown-person', 'parf')).toBe('parf');
});
