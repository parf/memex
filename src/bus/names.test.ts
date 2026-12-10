// M27 tests: memex under bare (`#memex`) and qualified (`#memex@<realm>`) local names. Every case
// runs with the core under each spelling and the peer under each spelling; a peer of another realm
// is always refused or kept apart. Realms are placeholders.
import { test, expect, describe, afterAll } from 'bun:test';
import { sharedStore, until } from '../test/db';
import { loadSettings, withLocalRealm, requireLocalRealm, type Settings } from '../core/config';
import { Core, type CoreBus } from './core';
import { handleExecutorMessage, type Doors, type InMessage } from './executor';
import { LocalNames, parseName } from './names';
import { reconcileSchedules, type ScheduleRow } from './schedules';
import { FOLDER_OK } from '../connectors/folder';
import { coreName } from '../cli/cli';
import { sha256 } from '../access/access';

const db = sharedStore();
afterAll(() => db.close());

const REALM = 'example';
const FOREIGN = 'elsewhere.example';
type Spelling = 'bare' | 'qualified';
const SPELLINGS: Spelling[] = ['bare', 'qualified'];
const as = (name: string, sp: Spelling) => (sp === 'bare' ? name : `${name}@${REALM}`);
const foreign = (name: string) => `${name}@${FOREIGN}`;

