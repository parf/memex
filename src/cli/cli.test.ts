// CLI tests (M13): the words become the core's commands; options carry what text cannot; the M13
// journey (source add/test/pause, link, research and confirm, estimate, find, trace, purge) runs
// through the core's bus door, never the database.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { cliRequest, captureCommand, captureHttp, coreName, format, splitArgs } from './cli';
import { parseCommand } from '../bus/commands';
import { parseScope, scopeDays, TIME_SCOPES } from '../core/scope';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async (to, body) => {
    if (to.startsWith('#filescan/') && body === 'status') return { body: JSON.stringify({ root: 'wiki', files: 3 }), messageId: 'st1' };
    throw new Error('no bus');
  },
  bigfileGet: async () => new Uint8Array(),
};

test('words and options become one command', () => {
  expect(cliRequest(['add', 'green', 'tea', '--research']).cmd).toEqual({ op: 'add', args: { text: 'green tea', research: true, surface: 'cli' } });
  expect(cliRequest(['link', 'https://x.org/a', '--note', 'why']).cmd).toEqual({ op: 'link', args: { url: 'https://x.org/a', note: 'why', surface: 'cli' } });
  expect(cliRequest(['show', '7']).cmd).toEqual({ op: 'get', args: { id: 7 } });
  expect(cliRequest(['archive', '7']).cmd).toEqual({ op: 'archive', args: { id: 7 } });
  expect(cliRequest(['unarchive', '7']).cmd).toEqual({ op: 'unarchive', args: { id: 7 } });
  expect(cliRequest(['junk']).cmd).toEqual({ op: 'folder', args: { name: 'junk' } });
  expect(cliRequest(['unclear']).cmd).toEqual({ op: 'folder', args: { name: 'unclear' } });
  expect(cliRequest(['source', 'remove', 'wiki']).cmd).toEqual({ op: 'source', args: { action: 'remove', name: 'wiki' } });
  expect(cliRequest(['source', 'remove', 'wiki', '--confirm']).cmd).toEqual({ op: 'source', args: { action: 'remove', name: 'wiki', confirm: true } });
  expect(parseCommand('source remove wiki confirm')).toEqual({ op: 'source', args: { action: 'remove', name: 'wiki', confirm: true } });
  expect(cliRequest(['proposals']).cmd).toEqual({ op: 'folder', args: { name: 'proposals' } });
  expect(parseCommand('runs')).toEqual({ op: 'research-runs', args: {} });
  expect(parseCommand('runs 10')).toEqual({ op: 'runs', args: { id: 10 } });
  expect(parseCommand('admin ref-cleanup')).toEqual({ op: 'refcleanup', args: {} });
  expect(parseCommand('admin ref-cleanup --yes')).toEqual({ op: 'refcleanup', args: { yes: true } });
  expect(cliRequest(['admin', 'ref-cleanup', '--yes']).cmd).toEqual({ op: 'refcleanup', args: { yes: true } });
  expect(cliRequest(['admin', 'ref-cleanup']).cmd).toEqual({ op: 'refcleanup', args: {} });
  expect(cliRequest(['search', 'tea', '--kind', 'mail', '--limit=5']).cmd).toEqual({ op: 'search', args: { q: 'tea', kind: 'mail', limit: 5, with_reason: true } });
  expect(cliRequest(['source', 'add', 'notes', 'folder', '--external-models', 'no', '--accepts-research', 'yes', '--settings', '{"root":"notes"}']).cmd)
    .toEqual({ op: 'source', args: { action: 'add', name: 'notes', connector: 'folder', settings: { root: 'notes' }, external_models: false, accepts_research: true } });
  expect(cliRequest(['source', 'add', 'notes', 'folder', '--external-models', 'no', '--accepts-research', 'no', '--title', "Parf's wiki folder"]).cmd)
    .toEqual({ op: 'source', args: { action: 'add', name: 'notes', connector: 'folder', title: "Parf's wiki folder", external_models: false, accepts_research: false } });
  expect(cliRequest(['source', 'set', 'notes', '--title', 'Team notes']).cmd)
    .toEqual({ op: 'source', args: { action: 'set', name: 'notes', title: 'Team notes' } });
  expect(parseCommand("source set notes title Parf's wiki folder"))
    .toEqual({ op: 'source', args: { action: 'set', name: 'notes', title: "Parf's wiki folder" } });
  expect(parseCommand('source set notes title'))
    .toEqual({ op: 'source', args: { action: 'set', name: 'notes', title: '' } });
  expect(() => cliRequest(['source', 'add', 'notes', 'folder'])).toThrow('--external-models');
  expect(() => splitArgs(['--bogus'])).toThrow('unknown option');
  expect(captureCommand(' https://x.org/p \n', true)).toEqual({ op: 'link', args: { url: 'https://x.org/p', research: true, surface: 'desktop' } });
  expect(captureCommand('some text', false).op).toBe('add');
  expect(() => captureCommand('  ', false)).toThrow('empty');
  expect(format('search', [])).toBe('(nothing)');
  expect(format('add', { status: 'stored', id: 3, research: 'queued' })).toBe('stored item 3 · research queued');
  expect(format('runs', [])).toBe('(nothing)');
  expect(format('runs', [{ id: 12, state: 'done', cost_usd: 0.0011, report_item: 99 }])).toBe('    12  done     0.0011 USD  report #99');
  expect(cliRequest(['resummarize', '--stale', '--source', 'mail', '--limit', '50']).cmd)
    .toEqual({ op: 'resummarize', args: { stale: true, source: 'mail', limit: 50 } });
  expect(cliRequest(['resummarize', '--sample', '20']).cmd)
    .toEqual({ op: 'resummarize', args: { sample: 20 } });
  expect(parseCommand('resummarize sample abc'))
    .toEqual({ op: 'resummarize', args: { sample: 'abc' } });
  expect(format('resummarize', { estimate: 7, items: 12, cost_usd: 0.036, instruction: 'summarize@2' }))
    .toContain('confirm estimate 7 yes');
  expect(format('resummarize', {
    mode: 'sample', instruction: 'summarize@2',
    samples: [{ id: 5, source: 'note', title: 'T', old_instruction: 'summarize@1', old_summary: 'Old.', new_first_sentence: 'First fact.', new_summary: 'First fact. Second.' }],
  })).toContain('first sentence: First fact.');
});

