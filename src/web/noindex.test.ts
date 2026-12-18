// M43 web: the quiet item-menu entry takes an item out of the index and brings it back; the page says so.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
const db = sharedStore();
afterAll(() => db.close());

test('M43: Leave out of the index, then Back in the index, from the item menu', async () => {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const tok = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const login = await req('/login', { method: 'POST', body: new URLSearchParams({ token: tok }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const it = await core.store.items.store({ kind: 'note', source: 'note', sourceKey: 'w-ni', contentHash: 'h-w-ni', title: 'A note to leave out', body: 'A note to leave out of search.',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content', original: { bytes: new TextEncoder().encode('w'), truncated: false } });
  const page = async () => (await req(`/item/${it.id}`, { headers: { cookie } })).text();
  const csrf = (html: string, action: string) => html.slice(html.indexOf(`action="${action}"`)).match(/name=_f value="([^"]+)"/)![1];
  let html = await page();
  expect(html).toContain('Leave out of the index');
  expect(html).not.toContain('>not indexed<');
  const post = (action: string, f: string) => req(action, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f: f }) });
  expect((await post(`/item/${it.id}/noindex`, csrf(html, `/item/${it.id}/noindex`))).status).toBe(303);
  expect((await core.store.items.internal(it.id))!.noindex).toBe('manual');
  html = await page();
  expect(html).toContain('>not indexed<');
  expect(html).toContain('Back in the index');
  expect((await post(`/item/${it.id}/index`, csrf(html, `/item/${it.id}/index`))).status).toBe(303);
  expect((await core.store.items.internal(it.id))!.noindex).toBeNull();
  // a request has no entry: its report is the document
  await core.store.items.setNoindex(it.id, 'request', null);
  html = await page();
  expect(html).not.toContain('Back in the index');
  expect(html).not.toContain('Leave out of the index');
  await core.store.close();
});
