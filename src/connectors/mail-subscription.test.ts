// M5 mail subscription tests (H63, Q9, D49): fake #imap agent ONLY (never calls any live #imap agent).
// NOTE: `sub list` and `sub add` text fixtures below are ASSUMED formats until a real `sub list`
// output is captured during the live cutover check (see SETUP.md).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import {
  buildSubAddCommand,
  parseSubList,
  parseSubAddId,
  ensureMailSubscription,
  ensureMailSubscriptions,
  validateFolder,
  validateFromPatterns,
  validateFilterRegex,
} from './mail-subscription';
import type { ConnectorIO } from './contract';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';

const db = sharedStore();
afterAll(() => db.close());

function fakeIO(handler: (to: string, body: string) => Promise<string> | string): { io: ConnectorIO; calls: { to: string; body: string }[] } {
  const calls: { to: string; body: string }[] = [];
  const io: ConnectorIO = {
    realm: 't',
    async call(to, body) {
      calls.push({ to, body });
      const out = await handler(to, body);
      return { body: out, messageId: `m-${calls.length}` };
    },
    async bigfileGet() { return new Uint8Array(); },
  };
  return { io, calls };
}

test('validation rejects argument/flag injection in folder, from, filter, target and requires from or filter', () => {
  expect(() => validateFolder('INBOX --all')).toThrow();
  expect(() => validateFolder('--folder')).toThrow();
  expect(() => validateFolder('INBOX\n--bad')).toThrow();
  expect(validateFolder('Archive/Newsletters')).toBe('Archive/Newsletters');

  expect(() => validateFromPatterns(['bad@host --flag'])).toThrow();
  expect(() => validateFromPatterns(['not-an-email'])).toThrow();
  expect(() => validateFromPatterns(Array.from({ length: 21 }, (_, i) => `u${i}@example.com`))).toThrow();
  expect(validateFromPatterns('Alice@Example.com, *@News.Example.org')).toEqual(['alice@example.com', '*@news.example.org']);

  expect(() => validateFilterRegex('foo bar')).toThrow();
  expect(() => validateFilterRegex('foo/bar')).toThrow();
  expect(() => validateFilterRegex('a'.repeat(201))).toThrow();
  expect(() => validateFilterRegex('[unclosed')).toThrow();
  expect(validateFilterRegex('/invoice|receipt/')).toBe('invoice|receipt');

  // Refuses creating a subscription without sender patterns or filter (never forwards whole folder)
  expect(() => buildSubAddCommand({ target: '#memex/mail.in', folder: 'INBOX', from: [], filter: null })).toThrow('without sender patterns');
  expect(buildSubAddCommand({ target: '#memex/mail.in', folder: 'INBOX', from: ['*@news.example.org'], filter: 'weekly' }))
    .toBe('sub add #memex/mail.in from=*@news.example.org /weekly/ --folder INBOX');
});

test('parseSubList defensively parses assumed text/JSON formats and refuses unrecognized output', () => {
  // Explicit empty formats
  expect(parseSubList('')).toEqual({ ok: true, subscriptions: [] });
  expect(parseSubList('No subscriptions.')).toEqual({ ok: true, subscriptions: [] });
  expect(parseSubList('[]')).toEqual({ ok: true, subscriptions: [] });

  // ASSUMED key=value text fixture
  const textRes = parseSubList(
    'Subscriptions (2):\n' +
    'id=sub-1 folder=INBOX target=#memex/mail.in creator=owner from=*@news.example.org sent=4 dropped=0\n' +
    'id=sub-2 folder=Archive target=#other/inbox creator=alice filter=/digest/ sent=1 dropped=0\n',
  );
  expect(textRes.ok).toBe(true);
  if (textRes.ok) {
    expect(textRes.subscriptions).toHaveLength(2);
    expect(textRes.subscriptions[0]).toMatchObject({ id: 'sub-1', folder: 'INBOX', target: '#memex/mail.in', creator: 'owner', from: ['*@news.example.org'] });
    expect(textRes.subscriptions[1]).toMatchObject({ id: 'sub-2', folder: 'Archive', target: '#other/inbox', filter: 'digest' });
  }

  // ASSUMED JSON fixture
  const jsonRes = parseSubList(JSON.stringify([{ id: 's-9', folder: 'INBOX', target: '#memex/mail.in@r', from: ['a@b.com'] }]));
  expect(jsonRes.ok).toBe(true);

  // Unrecognized non-empty output -> ok: false (caller must create nothing)
  const bad = parseSubList('Some unexpected banner output without structured fields');
  expect(bad.ok).toBe(false);

  expect(parseSubAddId('created sub-42')).toBe('sub-42');
  expect(parseSubAddId('id=sub-99')).toBe('sub-99');
  expect(parseSubAddId('{"id":"sub-7"}')).toBe('sub-7');
});

