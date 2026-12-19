// M39 web tests: quiet Researching / Deep waiting / Research failed entries at top of feed
// (with Retry & Dismiss), absent when empty; report page "Research for" + earlier reports;
// archived request opened directly shows "Replaced by report #N".
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { adminPrincipal } from '../core/model';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async () => { throw new Error('no bus'); },
  bigfileGet: async () => new Uint8Array(),
};
const db = sharedStore();
afterAll(() => db.close());

async function setup(opts?: { extraRuns?: any[] }) {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => {
    const raw = await core.relay(JSON.stringify({ token_hash, surface, op, args }));
    if (op === 'research-runs' && raw.ok && opts?.extraRuns?.length) {
      return { ok: true, data: [...(raw.data as any[]), ...opts.extraRuns] };
    }
    return raw;
  };
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const alice = JSON.parse((await core.command({ from: 'parf', body: 'token issue alice client', message_id: '2' }))!).token as string;
  await core.store.db.query(`update principals set user_name = 'alice' where name = 'alice'`);
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = async (tok: string) => {
    const r = await req('/login', {
      method: 'POST',
      body: new URLSearchParams({ token: tok }),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  return { core, req, adminCookie: await login(admin), aliceCookie: await login(alice) };
}

function formCsrf(html: string, nearText: string): string {
  const idx = html.indexOf(nearText);
  expect(idx).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<form', idx);
  const m = html.slice(start, idx).match(/name=_f value="([^"]+)"/);
  expect(m).toBeTruthy();
  return m![1];
}

test('M39 web: feed shows quiet Researching / Deep waiting / Research failed entries, Retry & Dismiss (admin and non-admin owner), and nothing when empty', async () => {
  const { core, req, adminCookie, aliceCookie } = await setup();

  // 1. No active/failed runs -> strip is completely absent
  const emptyFeed = await (await req('/', { headers: adminCookie })).text();
  expect(emptyFeed).not.toContain('data-mmx-research-strip');
  expect(emptyFeed).not.toContain('Researching:');
  expect(emptyFeed).not.toContain('Research failed:');

  // 2. Seed an active queued request + a failed request (both archived pure requests)
  const activeReq = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm39-q1', contentHash: 'hm39-q1',
    title: 'research: local embeddings', body: 'research: local embeddings',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    researchMarker: true,
    extra: { research: { state: 'queued' } },
    original: { bytes: new TextEncoder().encode('q1'), truncated: false },
  });
  await core.store.items.archive(activeReq.id);

  const failedReq = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm39-f1', contentHash: 'hm39-f1',
    title: 'research: broken topic', body: 'research: broken topic',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    researchMarker: true,
    extra: { research: { state: 'failed', reason: 'upstream timeout' } },
    original: { bytes: new TextEncoder().encode('f1'), truncated: false },
  });
  await core.store.items.archive(failedReq.id);

  const feed1 = await (await req('/', { headers: adminCookie })).text();
  expect(feed1).toContain('data-mmx-research-strip');
  expect(feed1).toContain('data-mmx-research-entry="active"');
  expect(feed1).toContain(`Researching: <a href="/item/${activeReq.id}"`);
  expect(feed1).toContain('local embeddings');
  expect(feed1).toContain('data-mmx-research-entry="failed"');
  expect(feed1).toContain('Research failed:');
  expect(feed1).toContain('broken topic');
  expect(feed1).toContain('upstream timeout');
  expect(feed1).toContain('value="retry"');
  expect(feed1).toContain('value="dismiss"');
  // Neither archived request appears as a normal feed card
  expect(feed1).not.toContain(`id="i${activeReq.id}"`);
  expect(feed1).not.toContain(`id="i${failedReq.id}"`);

  // 3. Dismiss the failed request -> disappears from the feed strip
  const dismissTok = formCsrf(feed1, 'value="dismiss"');
  const dismissRes = await req('/confirm', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: dismissTok, item: String(failedReq.id), action: 'dismiss', back: '/' }),
  });
  expect(dismissRes.status).toBe(303);
  const feed2 = await (await req('/', { headers: adminCookie })).text();
  expect(feed2).not.toContain('broken topic');
  expect(feed2).toContain('local embeddings');

  // 4. Retry on a capped request -> resets it to queued (Researching:)
  const cappedReq = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm39-c1', contentHash: 'hm39-c1',
    title: 'research: capped topic', body: 'research: capped topic',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    researchMarker: true,
    extra: { research: { state: 'capped', reason: 'daily limit' } },
    original: { bytes: new TextEncoder().encode('c1'), truncated: false },
  });
  await core.store.items.archive(cappedReq.id);
  const feed3 = await (await req('/', { headers: adminCookie })).text();
  expect(feed3).toContain('capped topic');
  expect(feed3).toContain('Research failed:');
  const retryTok = formCsrf(feed3, 'value="retry"');
  const retryRes = await req('/confirm', {
    method: 'POST',
    headers: { ...adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: retryTok, item: String(cappedReq.id), action: 'retry', back: '/' }),
  });
  expect(retryRes.status).toBe(303);
  const feed4 = await (await req('/', { headers: adminCookie })).text();
  expect(feed4).not.toContain('Research failed:');
  expect(feed4).toContain(`Researching: <a href="/item/${cappedReq.id}"`);

  // 5. Non-admin owner (alice) sees her own failed request with Retry & Dismiss and can dismiss it via real op
  const aliceFail = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm39-af1', contentHash: 'hm39-af1',
    title: 'research: alice topic', body: 'research: alice topic',
    owner: 'alice', visibility: 'public', trust: 'trusted',
    researchMarker: true,
    extra: { research: { state: 'failed', reason: 'search error' } },
    original: { bytes: new TextEncoder().encode('af1'), truncated: false },
  });
  await core.store.items.archive(aliceFail.id);
  const aliceFeed1 = await (await req('/', { headers: aliceCookie })).text();
  expect(aliceFeed1).toContain('alice topic');
  expect(aliceFeed1).toContain('Research failed:');
  expect(aliceFeed1).toContain('value="retry"');
  expect(aliceFeed1).toContain('value="dismiss"');
  const aliceDismissTok = formCsrf(aliceFeed1, 'value="dismiss"');
  const aliceDismissRes = await req('/confirm', {
    method: 'POST',
    headers: { ...aliceCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: aliceDismissTok, item: String(aliceFail.id), action: 'dismiss', back: '/' }),
  });
  expect(aliceDismissRes.status).toBe(303);
  const aliceFeed2 = await (await req('/', { headers: aliceCookie })).text();
  expect(aliceFeed2).not.toContain('alice topic');

  await core.close();
});