/** Settings as bin/memex.ts makes them: a bare-named process learns the realm from the daemon. */
function settings(sp: Spelling, cfg: Record<string, unknown> = {}, role = '#memex', env: Record<string, string> = {}): Settings {
  const s = loadSettings({ AGENT_BUS_NAME: as(role, sp), AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', workers: 2, ...cfg }), ...env });
  return withLocalRealm(s, REALM);
}

const msg = (from: string, body: string, extra: Partial<InMessage> = {}): InMessage => ({ from, body, message_id: 'x' + Math.random(), ...extra });

const doors: Doors = {
  async decide(model) { return { answers: { route: { choice: 'note' }, category: { choice: 'ai' } }, cost: 0.0005, model, messageId: 'd1' }; },
  async chat(model) { return { text: JSON.stringify({ title: 'Tea', summary: 'About tea.', tags: ['tea'] }), citations: [], cost: 0.001, model, messageId: 'c2' }; },
  async embed(model, input) { return { vectors: input.map((_, i) => [1, 0.5, i * 0.01, 0.2]), cost: 0.0001, model, messageId: 'e1' }; },
  async fetch(url) { return { page: { url, final_url: url, status: 200, title: 'T', text: 'x', fetched_at: '2026-12-02T00:00:00Z', etag: null, last_modified: null, content_type: 'text/html' }, messageId: 'f1' }; },
};

/**
 * A fake bus. Executors run in process; they answer under `execSpelling` (or a foreign realm), and
 * see the core's jobs under `coreAs` (the spelling the daemon shows the core's name in).
 */
function fakeBus(o: { execAs?: Spelling | 'foreign'; coreAs?: Spelling } = {}) {
  const pending: Promise<void>[] = [];
  const sent: { to: string; body: string; topic?: string; tag?: string }[] = [];
  let core!: Core;
  let n = 0;
  const roleOf = (to: string) => ({ '#memex/triage': 'triage', '#memex/enrich': 'enrich', '#memex/research': 'research' } as const)[parseName(to).base as '#memex/triage'] ?? null;
  const bus: CoreBus = {
    async send(to, body, opt) {
      const id = `m${++n}`;
      sent.push({ to, body, topic: opt?.topic, tag: opt?.tag });
      const role = roleOf(to);
      if (role) pending.push((async () => {
        const exec = settings(o.coreAs ?? 'qualified', {}, `#memex/${role}`);
        const answer = await handleExecutorMessage(role, exec.core, doors, msg(as('#memex', o.coreAs ?? 'qualified'), body, { topic: opt?.topic, message_id: id }),
          exec.embedModel, new LocalNames(exec.localRealm));
        const from = o.execAs === 'foreign' ? foreign(`#memex/${role}`) : as(`#memex/${role}`, o.execAs ?? 'qualified');
        if (answer !== null) await core.onReply(msg(from, answer, { topic: opt?.topic }));
      })());
      return id;
    },
    async call() { throw new Error('no calls here'); },
    async bigfileGet() { return new TextEncoder().encode('big'); },
  };
  return { bus, sent, setCore: (c: Core) => { core = c; }, settle: async () => { while (pending.length) await Promise.all(pending.splice(0)); } };
}

async function start(sp: Spelling, cfg: Record<string, unknown> = {}, o: Parameters<typeof fakeBus>[0] = {}) {
  const f = fakeBus(o);
  const core = await Core.open(settings(sp, cfg), f.bus, () => {}, await db.open());
  f.setCore(core);
  return { core, f };
}

test('the helper: bare and local-qualified are one name; another realm, an unknown realm and an empty realm are not', () => {
  const n = new LocalNames(REALM);
  expect(n.same('#memex', `#memex@${REALM}`)).toBe(true);
  expect(n.same(' #MEMEX@Example ', '#memex')).toBe(true);
  expect(n.same('#memex', foreign('#memex'))).toBe(false);
  expect(n.same(`#memex@${REALM}`, foreign('#memex'))).toBe(false);
  expect(n.same('#memex', '#memex/web')).toBe(false);
  expect(n.same('#memex', '#memex@')).toBe(false);
  expect(n.same('', '')).toBe(false);
  expect(n.isLocal('#memex')).toBe(true);
  expect(n.isLocal(foreign('#memex'))).toBe(false);
  expect(n.spellings('#claude/x')).toEqual(['#claude/x', `#claude/x@${REALM}`]);
  expect(n.spellings(`#claude/x@${REALM}`)).toEqual([`#claude/x@${REALM}`, '#claude/x']);
  expect(n.spellings(foreign('#claude/x'))).toEqual([foreign('#claude/x')]);
  expect(n.set(['#memex/triage']).has(`#memex/triage@${REALM}`)).toBe(true);
  expect(n.set(['#memex/triage']).has(foreign('#memex/triage'))).toBe(false);
  // the local realm is never learnt from the incoming name: unknown means a bare name stays apart
  const unknown = new LocalNames('');
  expect(unknown.same('#memex', foreign('#memex'))).toBe(false);
  expect(unknown.same('#memex', `#memex@${REALM}`)).toBe(false);
  expect(unknown.same('#memex', '#memex')).toBe(true);
  expect(unknown.same(foreign('#memex'), foreign('#memex'))).toBe(true);
});

describe.each(SPELLINGS)('started as %s', sp => {
  test('every instance starts; the work and data directories and the derived names do not depend on the spelling', () => {
    for (const [role, want] of [['#memex', 'core'], ['#memex/triage', 'triage'], ['#memex/research', 'research'], ['#memex/enrich', 'enrich'], ['#memex/web', 'web']] as const) {
      const s = settings(sp, {}, role, { AGENT_BUS_WORK: '/w' });
      expect(s.role).toBe(want);
      expect(s.localRealm).toBe(REALM);
      expect(s.dataDir).toBe('/w/db');
      expect(s.backupDir).toBe('/w/backups');
      const n = new LocalNames(s.localRealm);
      expect(n.same(s.core, '#memex')).toBe(true);
      expect(n.same(s.web, `#memex/web@${REALM}`)).toBe(true);
      expect(n.same(s.chatIn, '#memex/chat.in')).toBe(true);
    }
    // a qualified name keeps its own realm; the daemon's answer does not override it
    expect(withLocalRealm(loadSettings({ AGENT_BUS_NAME: `#memex@${REALM}` }), FOREIGN).localRealm).toBe(REALM);
    expect(() => loadSettings({ AGENT_BUS_NAME: '#memex@' })).toThrow();
    expect(() => loadSettings({ AGENT_BUS_NAME: '#other' })).toThrow();
  });

  describe.each(SPELLINGS)('peer as %s', peer => {
    test('mail, folder and chat ingest from the upstream agent; another realm\'s agent has no source', async () => {
      const { core } = await start(sp, { imap_agent: as('#imap/a', sp === 'bare' ? 'qualified' : 'bare'), mail_folder: 'memex' });
      await core.connectors.ensureSource('notes', 'folder', 'owner', { filescan_agent: as('#filescan/notes', 'qualified'), root: 'notes' });
      await core.connectors.ensureSource('team', 'chat', 'owner', { agent: as('#telegram/o', 'bare'), channel: '-100' });
      const RAW = ['Message-ID: <m1@example.test>', 'From: Test Person <person@example.test>', 'Subject: Hello', 'Date: Wed, 02 Dec 2026 12:00:00 +0000',
        'Content-Type: text/plain; charset=utf-8', '', 'first text'].join('\r\n');
      const change = JSON.stringify({ change: 'created', path: 'a/tea.md', size: 20, text: '# Tea\nGreen tea notes' });
      const chat = JSON.stringify({ chat: '-100', chat_name: 'Team', user: 5, user_name: '@ann', text: 'hello team, oolong for all', message_id: 42 });

      await core.inbox('mail', msg(as('#imap/a', peer), RAW, { topic: 'imap' }));
      expect(await core.inbox('folder', msg(as('#filescan/notes', peer), change, { topic: 'filescan' }))).toBe(FOLDER_OK);
      await core.inbox('chat', msg(as('#telegram/o', peer), chat, { topic: 'telegram', tag: '-100' }));
      const kinds = (await core.store.db.query<{ source: string }>(`select source from items order by id`)).rows.map(r => r.source);
      expect(kinds).toEqual(['mail', 'notes', 'team']);

      await core.inbox('mail', msg(foreign('#imap/a'), RAW.replace('<m1@', '<m2@'), { topic: 'imap' }));
      expect(await core.inbox('folder', msg(foreign('#filescan/notes'), change, { topic: 'filescan' }))).toMatch(/^error/);
      await core.inbox('chat', msg(foreign('#telegram/o'), chat.replace('42', '43'), { topic: 'telegram', tag: '-100' }));
      expect((await core.store.db.query(`select id from items`)).rows.length).toBe(3);
      await core.close();
    });

    test('owner replies from the chat agent decide; the same agent of another realm is ignored', async () => {
      const { core, f } = await start(sp, { ask_agent: as('#telegram/o', sp), ask_chat: '-100' });
      const id = JSON.parse((await core.command(msg('parf', 'add an odd line')))!).id as number;
      await core.store.items.setRoute(id, 'unclear', { label: 'note' });
      expect(await core.askUnclear()).toBe(1);
      const re = `m${f.sent.findIndex(x => x.topic === 'memex-ask') + 1}`;
      expect(await core.onReply(msg(foreign('#telegram/o'), '[parf (TG)] junk', { re }))).toEqual({ answer: null, ignored: true });
      expect(await core.command(msg(foreign('#telegram/o'), '[parf (TG)] junk', { re }))).not.toContain('→ junk');
      expect(await core.onReply(msg(as('#telegram/o', peer), '[parf (TG)] junk', { re }))).toEqual({ answer: `✅ #${id} → junk`, ignored: false });
      await core.close();
    });

    test('web relay: the endpoint\'s request runs as the token; the endpoint of another realm is just an agent', async () => {
      const { core } = await start(sp);
      await core.command(msg('parf', 'add oolong tea notes'));
      const boss = JSON.parse((await core.command(msg('parf', 'token issue boss admin')))!);
      const req = JSON.stringify({ token_hash: sha256(boss.token), surface: 'web', op: 'search', args: { q: 'oolong' } });
      const r = JSON.parse((await core.command(msg(as('#memex/web', peer), req)))!);
      expect(r.ok).toBe(true);
      expect(r.data.length).toBe(1);
      expect((await core.store.access.auditLog(5)).length).toBe(1);   // only the token issue
      expect(await core.command(msg(foreign('#memex/web'), req))).not.toStartWith('{"ok":true');
      await core.close();
    });

    test('job results from the executors are applied under either spelling; from another realm they are not', async () => {
      for (const execAs of [peer, 'foreign'] as const) {
        const { core, f } = await start(sp, {}, { execAs, coreAs: sp });
        await core.command(msg('parf', 'add green tea note'));
        for (let i = 0; i < 6; i++) {
          await core.worker.tick();
          await f.settle();
          const ready = await core.store.db.query<{ n: number }>(`select count(*)::int n from jobs where state in ('ready','running')`);
          if (!ready.rows[0].n) break;
          await Bun.sleep(5);
          await f.settle();
        }
        const done = (await core.store.db.query<{ n: number }>(`select count(*)::int n from jobs where step='triage' and state='done'`)).rows[0].n;
        expect(done).toBe(execAs === 'foreign' ? 0 : 1);
        await core.close();
      }
    });

    test('executors take jobs from the core under either spelling; a #memex of another realm is refused', async () => {
      const exec = settings(sp, {}, '#memex/triage');
      const names = new LocalNames(exec.localRealm);
      const job = JSON.stringify({ job: 5, step: 'triage', attempt: 1, payload: {} });
      const ok = await handleExecutorMessage('triage', exec.core, doors, msg(as('#memex', peer), job, { topic: 'job:5' }), 'e', names);
      expect(ok).not.toBe('error: only #memex sends jobs here');
      expect(await handleExecutorMessage('triage', exec.core, doors, msg(foreign('#memex'), job, { topic: 'job:5' }), 'e', names)).toBe('error: only #memex sends jobs here');
    });

    test('a saved grant applies under either spelling of the agent; not to the agent of another realm', async () => {
      const { core } = await start(sp);
      const r = JSON.parse((await core.command(msg('parf', 'add my private plan')))!);
      // D57: the agent reads through a group its grant names
      await core.store.groups.create('team', '', 'owner'); await core.store.groups.shareItem(r.id, 'team', 'owner');
      await core.store.access.setGrant(as('#claude/x', sp), 'owner', { groups: ['team'], add: false, research: false }, 'owner');
      expect(JSON.parse((await core.command(msg(as('#claude/x', peer), `get ${r.id}`)))!)).toMatchObject({ id: r.id });
      expect(await core.command(msg(foreign('#claude/x'), `get ${r.id}`))).toMatch(/^error: get needs a grant/);   // another realm: no grant
      expect((await core.store.access.principals()).map(p => p.name)).toEqual([as('#claude/x', sp)]);   // nothing rewritten
      await core.close();
    });

    test('schedule firings from the local bus under either spelling; not from another realm; own echoes are not answers', async () => {
      const { core } = await start(sp, { backup_dir: '' });
      const seen: string[] = [];
      const orig = core.schedule.bind(core);
      core.schedule = async n => { seen.push(n); return orig(n); };
      await core.command(msg(as('#bus', peer), 'rescan', { topic: 'schedule' }));
      await core.command(msg(foreign('#bus'), 'rescan', { topic: 'schedule' }));
      expect(seen).toEqual(['rescan']);
      expect(core.matchesReply({ from: as('#memex', peer), topic: 'job:1' })).toBe(false);
      expect(core.matchesReply({ from: foreign('#memex'), topic: 'job:1' })).toBe(true);
      expect(core.matchesReply({ from: as('#memex/triage', peer), topic: 'job:1' })).toBe(true);
      await core.close();
    });

    test('schedules registered under one spelling are reconciled by identity: no second copy, no rewrite', async () => {
      const self = as('#memex', sp);
      const wanted = { backup: '17 3 * * *', rescan: '29 4 * * *' };
      const rows: ScheduleRow[] = [
        { id: '1', target: as('#memex', peer), body: 'backup', expr: '17 3 * * *', enabled: true },
        { id: '2', target: as('#memex', peer), body: 'rescan', expr: '0 4 * * *', enabled: true },
        { id: '3', target: foreign('#memex'), body: 'backup', expr: '17 3 * * *', enabled: true },
      ];
      const calls: string[] = [];
      const store = {
        list: async () => rows,
        add: async (s: any) => { calls.push(`add ${s.body} ${s.target}`); },
        edit: async (id: string, s: any) => { calls.push(`edit ${id} ${s.expr} ${s.target}`); },
      };
      expect(await reconcileSchedules(store, self, wanted, new LocalNames(REALM))).toEqual({ added: [], changed: ['rescan'] });
      expect(calls).toEqual([`edit 2 29 4 * * * ${as('#memex', peer)}`]);   // the target keeps its spelling
      rows[1].expr = '29 4 * * *';
      calls.length = 0;
      await reconcileSchedules(store, self, wanted, new LocalNames(REALM));
      expect(calls).toEqual([]);                                             // a second start changes nothing
      // only another realm's schedules: ours are added under our own spelling
      const theirs = [rows[2]];
      calls.length = 0;
      await reconcileSchedules({ ...store, list: async () => theirs }, self, { backup: '17 3 * * *' }, new LocalNames(REALM));
      expect(calls).toEqual([`add backup ${self}`]);
    });
  });
});

test('a bare start that does not know its realm adds no second copy of a qualified schedule', async () => {
  const calls: string[] = [];
  const store = {
    list: async () => [{ id: '1', target: `#memex@${REALM}`, body: 'backup', expr: '17 3 * * *', enabled: true }],
    add: async (s: any) => { calls.push(`add ${s.body}`); },
    edit: async (id: string) => { calls.push(`edit ${id}`); },
  };
  expect(await reconcileSchedules(store, '#memex', { backup: '17 3 * * *', rescan: '29 4 * * *' }, new LocalNames(''))).toMatchObject({ added: [], changed: [], skipped: 'realm not known' });
  expect(calls).toEqual([]);
  // nothing registered at all: a first start adds
  await reconcileSchedules({ ...store, list: async () => [] }, '#memex', { backup: '17 3 * * *' }, new LocalNames(''));
  expect(calls).toEqual(['add backup']);
});

test('a grant saved under both spellings: the spelling the sender used wins', async () => {
  const core = await Core.open(settings('bare'), fakeBus().bus, () => {}, await db.open());
  const r = JSON.parse((await core.command(msg('parf', 'add my private plan')))!);
  await core.store.groups.create('team', '', 'owner'); await core.store.groups.shareItem(r.id, 'team', 'owner');
  await core.store.access.setGrant('#claude/x', 'owner', { groups: ['team'], add: false, research: false }, 'owner');
  await core.store.access.setGrant(`#claude/x@${REALM}`, 'owner', { groups: [], add: false, research: false }, 'owner');
  expect(JSON.parse((await core.command(msg('#claude/x', `get ${r.id}`)))!)).toMatchObject({ id: r.id });
  expect(await core.command(msg(`#claude/x@${REALM}`, `get ${r.id}`))).toMatch(/^error: no item/);
  await core.close();
});

test('a bare start whose bus status has no realm stops; a qualified start keeps its own realm', () => {
  const bare = loadSettings({ AGENT_BUS_NAME: '#memex' });
  expect(() => requireLocalRealm(bare, undefined)).toThrow('status.realm is missing');
  expect(() => requireLocalRealm(bare, '  ')).toThrow('status.realm');
  expect(() => requireLocalRealm(loadSettings({ AGENT_BUS_NAME: '#memex/triage' }), null, 'status failed: down')).toThrow('status.realm: status failed: down');
  expect(requireLocalRealm(bare, REALM).localRealm).toBe(REALM);
  expect(requireLocalRealm(loadSettings({ AGENT_BUS_NAME: `#memex@${REALM}` }), undefined).localRealm).toBe(REALM);
});

test('the CLI talks to #memex unless MEMEX_CORE says otherwise', () => {
  expect(coreName({})).toBe('#memex');
  expect(coreName({ MEMEX_CORE: '' })).toBe('#memex');
  expect(coreName({ MEMEX_CORE: `#memex@${REALM}` })).toBe(`#memex@${REALM}`);
});

test('M27 SDK 1.1.9: expectName bare spelling succeeds via /lookup; 404/403 on lookup throws IdentityMismatch', async () => {
  const { Bus, IdentityMismatch } = await import('ai-agent-bus-sdk');
  let lookupMode: 'match' | 'not-found' | 'forbidden' = 'match';
  const stub = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === '/identity') return Response.json({ protocol: 1, protocol_min: 1 });
      if (u.pathname === '/status') return Response.json({ you: `#memex@${REALM}`, realm: REALM });
      if (u.pathname === '/lookup') {
        if (lookupMode === 'match' && u.searchParams.get('name') === '#memex') {
          return Response.json({ name: `#memex@${REALM}` });
        }
        if (lookupMode === 'forbidden') return Response.json({ error: 'forbidden' }, { status: 403 });
        return Response.json({ error: 'not found' }, { status: 404 });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const addr = `http://127.0.0.1:${stub.port}`;
  try {
    // 1. Bare expectName matches registered qualified name via /lookup
    const okBus = Bus.connect({ expectName: '#memex', addr, token: 'test-tok', timeout: 5000 });
    expect(await okBus.whoami()).toEqual({ you: `#memex@${REALM}` });
    await okBus.close();

    // 2. 404 on /lookup -> IdentityMismatch
    lookupMode = 'not-found';
    const nfBus = Bus.connect({ expectName: '#memex', addr, token: 'test-tok', timeout: 5000 });
    await expect(nfBus.whoami()).rejects.toBeInstanceOf(IdentityMismatch);
    await nfBus.close();

    // 3. 403 on /lookup -> IdentityMismatch
    lookupMode = 'forbidden';
    const fbBus = Bus.connect({ expectName: '#memex', addr, token: 'test-tok', timeout: 5000 });
    await expect(fbBus.whoami()).rejects.toBeInstanceOf(IdentityMismatch);
    await fbBus.close();
  } finally {
    stub.stop(true);
  }
});

test('M27 SDK 1.1.9: other spelling of own name is delivered to serve handler; exact own echo of pending call is intercepted', async () => {
  const { Bus } = await import('ai-agent-bus-sdk');
  const queue: Record<string, unknown>[] = [];
  const sent: { to: string; body: string; re?: string; receipt?: string; tag?: string; topic?: string }[] = [];
  let nextId = 1;
  let pendingCallTag = '';
  let pendingCallMsgId = '';

  const stub = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === '/identity') return Response.json({ protocol: 1, protocol_min: 1 });
      if (u.pathname === '/status') return Response.json({ you: `#memex@${REALM}`, realm: REALM });
      if (u.pathname === '/lookup') return Response.json({ name: `#memex@${REALM}` });
      if (u.pathname === '/send') {
        const body = await req.json() as any;
        const message_id = `m-${nextId++}`;
        sent.push(body);
        // When bus.call() sends a request to #peer, enqueue an exact own echo (from === you, same tag & message_id)
        // followed by the peer's answer, plus an incoming message from the OTHER spelling (#memex)
        if (body.to === '#peer') {
          pendingCallTag = body.tag;
          pendingCallMsgId = message_id;
          queue.push(
            // Exact own echo of the pending call (same from === #memex@realm, same tag, same message_id)
            { message_id: pendingCallMsgId, from: `#memex@${REALM}`, to: '#peer', topic: body.topic ?? '', tag: pendingCallTag, body: body.body },
            // Answer to the pending call
            { message_id: `ans-${nextId++}`, from: '#peer', to: `#memex@${REALM}`, topic: body.topic ?? '', tag: pendingCallTag, re: pendingCallMsgId, body: 'peer-ok' },
            // Separate message from the OTHER spelling (#memex, bare) — must NOT be dropped as an own echo
            { message_id: `other-${nextId++}`, from: '#memex', to: `#memex@${REALM}`, topic: 'cmd', body: 'status' },
          );
        }
        return Response.json({ message_id, readers: 1 });
      }
      if (u.pathname === '/consume') {
        const wantTag = u.searchParams.get('tag');
        const idx = queue.findIndex(m => !wantTag || m.tag === wantTag);
        const next = idx >= 0 ? queue.splice(idx, 1)[0] : null;
        if (!next) { await Bun.sleep(5); return new Response(null, { status: 204 }); }
        return Response.json(next);
      }
      return new Response('not found', { status: 404 });
    },
  });

  const addr = `http://127.0.0.1:${stub.port}`;
  const bus = Bus.connect({ expectName: '#memex', addr, token: 'test-tok', timeout: 5000 });
  const received: { from: string; body: string; id: string }[] = [];
  let resolveOther!: () => void;
  const gotOther = new Promise<void>(r => { resolveOther = r; });

  await bus.whoami();
  const serving = bus.serve(async m => {
    received.push({ from: m.from, body: m.body, id: m.message_id });
    if (m.from === '#memex') resolveOther();
    return 'handled';
  }, { workers: 1 });
  await Bun.sleep(30);

  try {
    const answer = await bus.call('#peer', 'ping', { timeout: 5000 });
    expect(answer.kind).toBe('answer');
    if (answer.kind === 'answer') expect(answer.message.body).toBe('peer-ok');
    await until(() => received.some(r => r.from === '#memex' && r.body === 'status'), 2000);
    // Other spelling (#memex) reached the serve handler; exact own echo of pending call did NOT
    expect(received.some(r => r.from === '#memex' && r.body === 'status')).toBe(true);
    expect(received.some(r => r.id === pendingCallMsgId)).toBe(false);
  } finally {
    bus.stop();
    await serving;
    await bus.close();
    stub.stop(true);
  }
});