test('creates subscription with from + --folder when absent, saves id, and is idempotent on restart', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'Newsletters', from: ['*@news.example.org', 'boss@example.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // ASSUMED sub list / sub add responses
  const subs: string[] = [];
  const { io, calls } = fakeIO((_to, body) => {
    if (body === 'sub list') return subs.length ? subs.join('\n') : 'No subscriptions.';
    if (body.startsWith('sub add ')) {
      subs.push('id=sub-101 folder=Newsletters target=#memex/mail.in@t creator=#memex@t from=*@news.example.org,boss@example.com');
      return 'created sub-101';
    }
    throw new Error(`unexpected command: ${body}`);
  });

  const src1 = (await s.sources.get('mail'))!;
  const r1 = await ensureMailSubscription(s, src1, '#memex/mail.in@t', io, 't');
  expect(r1).toEqual({ status: 'created', id: 'sub-101' });
  expect(calls.map(c => c.body)).toEqual([
    'sub list',
    'sub add #memex/mail.in@t from=*@news.example.org,boss@example.com --folder Newsletters',
  ]);
  expect((await s.sources.get('mail'))?.settings.subscription).toBe('sub-101');

  // Second start: reuses existing subscription, no second sub add, no sub delete
  calls.length = 0;
  const src2 = (await s.sources.get('mail'))!;
  const r2 = await ensureMailSubscription(s, src2, '#memex/mail.in@t', io, 't');
  expect(r2).toEqual({ status: 'reused', id: 'sub-101' });
  expect(calls.map(c => c.body)).toEqual(['sub list']);
  await s.close();
});

test('reuses owner-created subscription even when filter differs (reports diff, never deletes or edits) and matches bare vs @realm target', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'INBOX', from: ['new@example.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // ASSUMED sub list fixture: owner-created subscription with bare target #memex/mail.in and different from=
  const { io, calls } = fakeIO((_to, body) => {
    if (body === 'sub list') return 'id=owner-sub-1 folder=INBOX target=#memex/mail.in creator=parf from=old@example.com';
    throw new Error(`must not call: ${body}`);
  });

  const logs: string[] = [];
  const res = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', io, 't', m => logs.push(m));
  expect(res.status).toBe('reused');
  if (res.status === 'reused') {
    expect(res.id).toBe('owner-sub-1');
    expect(res.diff).toContain('from differs');
  }
  expect(calls.map(c => c.body)).toEqual(['sub list']);
  expect((await s.sources.get('mail'))?.settings.subscription).toBe('owner-sub-1');
  expect(logs.some(l => l.includes('reusing owner-sub-1') && l.includes('from differs'))).toBe(true);
  await s.close();
});

test('when sub list fails or is unrecognized, creates nothing and records error; refuses when no from/filter configured', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'INBOX', from: ['a@example.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // 1. sub list throws -> no sub add, error recorded
  const failIo = fakeIO(() => { throw new Error('agent offline'); });
  const rFail = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', failIo.io, 't');
  expect(rFail.status).toBe('error');
  expect(failIo.calls.map(c => c.body)).toEqual(['sub list']);
  expect((await s.sources.get('mail'))?.last_error).toContain('sub list failed');

  // 2. sub list returns unrecognized format -> no sub add, error recorded
  const oddIo = fakeIO(() => 'weird unparseable text');
  const rOdd = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', oddIo.io, 't');
  expect(rOdd.status).toBe('error');
  expect(oddIo.calls.map(c => c.body)).toEqual(['sub list']);
  expect((await s.sources.get('mail'))?.last_error).toContain('unrecognized sub list');

  // 3. No from or filter configured -> refuses to create (never forwards whole folder)
  await s.sources.update('mail', { settings: { imap_agent: '#imap/me@t', folder: 'INBOX' } });
  const emptyIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'No subscriptions.';
    throw new Error(`must not call: ${body}`);
  });
  const rRef = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', emptyIo.io, 't');
  expect(rRef.status).toBe('refused');
  expect(emptyIo.calls.map(c => c.body)).toEqual(['sub list']);
  expect((await s.sources.get('mail'))?.last_error).toContain('without sender patterns');
  await s.close();
});

test('OFF by default in Core.init(); when enabled, failure never blocks startup and skips disabled mail sources', async () => {
  const calls: { to: string; body: string }[] = [];
  const bus: CoreBus = {
    send: async () => 'm1',
    call: async (to, body) => { calls.push({ to, body }); throw new Error('imap unreachable'); },
    bigfileGet: async () => new Uint8Array(),
  };

  // 1. Default (mail_manage_subscription unset/false): ZERO sub calls on start
  const s1 = await db.open();
  const cfgOff = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', imap_agent: '#imap/me@t', mail_folder: 'INBOX' }),
  });
  expect(cfgOff.mailManageSubscription).toBe(false);
  const c1 = await Core.open(cfgOff, bus, () => {}, s1);
  expect(calls).toHaveLength(0);
  await c1.close();

  // 2. Enabled (mail_manage_subscription=true): calls sub list, failure does NOT stop startup; disabled sources skipped
  const s2 = await db.open();
  await s2.sources.ensure({
    name: 'mail-disabled', connector: 'mail',
    settings: { imap_agent: '#imap/off@t', folder: 'INBOX', from: ['a@b.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });
  await s2.sources.update('mail-disabled', { enabled: false });
  const cfgOn = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', imap_agent: '#imap/me@t', mail_folder: 'INBOX', mail_manage_subscription: true }),
  });
  expect(cfgOn.mailManageSubscription).toBe(true);
  const c2 = await Core.open(cfgOn, bus, () => {}, s2);
  expect(calls.map(c => c.to)).toEqual(['#imap/me@t']);
  expect(calls.map(c => c.body)).toEqual(['sub list']);
  // Ensure disabled source was not called
  expect(calls.some(c => c.to === '#imap/off@t')).toBe(false);
  await c2.close();
});
