// The FileScan watch: an hourly read-only `status` call per folder source, kept per source, shown to
// the admin with the drift, and one question to the owner when FileScan newly pauses (its delete guard).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { loadSettings } from '../core/config';
import { Core, SCHEDULES, type CoreBus } from './core';
import { readStatus } from './filescan';
import { LocalNames } from './names';
import { adminPrincipal } from '../core/model';
import { statusView } from '../web/admin';

type Answer = string | Error;

async function setup() {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', ask_agent: '#telegram/o@t', ask_chat: '-100' }) });
  const calls: { to: string; body: string; timeout: number }[] = [];
  const sent: { to: string; body: string; tag?: string }[] = [];
  const answers = new Map<string, Answer>();
  const bus: CoreBus = {
    send: async (to, body, o) => { sent.push({ to, body, tag: o?.tag }); return `m${sent.length}`; },
    call: async (to, body, timeout) => {
      calls.push({ to, body, timeout });
      const a = answers.get(to);
      if (a === undefined || a instanceof Error) throw a ?? new Error('no such agent');
      return { body: a, messageId: 'c' + calls.length };
    },
    bigfileGet: async () => new Uint8Array(),
  };
  const logs: string[] = [];
  const core = await Core.open(S, bus, m => logs.push(m), await db.open());
  await core.connectors.ensureSource('wiki', 'folder', 'owner', { filescan_agent: '#filescan/wiki@t', root: 'wiki' });
  return { core, calls, sent, answers, logs, fire: () => core.command({ from: '#bus@t', body: 'filescan-status', topic: 'schedule', message_id: 's' + Math.random() }) };
}

const st = (o: Record<string, unknown> = {}) => JSON.stringify({ mode: 'both', effective_mode: 'both', fallback: null, tracked: 3, last_scan: 1, skipped: [],
  subscribers: [{ id: 's1', target: '#memex@t', sent: 3, confirmed: 3, dropped: 0, pending: 0 }, { id: 's2', target: '#rag@t', pending: 9 }], paused: null, ...o });
const folderStatus = async (core: Core) => ((await core.api.call(adminPrincipal('owner'), 'status')) as any).data.folders;

test('the schedule is wanted and reconciled like the others; a firing calls status, read-only, with a timeout', async () => {
  expect(SCHEDULES).toContain('filescan-status');
  const { core, calls, answers, fire } = await setup();
  await core.connectors.ensureSource('paused-src', 'folder', 'owner', { filescan_agent: '#filescan/off@t', root: 'off' });
  await core.store.sources.update('paused-src', { enabled: false });   // a paused source is not checked
  answers.set('#filescan/wiki@t', st());
  await fire();
  expect(calls.filter(c => c.to === '#filescan/wiki@t')).toEqual([{ to: '#filescan/wiki@t', body: 'status', timeout: 20000 }]);
  expect(calls.every(c => c.body === 'status')).toBe(true);        // never scan, confirm or reset
  expect(calls.some(c => c.to === '#filescan/off@t')).toBe(false);
  await core.close();
});

test('running: the answer is kept per source; the admin status shows it with the drift; nobody is asked', async () => {
  const { core, sent, answers } = await setup();
  for (const k of ['a.md', 'b.md']) await core.inbox('folder', { from: '#filescan/wiki@t', body: JSON.stringify({ change: 'created', path: k, text: '# ' + k }), topic: 'filescan', message_id: k });
  answers.set('#filescan/wiki@t', st());
  await core.watchFolders();
  expect(await folderStatus(core)).toEqual([expect.objectContaining({
    source: 'wiki', agent: '#filescan/wiki@t', error: null, paused: null, pending: 0, tracked: 3, effective_mode: 'both', items: 2, drift: 1,
  })]);
  // an archived item (a delete that arrived) is not counted
  await core.inbox('folder', { from: '#filescan/wiki@t', body: JSON.stringify({ change: 'deleted', path: 'a.md' }), topic: 'filescan', message_id: 'd' });
  expect((await folderStatus(core))[0]).toMatchObject({ items: 1, drift: 2 });
  expect(sent).toEqual([]);
  // only the admin's status carries it
  const client = { name: 'c', user: 'owner', role: 'client' as const, seesPrivate: true, mayResearch: false };
  expect(((await core.api.call(client, 'status')) as any).data.folders).toBeUndefined();
  await core.close();
});

