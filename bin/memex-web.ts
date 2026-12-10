#!/usr/bin/env bun
// memex web entry (#memex/web): the local endpoint. Built into one file for the memex-web package
// (`bun run build:web`), because a runner package sees only its own directory. No database here:
// every request is relayed to #memex with the token's hash.
import { hostname as osHostname } from 'node:os';
import { Bus } from 'ai-agent-bus-sdk';
import { loadSettings, requireLocalRealm } from '../src/core/config.js';
import { callAgent } from '../src/models/ai.js';
import { makeLogger } from '../src/secrets/scan.js';
import { gateway, type Relay } from '../src/web/gateway.js';
import { WebUi } from '../src/web/ui.js';
import type { ApiResult } from '../src/api/api.js';

let s = loadSettings();
if (s.role !== 'web') throw new Error(`memex-web: started as ${s.name}; expected #memex/web or #memex/web@<realm>`);
const log = makeLogger('memex/web');
const bus = Bus.connect({ expectName: s.name });
// a bare-named endpoint needs its realm like every memex process (M27): without it, stop here
if (!s.localRealm) {
  let realm: unknown, why = '';
  try { realm = (await bus.status())?.realm; } catch (e) { why = `status failed: ${(e as Error).message.slice(0, 120)}`; }
  try { s = requireLocalRealm(s, realm, why); } catch (e) { log((e as Error).message); bus.stop(); process.exit(1); }
}
const relay: Relay = async (token_hash, surface, op, args) => {
  try {
    const r = await callAgent(bus, s.core, JSON.stringify({ token_hash, surface, op, args }), 120000);
    return JSON.parse(r.body) as ApiResult;
  } catch (e) {
    log(`relay ${op}: ${(e as Error).message.slice(0, 160)}`);
    return { ok: false, error: 'failed', message: 'memex is not answering' };
  }
};
const ui = new WebUi(relay, false, s.localRealm, { hostname: osHostname(), sessionsFile: s.webSessions, log });
log(s.webSessions ? 'sign-in sessions kept in the work directory' : 'sign-in sessions in memory only: no AGENT_BUS_WORK, a restart signs everyone out');
const hostname = s.listen.replace(/:\d+$/, '');
const port = Number(s.listen.match(/:(\d+)$/)?.[1] ?? 7377);
const server = Bun.serve({ hostname, port, fetch: gateway({ relay, allowedHosts: s.allowedHosts, ui: ui.handle }) });
log(`listening on ${hostname}:${port}`);
const stop = () => { server.stop(); bus.stop(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
await bus.serve(m => (m.ask === 'help' ? `memex web: the local endpoint on ${s.listen} (API, web screens, feed). Talks to ${s.core} only.` : null), { workers: 1 });
await bus.close();
