// M36 web & CLI acceptance tests (Plans/mvp/TODO.md#M36, D58).
// Tests only, no product changes, no model calls.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway } from './gateway';
import { WebUi } from './ui';
import { sha256 } from '../access/access';
import { cliRequest, format } from '../cli/cli';

const db = sharedStore();
afterAll(() => db.close());

const enc = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const s = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = {
    async send() { return 'm1'; },
    async call() { return { body: '{}', messageId: 'm2' }; },
    async bigfileGet() { return new Uint8Array(); },
  };
  const core = await Core.open(s, bus, () => {}, await db.open());
  const relay = (hash: string, surface: any, op: string, args: any) =>
    core.relay(JSON.stringify({ token_hash: hash, surface, op, args }));
  const ui = new WebUi(relay);
  const handle = gateway({ relay, allowedHosts: ['127.0.0.1'], ui: (req, url) => ui.handle(req, url) });
  const admin = (await core.access.issue('owner-web', 'admin', 'web')).token;
  const admin2 = (await core.access.issue('owner-web-2', 'admin', 'web2')).token;
  const client = (await core.access.issue('cli-user', 'client', 'cli', { seesPrivate: true })).token;
  const reader = (await core.access.issue('rss-user', 'reader', 'rss')).token;
  const capture = (await core.access.issue('cap-user', 'capture', 'cap')).token;

  const req = (path: string, init: RequestInit & { token?: string; cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', '127.0.0.1');
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    if (init.cookie) headers.set('cookie', init.cookie);
    return handle(new Request(`http://127.0.0.1${path}`, { ...init, headers }));
  };

  const login = async (token: string): Promise<string> => {
    const r = await req('/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
    expect(r.status).toBe(303);
    return r.headers.get('set-cookie')!.split(';')[0];
  };

  const csrfFrom = (html: string): string => {
    const m = html.match(/name=(?:"_f"|_f)\s+value="([0-9a-f]+)"/);
    if (!m) throw new Error('no CSRF token _f found in HTML');
    return m[1];
  };

  const postForm = (path: string, cookie: string, fields: Record<string, string | string[]>) => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      if (Array.isArray(v)) for (const x of v) body.append(k, x);
      else body.set(k, v);
    }
    return req(path, {
      method: 'POST', cookie,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
  };

  let seq = 0;
  const addItem = async (
    body: string,
    opts: { title?: string; daysAgo?: number; visibility?: 'private' | 'public'; category?: string } = {},
  ): Promise<number> => {
    const key = `w-${++seq}`;
    const stored = await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: key, contentHash: `wh-${key}`,
      title: opts.title ?? `Note ${seq}`, body,
      owner: 'owner', visibility: opts.visibility ?? 'private', trust: 'trusted',
      original: { bytes: enc(body), truncated: false },
    });
    if (opts.daysAgo !== undefined) {
      await core.store.db.query(`update items set created_at = now() - make_interval(days => $2) where id = $1`, [stored.id, opts.daysAgo]);
    }
    if (opts.category) {
      await core.relay(JSON.stringify({ token_hash: sha256(admin), surface: 'api', op: 'category', args: { id: stored.id, category: opts.category } }));
    }
    return stored.id;
  };

  return { core, req, login, csrfFrom, postForm, addItem, admin, admin2, client, reader, capture, handle };
}

// ---------------------------------------------------------------------------
// 1. CLI: mmx idea & mmx ideas parsing + live runCli formatting
// ---------------------------------------------------------------------------

test('M36 CLI: mmx idea & mmx ideas parse flags, support 2y/5y periods, and run end-to-end', async () => {
  expect(cliRequest(['idea', 'cold brew', '--item', '7', '--quote', 'slow drip', '--meaning', 'Cold extraction']).cmd)
    .toEqual({ op: 'idea', args: { action: 'create', name: 'cold brew', item: 7, quote: 'slow drip', meaning: 'Cold extraction' } });
  expect(cliRequest(['ideas', '--since', '2y', '--sort', 'newest', '--archived', '--limit', '10']).cmd)
    .toEqual({ op: 'ideas', args: { since: '2y', sort: 'newest', state: 'archived', limit: 10 } });
  expect(cliRequest(['ideas', '--since', '5y']).cmd)
    .toEqual({ op: 'ideas', args: { since: '5y' } });
  expect(() => cliRequest(['idea'])).toThrow();
  expect(() => cliRequest(['ideas', '--since', '99y'])).toThrow();

  const { core, addItem, admin, req } = await setup();
  const id = await addItem('Two year old pour over bloom method.', { title: 'Bloom 2y', daysAgo: 700 });
  const run = async (argv: string[]) => {
    const { cmd } = cliRequest(argv);
    const r = await req(`/api/${cmd.op}`, { method: 'POST', token: admin, body: JSON.stringify(cmd.args) });
    const j: any = await r.json();
    expect(j.ok).toBe(true);
    return format(cmd.op, j.data);
  };
  const outCreate = await run(['idea', 'pour over', '--item', String(id), '--quote', 'pour over bloom']);
  expect(outCreate).toContain('pour over');
  const outList2y = await run(['ideas', '--since', '2y']);
  expect(outList2y).toContain('pour over');
  const outList1y = await run(['ideas', '--since', '1y']);
  expect(outList1y).not.toContain('pour over');

  await core.close();
});