test('M39 web: deep waiting entry on feed shows estimate + Confirm; report shows Research for & earlier reports; archived request shows Replaced by report #N', async () => {
  const { core, req, adminCookie } = await setup({
    extraRuns: [{
      id: 901, title: 'research deep: pglite vacuum', body: 'research deep: pglite vacuum',
      state: 'waiting', reason: null, created_at: new Date().toISOString(),
      estimate: 42, cost_label: 'up to 1.00 USD',
    }],
  });

  // 1. Deep waiting entry on feed shows estimate + Confirm button
  const feedHtml = await (await req('/', { headers: adminCookie })).text();
  expect(feedHtml).toContain('data-mmx-research-entry="waiting"');
  expect(feedHtml).toContain('pglite vacuum');
  expect(feedHtml).toContain('up to 1.00 USD');
  expect(feedHtml).toContain('name=estimate value="42"');

  // 2. Archived request + two reports (earlier + latest)
  const reqItem = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'm39-r-orig', contentHash: 'hm39-r-orig',
    title: 'research orca', body: 'research orca',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    researchMarker: true,
    original: { bytes: new TextEncoder().encode('ro'), truncated: false },
  });
  const rep1 = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'm39-rep1', contentHash: 'hm39-rep1',
    title: 'Orca Report v1', body: 'First report on Orca.',
    parentId: reqItem.id,
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('r1'), truncated: false },
  });
  const rep2 = await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'm39-rep2', contentHash: 'hm39-rep2',
    title: 'Orca Report v2', body: 'Second report on Orca.',
    parentId: reqItem.id,
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('r2'), truncated: false },
  });
  const run1 = await core.store.runs.start(reqItem.id, 'owner', 'topic', 'orca', 'standard');
  await core.store.runs.finish(run1, 'done', rep1.id, []);
  const run2 = await core.store.runs.start(reqItem.id, 'owner', 'topic', 'orca', 'standard');
  await core.store.runs.finish(run2, 'done', rep2.id, []);
  await core.store.replacements.takePlace(reqItem.id, rep2.id, 'report');

  // Report v2 shows "Research for: research orca" and "Earlier reports: #rep1"
  const rep2Html = await (await req(`/item/${rep2.id}`, { headers: adminCookie })).text();
  expect(rep2Html).toContain('<strong>Research for:</strong>');
  expect(rep2Html).toContain(`href="/item/${reqItem.id}" class="alert-link">research orca</a>`);
  expect(rep2Html).toContain('data-mmx-earlier-reports');
  expect(rep2Html).toContain(`href="/item/${rep1.id}" class="link-secondary">#${rep1.id}`);

  // Archived request opened directly shows "Replaced by report #rep2 — Orca Report v2"
  const origHtml = await (await req(`/item/${reqItem.id}`, { headers: adminCookie })).text();
  expect(origHtml).toContain('data-mmx-replaced-by-report');
  expect(origHtml).toContain(`<strong>Replaced by report</strong> <a href="/item/${rep2.id}" class="alert-link">#${rep2.id} — Orca Report v2</a>`);

  // Feed shows report, NOT the archived request
  const feedAfter = await (await req('/', { headers: adminCookie })).text();
  expect(feedAfter).toContain('Orca Report v2');
  expect(feedAfter).not.toContain(`id="i${reqItem.id}"`);

  await core.close();
});

