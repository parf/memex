#!/usr/bin/env bun
// memex CLI (Cli.md): a thin client of #memex over the bus, using the caller's own bus identity.
//   memex add <text> | research <topic> | search <words> | get <id> | recent [n] | status | help
// The core's name: MEMEX_CORE, else #memex@<your realm>.
import { spawnSync } from 'node:child_process';

function busJson(args: string[]): any {
  const r = spawnSync('agent-bus', args, { encoding: 'utf8' });
  if (r.status !== 0) { process.stderr.write(r.stderr || r.stdout); process.exit(r.status ?? 1); }
  const lines = r.stdout.split('\n').filter(l => l.trim() && !l.startsWith('ack from'));
  return JSON.parse(lines.join('\n'));
}

const argv = process.argv.slice(2);
if (!argv.length) argv.push('help');
const core = process.env.MEMEX_CORE ?? `#memex@${String(busJson(['status']).you ?? '').split('@')[1] ?? ''}`;
const wait = argv[0] === 'research' || argv[0] === 'add' ? '60s' : '30s';
const reply = busJson(['call', core, '--wait', wait, argv.join(' ')]);
const body: string = reply.body ?? '';
if (body.startsWith('error:')) { console.error(body); process.exit(2); }
let data: any;
try { data = JSON.parse(body); } catch { console.log(body); process.exit(0); }

const cmd = argv[0];
if (cmd === 'search' || cmd === 'recent') {
  for (const r of data) console.log(`${String(r.id).padStart(5)}  ${r.kind.padEnd(6)}  ${r.title}${r.snippet ? `\n        ${String(r.snippet).replace(/\s+/g, ' ')}` : ''}`);
  if (!data.length) console.log('(nothing)');
} else if (cmd === 'get') {
  console.log(`#${data.id} ${data.kind} — ${data.title}${data.url ? `\n${data.url}` : ''}\n`);
  console.log(data.body);
  if (data.linked?.length) { console.log('\nLinked:'); for (const l of data.linked) console.log(`  ${l.id}  ${l.kind}  ${l.title}`); }
} else {
  console.log(JSON.stringify(data, null, 2));
}