test('newly paused: the owner is asked once, not again while it stays paused, and again after it un-pauses and pauses', async () => {
  const { core, sent, answers } = await setup();
  const paused = st({ paused: { kind: 'mass_delete', reason: '58 of 120 files would be deleted', at: 1765300000 }, subscribers: [{ target: '#memex', pending: 58 }] });
  answers.set('#filescan/wiki@t', paused);
  await core.watchFolders();
  expect(sent).toEqual([{ to: '#telegram/o@t', tag: 'filescan-wiki',
    body: 'post -100 FileScan for wiki is paused (58 of 120 files would be deleted), holding deletes: check the folder, then run scan confirm:true' }]);
  expect((await folderStatus(core))[0]).toMatchObject({ paused: { kind: 'mass_delete', reason: '58 of 120 files would be deleted' }, pending: 58 });
  await core.watchFolders(); await core.watchFolders();
  expect(sent.length).toBe(1);
  answers.set('#filescan/wiki@t', st());
  await core.watchFolders();
  expect((await folderStatus(core))[0].paused).toBeNull();
  expect(sent.length).toBe(1);
  answers.set('#filescan/wiki@t', paused);
  await core.watchFolders();
  expect(sent.length).toBe(2);
  await core.close();
});

// FileScan's status answer while its guard holds deletes, as recorded from a real run (ai-agent-bus
// src/agents/filescan/fixtures/filescan-session.jsonl, line 9), memex's subscription added as the third
const RECORDED_PAUSED = JSON.stringify({ effective_mode: 'poll', fallback: null, last_scan: 1700000500.0, mode: 'both',
  paused: { at: 1700000500.0, kind: 'deletes', reason: 'one pass would delete 3 of 4 tracked files (limits 60 % and 500); scan confirm:true after checking the folder' },
  skipped: [], skipped_for_rag: { '000000000002': { 'blob.dat': 'not UTF-8 text, or over the limit; any earlier text of it was deleted from RAG' } },
  state_bytes: 1964, state_max: 67108864, subscribers: [
    { confirmed: 7, dropped: 0, id: '000000000001', pending: 0, sent: 7, target: '#queue@t' },
    { confirmed: 7, dropped: 0, id: '000000000002', pending: 0, sent: 7, target: '#rag@t' },
    { confirmed: 4, dropped: 0, id: '000000000003', pending: 2, sent: 6, target: '#memex@t' }], tracked: 4, warnings: [] });

test('the recorded real answer is read; a pause released and tripped again between two checks is asked about again', async () => {
  const { core, sent, answers } = await setup();
  answers.set('#filescan/wiki@t', RECORDED_PAUSED);
  await core.watchFolders();
  expect((await folderStatus(core))[0]).toMatchObject({ error: null, tracked: 4, pending: 2, effective_mode: 'poll', items: 0, drift: 4,
    paused: { kind: 'deletes', at: 1700000500.0, reason: expect.stringContaining('would delete 3 of 4') } });
  expect(sent.length).toBe(1);
  await core.watchFolders();
  expect(sent.length).toBe(1);
  const again = JSON.parse(RECORDED_PAUSED); again.paused.at = 1700004100.0;   // released by the owner, tripped again within the hour
  answers.set('#filescan/wiki@t', JSON.stringify(again));
  await core.watchFolders();
  expect(sent.length).toBe(2);
  await core.close();
});

