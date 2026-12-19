// The memex command (Cli.md): a thin client of #memex over the bus with the caller's own bus identity.
// It never opens the database. Words become the same commands the bus takes; options that text cannot
// carry (settings, the external-models answer) are sent as a JSON command.
import { parseCommand, researchWordHint, type Command } from '../bus/commands.js';
import { plural } from '../core/plural.js';
import { displaySourceTitle } from '../core/sources.js';
import { parseScope } from '../core/scope.js';
import { formatHiddenLine } from '../search/search.js';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

export const CLI_HELP = `mmx <command> [options]  (memex stays an alias)
  mmx "<topic>" | mmx <url>               short form: research a topic or web page (quote URLs containing ? or &)
  r <id|url|topic> [--how <text>]         short form for research
  s <words> [--kind k] [--source s] [--limit n] [--all]  short form for search
  add <text> [--research]                 keep a note
  link <url> [--note <text>] [--research] keep a web page (without research unless --research)
  research <id|url|topic>                 research an item, a page or a topic
  search <words> [--kind k] [--source s] [--limit n] [--all]
  recent [n] | important [n]
  show <id> | original <id> | related <id> | similar <id> | runs <id> | trace <id>
  chat <id> [question] [--action summarize|related|tasks|reply|wiki]   your chat about one item (bare: your thread)
  mark <id> read|unread|star|unstar       vote <id> up|down|none
  route <id> <route>    archive <id>    unarchive <id>    purge <id>
  noindex <id> | index <id>               out of search, the feed and AI enrichment (its vectors go) | back in, its enrich queued (daily limit)
  admin noindex-pass [--dry-run|--yes]    once: stored requests and junk out of the index; a dry run (the counts) unless --yes
  admin enrich-missing [--source s] [--yes]  queue enrich for eligible items missing summary or body vectors; dry run unless --yes
  admin tag-cleanup [--source s] [--undo] [--yes]  strip junk tags / --undo restores; dry run unless --yes
  sources
  source add <name> <connector> --external-models yes|no --accepts-research yes|no [--title <text>] [--settings '<json>'] [--visibility private|public]
  source test <name> [<connector>] [--settings '<json>']
  source pause|resume|sync|reset <name>   source set <name> [--title <text>] [--external-models ..] [--settings ..] [--category a[,b]] [--description <text>] [--category-mode fixed|add] [--category-rule prefix=a,b]
  source remove <name> [--confirm]        remove a source (stored items stay readable)
  suggestions | confirm estimate <id> yes|no | confirm job <id> retry|drop
  junk | unclear | proposals             folders: Junk (purged after 30 days), Unclear (decide), Proposals
  confirm item <id> release|purge | confirm suggestion <id>
  usage | status | audit | principals | limit <usd> | backup [check]
  resummarize --stale [--source s] [--limit n] | resummarize --sample <n> [--source s]
  categories recategorize [all|uncategorized|low] [--source s|--category c|--filter '<feed query>' --limit N] | categories status [run] | categories stop <run>
  categories rename <from>[,<from>…] <to>   rename or merge categories; people's picks are kept
  categories describe <id> <text>           set a category's description (trimmed, up to 200 chars)
  pages repair [go] [--item <id>]   count pages stored with broken text; go fetches them again (--item: that page, once)
  admin extract-pass [--yes]        count stored page documents to extract; --yes queues them
  admin digest-backfill [--yes]     count summarized items with no digest vector and the cost; --yes queues them
  admin reindex [--yes]             count items whose keyword index is stale; --yes builds it again for every item
  categories suggest [expand] [go] [--filter '<feed query>' --limit N] | proposals | accept <id> [name] | reject <id> | apply   new categories from what has none, or splits of big ones
  settings [languages [<code>,<code>,...]]  view or set your language preferences (ISO 639-1)
  token issue <name> <role> [--label <text>] | token revoke <id> | scope <name> private|no-private|research|no-research
  golden items|search <file> [--go] [--per-query] [--no-owner-digest] | golden history [items|search]
                                          score a golden set: without --go the calls and the estimate only
  agents | agent grant '<#agent>' [group:<g>[,<g>…]] [--add] [--research] | agent revoke '<#agent>' | agent migrate [go]
                                          bus agents act only by a grant: groups to read, --add, --research; none = status only
  idea "<name>" [--item <id>] [--quote <text>] [--meaning <text>]  add an IDEA by hand (final at once)
  ideas [--since <period>] [--sort count|name|newest] [--archived] [--limit n]  list your IDEAs
  ideas suggest [go <run> | status [<run>] | stop <run>]   count, estimate, run, or stop automatic IDEA suggestions
  rewrite <id> [--length very-short|shorter|same|elaborate] [--lang <code>] [--how <text>] [--go] | rewrite <id> --undo
                                          clean Markdown as a new item, the original archived: without --go the estimate only
  capture [--research]                    add the clipboard (a link or a text): bind it to a shortcut
Environment: MEMEX_CORE (default #memex).`;

function proposalsText(p: any): string {
  if (!p) return '(no proposals)';
  const lines = [`proposals from ${p.sent?.length ?? 0} items (${p.model}, ${Number(p.cost_usd ?? 0).toFixed(4)} USD):`];
  for (const x of p.proposals ?? []) lines.push(`  ${x.id}  [${x.state}] ${x.name}: ${x.description}${x.estimated_count !== null ? ` (~${x.estimated_count})` : ''}${x.examples?.length ? ` e.g. #${x.examples.join(' #')}` : ''}`);
  for (const x of p.renames ?? []) lines.push(`  ${x.id}  [${x.state}] ${x.kind} ${x.from.join(' + ')} → ${x.to}`);
  for (const x of p.splits ?? []) lines.push(`  ${x.id}  [${x.state}] split ${x.category} into ${x.into.map((y: any) => `${y.name} (${y.description})`).join('; ')}`);
  for (const d of p.dropped ?? []) lines.push(`  dropped: ${d}`);
  return lines.join('\n');
}

/** The core the command talks to: MEMEX_CORE when set, else the bare local name #memex (M27). */
export function coreName(env: Record<string, string | undefined> = process.env): string {
  return env.MEMEX_CORE?.trim() || '#memex';
}

const VALUE_FLAGS = new Set(['action', 'explain', 'kw-weights', 'filter', 'note', 'settings', 'external-models', 'accepts-research', 'visibility', 'kind', 'source', 'limit', 'label', 'priority', 'category', 'description', 'how', 'title', 'sample', 'item', 'quote', 'meaning', 'since', 'sort', 'length', 'lang', 'digest-weights', 'category-mode', 'category-rule']);
const BOOL_FLAGS = new Set(['research', 'deep', 'json', 'stale', 'uncategorized', 'low', 'add', 'confirm', 'go', 'archived', 'all', 'undo', 'yes', 'dry-run', 'per-query', 'no-owner-digest']);

export interface CliRequest { cmd: Command; json: boolean }

export function splitArgs(argv: string[]): { pos: string[]; flags: Record<string, string | boolean> } {
  const pos: string[] = []; const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) { pos.push(a); continue; }
    const [, k, inline] = m;
    if (BOOL_FLAGS.has(k)) { flags[k] = true; continue; }
    if (!VALUE_FLAGS.has(k)) throw new Error(`unknown option --${k}`);
    const v = inline ?? argv[++i];
    if (v === undefined) throw new Error(`--${k} needs a value`);
    flags[k] = v;
  }
  return { pos, flags };
}

