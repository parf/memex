// №M2 acceptance: "no subsystem other than storage touches the database". A static check over every
// non-test source file outside src/storage: none runs SQL or reaches the raw database handle. Code
// outside storage may hold a transaction from Store.tx() only to pass it to a storage method.
import { test, expect } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const DIRS = ['src', 'bin', 'packages'];
/** Storage itself, the shared test harness (it builds the test database) and tests may touch it. */
const allowed = (rel: string) => rel.startsWith('src/storage/') || rel.startsWith('src/test/') || /\.test\.ts$/.test(rel);

/** What touching the database looks like in this code base (PGlite: query, exec, transaction, dumpDataDir). */
const RULES: { name: string; re: RegExp }[] = [
  { name: 'the raw handle (store.db)', re: /\.db\b(?!\s*:)/ },
  { name: 'a query call', re: /\.query\s*(<[^()]*>)?\s*\(/ },
  { name: 'a transaction call', re: /\.transaction\s*(<[^()]*>)?\s*\(/ },
  { name: 'a dump of the data directory', re: /\.dumpDataDir\s*\(/ },
  { name: 'exec on a database or transaction', re: /\b(db|tx|q|pg|pglite)\s*\.\s*exec\s*\(/ },
  { name: 'the database engine', re: /['"]@electric-sql\// },
];

/** Comments are left out, so a remark about the database is not a finding. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

function findings(rel: string, src: string): string[] {
  const out: string[] = [];
  code(src).split('\n').forEach((line, i) => {
    for (const r of RULES) if (r.re.test(line)) out.push(`${rel}:${i + 1}: ${r.name}: ${line.trim().slice(0, 120)}`);
  });
  return out;
}

function files(dir: string): string[] {
  let out: string[] = [];
  let names: string[];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(files(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(n) && !/\.d\.ts$/.test(n)) out.push(p);
  }
  return out;
}

test('M2: the check finds each way of touching the database, and not a RegExp exec', () => {
  const bad = [
    'const r = await store.db.query(`select 1`);',
    'const r = await ctx.store.db.query<{ n: number }>(`select 1`);',
    'await tx.query(`update items set x=1`);',
    'await store.db.transaction(async t => {});',
    'await this.db.exec(sql);',
    'await tx.exec(sql);',
    "import { PGlite } from '@electric-sql/pglite';",
    'const blob = await r.dumpDataDir("gzip");',
    'const h = store.db;',
  ];
  for (const b of bad) expect({ line: b, found: findings('x.ts', b).length > 0 }).toEqual({ line: b, found: true });
  const good = [
    'const m = /^h([1-6])$/.exec(tag);',
    'await store.tx(async tx => { await store.items.keepOnlyCategories(k, tx); });',
    '// store.db.query is for storage only',
    'const rows = await store.categories.eligibleIds(scope);',
    "const dir = `${work}/db`;",
  ];
  for (const g of good) expect({ line: g, found: findings('x.ts', g) }).toEqual({ line: g, found: [] });
});

test('M2: no code outside src/storage runs SQL or reaches the raw database handle', () => {
  const all = DIRS.flatMap(d => files(join(ROOT, d)));
  const checked = all.map(p => relative(ROOT, p)).filter(rel => !allowed(rel));
  expect(checked.length).toBeGreaterThan(50);                            // the walk found the code base
  expect(checked).toContain('src/api/api.ts');
  const found = checked.flatMap(rel => findings(rel, readFileSync(join(ROOT, rel), 'utf8')));
  expect(found).toEqual([]);
});