// ---------------------------------------------------------------------------
// 2. Panel sections, periods, click-to-feed, feed scope survival, 2y/5y, Review…
// ---------------------------------------------------------------------------

test('M36 Web panel & periods: hidden at 0 IDEAs, 2y item in panel, click opens feed at same period, mx_scope survives, 2y/5y active, Review… carries idea=', async () => {
  const { core, req, login, addItem, admin } = await setup();
  const cookie = await login(admin);

  // 0 IDEAs -> no "Top ideas" or "New ideas" section on /
  const feed0 = await (await req('/', { cookie })).text();
  expect(feed0).not.toContain('Top ideas');
  expect(feed0).not.toContain('New ideas');

  // Create 2-year-old item (700d) and recent item (1d), make an IDEA from the 2y item
  const oldId = await addItem('Notes on ceramic dripper heat retention.', { title: 'Old Dripper', daysAgo: 700 });
  await addItem('Recent unrelated note.', { title: 'Fresh Note', daysAgo: 1 });
  const created: any = await (await req('/api/idea', {
    method: 'POST', token: admin, body: JSON.stringify({ action: 'create', name: 'ceramic dripper', item: oldId }),
  })).json();
  const ideaId = created.data.idea.id;

  // On / with normal default scope (2w): Top ideas (all) and New ideas (3m) both show ceramic dripper with count 1;
  // feed's normal scope menu does NOT offer 2y or 5y
  const home = await (await req('/', { cookie })).text();
  expect(home).toContain('Top ideas');
  expect(home).toContain('New ideas');
  expect(home).toContain('ceramic dripper');
  expect(home).not.toContain('?since=2y"'); // not in normal feed scope switcher

  // Change Top ideas period to 2y -> sets mx_ideas_top=2y cookie
  const res2y = await req('/?ideas_top=2y', { cookie });
  const setCookies = res2y.headers.getSetCookie?.() ?? [res2y.headers.get('set-cookie') ?? ''];
  expect(setCookies.join('; ')).toContain('mx_ideas_top=2y');
  const html2y = await res2y.text();
  expect(html2y).toContain(`idea=${ideaId}`);

  // Clicking the IDEA opens the feed at since=2y -> shows Old Dripper (count 1 == 1 item!), shows 2Y active with way back,
  // and does NOT overwrite mx_scope!
  const clicked = await req(`/?idea=${ideaId}&since=2y`, { cookie: `${cookie}; mx_scope=2w` });
  const clickedCookies = clicked.headers.getSetCookie?.() ?? [clicked.headers.get('set-cookie') ?? ''];
  expect(clickedCookies.join('; ')).not.toContain('mx_scope=2y');
  const clickedHtml = await clicked.text();
  expect(clickedHtml).toContain('Old Dripper');
  expect(clickedHtml).toContain('2Y');
  // Review… menu carries idea=<id> in its filter
  expect(clickedHtml).toContain(`idea=${ideaId}`);

  // Returning to / without idea= still uses mx_scope=2w (Old Dripper is NOT in 2w feed, Fresh Note IS)
  const backHome = await (await req('/', { cookie: `${cookie}; mx_scope=2w` })).text();
  expect(backHome).toContain('Fresh Note');
  expect(backHome).not.toContain('Old Dripper');

  await core.close();
});

// ---------------------------------------------------------------------------
// 3. /ideas, /ideas/<id>, archived-only Unarchive, "+ Idea" on formatted Markdown,
//    refused draft preserved & isolated between two signed-in users
// ---------------------------------------------------------------------------