const yesNo = (v: string | boolean | undefined, k: string) => {
  if (v === undefined) return undefined;
  if (v === 'yes' || v === 'true') return true;
  if (v === 'no' || v === 'false') return false;
  throw new Error(`--${k} is yes or no`);
};

/** argv (without "mmx") → one command for the core. */
export function cliRequest(argv: string[]): CliRequest {
  const { pos, flags } = splitArgs(argv);
  if (!pos.length) return { cmd: { op: 'help', args: {} }, json: Boolean(flags.json) };
  if (pos[0].trim() === '') throw new Error('empty command; run "mmx help"');

  let cmd: Command;
  if (/\s/.test(pos[0])) {
    // First positional arg contains whitespace -> research topic, even if it starts with a command word
    cmd = { op: 'add', args: { text: pos.join(' ').trim(), research: true } };
  } else if (/^https?:\/\/\S+$/i.test(pos[0])) {
    // Bare http(s) URL -> research it (mmx link <url> still keeps a page without research)
    cmd = { op: 'research', args: { url: pos[0], ...(pos.length > 1 ? { note: pos.slice(1).join(' ') } : {}) } };
  } else {
    const first = pos[0].toLowerCase();
    if (first === 'show') pos[0] = 'get';
    else if (first === 'r') pos[0] = 'research';
    else if (first === 's') pos[0] = 'search';
    try {
      cmd = parseCommand(pos.join(' '));
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.startsWith('unknown command')) {
        if (pos.some(w => /["'`$]/.test(w))) {
          throw new Error(`unknown command "${pos[0]}"; to research a topic, quote it: mmx "<topic>" (or run "mmx help")`);
        }
        if (pos.length === 1) {
          throw new Error(`unknown command "${pos[0]}"; to research it: mmx ${researchWordHint(pos[0])} (or run "mmx help")`);
        }
        throw new Error(`unknown command "${pos[0]}"; to research a topic, quote it: mmx "${pos.join(' ')}" (or run "mmx help")`);
      }
      throw e;
    }
  }
  const a = cmd.args;
  if (flags.research && (cmd.op === 'add' || cmd.op === 'link')) a.research = true;
  if (cmd.op === 'agent' && a.action === 'grant') { if (flags.research) a.research = true; if (flags.add) a.add = true; }
  else if (flags.add) throw new Error('--add is for agent grant');
  if (typeof flags.note === 'string' && (cmd.op === 'link' || (cmd.op === 'research' && a.url !== undefined))) a.note = flags.note;
  if (cmd.op === 'source') {
    if (typeof flags.settings === 'string') {
      try { a.settings = JSON.parse(flags.settings); } catch { throw new Error('--settings must be JSON'); }
    }
    const em = yesNo(flags['external-models'], 'external-models'); if (em !== undefined) a.external_models = em;
    const ar = yesNo(flags['accepts-research'], 'accepts-research'); if (ar !== undefined) a.accepts_research = ar;
    if (typeof flags.visibility === 'string') a.visibility = flags.visibility;
    if (typeof flags.priority === 'string') a.priority = Number(flags.priority);
    if (typeof flags.title === 'string') a.title = flags.title;
    if (typeof flags.category === 'string') a.categories = flags.category.split(',').map((s: string) => s.trim()).filter(Boolean);
    if (typeof flags.description === 'string') {
      if (a.action !== 'set' || !Array.isArray(a.categories) || a.categories.length !== 1) {
        throw new Error('--description on source set requires a single --category <id>');
      }
      a.category_descriptions = { [a.categories[0]]: flags.description };
    }
    if (typeof flags['category-mode'] === 'string') {
      if (flags['category-mode'] !== 'fixed' && flags['category-mode'] !== 'add') throw new Error('--category-mode must be fixed or add');
      a.category_mode = flags['category-mode'];
    }
    if (typeof flags['category-rule'] === 'string') {
      const eq = flags['category-rule'].indexOf('=');
      if (eq < 1) throw new Error('--category-rule needs prefix=cat[,cat] or prefix= to remove');
      const prefix = flags['category-rule'].slice(0, eq);
      const cats = flags['category-rule'].slice(eq + 1).split(',').map((s: string) => s.trim()).filter(Boolean);
      a.category_rules = { ...(a.category_rules ?? {}), [prefix]: cats.length ? cats : [] };
    }
    if (typeof flags.yes === 'boolean' && flags.yes) a.yes = true;
    // the add-a-source flow asks both questions explicitly (H34)
    if (a.action === 'add' && (em === undefined || ar === undefined)) throw new Error('source add needs --external-models yes|no and --accepts-research yes|no');
  }
  if (cmd.op === 'search' || cmd.op === 'feed') {
    for (const k of ['kind', 'source', 'category'] as const) if (typeof flags[k] === 'string') a[k] = flags[k];
    if (typeof flags.limit === 'string') a.limit = Number(flags.limit);
    if (cmd.op === 'search') {
      a.with_reason = true;
      if (flags.all) a.all = true;
    }
  }
  if (cmd.op === 'token' && typeof flags.label === 'string') a.label = flags.label;
  if ((cmd.op === 'chathistory' || cmd.op === 'chatitem') && typeof flags.action === 'string') { cmd.op = 'chatitem'; a.action = flags.action; }   // M50: a one-click action
  if (cmd.op === 'research' && typeof flags.how === 'string') a.how = flags.how;
  if (flags.deep === true && (cmd.op === 'research' || (cmd.op === 'add' && a.research === true) || (cmd.op === 'link' && a.research === true))) a.deep = true;
  if (cmd.op === 'rewrite') {
    if (flags.go && flags.undo) throw new Error('rewrite: --go or --undo, not both');
    if (flags.go) a.action = 'go';
    if (flags.undo) a.action = 'undo';
    if (a.action === 'undo' && (flags.length || flags.lang || flags.how)) throw new Error('rewrite --undo takes no other option');
    if (typeof flags.length === 'string') a.length = flags.length;
    if (typeof flags.lang === 'string') a.lang = flags.lang;
    if (typeof flags.how === 'string') a.how = flags.how;
  } else if (flags.length || flags.lang || flags.undo) throw new Error('--length, --lang and --undo are for rewrite');
  if (cmd.op === 'resummarize') {
    if (flags.stale) a.stale = true;
    if (typeof flags.sample === 'string') {
      const n = Number(flags.sample);
      a.sample = Number.isFinite(n) ? n : flags.sample;
      delete a.stale;
    }
    if (typeof flags.source === 'string') a.source = flags.source;
    if (typeof flags.limit === 'string') a.limit = Number(flags.limit);
  }
  if (cmd.op === 'recategorize') {
    if (flags.uncategorized) a.scope = 'uncategorized';
    if (flags.low) a.scope = 'low';
    if (typeof flags.source === 'string') { a.source = flags.source; delete a.scope; }
    if (typeof flags.category === 'string') { a.category = flags.category; delete a.scope; }
  }
  if (cmd.op === 'recategorize' || cmd.op === 'categorysuggest') {
    // review N filtered items: the feed's query string, the first N of it
    if (typeof flags.filter === 'string') { a.filter = flags.filter; delete a.scope; }
    if (typeof flags.limit === 'string') a.limit = Number(flags.limit);
  }
  if (cmd.op === 'repairpages' && typeof flags.item === 'string') {
    const n = Number(flags.item);
    if (!Number.isInteger(n) || n <= 0) throw new Error('--item needs an item id');
    a.item = n;
  }
  const ADMIN_PASS_YES = new Set(['extractpass', 'noindexpass', 'refcleanup', 'digestbackfill', 'reindex', 'enrichmissing', 'tagcleanup']);
  if (ADMIN_PASS_YES.has(cmd.op)) {
    if (flags.yes) a.yes = true;
    if (cmd.op === 'enrichmissing' && typeof flags.source === 'string') a.source = flags.source;
  } else if (cmd.op === 'source' && a.action === 'set' && (a.categories || a.category_rules)) {
    // source set --category/--category-rule ... --yes applies categories to stored items
  } else if (flags.yes) throw new Error('--yes is for the admin passes');
  if (cmd.op === 'idea' && a.action === 'create') {
    if (typeof flags.item === 'string') {
      const n = Number(flags.item);
      if (!Number.isInteger(n) || n <= 0) throw new Error('--item needs an item id');
      a.item = n;
    }
    if (typeof flags.quote === 'string') a.quote = flags.quote;
    if (typeof flags.meaning === 'string') a.meaning = flags.meaning;
  } else {
    if (flags.quote !== undefined) throw new Error('--quote is for idea');
    if (flags.meaning !== undefined) throw new Error('--meaning is for idea');
  }
  if (cmd.op === 'ideas') {
    if (typeof flags.since === 'string') {
      const p = parseScope(flags.since);
      if (!p) throw new Error('--since is 1w, 2w, 1m, 2m, 3m, 6m, 9m, 1y, 2y, 5y or all');
      a.since = p;
    }
    if (typeof flags.sort === 'string') {
      if (!['count', 'name', 'newest'].includes(flags.sort)) throw new Error('--sort is count, name or newest');
      a.sort = flags.sort;
    }
    if (flags.archived) a.state = 'archived';
    if (typeof flags.limit === 'string') a.limit = Number(flags.limit);
  } else {
    if (flags.since !== undefined) throw new Error('--since is for ideas');
    if (flags.sort !== undefined) throw new Error('--sort is for ideas');
    if (flags.archived) throw new Error('--archived is for ideas');
  }
  if (cmd.op === 'source' && flags.confirm) a.confirm = true;
  if (cmd.op === 'golden' && a.action === 'run') {
    // the set is read here and sent whole; the core keeps its name and hash, never the file or its path
    const file = String(a.file);
    let set: unknown;
    try { set = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`golden: cannot read ${file}: ${(e as Error).message}`); }
    a.set = Array.isArray(set) ? { name: basename(file).replace(/\.json$/i, ''), queries: set } : set;
    delete a.file;
    if (flags.go) a.go = true;
    // M44: score the search set at several digest weights (each query embedded once)
    if (flags['digest-weights'] !== undefined) {
      if (a.kind !== 'search' || typeof flags['digest-weights'] !== 'string') throw new Error('--digest-weights takes a list, e.g. 0,1,1.2,1.5, for golden search');
      a.digest_weights = flags['digest-weights'];
    }
    // M47: and at several keyword weights (a:b:d, or 0 for the old keyword search)
    if (flags['kw-weights'] !== undefined) {
      if (a.kind !== 'search' || typeof flags['kw-weights'] !== 'string') throw new Error('--kw-weights takes a list, e.g. 0,1:0.4:0.1,1:1:0.1, for golden search');
      a.kw_weights = flags['kw-weights'];
    }
    // M47 tune: why each query's expected item moved between the configured keyword weights and one other
    if (flags.explain !== undefined) {
      if (a.kind !== 'search' || typeof flags.explain !== 'string') throw new Error('--explain takes one keyword weight, e.g. 1:0.4:0.1, for golden search');
      a.explain = flags.explain;
    }
    if (flags['per-query'] !== undefined) {
      if (a.kind !== 'search') throw new Error('--per-query is for golden search');
      a.per_query = true;
    }
    if (flags['no-owner-digest'] !== undefined) {
      if (a.kind !== 'search') throw new Error('--no-owner-digest is for golden search');
      a.no_owner_digest = true;
    }
  } else if (flags.go && cmd.op !== 'rewrite') throw new Error('--go is for golden items|search and rewrite');
  else if (flags['digest-weights'] !== undefined) throw new Error('--digest-weights is for golden search');
  else if (flags['kw-weights'] !== undefined) throw new Error('--kw-weights is for golden search');
  else if (flags.explain !== undefined) throw new Error('--explain is for golden search');
  else if (flags['per-query'] !== undefined) throw new Error('--per-query is for golden search');
  else if (flags['no-owner-digest'] !== undefined) throw new Error('--no-owner-digest is for golden search');
  if (cmd.op === 'noindexpass') {
    if (flags.yes && flags['dry-run']) throw new Error('admin noindex-pass: --dry-run or --yes, not both');
    if (flags.yes) a.yes = true; else delete a.yes;
  } else if (flags['dry-run']) throw new Error('--yes is for the admin passes; --dry-run for noindex-pass');
  if (cmd.op !== 'source' && flags.description !== undefined) throw new Error('--description is for source set');
  if (cmd.op === 'add' || cmd.op === 'link' || cmd.op === 'research') a.surface = 'cli';
  return { cmd, json: Boolean(flags.json) };
}

