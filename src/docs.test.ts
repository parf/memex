// User documentation consistency tests:
//   1. docs/shortcuts.md matches the web "?" modal table (both directions).
//   2. Every `mmx <cmd>` documented in docs/cli.md exists in CLI_HELP, and no old `memex <cmd>` remains in docs/, SETUP.md or README.md.
//   3. All pages linked from docs/README.md exist; no internal milestone/decision IDs (M/D/H numbers).
//   4. Help -> Documentation URL points to docs/README.md on GitHub.
import { test, expect } from 'bun:test';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLI_HELP } from './cli/cli';
import { memexDocsUrl } from './web/ui';

const ROOT = resolve(import.meta.dir, '..');
const DOCS = join(ROOT, 'docs');

test('docs/shortcuts.md matches the "?" shortcuts modal in src/web/ui.ts', () => {
  const uiSrc = readFileSync(join(ROOT, 'src/web/ui.ts'), 'utf8');
  const modalMatch = uiSrc.match(/const SHORTCUTS_MODAL = `([\s\S]*?)`;/);
  expect(modalMatch).not.toBeNull();
  const modalHtml = modalMatch![1];

  const modalEntries: [string, string][] = [];
  for (const m of modalHtml.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)) {
    const key = m[1].replace(/<kbd>/g, '`').replace(/<\/kbd>/g, '`').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const label = m[2].replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    modalEntries.push([key, label]);
  }
  expect(modalEntries.length).toBeGreaterThanOrEqual(15);

  const md = readFileSync(join(DOCS, 'shortcuts.md'), 'utf8');
  const docEntries: [string, string][] = [];
  for (const line of md.split('\n')) {
    const m = line.match(/^\|\s*(`[^|]+?`)\s*\|\s*([^|]+?)\s*\|$/);
    if (!m) continue;
    docEntries.push([m[1].replace(/\s+/g, ' ').trim(), m[2].trim()]);
  }

  expect(docEntries).toEqual(modalEntries);
});

test('every CLI command documented in docs/cli.md exists in CLI_HELP and no old "memex <cmd>" remains in docs', () => {
  const md = readFileSync(join(DOCS, 'cli.md'), 'utf8');
  const helpLower = CLI_HELP.toLowerCase();

  // Extract every backticked `mmx <verb> [sub]` command from docs/cli.md
  const commands: string[] = [];
  for (const m of md.matchAll(/`mmx\s+([^`]+)`/g)) {
    const raw = m[1].trim();
    if (raw === 'help') continue;
    commands.push(raw);
  }
  expect(commands.length).toBeGreaterThanOrEqual(30);

  const subVerbs = new Set(['source', 'categories', 'confirm', 'token', 'pages', 'golden']);
  for (const cmd of commands) {
    const tokens = cmd.split(/\s+/);
    const verb = tokens[0].toLowerCase();
    // Short forms: `"<topic>"` and `<http(s) url>` are documented as `"<topic>"` and `<url>` in CLI_HELP
    if (verb.startsWith('"')) { expect(helpLower).toContain('"<topic>"'); continue; }
    if (verb.startsWith('<')) { expect(helpLower).toContain('<url>'); continue; }
    expect(helpLower, `verb "${verb}" from "mmx ${cmd}" must exist in CLI_HELP`).toContain(verb);
    if (subVerbs.has(verb) && tokens[1] && !tokens[1].startsWith('[') && !tokens[1].startsWith('<')) {
      const subs = tokens[1].split('|').map(s => s.toLowerCase());
      for (const sub of subs) {
        expect(helpLower, `subcommand "${verb} ${sub}" from "mmx ${cmd}" must exist in CLI_HELP`).toContain(sub);
      }
    }
  }

  // Refuse any leftover backticked or shell-block `memex <command>` in docs/, SETUP.md, and README.md
  const CLI_VERBS = '(?:add|link|research|search|recent|important|show|original|related|similar|runs|trace|mark|vote|route|archive|unarchive|purge|junk|unclear|proposals|sources?|confirm|suggestions|status|usage|limit|backup|audit|principals|token|scope|capture|categories|resummarize|pages|golden|agents?|help)';
  const INLINE_OLD = new RegExp('`memex\\s+' + CLI_VERBS + '\\b', 'g');
  const BLOCK_OLD = new RegExp('^\\s*memex\\s+' + CLI_VERBS + '\\b', 'gm');
  const docPaths = [
    ...readdirSync(DOCS).filter(f => f.endsWith('.md')).map(f => join(DOCS, f)),
    join(ROOT, 'SETUP.md'),
    join(ROOT, 'README.md'),
  ];
  for (const p of docPaths) {
    const text = readFileSync(p, 'utf8');
    expect(text.match(INLINE_OLD), `${p} must not contain old inline \`memex <command>\``).toBeNull();
    for (const block of text.matchAll(/```(?:sh|bash)?\n([\s\S]*?)```/g)) {
      expect(block[1].match(BLOCK_OLD), `${p} must not contain old shell-block "memex <command>"`).toBeNull();
    }
  }
});

test('docs/README.md links exist, no internal M/D/H IDs in docs/*.md, and Help points to docs/README.md', () => {
  const readme = readFileSync(join(DOCS, 'README.md'), 'utf8');
  for (const m of readme.matchAll(/\]\(([^)#]+\.md)\)/g)) {
    const target = resolve(DOCS, m[1]);
    expect(existsSync(target), `linked doc must exist: ${m[1]}`).toBe(true);
  }

  const files = readdirSync(DOCS).filter(f => f.endsWith('.md'));
  expect(files.sort()).toEqual([
    'README.md',
    'categories.md',
    'chat-commands.md',
    'cli.md',
    'feed.md',
    'ideas.md',
    'items.md',
    'shortcuts.md',
    'tags.md',
    'themes.md',
    'ui-ux.md',
    'web.md',
  ]);

  for (const f of files) {
    const text = readFileSync(join(DOCS, f), 'utf8');
    // No internal milestone/decision/hardening IDs like M30, D51, H24
    const badIds = text.match(/\b[MDH]\d+\b/g);
    expect(badIds, `${f} must not contain internal M/D/H IDs`).toBeNull();
  }

  expect(memexDocsUrl()).toBe('https://github.com/parf/memex/blob/main/docs/README.md');
});