test('the M13 journey from the terminal, through the bus door only', async () => {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const run = async (...argv: string[]) => {
    const { cmd } = cliRequest(argv);
    const out = await core.command({ from: 'parf', body: JSON.stringify({ op: cmd.op, ...cmd.args }), message_id: String(Math.random()) });
    if (out!.startsWith('error:')) throw new Error(out!);
    return JSON.parse(out!);
  };
  await run('source', 'add', 'notes', 'folder', '--external-models', 'no', '--accepts-research', 'no', '--settings', '{"filescan_agent":"#filescan/n@t","root":"notes"}');
  expect(await run('source', 'test', 'notes')).toMatchObject({ ok: true });
  expect(await run('source', 'pause', 'notes')).toEqual({ name: 'notes', enabled: false });
  const link = await run('link', 'https://tea.example.org/sencha', '--note', 'sencha harvest notes');
  const it = await core.store.items.get((await core.access.ofBusSender('parf')), link.id);
  expect(it!.surface).toBe('cli');
  const n = await run('add', 'kabusecha', 'shading');
  await core.store.items.mergeExtra(n.id, { research: { state: 'suggested', reason: 'test' } });
  expect((await run('suggestions')).map((x: any) => x.id)).toContain(n.id);
  expect(await run('confirm', 'suggestion', String(n.id))).toMatchObject({ research: 'queued' });
  const est = await core.store.sources.openEstimate('notes', 'backlog');
  expect(await run('confirm', 'estimate', String(est), 'yes')).toMatchObject({ state: 'confirmed' });
  expect((await run('search', 'sencha')).hits.map((x: any) => x.id)).toContain(link.id);
  expect((await run('trace', String(link.id))).item.id).toBe(link.id);
  expect(await run('purge', String(link.id))).toEqual({ id: link.id, purged: true });
  expect((await run('search', 'sencha')).hits).toEqual([]);
  expect((await run('audit')).map((x: any) => x.op)).toEqual(expect.arrayContaining(['purge', 'confirm', 'source']));
  await core.close();
});

