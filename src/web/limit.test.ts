// The daily limit in Settings (/config/limit, admin; parf 2026-12-18): shown with today's spending, set with the same
// audited setter as `mmx limit`, a refused value kept with its reason; a refusal in numbers, and a retry after raising.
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

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const client = JSON.parse((await core.command({ from: 'parf', body: 'token issue cli1 client', message_id: '2' }))!).token as string;
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = async (tok: string) => {
    const r = await req('/login', { method: 'POST', body: new URLSearchParams({ token: tok }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  return { core, req, admin: await login(admin), client: await login(client) };
}

const csrf = (html: string) => html.match(/action="\/config\/limit"[^]*?name=_f value="([^"]+)"/)![1];

test('Settings → Daily limit: shown with today\'s spending, set (audited, the runtime uses it at once), a refused value kept', async () => {
  const { core, req, admin, client } = await setup();
  expect(S.dailyUsd).toBe(10);                                                       // the code default
  const page = await (await req('/config/limit', { headers: admin })).text();
  expect(page).toContain('href="/config/limit"');                                    // in the Settings menu
  expect(page).toContain('Daily limit');
  expect(page).toContain('Spent today 0.00 USD · left 10.00 USD');
  expect(page).toContain('value="10"');
  expect(page).toContain('At the limit, paid AI and data requests pause for the day. Set 0 to stop them now.');
  expect(page).not.toContain('held by running work');
  // a client neither sees the entry nor the page
  expect(await (await req('/status', { headers: client })).text()).not.toContain('href="/config/limit"');
  expect((await req('/config/limit', { headers: client })).status).toBe(403);

  const post = async (usd: string) => req('/config/limit', {
    method: 'POST', headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: csrf(await (await req('/config/limit', { headers: admin })).text()), usd }),
  });
  const ok = await post('3.5');
  expect(ok.status).toBe(303);
  expect(ok.headers.get('location')).toBe('/config/limit?saved=1');
  expect((await core.api.call(adminPrincipal('owner'), 'usage', { days: 1 }) as any).data.daily_limit_usd).toBe(3.5);
  expect((await core.budget.state()).daily_limit_usd).toBe(3.5);
  const audit = (await core.store.access.auditLog(5, null)) as any[];
  expect(audit.some(a => a.op === 'limit')).toBe(true);
  const saved = await (await req('/config/limit?saved=1', { headers: admin })).text();
  expect(saved).toContain('value="3.5"');
  expect(saved).toContain('Saved');

  // an empty field is not 0 (that would stop every paid call), and an out-of-range value says why; the draft stays
  for (const [usd, why] of [['', 'Enter an amount in USD, e.g. 10.'], ['2000', 'usd is between 0 and 1000']]) {
    const bad = await post(usd);
    expect(bad.status).toBe(303);
    const shown = await (await req(bad.headers.get('location')!, { headers: admin })).text();
    expect(shown).toContain(`⚠ ${why}`);
    expect(shown).toContain(`value="${usd}"`);
    expect(shown).toContain('is-invalid');
  }
  expect((await core.budget.state()).daily_limit_usd).toBe(3.5);
  await core.close();
});

test('a single-item action over the limit is refused in numbers; after raising the limit the same request goes', async () => {
  const { core } = await setup();
  const owner = adminPrincipal('owner');
  const add = await core.api.call(owner, 'add', { text: 'Orca reviews pull requests. Pro costs 1,299 per year. It explains each finding in plain words.' }) as any;
  const id = Number(add.data.id);
  const est = await core.api.call(owner, 'rewrite', { action: 'estimate', id }) as any;
  expect(est.data.eligible).toBe(true);
  await core.api.call(owner, 'limit', { usd: est.data.cost_usd / 2 });
  const refused = await core.api.call(owner, 'rewrite', { action: 'go', id }) as any;
  expect(refused).toMatchObject({ ok: false, error: 'bad-request' });
  expect(refused.message).toMatch(/^Daily limit: spent \$0\.00 \+ this rewrite up to \$[\d.]+ would pass \$[\d.]+\. Raise the limit in Settings or retry tomorrow\.$/);
  expect((await core.store.jobs.ofItem(id)).some(j => j.step === 'rewrite')).toBe(false);   // nothing stuck behind the refusal
  await core.api.call(owner, 'limit', { usd: 10 });
  const went = await core.api.call(owner, 'rewrite', { action: 'go', id }) as any;
  expect(went.ok).toBe(true);
  expect(went.data.job).toBeGreaterThan(0);
  await core.close();
});

