// Web sessions survive a restart of #memex/web and last a fixed 30 days (H33). The file keeps only
// hashes; a revoked token ends its sessions on the next request; form tokens do not survive a restart.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../storage/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { Sessions } from './sessions';
import { sha256 } from '../access/access';

const DAY = 864e5;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'memex-sessions-')); dirs.push(d); return d; };
const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const file = join(tmp(), 'work', 'web-sessions.json');
  const clock = { t: Date.parse('2026-12-01T00:00:00Z') };
  const logs: string[] = [];
  /** One start of #memex/web: a new WebUi on the same file, as after a restart. */
  const start = () => {
    const ui = new WebUi(relay, false, 't', { sessionsFile: file, now: () => clock.t, log: m => logs.push(m) });
    const h = gateway({ relay, allowedHosts: ['localhost'], ui: ui.handle });
    return (path: string, init: RequestInit & { sid?: string } = {}) => {
      const headers = new Headers(init.headers);
      headers.set('host', 'localhost:7377');
      if (init.sid) headers.set('cookie', `mx_s=${init.sid}`);
      return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
    };
  };
  const issue = async (name: string) => JSON.parse((await core.command({ from: 'parf', body: `token issue ${name} admin`, message_id: name }))!) as { token: string; id: string };
  const login = async (req: ReturnType<typeof start>, token: string) => {
    const r = await req('/login', { method: 'POST', body: new URLSearchParams({ token }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(r.status).toBe(303);
    const c = r.headers.get('set-cookie')!;
    return { sid: c.match(/^mx_s=([^;]+)/)![1], cookie: c };
  };
  const signedIn = async (req: ReturnType<typeof start>, sid: string) => (await req('/', { sid })).status === 200;
  return { core, file, clock, logs, start, issue, login, signedIn };
}

test('a session survives a restart; the cookie and the session last a fixed 30 days', async () => {
  const { core, clock, start, issue, login, signedIn } = await setup();
  const { token } = await issue('boss');
  const { sid, cookie } = await login(start(), token);
  expect(cookie).toContain(`Max-Age=${30 * 86400}`);
  expect(cookie).toContain('HttpOnly');
  expect(await signedIn(start(), sid)).toBe(true);                 // restarted
  clock.t += 29 * DAY;
  const again = start();
  expect(await signedIn(again, sid)).toBe(true);                    // used on day 29: not extended
  clock.t += DAY + 1000;
  expect(await signedIn(again, sid)).toBe(false);
  expect(await signedIn(start(), sid)).toBe(false);
  await core.close();
});

const tokenSecret = (tok: string): string => {
  const m = tok.match(/^(?:mmx|mx)_[0-9a-f]{8}_(.+)$/);
  expect(m).toBeTruthy();
  return m![1];
};

test('the file holds only hashes, is 0600, and is written atomically', async () => {
  const { core, file, start, issue, login } = await setup();
  const { token } = await issue('boss');
  const { sid } = await login(start(), token);
  const raw = readFileSync(file, 'utf8');
  expect(raw).not.toContain(sid);
  expect(raw).not.toContain(token);
  expect(raw).not.toContain(tokenSecret(token));
  const d = JSON.parse(raw);
  expect(Object.keys(d.sessions)).toEqual([sha256(sid)]);
  expect(d.sessions[sha256(sid)]).toMatchObject({ hash: sha256(token), who: { name: 'boss', role: 'admin' } });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(join(file, '..'))).toEqual(['web-sessions.json']);   // no temporary file left
  await core.close();
});

test('a token whose base64url secret starts with "_" signs in cleanly and keeps only hashes on disk', async () => {
  const { core, file, start, issue, login, signedIn } = await setup();
  const { id } = await issue('underscore-boss');
  const tok = `mmx_${id}__leading_underscore_secret_123456`;
  await core.store.db.query(`update tokens set hash=$2 where id=$1`, [id, sha256(tok)]);
  const { sid } = await login(start(), tok);
  expect(await signedIn(start(), sid)).toBe(true);
  const raw = readFileSync(file, 'utf8');
  expect(raw).not.toContain(tok);
  expect(raw).not.toContain(tokenSecret(tok));
  await core.close();
});

test('revoking a token ends its sessions on the next request, also after a restart; other sessions stay', async () => {
  const { core, file, start, issue, login, signedIn } = await setup();
  const boss = await issue('boss'); const other = await issue('other');
  const req = start();
  const a = await login(req, boss.token); const b = await login(req, other.token);
  await core.command({ from: 'parf', body: `token revoke ${boss.id}`, message_id: 'r' });
  const r = await req('/', { sid: a.sid });
  expect(r.headers.get('location')).toBe('/login');
  expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).sessions)).toEqual([sha256(b.sid)]);
  expect(await signedIn(start(), a.sid)).toBe(false);
  expect(await signedIn(start(), b.sid)).toBe(true);
  await core.close();
});

