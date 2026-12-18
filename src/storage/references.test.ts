// Research references storage tests (M42 part 2).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import type { NewItem } from './items';

const db = sharedStore();
afterAll(() => db.close());

const enc = (s: string) => new TextEncoder().encode(s);
const item = (key: string, over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: key, contentHash: 'h-' + key,
  title: 'ref test ' + key, body: 'body of ' + key,
  owner: 'owner', visibility: 'private', trust: 'trusted',
  original: { bytes: enc(key), truncated: false },
  ...over,
});

test('save and ofRun: stores and retrieves references in order', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-1', { researchMarker: true }));
  const report = await s.items.store(item('ref-rpt-1', { kind: 'report' as any, source: 'research' }));
  await s.db.query(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','test','standard','done',$2,now(),now()) returning id`, [req.id, report.id]);
  const runId = Number((await s.db.query<{ id: number }>(`select id from research_runs where item_id=$1`, [req.id])).rows[0].id);

  const refs = [
    { n: 1, url: 'https://example.org/a', title: 'Source A', read_at: '2026-12-01T00:00:00Z', passages: ['passage 1', 'passage 2'], item_id: null },
    { n: 2, url: 'https://example.org/b', title: 'Source B', read_at: null, passages: [], item_id: req.id },
    { n: 3, url: 'https://example.org/c', title: 'Source C', read_at: '2026-12-02T00:00:00Z', passages: ['only one'], item_id: null },
  ];

  await s.references.save(runId, report.id, refs);
  const loaded = await s.references.ofRun(runId);

  expect(loaded).toHaveLength(3);
  expect(loaded[0].n).toBe(1);
  expect(loaded[0].url).toBe('https://example.org/a');
  expect(loaded[0].title).toBe('Source A');
  expect(loaded[0].passages).toEqual(['passage 1', 'passage 2']);
  expect(loaded[0].item_id).toBeNull();
  expect(loaded[1].n).toBe(2);
  expect(loaded[1].item_id).toBe(req.id);
  expect(loaded[2].n).toBe(3);
  await s.close();
});

test('save twice replaces refs, no stale rows', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-2', { researchMarker: true }));
  const report = await s.items.store(item('ref-rpt-2', { kind: 'report' as any, source: 'research' }));
  await s.db.query(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','test2','standard','done',$2,now(),now())`, [req.id, report.id]);
  const runId = Number((await s.db.query<{ id: number }>(`select id from research_runs where item_id=$1`, [req.id])).rows[0].id);

  await s.references.save(runId, report.id, [
    { n: 1, url: 'https://example.org/old1', title: 'Old 1', read_at: null, passages: [], item_id: null },
    { n: 2, url: 'https://example.org/old2', title: 'Old 2', read_at: null, passages: [], item_id: null },
    { n: 3, url: 'https://example.org/old3', title: 'Old 3', read_at: null, passages: [], item_id: null },
  ]);

  await s.references.save(runId, report.id, [
    { n: 1, url: 'https://example.org/new1', title: 'New 1', read_at: null, passages: ['fresh'], item_id: null },
  ]);

  const loaded = await s.references.ofRun(runId);
  expect(loaded).toHaveLength(1);
  expect(loaded[0].url).toBe('https://example.org/new1');
  expect(loaded[0].title).toBe('New 1');
  expect(loaded[0].passages).toEqual(['fresh']);
  await s.close();
});

test('ofRun returns empty for unknown run', async () => {
  const s = await db.open();
  const loaded = await s.references.ofRun(999999);
  expect(loaded).toEqual([]);
  await s.close();
});

test('cascade: deleting a run removes its references', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-3', { researchMarker: true }));
  const report = await s.items.store(item('ref-rpt-3', { kind: 'report' as any, source: 'research' }));
  const r = await s.db.query<{ id: number }>(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','test3','standard','done',$2,now(),now()) returning id`, [req.id, report.id]);
  const runId = Number(r.rows[0].id);

  await s.references.save(runId, report.id, [
    { n: 1, url: 'https://example.org/x', title: 'X', read_at: null, passages: [], item_id: null },
  ]);
  expect(await s.references.ofRun(runId)).toHaveLength(1);

  await s.db.query(`delete from research_runs where id=$1`, [runId]);
  expect(await s.references.ofRun(runId)).toHaveLength(0);
  await s.close();
});

test('item_id set null on item delete', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-4', { researchMarker: true }));
  const linked = await s.items.store(item('ref-linked-4'));
  const report = await s.items.store(item('ref-rpt-4', { kind: 'report' as any, source: 'research' }));
  const r = await s.db.query<{ id: number }>(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','test4','standard','done',$2,now(),now()) returning id`, [req.id, report.id]);
  const runId = Number(r.rows[0].id);

  await s.references.save(runId, report.id, [
    { n: 1, url: 'https://example.org/y', title: 'Y', read_at: null, passages: [], item_id: linked.id },
  ]);
  expect((await s.references.ofRun(runId))[0].item_id).toBe(linked.id);

  await s.items.purge(linked.id);
  const after = await s.references.ofRun(runId);
  expect(after).toHaveLength(1);
  expect(after[0].item_id).toBeNull();
  await s.close();
});