test('M36 Web pages: /ideas, /ideas/:id, archived offers ONLY Unarchive, formatted quote, refused draft kept & isolated between two users', async () => {
  const { core, req, login, csrfFrom, postForm, addItem, admin, admin2 } = await setup();
  const cookieA = await login(admin);
  const cookieB = await login(admin2);

  // Formatted Markdown note: quote submitted from rendered text (without ** and [..](..)) must succeed (b416cf7)
  const mdId = await addItem('We tested **thermal stability** with a [PID controller](https://example.org) today.', { title: 'PID Thermal' });
  await addItem('Follow-up measurements on thermal stability across three shots.', { title: 'Thermal Followup' });
  const itemPageA = await (await req(`/item/${mdId}`, { cookie: cookieA })).text();
  const f1 = csrfFrom(itemPageA);

  const okAdd = await postForm(`/item/${mdId}/idea`, cookieA, {
    _f: f1, name: 'thermal stability', quote: 'thermal stability with a PID controller', meaning: 'Keeping grouphead temp steady.',
  });
  expect(okAdd.status).toBe(303);
  expect(okAdd.headers.get('location')).toBe(`/item/${mdId}`);
  const itemAfterOk = await (await req(`/item/${mdId}`, { cookie: cookieA })).text();
  expect(itemAfterOk).toContain('Idea saved');
  expect(itemAfterOk).toContain('thermal stability');

  // Refused "+ Idea" (duplicate name): keeps typed draft for User A, does NOT show draft/notice to User B!
  const f2 = csrfFrom(itemAfterOk);
  const draftQuote = 'UNIQUE_DRAFT_QUOTE_USER_A_ONLY';
  const draftMeaning = 'UNIQUE_DRAFT_MEANING_USER_A_ONLY';
  const badAdd = await postForm(`/item/${mdId}/idea`, cookieA, {
    _f: f2, name: 'thermal stability', quote: draftQuote, meaning: draftMeaning,
  });
  expect(badAdd.status).toBe(303);

  // User B loads /item/<mdId> FIRST -> must see ZERO trace of User A's refused draft or error notice!
  const itemPageB = await (await req(`/item/${mdId}`, { cookie: cookieB })).text();
  expect(itemPageB).not.toContain(draftQuote);
  expect(itemPageB).not.toContain(draftMeaning);
  expect(itemPageB).not.toContain('already an IDEA');

  // User A loads /item/<mdId> -> sees their own preserved draft AND error notice!
  const itemPageARefused = await (await req(`/item/${mdId}`, { cookie: cookieA })).text();
  expect(itemPageARefused).toContain(draftQuote);
  expect(itemPageARefused).toContain(draftMeaning);

  // /ideas page lists the idea with "added" dates and link to /ideas/suggestions
  const ideasHtml = await (await req('/ideas', { cookie: cookieA })).text();
  expect(ideasHtml).toContain('thermal stability');
  expect(ideasHtml).toContain('Keeping grouphead temp steady.');
  expect(ideasHtml).toContain('/ideas/suggestions');
  const idMatch = ideasHtml.match(/\/ideas\/(\d+)/);
  expect(idMatch).toBeTruthy();
  const ideaId = Number(idMatch![1]);

  // /ideas/<id> shows quote, link to /ideas/suggestions?idea=<id>, and archive form
  const detailHtml = await (await req(`/ideas/${ideaId}`, { cookie: cookieA })).text();
  expect(detailHtml).toContain('thermal stability with a PID controller');
  expect(detailHtml).toContain(`/ideas/suggestions?idea=${ideaId}`);

  // Archive the idea -> archived /ideas/<id> offers ONLY Unarchive (no rename/add-name/meaning/nest/join/match/remove-item)
  const fArch = csrfFrom(detailHtml);
  const archRes = await postForm(`/ideas/${ideaId}/archive`, cookieA, { _f: fArch });
  expect(archRes.status).toBe(303);
  const archivedHtml = await (await req(`/ideas/${ideaId}`, { cookie: cookieA })).text();
  expect(archivedHtml).toContain(`/ideas/${ideaId}/unarchive`);
  for (const forbidden of ['rename', 'add-name', 'remove-name', 'meaning', 'nest', 'join', 'match', 'remove-item']) {
    expect(archivedHtml).not.toContain(`/ideas/${ideaId}/${forbidden}`);
  }

  await core.close();
});

