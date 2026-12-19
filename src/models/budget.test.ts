// The daily limit's refusal in numbers (parf, 2026-12-18): one text for every surface, with the way out.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget, limitText, money, LIMIT_WORDS } from './budget';
import { isOwnReply } from '../bus/replies';

const db = sharedStore();
afterAll(() => db.close());

test('money and the refusal text: spent, held by running work, this run, the limit, and the way out', () => {
  expect(money(0.29)).toBe('$0.29');
  expect(money(10)).toBe('$10.00');
  expect(money(0)).toBe('$0.00');
  expect(money(0.0042)).toBe('$0.0042');
  expect(limitText({ spent: 0.29, held: 0, limit: 10, amount: 9.8 }))
    .toBe('Daily limit: spent $0.29 + this run up to $9.80 would pass $10.00. Raise the limit in Settings or retry tomorrow.');
  // open reservations count against the limit like spending: said, so the sum adds up
  expect(limitText({ spent: 0.29, held: 4, limit: 5, amount: 1 }, 'this rewrite'))
    .toBe('Daily limit: spent $0.29 + $4.00 held by running work + this rewrite up to $1.00 would pass $5.00. Raise the limit in Settings or retry tomorrow.');
  expect(limitText({ spent: 5, held: 0, limit: 5 }))
    .toBe('Daily limit: spent $5.00 of $5.00, nothing is left today. Raise the limit in Settings or retry tomorrow.');
  expect(limitText({ spent: 0, held: 0, limit: 0, amount: 1 })).toBe('Daily limit is $0: paid AI and data requests are stopped. Raise the limit in Settings.');
  // memex knows its own chat reply by its first words
  for (const t of [limitText({ spent: 1, held: 0, limit: 1, amount: 1 }), limitText({ spent: 0, held: 0, limit: 0 })]) {
    expect(t.startsWith(LIMIT_WORDS)).toBe(true);
    expect(isOwnReply(t)).toBe(true);
  }
});

test('Budget: refusal, wouldPass and used read today\'s spending and open reservations', async () => {
  const s = await db.open();
  let limit = 1;
  const b = new Budget(s, () => limit);
  await s.usage.record({ purpose: 'enrich', model: 'm', cost: 0.29 });
  expect(await b.wouldPass(0.5)).toBeNull();
  expect(await b.used()).toBeNull();
  const rid = await b.reserveCommand('chat-item', 0.5);
  expect(rid).toBeGreaterThan(0);
  expect(await b.wouldPass(0.5, 'this rewrite'))
    .toBe('Daily limit: spent $0.29 + $0.50 held by running work + this rewrite up to $0.50 would pass $1.00. Raise the limit in Settings or retry tomorrow.');
  expect(await b.reserveCommand('chat-item', 0.5)).toBe(false);
  expect(await b.refusal(0.5, 'this answer')).toContain('+ this answer up to $0.50 would pass $1.00.');
  limit = 0.79;
  expect(await b.used()).toBe('Daily limit: spent $0.29 + $0.50 held by running work of $0.79, nothing is left today. Raise the limit in Settings or retry tomorrow.');
  limit = 10;                                                     // raised: the same request fits now
  expect(await b.wouldPass(0.5)).toBeNull();
  expect(await b.reserveCommand('chat-item', 0.5)).toBeGreaterThan(0);
  await s.close();
});
