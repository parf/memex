#!/usr/bin/env bun
// memex agent entry. The runner starts one package as several instances; AGENT_BUS_NAME says which:
// #memex (core: database, API, worker, connector inboxes) or an executor (#memex/triage, /enrich, /research).
import { Bus, type Message } from 'ai-agent-bus-sdk';
import { loadSettings, requireLocalRealm, type Settings } from '../src/core/config.js';
import { Core, SCHEDULES, type CoreBus, type InboxKind } from '../src/bus/core.js';
import { handleExecutorMessage, busDoors, type InMessage } from '../src/bus/executor.js';
import { callAgent } from '../src/models/ai.js';
import { makeLogger } from '../src/secrets/scan.js';
import { LocalNames } from '../src/bus/names.js';
import { reconcileSchedules } from '../src/bus/schedules.js';

let s: Settings = loadSettings();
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
  'filescan-status': '37 * * * *',   // FileScan's delete guard, read-only (folder sources)
};

async function ensureSchedules(bus: Bus): Promise<void> {
  try {
    // TODO(M27 SDK): bus.record(<bare name>) relies on the daemon resolving a bare local record name
    const rec = bus.record(s.name).schedules;
    await reconcileSchedules({
      list: () => rec.list() as any, add: spec => rec.add(spec as any), edit: (id, spec) => rec.edit(id, spec as any),
    }, s.name, WANTED, new LocalNames(s.localRealm), log);
  } catch (e) { log(`schedules not set: ${(e as Error).message.slice(0, 160)}`); }
}

/**
 * Connect under this process's name. TODO(M27 SDK): the SDK in use (ai-agent-bus-sdk 1.0.59) checks
 * `expectName` against the daemon's `you` by exact string, and drops its own echoes by exact string;
 * a start whose AGENT_BUS_NAME spelling differs from the daemon's answer fails with IdentityMismatch
 * until the Agent Bus release that compares both spellings. Bump the SDK here; keep expectName.
 */
function connect(): Bus { return Bus.connect({ expectName: s.name }); }

/**
 * A bare-named process asks the daemon for its realm, so a foreign realm stays distinct (bus/names.ts).
 * Without it the process stops here, so the runner shows the failure (M27).
 */
async function learnRealm(bus: Bus): Promise<void> {
  if (s.localRealm) return;
  let realm: unknown, why = '';
  try { realm = (await bus.status())?.realm; } catch (e) { why = `status failed: ${(e as Error).message.slice(0, 120)}`; }
  try { s = requireLocalRealm(s, realm, why); }
  catch (e) { log((e as Error).message); bus.stop(); process.exit(1); }
}

if (s.role === 'core') {
  const bus = connect();
  await learnRealm(bus);
  const coreBus: CoreBus = {
    send: (to, body, o) => bus.send(to, body, o),
    call: (to, body, t) => callAgent(bus, to, body, t),
    bigfileGet: async (record, name) => new Uint8Array((await bus.record(record).bigfile.get(name)).data),
  };
  const core = await Core.open(s, coreBus, log);
  // one Bus per inbox: each serves its own reader
  const inboxes: [InboxKind, string][] = [['mail', s.mailIn], ['folder', s.folderIn], ['chat', s.chatIn]];
  const extra = inboxes.map(([kind, inbox]) => ({ kind, inbox, bus: connect() }));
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
      // a job result, or the owner's reply to a question or digest memex posted (it carries `re`)
      onReply: async m => {
        const r = await core.onReply(toIn(m));
        if (r.answer) await m.reply(r.answer).catch(e => log(`ask reply not posted: ${(e as Error).message.slice(0, 120)}`));
        if (r.ignored) log(`answer ignored from ${m.from}`);
      },
      matchesReply: m => core.matchesReply(m),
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
  const bus = connect();
  await learnRealm(bus);
  const names = new LocalNames(s.localRealm);
  const doors = busDoors(bus, s);
  const stop = () => bus.stop();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  log(`started as ${s.name}`);
  await bus.serve(m => handleExecutorMessage(role, s.core, doors, toIn(m), s.embedModel, names), { share: true, workers: role === 'enrich' ? 4 : 2 });
  await bus.close();
}
