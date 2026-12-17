// M5 mail subscription tests (H63, Q9, D49, T-60): fake #imap agent ONLY (never calls any live #imap agent).
// NOTE: `sub list` and `sub add` text fixtures below are ASSUMED formats until a real `sub list`
// output is captured during the live cutover check (see SETUP.md).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import {
  buildSubAddCommand,
  parseSubList,
  parseSubAddResponse,
  ensureMailSubscription,
  getMailSubError,
  validateFolder,
  validateFromConfig,
  validateFilterRegex,
} from './mail-subscription';
import type { ConnectorIO } from './contract';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { status } from '../ops/ops';
import { Budget } from '../models/budget';
import { adminPrincipal } from '../core/model';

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

test('validation rejects injection, supports from: "*" (T-60), and requires from, filter, or "*"', () => {
  expect(() => validateFolder('INBOX --all')).toThrow();
  expect(() => validateFolder('--folder')).toThrow();
  expect(() => validateFolder('INBOX\n--bad')).toThrow();
  expect(validateFolder('Archive/Newsletters')).toBe('Archive/Newsletters');

  expect(() => validateFromConfig(['bad@host --flag'])).toThrow();
  expect(() => validateFromConfig(['not-an-email'])).toThrow();
  expect(() => validateFromConfig(Array.from({ length: 21 }, (_, i) => `u${i}@example.com`))).toThrow();
  expect(() => validateFromConfig(['*', 'a@example.com'])).toThrow('cannot be mixed');
  expect(validateFromConfig('*')).toEqual({ kind: 'all' });
  expect(validateFromConfig(['*'])).toEqual({ kind: 'all' });
  expect(validateFromConfig('Alice@Example.com, *@News.Example.org')).toEqual({
    kind: 'patterns',
    patterns: ['alice@example.com', '*@news.example.org'],
  });
  expect(validateFromConfig('')).toEqual({ kind: 'none' });

  expect(() => validateFilterRegex('foo bar')).toThrow();
  expect(() => validateFilterRegex('foo/bar')).toThrow();
  expect(() => validateFilterRegex('a'.repeat(201))).toThrow();
  expect(() => validateFilterRegex('[unclosed')).toThrow();
  expect(validateFilterRegex('/invoice|receipt/')).toBe('invoice|receipt');

  // Refuses creating a subscription without from, filter, or from: "*" (names all 3 choices)
  expect(() => buildSubAddCommand({ target: '#memex/mail.in', folder: 'INBOX', from: { kind: 'none' }, filter: null }))
    .toThrow(/from.*filter.*"\*"/);

  // Explicit from: "*" omits from= (all mail in folder)
  expect(buildSubAddCommand({ target: '#memex/mail.in', folder: 'MemexOnly', from: { kind: 'all' }, filter: null }))
    .toBe('sub add #memex/mail.in --folder MemexOnly');

  expect(buildSubAddCommand({ target: '#memex/mail.in', folder: 'INBOX', from: { kind: 'patterns', patterns: ['*@news.example.org'] }, filter: 'weekly' }))
    .toBe('sub add #memex/mail.in from=*@news.example.org /weekly/ --folder INBOX');
});

