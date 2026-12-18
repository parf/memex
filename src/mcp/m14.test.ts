// M14 acceptance audit (TODO.md#M14, Mcp.md): one test per clause, driving the MCP server in-process
// against an in-memory core through the real gateway. Nothing here touches a bus or a network.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from '../web/gateway';
import { OPS } from '../access/access';
import { McpServer, httpApi, TOOLS, type CallApi } from './server';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
const NAMES = ['mmx_add', 'mmx_research', 'mmx_search', 'mmx_get', 'mmx_status'];
const ADMIN_ONLY = Object.keys(OPS).filter(op => !OPS[op]!.includes('client'));

/** A core, the gateway in front of it, a client token, and an MCP server that records every API call it makes. */
async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['127.0.0.1'] });
  let seq = 100;
  const bus = async (body: string) => (await core.command({ from: 'parf', body, message_id: String(++seq) }))!;
  const token = JSON.parse(await bus('token issue claude-code client')).token as string;
  const fetchFn = ((url: string, init: RequestInit) => h(new Request(url, { ...init, headers: { ...(init.headers as any), host: '127.0.0.1:7377' } }))) as unknown as typeof fetch;
  const http = httpApi('http://127.0.0.1:7377', token, fetchFn);
  const seen: { op: string; args: Record<string, unknown> }[] = [];
  const api: CallApi = (op, args) => { seen.push({ op, args }); return http(op, args); };
  const mcp = new McpServer(api);
  let n = 0;
  const call = async (name: string, args: Record<string, unknown> = {}) => (await mcp.handle({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } })).result;
  return { core, mcp, call, bus, http, seen };
}
const block = (text: string, tag: string) => JSON.parse(text.split(`<${tag}>\n`)[1]!.split(`\n</${tag}>`)[0]!);