/** What desktop capture adds: a link if the clipboard holds one address, else the text. */
export function captureCommand(clip: string, research: boolean): Command {
  const t = clip.trim();
  if (!t) throw new Error('the clipboard is empty');
  if (/^https?:\/\/\S+$/i.test(t)) return { op: 'link', args: { url: t, research, surface: 'desktop' } };
  return { op: 'add', args: { text: t.slice(0, 100_000), research, surface: 'desktop' } };
}

export const DEFAULT_MEMEX_URL = 'http://127.0.0.1:7377';

/**
 * Send a desktop capture command over HTTP using an add-only capture token (Desktop.md).
 * Never includes the token in any returned value or error message.
 */
export async function captureHttp(
  cmd: Command,
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<unknown> {
  const token = (env.MEMEX_TOKEN ?? '').trim();
  if (!token) throw new Error('MEMEX_TOKEN is not set');
  const base = ((env.MEMEX_URL ?? '').trim() || DEFAULT_MEMEX_URL).replace(/\/+$/, '');
  const { surface: _s, ...body } = cmd.args;
  const scrub = (s: string) => s.split(token).join('[redacted]');
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/${cmd.op}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-memex-surface': 'desktop',
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(scrub(`memex endpoint unreachable: ${(e as Error)?.message ?? String(e)}`));
  }
  const text = await res.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* non-JSON error */ }
  if (!res.ok || !parsed?.ok) {
    const msg = typeof parsed?.message === 'string' ? parsed.message : (text.trim().slice(0, 160) || `HTTP ${res.status}`);
    throw new Error(scrub(`HTTP ${res.status}: ${msg}`));
  }
  return parsed.data;
}

