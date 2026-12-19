// Bus surface: a message to #memex is a command, as text ("search green tea") or as JSON
// ({"op":"search","q":"green tea"}). Both become one API operation (Bus.md).

export interface Command { op: string; args: Record<string, unknown> }

export const HELP = `memex: your knowledge base. Send one command as text, or JSON {"method": ..., ...}.
  add <text>                 keep a note; a note starting with "research:" asks for research
  link <url> [note]          keep a web page (fetched once)
  research <id|url|topic>    research an item, a link or a topic (paid, within the daily limit)
  research --deep <…>        a deep run (more sources, stronger models); asks first with its estimate
  search [--all] <words>     search everything you may see (--all includes downvoted & archived)
  recent [n] | important [n] the newest or most important items
  get <id> | original <id> | similar <id> | related <id> | runs <id>
  chat <id> [question]       your chat about one item: the question asks the model; bare = the thread
  mark <id> read|unread|star|unstar
  vote <id> up|down|none     thumbs up or down on the document; none takes it back
  settings [languages [<code>,<code>,...]]  view or set your language preferences
  status                    counts, jobs, today's spend
Admin: research mixed (reports that may mix subjects, listed only), trace <id>, route <id> <content|research-suggested|unclear|ignore>, archive <id>, unarchive <id>, purge <id>,
  folder junk|unclear|proposals (also: junk, unclear, proposals),
  usage, sources, source <add|test|pause|resume|set|sync|reset|remove> <name> [connector],
  suggestions, held, confirm estimate <id> yes|no, confirm job <id> retry|drop,
  confirm item <id> release|purge|dismiss|retry, confirm suggestion <id>, runs,
  limit <usd>, backup [check],
  token issue <name> <role> [label], token revoke <id>, principals, scope <name> private|no-private|research|no-research, audit,
  golden history [items|search] (a golden run starts from the mmx command: mmx golden items|search <file> [--go]),
  idea <name>, ideas,
  rewrite <id> [go|undo] (clean Markdown as a new item, the original archived; the owner or an admin; without go: the estimate),
  noindex <id> (out of search, the feed and AI enrichment; its vectors go), index <id> (back in; its enrich is queued, within the daily limit),
  admin noindex-pass [yes] (once: stored requests and junk out of the index; without yes the counts only),
  admin digest-backfill [yes] (once: a digest vector for every summarized item; without yes the count and cost only),
  admin reindex [yes] (the keyword index built again for every item; without yes the counts only),
  admin ref-cleanup [yes] (once: backfill research_references from stored reports and delete old reference pages),
  admin enrich-missing [yes] (queue enrich for eligible items missing summary or body vectors),
  admin tag-cleanup [--source s] [--undo] [--yes] (strip junk tags and re-digest; --undo restores; without --yes the counts only),
  agents, agent grant '<#agent>' [group:<g>[,<g>…]] [--add] [--research], agent revoke '<#agent>', agent migrate [go]
  (a bus agent may do nothing without a grant: groups to read, --add to add notes and links, --research to start research)`;

const idOps = new Set(['get', 'original', 'similar', 'related', 'trace', 'archive', 'unarchive', 'purge']);
const plain = new Set(['help', 'status', 'usage', 'sources', 'suggestions', 'held', 'principals', 'audit']);

