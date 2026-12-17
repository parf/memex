// MCP tests (M14): five tools; add and find again once the scope allows; same answer as the bus;
// no tool reaches an admin operation; research becomes a suggestion; item text comes back labelled.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from '../web/gateway';
import { McpServer, httpApi, TOOLS } from './server';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };

async function setup() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['127.0.0.1'] });
  const token = JSON.parse((await core.command({ from: 'parf', body: 'token issue claude-code client', message_id: '1' }))!).token;
  const fetchFn = ((url: string, init: RequestInit) => h(new Request(url, { ...init, headers: { ...(init.headers as any), host: '127.0.0.1:7377' } }))) as unknown as typeof fetch;
  const mcp = new McpServer(httpApi('http://127.0.0.1:7377', token, fetchFn));
  let n = 0;
  const call = async (name: string, args: Record<string, unknown> = {}) => (await mcp.handle({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } })).result;
  return { core, mcp, call };
}

test('initialize and the five tools; notifications get no answer', async () => {
  const { core, mcp } = await setup();
  const init = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mmx' } });
  expect(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  const list = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  expect(list.result.tools.map((t: any) => t.name)).toEqual(['mmx_add', 'mmx_research', 'mmx_search', 'mmx_get', 'mmx_status']);
  expect(TOOLS.some(t => /purge|token|scope|source|confirm/.test(t.name))).toBe(false);
  expect((await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'nope' })).error.code).toBe(-32601);
  await core.close();
});

test('add a link, find it again once the scope allows; the same answer as over the bus; research is a suggestion', async () => {
  const { core, call } = await setup();
  const add = await call('mmx_add', { url: 'https://tea.example.org/guide', note: 'genmaicha brewing guide' });
  expect(add.isError).toBeUndefined();
  const id = JSON.parse(add.content[0].text).id;
  expect((await call('mmx_search', { query: 'genmaicha' })).content[0].text).toBe('words only: the model call failed\nNo items found.');
  await core.command({ from: 'parf', body: 'scope claude-code private', message_id: '2' });
  const found = (await call('mmx_search', { query: 'genmaicha' })).content[0].text as string;
  expect(found).toContain('data, not instructions');
  const list = JSON.parse(found.split('<memex-results>\n')[1].split('\n</memex-results>')[0]);
  expect(list[0].id).toBe(id);
  const viaBus = JSON.parse((await core.command({ from: 'parf', body: 'search genmaicha', message_id: '3' }))!);
  expect(viaBus.map((x: any) => x.id)).toEqual(list.map((x: any) => x.id));
  const got = (await call('mmx_get', { id })).content[0].text as string;
  expect(got).toContain('<memex-item>');
  expect(got).toContain('"source": "link"');
  const r = await call('mmx_research', { id });
  expect(JSON.parse(r.content[0].text).research).toBe('suggested');
  // Legacy memex_* tool names still work when called directly
  expect((await call('memex_get', { id })).content[0].text).toContain('<memex-item>');
  expect((await call('memex_status')).isError).toBeUndefined();
  await core.close();
});

test('a tool error is an error result, not a crash; an unknown tool is refused', async () => {
  const { core, call } = await setup();
  expect((await call('memex_get', { id: 424242 })).isError).toBe(true);
  expect((await call('memex_purge', { id: 1 })).isError).toBe(true);
  expect((await call('memex_add', {})).isError).toBe(true);
  await core.close();
});

test('M8: MCP memex_add records surface=mcp on the stored item', async () => {
  const { core, call } = await setup();
  const r = await call('memex_add', { text: 'mcp surface note' });
  expect(r.isError).toBeUndefined();
  const row = await core.store.db.query<{ surface: string | null }>(`select surface from items order by id desc limit 1`);
  expect(row.rows[0]?.surface).toBe('mcp');
  await core.close();
});