test('parseSubList rejects empty/error/unrecognized answers, accepts explicit empty, and parses rejected=', () => {
  // Empty / whitespace-only is NOT "no subscriptions" (must return ok: false so caller creates nothing)
  expect(parseSubList('')).toEqual({ ok: false, error: 'empty sub list response' });
  expect(parseSubList('   \n\t ')).toEqual({ ok: false, error: 'empty sub list response' });
  expect(parseSubList('error: permission denied').ok).toBe(false);
  expect(parseSubList('{"error":"denied"}').ok).toBe(false);

  // Only explicit empty answers return []
  expect(parseSubList('No subscriptions.')).toEqual({ ok: true, subscriptions: [] });
  expect(parseSubList('none')).toEqual({ ok: true, subscriptions: [] });
  expect(parseSubList('0 subscriptions')).toEqual({ ok: true, subscriptions: [] });
  expect(parseSubList('[]')).toEqual({ ok: true, subscriptions: [] });

  // ASSUMED key=value text fixture with rejected= count
  const textRes = parseSubList(
    'Subscriptions (2):\n' +
    'id=sub-1 folder=INBOX target=#memex/mail.in creator=owner from=*@news.example.org rejected=3 sent=4 dropped=0\n' +
    'id=sub-2 folder=Archive target=#other/inbox creator=alice filter=/digest/ sent=1 dropped=0\n',
  );
  expect(textRes.ok).toBe(true);
  if (textRes.ok) {
    expect(textRes.subscriptions).toHaveLength(2);
    expect(textRes.subscriptions[0]).toMatchObject({
      id: 'sub-1', folder: 'INBOX', target: '#memex/mail.in', creator: 'owner',
      from: ['*@news.example.org'], rejected: 3,
    });
    expect(textRes.subscriptions[1]).toMatchObject({ id: 'sub-2', folder: 'Archive', target: '#other/inbox', filter: 'digest' });
  }

  // ASSUMED JSON fixture
  const jsonRes = parseSubList(JSON.stringify([{ id: 's-9', folder: 'INBOX', target: '#memex/mail.in@r', from: ['a@b.com'], rejected: 2 }]));
  expect(jsonRes.ok).toBe(true);
  if (jsonRes.ok) expect(jsonRes.subscriptions[0].rejected).toBe(2);

  // Unrecognized non-empty output -> ok: false without echoing raw line
  const bad = parseSubList('secret-sender@private.example unexpected banner');
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error).not.toContain('secret-sender');

  // Text line without target= that holds more than one #name -> not understood (ok: false)
  const multiHash = parseSubList('sub-1 #owner/cli #memex/mail.in --folder INBOX');
  expect(multiHash.ok).toBe(false);
  const multiHashCreator = parseSubList('sub-1 creator=#owner #memex/mail.in --folder INBOX');
  expect(multiHashCreator.ok).toBe(false);
  // Explicit target= disambiguates even when creator= also has a #name
  const explicitTarget = parseSubList('id=sub-1 folder=INBOX creator=#owner target=#memex/mail.in');
  expect(explicitTarget.ok).toBe(true);
});

test('parseSubAddResponse rejects errors and never guesses loose English words as ids', () => {
  expect(parseSubAddResponse('')).toEqual({ ok: false, error: 'empty sub add response' });
  expect(parseSubAddResponse('error: subscription limit reached')).toEqual({ ok: false, error: 'sub add refused by imap agent' });
  expect(parseSubAddResponse('refused: too many subscriptions')).toEqual({ ok: false, error: 'sub add refused by imap agent' });
  expect(parseSubAddResponse('denied: not allowed')).toEqual({ ok: false, error: 'sub add refused by imap agent' });
  expect(parseSubAddResponse('{"error":"limit"}')).toEqual({ ok: false, error: 'sub add refused by imap agent' });

  // Loose English words return id: null (caller must confirm with sub list, never save "successfully" or "limit")
  expect(parseSubAddResponse('created subscription successfully')).toEqual({ ok: true, id: null });
  expect(parseSubAddResponse('ok')).toEqual({ ok: true, id: null });

  // Clear ids are accepted
  expect(parseSubAddResponse('created sub-42')).toEqual({ ok: true, id: 'sub-42' });
  expect(parseSubAddResponse('id=sub-99')).toEqual({ ok: true, id: 'sub-99' });
  expect(parseSubAddResponse('{"id":"sub-7"}')).toEqual({ ok: true, id: 'sub-7' });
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

  const r1 = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', io, 't');
  expect(r1).toEqual({ status: 'created', id: 'sub-101' });
  expect(calls.map(c => c.body)).toEqual([
    'sub list',
    'sub add #memex/mail.in@t from=*@news.example.org,boss@example.com --folder Newsletters',
  ]);
  expect((await s.sources.get('mail'))?.settings.subscription).toBe('sub-101');
  expect(await getMailSubError(s, 'mail')).toBeNull();

  // Second start: reuses existing subscription, no second sub add, no sub delete
  calls.length = 0;
  const r2 = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', io, 't');
  expect(r2).toEqual({ status: 'reused', id: 'sub-101' });
  expect(calls.map(c => c.body)).toEqual(['sub list']);
  await s.close();
});

