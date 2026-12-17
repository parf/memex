#!/usr/bin/env bun
// Parallel MAJOR test runner (`bun run test:major`):
//   1. Migrates ONE in-memory PGlite DB once and writes its gzip snapshot to a scratch temp file.
//   2. Runs test files in parallel (capped at 4 workers) with MEMEX_TEST_SNAPSHOT pointing to it.
//   3. Removes the scratch snapshot in `finally` — zero leftover DB files on disk.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Glob } from 'bun';
import { Store } from '../src/storage/db';

const started = performance.now();
const workers = Math.max(1, Math.min(8, Number(process.env.MEMEX_TEST_WORKERS) || 4));
const cliFiles = process.argv.slice(2).filter(a => !a.startsWith('-'));

let files: string[];
if (cliFiles.length > 0) {
  files = cliFiles;
} else {
  const glob = new Glob('src/**/*.test.ts');
  files = [];
  for await (const f of glob.scan('.')) {
    if (f === 'src/smoke.test.ts') continue;
    files.push(f);
  }
  files.sort();
}

const snapDir = mkdtempSync(join(tmpdir(), 'mmx-test-snap-'));
const snapPath = join(snapDir, 'schema.tar.gz');

interface FileResult {
  file: string;
  rc: number;
  ms: number;
  pass: number;
  fail: number;
  output: string;
}

try {
  const s0 = performance.now();
  const store = await Store.open(':memory:');
  try {
    const blob = await store.dump();
    await Bun.write(snapPath, blob);
  } finally {
    await store.close();
  }
  const snapMs = Math.round(performance.now() - s0);
  console.log(`major: snapshot ready in ${snapMs}ms; running ${files.length} files across ${workers} workers`);

  const queue = [...files];
  const results: FileResult[] = [];

  async function worker() {
    while (queue.length > 0) {
      const file = queue.shift()!;
      const t0 = performance.now();
      const proc = Bun.spawn(['bun', 'test', file], {
        env: { ...process.env, MEMEX_TEST_SNAPSHOT: snapPath },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [out, err, rc] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      const ms = Math.round(performance.now() - t0);
      const combined = (out + '\n' + err).trim();
      const passMatch = combined.match(/(\d+)\s+pass/);
      const failMatch = combined.match(/(\d+)\s+fail/);
      const pass = passMatch ? Number(passMatch[1]) : 0;
      const fail = failMatch ? Number(failMatch[1]) : (rc === 0 ? 0 : 1);
      results.push({ file, rc, ms, pass, fail, output: combined });
      const status = rc === 0 ? 'PASS' : 'FAIL';
      console.log(`  [${status}] ${String(ms).padStart(5)}ms  ${String(pass).padStart(2)} pass${fail ? `, ${fail} fail` : ''}  ${file}`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(workers, files.length) }, () => worker()));

  const totalPass = results.reduce((a, r) => a + r.pass, 0);
  const totalFail = results.reduce((a, r) => a + r.fail, 0);
  const failed = results.filter(r => r.rc !== 0);
  const wallSec = ((performance.now() - started) / 1000).toFixed(2);

  if (failed.length > 0) {
    console.error('\n--- FAILURES ---');
    for (const f of failed) {
      console.error(`\n=== ${f.file} (exit ${f.rc}) ===\n${f.output}`);
    }
  }

  console.log(`\nmajor: ${totalPass} pass, ${totalFail} fail across ${results.length} files in ${wallSec}s (snapshot ${snapMs}ms, ${workers} workers)`);
  process.exit(failed.length > 0 ? 1 : 0);
} finally {
  rmSync(snapDir, { recursive: true, force: true });
}