test('M13 CLI completeness: research asked via CLI, suggestion→confirm without DB writes, sources/resume/show/status/usage/held, coreName, no DB import', async () => {
  // Default core name #memex and MEMEX_CORE override (M27)
  expect(coreName({})).toBe('#memex');
  expect(coreName({ MEMEX_CORE: '  ' })).toBe('#memex');
  expect(coreName({ MEMEX_CORE: '#memex@host' })).toBe('#memex@host');

  // CLI never opens or imports the database
  for (const rel of ['../../bin/memex-cli.ts', './cli.ts']) {
    const src = readFileSync(resolve(import.meta.dir, rel), 'utf8');
    expect(src).not.toMatch(/from\s+['"][^'"]*(?:storage\/|pglite)/);
  }

  const core = await Core.open(S, nobus, () => {}, await db.open());
  const runAs = async (from: string, ...argv: string[]) => {
    const { cmd } = cliRequest(argv);
    const out = await core.command({ from, body: JSON.stringify({ op: cmd.op, ...cmd.args }), message_id: String(Math.random()) });
    if (out!.startsWith('error:')) throw new Error(out!);
    return JSON.parse(out!);
  };
  const run = (...argv: string[]) => runAs('parf', ...argv);

  // Source lifecycle: add, test, pause, resume, list
  await run('source', 'add', 'wiki', 'folder', '--external-models', 'no', '--accepts-research', 'no', '--settings', '{"filescan_agent":"#filescan/w@t","root":"wiki"}');
  expect(await run('source', 'test', 'wiki')).toMatchObject({ ok: true });
  expect(await run('source', 'pause', 'wiki')).toEqual({ name: 'wiki', enabled: false });
  expect(await run('source', 'resume', 'wiki')).toEqual({ name: 'wiki', enabled: true });
  expect((await run('sources')).sources.map((s: any) => s.name)).toContain('wiki');

  // Research asked for via CLI: (a) topic research, (b) research <id>, (c) link --research
  const topicRes = await run('research', 'oolong', 'roasting', 'techniques');
  expect(topicRes).toMatchObject({ status: 'stored', research: 'queued' });
  const plain = await run('add', 'matcha', 'cultivars');
  expect(await run('research', String(plain.id))).toMatchObject({ id: plain.id, research: 'queued' });
  const linkRes = await run('link', 'https://tea.example.org/oolong', '--research');
  expect(linkRes).toMatchObject({ status: 'stored', research: 'after-fetch' });

  // Non-research caller asks for research via CLI -> leaves suggestion -> admin confirms via CLI
  const pubNote = await run('add', 'gyokuro', 'harvest');
  await core.store.db.query(`update items set visibility = 'public' where id = $1`, [pubNote.id]);
  // a bus agent acts by a grant (D57): it reads the note through a group and may add, not start research
  await core.store.groups.create('helpers', '', 'owner'); await core.store.groups.shareItem(pubNote.id, 'helpers', 'owner');
  await core.store.access.setGrant('#helper@t', 'owner', { groups: ['helpers'], add: true, research: false }, 'owner');
  expect(await runAs('#helper@t', 'research', String(pubNote.id))).toMatchObject({ id: pubNote.id, research: 'suggested' });
  expect((await run('suggestions')).map((x: any) => x.id)).toContain(pubNote.id);
  expect(await run('confirm', 'suggestion', String(pubNote.id))).toMatchObject({ id: pubNote.id, research: 'queued' });

  // Show, status, usage, and held-back item confirm release
  expect((await run('show', String(plain.id))).id).toBe(plain.id);
  expect((await run('status')).items).toBeGreaterThanOrEqual(3);
  expect(await run('usage')).toHaveProperty('daily_limit_usd');
  const held = await run('add', 'secret', 'AKIA' + 'ABCDEFGHIJKLMNOP');
  expect(held.held).toBe(true);
  expect(await run('confirm', 'item', String(held.id), 'release')).toEqual({ item: held.id, held: false });

  await core.close();
});

test('M16 desktop capture: clipboard link or text becomes a stored item with surface=desktop through the bus door', async () => {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const sendCap = async (clip: string, research: boolean) => {
    const cmd = captureCommand(clip, research);
    const out = await core.command({ from: 'parf', body: JSON.stringify({ op: cmd.op, ...cmd.args }), message_id: String(Math.random()) });
    expect(out?.startsWith('error:')).toBe(false);
    return JSON.parse(out!);
  };
  const ownerP = await core.access.ofBusSender('parf');
  const linkRes = await sendCap('  https://tea.example.org/gyokuro  \n', false);
  const linkItem = await core.store.items.get(ownerP, linkRes.id);
  expect(linkItem).toMatchObject({ kind: 'page', surface: 'desktop', url: 'https://tea.example.org/gyokuro' });

  const noteRes = await sendCap('clipboard quick thought', true);
  const noteItem = await core.store.items.get(ownerP, noteRes.id);
  expect(noteItem).toMatchObject({ kind: 'note', surface: 'desktop', research_marker: true });
  await core.close();
});

test('M16 desktop capture over HTTP: uses MEMEX_TOKEN + MEMEX_URL with x-memex-surface: desktop and never leaks the token', async () => {
  const { gateway } = await import('../web/gateway');
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay = (token_hash: string, surface: any, op: string, args: Record<string, unknown>) =>
    core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: gateway({ relay, allowedHosts: ['127.0.0.1', 'localhost'] }) });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const capTok = JSON.parse((await core.command({ from: 'parf', body: 'token issue hotkey capture', message_id: 'ch1' }))!).token as string;
    const ownerP = await core.access.ofBusSender('parf');

    // 1. Link with --research and add-only capture token (may_research=false -> suggested)
    const linkOut: any = await captureHttp(captureCommand('https://tea.example.org/http-clip', true), { MEMEX_TOKEN: capTok, MEMEX_URL: baseUrl });
    expect(linkOut.research).toBe('suggested');
    expect(await core.store.items.get(ownerP, linkOut.id)).toMatchObject({ kind: 'page', surface: 'desktop', url: 'https://tea.example.org/http-clip' });

    // 2. After widening scope to research, note with --research queues research
    await core.command({ from: 'parf', body: 'scope hotkey research', message_id: 'ch2' });
    const noteOut: any = await captureHttp(captureCommand('captured via http', true), { MEMEX_TOKEN: capTok, MEMEX_URL: baseUrl });
    expect(noteOut.research).toBe('queued');
    expect(await core.store.items.get(ownerP, noteOut.id)).toMatchObject({ kind: 'note', surface: 'desktop', research_marker: true });

    // 3. Refused token returns clear HTTP 401 error and never includes the token
    const badTok = 'mx_00000000_' + 'Z'.repeat(24);
    let errMsg = '';
    try { await captureHttp(captureCommand('x', false), { MEMEX_TOKEN: badTok, MEMEX_URL: baseUrl }); }
    catch (e) { errMsg = (e as Error).message; }
    expect(errMsg).toContain('HTTP 401');
    expect(errMsg).not.toContain(badTok);

    // 4. Network error containing the token is scrubbed and never leaks the token
    let netErr = '';
    try {
      await captureHttp(captureCommand('x', false), { MEMEX_TOKEN: capTok, MEMEX_URL: baseUrl }, (async () => { throw new Error(`boom ${capTok}`); }) as any);
    } catch (e) { netErr = (e as Error).message; }
    expect(netErr).toContain('unreachable');
    expect(netErr).toContain('[redacted]');
    expect(netErr).not.toContain(capTok);
  } finally {
    server.stop();
    await core.close();
  }
});

