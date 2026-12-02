// Models tests (M17 acceptance that needs no bus).
import { test, expect } from 'bun:test';
import { Store } from '../storage/db';
import { Budget } from './budget';
import { mayCallModel, cut, checkChoice, checkSummary, checkVector, InvalidModelOutput } from './guard';
import { DEFAULT_LABELS, LABEL_ROUTE, TRIAGE, id } from './instructions';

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
  const s = await Store.open(':memory:');
  const b = new Budget(s, () => 0.015, { enrich: 0.003 });
  const ids = await jobsFor(s, 20);
  const ok = await Promise.all(ids.map(j => b.reserve(j, null, 'enrich')));
  expect(ok.filter(Boolean).length).toBe(5);
  await s.close();
});

test('limit zero: nothing passes; settle records cost and frees the reservation', async () => {
  const s = await Store.open(':memory:');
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
  const s = await Store.open(':memory:');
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
});