test('from: "*" creates subscription without from= and matches existing unfiltered subscription with no diff', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail-all', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'MemexOnly', from: '*' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  const subs: string[] = [];
  const { io, calls } = fakeIO((_to, body) => {
    if (body === 'sub list') return subs.length ? subs.join('\n') : 'No subscriptions.';
    if (body.startsWith('sub add ')) {
      subs.push('id=sub-all-1 folder=MemexOnly target=#memex/mail.in@t creator=#memex@t');
      return 'created sub-all-1';
    }
    throw new Error(`unexpected command: ${body}`);
  });

  const r1 = await ensureMailSubscription(s, (await s.sources.get('mail-all'))!, '#memex/mail.in@t', io, 't');
  expect(r1).toEqual({ status: 'created', id: 'sub-all-1' });
  expect(calls[1].body).toBe('sub add #memex/mail.in@t --folder MemexOnly');

  // Re-check: existing subscription with no from= and no filter equals configured from: "*" (no diff)
  const logs: string[] = [];
  const r2 = await ensureMailSubscription(s, (await s.sources.get('mail-all'))!, '#memex/mail.in@t', io, 't', m => logs.push(m));
  expect(r2).toEqual({ status: 'reused', id: 'sub-all-1' });
  expect(logs).toHaveLength(0);
  await s.close();
});

test('reuses owner-created subscription when filter differs and never logs sender addresses, filter text, or raw sub list lines', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'INBOX', from: ['secret-new@example.com'], filter: 'confidential-token' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // ASSUMED sub list fixture: owner-created subscription with bare target #memex/mail.in and different from/filter
  const { io, calls } = fakeIO((_to, body) => {
    if (body === 'sub list') return 'id=owner-sub-1 folder=INBOX target=#memex/mail.in creator=owner from=secret-old@example.com filter=/other-secret/';
    throw new Error(`must not call: ${body}`);
  });

  const logs: string[] = [];
  const res = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', io, 't', m => logs.push(m));
  expect(res).toEqual({ status: 'reused', id: 'owner-sub-1', diff: 'from differs; filter differs' });
  expect(calls.map(c => c.body)).toEqual(['sub list']);
  expect((await s.sources.get('mail'))?.settings.subscription).toBe('owner-sub-1');

  const joined = logs.join('\n');
  expect(joined).toContain('reusing owner-sub-1');
  expect(joined).toContain('from differs');
  expect(joined).toContain('filter differs');
  expect(joined).not.toContain('secret-new@example.com');
  expect(joined).not.toContain('secret-old@example.com');
  expect(joined).not.toContain('confidential-token');
  expect(joined).not.toContain('other-secret');
  await s.close();
});

test('refuses to create duplicate on saved missing subscription id or case-only folder mismatch', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'Newsletters', from: ['a@example.com'], subscription: 'sub-saved-1' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // 1. Saved subscription id is missing from sub list -> create nothing, record error
  const emptyIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'No subscriptions.';
    throw new Error(`must not call: ${body}`);
  });
  const rMissing = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', emptyIo.io, 't');
  expect(rMissing.status).toBe('refused');
  expect(emptyIo.calls.map(c => c.body)).toEqual(['sub list']);
  expect(await getMailSubError(s, 'mail')).toContain('sub-saved-1');

  // 2. Case-only folder mismatch (existing `newsletters` vs configured `Newsletters`) -> create nothing, record error
  await s.sources.update('mail', { settings: { imap_agent: '#imap/me@t', folder: 'Newsletters', from: ['a@example.com'] } });
  const caseIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'id=sub-lower folder=newsletters target=#memex/mail.in@t from=a@example.com';
    throw new Error(`must not call: ${body}`);
  });
  const rCase = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', caseIo.io, 't');
  expect(rCase.status).toBe('refused');
  expect(caseIo.calls.map(c => c.body)).toEqual(['sub list']);
  expect(await getMailSubError(s, 'mail')).toContain('letter case');
  await s.close();
});

