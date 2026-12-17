// Access tests (M11, M1 access acceptance).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Access, may, sha256 } from './access';
import type { NewItem } from '../storage/items';

const enc = (s: string) => new TextEncoder().encode(s);
const it = (k: string, owner = 'owner', visibility = 'private'): NewItem => ({ kind: 'note', source: 'note', sourceKey: k, contentHash: k, title: k, body: 'tea ' + k,
  owner, visibility, trust: 'trusted', original: { bytes: enc(k), truncated: false } });

test('a new client token sees nothing private until widened, and is refused admin operations', async () => {
  const s = await db.open();
  const a = new Access(s, 'owner');
  await s.items.store(it('p1'));
  const { token } = await a.issue('claude-code', 'client', 'MCP');
  expect(token).toMatch(/^mmx_[0-9a-f]{8}_/);
  const p = (await a.ofToken(token))!;
  expect(p).toMatchObject({ role: 'client', seesPrivate: false, mayResearch: false });
  expect(await s.items.count(p)).toBe(0);
  expect(may(p, 'search')).toBe(true);
  for (const op of ['purge', 'source', 'confirm', 'token', 'scope', 'trace', 'limit']) expect(may(p, op)).toBe(false);
  await s.access.setScope('claude-code', { sees_private: true });
  expect(await s.items.count((await a.ofToken(token))!)).toBe(1);
  await s.close();
});

test('a wrong or revoked token is refused; tokens are stored only as hashes', async () => {
  const s = await db.open();
  const a = new Access(s, 'owner');
  const { token, id } = await a.issue('feed-reader', 'reader');
  expect(await a.ofToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull();
  expect(await a.ofToken('garbage')).toBeNull();
  const raw = await s.db.query<{ hash: string }>(`select hash from tokens`);
  expect(JSON.stringify(raw.rows)).not.toContain(token);
  const r = (await a.ofToken(token))!;
  expect(may(r, 'feed')).toBe(true);
  expect(may(r, 'search')).toBe(false);
  expect(may(r, 'add')).toBe(false);
  await s.access.revoke(id);
  expect(await a.ofToken(token)).toBeNull();
  // legacy mx_ token still works until revoked, and stays revoked
  const legacyId = 'a1b2c3d4';
  const legacy = `mx_${legacyId}_${'L'.repeat(32)}`;
  await s.access.upsertPrincipal({ name: 'legacy-client', user_name: 'owner', role: 'client', sees_private: false, may_research: false });
  await s.access.addToken(legacyId, sha256(legacy), 'legacy-client', 'legacy');
  expect((await a.ofToken(legacy))?.name).toBe('legacy-client');
  await s.access.revoke(legacyId);
  expect(await a.ofToken(legacy)).toBeNull();
  await s.close();
});

test('bus senders (D57): a person is the admin; an agent with no grant is role none; a grant reads through groups only, never private', async () => {
  const s = await db.open();
  const a = new Access(s, 'owner');
  expect(await a.ofBusSender('parf')).toMatchObject({ role: 'admin', user: 'owner' });
  const ag = await a.ofBusSender('#claude/x@realm');
  expect(ag).toMatchObject({ role: 'none', seesPrivate: false, mayResearch: false });
  expect(may(ag, 'search')).toBe(false);
  expect(may(ag, 'purge')).toBe(false);
  // a hand-made row asking for private reads becomes a grant: never private (no read-all in D57), its flags kept
  await s.access.upsertPrincipal({ name: '#claude/x@realm', user_name: 'owner', role: 'agent', sees_private: true, may_research: true });
  expect(await a.ofBusSender('#claude/x@realm')).toMatchObject({ role: 'agent', grant: true, seesPrivate: false, mayResearch: true, mayAdd: false });
  await s.close();
});

test('hidden-item test: a second user\'s item is not found, counted or shown', async () => {
  const s = await db.open();
  const a = new Access(s, 'owner');
  await s.items.store(it('mine')); const h = await s.items.store(it('theirs', 'test-hidden'));
  const admin = await a.ofBusSender('parf');
  expect(await s.items.count(admin)).toBe(1);
  expect((await s.items.searchText(admin, 'tea')).length).toBe(1);
  expect(await s.items.get(admin, h.id)).toBeNull();
  expect(await s.items.originalBytes(admin, h.id)).toBeNull();
  await s.close();
});