test('a run that stopped early but wrote its report is done: no "Research failed", no paid Retry, what limited it in plain words', async () => {
  const { core, req, adminCookie } = await setup();
  const mk = async (key: string, research: Record<string, unknown>) => {
    const it = await core.store.items.store({
      kind: 'note', source: 'note', sourceKey: key, contentHash: 'h' + key, title: `research: ${key}`, body: `research: ${key}`,
      owner: 'owner', visibility: 'public', trust: 'trusted', researchMarker: true, extra: { research },
      original: { bytes: new TextEncoder().encode(key), truncated: false },
    });
    await core.store.items.archive(it.id);
    return it.id;
  };
  // the live case: a standard run, capped by its reference cap, with its report
  const report = (await core.store.items.store({
    kind: 'report', source: 'research', sourceKey: 'cap-report', contentHash: 'hcap-report', title: 'Report', body: 'The report.',
    owner: 'owner', visibility: 'public', trust: 'trusted', original: { bytes: new TextEncoder().encode('r'), truncated: false },
  })).id;
  const done = await mk('capped-with-report', { state: 'capped', report, depth: 'standard' });
  const run = await core.store.runs.start(done, 'owner', 'marker', 'capped-with-report', 'topic');
  await core.store.runs.finish(run, 'capped', report, [], 'reference cap 10 reached');

  const feed = await (await req('/', { headers: adminCookie })).text();
  expect(feed).not.toContain('capped-with-report');
  expect(feed).not.toContain('daily limit reached');
  expect(feed).not.toContain('Research failed:');
  // the request's page: the report with what limited the run, no Retry
  const page = await (await req(`/item/${done}`, { headers: adminCookie })).text();
  expect(page).toContain(`href="/item/${report}"`);
  expect(page).toContain('Stopped at the reference limit');
  expect(page).not.toContain('Research failed');

  // Retry of a finished run is refused (it would pay for a second report): no job, the state stays
  const r = await core.api.call(adminPrincipal('owner'), 'confirm', { item: done, action: 'retry' });
  expect(r).toMatchObject({ ok: false, error: 'bad-request', message: `its research is done: the report is item ${report}; use Research again to run it once more` });
  expect((await core.store.jobs.ofItem(done)).filter(j => j.step === 'research')).toEqual([]);
  expect((await core.store.items.internal(done))!.extra.research).toMatchObject({ state: 'capped', report });
  expect(await core.store.requests.retry(done)).toBe(false);
  // a capped run without a report is still a failure to retry (its words are no longer "daily limit reached")
  const bare = await mk('capped-no-report', { state: 'capped' });
  const feed2 = await (await req('/', { headers: adminCookie })).text();
  expect(feed2).toContain('capped-no-report');
  expect(feed2).toContain('it stopped early');
  expect(await core.store.requests.retry(bare)).toBe(true);
  await core.close();
});