test('unknown local realm refuses to duplicate bare vs @realm target; known local realm keeps foreign realm separate', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me', folder: 'Newsletters', from: ['a@example.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // 1. No local realm set (null): #memex/mail.in vs listed #memex/mail.in@t on same folder (ignoring case)
  //    Must NOT reuse (M27) and must NOT create a duplicate; reports AGENT_BUS_REALM / subscription id.
  const unknownRealmIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'id=sub-realm-1 folder=newsletters target=#memex/mail.in@t from=a@example.com';
    throw new Error(`must not call: ${body}`);
  });
  const rUnknown = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in', unknownRealmIo.io, null);
  expect(rUnknown.status).toBe('refused');
  expect(unknownRealmIo.calls.map(c => c.body)).toEqual(['sub list']);
  expect((await s.sources.get('mail'))?.settings.subscription).toBeUndefined();
  const errUnknown = await getMailSubError(s, 'mail');
  expect(errUnknown).toContain('AGENT_BUS_REALM');
  expect(errUnknown).toContain('subscription id');

  // 2. Known local realm ('local'): listed #memex/mail.in@other is provably another realm -> creates our own subscription
  const knownRealmIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'id=sub-foreign-1 folder=Newsletters target=#memex/mail.in@other from=a@example.com';
    if (body.startsWith('sub add ')) return 'created sub-local-1';
    throw new Error(`unexpected: ${body}`);
  });
  const rKnown = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in', knownRealmIo.io, 'local');
  expect(rKnown).toEqual({ status: 'created', id: 'sub-local-1' });
  expect(knownRealmIo.calls.map(c => c.body)).toEqual([
    'sub list',
    'sub add #memex/mail.in from=a@example.com --folder Newsletters',
  ]);
  await s.close();
});

test('sub add error saves nothing; unclear sub add id confirms via second sub list', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'INBOX', from: ['a@example.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // 1. sub add returns "error: subscription limit reached" -> fails, saves nothing
  const errIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'No subscriptions.';
    if (body.startsWith('sub add ')) return 'error: subscription limit reached';
    throw new Error(`unexpected: ${body}`);
  });
  const rErr = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', errIo.io, 't');
  expect(rErr.status).toBe('error');
  expect((await s.sources.get('mail'))?.settings.subscription).toBeUndefined();
  expect(await getMailSubError(s, 'mail')).toContain('refused by imap agent');

  // 2. sub add returns unclear text -> confirms via second sub list; if not found, records error
  const notFoundIo = fakeIO((_to, body) => {
    if (body === 'sub list') return 'No subscriptions.';
    if (body.startsWith('sub add ')) return 'ok';
    throw new Error(`unexpected: ${body}`);
  });
  const rNotFound = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', notFoundIo.io, 't');
  expect(rNotFound.status).toBe('error');
  expect(notFoundIo.calls.map(c => c.body)).toEqual([
    'sub list',
    'sub add #memex/mail.in@t from=a@example.com --folder INBOX',
    'sub list',
  ]);
  expect((await s.sources.get('mail'))?.settings.subscription).toBeUndefined();

  // 3. sub add returns unclear text -> confirmation sub list shows the subscription -> saves id and clears error
  let listCount = 0;
  const confirmIo = fakeIO((_to, body) => {
    if (body === 'sub list') {
      listCount++;
      return listCount === 1
        ? 'No subscriptions.'
        : 'id=sub-confirmed-5 folder=INBOX target=#memex/mail.in@t from=a@example.com';
    }
    if (body.startsWith('sub add ')) return 'created subscription successfully';
    throw new Error(`unexpected: ${body}`);
  });
  const rConfirm = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', confirmIo.io, 't');
  expect(rConfirm).toEqual({ status: 'created', id: 'sub-confirmed-5' });
  expect((await s.sources.get('mail'))?.settings.subscription).toBe('sub-confirmed-5');
  expect(await getMailSubError(s, 'mail')).toBeNull();
  await s.close();
});

