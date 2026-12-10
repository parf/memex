// SMOKE tier (`bun run test:smoke`): target < 10s wall time.
// Proves every core subsystem starts and its main path works:
//   1. Migrations apply cleanly on an empty in-memory DB
//   2. Ingest -> triage -> enrich stub -> search end-to-end
//   3. API auth gate (valid/invalid/missing token, client vs admin)
//   4. Web login + `/` + `/item/:id` render + strict CSP header
//   5. Privacy guard: external-models-off item is never sent to a model
import { test, expect, afterAll } from 'bun:test';
import { Store } from './storage/db';
import { SCHEMA_VERSION } from './storage/schema';
import { loadSettings } from './core/config';
import { Core, type CoreBus } from './bus/core';
import { handleExecutorMessage, type Doors } from './bus/executor';
import { gateway, type Relay } from './web/gateway';
import { WebUi } from './web/ui';
import { resetStore, until } from './test/db';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };

let shared: Store | null = null;
let sharedClose: (() => Promise<void>) | null = null;

async function borrowStore(): Promise<Store> {
  if (!shared) {
    shared = await Store.open(':memory:');
    sharedClose = shared.close.bind(shared);
    shared.close = async () => {};
  } else {
    await resetStore(shared);
  }
  return shared;
}

afterAll(async () => {
  if (sharedClose) {
    const fn = sharedClose;
    sharedClose = null;
    shared = null;
    await fn();
  }
});