const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').replace(/<\/?b>/g, '');

/** Human output for the terminal; --json prints the raw answer. */
const pct = (v: unknown) => typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : 'n/a';

function goldenScores(r: any): string {
  const s = r.scores ?? {};
  if (r.kind === 'search') {
    const verdict = s.pass === true ? 'pass' : s.pass === false ? 'fail' : r.state === 'complete' ? 'no verdict' : '';
    return `recall@10 ${s.recallAt10 ?? 'n/a'}, MRR ${s.mrr ?? 'n/a'} over ${s.queries ?? 0} queries (needs ≥ ${s.threshold?.recallAt10} and ≥ ${s.threshold?.mrr})${r.state === 'complete' && verdict ? `: ${verdict}` : ''}`
      + (s.note ? `\n  ${s.note}` : '') + (r.misses?.length ? `\n  missed at positions ${r.misses.map((m: any) => `${m.position} (${m.found}/${m.of})`).join(', ')}` : '')
      + (Array.isArray(s.sweep) ? `\n  ${s.sweep[0]?.keyword ? 'digest and keyword' : 'digest'} weight sweep (as the owner${s.sweep[0]?.viewer ? '; another viewer' : ''}):\n${s.sweep.map((x: any) => `    ${String(x.digest_weight).padEnd(5)} ${x.keyword ? `${String(x.keyword).padEnd(13)} ` : ''}recall@10 ${x.recallAt10 ?? 'n/a'}, MRR ${x.mrr ?? 'n/a'}${x.viewer ? `; viewer recall@10 ${x.viewer.recallAt10 ?? 'n/a'}, MRR ${x.viewer.mrr ?? 'n/a'}` : ''}${x.words_only ? ` (${x.words_only} on words only)` : ''}`).join('\n')}` : '');
  }
  const lines = [
    `route ${pct(s.route?.correct)} of ${s.route?.cases ?? 0} cases${s.route?.unclear ? ` (${s.route.unclear} misses were unclear: the threshold, not the model)` : ''} — ${s.route?.threshold ?? ''}`,
    `category ${pct(s.category?.correct)} of ${s.category?.cases ?? 0} cases — ${s.category?.threshold ?? ''}`,
  ];
  if (s.route?.note) lines.push(`  ${s.route.note}`);
  if (s.category?.left_out) lines.push(`  ${s.category.left_out}`);
  for (const m of r.misses ?? []) lines.push(`  miss ${m.id} ${m.score}: expected ${[m.expected].flat().join('|')}, got ${m.actual ?? 'none'}${m.label ? ` (label ${m.label})` : ''}`);
  return lines.join('\n');
}

function formatGolden(data: any): string {
  if (Array.isArray(data?.runs)) {
    if (!data.runs.length) return '(no golden runs)';
    return data.runs.map((r: any) => `#${r.id} ${String(r.started_at).slice(0, 16)} ${r.kind} "${r.set_name}" (${r.cases} cases, ${String(r.set_hash).slice(0, 12)}) ${r.state}`
      + `${r.model ? ` · ${r.model}` : ''}${r.instruction ? ` · ${r.instruction}` : ''} · ${Number(r.cost_usd).toFixed(4)} USD${r.note ? ` · ${r.note}` : ''}\n  ${goldenScores(r).split('\n').join('\n  ')}`).join('\n');
  }
  if (data?.go === false) return `${data.kind} set "${data.set}": ${data.calls} calls, ${data.cost_label} (today left: ${Number(data.left_today_usd).toFixed(4)} USD) — add --go to run`;
  if (data?.state === 'running') return `golden run #${data.run} started: ${data.calls} calls, ${data.cost_label} — see "mmx golden history"`;
  const base = `golden run #${data.id} ${data.state}: ${goldenScores(data)}`;
  if (!Array.isArray(data?.per_query)) return base;
  const lines = [base];
  for (const r of data.per_query) {
    const rank = r.rank ?? '>10';
    lines.push(`  query ${r.position}: rank ${rank}`);
    if (Array.isArray(r.above)) {
      for (const a of r.above) lines.push(`    above: item ${a.id} ${a.kind} ${a.source} ${a.created}`);
    }
  }
  return lines.join('\n');
}

