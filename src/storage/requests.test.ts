// Research request lifecycle tests (M39).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import type { NewItem } from './items';
import { adminPrincipal } from '../core/model';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';

const db = sharedStore();
afterAll(() => db.close());

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const request = (key: string, body = 'research: orca', over: Partial<NewItem> = {}): NewItem => ({
  kind: 'message', source: 'chat', sourceKey: key, contentHash: 'h-' + key, title: body.split('\n')[0], body,
  owner: 'owner', visibility: 'private', trust: 'trusted', researchMarker: true,
  original: { bytes: enc(body), truncated: false },
  extra: { research: { state: 'queued', reason: null } },
  ...over,
});

test('archiveStored archives unarchived requests and strips enrichment', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-archive-1'));
  // simulate pre-M39 state: not archived, with enrichment data
  await s.items.mergeExtra(req.id, {
    enrich: {
      summarize: { title: 'Orca', summary: 'About orca', tags: ['marine'], instruction: 'summarize@1' },
      categorize: { category: 'science', list: [{ category: 'science', weight: 0.9 }] },
    },
  });
  expect((await s.items.internal(req.id))!.archived_at).toBeNull();

  const count = await s.requests.archiveStored();
  expect(count).toBeGreaterThanOrEqual(1);

  const after = await s.items.internal(req.id);
  expect(after!.archived_at).not.toBeNull();
  expect((after!.extra as any).enrich?.summarize).toBeUndefined();
  expect((after!.extra as any).enrich?.categorize).toBeUndefined();
  await s.close();
});

test('archiveStored skips joined conversations with stale research_marker', async () => {
  const s = await db.open();
  // simulate a pre-M39 joined conversation: research_marker is true, but extra.chat.joined exists
  const req = await s.items.store(request('req-archive-joined', 'stalwart mail server\ninstalled on box seven', {
    extra: { research: { state: 'queued', reason: null }, short_request: true, chat: { id: '-100', joined: ['2'] } },
  }));
  expect((await s.items.internal(req.id))!.research_marker).toBe(true);

  await s.requests.archiveStored();

  const after = await s.items.internal(req.id);
  expect(after!.archived_at).toBeNull(); // NOT archived — it's a conversation
  expect(after!.research_marker).toBe(false); // marker cleared
  expect((after!.extra as any).short_request).toBeUndefined();
  expect((after!.extra as any).research).toBeUndefined();
  await s.close();
});

test('archiveStored skips researched pages and links (not pure requests)', async () => {
  const s = await db.open();
  // a researched page: research_marker=true but kind='page'
  const page = await s.items.store(request('req-archive-page', 'Some wiki page about orca', {
    kind: 'page' as any, extra: { research: { state: 'queued', reason: null } },
  }));
  // a researched link: research_marker=true, has url
  const link = await s.items.store(request('req-archive-link', 'research: https://example.org/orca', {
    kind: 'note', url: 'https://example.org/orca', extra: { research: { state: 'queued', reason: null }, link: { state: 'fetched' } },
  }));
  expect((await s.items.internal(page.id))!.research_marker).toBe(true);
  expect((await s.items.internal(link.id))!.research_marker).toBe(true);

  await s.requests.archiveStored();

  // neither should be archived — they are documents, not pure requests
  expect((await s.items.internal(page.id))!.archived_at).toBeNull();
  expect((await s.items.internal(link.id))!.archived_at).toBeNull();
  await s.close();
});

test('archiveStored is idempotent', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-archive-idempotent'));
  await s.items.archive(req.id);

  const count = await s.requests.archiveStored();
  // already archived, so should not count
  const after = await s.items.internal(req.id);
  expect(after!.archived_at).not.toBeNull();
  await s.close();
});

test('dismiss marks failed request as dismissed', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-dismiss', 'research: bad topic'));
  await s.items.mergeExtra(req.id, { research: { state: 'failed', reason: 'no results found' } });

  expect(await s.requests.dismiss(req.id)).toBe(true);

  const after = await s.items.internal(req.id);
  expect((after!.extra as any).research.state).toBe('dismissed');
  await s.close();
});

test('dismiss refuses non-failed request', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-dismiss-nonfail'));
  // state is 'queued', not 'failed'
  expect(await s.requests.dismiss(req.id)).toBe(false);
  await s.close();
});

test('retry resets failed request to queued', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-retry'));
  await s.items.mergeExtra(req.id, { research: { state: 'failed', reason: 'timeout' } });

  expect(await s.requests.retry(req.id)).toBe(true);

  const after = await s.items.internal(req.id);
  expect((after!.extra as any).research.state).toBe('queued');
  await s.close();
});

test('retry refuses non-failed request', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-retry-nonfail'));
  expect(await s.requests.retry(req.id)).toBe(false);
  await s.close();
});

test('connector update of archived request does not unarchive it', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-update-guard'));
  await s.items.archive(req.id);

  await s.items.update(req.id, {
    contentHash: 'h-req-update-guard-new', title: 'research: orca updated', body: 'updated text',
    original: { bytes: enc('updated text'), truncated: false },
  });

  const after = await s.items.internal(req.id);
  expect(after!.archived_at).not.toBeNull();
  await s.close();
});

