// API tests (M12): one door, the same rules on every surface; admin operations are audited and
// refused to others; error answers carry no content.
import { test, expect } from 'bun:test';
import { Store } from '../storage/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { Access } from '../access/access';
import { adminPrincipal, type Principal } from '../core/model';
import { Api } from './api';

async function setup() {
  const store = await Store.open(':memory:');
  const connectors = new Connectors(store, [noteConnector, linkConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  const access = new Access(store, 'owner');
  let limit = 1; let woke = 0;
  const api = new Api({ store, owner: 'owner', access, connectors, budget: new Budget(store, () => limit), maxOriginalBytes: 1 << 20,
    setDailyLimit: u => { limit = u; }, wake: () => { woke++; } });
  return { store, api, access, admin: adminPrincipal('owner'), woke: () => woke, limit: () => limit };
}

const client = (over: Partial<Principal> = {}): Principal => ({ name: 'claude-code', user: 'owner', role: 'client', seesPrivate: false, mayResearch: false, ...over });

test('add a note from a surface: stored once per add id, the surface recorded, the worker woken', async () => {
  const { api, admin, store, woke } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'green tea notes', add_id: 'a1' }, 'cli');
  expect(r).toMatchObject({ ok: true, data: { status: 'stored' } });
  const again: any = await api.call(admin, 'add', { text: 'green tea notes', add_id: 'a1' }, 'cli');
  expect(again.data.id).toBe(r.data.id);
  const it = await store.items.get(admin, r.data.id);
  expect(it).toMatchObject({ surface: 'cli', source: 'note', source_key: 'cli:a1' });
  expect(woke()).toBeGreaterThan(0);
  const g: any = await api.call(admin, 'get', { id: r.data.id });
  expect(g.data.originals.length).toBe(1);
  const o: any = await api.call(admin, 'original', { id: r.data.id });
  expect(o.data.text).toBe('green tea notes');
  await store.close();
});

test('a client sees nothing private and is refused admin operations; the refusal is audited without content', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'private plan' }, 'bus');
  const c = client();
  expect(await api.call(c, 'get', { id: r.data.id })).toMatchObject({ ok: false, error: 'not-found' });
  const s: any = await api.call(c, 'search', { q: 'plan' });
  expect(s.data.length).toBe(0);
  expect(await api.call(c, 'purge', { id: r.data.id })).toMatchObject({ ok: false, error: 'denied' });
  const log = await store.access.auditLog();
  expect(log[0]).toMatchObject({ principal: 'claude-code', op: 'denied', target: 'purge' });
  expect((await api.call(c, 'help')) as any).toMatchObject({ ok: true });
  expect(((await api.call(c, 'help')) as any).data.operations).not.toContain('purge');
  expect(await api.call(c, 'nope')).toMatchObject({ ok: false, error: 'bad-request' });
  await store.close();
});

test('research without the right leaves a suggestion (H25); the admin confirms it; audit has no text', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'quantum tea brewing secrets of the east' }, 'mcp');
  const c = client({ seesPrivate: true });
  const res: any = await api.call(c, 'research', { id: r.data.id });
  expect(res.data).toMatchObject({ research: 'suggested' });
  expect((await store.jobs.ofItem(r.data.id)).some(j => j.step === 'research')).toBe(false);
  const sug: any = await api.call(admin, 'suggestions');
  expect(sug.data.map((x: any) => x.id)).toContain(r.data.id);
  const conf: any = await api.call(admin, 'confirm', { suggestion: r.data.id });
  expect(conf.data).toMatchObject({ research: 'queued' });
  expect((await store.jobs.ofItem(r.data.id)).some(j => j.step === 'research')).toBe(true);
  const log = JSON.stringify(await store.access.auditLog());
  expect(log).toContain('"op":"research"');
  expect(log).not.toContain('quantum');
  await store.close();
});

test('mark, route (sticks), archive; bad arguments get short answers', async () => {
  const { api, admin, store } = await setup();
  const r: any = await api.call(admin, 'add', { text: 'a note' });
  expect(((await api.call(admin, 'mark', { id: r.data.id, starred: true })) as any).data).toMatchObject({ starred: true, read: false });
  expect(await api.call(admin, 'mark', { id: r.data.id })).toMatchObject({ ok: false, error: 'bad-request' });
  expect(await api.call(admin, 'route', { id: r.data.id, route: 'bogus' })).toMatchObject({ ok: false, error: 'bad-request' });
  await api.call(admin, 'route', { id: r.data.id, route: 'ignore' });
  expect(await store.items.setRoute(r.data.id, 'content', { by: 'model' }, false)).toBe(false);
  await api.call(admin, 'archive', { id: r.data.id });
  expect((await store.items.get(admin, r.data.id))!.archived_at).not.toBeNull();
  expect(await api.call(admin, 'get', { id: 'x' })).toMatchObject({ ok: false, error: 'bad-request', message: 'id must be a number' });
  await store.close();
});

