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
  expect(typeof loaded[0].read_at).toBe('string');
  expect(loaded[0].passages).toEqual(['passage 1', 'passage 2']);
  expect(loaded[0].item_id).toBeNull();
  expect(loaded[1].n).toBe(2);
  expect(loaded[1].item_id).toBe(req.id);
  expect(loaded[2].n).toBe(3);

  const byReport = await s.references.ofReport(report.id);
  expect(byReport).toEqual(loaded);
  expect(await s.references.ofReport(999999)).toEqual([]);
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

test('backfill extracts citations from report extra and deletes old reference pages', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-bf', { researchMarker: true }));
  const report = await s.items.store({
    ...item('ref-rpt-bf', { kind: 'report' as any, source: 'research' }),
    extra: { citations: [
      { url: 'https://example.org/bf1', title: 'BF1', read_at: '2026-12-01T00:00:00Z', passages: ['p1', 'p2'] },
      { url: 'https://example.org/bf2', title: 'BF2', read_at: null, passages: [] },
    ] },
  });
  await s.db.query(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','backfill','standard','done',$2,now(),now())`, [req.id, report.id]);
  const runId = Number((await s.db.query<{ id: number }>(`select id from research_runs where item_id=$1`, [req.id])).rows[0].id);

  // create an old reference page item (the kind M42 part 2 replaces)
  await s.items.store({ ...item('ref-page-old', { kind: 'page' as any, source: 'research' }), url: 'https://example.org/bf1' });

  // dry run
  const dry = await s.references.backfillDry();
  expect(dry.runs).toBe(1);
  expect(dry.refs).toBe(2);
  expect(dry.pages).toBe(1);
  expect(dry.kept).toBe(0);
  expect(await s.references.ofRun(runId)).toHaveLength(0);

  // real run
  const result = await s.references.backfill();
  expect(result.runs).toBe(1);
  expect(result.refs).toBe(2);
  expect(result.pages).toBe(1);
  expect(result.kept).toBe(0);

  const refs = await s.references.ofRun(runId);
  expect(refs).toHaveLength(2);
  expect(refs[0].url).toBe('https://example.org/bf1');
  expect(refs[0].passages).toEqual(['p1', 'p2']);
  expect(refs[1].url).toBe('https://example.org/bf2');

  // old page item is gone
  const pages = (await s.db.query(`select id from items where kind='page' and source='research'`)).rows;
  expect(pages).toHaveLength(0);

  // idempotent: second run finds nothing
  const result2 = await s.references.backfill();
  expect(result2.runs).toBe(0);
  expect(result2.refs).toBe(0);
  expect(result2.pages).toBe(0);
  expect(result2.kept).toBe(0);

  await s.close();
});

test('backfill extracts passages from old memex:item/N page items', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-pass', { researchMarker: true }));
  const pageItem = await s.items.store({
    ...item('ref-page-pass', { kind: 'page' as any, source: 'research' }),
    body: 'The quick brown fox jumps over the lazy dog. Machine learning models are trained on large datasets. Neural networks have many layers for deep learning.',
    url: 'https://example.org/page-pass',
  });
  const report = await s.items.store({
    ...item('ref-rpt-pass', { kind: 'report' as any, source: 'research' }),
    body: 'According to the source, machine learning models are trained on large datasets [1]. Neural networks enable deep learning [1].',
    extra: { citations: [
      { url: `memex:item/${pageItem.id}`, title: 'Page', read_at: null, passages: [] },
    ] },
  });
  await s.db.query(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','pass-test','standard','done',$2,now(),now())`, [req.id, report.id]);
  const runId = Number((await s.db.query<{ id: number }>(`select id from research_runs where item_id=$1`, [req.id])).rows[0].id);

  await s.references.backfill();

  const refs = await s.references.ofRun(runId);
  expect(refs).toHaveLength(1);
  expect(refs[0].passages.length).toBeGreaterThan(0);
  expect(refs[0].passages.some(p => p.includes('machine learning') || p.includes('Machine learning'))).toBe(true);

  await s.close();
});

test('backfill keeps person-touched research pages and counts them', async () => {
  const s = await db.open();
  const req = await s.items.store(item('ref-req-kept', { researchMarker: true }));
  const report = await s.items.store({
    ...item('ref-rpt-kept', { kind: 'report' as any, source: 'research' }),
    extra: { citations: [] },
  });
  await s.db.query(
    `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, created_at, finished_at)
     values($1,'owner','auto','kept-test','standard','done',$2,now(),now())`, [req.id, report.id]);

  // starred page: should NOT be purged
  const starred = await s.items.store({ ...item('ref-page-starred', { kind: 'page' as any, source: 'research' }), url: 'https://example.org/starred' });
  await s.items.setUserState('owner', starred.id, { starred: true });

  // untouched page: should be purged
  await s.items.store({ ...item('ref-page-untouched', { kind: 'page' as any, source: 'research' }), url: 'https://example.org/untouched' });

  // voted page: should NOT be purged
  const voted = await s.items.store({ ...item('ref-page-voted', { kind: 'page' as any, source: 'research' }), url: 'https://example.org/voted' });
  await s.votes.set('owner', voted.id, 'up');

  // person-tagged page: should NOT be purged
  const tagged = await s.items.store({ ...item('ref-page-tagged', { kind: 'page' as any, source: 'research' }), url: 'https://example.org/tagged' });
  await s.items.mergeExtra(tagged.id, { enrich: { summarize: { tags: ['kept'], by_person: 'owner' } } });

  // person-categorised page: should NOT be purged
  const categorised = await s.items.store({ ...item('ref-page-cat', { kind: 'page' as any, source: 'research' }), url: 'https://example.org/categorised' });
  await s.items.mergeExtra(categorised.id, { enrich: { categorize: { category: 'docs', list: [{ category: 'docs' }], by_person: 'owner' } } });

  const dry = await s.references.backfillDry();
  expect(dry.pages).toBe(1);
  expect(dry.kept).toBe(4);

  const result = await s.references.backfill();
  expect(result.pages).toBe(1);
  expect(result.kept).toBe(4);

  // starred, voted, tagged and categorised pages survive
  expect(await s.items.internal(starred.id)).not.toBeNull();
  expect(await s.items.internal(voted.id)).not.toBeNull();
  expect(await s.items.internal(tagged.id)).not.toBeNull();
  expect(await s.items.internal(categorised.id)).not.toBeNull();

  // untouched page is gone
  const remaining = (await s.db.query(`select id from items where kind='page' and source='research'`)).rows;
  expect(remaining).toHaveLength(4);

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
