// Which tools are offered (Mcp.md, MEMEX_MCP_TOOLS): tools/list shows only those, a call to any other
// tool is an error that reaches no API, and the default is all five.
import { test, expect } from 'bun:test';
import { McpServer, offeredTools, TOOLS, type CallApi } from './server';

const ALL = TOOLS.map(t => t.name);
function server(offered?: string[]) {
  const seen: string[] = [];
  const api: CallApi = async op => { seen.push(op); return { status: 200, body: { ok: true, data: op === 'search' || op === 'related' ? [] : { id: 1 } } }; };
  const mcp = offered ? new McpServer(api, offered) : new McpServer(api);
  const list = async () => ((await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools as any[]).map(t => t.name);
  const call = async (name: string, args: Record<string, unknown> = {}) => (await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })).result;
  return { list, call, seen };
}

test('the list: unset or empty is all five; names with or without the prefix, in the tools\' own order; a typo is an error', () => {
  for (const v of [undefined, '', ' ', ' , ,']) expect(offeredTools(v)).toEqual(ALL);
  expect(offeredTools('mmx_get,mmx_search')).toEqual(['mmx_search', 'mmx_get']);
  expect(offeredTools('memex_get,memex_search')).toEqual(['mmx_search', 'mmx_get']);
  expect(offeredTools(' Search , get,search ')).toEqual(['mmx_search', 'mmx_get']);
  expect(offeredTools(ALL.join(','))).toEqual(ALL);
  expect(() => offeredTools('mmx_search,mmx_purge')).toThrow('unknown tool mmx_purge');
  expect(() => offeredTools('memex_search,memex_purge')).toThrow('unknown tool memex_purge');
  expect(() => offeredTools('serach')).toThrow('unknown tool mmx_serach');
});

test('by default all five are listed and answer', async () => {
  const s = server();
  expect(await s.list()).toEqual(ALL);
  expect((await s.call('mmx_status')).isError).toBeUndefined();
  expect((await s.call('memex_status')).isError).toBeUndefined();
});

test('only the offered tools are listed; a call to another tool is an error and reaches no API', async () => {
  const s = server(offeredTools('mmx_search,mmx_get'));
  expect(await s.list()).toEqual(['mmx_search', 'mmx_get']);
  expect((await s.call('mmx_search', { query: 'x' })).isError).toBeUndefined();
  expect((await s.call('memex_get', { id: 1 })).isError).toBeUndefined();
  expect(s.seen).toEqual(['search', 'get', 'related']);
  for (const [name, args] of [['mmx_add', { text: 'a' }], ['memex_add', { url: 'https://x.example.org' }], ['mmx_research', { topic: 't' }], ['mmx_status', {}]] as const) {
    const r = await s.call(name, args);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(`memex: tool ${name} is not offered here`);
  }
  expect((await s.call('mmx_purge')).content[0].text).toBe('memex: no tool mmx_purge');
  expect(s.seen).toEqual(['search', 'get', 'related']);
});

test('bin/memex-mcp.ts reads MEMEX_MCP_TOOLS: it lists only those, and a bad name stops the start', async () => {
  const bin = new URL('../../bin/memex-mcp.ts', import.meta.url).pathname;
  const env = { PATH: process.env.PATH ?? '', MEMEX_TOKEN: `mx_${'0'.repeat(8)}_${'0'.repeat(32)}`, MEMEX_URL: 'http://127.0.0.1:9' };
  const run = async (tools?: string) => {
    const p = Bun.spawn(['bun', bin], { env: tools === undefined ? env : { ...env, MEMEX_MCP_TOOLS: tools }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memex_add', arguments: { text: 'a' } } }) + '\n');
    p.stdin.end();
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, err, answers: out.trim() ? out.trim().split('\n').map(l => JSON.parse(l)) : [] };
  };
  const some = await run('search,mmx_status');
  expect(some.code).toBe(0);
  expect(some.answers.find(a => a.id === 1).result.tools.map((t: any) => t.name)).toEqual(['mmx_search', 'mmx_status']);
  expect(some.answers.find(a => a.id === 2).result).toMatchObject({ isError: true, content: [{ text: 'memex: tool memex_add is not offered here' }] });
  expect((await run()).answers.find(a => a.id === 1).result.tools.map((t: any) => t.name)).toEqual(ALL);
  const bad = await run('memex_search,memex_token');
  expect(bad.code).toBe(2);
  expect(bad.err).toContain('MEMEX_MCP_TOOLS: unknown tool memex_token');
  expect(bad.answers).toEqual([]);

  // Accepts both new mmx_ tokens and legacy mx_ tokens; rejects non-tokens
  const runTok = async (tok: string) => {
    const p = Bun.spawn(['bun', bin], { env: { PATH: process.env.PATH ?? '', MEMEX_TOKEN: tok, MEMEX_URL: 'http://127.0.0.1:9' }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
    p.stdin.end();
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, err, out };
  };
  expect((await runTok(`mmx_${'a'.repeat(8)}_${'b'.repeat(32)}`)).code).toBe(0);
  expect((await runTok(`mx_${'a'.repeat(8)}_${'b'.repeat(32)}`)).code).toBe(0);
  expect((await runTok('not-a-token')).code).toBe(2);
});