test('sources: settings may not hold a secret; pause stops deliveries; limit is kept and applied', async () => {
  const { api, admin, store, limit } = await setup();
  const leak = 'sk-' + 'canary0123456789abcdefghij';
  const bad: any = await api.call(admin, 'source', { action: 'add', name: 'm2', connector: 'note', settings: { key: leak } });
  expect(bad).toMatchObject({ ok: false, error: 'bad-request' });
  expect(bad.message).not.toContain(leak);
  expect(JSON.stringify(await store.access.auditLog())).not.toContain(leak);
  await api.call(admin, 'source', { action: 'pause', name: 'note' });
  expect(await api.call(admin, 'add', { text: 'x' })).toMatchObject({ ok: false, error: 'bad-request' });
  await api.call(admin, 'source', { action: 'resume', name: 'note' });
  expect(await api.call(admin, 'add', { text: 'x' })).toMatchObject({ ok: true });
  await api.call(admin, 'source', { action: 'set', name: 'note', external_models: false });
  expect((await store.sources.get('note'))!.external_models).toBe(false);
  expect(await api.call(admin, 'source', { action: 'sync', name: 'note' })).toMatchObject({ ok: false, error: 'failed' });
  await api.call(admin, 'limit', { usd: 2.5 });
  expect(limit()).toBe(2.5);
  expect(await store.getMeta('daily_usd')).toBe('2.5');
  await store.close();
});

test('tokens: issued once, work for their principal, revocable; the token never reaches the audit log', async () => {
  const { api, admin, store, access } = await setup();
  const t: any = await api.call(admin, 'token', { action: 'issue', name: 'feeds', role: 'reader', label: 'rss' });
  const p = (await access.ofToken(t.data.token))!;
  expect(await api.call(p, 'feed', {})).toMatchObject({ ok: true });
  expect(await api.call(p, 'search', { q: 'x' })).toMatchObject({ ok: false, error: 'denied' });
  expect(JSON.stringify(await store.access.auditLog())).not.toContain(t.data.token);
  await api.call(admin, 'scope', { name: 'feeds', sees_private: true });
  expect((await access.ofToken(t.data.token))!.seesPrivate).toBe(true);
  await api.call(admin, 'token', { action: 'revoke', id: t.data.id });
  expect(await access.ofToken(t.data.token)).toBeNull();
  await store.close();
});

test('a link to research from a caller without the right: no research after the fetch, a suggestion instead (H25)', async () => {
  const { api, admin, store } = await setup();
  const c = client({ seesPrivate: true });
  for (const [op, args] of [['link', { url: 'https://a.example.org/x', research: true }], ['research', { url: 'https://b.example.org/y' }]] as const) {
    const r: any = await api.call(c, op, args, 'mcp');
    expect(r.data.research).toBe('suggested');
    const it = (await store.items.get(admin, r.data.id))!;
    expect((it.extra as any).link.research).toBe(false);
    expect((it.extra as any).research.state).toBe('suggested');
  }
  const r: any = await api.call(admin, 'link', { url: 'https://c.example.org/z', research: true });
  expect(r.data.research).toBe('after-fetch');
  expect(((await store.items.get(admin, r.data.id))!.extra as any).link.research).toBe(true);
  await store.close();
});

test('research on a link already stored is queued now; a finished run is not overwritten by a suggestion; held items are listed', async () => {
  const { api, admin, store } = await setup();
  const first: any = await api.call(admin, 'link', { url: 'https://d.example.org/page' });
  expect(first.data.status).toBe('stored');
  await store.items.mergeExtra(first.data.id, { link: { state: 'fetched' } });
  await store.db.query(`update items set title='Fetched title', body='fetched body' where id=$1`, [first.data.id]);
  const again: any = await api.call(admin, 'research', { url: 'https://d.example.org/page' });
  expect(again.data).toMatchObject({ id: first.data.id, research: 'queued' });
  expect((await store.jobs.ofItem(first.data.id)).some(j => j.step === 'research')).toBe(true);
  expect((await store.items.get(admin, first.data.id))).toMatchObject({ title: 'Fetched title', body: 'fetched body' });
  await store.items.mergeExtra(first.data.id, { research: { state: 'done', run: 1, report: 9 } });
  const c = client({ seesPrivate: true });
  expect(((await api.call(c, 'research', { id: first.data.id })) as any).data.research).toBe('done');
  expect(((await store.items.get(admin, first.data.id))!.extra as any).research).toMatchObject({ state: 'done', report: 9 });
  const leak: any = await api.call(admin, 'add', { text: 'deploy key AKIA' + 'ABCDEFGHIJKLMNOP here' });
  expect(leak.data.held).toBe(true);
  const held: any = await api.call(admin, 'held');
  expect(held.data.map((x: any) => x.id)).toEqual([leak.data.id]);
  expect(held.data[0].scan_hits).toContain('aws-key');
  expect(await api.call(c, 'held')).toMatchObject({ ok: false, error: 'denied' });
  await store.close();
});