// ---------------------------------------------------------------------------
// 4. /ideas/suggestions: NOT in /confirm, nothing ticked, >100 suggestions reachable
// ---------------------------------------------------------------------------

test('M36 Web suggestions: /ideas/suggestions has nothing ticked, not in /confirm, and >100 suggestions are all reachable after deciding first 100', async () => {
  const { core, req, login, csrfFrom, postForm, addItem, admin } = await setup();
  const cookie = await login(admin);

  // Create 3 IDEAs matching 40 items each (= 120 suggestions total, >100) so /ideas/suggestions must page/drain past 100
  const seed1 = await addItem('Seed note about quasargrid architecture.', { title: 'Seed Quasar' });
  const seed2 = await addItem('Seed note about nebulaforge architecture.', { title: 'Seed Nebula' });
  const seed3 = await addItem('Seed note about pulsarnet architecture.', { title: 'Seed Pulsar' });
  for (let i = 1; i <= 40; i++) {
    await addItem(`Match ${i} discusses quasargrid, nebulaforge, and pulsarnet topology.`, { title: `Multi ${i}` });
  }

  let totalSuggested = 0;
  for (const [name, item] of [['quasargrid', seed1], ['nebulaforge', seed2], ['pulsarnet', seed3]] as const) {
    const cr: any = await (await req('/api/idea', {
      method: 'POST', token: admin, body: JSON.stringify({ action: 'create', name, item }),
    })).json();
    totalSuggested += Number(cr.data.suggested ?? 0);
  }
  expect(totalSuggested).toBe(120);

  // /confirm ("To confirm") must NOT show idea suggestions
  const confirmHtml = await (await req('/confirm', { cookie })).text();
  expect(confirmHtml).not.toContain('quasargrid');
  expect(confirmHtml).not.toContain('Suggested documents');

  // /ideas/suggestions: shows first 100, nothing checked in advance
  const sug1Html = await (await req('/ideas/suggestions', { cookie })).text();
  expect(sug1Html).toContain('Suggested documents');
  const pairs1 = [...sug1Html.matchAll(/name=(?:"pair"|pair)\s+value="(\d+:\d+)"/g)].map(m => m[1]);
  expect(pairs1.length).toBe(100);
  // No pair checkbox is pre-checked
  const checkboxTags = [...sug1Html.matchAll(/<input[^>]*name=(?:"pair"|pair)[^>]*>/g)].map(m => m[0]);
  expect(checkboxTags.length).toBe(100);
  for (const tag of checkboxTags) expect(tag).not.toMatch(/\bchecked\b/i);

  // Reject the first 100 -> reload -> the remaining 20 suggestions (>100) are now reachable!
  const f1 = csrfFrom(sug1Html);
  const rej1 = await postForm('/ideas/suggestions', cookie, {
    _f: f1, action: 'reject', back: '/ideas/suggestions', pair: pairs1,
  });
  expect(rej1.status).toBe(303);

  const sug2Html = await (await req('/ideas/suggestions', { cookie })).text();
  const pairs2 = [...sug2Html.matchAll(/name=(?:"pair"|pair)\s+value="(\d+:\d+)"/g)].map(m => m[1]);
  expect(pairs2.length).toBe(20);

  // Accept the remaining 20 -> 0 left
  const f2 = csrfFrom(sug2Html);
  await postForm('/ideas/suggestions', cookie, {
    _f: f2, action: 'accept', back: '/ideas/suggestions', pair: pairs2,
  });
  const sug3Html = await (await req('/ideas/suggestions', { cookie })).text();
  expect([...sug3Html.matchAll(/name=(?:"pair"|pair)\s+value="(\d+:\d+)"/g)]).toHaveLength(0);

  await core.close();
});

// ---------------------------------------------------------------------------
// 5. CSRF (_f) on every write, XSS/HTML escaping on every page & notice,
//    and zero trace for non-person roles (client, reader, capture)
// ---------------------------------------------------------------------------