export function format(op: string, data: any): string {
  if (op === 'chatitem' || op === 'chathistory') return chatText(data);   // M50
  if (op === 'chatclear') {
    const n = Number(data?.cleared ?? 0);
    return n === 0 ? 'no turns to clear' : `cleared ${plural(n, 'turn')}`;
  }
  if (op === 'research-runs') {   // "mmx research list" (item 479): the open and recent research requests
    const rs = Array.isArray(data) ? data : [];
    return rs.length ? rs.map((r: any) => `${String(r.id).padStart(6)}  ${String(r.state).padEnd(9)} ${one(String(r.title ?? ''))}${r.limit_wait || r.reason ? `  (${one(String(r.limit_wait || r.reason)).slice(0, 100)})` : ''}`).join('\n') : 'no open research requests';
  }
  if (op === 'chatsave') return `saved as note ${data?.note_id}`;
  if (op === 'golden' && data?.explain) return explainText(data);   // M47 tune
  if (op === 'search' || op === 'feed' || op === 'similar' || op === 'suggestions' || op === 'folder') {
    const wordsOnly = op === 'search' && data && !Array.isArray(data) && typeof data.words_only === 'string' ? data.words_only : null;
    const hiddenLine = op === 'search' && data && !Array.isArray(data) ? formatHiddenLine(data.hidden) : '';
    const list = op === 'search' && data && !Array.isArray(data) && Array.isArray(data.hits) ? data.hits : data;
    const body = !Array.isArray(list) || !list.length ? '(nothing)' : list.map((r: any) => {
      const title = (r.title_by_person ? r.title : (r.ai_title || r.title)) || '(no title)';
      const vote = r.vote ?? r.votes?.mine ?? null;
      const marks = [r.starred ? '★' : '', vote === 'up' ? '👍' : '', vote === 'down' ? '[downvoted]' : '', r.archived ? '[archived]' : ''].filter(Boolean).join(' ');
      const prefix = marks ? `${marks} ` : '';
      return `${String(r.id).padStart(6)}  ${String(r.kind ?? '').padEnd(7)} ${prefix}${one(title)}${r.summary || r.snippet || r.reason ? `\n        ${one(r.summary ?? r.snippet ?? r.reason).slice(0, 200)}` : ''}`;
    }).join('\n');
    return [wordsOnly ? `words only: ${wordsOnly}` : '', body, hiddenLine].filter(Boolean).join('\n');
  }
  if (op === 'related') return Array.isArray(data) && data.length ? data.map((r: any) => `${String(r.id).padStart(6)}  ${one(r.title)}  (${r.how})`).join('\n') : '(nothing)';
  if (op === 'runs') {
    if (!Array.isArray(data) || !data.length) return '(nothing)';
    return data.map((r: any) => {
      const cost = typeof r.cost_usd === 'number' && Number.isFinite(r.cost_usd)
        ? `  ${(r.cost_usd > 0 && r.cost_usd < 0.0001 ? r.cost_usd.toFixed(6) : r.cost_usd.toFixed(4))} USD` : '';
      return `${String(r.id).padStart(6)}  ${String(r.state ?? '').padEnd(7)}${cost}${r.report_item ? `  report #${r.report_item}` : ''}${r.note ? `  (${one(r.note)})` : ''}`;
    }).join('\n');
  }
  if (op === 'researchmixed') {
    const rs = (data?.reports ?? []) as { id: number; title: string; phrase: string; archived: boolean }[];
    if (!rs.length) return 'no report reads as mixing subjects';
    return `${rs.length} report${rs.length === 1 ? '' : 's'} may mix subjects (found by phrase; check each, then Research again per subject or archive):\n`
      + rs.map(r => `${String(r.id).padStart(6)}  ${one(r.title)}${r.archived ? '  (archived)' : ''}  — "${r.phrase}"`).join('\n');
  }
  if (op === 'recategorize' || op === 'recatstatus' || op === 'recatstop') {
    const why = data?.not_eligible && Object.keys(data.not_eligible).length
      ? `\nnot eligible: ${Object.entries(data.not_eligible as Record<string, number>).map(([k, n]) => `${n} ${k}`).join('; ')}` : '';
    if (!data?.run) return `nothing to categorize (${data?.scope ?? ''})${why}`;
    const usd = (n: unknown) => `${Number(n ?? 0).toFixed(4)} USD`;
    if (data.jobs) {
      const j = Object.entries(data.jobs as Record<string, number>).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${k} ${n}`).join(', ') || 'no jobs';
      return `run #${data.run} (${data.scope}): ${data.state}; ${plural(Number(data.items ?? 0), 'item')}, up to ${usd(data.cost_usd)}, spent ${usd(data.spent_usd)}; ${j}${data.note ? ` — ${data.note}` : ''}${why}`;
    }
    return data.state === 'confirmed'
      ? `run #${data.run}: ${plural(Number(data.items ?? 0), 'item')} (${data.scope}), up to ${usd(data.cost_usd)}: started — "mmx categories status ${data.run}"${why}`
      : `run #${data.run}: ${plural(Number(data.items ?? 0), 'item')} (${data.scope}), up to ${usd(data.cost_usd)}, ${data.reason} — run "mmx ${data.confirm}" to start${why}`;
  }
  if (op === 'categorysuggest') {
    const catParts = [
      Number(data.uncategorized) > 0 ? `${data.uncategorized} uncategorized` : '',
      Number(data.low) > 0 ? `${data.low} weakly categorized` : '',
    ].filter(Boolean);
    const sumParts = [
      Number(data.with_summary) > 0 ? `${data.with_summary} with an AI summary` : '',
      Number(data.not_summarized) > 0 ? `${data.not_summarized} not summarized yet` : '',
    ].filter(Boolean);
    const head = catParts.length
      ? `${catParts.join(', ')}${sumParts.length ? `; ${sumParts.join(', ')}` : ''}`
      : 'no uncategorized or weakly categorized items';
    const big = data.mode === 'expand' ? `\nover 30%: ${(data.over_share ?? []).join(', ') || 'none'}` : '';
    const scope = data.scope ? ` (${data.scope}: ${data.filtered} found)` : '';
    if (data.state === 'nothing') return `${head}${scope}: nothing to suggest from${big}`;
    if (data.state === 'can-suggest') return `${head}${scope}: ${data.selected} would be sent (AI title and first summary sentence only), ~${Number(data.cost_usd).toFixed(2)} USD — run again with go${big}`;
    return `${head}\n${proposalsText(data.proposals)}`;
  }
  if (op === 'categoryproposals') {
    if (data?.added || data?.renamed) return `added: ${(data.added ?? []).join(', ') || 'none'}; renamed: ${(data.renamed ?? []).join(', ') || 'none'}\nnext: ${data.next.items} uncategorized items, ~${Number(data.next.cost_usd).toFixed(4)} USD — run "mmx categories recategorize uncategorized"`;
    if (data?.split_offers) return `added: ${(data.added ?? []).join(', ')}` + data.split_offers.map((o: any) => `\nsplit offer: re-categorize ${o.items} items of ${o.recategorize.slice(9)}, ${o.cost_label} — run "mmx categories recategorize --category ${o.recategorize.slice(9)}"`).join('');
    return proposalsText(data);
  }
  if (op === 'agent') return formatAgents(data);
  if (op === 'golden') return formatGolden(data);
  if (op === 'ideas') return formatIdeas(data);
  if (op === 'idea') return formatIdea(data);
  if (op === 'rewrite') return formatRewrite(data);
  if (op === 'noindexpass') {
    const parts = [
      Number(data.requests) > 0 ? `requests ${data.requests}` : '',
      Number(data.ignore) > 0 ? `junk (ignore) ${data.ignore}` : '',
      Number(data.unclear ?? 0) > 0 ? `unclear to decide ${data.unclear} (~${Number(data.decide_usd ?? 0).toFixed(4)} USD)` : '',
      Number(data.chunks) > 0 ? `vector rows ${data.chunks}` : '',
      Number(data.summaries) > 0 ? `AI summaries ${data.summaries}` : '',
      Number(data.tags) > 0 ? `AI tag lists ${data.tags}` : '',
      Number(data.categories) > 0 ? `model categories ${data.categories}` : '',
    ].filter(Boolean);
    if (!parts.length) return data.applied ? 'noindex pass done: nothing to update' : 'noindex pass (dry run): nothing to update';
    const n = parts.join(', ');
    return data.applied ? `noindex pass done: ${n}` : `noindex pass (dry run): ${n}\nto apply: mmx admin noindex-pass --yes`;
  }
  if (op === 'noindex') return data.note ? `item ${data.id}: ${data.note} (${data.noindex})` : `item ${data.id} is out of the index: ${data.chunks_deleted} vector rows deleted`;
  if (op === 'index') {
    if (data.note) return `item ${data.id}: ${data.note}`;
    const e = data.enrich === 'queued' ? `enrich queued (~${Number(data.cost_usd).toFixed(4)} USD, within the daily limit)`
      : `no enrich (${data.reason}); found by its words`;
    return `item ${data.id} is back in the index; ${e}`;
  }
  if (op === 'repairpages') {
    if (!Number(data.items) && data.queued_now === undefined && !data.queued) return 'no pages stored with broken text';
    const by = Object.entries(data.by_source ?? {}).map(([k, n]) => `${n} ${k}`).join(', ');
    const head = `${plural(Number(data.items ?? 0), 'page')} stored with broken text${by ? ` (${by})` : ''}; summarizing the changed ones again: ${data.cost_label}`;
    return data.queued_now !== undefined ? `${head}\n${data.queued_now} fetched again now` : `${head}${data.queued ? `; ${data.queued} already queued` : ''}${data.items ? ' — run "mmx pages repair go"' : ''}`;
  }
  if (op === 'reindex') {
    const stalePart = Number(data.stale ?? 0) > 0 ? `${data.stale} with a stale keyword index` : 'all keyword indexes up to date';
    const head = `${plural(Number(data.items ?? 0), 'item')}, ${stalePart} (languages: ${(data.languages ?? []).join(', ') || 'none'}, and exact words; weights ${data.weights})`;
    return data.rebuilt !== undefined ? `${head}\n${plural(Number(data.rebuilt), 'item')} indexed again in ${(Number(data.ms) / 1000).toFixed(1)} s` : `${head} — run "mmx admin reindex --yes" to build it again for every item`;
  }
  if (op === 'digestbackfill') {
    if (!Number(data.items) && data.queued_now === undefined && !data.queued) return 'all summarized items have digest vectors';
    const head = `${plural(Number(data.items ?? 0), 'summarized item')} lack digest vectors (${data.vectors ?? data.items} to make, ${data.model}): up to ~${Number(data.cost_usd).toFixed(4)} USD`;
    return data.queued_now !== undefined ? `${head}\n${data.queued_now} queued now` : `${head}${data.queued ? `; ${data.queued} already queued` : ''}${data.items ? ' — run "mmx admin digest-backfill --yes"' : ''}`;
  }
  if (op === 'extractpass') {
    if (!Number(data.items) && data.queued_now === undefined && !data.queued) return 'no page documents to extract';
    const by = Object.entries(data.by_source ?? {}).map(([k, n]) => `${n} ${k}`).join(', ');
    const head = `${plural(Number(data.items ?? 0), 'page document')} to extract${by ? ` (${by})` : ''}: ${data.cost_label}`;
    return data.queued_now !== undefined ? `${head}\n${data.queued_now} queued for extraction now` : `${head}${data.queued ? `; ${data.queued} already queued` : ''}${data.items ? ' — run "mmx admin extract-pass --yes"' : ''}`;
  }
  if (op === 'enrichmissing') {
    if (!Number(data.items) && data.queued_now === undefined && !data.queued) return 'enrich-missing: no items eligible';
    const bySrc = Object.entries(data.by_source ?? {}).sort((a, b) => Number(b[1]) - Number(a[1])).map(([k, n]) => `${n} ${k}`).join(', ');
    const byRsn = Object.entries(data.by_reason ?? {}).sort((a, b) => Number(b[1]) - Number(a[1])).map(([k, n]) => `${n} ${k}`).join(', ');
    const head = `enrich-missing: ${plural(Number(data.items ?? 0), 'item')} eligible (${data.cost_label})${data.queued ? `, ${data.queued} already queued` : ''}`;
    const lines = [head];
    if (bySrc) lines.push(`by source: ${bySrc}`);
    if (byRsn) lines.push(`by reason: ${byRsn}`);
    if (data.queued_now !== undefined) lines.push(`${data.queued_now} queued now`);
    else if (data.items > 0 && data.apply) lines.push(`to apply: ${data.apply}`);
    return lines.join('\n');
  }
  if (op === 'source' && Number(data?.skipped_items ?? 0) > 0 && data?.enrich_missing_command) {
    return `${JSON.stringify(data, null, 2)}\n${plural(Number(data.skipped_items), 'item')} skipped while external models were off — run "${data.enrich_missing_command}"`;
  }
  if (op === 'renamecategory') return `${(data.from ?? []).join(', ')} → ${data.to}: ${plural(Number(data.items ?? 0), 'item')} changed${data.stopped_run ? `; run #${data.stopped_run} stopped` : ''}`;
  if (op === 'describecategory') return `${data.id}: ${data.description}`;
  if (op === 'resummarize') {
    if (data?.mode === 'sample') {
      if (!Array.isArray(data.samples) || !data.samples.length) return '(no stale items to sample)';
      return data.samples.map((s: any) => [
        `#${s.id} (${s.source}) ${one(s.title)}`,
        `  old (${s.old_instruction ?? 'none'}): ${one(s.old_summary) || '(empty)'}`,
        `  first sentence: ${one(s.new_first_sentence) || '(empty)'}`,
        `  new (${data.instruction}): ${one(s.new_summary) || '(empty)'}`,
      ].join('\n')).join('\n\n');
    }
    if (!data?.estimate) return `nothing stale (${data?.instruction ?? ''})`;
    return `estimate #${data.estimate}: ${data.items} stale items (up to ${Number(data.cost_usd).toFixed(4)} USD, ${data.instruction}) — run "mmx confirm estimate ${data.estimate} yes" to start`;
  }
  if (op === 'get') {
    const sum = data.extra?.enrich?.summarize;
    const typed = Boolean(data.extra?.title_by_person || data.extra?.link?.title);
    const title = (typed ? data.title : (sum?.title || data.title)) || '(no title)';
    const sumHead = sum?.title && String(sum.title).trim().toLowerCase() !== String(title).trim().toLowerCase() ? `${sum.title}\n` : '';
    const sumBlock = sum ? `\n${sumHead}${sum.summary}` : '';
    return [`#${data.id} ${data.kind} from ${displaySourceTitle(data.source, data.source_title)}${data.author ? ` by ${data.author}` : ''} — ${title}`, data.url ?? '',
      sumBlock, data.extra?.research ? `research: ${data.extra.research.state}` : '', '', data.body].filter(x => x !== '').join('\n');
  }
  if (op === 'original') return data.text ?? `(binary, ${data.size} bytes)`;
  if (op === 'add' || op === 'link') {
    const head = data.id != null
      ? `${data.status} item ${data.id}`
      : data.status === 'unchanged' || data.status === 'duplicate'
        ? 'already in memex; you may not see that item'
        : String(data.status);
    return `${head}${data.research ? ` · research ${data.research}` : ''}${data.held ? ' · held back by the secret scan' : ''}${data.reason ? ` (${data.reason})` : ''}`;
  }
  // M42: a deep run asks first
  if (op === 'research' && data?.research === 'waiting' && data.confirm) return `deep research of item ${data.id} waits: ${data.cost_label}; to start it: ${data.confirm}`;
  if (op === 'token' && data.token) return `token for ${data.id}: ${data.token}\n(shown once; memex keeps only its hash)`;
  if (op === 'settings') return `languages: ${(data.languages ?? ['en']).join(', ')}`;
  return JSON.stringify(data, null, 2);
}