/** agent grant|revoke|migrate (D57): words, quotes around the name allowed, flags --add and --research. */
function agentCommand(parts: string[]): Command {
  const usage = "usage: agent grant '<#agent>' [group:<g>[,<g>…]] [--add] [--research] | agent revoke '<#agent>' | agent migrate [go]";
  const [action, ...rest] = parts;
  if (action === 'migrate') {
    if (rest.length > 1 || (rest[0] && rest[0] !== 'go')) throw new Error(usage);
    return { op: 'agent', args: { action: 'migrate', ...(rest[0] === 'go' ? { go: true } : {}) } };
  }
  if (action !== 'grant' && action !== 'revoke') throw new Error(usage);
  const name = (rest.shift() ?? '').replace(/^['"]|['"]$/g, '');
  if (!name.startsWith('#')) throw new Error(usage);
  if (action === 'revoke') { if (rest.length) throw new Error(usage); return { op: 'agent', args: { action, name } }; }
  const args: Record<string, unknown> = { action, name, groups: [] as string[] };
  for (const w of rest) {
    if (w === '--add') args.add = true;
    else if (w === '--research') args.research = true;
    else if (w.startsWith('group:') && w.length > 6) (args.groups as string[]).push(...w.slice(6).split(',').filter(Boolean));
    else throw new Error(usage);
  }
  return { op: 'agent', args };
}

/**
 * M43: how to research one word: "research <word>", or for a word that reads as a command, the word in quotes (it
 * works from a shell and on the bus). Not the marker note "research: <word>": from a caller without the research
 * right that note becomes a suggestion (ingest.ts:ingest), the way item 479 ("research list") did.
 */
export function researchWordHint(w: string): string {
  return RESEARCH_NOT_TOPICS.has(w.toLowerCase()) ? `research '"${w}"'` : `r ${w}`;
}

/** M43: one word after "research" that reads as a command someone expected (item 479, "research list"), not a topic. */
const RESEARCH_NOT_TOPICS = new Set(['list', 'ls', 'runs', 'status', 'show', 'help', 'stop', 'cancel', 'dismiss', 'retry', 'history', 'queue']);
/** Of those, the words that list research runs: "research list" runs the list (item 479). */
const RESEARCH_LIST_WORDS = new Set(['list', 'ls', 'runs', 'status', 'history', 'queue']);

/** Parse a message body; returns null for an empty body (help). Throws with a short reason. */
export function parseCommand(body: string): Command {
  const text = body.trim();
  if (!text) return { op: 'help', args: {} };
  if (text.startsWith('{')) {
    let j: any;
    try { j = JSON.parse(text); } catch { throw new Error('body starts with { but is not JSON'); }
    // Agent Bus convention: {"method": ..., args}; "op" is accepted too
    const op = typeof j?.method === 'string' ? j.method : j?.op;
    if (typeof op !== 'string') throw new Error('JSON command needs "method"');
    const { method: _m, op: _o, ...args } = j;
    return { op, args };
  }
  const word = text.split(/\s+/, 1)[0];
  const cmd = word.toLowerCase();
  const rest = text.slice(word.length).trim();
  const parts = rest ? rest.split(/\s+/) : [];
  const need = (n: number, usage: string) => { if (parts.length < n) throw new Error(`usage: ${usage}`); };

  if (plain.has(cmd)) return { op: cmd, args: cmd === 'audit' && parts[0] ? { limit: Number(parts[0]) } : {} };
  if (idOps.has(cmd)) { need(1, `${cmd} <id>`); return { op: cmd, args: { id: Number(parts[0]) } }; }
  switch (cmd) {
    case 'add': if (!rest) throw new Error('usage: add <text>'); return { op: 'add', args: { text: rest } };
    case 'chat': {   // M50: a question about one item, or its thread
      need(1, 'chat <id> [question]');
      const q = rest.slice(parts[0].length).trim();
      return q ? { op: 'chatitem', args: { id: Number(parts[0]), text: q } } : { op: 'chathistory', args: { id: Number(parts[0]) } };
    }
    case 'link': need(1, 'link <url> [note]'); return { op: 'link', args: { url: parts[0], ...(parts.length > 1 ? { note: rest.slice(parts[0].length).trim() } : {}) } };
    case 'research': {
      // M42: "research --deep <…>" or "research deep: <…>" asks for a deep run ("research deep learning" is a topic)
      const deepWord = /^deep\s*:\s*/i.test(rest);
      const deep = deepWord || parts.includes('--deep');
      const ps = deepWord ? rest.replace(/^deep\s*:\s*/i, '').split(/\s+/).filter(Boolean) : parts.filter(p => p !== '--deep');
      let r = ps.join(' ').trim();
      const d = deep ? { deep: true } : {};
      if (!r) throw new Error('usage: research [--deep] <id|url|topic>');
      // M53: reports that may mix subjects, listed for the owner to split or archive ("research \"mixed\"" researches the word)
      if (ps.length === 1 && !deep && r.toLowerCase() === 'mixed') return { op: 'researchmixed', args: {} };
      // M43 (item 479): "research list" was meant as a command, not a topic; the word in quotes is researched
      if (ps.length === 1 && !deep && RESEARCH_LIST_WORDS.has(r.toLowerCase())) return { op: 'research-runs', args: {} };
      if (ps.length === 1 && !deep && r.toLowerCase() === 'help') return { op: 'help', args: {} };
      if (ps.length === 1 && RESEARCH_NOT_TOPICS.has(r.toLowerCase())) {
        const w = r.toLowerCase();
        const how = w === 'show' ? 'show <id>' : w === 'retry' ? 'confirm item <id> retry' : 'confirm item <id> dismiss';
        throw new Error(`research ${r} needs an item: ${how} (research runs: research list); to research the word itself: ${researchWordHint(r)}`);
      }
      // the word in quotes, also '"list"' as a shell passes the hint through to the bus
      for (let i = 0; i < 2 && /^(["'«“]).+(["'»”])$/u.test(r); i++) r = r.slice(1, -1).trim();
      if (/^\d+$/.test(r)) return { op: 'research', args: { id: Number(r), ...d } };
      if (/^https?:\/\/\S+$/i.test(ps[0])) return { op: 'research', args: { url: ps[0], ...(ps.length > 1 ? { note: r.slice(ps[0].length).trim() } : {}), ...d } };
      return { op: 'add', args: { text: r, research: true, ...d } };
    }
    case 'runs': {
      if (parts[0] && /^\d+$/.test(parts[0])) return { op: 'runs', args: { id: Number(parts[0]) } };
      return { op: 'research-runs', args: { ...(parts[0] ? { limit: Number(parts[0]) } : {}) } };
    }
    case 'search': {
      const all = parts.includes('--all');
      const q = parts.filter(p => p !== '--all').join(' ').trim();
      if (!q) throw new Error('usage: search [--all] <words>');
      return { op: 'search', args: { q, ...(all ? { all: true } : {}) } };
    }
    case 'recent': case 'feed': case 'list': case 'ls': return { op: 'feed', args: { order: 'newest', ...(parts[0] ? { limit: Number(parts[0]) } : {}) } };
    case 'important': return { op: 'feed', args: { order: 'important', ...(parts[0] ? { limit: Number(parts[0]) } : {}) } };
    case 'mark': {
      need(2, 'mark <id> read|unread|star|unstar');
      const m: Record<string, Record<string, boolean>> = { read: { read: true }, unread: { read: false }, star: { starred: true }, unstar: { starred: false } };
      if (!m[parts[1]]) throw new Error('usage: mark <id> read|unread|star|unstar');
      return { op: 'mark', args: { id: Number(parts[0]), ...m[parts[1]] } };
    }
    case 'vote': {
      need(2, 'vote <id> up|down|none');
      if (!['up', 'down', 'none'].includes(parts[1])) throw new Error('usage: vote <id> up|down|none');
      return { op: 'vote', args: { id: Number(parts[0]), value: parts[1] } };
    }
    case 'folder': need(1, 'folder junk|unclear|proposals'); return { op: 'folder', args: { name: parts[0], ...(parts[1] ? { limit: Number(parts[1]) } : {}) } };
    case 'junk': case 'unclear': case 'proposals': return { op: 'folder', args: { name: cmd, ...(parts[0] ? { limit: Number(parts[0]) } : {}) } };
    case 'route': need(2, 'route <id> <route>'); return { op: 'route', args: { id: Number(parts[0]), route: parts[1] } };
    case 'source': {
      need(2, 'source <action> <name> [connector]');
      if (parts[0] === 'set' && parts[2] === 'title') {
        return { op: 'source', args: { action: 'set', name: parts[1], title: parts.slice(3).join(' ') } };
      }
      if (parts[0] === 'remove') {
        const confirm = parts.slice(2).some(x => x === 'confirm' || x === '--confirm' || x === 'yes');
        return { op: 'source', args: { action: 'remove', name: parts[1], ...(confirm ? { confirm: true } : {}) } };
      }
      return { op: 'source', args: { action: parts[0], name: parts[1], ...(parts[2] ? { connector: parts[2] } : {}) } };
    }
    case 'confirm': {
      need(2, 'confirm estimate|job|item|suggestion <id> [answer]');
      const [what, id, answer] = parts;
      if (what === 'estimate') { if (answer !== 'yes' && answer !== 'no') throw new Error('usage: confirm estimate <id> yes|no'); return { op: 'confirm', args: { estimate: Number(id), yes: answer === 'yes' } }; }
      if (what === 'job') return { op: 'confirm', args: { job: Number(id), action: answer } };
      if (what === 'item') return { op: 'confirm', args: { item: Number(id), action: answer } };
      if (what === 'suggestion') return { op: 'confirm', args: { suggestion: Number(id) } };
      throw new Error('usage: confirm estimate|job|item|suggestion <id> [answer]');
    }
    case 'limit': need(1, 'limit <usd>'); return { op: 'limit', args: { usd: Number(parts[0]) } };
    case 'backup': return { op: 'backup', args: parts[0] === 'check' ? { check: true } : {} };
    case 'ideas': {
      if (parts[0] === 'suggest') {
        const sub = parts[1];
        if (!sub) return { op: 'idea', args: { action: 'suggest' } };
        if (sub === 'go') {
          const run = Number(parts[2]);
          if (parts.length !== 3 || !Number.isInteger(run) || run <= 0) throw new Error('usage: ideas suggest go <run>');
          return { op: 'idea', args: { action: 'suggest-go', run } };
        }
        if (sub === 'status') {
          if (parts.length > 3) throw new Error('usage: ideas suggest status [<run>]');
          if (parts.length === 3) {
            const run = Number(parts[2]);
            if (!Number.isInteger(run) || run <= 0) throw new Error('usage: ideas suggest status [<run>]');
            return { op: 'idea', args: { action: 'suggest-status', run } };
          }
          return { op: 'idea', args: { action: 'suggest-status' } };
        }
        if (sub === 'stop') {
          const run = Number(parts[2]);
          if (parts.length !== 3 || !Number.isInteger(run) || run <= 0) throw new Error('usage: ideas suggest stop <run>');
          return { op: 'idea', args: { action: 'suggest-stop', run } };
        }
        throw new Error('usage: ideas suggest [go <run> | status [<run>] | stop <run>]');
      }
      return { op: 'ideas', args: {} };
    }
    case 'idea': {
      if (!rest) throw new Error('usage: idea "<name>" [--item <id>] [--quote <text>] [--meaning <text>]');
      return { op: 'idea', args: { action: 'create', name: rest } };
    }
    case 'golden': {
      // the golden sets (H49): a run reads its set from a file, so only the memex command (which reads it) starts one
      const usage = 'usage: golden items|search <file> [--go] | golden history [items|search]';
      if (parts[0] === 'history') {
        if (parts.length > 2 || (parts[1] && parts[1] !== 'items' && parts[1] !== 'search')) throw new Error(usage);
        return { op: 'golden', args: { action: 'history', ...(parts[1] ? { kind: parts[1] } : {}) } };
      }
      if ((parts[0] !== 'items' && parts[0] !== 'search') || parts.length !== 2) throw new Error(usage);
      return { op: 'golden', args: { action: 'run', kind: parts[0], file: parts[1] } };
    }
    case 'noindex': case 'index': {
      if (parts.length !== 1 || !/^\d+$/.test(parts[0])) throw new Error(`usage: ${cmd} <id>`);
      return { op: cmd, args: { id: Number(parts[0]) } };
    }
    case 'rewrite': {
      // M38: estimate first; go runs it, undo brings the original back (length, lang and how: JSON or the mmx flags)
      const usage = 'usage: rewrite <id> [go|undo]';
      if (!/^\d+$/.test(parts[0] ?? '') || parts.length > 2 || (parts[1] && !['go', 'undo', 'estimate'].includes(parts[1]))) throw new Error(usage);
      return { op: 'rewrite', args: { id: Number(parts[0]), action: parts[1] ?? 'estimate' } };
    }
    case 'pages': {
      const usage = 'usage: pages repair [go] [--item <id>]';
      if (parts[0] !== 'repair') throw new Error(usage);
      const rest = parts.slice(1), args: Record<string, unknown> = {};
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === 'go') args.go = true;
        else if (rest[i] === '--item' && /^\d+$/.test(rest[i + 1] ?? '')) args.item = Number(rest[++i]);
        else throw new Error(usage);
      }
      return { op: 'repairpages', args };
    }
    case 'admin': {
      // one-time passes, a dry run (the counts) unless yes: M43 noindex-pass, M46 extract-pass, M42 ref-cleanup, M44 digest-backfill
      const usage = 'usage: admin noindex-pass [yes] | admin extract-pass [--yes] | admin ref-cleanup [--yes] | admin digest-backfill [--yes] | admin reindex [--yes] | admin enrich-missing [--source s] [--yes] | admin tag-cleanup [--source s] [--undo] [--yes]';
      if (parts[0] === 'tag-cleanup') {
        const aa: Record<string, unknown> = {};
        for (let i = 1; i < parts.length; i++) {
          if (parts[i] === '--source' && parts[i + 1]) { aa.source = parts[++i]; continue; }
          if (parts[i] === '--yes' || parts[i] === 'yes') { aa.yes = true; continue; }
          if (parts[i] === '--undo') { aa.undo = true; continue; }
          throw new Error(usage);
        }
        return { op: 'tagcleanup', args: aa };
      }
      if (parts[0] === 'enrich-missing') {
        if (parts.length > 2 || (parts[1] && parts[1] !== 'yes' && parts[1] !== '--yes')) throw new Error(usage);
        return { op: 'enrichmissing', args: parts[1] ? { yes: true } : {} };
      }
      if (parts[0] === 'reindex') {
        if (parts.length > 2 || (parts[1] && parts[1] !== 'yes' && parts[1] !== '--yes')) throw new Error(usage);
        return { op: 'reindex', args: parts[1] ? { yes: true } : {} };
      }
      if (parts[0] === 'digest-backfill') {
        if (parts.length > 2 || (parts[1] && parts[1] !== 'yes' && parts[1] !== '--yes')) throw new Error(usage);
        return { op: 'digestbackfill', args: parts[1] ? { yes: true } : {} };
      }
      if (parts[0] === 'noindex-pass') {
        if (parts.length > 2 || (parts[1] && !['yes', '--yes', '--dry-run', 'dry-run'].includes(parts[1]))) throw new Error(usage);
        return { op: 'noindexpass', args: parts[1] === 'yes' || parts[1] === '--yes' ? { yes: true } : {} };
      }
      if (parts[0] === 'ref-cleanup') {
        if (parts.length > 2 || (parts[1] && !['yes', '--yes', '--dry-run', 'dry-run'].includes(parts[1]))) throw new Error(usage);
        return { op: 'refcleanup', args: parts[1] === 'yes' || parts[1] === '--yes' ? { yes: true } : {} };
      }
      if (parts[0] !== 'extract-pass') throw new Error(usage);
      const rest = parts.slice(1);
      if (rest.some(w => w !== '--yes' && w !== 'yes')) throw new Error(usage);
      return { op: 'extractpass', args: rest.length ? { yes: true } : {} };
    }
    case 'categories': {
      // M31: categorize again, its status and stop; renames and merges
      const sub = parts[0];
      if (!sub) return { op: 'categories', args: {} };
      if (sub === 'recategorize') {
        const sc = parts[1] ?? 'all';
        if (!['all', 'uncategorized', 'low'].includes(sc)) throw new Error('usage: categories recategorize [all|uncategorized|low]');
        return { op: 'recategorize', args: { scope: sc } };
      }
      if (sub === 'suggest') {
        const words = parts.slice(1);
        if (words.some(w => w !== 'go' && w !== 'expand')) throw new Error('usage: categories suggest [expand] [go]');
        return { op: 'categorysuggest', args: { ...(words.includes('go') ? { go: true } : {}), ...(words.includes('expand') ? { mode: 'expand' } : {}) } };
      }
      if (sub === 'proposals') return { op: 'categoryproposals', args: {} };
      if (sub === 'accept' || sub === 'reject') { need(2, `categories ${sub} <id> [new-name]`); return { op: 'categoryproposals', args: { action: sub, id: parts[1], ...(sub === 'accept' && parts[2] ? { name: parts[2] } : {}) } }; }
      if (sub === 'apply') return { op: 'categoryproposals', args: { action: 'apply' } };
      if (sub === 'status') return { op: 'recatstatus', args: parts[1] ? { run: Number(parts[1]) } : {} };
      if (sub === 'stop') { need(2, 'categories stop <run>'); return { op: 'recatstop', args: { run: Number(parts[1]) } }; }
      if (sub === 'rename' || sub === 'merge') { need(3, 'categories rename <from>[,<from>…] <to>'); return { op: 'renamecategory', args: { from: parts[1].split(','), to: parts[2] } }; }
      if (sub === 'describe') { need(3, 'categories describe <id> <text>'); return { op: 'describecategory', args: { id: parts[1], description: parts.slice(2).join(' ') } }; }
      throw new Error('usage: categories [suggest [go] | proposals | accept <id> [name] | reject <id> | apply | recategorize [all|uncategorized|low] | status [run] | stop <run> | rename <from>[,<from>…] <to> | describe <id> <text>]');
    }
    case 'resummarize': {
      if (parts[0] === 'sample') {
        if (parts[1] === undefined) return { op: 'resummarize', args: { sample: 20 } };
        const n = Number(parts[1]);
        return { op: 'resummarize', args: { sample: Number.isFinite(n) ? n : parts[1] } };
      }
      return { op: 'resummarize', args: { stale: true } };
    }
    case 'token': {
      if (parts[0] === 'issue') { need(3, 'token issue <name> <role> [label]'); return { op: 'token', args: { action: 'issue', name: parts[1], role: parts[2], label: parts.slice(3).join(' ') } }; }
      if (parts[0] === 'revoke') { need(2, 'token revoke <id>'); return { op: 'token', args: { action: 'revoke', id: parts[1] } }; }
      throw new Error('usage: token issue <name> <role> [label] | token revoke <id>');
    }
    case 'agents': if (parts.length) throw new Error('usage: agents'); return { op: 'agent', args: { action: 'list' } };
    case 'agent': return agentCommand(parts);
    case 'scope': {
      need(2, 'scope <name> private|no-private|research|no-research');
      const m: Record<string, Record<string, boolean>> = { private: { sees_private: true }, 'no-private': { sees_private: false }, research: { may_research: true }, 'no-research': { may_research: false } };
      if (!m[parts[1]]) throw new Error('usage: scope <name> private|no-private|research|no-research');
      return { op: 'scope', args: { name: parts[0], ...m[parts[1]] } };
    }
    case 'settings': {
      if (!parts[0] || parts[0] === 'languages') {
        const action = 'languages';
        if (parts.length <= 1) return { op: 'settings', args: { action } };
        const codes = parts[1].split(',').map(c => c.trim()).filter(Boolean);
        return { op: 'settings', args: { action, set: codes } };
      }
      throw new Error('usage: settings [languages [<code>,<code>,...]]');
    }
  }
  throw new Error(`unknown command "${word.slice(0, 40)}"; send help`);
}