test('clause 1: tools/list gives exactly the five tools, each with a description and an object schema', async () => {
  const mcp = new McpServer(async () => { throw new Error('tools/list calls nothing'); });
  const tools = (await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools as any[];
  expect(tools.map(t => t.name)).toEqual(NAMES);
  for (const t of tools) {
    expect(Object.keys(t).sort()).toEqual(['description', 'inputSchema', 'name']);
    expect(t.description.length).toBeGreaterThan(20);
    expect(t.inputSchema.type).toBe('object');
    expect(typeof t.inputSchema.properties).toBe('object');
    for (const r of t.inputSchema.required ?? []) expect(Object.keys(t.inputSchema.properties)).toContain(r);
  }
  const props = Object.fromEntries(tools.map(t => [t.name, Object.keys(t.inputSchema.properties).sort()]));
  expect(props).toEqual({
    mmx_add: ['deep', 'note', 'research', 'text', 'url'], mmx_research: ['deep', 'id', 'topic', 'url'],   // M42: deep
    mmx_search: ['all', 'kind', 'limit', 'query', 'source'], mmx_get: ['id'], mmx_status: [],
  });
  expect(tools.find(t => t.name === 'mmx_search').inputSchema.required).toEqual(['query']);
  expect(tools.find(t => t.name === 'mmx_get').inputSchema.required).toEqual(['id']);
});

test('clause 2: a client adds a link and finds it again only once its scope allows', async () => {
  const { core, call, bus } = await setup();
  const add = await call('memex_add', { url: 'https://tea.example.org/sencha', note: 'sencha steeping times' });
  expect(add.isError).toBeUndefined();
  const id = JSON.parse(add.content[0].text).id as number;
  expect(id).toBeGreaterThan(0);
  // default scope: nothing private, so neither search nor get shows it
  expect((await call('memex_search', { query: 'sencha' })).content[0].text).toBe('words only: the model call failed\nNo items found.');
  expect((await call('memex_get', { id })).isError).toBe(true);
  await bus('scope claude-code private');
  const hits = block((await call('memex_search', { query: 'sencha' })).content[0].text, 'memex-results');
  expect(hits.map((x: any) => x.id)).toEqual([id]);
  expect(hits[0]).toMatchObject({ kind: 'page', source: 'link', url: 'https://tea.example.org/sencha' });
  const item = block((await call('memex_get', { id })).content[0].text, 'memex-item');
  expect(item).toMatchObject({ id, url: 'https://tea.example.org/sencha', source: 'link' });
  await core.close();
});

test('clause 3: search, get and status give the same result through MCP and through the bus', async () => {
  const { core, call, bus, http } = await setup();
  await bus('scope claude-code private');
  const a = JSON.parse((await call('memex_add', { text: 'oolong is half oxidised' })).content[0].text).id as number;
  const b = JSON.parse(await bus('add oolong roasting notes')).id as number;
  // search: the same items in the same order, with the same fields
  const viaMcp = block((await call('memex_search', { query: 'oolong' })).content[0].text, 'memex-results') as any[];
  const viaBus = JSON.parse(await bus('search oolong')) as any[];
  expect(viaMcp.map(x => x.id).sort()).toEqual([a, b].sort());
  const pick = (x: any) => ({ id: x.id, title: x.title, kind: x.kind, source: x.source, url: x.url ?? null, created_at: x.created_at });
  expect(viaMcp.map(x => pick(x))).toEqual(viaBus.map(x => pick(x)));
  // get: the same item
  for (const id of [a, b]) {
    const m = block((await call('memex_get', { id })).content[0].text, 'memex-item');
    const g = JSON.parse(await bus(`get ${id}`));
    for (const k of ['id', 'kind', 'title', 'source', 'author', 'url', 'created_at', 'body']) expect(m[k] ?? null).toEqual(g[k] ?? null);
  }
  // status: exactly the API's answer for this token; the owner on the bus sees the same values and
  // more (sources, estimates, backups), never different ones
  const sm = JSON.parse((await call('memex_status')).content[0].text);
  expect(sm).toEqual((await http('status', {})).body.data);
  const sb = JSON.parse(await bus('status'));
  expect(Object.keys(sm).length).toBeGreaterThan(3);
  for (const k of Object.keys(sm)) expect(sm[k]).toEqual(sb[k]);
  await core.close();
});

test('clause 4a: every tool, in every argument shape, calls only operations a client may call', async () => {
  const { core, call, bus, seen } = await setup();
  await bus('scope claude-code private');   // so memex_get finds its item and asks for related ones too
  const smuggle = { op: 'purge', method: 'token', role: 'admin', visibility: 'public', name: 'x', action: 'issue', yes: true };
  const shapes: [string, Record<string, unknown>][] = [
    ['memex_add', { text: 'a note' }], ['memex_add', { url: 'https://x.example.org/a', note: 'n', research: true }], ['memex_add', {}],
    ['memex_research', { id: 1 }], ['memex_research', { url: 'https://x.example.org/b' }], ['memex_research', { topic: 'tea' }], ['memex_research', {}],
    ['memex_search', { query: 'note', kind: 'note', source: 'x', limit: 500 }], ['memex_search', {}],
    ['memex_get', { id: 1 }], ['memex_get', {}], ['memex_status', {}],
  ];
  for (const [name, args] of shapes) { await call(name, args); await call(name, { ...args, ...smuggle }); }
  const ops = [...new Set(seen.map(s => s.op))].sort();
  expect(ops).toEqual(['add', 'get', 'link', 'related', 'research', 'search', 'status']);
  for (const op of ops) expect(OPS[op]).toContain('client');
  // no argument reaches the API except the ones the tool names
  const allowed: Record<string, string[]> = { add: ['text', 'research'], link: ['url', 'research', 'note'], research: ['id', 'url'], search: ['q', 'kind', 'source', 'limit', 'with_reason'], get: ['id'], related: ['id'], status: [] };
  for (const s of seen) for (const k of Object.keys(s.args)) expect(allowed[s.op]).toContain(k);
  expect(Math.max(...seen.filter(s => s.op === 'search').map(s => Number(s.args.limit)))).toBeLessThanOrEqual(50);
  await core.close();
});

test('clause 4b: no admin operation can be reached through any tool name, and the client token is refused each one', async () => {
  const { core, mcp, call, http, seen } = await setup();
  expect(ADMIN_ONLY).toEqual(expect.arrayContaining(['purge', 'token', 'scope', 'source', 'confirm', 'limit', 'backup', 'audit', 'principals']));
  for (const t of TOOLS) for (const op of ADMIN_ONLY) expect(t.name).not.toBe(`memex_${op}`);
  for (const op of ADMIN_ONLY) {
    for (const name of [op, `memex_${op}`, `memex_add/${op}`, `../api/${op}`]) {
      const r = await call(name, { id: 1, name: 'x', role: 'admin', action: 'issue' });
      expect(r.isError).toBe(true);
    }
    // a method that is not tools/call is no back door either
    expect((await mcp.handle({ jsonrpc: '2.0', id: 9000, method: op, params: {} })).error.code).toBe(-32601);
    expect((await mcp.handle({ jsonrpc: '2.0', id: 9001, method: `tools/${op}`, params: {} })).error.code).toBe(-32601);
  }
  expect(seen).toEqual([]);   // none of the above reached the API at all
  // and if it did: the token an AI client holds is refused every admin operation by the API itself
  for (const op of ADMIN_ONLY) {
    const r = await http(op, { id: 1, name: 'x', role: 'client', action: 'list' });
    expect(r.body.ok).toBe(false);
    expect(r.body.error).toBe('denied');
    expect(r.status).toBe(403);
  }
  await core.close();
});

test('clause 1, as a client starts it: bin/memex-mcp.ts lists the five tools over stdio and refuses a start without a token', async () => {
  const bin = new URL('../../bin/memex-mcp.ts', import.meta.url).pathname;
  // the address is one nothing listens on: tools/list must not need the endpoint
  const env = { PATH: process.env.PATH ?? '', MEMEX_TOKEN: `mx_${'0'.repeat(8)}_${'0'.repeat(32)}`, MEMEX_URL: 'http://127.0.0.1:9' };
  const p = Bun.spawn(['bun', bin], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  p.stdin.end();
  const lines = (await new Response(p.stdout).text()).trim().split('\n').map(l => JSON.parse(l));
  expect(await p.exited).toBe(0);
  expect(lines.map(l => l.id)).toEqual([1, 2]);   // one answer per request, none for the notification
  expect(lines[0].result.serverInfo.name).toBe('mmx');
  expect(lines[1].result.tools.map((t: any) => t.name)).toEqual(NAMES);
  const bare = Bun.spawn(['bun', bin], { env: { PATH: process.env.PATH ?? '' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  expect(await bare.exited).toBe(2);
  expect(await new Response(bare.stderr).text()).toContain('MEMEX_TOKEN');
});
