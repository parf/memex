#!/usr/bin/env bun
// memex agent entry: the runner starts one package as several instances; AGENT_BUS_NAME says which.
import { Bus } from 'ai-agent-bus-sdk';
import { loadSettings } from '../src/core/config.js';
import { runCore } from '../src/core/core.js';
import { executorHandler } from '../src/research/executors.js';

const s = loadSettings();
if (s.role === 'core') {
  await runCore(s);
} else {
  const bus = Bus.connect({ expectName: s.name });
  const stop = () => bus.stop();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  console.error(`${new Date().toISOString()} memex/${s.role} started as ${s.name}`);
  await bus.serve(executorHandler(bus, s), { share: true, workers: 2 });
  await bus.close();
}
