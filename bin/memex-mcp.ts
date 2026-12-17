#!/usr/bin/env bun
// memex MCP server (stdio). Configure in an AI client, e.g. Claude Code:
//   claude mcp add memex -e MEMEX_TOKEN=<token> -- bun /path/to/memex/bin/memex-mcp.ts
// MEMEX_URL: the local endpoint, default http://127.0.0.1:7377. MEMEX_TOKEN: this client's own token
// (memex token issue <name> client); by default it sees nothing private until the admin widens it.
// MEMEX_MCP_TOOLS: the tools to offer, a comma list (e.g. memex_search,memex_get); default all five.
import { McpServer, httpApi, offeredTools } from '../src/mcp/server.js';

const token = process.env.MEMEX_TOKEN ?? '';
if (!/^(?:mmx|mx)_[0-9a-f]{8}_/.test(token)) { process.stderr.write('memex-mcp: set MEMEX_TOKEN to this client\'s memex token\n'); process.exit(2); }
let offered: string[];
try { offered = offeredTools(process.env.MEMEX_MCP_TOOLS); }
catch (e) { process.stderr.write(`memex-mcp: MEMEX_MCP_TOOLS: ${(e as Error).message}\n`); process.exit(2); }
const server = new McpServer(httpApi(process.env.MEMEX_URL ?? 'http://127.0.0.1:7377', token), offered);

let buf = '';
const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n');
for await (const chunk of process.stdin) {
  buf += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
  let nl: number;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); continue; }
    server.handle(msg).then(r => { if (r) out(r); }, e => out({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: String((e as Error).message).slice(0, 200) } }));
  }
}
