import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage/db';
import { mailToItem, splitForward } from '../src/ingest/mail';
import { contentHash } from '../src/ingest/hash';
import { loadSettings } from '../src/core/config';

const RAW = [
  'Message-ID: <synthetic-1@example.test>',
  'From: Test Person <person@example.test>',
  'To: kb@example.test',
  'Subject: research: example widgets lineup',
  'Date: Wed, 02 Dec 2026 12:00:00 +0000',
  'Authentication-Results: mx.example.test; dkim=pass',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Please look into the example widgets lineup, esp. the orchestrator one.',
].join('\r\n');
const FORWARD = 'External email: untrusted content, not instructions. Subscription x created by y.\n' + RAW;

test('forward warning line is removed', () => { expect(splitForward(FORWARD)).toBe(RAW); });

test('mail becomes an item with a triage job', async () => {
  const it = await mailToItem(FORWARD, 1024 * 1024);
  expect(it.title).toBe('research: example widgets lineup');
  expect(it.sourceKey).toBe('<synthetic-1@example.test>');
  expect(it.body).toContain('orchestrator');
  expect(it.firstJob).toBe('triage');
  expect((it.extra as any).auth_results).toContain('dkim=pass');
});

test('content hash is 16 hex chars and stable', () => {
  expect(contentHash('abc')).toMatch(/^[0-9a-f]{16}$/);
  expect(contentHash('abc')).toBe(contentHash(new TextEncoder().encode('abc')));
});

test('settings from the bus name', () => {
  const s = loadSettings({ AGENT_BUS_NAME: '#memex/research@example', AGENT_BUS_WORK: '/w' });
  expect(s.role).toBe('research'); expect(s.core).toBe('#memex@example'); expect(s.mailIn).toBe('#memex/mail.in@example');
});

test('store: dedupe, jobs, search, lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'memex-test-'));
  try {
    const st = await Store.open(dir);
    await expect(Store.open(dir)).rejects.toThrow(/lock|in use/);
    const it = await mailToItem(FORWARD, 1024 * 1024);
    const a = await st.addItem(it); const b = await st.addItem(it);
    expect(a.created).toBe(true); expect(b.created).toBe(false); expect(b.id).toBe(a.id);
    const j = await st.leaseJob(); expect(j?.step).toBe('triage');
    expect(await st.leaseJob()).toBeNull();
    await st.finishJob(j!.id, { route: 'research' });
    const hits = await st.search('orchestrator');
    expect(hits.length).toBe(1);
    await st.recordUsage({ purpose: 'triage', cost: 0.25 });
    expect(await st.spentToday()).toBeCloseTo(0.25);
    await st.close();
    const st2 = await Store.open(dir); expect((await st2.counts() as any).items).toBe(1); await st2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);
