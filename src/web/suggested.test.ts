// Item 479 (parf via the CEO, 2026-12-19): a suggested research request can be dismissed. The suggestion goes, no
// research runs, the note stays (art. 4), and it stays gone on reload; the owner or an admin; from the web and the bus.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { adminPrincipal } from '../core/model';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
const db = sharedStore();
afterAll(() => db.close());
const msg = (from: string, body: string) => ({ from, body, message_id: 'x' + Math.random() });

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = async (body: string) => {
    const tok = JSON.parse((await core.command(msg('parf', body)))!).token as string;
    const r = await req('/login', { method: 'POST', body: new URLSearchParams({ token: tok }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  const admin = await login('token issue boss admin');
  const client = await login('token issue cli1 client');
  await core.command(msg('parf', 'scope cli1 private'));
  // item 479 as it is on live: a note "research: list" with a research suggestion, archived as a request is (M39)
  const suggested = async (key: string, title = 'research: list') => {
    const id = (await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: key, contentHash: `h-${key}`, title, body: title, owner: 'owner', visibility: 'private', trust: 'trusted',
      researchMarker: true, noindex: 'request', extra: { research: { state: 'suggested', reason: 'the caller may not start research' } },
      original: { bytes: new TextEncoder().encode(key), truncated: false },
    }, [])).id;
    await core.store.items.archive(id);
    return id;
  };
  return { core, req, admin, client, suggested };
}

const row = (html: string, id: number) => html.match(new RegExp(`data-mmx-research-entry="suggested">(?:(?!data-mmx-research-entry)[^])*?/item/${id}"[^]*?</span></div>`))?.[0] ?? null;
const researchJobs = async (core: Core, id: number) => (await core.store.jobs.ofItem(id)).filter(j => j.step === 'research');

test('the strip: an amber row, Dismiss next to Research; the suggestion goes, no research, the note stays, and it stays gone on reload', async () => {
  const { core, req, admin, suggested } = await setup();
  const id = await suggested('d-1');
  const feed = await (await req('/', { headers: admin })).text();
  const r = row(feed, id)!;
  expect(r).toContain('Research suggested:');
  expect(feed).toMatch(new RegExp(`<div class="mmx-research-entry mmx-edge-amber[^"]*" data-mmx-research-entry="suggested">[^<]*<span[^]*?/item/${id}"`));
  expect(r).not.toContain('Confirm');                                                    // the same word as on To confirm
  expect(r).toMatch(new RegExp(`<form method=post action="/confirm" class="memex-inline"><input type=hidden name=_f value="[^"]+"><input type=hidden name=suggestion value="${id}">[^]*?>Research</button></form>`));
  expect(r).toContain(`action="/item/${id}/research"`);
  expect(r).toContain('>Dismiss</button>');
  const f = r.match(/name=_f value="([^"]+)"/)![1];
  const post = await req(`/item/${id}/research`, { method: 'POST', body: new URLSearchParams({ _f: f, action: 'dismiss', back: '/' }), headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(post.status).toBe(303);
  for (let i = 0; i < 2; i++) expect(row(await (await req('/', { headers: admin })).text(), id)).toBeNull();   // reload, twice
  const it = (await core.store.items.internal(id))!;
  expect(it).not.toBeNull();                                                           // the note stays
  expect(it.title).toBe('research: list');
  expect((it.extra as any).research.state).toBe('dismissed');
  expect(await researchJobs(core, id)).toEqual([]);                                     // nothing runs
  await core.close();
});

test('who may dismiss: the owner (a client) and an admin; not another person; no CSRF token is refused', async () => {
  const { core, req, client, suggested } = await setup();
  const id = await suggested('d-2');
  // a client owner sees the row (no Confirm: To confirm is the admin's) and dismisses it
  const r = row(await (await req('/', { headers: client })).text(), id)!;
  expect(r).not.toContain('>Research</button>');
  const noCsrf = await req(`/item/${id}/research`, { method: 'POST', body: new URLSearchParams({ action: 'dismiss' }), headers: { ...client, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(noCsrf.status).toBeGreaterThanOrEqual(400);
  expect(((await core.store.items.internal(id))!.extra as any).research.state).toBe('suggested');
  await core.store.db.query(`update items set visibility='public' where id=$1`, [id]);   // another person who sees it
  const other = { name: 'tok-9', user: 'someone', role: 'client', seesPrivate: false, mayResearch: false } as any;
  expect(await core.api.call(other, 'research', { id, dismiss: true })).toMatchObject({ ok: false, error: 'denied', message: 'only the owner or an admin may dismiss' });
  await core.store.db.query(`update items set visibility='private' where id=$1`, [id]);
  const f = r.match(/name=_f value="([^"]+)"/)![1];
  const ok = await req(`/item/${id}/research`, { method: 'POST', body: new URLSearchParams({ _f: f, action: 'dismiss', back: '/' }), headers: { ...client, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(ok.status).toBe(303);
  expect(((await core.store.items.internal(id))!.extra as any).research.state).toBe('dismissed');
  // a queued request is not a suggestion: Dismiss does not touch it
  await core.store.items.setResearch(id, { state: 'queued' });
  expect((await core.api.call(adminPrincipal('owner'), 'research', { id, dismiss: true })).ok).toBe(false);
  await core.close();
});

test('the bus and CLI words: confirm item <id> dismiss takes a suggested request; archiving a request takes it off the strip', async () => {
  const { core, req, admin, suggested } = await setup();
  const a = await suggested('d-3');
  expect(JSON.parse((await core.command(msg('parf', `confirm item ${a} dismiss`)))!)).toEqual({ item: a, research: 'dismissed' });
  expect(((await core.store.items.internal(a))!.extra as any).research.state).toBe('dismissed');
  const b = await suggested('d-4', 'research: ls');
  expect(row(await (await req('/', { headers: admin })).text(), b)).not.toBeNull();
  await core.command(msg('parf', `archive ${b}`));
  expect(row(await (await req('/', { headers: admin })).text(), b)).toBeNull();
  expect((await core.store.items.internal(b))).not.toBeNull();
  await core.close();
});

test('To confirm: a research suggestion has Dismiss next to Research', async () => {
  const { core, req, admin } = await setup();
  const id = (await core.store.items.store({
    kind: 'page', source: 'note', sourceKey: 'sug-page', contentHash: 'h-sug-page', title: 'A page worth a look', body: 'text', owner: 'owner', visibility: 'private', trust: 'trusted',
    extra: { research: { state: 'suggested', reason: 'pre-classification suggests research' } }, original: { bytes: new TextEncoder().encode('p'), truncated: false },
  }, [])).id;
  const page = await (await req('/confirm', { headers: admin })).text();
  const line = page.match(new RegExp(`<a href="/item/${id}"[^]*?</div></div>`))![0];
  expect(line).toContain('>Research</button>');
  expect(line).toContain('name=action value="dismiss"');
  expect(line).toContain('>Dismiss</button>');
  const f = line.match(/name=_f value="([^"]+)"[^]*?name=action value="dismiss"/)![1];
  const r = await req('/confirm', { method: 'POST', body: new URLSearchParams({ _f: f, item: String(id), action: 'dismiss' }), headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(r.status).toBe(303);
  expect(await (await req('/confirm', { headers: admin })).text()).not.toContain(`href="/item/${id}"`);
  // a page triage marked research-suggested: after Dismiss its page no longer waits for a confirm
  await core.store.items.setRoute(id, 'research-suggested', { label: 'research' });
  expect(await (await req(`/item/${id}`, { headers: admin })).text()).not.toContain('Waiting for your confirm');
  await core.close();
});

test('item 479 path closed: "research: list" from a caller without the research right is a plain note, never a suggestion', async () => {
  const { core, req, client } = await setup();
  const cli = { name: 'cli1', user: 'cli1', role: 'client', seesPrivate: true, mayResearch: false } as any;
  const row479 = async (id: number) => (await core.store.db.query<{ research_marker: boolean; title: string; body: string; extra: any }>(`select research_marker, title, body, extra from items where id=$1`, [id])).rows[0];
  // the bare command word: kept as written, no marker, no suggestion; the answer says how to research the word itself
  for (const text of ['research: list', 'research: Status', 'research — help']) {
    const r = await core.api.call(cli, 'add', { text }, 'cli');
    expect(r).toMatchObject({ ok: true, data: { status: 'stored', research: 'not-allowed' } });
    const d = (r as any).data;
    expect(d.reason).toContain(`to research the word itself, quote it: research '"`);
    const it = await row479(d.id);
    expect(it.research_marker).toBe(false);
    expect(it.body).toBe(text);                                                        // what the person wrote
    expect(it.extra.research.state).toBe('not-allowed');
    expect(await researchJobs(core, d.id)).toEqual([]);
  }
  expect(await (await req('/', { headers: client })).text()).not.toContain('Research suggested:');
  // a quoted word, the explicit research of the word, and a longer topic stay requests (here: suggestions)
  const quoted = (await core.api.call(cli, 'add', { text: 'research: "list"' }, 'cli') as any).data;
  expect(quoted.research).toBe('suggested');
  const explicit = (await core.api.call(cli, 'add', { text: 'list', research: true }, 'cli') as any).data;
  expect(explicit.research).toBe('suggested');
  expect((await row479(explicit.id)).title).toBe('research: "list"');
  expect((await core.api.call(cli, 'add', { text: 'research: list of terminals' }, 'cli') as any).data.research).toBe('suggested');
  // the item page says why it was not researched
  expect(await (await req(`/item/${(await core.api.call(cli, 'add', { text: 'research: ls' }, 'cli') as any).data.id}`, { headers: client })).text())
    .toContain('Not researched: &quot;ls&quot; is a command word');
  await core.close();
});

test('the strip: Research on a suggestion starts it at once (the admin); a failed request has the red edge and ⚠ by Retry', async () => {
  const { core, req, admin, suggested } = await setup();
  const id = await suggested('d-9', 'research: orca whales');
  const r = row(await (await req('/', { headers: admin })).text(), id)!;
  const f = r.match(/name=_f value="([^"]+)"/)![1];
  const post = await req('/confirm', { method: 'POST', body: new URLSearchParams({ _f: f, suggestion: String(id), back: '/' }), headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(post.status).toBe(303);
  expect(post.headers.get('location')).toBe('/');
  expect(((await core.store.items.internal(id))!.extra as any).research.state).toBe('queued');
  expect((await researchJobs(core, id)).length).toBe(1);
  await core.store.items.setResearch(id, { state: 'failed', reason: 'the search engine did not answer' });
  const feed = await (await req('/', { headers: admin })).text();
  const failed = feed.match(/<div class="mmx-research-entry[^"]*" data-mmx-research-entry="failed">[^]*?<\/span><\/div>/)![0];
  expect(failed).toContain('mmx-edge-red');
  expect(failed).toContain('<button class="btn btn-outline-primary btn-sm py-0 px-2"><span class="text-danger me-1" aria-hidden="true">⚠</span>Retry</button>');
  expect(failed).toContain('>Dismiss</button>');
  await core.close();
});

test('a suggested request made by ingest shows on BOTH the feed strip and To confirm, the badge counts it once; after Dismiss on neither', async () => {
  const { core, req, admin } = await setup();
  const cli = { name: 'cli1', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false } as any;
  const d = (await core.api.call(cli, 'add', { text: 'research: kubernetes operators' }, 'cli') as any).data;
  expect(d.research).toBe('suggested');
  const raw = (await core.store.items.internal(d.id))!;
  expect(raw.archived_at).not.toBeNull();                                                 // a request is archived at ingest (M39)
  const count = async () => (await core.api.call(adminPrincipal('owner'), 'status', {}) as any).data.confirm_count;
  expect(row(await (await req('/', { headers: admin })).text(), d.id)).not.toBeNull();
  const page = await (await req('/confirm', { headers: admin })).text();
  expect(page).toContain(`href="/item/${d.id}"`);
  expect(page).toContain('Research suggestions');
  expect(await count()).toBe(1);
  expect(page).toMatch(/To confirm\s*<span class="badge[^"]*"[^>]*>1</);
  const f = page.match(/name=_f value="([^"]+)"/)![1];
  const r = await req('/confirm', { method: 'POST', body: new URLSearchParams({ _f: f, item: String(d.id), action: 'dismiss' }), headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(r.status).toBe(303);
  expect(row(await (await req('/', { headers: admin })).text(), d.id)).toBeNull();
  expect(await (await req('/confirm', { headers: admin })).text()).not.toContain(`href="/item/${d.id}"`);
  expect(await count()).toBe(0);
  await core.close();
});