/** One line per bus agent: its rights, groups, last seen and what it spent (D57). */
function grantLine(g: any): string {
  if (g.role === 'admin') return `${g.name}  admin (hand-made row, not a grant)`;
  const rights = [g.may_add && 'add', g.may_research && 'research'].filter(Boolean).join(', ') || (g.groups?.length ? 'read' : 'status only');
  const u = g.usage ?? {};
  const spentUsd = Number(u.query_usd ?? 0) + Number(u.items_usd ?? 0);
  const counts = [
    Number(u.queries ?? 0) > 0 ? plural(Number(u.queries), 'query', 'queries') : '',
    Number(u.items_added ?? 0) > 0 ? `${plural(Number(u.items_added), 'item')} added` : '',
  ].filter(Boolean);
  const usagePart = spentUsd > 0 || counts.length
    ? `  spent: ${spentUsd.toFixed(4)} USD${counts.length ? ` (${counts.join(', ')})` : ''}`
    : '  unused';
  return `${g.name}  ${rights}${g.groups?.length ? `  groups: ${g.groups.join(', ')}` : ''}  seen: ${g.last_seen ?? 'never'}${usagePart}`;
}

const LENGTH_WORDS: Record<string, string> = { 'very-short': 'very short', shorter: 'shorter', same: 'same size', elaborate: 'elaborate' };