test('1. migrations apply cleanly on an empty DB', async () => {
  const store = await borrowStore();
  expect(await store.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(11);
});

test('2. ingest -> triage -> enrich stub -> search', async () => {
  const store = await borrowStore();
  const sent: { to: string; topic: string; body: string; id: string }[] = [];
  const calls: string[] = [];
  let core!: Core;
  const doors: Doors = {
    async decide(model) {
      calls.push(model);
      return { answers: { route: { choice: 'note' }, category: { choice: 'software' } }, cost: 0.0005, model, messageId: 'd1' };
    },
    async chat(model) {
      calls.push(model);
      return { text: '{"title":"Smoke Note","summary":"Smoke summary.","tags":["smoke"]}', citations: [], cost: 0.001, model, messageId: 's1' };
    },
    async embed(model, input) {
      calls.push(model);
      return { vectors: input.map(() => [0.5, 0.5, 0, 0]), cost: 0.0001, model, messageId: 'e1' };
    },
    async fetch() { throw new Error('unused'); },
  };
  const bus: CoreBus = {
    async send(to, body, opt) {
      const id = 'm' + (sent.length + 1);
      sent.push({ to, topic: opt?.topic ?? '', body, id });
      return id;
    },
    async call(to, body) {
      if (to === S.enrich) return { body: (await handleExecutorMessage('enrich', S.core, doors, { from: S.core, body, message_id: 'q' }, S.embedModel))!, messageId: 'q' };
      throw new Error('unexpected call: ' + to);
    },
    async bigfileGet() { return new Uint8Array(); },
  };
  core = await Core.open(S, bus, () => {}, store);
  const added = JSON.parse((await core.command({ from: 'parf', body: 'add oolong tea brewing guide', message_id: 'a1' }))!);
  expect(added.id).toBeGreaterThan(0);

  // Drive triage -> enrich through the real executor handler
  for (let i = 0; i < 6; i++) {
    await core.worker.tick();
    const itNow = await store.items.internal(added.id);
    if ((itNow?.extra as any)?.enrich?.summarize?.summary === 'Smoke summary.') break;
    if (!sent.length) {
      await until(async () => sent.length > 0 || Boolean(((await store.items.internal(added.id))?.extra as any)?.enrich?.summarize?.summary), 1000);
    }
    const batch = sent.splice(0);
    for (const m of batch) {
      const role = m.to === S.triage ? 'triage' : m.to === S.enrich ? 'enrich' : 'research';
      const reply = await handleExecutorMessage(role, S.core, doors, { from: S.core, body: m.body, topic: m.topic, message_id: m.id }, S.embedModel);
      if (reply) await core.result({ from: m.to, body: reply, topic: m.topic, message_id: 'r-' + m.id });
    }
  }

  const it = await store.items.internal(added.id);
  expect(it?.route).toBe('content');
  expect((it?.extra as any)?.enrich?.summarize?.summary).toBe('Smoke summary.');
  const found = JSON.parse((await core.command({ from: 'parf', body: 'search oolong', message_id: 's1' }))!);
  expect(found.map((x: any) => x.id)).toContain(added.id);
  expect(calls.length).toBeGreaterThanOrEqual(2);
  await core.close();
});

test('3. API auth gate: missing/invalid token refused, client denied admin ops and private scope', async () => {
  const store = await borrowStore();
  const core = await Core.open(S, nobus, () => {}, store);
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'] });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const client = JSON.parse((await core.command({ from: 'parf', body: 'token issue bot client', message_id: '2' }))!).token as string;
  const req = (path: string, init: RequestInit & { token?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };

  expect((await req('/api/status', { method: 'POST' })).status).toBe(401);
  expect((await req('/api/status', { method: 'POST', token: 'bad-token' })).status).toBe(401);
  expect((await req('/api/status', { method: 'POST', token: admin })).status).toBe(200);

  const add = await req('/api/add', { method: 'POST', token: admin, body: JSON.stringify({ text: 'private secret note' }) });
  expect(add.status).toBe(200);
  const id = (await add.json()).data.id;

  expect((await req('/api/purge', { method: 'POST', token: client, body: JSON.stringify({ id }) })).status).toBe(403);
  const search = await req('/api/search', { method: 'POST', token: client, body: JSON.stringify({ q: 'secret' }) });
  expect(search.status).toBe(200);
  expect((await search.json()).data).toEqual([]);
  await core.close();
});

test('4. web login + `/` + `/item/:id` render + strict CSP header', async () => {
  const store = await borrowStore();
  const core = await Core.open(S, nobus, () => {}, store);
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const added = JSON.parse((await core.command({ from: 'parf', body: 'add jasmin pearl tea', message_id: '2' }))!);

  const req = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.cookie) headers.set('cookie', init.cookie);
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };

  // Unauthenticated `/` redirects to /login
  const anon = await req('/');
  expect(anon.status).toBe(303);
  expect(anon.headers.get('location')).toBe('/login');

  // Sign in via POST /login
  const login = await req('/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:7377' },
    body: new URLSearchParams({ token: admin }),
  });
  expect(login.status).toBe(303);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  expect(cookie).toContain('mx_s=');

  // Feed `/` and item `/item/:id` render with strict CSP
  const feed = await req('/', { cookie });
  expect(feed.status).toBe(200);
  expect(feed.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(await feed.text()).toContain('jasmin pearl tea');

  const item = await req(`/item/${added.id}`, { cookie });
  expect(item.status).toBe(200);
  expect(item.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(await item.text()).toContain('jasmin pearl tea');
  await core.close();
});

test('5. privacy: an external-models-off item is never sent to a model', async () => {
  const store = await borrowStore();
  const sent: { to: string; topic?: string; body: string }[] = [];
  const bus: CoreBus = {
    async send(to, body, opt) { sent.push({ to, topic: opt?.topic, body }); return 'm' + sent.length; },
    async call() { throw new Error('no call'); },
    async bigfileGet() { return new Uint8Array(); },
  };
  const core = await Core.open(S, bus, () => {}, store);
  await core.connectors.ensureSource('private-mail', 'mail', 'owner', {}, { external_models: false, accepts_research: false });
  const { ingest } = await import('./ingest/ingest');
  const res = await ingest(store, {
    kind: 'mail',
    source: 'private-mail',
    sourceKey: 'msg-1',
    title: 'Tax return',
    text: 'Strictly local private content',
    original: new TextEncoder().encode('Strictly local private content'),
  }, { name: 'private-mail', owner: 'owner', visibility: 'private', externalModels: false, acceptsResearch: false }, { maxOriginalBytes: 1e6 });

  await core.worker.tick();
  await store.jobs.add(res.id!, 'enrich');
  await core.worker.tick();
  expect(sent).toEqual([]);
  await core.close();
});
