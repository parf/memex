#!/usr/bin/env bun
// memex agent entry. The runner starts one package as several instances; AGENT_BUS_NAME says which:
// #memex (core: database, API, worker, connector inboxes) or an executor (#memex/triage, /enrich, /research).
import { Bus, type Message } from 'ai-agent-bus-sdk';
import { loadSettings } from '../src/core/config.js';
import { Core, SCHEDULES, type CoreBus, type InboxKind } from '../src/bus/core.js';
import { handleExecutorMessage, busDoors, type InMessage } from '../src/bus/executor.js';
import { callAgent } from '../src/models/ai.js';
import { makeLogger } from '../src/secrets/scan.js';

const s = loadSettings();
const log = makeLogger(`memex/${s.role}`);
const toIn = (m: Message): InMessage => ({ from: m.from, body: m.body, topic: m.topic, tag: m.tag, message_id: m.message_id, ask: m.ask, re: m.re });

/** Schedules held by #memex (Ops.md); made once, kept by the bus. */
const WANTED: Record<(typeof SCHEDULES)[number], string> = {
  'mail-catchup': '*/15 * * * *',
  backup: '17 3 * * *',
  'backup-check': '47 3 * * 0',
  rescan: '29 4 * * *',
  ask: '23 * * * *',          // at most one round of questions an hour (parf)
  digest: '0 13 * * *',
  'junk-purge': '41 4 * * *',
};

async function ensureSchedules(bus: Bus): Promise<void> {
  try {
    const have = await bus.record(s.name).schedules.list();
    for (const [body, expr] of Object.entries(WANTED)) {
      const cur = have.find(x => x.target === s.name && x.body === body);
      if (cur && (cur as any).expr === expr) continue;
      if (cur) { await bus.record(s.name).schedules.edit((cur as any).id, { expr, target: s.name, body } as any); log(`schedule changed: ${body} ${expr}`); continue; }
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
      onReply: async m => {
        if (await core.result(toIn(m))) return;
        // the owner's reply to a question or digest memex posted carries `re`, so the SDK hands it over as an answer
        if (s.askAgent && m.from === s.askAgent) {
          const a = await core.command(toIn(m)).catch(e => `error: ${(e as Error).message.slice(0, 200)}`);
          if (a) await m.reply(a).catch(e => log(`ask reply not posted: ${(e as Error).message.slice(0, 120)}`));
          return;
        }
        log(`answer ignored from ${m.from}`);
      },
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
  throw new Error('memex: #memex/web runs from the memex-web package (bin/memex-web.ts), not this entry');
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
