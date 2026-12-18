// M41 (D63): search leaves out viewer-downvoted and archived items and reports their counts
// identically across API, CLI, bus, MCP, and web; marks starred/upvoted; golden MRR unchanged.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { runSearch } from '../core/golden';
import { cliRequest, format } from '../cli/cli';
import { McpServer } from '../mcp/server';
import { gateway, type Relay } from '../web/gateway';
import { WebUi } from '../web/ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async () => { throw new Error('no bus'); },
  bigfileGet: async () => new Uint8Array(),
};
const db = sharedStore();
afterAll(() => db.close());

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const adminTok = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const aliceTok = JSON.parse((await core.command({ from: 'parf', body: 'token issue alice client', message_id: '2' }))!).token as string;
  await core.store.db.query(`update principals set user_name = 'alice' where name = 'alice'`);
  const req = (path: string, init: RequestInit & { token?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = async (tok: string) => {
    const r = await req('/login', { method: 'POST', body: new URLSearchParams({ token: tok }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return { cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  const mcpCall = async (tok: string, name: string, args: Record<string, unknown>) => {
    const srv = new McpServer(async (op, a) => {
      const r = await req(`/api/${op}`, { method: 'POST', token: tok, body: JSON.stringify(a) });
      return { status: r.status, body: await r.json() };
    });
    const res = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return (res as any).result;
  };
  return { core, req, adminTok, aliceTok, adminCookie: await login(adminTok), aliceCookie: await login(aliceTok), mcpCall };
}

test('M41: hides viewer-downvoted & archived with counts across API, CLI, bus, MCP, and web; per-viewer isolation; markers', async () => {
  const { core, req, adminTok, aliceTok, adminCookie, aliceCookie, mcpCall } = await setup();

  const mk = (key: string, title: string, visibility: 'public' | 'private' = 'public') => core.store.items.store({
    kind: 'note', source: 'note', sourceKey: key, contentHash: `h-${key}`,
    title, body: `${title} orca whale benchmark notes`,
    owner: 'owner', visibility, trust: 'trusted',
    original: { bytes: new TextEncoder().encode(key), truncated: false },
  });

  const keep = await mk('k1', 'Orca active starred');
  const up = await mk('k2', 'Orca upvoted note');
  const down = await mk('k3', 'Orca downvoted note');
  const arch = await mk('k4', 'Orca archived note');
  const privArch = await mk('k5', 'Orca private archived', 'private');

  await core.store.items.setUserState('owner', keep.id, { starred: true });
  await core.store.votes.set('owner', up.id, 'up');
  await core.store.votes.set('owner', down.id, 'down');
  await core.store.items.archive(arch.id);
  await core.store.items.archive(privArch.id);

  // 1. API op (with_reason: true): admin sees keep + up, hides down (1) + arch + privArch (2)
  const apiRes: any = await (await req('/api/search', {
    method: 'POST', token: adminTok, body: JSON.stringify({ q: 'orca', with_reason: true }),
  })).json();
  expect(apiRes.ok).toBe(true);
  expect(apiRes.data.hits.map((x: any) => x.id).sort()).toEqual([keep.id, up.id].sort());
  expect(apiRes.data.hidden).toEqual({ downvoted: 1, archived: 2 });
  const keepHit = apiRes.data.hits.find((x: any) => x.id === keep.id);
  const upHit = apiRes.data.hits.find((x: any) => x.id === up.id);
  expect(keepHit.starred).toBe(true);
  expect(upHit.vote).toBe('up');

  // 2. API with all: true brings back downvoted + archived and hidden becomes 0/0
  const apiAll: any = await (await req('/api/search', {
    method: 'POST', token: adminTok, body: JSON.stringify({ q: 'orca', with_reason: true, all: true }),
  })).json();
  expect(apiAll.data.hits.map((x: any) => x.id).sort()).toEqual([keep.id, up.id, down.id, arch.id, privArch.id].sort());
  expect(apiAll.data.hidden).toEqual({ downvoted: 0, archived: 0 });
  expect(apiAll.data.hits.find((x: any) => x.id === down.id).vote).toBe('down');
  expect(apiAll.data.hits.find((x: any) => x.id === arch.id).archived).toBe(true);

  // 3. CLI: cliRequest parses --all; format marks ★ and 👍 and appends "1 downvoted · 2 archived"
  expect(cliRequest(['s', 'orca', '--all']).cmd).toEqual({ op: 'search', args: { q: 'orca', all: true, with_reason: true } });
  const cliOut = format('search', apiRes.data);
  expect(cliOut).toContain('★ Orca active starred');
  expect(cliOut).toContain('👍 Orca upvoted note');
  expect(cliOut).not.toContain('Orca downvoted note');
  expect(cliOut).not.toContain('Orca archived note');
  expect(cliOut).toContain('\n1 downvoted · 2 archived');
  const cliAllOut = format('search', apiAll.data);
  expect(cliAllOut).toContain('[downvoted] Orca downvoted note');
  expect(cliAllOut).toContain('[archived] Orca archived note');
  expect(cliAllOut).not.toContain('1 downvoted');

  // 4. Bus JSON command gives identical hits & hidden counts
  const busJson = JSON.parse((await core.command({ from: 'parf', body: JSON.stringify({ method: 'search', q: 'orca', with_reason: true }), message_id: 'b1' }))!);
  expect(busJson.hits.map((x: any) => x.id)).toEqual(apiRes.data.hits.map((x: any) => x.id));
  expect(busJson.hidden).toEqual({ downvoted: 1, archived: 2 });

  // 5. MCP mmx_search (admin token): same hits, starred/vote fields, and "1 downvoted · 2 archived"; all=true restores them
  const mcpDef = (await mcpCall(adminTok, 'mmx_search', { query: 'orca' })).content[0].text as string;
  const mcpList = JSON.parse(mcpDef.split('<memex-results>\n')[1].split('\n</memex-results>')[0]);
  expect(mcpList.map((x: any) => x.id).sort()).toEqual([keep.id, up.id].sort());
  expect(mcpList.find((x: any) => x.id === keep.id).starred).toBe(true);
  expect(mcpList.find((x: any) => x.id === up.id).vote).toBe('up');
  expect(mcpDef).toContain('\n1 downvoted · 2 archived');
  const mcpAll = (await mcpCall(adminTok, 'mmx_search', { query: 'orca', all: true })).content[0].text as string;
  const mcpAllList = JSON.parse(mcpAll.split('<memex-results>\n')[1].split('\n</memex-results>')[0]);
  expect(mcpAllList.map((x: any) => x.id).sort()).toEqual([keep.id, up.id, down.id, arch.id, privArch.id].sort());
  expect(mcpAll).not.toContain('1 downvoted');

  // 6. Per-viewer isolation & non-admin visibility:
  //    Alice (client) sees owner's downvoted item (someone else's downvote hides nothing!),
  //    does NOT see archived counts (archived is admin-only), and her own downvote hides only for her.
  const aliceRes: any = await (await req('/api/search', {
    method: 'POST', token: aliceTok, body: JSON.stringify({ q: 'orca', with_reason: true }),
  })).json();
  expect(aliceRes.data.hits.map((x: any) => x.id).sort()).toEqual([keep.id, up.id, down.id].sort());
  expect(aliceRes.data.hidden).toEqual({ downvoted: 0, archived: 0 });
  await core.store.votes.set('alice', keep.id, 'down');
  const aliceAfter: any = await (await req('/api/search', {
    method: 'POST', token: aliceTok, body: JSON.stringify({ q: 'orca', with_reason: true }),
  })).json();
  expect(aliceAfter.data.hits.map((x: any) => x.id)).not.toContain(keep.id);
  expect(aliceAfter.data.hidden).toEqual({ downvoted: 1, archived: 0 });
  // Owner still sees keep.id (Alice's downvote hides nothing for owner!)
  const ownerAfter: any = await (await req('/api/search', {
    method: 'POST', token: adminTok, body: JSON.stringify({ q: 'orca', with_reason: true }),
  })).json();
  expect(ownerAfter.data.hits.map((x: any) => x.id)).toContain(keep.id);

  // 7. Web search: hides downvoted + archived, renders link "1 downvoted · 2 archived", clicking ?all=true shows them marked
  const webDef = await (await req('/?q=orca', { headers: adminCookie })).text();
  expect(webDef).toContain('Orca active starred');
  expect(webDef).not.toContain('Orca downvoted note');
  expect(webDef).not.toContain('Orca archived note');
  expect(webDef).toContain('data-mmx-search-hidden');
  expect(webDef).toContain('href="/?q=orca&amp;all=true"');
  expect(webDef).toContain('>1 downvoted · 2 archived</a>');

  const webAll = await (await req('/?q=orca&all=true', { headers: adminCookie })).text();
  expect(webAll).toContain('Orca downvoted note');
  expect(webAll).toContain('Orca archived note');
  expect(webAll).toContain('data-mmx-downvoted-badge');
  expect(webAll).toContain('>Downvoted</span>');
  expect(webAll).toContain('>Archived</span>');
  expect(webAll).not.toContain('data-mmx-search-hidden');

  // Alice on web: sees "1 downvoted" (no archived part)
  const webAlice = await (await req('/?q=orca', { headers: aliceCookie })).text();
  expect(webAlice).toContain('>1 downvoted</a>');
  expect(webAlice).not.toContain('archived</a>');

  await core.close();
});

test('M41: golden search set is scored without viewer votes or stars so MRR never moves', async () => {
  const { core } = await setup();
  const admin = { name: 'boss', user: 'owner', role: 'admin' as const, seesPrivate: true, mayResearch: true };

  const a = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'g-matcha', contentHash: 'hg1',
    title: 'Matcha whisking guide', body: 'Matcha ceremonial whisking temperature 70C',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('g1'), truncated: false },
  });
  const b = await core.store.items.store({
    kind: 'note', source: 'note', sourceKey: 'g-other', contentHash: 'hg2',
    title: 'Matcha casual note', body: 'A short mention of matcha',
    owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('g2'), truncated: false },
  });

  const set = { name: 'g-m41', queries: [{ q: 'matcha whisking', expect: ['g-matcha'] }] };
  const before = await runSearch(core.store, admin, set, null);
  expect(before.scores.mrr).toBe(1);
  expect(before.scores.recallAt10).toBe(1);

  // Downvote the expected top hit and upvote + star the distractor -> golden MRR must stay identical!
  await core.store.votes.set('owner', a.id, 'down');
  await core.store.votes.set('owner', b.id, 'up');
  await core.store.items.setUserState('owner', b.id, { starred: true });

  const after = await runSearch(core.store, admin, set, null);
  expect(after.scores.mrr).toBe(before.scores.mrr);
  expect(after.scores.recallAt10).toBe(before.scores.recallAt10);

  await core.close();
});