/** M38: the estimate (and what to run next, and how the last try ended), the job going, the rewrite made, or the original back. */
function formatRewrite(d: any): string {
  if (d?.original !== undefined) return `the rewrite is removed; item ${d.original} is back`;
  if (d?.rewrite_id !== undefined) return `rewrite: item ${d.rewrite_id} (the original is archived; undo: mmx rewrite ${d.rewrite_id} --undo)`;
  if (d?.job !== undefined && d?.chars === undefined) return `rewrite going: job ${d.job} (${d.state}) — run "mmx rewrite ${d.id}" to see how it goes`;
  const lang = d.translated && d.source_lang ? `${d.lang}, translated from ${d.source_lang}` : d.lang;
  const head = `item ${d.id}: ${d.chars} characters, ${d.chunks} ${d.chunks === 1 ? 'part' : 'parts'}, into ${lang}, ${LENGTH_WORDS[d.length] ?? d.length}: ${d.cost_label}`;
  if (d.pending) return `${head}\na rewrite is going: job ${d.pending.job} (${d.pending.state})`;
  const last = d.last ? `\nthe last try (job ${d.last.job}) ${d.last.state === 'skipped' ? 'was skipped' : 'failed'}: ${d.last.reason}` : '';
  if (!d.eligible) return `${head}${last}\nno rewrite: ${d.reason}${d.rewrite && !d.stale ? ` (undo: mmx rewrite ${d.rewrite} --undo)` : ''}`;
  const cur = d.rewrite === undefined ? '' : d.stale ? `\nits rewrite (item ${d.rewrite}) is stale: --go makes it again from the original`
    : `\nits rewrite (item ${d.rewrite}) is the text: --go rewrites it again; --undo returns to the original`;
  return `${head}${last}${cur}\nrun the same command with --go to rewrite it`;
}

function formatAgents(data: any): string {
  if (Array.isArray(data)) return data.length ? data.map(grantLine).join('\n') : 'no bus agent has a grant';
  if (data.revoked) return `grant of ${data.revoked} revoked`;
  if (Array.isArray(data.agents)) {
    const lines = data.agents.map((x: any) => {
      const ev = x.evidence ?? {};
      const what = x.grant ? ` → grant${x.grant.groups?.length ? ` group:${x.grant.groups.join(',')}` : ''}${x.grant.add ? ' --add' : ''}` : '';
      const evParts = [
        Number(ev.adds ?? 0) > 0 ? `adds ${ev.adds}` : '',
        Number(ev.research ?? 0) > 0 ? `research ${ev.research}` : '',
        Number(ev.refused ?? 0) > 0 ? `refused ${ev.refused}` : '',
        ev.last_seen ? `last ${ev.last_seen}` : '',
      ].filter(Boolean);
      return `${x.name}: ${x.state}${what}${evParts.length ? `  (${evParts.join(', ')})` : ''}${x.note ? `  ${x.note}` : ''}`;
    });
    const tail = data.go ? `\n${plural(Number(data.created ?? 0), 'grant')} made` : (data.agents.some((x: any) => x.state === 'proposed') ? '\nrun "mmx agent migrate go" to make the proposed grants' : '');
    return (lines.join('\n') || 'no bus agent used memex') + tail;
  }
  return grantLine(data);
}

function fmtAddedDates(first: string | null | undefined, last: string | null | undefined): string {
  const d1 = first ? String(first).slice(0, 10) : null;
  const d2 = last ? String(last).slice(0, 10) : null;
  if (!d1 && !d2) return '';
  if (d1 && d2 && d1 !== d2) return `, added ${d1}..${d2}`;
  return `, added ${d1 ?? d2}`;
}

function formatIdeas(data: any): string {
  const list = Array.isArray(data?.ideas) ? data.ideas : [];
  if (!list.length) return data?.any_ideas ? '(no IDEAs in this period)' : '(no IDEAs yet)';
  const lines = list.map((x: any) => {
    const count = Number(x.count ?? 0);
    const dates = fmtAddedDates(x.first_added, x.last_added);
    const parent = x.parent?.name ? ` [in ${x.parent.name}]` : '';
    const meaning = x.meaning ? ` — ${one(x.meaning)}` : '';
    return `#${x.id}  ${x.name}${parent}  (${plural(count, 'item')}${dates})${meaning}`;
  });
  if (typeof data?.total === 'number' && data.total > list.length) {
    lines.push(`${list.length} of ${data.total}; --limit for more`);
  }
  return lines.join('\n');
}