test('an unreachable or refusing agent is noted, not fatal; the last answer and the asked mark are kept', async () => {
  const { core, sent, answers, logs, fire } = await setup();
  await core.connectors.ensureSource('notes', 'folder', 'owner', { filescan_agent: '#filescan/notes@t', root: 'notes' });
  answers.set('#filescan/notes@t', st({ paused: { kind: 'unreadable', reason: 'folder missing', at: 1 } }));
  answers.set('#filescan/wiki@t', new Error('timeout after 20000 ms'));
  await fire();                                                        // one failing agent does not stop the other
  let f = await folderStatus(core);
  expect(f.find((x: any) => x.source === 'wiki')).toMatchObject({ error: 'unreachable: timeout after 20000 ms', answered_at: null, paused: null, drift: null });
  expect(f.find((x: any) => x.source === 'notes')).toMatchObject({ error: null, paused: { reason: 'folder missing' } });
  expect(sent.length).toBe(1);
  expect(logs.some(l => l.includes('filescan wiki: unreachable'))).toBe(true);
  // the paused one becomes unreachable: its pause and asked mark are kept, so no second question
  answers.set('#filescan/notes@t', JSON.stringify({ error: { code: 'denied', text: 'not admitted' } }));
  await core.watchFolders();
  f = await folderStatus(core);
  expect(f.find((x: any) => x.source === 'notes')).toMatchObject({ error: 'refused: denied not admitted', paused: { reason: 'folder missing' } });
  answers.set('#filescan/notes@t', st({ paused: { kind: 'unreadable', reason: 'folder missing', at: 1 } }));
  await core.watchFolders();
  // notes is NOT asked a second time; wiki hits its 3rd consecutive timeout and sends one outage notice
  expect(sent.filter(m => m.body.includes('notes')).length).toBe(1);
  expect(sent.filter(m => m.body.includes('wiki') && m.body.includes('no answer')).length).toBe(1);
  await core.close();
});

test('with no ask agent the pause is shown and logged; the question is tried again next round', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = { send: async () => 'x', call: async () => ({ body: st({ paused: { kind: 'k', reason: 'r', at: 1 } }), messageId: 'c' }), bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, bus, () => {}, await db.open());
  await core.connectors.ensureSource('wiki', 'folder', 'owner', { filescan_agent: '#filescan/wiki@t' });
  const [w] = await core.watchFolders();
  expect(w).toMatchObject({ paused: { reason: 'r' }, asked: false });
  await core.close();
});

test('readStatus: memex\'s own subscription by either spelling; odd answers are errors, as data', () => {
  const n = new LocalNames('t');
  expect(readStatus(st(), '#memex', n)).toMatchObject({ ok: true, pending: 0, tracked: 3 });
  expect(readStatus(st({ subscribers: [{ target: '#rag@t', pending: 4 }, { target: '#other@t', pending: 1 }] }), '#memex@t', n)).toMatchObject({ pending: 5 });
  expect(readStatus(st({ subscribers: [] }), '#memex@t', n)).toMatchObject({ pending: null });
  expect(readStatus(st({ subscribers: [{ target: '#memex@elsewhere.example', pending: 7 }, { target: '#memex@t', pending: 2 }] }), '#memex@t', n)).toMatchObject({ pending: 2 });
  expect(readStatus('ok', '#memex@t', n)).toMatchObject({ ok: false });
  expect(readStatus('[]', '#memex@t', n)).toMatchObject({ ok: false });
  expect(readStatus('{"hello":1}', '#memex@t', n)).toMatchObject({ ok: false, error: 'not a status answer' });
  expect(readStatus(st({ paused: { kind: 'x', reason: '<b>' + 'r'.repeat(400), at: {} } }), '#memex@t', n)).toMatchObject({ paused: { kind: 'x', at: null } });
});