test('pages repair --item: the CLI accepts the option its help advertises', () => {
  expect(cliRequest(['pages', 'repair', 'go', '--item', '317']).cmd).toEqual({ op: 'repairpages', args: { go: true, item: 317 } });
  expect(cliRequest(['pages', 'repair', '--item=317']).cmd).toEqual({ op: 'repairpages', args: { item: 317 } });
  expect(() => cliRequest(['pages', 'repair', '--item', 'x'])).toThrow('--item needs an item id');
});

test('M1: plain CLI add note is found by CLI search', async () => {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const run = async (argv: string[]) => {
    const { cmd } = cliRequest(argv);
    const raw = (await core.command({ from: 'parf', body: JSON.stringify({ op: cmd.op, ...cmd.args }), message_id: 'c' + Math.random() }))!;
    return JSON.parse(raw);
  };
  const added = await run(['add', 'matcha whisking temperature guide']);
  expect(added.id).toBeGreaterThan(0);
  const found = await run(['search', 'whisking']);
  expect(found.hits.map((x: any) => x.id)).toContain(added.id);
  expect(found.words_only).toBe('the model call failed');
  await core.close();
});

test('M16: bin/memex-cli.ts capture reads real clipboard via wl-paste on PATH and posts over HTTP', async () => {
  const { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join, resolve } = require('node:path');
  const binDir = mkdtempSync(join(tmpdir(), 'mmx-clip-'));
  const received: { url: string; auth: string | null; surface: string | null; body: any }[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      received.push({
        url: new URL(req.url).pathname,
        auth: req.headers.get('authorization'),
        surface: req.headers.get('x-memex-surface'),
        body: await req.json(),
      });
      return Response.json({ ok: true, data: { status: 'stored', id: 7 } });
    },
  });
  try {
    const wl = join(binDir, 'wl-paste');
    writeFileSync(wl, '#!/bin/sh\nprintf "https://example.org/from-clipboard"\n');
    chmodSync(wl, 0o755);
    // capture notifies the desktop: a fake one, so a test run never shows a notice on the real desktop
    const notified = join(binDir, 'notified');
    const ns = join(binDir, 'notify-send');
    writeFileSync(ns, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${notified}'\n`);
    chmodSync(ns, 0o755);
    const cliBin = resolve(import.meta.dir, '../../bin/memex-cli.ts');
    const proc = Bun.spawn(['bun', cliBin, 'capture'], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        MEMEX_TOKEN: 'mx_00000001_fakeCaptureToken1234567890',
        MEMEX_URL: `http://127.0.0.1:${srv.port}`,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const rc = await proc.exited;
    expect(rc).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      url: '/api/link',
      surface: 'desktop',
      body: { url: 'https://example.org/from-clipboard', research: false },
    });
    expect(readFileSync(notified, 'utf8')).toBe('memex\nstored item 7\n');
  } finally {
    srv.stop(true);
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('mmx CLI short forms, empty/unknown errors, words-only formatting, and unchanged hidden item', () => {
  // No args -> help
  expect(cliRequest([]).cmd).toEqual({ op: 'help', args: {} });
  // Empty or whitespace-only -> error
  expect(() => cliRequest([''])).toThrow('empty command');
  expect(() => cliRequest(['   '])).toThrow('empty command');

  // Short forms: r, s, <url>, "<topic>"
  expect(cliRequest(['r', '42', '--how', 'deep']).cmd).toEqual({ op: 'research', args: { id: 42, how: 'deep', surface: 'cli' } });
  expect(cliRequest(['r', 'https://example.org/p', '--note', 'read carefully']).cmd)
    .toEqual({ op: 'research', args: { url: 'https://example.org/p', note: 'read carefully', surface: 'cli' } });
  expect(cliRequest(['https://example.org/article', '--how', 'quick']).cmd)
    .toEqual({ op: 'research', args: { url: 'https://example.org/article', how: 'quick', surface: 'cli' } });
  // link <url> still keeps a page without research
  expect(cliRequest(['link', 'https://example.org/article']).cmd)
    .toEqual({ op: 'link', args: { url: 'https://example.org/article', surface: 'cli' } });
  expect(cliRequest(['s', 'green', 'tea', '--kind', 'note', '--limit', '5']).cmd)
    .toEqual({ op: 'search', args: { q: 'green tea', kind: 'note', limit: 5, with_reason: true } });

  // First arg with whitespace -> research topic, even if starting with a command word; flags after it work
  expect(cliRequest(['search best oolong tea', '--json'])).toEqual({
    cmd: { op: 'add', args: { text: 'search best oolong tea', research: true, surface: 'cli' } },
    json: true,
  });
  expect(cliRequest(['add more detail on pgvector']).cmd)
    .toEqual({ op: 'add', args: { text: 'add more detail on pgvector', research: true, surface: 'cli' } });

  // Unknown first word: single word -> mmx r <word>, multi-word -> mmx "<words>", quotes/$ -> mmx "<topic>"; never paid research
  expect(() => cliRequest(['pgvector'])).toThrow('unknown command "pgvector"; to research it: mmx r pgvector (or run "mmx help")');
  expect(() => cliRequest(['topic', 'without', 'quotes'])).toThrow('unknown command "topic"; to research a topic, quote it: mmx "topic without quotes" (or run "mmx help")');
  expect(() => cliRequest(['what', 'costs', '$5'])).toThrow('unknown command "what"; to research a topic, quote it: mmx "<topic>" (or run "mmx help")');
  expect(() => cliRequest(['say', '"hi"'])).toThrow('unknown command "say"; to research a topic, quote it: mmx "<topic>" (or run "mmx help")');

  // Short forms stay CLI-only: bus parseCommand does not treat bare URLs or r/s as short forms
  expect(() => parseCommand('https://example.org/article')).toThrow('unknown command');
  expect(() => parseCommand('s green tea')).toThrow('unknown command');

  // Search words-only formatting (human)
  expect(format('search', { hits: [], words_only: 'daily budget used up' }))
    .toBe('words only: daily budget used up\n(nothing)');
  expect(format('search', { hits: [{ id: 5, kind: 'note', title: 'Oolong' }], words_only: 'no embedder' }))
    .toContain('words only: no embedder\n     5  note    Oolong');

  // add / link with hidden id (null) -> plain words, never "item null"
  expect(format('add', { status: 'unchanged', id: null })).toBe('already in memex; you may not see that item');
  expect(format('link', { status: 'unchanged', id: null })).toBe('already in memex; you may not see that item');
  expect(format('add', { status: 'unchanged', id: null })).not.toContain('null');
});

test('bin/memex-cli.ts: no-args exits 0 with help, empty arg exits 2 with mmx: prefix, search --json keeps array + stderr words only', async () => {
  const { mkdtempSync, rmSync, writeFileSync, chmodSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join, resolve } = require('node:path');
  const cliBin = resolve(import.meta.dir, '../../bin/memex-cli.ts');

  // 1. No args -> help, exit 0
  const pHelp = Bun.spawn(['bun', cliBin], { stdout: 'pipe', stderr: 'pipe' });
  const [helpOut, , helpRc] = await Promise.all([new Response(pHelp.stdout).text(), new Response(pHelp.stderr).text(), pHelp.exited]);
  expect(helpRc).toBe(0);
  expect(helpOut).toContain('mmx <command>');

  // 2. Empty arg -> exit 2 with mmx: prefix
  const pEmpty = Bun.spawn(['bun', cliBin, '   '], { stdout: 'pipe', stderr: 'pipe' });
  const [, emptyErr, emptyRc] = await Promise.all([new Response(pEmpty.stdout).text(), new Response(pEmpty.stderr).text(), pEmpty.exited]);
  expect(emptyRc).toBe(2);
  expect(emptyErr).toContain('mmx: empty command');

  // 3. search --json with fake agent-bus: stdout is JSON array (hits), stderr has words only line
  const binDir = mkdtempSync(join(tmpdir(), 'mmx-bus-'));
  try {
    const ab = join(binDir, 'agent-bus');
    writeFileSync(ab, `#!/bin/sh\nprintf '{"body":%s}\\n' '"{\\"hits\\":[{\\"id\\":9,\\"kind\\":\\"note\\",\\"title\\":\\"Tea\\"}],\\"words_only\\":\\"daily budget used up\\"}"'\n`);
    chmodSync(ab, 0o755);
    const pSearch = Bun.spawn(['bun', cliBin, 's', 'tea', '--json'], {
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, rc] = await Promise.all([new Response(pSearch.stdout).text(), new Response(pSearch.stderr).text(), pSearch.exited]);
    expect(rc).toBe(0);
    expect(JSON.parse(out)).toEqual([{ id: 9, kind: 'note', title: 'Tea' }]);
    expect(err.trim()).toBe('words only: daily budget used up');
  } finally {
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('M36: mmx idea and mmx ideas commands, formatting, and 2y/5y periods', () => {
  // 2y and 5y are valid periods, marked ideasOnly so the feed menu leaves them out
  expect(parseScope('2y')).toBe('2y');
  expect(parseScope('5y')).toBe('5y');
  expect(scopeDays('2y')).toBe(730);
  expect(scopeDays('5y')).toBe(1825);
  expect(TIME_SCOPES.filter(s => !s.ideasOnly).map(s => s.key)).not.toContain('2y');
  expect(TIME_SCOPES.filter(s => !s.ideasOnly).map(s => s.key)).not.toContain('5y');

  // mmx idea "<name>" [--item <id>] [--quote <text>] [--meaning <text>]
  expect(cliRequest(['idea', 'persistent agent memory']).cmd)
    .toEqual({ op: 'idea', args: { action: 'create', name: 'persistent agent memory' } });
  expect(cliRequest(['idea', 'persistent agent memory', '--item', '42', '--quote', 'durable memory', '--meaning', 'Memory across agent sessions.']).cmd)
    .toEqual({ op: 'idea', args: { action: 'create', name: 'persistent agent memory', item: 42, quote: 'durable memory', meaning: 'Memory across agent sessions.' } });
  expect(() => cliRequest(['idea'])).toThrow('usage: idea');
  expect(() => cliRequest(['idea', 'x', '--item', '0'])).toThrow('--item needs an item id');

  // mmx ideas [--since <period>] [--sort count|name|newest] [--archived] [--limit n]
  expect(cliRequest(['ideas']).cmd).toEqual({ op: 'ideas', args: {} });
  expect(cliRequest(['ideas', '--since', '2y', '--sort', 'newest', '--limit', '20']).cmd)
    .toEqual({ op: 'ideas', args: { since: '2y', sort: 'newest', limit: 20 } });
  expect(cliRequest(['ideas', '--since', '5y', '--archived']).cmd)
    .toEqual({ op: 'ideas', args: { since: '5y', state: 'archived' } });
  expect(() => cliRequest(['ideas', '--since', '10y'])).toThrow('--since is');
  expect(() => cliRequest(['ideas', '--sort', 'random'])).toThrow('--sort is');

  // Refuse IDEA-only flags on other commands
  expect(() => cliRequest(['add', 'x', '--meaning', 'y'])).toThrow('--meaning is for idea');
  expect(() => cliRequest(['add', 'x', '--quote', 'q'])).toThrow('--quote is for idea');
  expect(() => cliRequest(['search', 'x', '--since', '2w'])).toThrow('--since is for ideas');
  expect(() => cliRequest(['search', 'x', '--sort', 'newest'])).toThrow('--sort is for ideas');
  expect(() => cliRequest(['search', 'x', '--archived'])).toThrow('--archived is for ideas');

  // Formatting
  expect(format('ideas', { period: 'all', ideas: [], total: 0, any_ideas: false })).toBe('(no IDEAs yet)');
  expect(format('ideas', { period: '1w', ideas: [], total: 0, any_ideas: true })).toBe('(no IDEAs in this period)');
  expect(format('ideas', {
    period: 'all', total: 46, any_ideas: true,
    ideas: [{ id: 3, name: 'persistent agent memory', meaning: 'Cross-session memory.', count: 4, first_added: '2025-02-01T00:00:00Z', last_added: '2026-12-01T00:00:00Z', parent: null }],
  })).toBe('#3  persistent agent memory  (4 items, added 2025-02-01..2026-12-01) — Cross-session memory.\n1 of 46; --limit for more');
  expect(format('idea', { idea: { id: 7, name: 'compiled truth' }, documents_with_name: 0, suggested: 0 }))
    .toBe('IDEA #7 "compiled truth" · no documents contain this name');
  expect(format('idea', { idea: { id: 8, name: 'hybrid search' }, documents_with_name: 3, suggested: 5 }))
    .toBe('IDEA #8 "hybrid search" · 3 documents contain this name · 5 suggested documents');
});

test('M37: mmx ideas suggest [go|status|stop] commands and formatting', () => {
  expect(cliRequest(['ideas', 'suggest']).cmd).toEqual({ op: 'idea', args: { action: 'suggest' } });
  expect(cliRequest(['ideas', 'suggest', 'go', '7']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-go', run: 7 } });
  expect(cliRequest(['ideas', 'suggest', 'status']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-status' } });
  expect(cliRequest(['ideas', 'suggest', 'status', '7']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-status', run: 7 } });
  expect(cliRequest(['ideas', 'suggest', 'stop', '7']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-stop', run: 7 } });

  expect(() => cliRequest(['ideas', 'suggest', 'go'])).toThrow('usage: ideas suggest go <run>');
  expect(() => cliRequest(['ideas', 'suggest', 'go', 'abc'])).toThrow('usage: ideas suggest go <run>');
  expect(() => cliRequest(['ideas', 'suggest', 'stop'])).toThrow('usage: ideas suggest stop <run>');
  expect(() => cliRequest(['ideas', 'suggest', 'nope'])).toThrow('usage: ideas suggest');

  expect(format('idea', { run: null, state: 'busy', note: 'another run is going' })).toBe('another run is going');
  expect(format('idea', { run: null, state: 'nothing', not_eligible: { held: 2 } })).toBe('no eligible documents (left out: 2 held)');
  expect(format('idea', { run: null, state: 'too-many', items: 900, max_items: 500 })).toBe('900 eligible documents exceeds the limit of 500 — nothing started');
  expect(format('idea', { run: 7, state: 'waiting', items: 120, calls: 242, cost_label: 'up to 0.25 USD', spent_usd: 0 }))
    .toBe('run #7: 120 documents (242 calls), up to 0.25 USD — run "mmx ideas suggest go 7"');
  expect(format('idea', {
    run: 7, state: 'confirmed', phase: 'checking', spent_usd: 0.0812, cost_label: 'up to 0.25 USD',
    documents: { topics: { done: 120, open: 0, failed: 0 }, checking: { done: 40, open: 80, failed: 1 } },
    join_call: { input_chars: 18000, output_chars: 2400, seconds: 3.2 },
  })).toContain('running (checking) · topics 120/120 · checking 40/120 (1 failed) · spent 0.0812 USD / up to 0.25 USD · join 18000→2400 chars (3.2s)');
  expect(format('idea', { run: 7, state: 'stopped', phase: 'topics', spent_usd: 0.04 })).toContain('run #7: stopped at topics');
  expect(format('idea', { run: 7, state: 'done', suggested: 14, added_to_final: 3, spent_usd: 0.19 }))
    .toBe('run #7: done · 14 suggested ideas · 3 suggested documents for existing ideas · spent 0.1900 USD');
  expect(format('idea', { run: 7, state: 'failed', phase: 'joining', error: 'timeout', spent_usd: 0.05 }))
    .toBe('run #7: failed at joining (timeout) · spent 0.0500 USD');
});

test('settings command parsed and formatted', () => {
  expect(parseCommand('settings')).toEqual({ op: 'settings', args: { action: 'languages' } });
  expect(parseCommand('settings languages')).toEqual({ op: 'settings', args: { action: 'languages' } });
  expect(parseCommand('settings languages en,ru')).toEqual({ op: 'settings', args: { action: 'languages', set: ['en', 'ru'] } });
  expect(parseCommand('settings languages de')).toEqual({ op: 'settings', args: { action: 'languages', set: ['de'] } });
  expect(format('settings', { languages: ['ru', 'en'] })).toBe('languages: ru, en');
  expect(format('settings', { languages: ['en'] })).toBe('languages: en');
});

test('M51 step 4 CLI human output: plural, zero counters, show duplicate title, feed marks, ⚠ refusals', () => {
  expect(format('chatclear', { cleared: 0 })).toBe('no turns to clear');
  expect(format('chatclear', { cleared: 1 })).toBe('cleared 1 turn');
  expect(format('chatclear', { cleared: 3 })).toBe('cleared 3 turns');
  expect(format('chatitem', { refused: 'daily_limit', message: 'Daily limit: spent $1.00 of $1.00, nothing is left today. Raise the limit in Settings or retry tomorrow.' }))
    .toBe('⚠ Daily limit: spent $1.00 of $1.00, nothing is left today. Raise the limit in Settings or retry tomorrow.');
  expect(format('chatitem', { refused: 'external_models_off' })).toBe('⚠ refused: external models off; enable external models on the source');
  expect(format('feed', [{ id: 1, kind: 'note', title: 'Top', starred: true, vote: 'up' }])).toContain('★ 👍 Top');
  // show omits duplicate sum.title
  const dup = format('get', {
    id: 5, kind: 'note', source: 'note', title: 'Same Title', body: 'Body text',
    extra: { enrich: { summarize: { title: 'Same Title', summary: 'Short summary' } } },
  });
  expect(dup.match(/Same Title/g)?.length).toBe(1);
  expect(dup).toContain('Short summary');
  // zero counters omitted
  expect(format('agent', [{ name: '#bot', role: 'agent', groups: ['team'], usage: { query_usd: 0, items_usd: 0, queries: 0, items_added: 0 } }])).toContain('unused');
  expect(format('noindexpass', { applied: false, requests: 0, ignore: 0, unclear: 0, chunks: 0, summaries: 0, tags: 0, categories: 0 }))
    .toBe('noindex pass (dry run): nothing to update');
});