test('M24 & M19: bin/memex.ts WANTED schedules cover every SCHEDULES name with valid cron (ask hourly, digest daily)', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { SCHEDULES } = await import('./core');
  const src = readFileSync(resolve(import.meta.dir, '../../bin/memex.ts'), 'utf8');
  const block = src.match(/const WANTED[\s\S]*?=\s*\{([\s\S]*?)\};/)?.[1] ?? '';
  const map: Record<string, string> = {};
  for (const m of block.matchAll(/['"]?([a-z-]+)['"]?\s*:\s*'([^']+)'/g)) map[m[1]] = m[2];
  for (const name of SCHEDULES) {
    expect(map[name], `schedule "${name}" must have a cron expression`).toBeDefined();
    expect(map[name].trim().split(/\s+/)).toHaveLength(5);
  }
  // ask is hourly (minute * * * *), digest is daily (minute hour * * *)
  expect(map.ask).toMatch(/^\d+\s+\*\s+\*\s+\*\s+\*$/);
  expect(map.digest).toMatch(/^\d+\s+\d+\s+\*\s+\*\s+\*$/);
});

test('M12: Bus.serve reply on the return route carries the sender, topic and tag back', async () => {
  const { Bus } = await import('ai-agent-bus-sdk');
  const sent: { to: string; topic?: string; tag?: string; body: string }[] = [];
  let delivered = false;
  const stub = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === '/identity') return Response.json({ protocol: 1, protocol_min: 1 });
      if (u.pathname === '/status') return Response.json({ you: `#memex@${REALM}`, realm: REALM });
      if (u.pathname === '/lookup') return Response.json({ name: `#memex@${REALM}` });
      if (u.pathname === '/consume') {
        if (!delivered) {
          delivered = true;
          return Response.json({ message_id: 'req-1', from: 'parf', to: `#memex@${REALM}`, topic: 'cmd', tag: 'req-tag', body: 'status' });
        }
        await Bun.sleep(5);
        return new Response(null, { status: 204 });
      }
      if (u.pathname === '/send') {
        const b = await req.json() as any;
        sent.push({ to: b.to, topic: b.topic, tag: b.tag, body: b.body || b.text });
        return Response.json({ message_id: 'rep-1', readers: 1 });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const bus = Bus.connect({ expectName: '#memex', addr: `http://127.0.0.1:${stub.port}`, token: 't', timeout: 5000 });
  await bus.whoami();
  const serving = bus.serve(async m => `ok:${m.body}`, { workers: 1 });
  try {
    await until(() => sent.some(s => s.body === 'ok:status'), 2000);
    const reply = sent.find(s => s.body === 'ok:status')!;
    expect(reply).toMatchObject({ to: 'parf', topic: 'cmd', tag: 'req-tag', body: 'ok:status' });
  } finally {
    bus.stop();
    await serving;
    await bus.close();
    stub.stop(true);
  }
});