test('/status shows the folder card to the admin, escaped, with the way out; not to others', () => {
  const folders = [{ source: 'wiki', agent: '#filescan/wiki@t', checked_at: '2026-12-09T19:00:00Z', error: null, answered_at: 'x',
    paused: { kind: 'mass_delete', reason: '<script>58 files</script>', at: 1 }, pending: 58, tracked: 120, effective_mode: 'both', items: 120, drift: 0 },
  { source: 'notes', agent: '#filescan/notes@t', checked_at: null, error: 'unreachable: timeout', answered_at: null, paused: null, pending: null, tracked: null, effective_mode: null, items: 4, drift: null }];
  const html = statusView({ items: 1, jobs: {}, sources: [], folders }, null, true, () => 'f');
  expect(html).toContain('Folders (FileScan)');
  expect(html).toContain('&lt;script&gt;58 files&lt;/script&gt;');
  expect(html).not.toContain('<script>58');
  expect(html).toContain('scan confirm:true');
  expect(html).toContain('unreachable: timeout');
  expect(statusView({ items: 1, jobs: {}, folders }, null, false, () => 'f')).not.toContain('FileScan');
});

test('outage alert: quiet for 1-2 failures, notifies once on 3rd (persists across restart, resets on good answer), keeps pause state, never runs scan confirm', async () => {
  const s = await db.open();
  const sent: string[] = [];
  const called: { to: string; body: string }[] = [];
  let reply: string | Error = JSON.stringify({ error: { code: 'forbidden', text: 'owner or maintainer only' } });
  const bus: CoreBus = {
    send: async (_to, body) => { sent.push(body); return 'm'; },
    call: async (to, body) => {
      called.push({ to, body });
      if (reply instanceof Error) throw reply;
      return { body: reply, messageId: 'c' };
    },
    bigfileGet: async () => new Uint8Array(),
  };
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', ask_agent: '#telegram/owner@t', ask_chat: '1' }) });
  const core1 = await Core.open(S, bus, () => {}, s);
  await core1.connectors.ensureSource('wiki', 'folder', 'owner', { filescan_agent: '#filescan/wiki@t', root: 'wiki' });

  // 1. Pre-existing pause is told once
  reply = st({ paused: { kind: 'deletes', reason: 'mass delete', at: 100 } });
  await core1.watchFolders();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('is paused (mass delete)');

  // 2. Refusal failures: 1st and 2nd stay quiet; 3rd notifies once with maintainer command
  reply = JSON.stringify({ error: { code: 'forbidden', text: 'owner or maintainer only' } });
  await core1.watchFolders();
  await core1.watchFolders();
  expect(sent).toHaveLength(1);
  await core1.watchFolders();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toContain("agent-bus manage '#filescan/wiki@t' --add-to-set-maintainers='#memex'");

  // 3. 4th failure and a restart do NOT send a duplicate outage notice
  await core1.watchFolders();
  expect(sent).toHaveLength(2);
  const core2 = await Core.open(S, bus, () => {}, s);
  await core2.watchFolders();
  expect(sent).toHaveLength(2);

  // 4. Good answer with the SAME pause resets outage state and does NOT re-ask about the already-known pause
  reply = st({ paused: { kind: 'deletes', reason: 'mass delete', at: 100 } });
  await core2.watchFolders();
  expect(sent).toHaveLength(2);

  // 5. Later non-refusal outage (timeout): 1st/2nd quiet, 3rd says "no answer"
  reply = new Error('timeout after 20000 ms');
  await core2.watchFolders();
  await core2.watchFolders();
  expect(sent).toHaveLength(2);
  await core2.watchFolders();
  expect(sent).toHaveLength(3);
  expect(sent[2]).toContain('gave no answer');

  // 6. memex NEVER runs scan confirm itself (only read-only 'status')
  expect(called.length).toBeGreaterThan(0);
  expect(called.every(c => c.body === 'status')).toBe(true);
  expect(called.some(c => /scan\s+confirm/i.test(c.body))).toBe(false);

  await core2.close();
});