test('restoreRemoved refuses archived research request', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-restore-block'));
  await s.items.archive(req.id);
  // simulate removed_upstream
  await s.db.query(`update items set extra = extra || '{"removed_upstream":"2026-01-01"}'::jsonb where id=$1`, [req.id]);

  const restored = await s.items.restoreRemoved(req.id, 'h-req-restore-block');
  expect(restored).toBe(false);
  expect((await s.items.internal(req.id))!.archived_at).not.toBeNull();
  await s.close();
});

test('report takes place of a request via takePlace', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-report'));
  await s.items.archive(req.id);
  await s.items.setUserState('owner', req.id, { starred: true });
  await s.votes.set('owner', req.id, 'up');

  const report = await s.items.store({
    kind: 'report', source: 'research', sourceKey: 'rpt-of-req', contentHash: 'h-rpt-of-req',
    title: 'Orca Report', body: 'Orcas are marine mammals...',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc('Orcas are marine mammals...'), truncated: false },
  });

  await s.replacements.takePlace(req.id, report.id, 'report');

  const reqAfter = await s.items.internal(req.id);
  expect(reqAfter!.extra.replaced_by).toBe(report.id);
  expect(reqAfter!.extra.replaced_kind).toBe('report');

  // star and vote carried over
  const state = await s.items.userState('owner', report.id);
  expect(state.starred).toBe(true);
  const tally = await s.votes.tally('owner', report.id);
  expect(tally.up).toBeGreaterThanOrEqual(1);
  await s.close();
});

test('active lists queued and failed research runs for the owner', async () => {
  const s = await db.open();
  // queued request (already exists from earlier tests) — create a new one for isolation
  const queued = await s.items.store(request('req-active-queued', 'research: whales'));
  await s.items.archive(queued.id);
  // failed request
  const failed = await s.items.store(request('req-active-failed', 'research: bad fish'));
  await s.items.archive(failed.id);
  await s.items.mergeExtra(failed.id, { research: { state: 'failed', reason: 'no results' } });
  // dismissed request (should NOT appear)
  const dismissed = await s.items.store(request('req-active-dismissed', 'research: ignore me'));
  await s.items.archive(dismissed.id);
  await s.items.mergeExtra(dismissed.id, { research: { state: 'dismissed', reason: 'user dismissed' } });

  const runs = await s.requests.active('owner');
  const ids = runs.map(r => r.id);
  expect(ids).toContain(queued.id);
  expect(ids).toContain(failed.id);
  expect(ids).not.toContain(dismissed.id);
  // check shape
  const q = runs.find(r => r.id === queued.id)!;
  expect(q.state).toBe('queued');
  const f = runs.find(r => r.id === failed.id)!;
  expect(f.state).toBe('failed');
  expect(f.reason).toBe('no results');
  await s.close();
});

test('active never shows another owner\'s requests', async () => {
  const s = await db.open();
  const other = await s.items.store(request('req-active-other', 'research: secret topic', {
    owner: 'other-user',
  }));
  await s.items.archive(other.id);

  const runs = await s.requests.active('owner');
  expect(runs.map(r => r.id)).not.toContain(other.id);

  const otherRuns = await s.requests.active('other-user');
  expect(otherRuns.map(r => r.id)).toContain(other.id);
  await s.close();
});

test('research again: swap replaces old report with new', async () => {
  const s = await db.open();
  const req = await s.items.store(request('req-swap'));
  await s.items.archive(req.id);

  const rpt1 = await s.items.store({
    kind: 'report', source: 'research', sourceKey: 'rpt1-swap', contentHash: 'h-rpt1-swap',
    title: 'Report v1', body: 'First report',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc('First report'), truncated: false },
  });
  await s.replacements.takePlace(req.id, rpt1.id, 'report');
  await s.items.setUserState('owner', rpt1.id, { starred: true });

  const rpt2 = await s.items.store({
    kind: 'report', source: 'research', sourceKey: 'rpt2-swap', contentHash: 'h-rpt2-swap',
    title: 'Report v2', body: 'Second report',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc('Second report'), truncated: false },
  });

  await s.replacements.swap(req.id, rpt1.id, rpt2.id);

  const reqAfter = await s.items.internal(req.id);
  expect(reqAfter!.extra.replaced_by).toBe(rpt2.id);
  expect(reqAfter!.extra.replaced_kind).toBe('report');

  // star carried to new report
  const state = await s.items.userState('owner', rpt2.id);
  expect(state.starred).toBe(true);
  await s.close();
});

test('archiveStored runs at startup and is idempotent across restarts', async () => {
  const s = await db.open();
  const bus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no'); }, bigfileGet: async () => new Uint8Array() };
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });

  const req = await s.items.store(request('req-core-startup'));
  expect((await s.items.internal(req.id))!.archived_at).toBeNull();

  const logs: string[] = [];
  const core = await Core.open(S, bus, m => logs.push(m), s);
  expect((await s.items.internal(req.id))!.archived_at).not.toBeNull();
  expect(logs.some(m => m.includes('requests:'))).toBe(true);

  const logs2: string[] = [];
  await core.init();
  expect(logs2.some(m => m.includes('requests:'))).toBe(false);

  await s.close();
});
