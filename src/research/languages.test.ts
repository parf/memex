import { test, expect } from 'bun:test';
import { runResearch, type ResearchDoors, type ResearchPayload, type FetchedPage } from './work';
import { RESEARCH, RESEARCH_LINK } from '../models/instructions';

function fakeDoors(text = 'report body'): ResearchDoors & { calls: { system: string; user: string }[] } {
  const calls: { system: string; user: string }[] = [];
  return {
    calls,
    async decide() { throw new Error('no decide in this test'); },
    async chat(_model: string, system: string, user: string) {
      calls.push({ system, user });
      return { text, citations: [], cost: 0.001, model: 'test', messageId: 'm1' };
    },
    async fetch(url: string) {
      return {
        page: { url, final_url: url, status: 200, title: 'Test', text: 'page content', fetched_at: null, etag: null, last_modified: null, content_type: 'text/html' } as FetchedPage,
        messageId: 'f1',
      };
    },
  };
}

function payload(overrides: Partial<ResearchPayload> = {}): ResearchPayload {
  return {
    run: 1, subject: 'widgets', body: '', mode: 'topic', links: [], have: [], known: [],
    caps: { refs: 5, chars: 50000 }, searchModel: 'test', textModel: 'test',
    instruction: RESEARCH, linkInstruction: RESEARCH_LINK,
    ...overrides,
  };
}

test('topic search prompt carries language header with user languages', async () => {
  const d = fakeDoors();
  await runResearch(d, payload({ languages: ['ru', 'en'] }));
  expect(d.calls.length).toBeGreaterThanOrEqual(1);
  const user = d.calls[0].user;
  expect(user).toContain('Report language: ru');
  expect(user).toContain("Reader's languages: ru, en");
  expect(user).toContain('Request: widgets');
});

test('topic search prompt defaults to en when languages absent', async () => {
  const d = fakeDoors();
  await runResearch(d, payload());
  const user = d.calls[0].user;
  expect(user).toContain('Report language: en');
  expect(user).toContain("Reader's languages: en");
});

test('topic search prompt defaults to en when languages empty', async () => {
  const d = fakeDoors();
  await runResearch(d, payload({ languages: [] }));
  const user = d.calls[0].user;
  expect(user).toContain('Report language: en');
  expect(user).toContain("Reader's languages: en");
});

test('link mode writeReport prompt carries language header', async () => {
  const d = fakeDoors();
  await runResearch(d, payload({
    mode: 'link',
    have: [{ url: 'https://example.org/article', item_id: 1, title: 'Test Article', text: 'This is a substantial page with enough content to pass the thin-page check and be used as a reference in the research report.' }],
    languages: ['de', 'en'],
  }));
  // The writer call should have the language header
  const writerCall = d.calls.find(c => c.user.includes('References:'));
  expect(writerCall).toBeDefined();
  expect(writerCall!.user).toContain('Report language: de');
  expect(writerCall!.user).toContain("Reader's languages: de, en");
});

test('research instruction version is 3', () => {
  expect(RESEARCH.version).toBe(3);
  expect(RESEARCH.text).toContain('Report language');
});

test('research-link instruction version is 2', () => {
  expect(RESEARCH_LINK.version).toBe(2);
  expect(RESEARCH_LINK.text).toContain('Report language');
});
