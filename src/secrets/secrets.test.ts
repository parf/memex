// Secrets tests (M3). Canary values are made up; no real secret is read.
import { test, expect } from 'bun:test';
import { scanText, excluded, settingLooksLikeSecret, validateSettings, redact, makeLogger, PATTERNS_VERSION } from './scan';

// built at run time so the repository scanner does not see a literal key shape
const CANARY = 'sk-' + 'canaryCANARY0123456789abcdefXYZ';
const GH = 'ghp_' + 'A'.repeat(36);

test('a canary is masked in the derived text and holds the item', () => {
  const r = scanText(`note\nkey ${CANARY} end`);
  expect(r.held).toBe(true);
  expect(r.masked).not.toContain(CANARY);
  expect(r.masked).toContain('[secret:openai-style-key]');
  expect(r.masked).toContain('end');
  expect(r.version).toBe(PATTERNS_VERSION);
});

test('several kinds, assignments, URL credentials, private key blocks', () => {
  const t = [`token ${GH}`, 'password: hunter2xyz', 'db postgres://u:s3cretpw@h/db',
    '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----'].join('\n');
  const r = scanText(t);
  expect(r.hits.map(h => h.kind).sort()).toEqual(['assigned-secret', 'github-token', 'private-key', 'url-credentials']);
  expect(r.masked).not.toContain('hunter2xyz');
  expect(r.masked).toContain('password: [secret:assigned-secret]');
  expect(r.masked).not.toContain('s3cretpw');
  expect(r.masked).not.toContain('\nabc\n');
});

test('plain text and placeholders are not hits', () => {
  for (const t of ['the password: <your-password>', 'api_key = ${OPENROUTER_API_KEY}', 'research: Gemini 4 lineup',
    'password: ******', 'see vault/service-keys.md for the key']) {
    expect(scanText(t).held).toBe(false);
  }
});

test('exclude list: env files, keys, secret dirs, tool config; ordinary files pass', () => {
  for (const p of ['.env', 'app/.env.local', 'certs/server.pem', 'home/.ssh/config', 'wiki/secrets/x.md', 'a/.git/HEAD',
    'u/.claude3/settings.json', 'u/.local/secrets/ai.env', 'id_ed25519.pub', '.npmrc']) expect(excluded(p)).toBe(true);
  for (const p of ['wiki/topics/secrets-catalog.md', 'notes/keyboard.md', 'README.md', 'src/env.ts']) expect(excluded(p)).toBe(false);
});

test('settings: a value-shaped string is rejected, names and paths are fine', () => {
  expect(settingLooksLikeSecret(CANARY)).toBe(true);
  expect(settingLooksLikeSecret('aZ3kP9qL2mX8vB7nR4tY6wE1')).toBe(true);
  for (const ok of ['OPENROUTER_API_KEY', '#imap/f1f@example.test', '/home/u/var/memex', 'perplexity/sonar', 'typesafe/jev-1.14', 12, true])
    expect(settingLooksLikeSecret(ok)).toBe(false);
  expect(validateSettings({ model: 'perplexity/sonar', token: CANARY, nested: { k: GH } }).sort()).toEqual(['nested', 'token']);
});

test('the redacting logger masks and cuts', () => {
  const lines: string[] = [];
  const log = makeLogger('memex/test', s => lines.push(s));
  log(`failed with ${CANARY} ` + 'x'.repeat(500));
  expect(lines[0]).not.toContain(CANARY);
  expect(lines[0].length).toBeLessThan(400);
  expect(redact('ok')).toBe('ok');
});

test('memex tokens are masked in both mx_ and mmx_ forms', () => {
  const oldTok = 'mx_' + '0123abcd_' + 'A'.repeat(24);
  const newTok = 'mmx_' + 'deadbeef_' + 'B'.repeat(24);
  const r = scanText(`old=${oldTok} new=${newTok} ok`);
  expect(r.held).toBe(true);
  expect(r.hits.map(h => h.kind)).toEqual(['memex-token', 'memex-token']);
  expect(r.masked).toBe('old=[secret:memex-token] new=[secret:memex-token] ok');
  expect(redact(`bearer ${oldTok} and ${newTok}`)).toBe('bearer [secret:memex-token] and [secret:memex-token]');
});

test('M1: pre-commit check-private.sh refuses a staged canary and passes clean staged files', () => {
  const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join, resolve } = require('node:path');
  const script = resolve(import.meta.dir, '../../scripts/check-private.sh');
  const dir = mkdtempSync(join(tmpdir(), 'mmx-priv-'));
  try {
    const run = (cmd: string[], env: Record<string, string> = {}) =>
      Bun.spawnSync(cmd, { cwd: dir, env: { ...process.env, MEMEX_PRIVATE_PATTERNS: join(dir, 'none'), ...env }, stdout: 'pipe', stderr: 'pipe' });
    expect(run(['git', 'init', '-q']).exitCode).toBe(0);
    writeFileSync(join(dir, 'ok.txt'), 'ordinary public note\n');
    expect(run(['git', 'add', 'ok.txt']).exitCode).toBe(0);
    expect(run(['bash', script]).exitCode).toBe(0);
    const canary = 'AKIA' + 'CANARY0123456789';
    writeFileSync(join(dir, 'leak.txt'), `token=${canary}\n`);
    expect(run(['git', 'add', 'leak.txt']).exitCode).toBe(0);
    const blocked = run(['bash', script]);
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stdout.toString() + blocked.stderr.toString()).toContain('BLOCK');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