function formatIdeaRun(data: any): string {
  if (data.state === 'busy') return String(data.note || 'Another idea run is in progress.');
  const spent = Number(data.spent_usd ?? 0).toFixed(4);
  const joinNote = data.join_call
    ? ` · join ${data.join_call.input_chars}→${data.join_call.output_chars} chars (${Number(data.join_call.seconds).toFixed(1)}s)`
    : '';
  if (data.state === 'nothing') {
    const ne = Object.entries(data.not_eligible ?? {}).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${n} ${k}`).join(', ');
    return `no eligible documents${ne ? ` (left out: ${ne})` : ''}`;
  }
  if (data.state === 'too-many') {
    return String(data.reason || `${plural(Number(data.items ?? 0), 'eligible document')} exceeds the limit of ${data.max_items} — nothing started`);
  }
  if (data.state === 'waiting') {
    const res = data.resumes ? ' (resumes)' : '';
    const sp = Number(data.spent_usd ?? 0) > 0 ? `, ${spent} USD spent so far` : '';
    return `run #${data.run}${res}: ${plural(Number(data.items ?? 0), 'document')} (${plural(Number(data.calls ?? 0), 'call')}), ${data.cost_label}${sp} — run "mmx ideas suggest go ${data.run}"`;
  }
  if (data.state === 'confirmed') {
    const t = data.documents?.topics ?? { done: 0, open: 0, failed: 0 };
    const c = data.documents?.checking ?? { done: 0, open: 0, failed: 0 };
    const phase = data.phase ?? 'starting';
    return `run #${data.run}: running (${phase}) · topics ${t.done}/${t.done + t.open}${t.failed ? ` (${t.failed} failed)` : ''} · checking ${c.done}/${c.done + c.open}${c.failed ? ` (${c.failed} failed)` : ''} · spent ${spent} USD / ${data.cost_label}${joinNote}`;
  }
  if (data.state === 'stopped' || data.state === 'capped') {
    return `run #${data.run}: ${data.state}${data.phase ? ` at ${data.phase}` : ''} · spent ${spent} USD — run "mmx ideas suggest" to resume`;
  }
  if (data.state === 'done') {
    const sug = Number(data.suggested ?? 0);
    const added = Number(data.added_to_final ?? 0);
    const failed = Number(data.documents?.topics?.failed ?? 0) + Number(data.documents?.checking?.failed ?? 0);
    const sugPart = sug > 0 ? plural(sug, 'suggested idea') : 'no new ideas suggested';
    return `run #${data.run}: done · ${sugPart}${added > 0 ? ` · ${plural(added, 'suggested document')} for existing ideas` : ''}${failed > 0 ? ` · ${failed} failed` : ''} · spent ${spent} USD${joinNote}`;
  }
  if (data.state === 'failed') {
    return `run #${data.run}: failed${data.phase ? ` at ${data.phase}` : ''}${data.error ? ` (${data.error})` : ''} · spent ${spent} USD`;
  }
  return JSON.stringify(data, null, 2);
}

function formatIdea(data: any): string {
  if (typeof data?.state === 'string' && ('run' in data)) return formatIdeaRun(data);
  if (data?.idea && data.documents_with_name !== undefined) {
    const dwn = Number(data.documents_with_name);
    const sug = Number(data.suggested ?? 0);
    const matchNote = dwn === 0 ? 'no documents contain this name' : `${plural(dwn, 'document')} ${dwn === 1 ? 'contains' : 'contain'} this name`;
    const sugNote = sug > 0 ? ` · ${plural(sug, 'suggested document')}` : '';
    return `IDEA #${data.idea.id} "${data.idea.name}" · ${matchNote}${sugNote}`;
  }
  if (data?.idea && Array.isArray(data.documents)) {
    const x = data.idea;
    const head = `#${x.id}  ${x.name}${x.meaning ? ` — ${one(x.meaning)}` : ''} (${plural(Number(x.count ?? 0), 'item')}${fmtAddedDates(x.first_added, x.last_added)})`;
    if (!data.documents.length) return head;
    const docs = data.documents.map((d: any) => {
      const title = d.title ? one(d.title) : '(held item)';
      const quote = d.quote ? `\n        "${one(d.quote).slice(0, 180)}"` : d.quote_changed ? '\n        (quote no longer in item text)' : '';
      return `  #${d.item}  ${d.kind}  ${title}${quote}`;
    }).join('\n');
    return `${head}\n${docs}`;
  }
  return JSON.stringify(data, null, 2);
}

/** M47 tune: golden search --explain, one line per query, the moved ones with why (item ids and positions only). */
export function explainText(d: any): string {
  if (d.go === false) return `golden search --explain: ${d.calls} queries, ${d.cost_label}; add --go to run`;
  const half = (w: any) => w ? `kw ${w.kw ? `${w.kw.rank} (ts ${Number(w.kw.ts_rank).toFixed(3)}${w.kw.share !== undefined ? `, ${w.kw.share} of words` : ''})` : '-'} vec ${w.vec ? `${w.vec.rank} (${Number(w.vec.distance).toFixed(3)})` : '-'} rrf ${(w.rrf_kw + w.rrf_vec).toFixed(4)}${w.signals ? ` ${w.signals > 0 ? '+' : ''}${w.signals}` : ''}` : 'not in the top 10';
  const rank = (r: number | null) => r ?? '>10';
  const lines = [`explain ${d.set}: keyword ${d.old} -> ${d.new} (digest weight ${d.digest_weight}); MRR ${d.mrr?.old ?? 'n/a'} -> ${d.mrr?.new ?? 'n/a'}${d.stop ? ` (stopped: ${d.stop})` : ''}`];
  for (const r of d.rows ?? []) {
    lines.push(`  query ${r.position}: rank ${rank(r.old_rank)} -> ${rank(r.new_rank)}; keyword hits ${r.kw_hits[0]} -> ${r.kw_hits[1]}`);
    if (!r.expected) continue;
    lines.push(`    expected, old: ${half(r.expected.old)}`);
    lines.push(`    expected, new: ${half(r.expected.new)}`);
    for (const x of r.above ?? []) lines.push(`    above it: item ${x.id} (was ${rank(x.old_rank)}): ${half(x.why)}`);
  }
  return lines.join('\n');
}

/** M50: an item chat's answer, estimate, refusal or thread as text. */
export function chatText(d: any): string {
  if (d?.refused) {
    if (d.message) {
      const m = String(d.message);
      return m.startsWith('⚠') ? m : `⚠ ${m}`;
    }
    const raw = String(d.refused);
    const reason = raw.replace(/_/g, ' ');
    const hint = raw.includes('external_models') ? '; enable external models on the source' : '';
    return `⚠ refused: ${reason}${hint}`;
  }
  const one = (t: any) => `[${t.id}] ${t.role === 'user' ? 'you' : 'memex'}${t.action ? ` (${t.action})` : ''}${t.cost_usd ? ` ${t.cost_usd} USD` : ''}:\n${t.text}`
    + (Array.isArray(t.items) && t.items.length ? '\n' + t.items.map((x: any) => `  ${String(x.id).padStart(6)}  ${x.title}`).join('\n') : '');
  const turns = Array.isArray(d?.turns) ? d.turns : d?.turn ? [d.user_turn, d.turn].filter(Boolean) : [];
  return turns.length ? turns.map(one).join('\n\n') : '(no chat on this item)';
}