test('logout ends the session for good; expired sessions leave the file; a form from before a restart fails once', async () => {
  const { core, file, clock, start, issue, login, signedIn } = await setup();
  const { token } = await issue('boss');
  const req = start();
  const old = await login(req, token);
  clock.t += 31 * DAY;
  const cur = await login(req, token);                                   // signing in again prunes the expired one
  expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).sessions)).toEqual([sha256(cur.sid)]);
  expect(await signedIn(req, old.sid)).toBe(false);
  // a form token made before the restart: refused once, a fresh one works
  const page = await (await req('/', { sid: cur.sid })).text();
  const f = page.match(/action="\/logout"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  const req2 = start();
  const post = (r: typeof req2, form: string) => r('/logout', { method: 'POST', sid: cur.sid, body: new URLSearchParams({ _f: form }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  expect((await post(req2, f)).status).toBe(403);
  const fresh = (await (await req2('/', { sid: cur.sid })).text()).match(/action="\/logout"[^>]*><input type=hidden name=_f value="([0-9a-f]+)"/)![1];
  expect((await post(req2, fresh)).headers.get('location')).toBe('/login');
  expect(JSON.parse(readFileSync(file, 'utf8')).sessions).toEqual({});
  expect(await signedIn(start(), cur.sid)).toBe(false);
  await core.close();
});

test('a damaged or odd file is not trusted: everyone signs in again, and the next sign-in writes a good one', async () => {
  const dir = tmp(); const file = join(dir, 'web-sessions.json');
  const logs: string[] = [];
  writeFileSync(file, '{not json');
  expect(new Sessions(file, Date.now, m => logs.push(m)).size).toBe(0);
  expect(logs[0]).toContain('not readable');
  const t = Date.now();
  writeFileSync(file, JSON.stringify({ v: 1, sessions: {
    ['a'.repeat(64)]: { hash: 'b'.repeat(64), who: null, expires: t + DAY },         // kept
    ['c'.repeat(64)]: { hash: 'd'.repeat(64), who: null, expires: t - 1 },           // expired
    raw_session_id: { hash: 'e'.repeat(64), who: null, expires: t + DAY },             // not a hash
    ['f'.repeat(64)]: { hash: 'mx_raw_token', who: null, expires: t + DAY },          // not a hash
  } }));
  const s = new Sessions(file, () => t);
  expect(s.size).toBe(1);
  s.add('new-session', '1'.repeat(64), null);
  expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).sessions).sort()).toEqual(['a'.repeat(64), sha256('new-session')].sort());
  // a newer reading of who (from /me) is kept across a restart
  s.refresh('new-session', { name: 'boss', role: 'admin' });
  expect(new Sessions(file, () => t).get('new-session')!.who).toEqual({ name: 'boss', role: 'admin' });
  // no file configured: memory only, nothing written
  const mem = new Sessions('');
  mem.add('x', '2'.repeat(64), null);
  expect(mem.get('x')).toBeTruthy();
});

test('settings: the sessions file is in the web agent\'s work directory', () => {
  expect(loadSettings({ AGENT_BUS_NAME: '#memex/web@t', AGENT_BUS_WORK: '/w' }).webSessions).toBe('/w/web-sessions.json');
  expect(loadSettings({ AGENT_BUS_NAME: '#memex/web@t' }).webSessions).toBe('');
});
