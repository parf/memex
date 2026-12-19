#!/usr/bin/env bun
// mmx CLI (Cli.md; `memex` stays a working alias): a thin client of #memex over the bus, using
// the caller's own bus identity (`agent-bus call`). It never opens the database. Run `mmx help`.
// The core's name: MEMEX_CORE, else the bare local name #memex (M27).
import { spawnSync } from 'node:child_process';
import { cliRequest, captureCommand, captureHttp, format, coreName, CLI_HELP } from '../src/cli/cli.js';
import type { Command } from '../src/bus/commands.js';

function busJson(args: string[]): any {
  const r = spawnSync('agent-bus', args, { encoding: 'utf8' });
  if (r.status !== 0) { process.stderr.write(r.stderr || r.stdout); process.exit(r.status ?? 1); }
  const lines = r.stdout.split('\n').filter(l => l.trim() && !l.startsWith('ack from'));
  return JSON.parse(lines.join('\n'));
}

function clipboard(): string {
  for (const [cmd, args] of [['wl-paste', ['--no-newline']], ['xclip', ['-selection', 'clipboard', '-o']], ['xsel', ['--clipboard', '--output']], ['pbpaste', []]] as const) {
    const r = spawnSync(cmd, [...args], { encoding: 'utf8' });
    if (r.status === 0) return r.stdout;
  }
  throw new Error('no clipboard tool found (wl-paste, xclip, xsel or pbpaste)');
}

const argv = process.argv.slice(2);
let cmd: Command; let json = false;
try {
  if (argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') { console.log(CLI_HELP); process.exit(0); }
  if (argv[0] === 'capture') { cmd = captureCommand(clipboard(), argv.includes('--research')); json = argv.includes('--json'); }
  else ({ cmd, json } = cliRequest(argv));
} catch (e) { console.error(`⚠ mmx: ${(e as Error).message} — run "mmx help" for usage`); process.exit(2); }
if (cmd.op === 'help') { console.log(CLI_HELP); process.exit(0); }

let data: unknown;
if (argv[0] === 'capture' && (process.env.MEMEX_TOKEN ?? '').trim()) {
  try { data = await captureHttp(cmd); }
  catch (e) { console.error(`⚠ mmx: ${(e as Error).message}`); process.exit(3); }
} else {
  const core = coreName();
  const wait = ['add', 'link', 'research', 'backup', 'source', 'purge', 'chatitem'].includes(cmd.op) ? '120s' : cmd.op === 'golden' ? '300s' : '60s';
  const reply = busJson(['call', core, '--wait', wait, JSON.stringify({ op: cmd.op, ...cmd.args })]);
  const body: string = reply.body ?? '';
  if (body.startsWith('error:')) { console.error(`⚠ ${body}`); process.exit(3); }
  try { data = JSON.parse(body); } catch { console.log(body); process.exit(0); }
}
if (json) {
  if (cmd.op === 'search' && data && !Array.isArray(data) && Array.isArray((data as any).hits)) {
    if (typeof (data as any).words_only === 'string') process.stderr.write(`words only: ${(data as any).words_only}\n`);
    console.log(JSON.stringify((data as any).hits, null, 2));
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
} else {
  console.log(format(cmd.op, data));
}
if (argv[0] === 'capture') spawnSync('notify-send', ['memex', format(cmd.op, data)]);
