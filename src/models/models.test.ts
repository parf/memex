// Models tests (M17 acceptance that needs no bus).
import { test, expect, afterAll } from 'bun:test';
import type { Store } from '../storage/db';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from './budget';
import { mayCallModel, cut, checkChoice, checkSummary, checkVector, cleanSummary, firstSentence, splitSentences, bodySnippet, InvalidModelOutput } from './guard';
import { DEFAULT_LABELS, LABEL_ROUTE, TRIAGE, SUMMARIZE, id } from './instructions';

async function jobsFor(s: Store, n: number): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = await s.items.store({ kind: 'note', source: 'note', sourceKey: 'k' + i, contentHash: 'h' + i, title: 't', body: 'b',
      owner: 'o', visibility: 'private', trust: 'trusted', original: { bytes: new Uint8Array([i]), truncated: false } }, [{ step: 'enrich' }]);
    ids.push((await s.jobs.ofItem(r.id))[0].id);
  }
  return ids;
}

test('twenty jobs started together with money for five end with five reservations', async () => {
  const s = await db.open();
  const b = new Budget(s, () => 0.015, { enrich: 0.003 });
  const ids = await jobsFor(s, 20);
  const ok = await Promise.all(ids.map(j => b.reserve(j, null, 'enrich')));
  expect(ok.filter(Boolean).length).toBe(5);
  await s.close();
});

test('limit zero: nothing passes; settle records cost and frees the reservation', async () => {
  const s = await db.open();
  let limit = 0;
  const b = new Budget(s, () => limit, { triage: 0.002 });
  const [j] = await jobsFor(s, 1);
  expect(await b.reserve(j, null, 'triage')).toBe(false);
  limit = 1;
  expect(await b.reserve(j, null, 'triage')).toBe(true);
  expect((await b.state()).reserved_usd).toBe(0.002);
  await b.settle(j, 1, [{ purpose: 'triage', model: 'm', cost: 0.0015, messageId: 'abc' }]);
  const st = await b.state();
  expect(st.reserved_usd).toBe(0);
  expect(st.spent_today_usd).toBe(0.0015);
  expect((await s.usage.ofItem(1))[0]).toMatchObject({ purpose: 'triage', bus_message_id: 'abc' });
  await s.close();
});

test('orphaned reservations (job no longer running) are released', async () => {
  const s = await db.open();
  const b = new Budget(s, () => 1, { enrich: 0.5 });
  const [j] = await jobsFor(s, 1);
  await b.reserve(j, null, 'enrich');
  expect(await s.usage.settleOrphans()).toBe(1);
  expect((await b.state()).reserved_usd).toBe(0);
  await s.close();
});

test('the gate: trusted, not held, external models allowed', () => {
  expect(mayCallModel({ trust: 'trusted', held: false, extra: { ingest: { external_models: true } } }).ok).toBe(true);
  expect(mayCallModel({ trust: 'untrusted', held: false, extra: {} }).ok).toBe(false);
  expect(mayCallModel({ trust: 'trusted', held: true, extra: {} }).ok).toBe(false);
  const off = mayCallModel({ trust: 'trusted', held: false, extra: { ingest: { external_models: false } } });
  expect(off.ok).toBe(false);
});

test('outputs are checked; over-long input is cut and says so', () => {
  expect(cut('abcdef', 3)).toEqual({ text: 'abc', cut: true });
  expect(checkChoice('note', Object.keys(DEFAULT_LABELS.route), 'route')).toBe('note');
  expect(() => checkChoice('banana', Object.keys(DEFAULT_LABELS.route), 'route')).toThrow(InvalidModelOutput);
  for (const k of Object.keys(DEFAULT_LABELS.route)) expect(LABEL_ROUTE[k]).toBeDefined();
  expect(checkSummary('x {"title":"T","summary":"S.","tags":["A","b"]}')).toEqual({ title: 'T', summary: 'S.', tags: ['a', 'b'] });
  expect(() => checkSummary('{"title":"","summary":"x"}')).toThrow(InvalidModelOutput);
  expect(() => checkSummary('nope')).toThrow(InvalidModelOutput);
  expect(checkVector([0.1, 0.2], 2)).toEqual([0.1, 0.2]);
  expect(() => checkVector([0.1, 'x'])).toThrow(InvalidModelOutput);
  expect(id(TRIAGE)).toBe('triage@2');
  expect(id(SUMMARIZE)).toBe('summarize@3');
  expect(SUMMARIZE.text).toContain('first sentence');
  expect(SUMMARIZE.text).toContain("Lead with the item's MAIN POINT");
  expect(SUMMARIZE.text).toContain('Never lead with a side detail');
  expect(SUMMARIZE.text).toContain('Kestrel: Fast Go Toolkit');
  expect(SUMMARIZE.text).toContain('Single Go binary');
  expect(checkSummary('{"title":"Buy milk","summary":"","tags":["errand"]}')).toEqual({ title: 'Buy milk', summary: '', tags: ['errand'] });
});

