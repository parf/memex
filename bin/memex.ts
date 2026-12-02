#!/usr/bin/env bun
// memex agent entry. The runner starts one package as several instances; AGENT_BUS_NAME says which:
// #memex (core: database, API, worker, connector inboxes) or an executor (#memex/triage, /enrich, /research).
import { Bus, type Message } from 'ai-agent-bus-sdk';
import { loadSettings } from '../src/core/config.js';
import { Core, SCHEDULES, type CoreBus, type InboxKind } from '../src/bus/core.js';
import { handleExecutorMessage, busDoors, type InMessage } from '../src/bus/executor.js';
import { callAgent } from '../src/models/ai.js';
import { makeLogger } from '../src/secrets/scan.js';
import { gateway, type Relay } from '../src/web/gateway.js';
import { WebUi } from '../src/web/ui.js';
import type { ApiResult } from '../src/api/api.js';

const s = loadSettings();
const log = makeLogger(`memex/${s.role}`);
const toIn = (m: Message): InMessage => ({ from: m.from, body: m.body, topic: m.topic, tag: m.tag, message_id: m.message_id, ask: m.ask });

/** Schedules held by #memex (Ops.md); made once, kept by the bus. */
const WANTED: Record<(typeof SCHEDULES)[number], string> = {
  'mail-catchup': '*/15 * * * *',
  backup: '17 3 * * *',
  'backup-check': '47 3 * * 0',
  rescan: '29 4 * * *',
};

async function ensureSchedules(bus: Bus): Promise<void> {
  try {
    const have = await bus.record(s.name).schedules.list();
    for (const [body, expr] of Object.entries(WANTED)) {
      if (have.some(x => x.target === s.name && x.body === body)) continue;
      await bus.record(s.name).schedules.add({ expr, target: s.name, body } as any);
      log(`schedule added: ${body} ${expr}`);
    }
  } catch (e) { log(`schedules not set: ${(e as Error).message.slice(0, 160)}`); }
}

if (s.role === 'core') {
  const bus = Bus.connect({ expectName: s.name });
  const coreBus: CoreBus = {
    send: (to, body, o) => bus.send(to, body, o),
    call: (to, body, t) => callAgent(bus, to, body, t),
    bigfileGet: async (record, name) => new Uint8Array((await bus.record(record).bigfile.get(name)).data),
  };
  const core = await Core.open(s, coreBus, log);
  // one Bus per inbox: each serves its own reader
  const inboxes: [InboxKind, string][] = [['mail', s.mailIn], ['folder', s.folderIn], ['chat', s.chatIn]];
  const extra = inboxes.map(([kind, inbox]) => ({ kind, inbox, bus: Bus.connect({ expectName: s.name }) }));
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true; log('stopping');
    bus.stop(); for (const x of extra) x.bus.stop(); core.worker.stop();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  await ensureSchedules(bus);
  log(`started as ${s.name}`);
  void core.schedule('mail-catchup');   // catch up what arrived while memex was down
  const tasks: Promise<unknown>[] = [
    bus.serve(m => core.command(toIn(m)), {
      workers: 4,
      onReply: async m => { if (!(await core.result(toIn(m)))) log(`answer ignored from ${m.from}`); },
      matchesReply: m => m.topic?.startsWith('job:') === true && m.from !== s.name,
    }),
    ...extra.map(x => x.bus.serve(m => core.inbox(x.kind, toIn(m)), { inbox: x.inbox, workers: 1 })
      .catch(e => log(`${x.kind} inbox not served: ${(e as Error).message.slice(0, 160)}`))),
    core.worker.loop(5000),
  ];
  await Promise.allSettled(tasks);
  await bus.close(); for (const x of extra) await x.bus.close();
  await core.close();
  log('stopped');
} else if (s.role === 'web') {
  // the local endpoint: HTTP for token clients, MCP, syndication, desktop capture and the browser
  const bus = Bus.connect({ expectName: s.name });
  const relay: Relay = async (token_hash, surface, op, args) => {
    try {
      const r = await callAgent(bus, s.core, JSON.stringify({ token_hash, surface, op, args }), 120000);
      return JSON.parse(r.body) as ApiResult;
    } catch (e) {
      log(`relay ${op}: ${(e as Error).message.slice(0, 160)}`);
      return { ok: false, error: 'failed', message: 'memex is not answering' };
    }
  };
  const ui = new WebUi(relay);
  const [hostname, port] = [s.listen.replace(/:\d+$/, ''), Number(s.listen.match(/:(\d+)$/)?.[1] ?? 7377)];
  const server = Bun.serve({ hostname, port, fetch: gateway({ relay, allowedHosts: s.allowedHosts, ui: ui.handle }) });
  log(`listening on ${hostname}:${port}`);
  const stop = () => { server.stop(); bus.stop(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  // answer help on the bus; nothing else comes here
  await bus.serve(m => (m.ask === 'help' ? `memex web: the local endpoint on ${s.listen} (API, web screens, feed). Talks to ${s.core} only.` : null), { workers: 1 });
  await bus.close();
} else {
  const role = s.role;
  const bus = Bus.connect({ expectName: s.name });
  const doors = busDoors(bus, s);
  const stop = () => bus.stop();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  log(`started as ${s.name}`);
  await bus.serve(m => handleExecutorMessage(role, s.core, doors, toIn(m), s.embedModel), { share: true, workers: role === 'enrich' ? 4 : 2 });
  await bus.close();
}