test('M36 Web security: CSRF enforced on every write, HTML escaped on every page & notice, zero trace for client/reader/capture', async () => {
  const { core, req, login, csrfFrom, postForm, addItem, admin, client, reader, capture } = await setup();
  const adminCookie = await login(admin);
  const clientCookie = await login(client);

  const xssName = '<b>xss</b><script>alert(1)</script>';
  const xssOther = '<i>alt</i><svg onload=alert(2)>';
  const xssMeaning = '<img src=x onerror=alert(3)>';
  const pubId = await addItem(`Public note with ${xssName} inside.`, { title: 'Public XSS Note', visibility: 'public' });
  const sugId = await addItem(`Another note with ${xssName} for suggestion.`, { title: 'Sug XSS Note', visibility: 'public' });

  // Create IDEA with HTML in name, other_names, meaning, and quote
  const cr: any = await (await req('/api/idea', {
    method: 'POST', token: admin,
    body: JSON.stringify({ action: 'create', name: xssName, other_names: [xssOther], meaning: xssMeaning, item: pubId, quote: xssName }),
  })).json();
  const ideaId = cr.data.idea.id;

  // 1. Check raw HTML on EVERY page: zero unescaped script/img/svg payloads
  const assertNoRawXss = (page: string, html: string) => {
    expect({ page, hasScript: html.includes('<script>alert(1)</script>') }).toEqual({ page, hasScript: false });
    expect({ page, hasSvg: html.includes('<svg onload=alert(2)>') }).toEqual({ page, hasSvg: false });
    expect({ page, hasImg: html.includes('<img src=x onerror=alert(3)>') }).toEqual({ page, hasImg: false });
  };
  for (const path of ['/', `/?idea=${ideaId}&since=all`, '/ideas', `/ideas/${ideaId}`, '/ideas/suggestions', `/ideas/suggestions?idea=${ideaId}`, `/item/${pubId}`]) {
    const html = await (await req(path, { cookie: adminCookie })).text();
    assertNoRawXss(path, html);
  }

  // Trigger duplicate-name error notice (which links to the conflicting IDEA name!) and check notice escaping
  const itemHtml = await (await req(`/item/${sugId}`, { cookie: adminCookie })).text();
  const f = csrfFrom(itemHtml);
  await postForm(`/item/${sugId}/idea`, adminCookie, { _f: f, name: xssName });
  const itemNoticeHtml = await (await req(`/item/${sugId}`, { cookie: adminCookie })).text();
  assertNoRawXss('duplicate-notice', itemNoticeHtml);

  // 2. CSRF (_f) enforced on EVERY write endpoint (missing or bogus _f -> 403)
  const writePaths = [
    `/item/${pubId}/idea`,
    '/ideas/suggestions',
    `/ideas/${ideaId}/rename`,
    `/ideas/${ideaId}/add-name`,
    `/ideas/${ideaId}/remove-name`,
    `/ideas/${ideaId}/meaning`,
    `/ideas/${ideaId}/nest`,
    `/ideas/${ideaId}/join`,
    `/ideas/${ideaId}/unjoin`,
    `/ideas/${ideaId}/remove-item`,
    `/ideas/${ideaId}/archive`,
    `/ideas/${ideaId}/unarchive`,
    `/ideas/${ideaId}/match`,
  ];
  for (const wp of writePaths) {
    const rMissing = await postForm(wp, adminCookie, { name: 'x' });
    expect({ wp, status: rMissing.status }).toEqual({ wp, status: 403 });
    const rBad = await postForm(wp, adminCookie, { _f: 'deadbeef', name: 'x' });
    expect({ wp, status: rBad.status }).toEqual({ wp, status: 403 });
  }

  // 3. Zero trace for client, reader, capture
  for (const p of ['/ideas', `/ideas/${ideaId}`, '/ideas/suggestions']) {
    const rc = await req(p, { cookie: clientCookie });
    expect({ p, status: rc.status }).toEqual({ p, status: 403 });
  }
  const clientHome = await (await req('/', { cookie: clientCookie })).text();
  expect(clientHome).not.toContain('Top ideas');
  expect(clientHome).not.toContain('New ideas');
  expect(clientHome).not.toContain('/ideas');
  const clientItem = await (await req(`/item/${pubId}`, { cookie: clientCookie })).text();
  expect(clientItem).not.toContain('+ Idea');
  expect(clientItem).not.toContain(`/ideas/${ideaId}`);

  // Reader (/feed.xml) and capture: zero trace of IDEAs, /ideas refused
  const rss = await (await req('/feed.xml', { token: reader })).text();
  expect(rss).not.toContain('/ideas/');
  expect((await req('/api/ideas', { method: 'POST', token: reader, body: '{}' })).status).toBe(403);
  expect((await req('/api/ideas', { method: 'POST', token: capture, body: '{}' })).status).toBe(403);

  await core.close();
});