test('M32 summary guard: drops title copies, keeps substantive rest, enforces front-loaded first sentence, Unicode-safe', () => {
  // Exact / near copy -> empty
  expect(cleanSummary('Q3 Hosting Invoice', 'This email is about the Q3 hosting invoice.')).toBe('');
  expect(cleanSummary('SQLite WAL Mode Notes', 'Notes on SQLite WAL mode.')).toBe('');
  // Title-copy first sentence + substantive second sentence -> drops first sentence, keeps second
  expect(cleanSummary(
    'Q3 Hosting Invoice',
    'This email is about the Q3 hosting invoice. $412 is due Oct 15 via auto-pay, up 18% from Q2.',
  )).toBe('$412 is due Oct 15 via auto-pay, up 18% from Q2.');
  // Title-copy first sentence + non-substantive second sentence -> empty (front-loaded rule)
  expect(cleanSummary('Q3 Hosting Invoice', 'Q3 Hosting Invoice. See attached.')).toBe('');
  // Substantive front-loaded summary stays untouched
  const good = '$412 due Oct 15 via auto-pay; up 18% from Q2 after adding the second Postgres node.';
  expect(cleanSummary('Q3 Hosting Invoice', good)).toBe(good);
  expect(firstSentence(good)).toBe(good);
  expect(firstSentence('Cuts fsync latency 4x. Checkpoint periodically with PRAGMA wal_checkpoint.')).toBe('Cuts fsync latency 4x.');
  // Non-English (Cyrillic) title copy dropped; substantive Cyrillic summary kept
  expect(cleanSummary('Заметки по резервному копированию', 'Заметки по резервному копированию.')).toBe('');
  expect(cleanSummary('Заметки по резервному копированию', 'Ежедневный дамп занимает 12 минут и хранится 14 дней в S3.')).toBe('Ежедневный дамп занимает 12 минут и хранится 14 дней в S3.');
  // bodySnippet strips leading title heading and avoids duplicating title
  expect(bodySnippet('# Tea Guide\n\nSteep sencha at 70C for 60 seconds.', 'Tea Guide')).toBe('Steep sencha at 70C for 60 seconds.');
  expect(bodySnippet('Buy milk', 'Buy milk')).toBe('');
});

test('M32 sentence splitter: Intl.Segmenter handles abbreviations, decimals, versions, parens, and CJK', () => {
  expect(firstSentence('Meeting moved to (Nov. 12) at 3pm. Bring slides.')).toBe('Meeting moved to (Nov. 12) at 3pm.');
  expect(firstSentence('Use a fast DB, e.g. SQLite or Postgres. Details follow.')).toBe('Use a fast DB, e.g. SQLite or Postgres.');
  expect(firstSentence('U.S. exports rose 3.5% in Q3. Imports stayed flat.')).toBe('U.S. exports rose 3.5% in Q3.');
  expect(firstSentence('Dr. Smith released v1.2.3 today. It fixes the crash.')).toBe('Dr. Smith released v1.2.3 today.');
  expect(splitSentences('日本語の最初の文です。次の文が続きます。', 'ja')).toEqual(['日本語の最初の文です。', '次の文が続きます。']);
  // Guard must not cut mid-sentence on an abbreviation when dropping a title-copy first sentence
  expect(cleanSummary(
    'Release Notes',
    'Release Notes. Dr. Smith shipped v1.2.3 on (Nov. 12) with 3.5% lower memory.',
  )).toBe('Dr. Smith shipped v1.2.3 on (Nov. 12) with 3.5% lower memory.');
});