test('chat ask over the limit: the refusal in numbers (not "No items found"), and memex knows it as its own reply', async () => {
  const { core } = await setup();
  const owner = adminPrincipal('owner');
  await core.api.call(owner, 'limit', { usd: 0.0001 });
  const r = await core.askEstimate(owner, 'what is orca?');
  expect(r).toMatchObject({ ok: false, error: 'denied' });
  expect((r as any).message).toMatch(/^Daily limit: spent \$0\.00 \+ this question up to \$[\d.]+ would pass \$0\.0001\. Raise the limit in Settings or retry tomorrow\.$/);
  await core.close();
});

test('the limit form: no CSRF token or a client is refused, the limit unchanged', async () => {
  const { core, req, admin, client } = await setup();
  const before = (await core.budget.state()).daily_limit_usd;
  const noTok = await req('/config/limit', { method: 'POST', headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ usd: '1' }) });
  expect(noTok.status).toBeGreaterThanOrEqual(400);
  const page = await (await req('/status', { headers: client })).text();
  const tok = page.match(/name=_f value="([^"]+)"/)![1];
  const asClient = await req('/config/limit', { method: 'POST', headers: { ...client, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f: tok, usd: '1' }) });
  expect(asClient.status).toBe(403);
  expect((await core.budget.state()).daily_limit_usd).toBe(before);
  await core.close();
});

test('research over the limit through the worker: the feed says why in numbers; raising the limit in Settings lets it go', async () => {
  const { core, req, admin } = await setup();
  const owner = adminPrincipal('owner');
  await core.api.call(owner, 'limit', { usd: 0.01 });                               // below a standard run's ceiling
  const it = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'lim-req', contentHash: 'hlim-req', title: 'research: local embeddings', body: 'research: local embeddings',
    owner: 'owner', visibility: 'public', trust: 'trusted', researchMarker: true, extra: { research: { state: 'queued', how: 'marker', by: 'owner', depth: 'standard' } },
    original: { bytes: new TextEncoder().encode('lim'), truncated: false },
  });
  await core.store.items.archive(it.id);
  await core.store.db.query(`delete from jobs where item_id=$1`, [it.id]);
  await core.store.jobs.add(it.id, 'research', 1);
  await core.worker.tick(); await Bun.sleep(50);
  const job = (await core.store.jobs.ofItem(it.id)).find(j => j.step === 'research')!;
  expect(job).toMatchObject({ state: 'waiting', wait_reason: 'daily_limit' });
  expect(job.error).toBe('Daily limit: spent $0.00 + this run up to $0.15 would pass $0.01. Raise the limit in Settings or retry tomorrow.');
  const feed = await (await req('/', { headers: admin })).text();
  expect(feed).toContain('data-mmx-research-entry="limit"');
  expect(feed).toContain('⚠ Daily limit: spent $0.00 + this run up to $0.15 would pass $0.01. Raise the limit in Settings or retry tomorrow.');
  expect(feed).toContain('href="/config/limit"');
  expect(feed).not.toContain('Researching: <a');
  const tok = (await (await req('/config/limit', { headers: admin })).text()).match(/action="\/config\/limit"[^]*?name=_f value="([^"]+)"/)![1];
  await req('/config/limit', { method: 'POST', headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _f: tok, usd: '10' }) });
  const after = (await core.store.jobs.ofItem(it.id)).find(j => j.step === 'research')!;
  expect(after.state).not.toBe('waiting');                                          // released by the raise, not at midnight
  expect(String(after.error ?? '')).not.toContain('Daily limit');
  expect(await (await req('/', { headers: admin })).text()).not.toContain('data-mmx-research-entry="limit"');
  await core.close();
});