test('subscription_error survives mail catch-up (ran()) in status() and clears on later success or when disabled', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'INBOX', from: ['a@example.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });

  // Empty sub list -> error recorded in meta
  const emptyResIo = fakeIO(() => '');
  const rEmpty = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', emptyResIo.io, 't');
  expect(rEmpty.status).toBe('error');

  // Simulate mail catch-up succeeding (clears last_error, must NOT wipe subscription_error)
  await s.sources.ran('mail', { checked: 1 }, null);
  const st1 = await status(s, new Budget(s, () => 10), adminPrincipal('owner')) as any;
  const mailStatus1 = st1.sources.find((x: any) => x.name === 'mail');
  expect(mailStatus1.last_error).toBeNull();
  expect(mailStatus1.subscription_error).toBe('empty sub list response');

  // Later successful start clears subscription_error
  const okIo = fakeIO(() => 'id=sub-1 folder=INBOX target=#memex/mail.in@t from=a@example.com');
  const rOk = await ensureMailSubscription(s, (await s.sources.get('mail'))!, '#memex/mail.in@t', okIo.io, 't');
  expect(rOk.status).toBe('reused');
  const st2 = await status(s, new Budget(s, () => 10), adminPrincipal('owner')) as any;
  const mailStatus2 = st2.sources.find((x: any) => x.name === 'mail');
  expect(mailStatus2.subscription_error).toBeUndefined();
  await s.close();
});

test('Core.open() runs subscription check in background without blocking startup, single-flight, and clears errors when OFF', async () => {
  const calls: { to: string; body: string }[] = [];
  let releaseCall!: () => void;
  const gate = new Promise<void>(r => { releaseCall = r; });

  const slowBus: CoreBus = {
    send: async () => 'm1',
    call: async (to, body) => {
      calls.push({ to, body });
      await gate;
      throw new Error('imap unreachable');
    },
    bigfileGet: async () => new Uint8Array(),
  };

  // 1. Enabled (mail_manage_subscription=true): Core.open() returns immediately without waiting for slow #imap;
  //    disabled sources are skipped; single-flight deduplicates concurrent runs; close() waits cleanly.
  const s = await db.open();
  await s.sources.ensure({
    name: 'mail-disabled', connector: 'mail',
    settings: { imap_agent: '#imap/off@t', folder: 'INBOX', from: ['a@b.com'] },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });
  await s.sources.update('mail-disabled', { enabled: false });

  const cfgOn = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', imap_agent: '#imap/me@t', mail_folder: 'INBOX', mail_manage_subscription: true }),
  });
  expect(cfgOn.mailManageSubscription).toBe(true);

  const c1 = await Core.open(cfgOn, slowBus, () => {}, s);
  // Core.open() resolved BEFORE gate was released!
  // Calling reconcileMailSubscriptions() again while in-flight shares the single flight (no second call).
  const p = c1.reconcileMailSubscriptions();
  releaseCall();
  await p;

  expect(calls.map(c => c.to)).toEqual(['#imap/me@t']);
  expect(calls.map(c => c.body)).toEqual(['sub list']);
  expect(calls.some(c => c.to === '#imap/off@t')).toBe(false);
  expect(await getMailSubError(s, 'mail')).toContain('sub list failed');
  await c1.close();

  // 2. Default (mail_manage_subscription=false): ZERO sub calls and clears stale subscription_error
  calls.length = 0;
  const s2 = await db.open();
  await s2.sources.ensure({
    name: 'mail', connector: 'mail',
    settings: { imap_agent: '#imap/me@t', folder: 'INBOX' },
    owner: 'owner', visibility: 'private', external_models: false, accepts_research: true, enrichers: null, priority: 0,
  });
  await s2.setMeta('mail_sub_error:mail', 'stale error from earlier run');
  const cfgOff = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', imap_agent: '#imap/me@t', mail_folder: 'INBOX' }),
  });
  expect(cfgOff.mailManageSubscription).toBe(false);
  const c2 = await Core.open(cfgOff, slowBus, () => {}, s2);
  expect(calls).toHaveLength(0);
  expect(await getMailSubError(s2, 'mail')).toBeNull();
  await c2.close();
});
