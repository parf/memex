// Ops tests (M19 acceptance): backup readable by its user only, restore check counts items, status, trace.
import { test, expect, afterAll, setSystemTime } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { mkdtempSync, rmSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../storage/db';
import { Budget } from '../models/budget';
import { backup, checkBackup, status, trace, alertText } from './ops';
import { adminPrincipal } from '../core/model';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const enc = (s: string) => new TextEncoder().encode(s);

async function withItems(n: number) {
  const s = await db.open();
  for (let i = 0; i < n; i++) await s.items.store({ kind: 'note', source: 'note', sourceKey: 'k' + i, contentHash: 'h' + i, title: 't' + i, body: 'b',
    owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: enc('x' + i), truncated: false } }, [{ step: 'free' }]);
  return s;
}

test('a backup restores into an empty place with the same item count; files are private; old ones age out', async () => {
  const s = await withItems(3);
  const dir = mkdtempSync(join(tmpdir(), 'memex-bk-')); dirs.push(dir);
  const b = await backup(s, join(dir, 'b'), 2);
  expect(b.items).toBe(3);
  expect(statSync(b.path).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, 'b')).mode & 0o777).toBe(0o700);
  const chk = await checkBackup(s);
  expect(chk).toMatchObject({ ok: true, items: 3, expected: 3 });
  const t0 = Date.now();
  try {
    setSystemTime(new Date(t0 + 2000));
    await backup(s, join(dir, 'b'), 2);
    setSystemTime(new Date(t0 + 4000));
    await backup(s, join(dir, 'b'), 2);
  } finally {
    setSystemTime();
  }
  expect(readdirSync(join(dir, 'b')).length).toBe(2);
  const st: any = await status(s, new Budget(s, () => 1), adminPrincipal('owner'));
  expect(st.last_backup.items).toBe(3);
  await s.close();
});

test('status shows parked jobs, sources with their external-models answer; trace explains one item', async () => {
  const s = await withItems(1);
  await s.sources.ensure({ name: 'mail', connector: 'mail', settings: {}, owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0 });
  const j = await s.jobs.lease(60); await s.jobs.fail(j!.id, 'x', 1, 0);
  await s.usage.record({ purpose: 'triage', model: 'jev', cost: 0.001, itemId: 1, messageId: 'abc123' });
  const st: any = await status(s, new Budget(s, () => 1), adminPrincipal('owner'));
  expect(st.parked.length).toBe(1);
  expect(st.sources[0]).toMatchObject({ name: 'mail', external_models: false });
  const client = { name: 'c', user: 'owner', role: 'client' as const, seesPrivate: false, mayResearch: false };
  expect(Object.keys(await status(s, new Budget(s, () => 1), client))).not.toContain('sources');
  // the job counts are an admin's only: they move with everyone's activity (M36: an IDEA leaves no trace)
  expect(st.jobs).toMatchObject({ failed: 1 });
  expect(Object.keys(await status(s, new Budget(s, () => 1), client))).not.toContain('jobs');
  const busAdmin = { name: '#ops@t', user: 'owner', role: 'admin' as const, seesPrivate: true, mayResearch: true };
  expect(Object.keys(await status(s, new Budget(s, () => 1), busAdmin))).not.toContain('jobs');
  expect((await status(s, new Budget(s, () => 1), adminPrincipal('other-owner')) as any).jobs).toMatchObject({ failed: 0 });   // not the owner's
  const t: any = await trace(s, 'owner', 1);
  expect(t.calls[0]).toMatchObject({ purpose: 'triage', bus_message_id: 'abc123' });
  expect(t.cost_usd).toBe(0.001);
  expect(t.history.length).toBe(1);
  expect(alertText('job-parked', 'job 5\nenrich')).toBe('job-parked: job 5 enrich');
  await s.close();
});

test('M19 & M18: status shows a paused memex source (enabled=false); trace shows jobs, history, calls and cost', async () => {
  const s = await withItems(1);
  await s.sources.ensure({ name: 'wiki', connector: 'folder', settings: {}, owner: 'owner', visibility: 'private', external_models: false, accepts_research: false, enrichers: null, priority: 0 });
  await s.sources.update('wiki', { enabled: false });
  const st: any = await status(s, new Budget(s, () => 1), adminPrincipal('owner'));
  expect(st.sources.find((x: any) => x.name === 'wiki')).toMatchObject({ name: 'wiki', enabled: false });

  await s.usage.record({ purpose: 'summarize', model: 'm', cost: 0.002, itemId: 1, messageId: 'msg-42' });
  const tr: any = await trace(s, 'owner', 1);
  expect(tr.jobs.length).toBeGreaterThanOrEqual(1);
  expect(tr.calls.some((c: any) => c.bus_message_id === 'msg-42')).toBe(true);
  expect(tr.cost_usd).toBeCloseTo(0.002, 6);
  await s.close();
});

test('deploy\'s status over the bus, as the owner person (not a token or agent), still carries the job counts', async () => {
  const { loadSettings } = await import('../core/config');
  const { Core } = await import('../bus/core');
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const core = await Core.open(S, { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() }, () => {}, await db.open());
  const body = JSON.parse((await core.command({ from: 'parf', body: 'status', message_id: 'd1' }))!);
  expect(body.jobs).toMatchObject({ ready: expect.any(Number), failed: expect.any(Number) });
  expect(body.schema).toBeDefined();
  // a bus agent with an admin row does not
  await core.store.access.upsertPrincipal({ name: '#ops-admin', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  const agent = JSON.parse((await core.command({ from: '#ops-admin', body: 'status', message_id: 'd2' }))!);
  expect(agent.items).toEqual(expect.any(Number));                            // answered, not refused
  expect(agent.jobs).toBeUndefined();
  await core.store.close();
});
