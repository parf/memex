// Settings, read once at start (Core.md: "one settings model, read once").
// Names come from the bus (AGENT_BUS_NAME), never from the repository.
import { parseName, realmOf } from '../bus/names.js';

import { DEFAULT_DEPTHS, DEFAULT_DEEP_CONFIRM_ABOVE_USD, type DepthSettings } from '../research/rules.js';

export type InstanceRole = 'core' | 'triage' | 'enrich' | 'research' | 'web';

export interface Settings {
  name: string;            // this process's bus name, e.g. #memex@example or bare #memex (M27)
  realm: string;           // the part after @ in `name`, '' for a bare name: the spelling of the names below
  localRealm: string;      // the local realm for comparing names (bus/names.ts); from `name`, or from the daemon at start for a bare name
  role: InstanceRole;
  owner: string;           // the user who owns this installation's items (one user in the MVP, H8)
  core: string;            // #memex@<realm>
  triage: string;          // #memex/triage@<realm>
  research: string;        // #memex/research@<realm>
  enrich: string;          // #memex/enrich@<realm>
  web: string;             // #memex/web@<realm>: the local endpoint (web, MCP, syndication, desktop)
  listen: string;          // where the local endpoint listens (web role), host:port
  allowedHosts: string[];  // Host header values the local endpoint accepts (H33)
  mailIn: string;          // #memex/mail.in@<realm>
  folderIn: string;        // #memex/folder.in@<realm>
  chatIn: string;          // #memex/chat.in@<realm>
  ai: string;              // #ai@<realm>
  fetch: string;           // #fetch@<realm>
  linear: string;          // #linear@<realm> when the `linear` setting is on, else '': linear.app issue links read through it
  tinyfish: string;        // #tinyfish@<realm> when the `tinyfish` setting is on, else '': pages through TinyFish, #fetch as fallback
  dataDir: string;         // where the database lives (core only)
  webSessions: string;     // where #memex/web keeps sign-in sessions across restarts (web only; '' = memory)
  dailyUsd: number;        // hard daily limit on paid model and fetch calls
  workers: number;         // concurrent jobs in the core
  recategorizeParallel: number;        // M31: categorize calls at the executor at once (1–16)
  recategorizePack: number;            // M31: items per bulk categorize call (1 = one call per item; 1–50)
  recategorizeConfirmAboveUsd: number; // M31: a re-categorize costing more asks first
  researchModel: string;
  triageModel: string;
  maxModelChars: number;   // largest text sent to a model (H36)
  maxOriginalBytes: number;// largest original stored (H36)
  fetchSources: number;    // how many cited pages research reads
  textModel: string;       // summaries and link reports
  extractModel: string;    // M46: cheap model for extracting main content of fetched pages (D69)
  extractMinLineRatio: number; // M46: fraction of non-empty output lines that must appear in the input (default 0.95)
  extractMinParagraphRatio: number; // M46: fraction of step 1 article paragraphs that must be kept (default 0.5)
  embedModel: string;      // vectors (H41: every vector is tagged with it)
  backupDir: string;       // where daily backups go (core only); empty = no backups
  backupKeep: number;
  imapAgent: string;       // the mail source's IMAP agent; empty = no mail source made at start
  mailFolder: string;
  mailExternalModels: boolean; // the owner's answer for the mail source (H34), asked once at setup
  mailManageSubscription: boolean; // create/reuse #imap forward subscription at start (off by default)
  unclearBelow: number;    // a triage label less sure than this goes to the Unclear folder
  digestWeight: number;    // M44: the digest vector's weight in search and related items; 0 = the body alone (as before)
  searchLanguages: string; // M47: the keyword index's languages (codes or configuration names); '' = the owner's, else en,ru
  keywordWeights: { a: number; b: number; d: number; or: number; rrf: number; ab: boolean; exact: boolean; tail: number; strict: boolean; tie: boolean; orvec: number; orcap: number };   // rrf, ab (M47 tune): the keyword list's RRF share; only title/summary hits count   // or (M47 tune): the OR fallback's least share of query words; 0 = off   // M47: ts_rank weights of title (a), summary and tags (b), body (d); all 0 = as before
  junkDays: number;        // Junk is purged after this many days
  mergeMinutes: number;    // chat messages of one author closer than this are one item
  askAgent: string;        // the chat agent (e.g. #telegram/<owner>) memex asks the owner through; empty = no asking
  askChat: string;         // the chat it asks in
  askButtons: boolean;    // questions carry Telegram buttons (the chat agent must support them)
  askPerDay: number;       // at most this many questions a day (asked in one round an hour)
  // M37: memex suggests IDEAs
  ideaTopicModel: string;  // steps 1 and 3 (one call a document); the text model by default
  ideaJoinModel: string;   // steps 2 and 4 (one call each), the stronger model
  ideaRunMaxDocs: number;  // the most documents one joining call takes; a run above it is refused
  ideaOwnNotes: string[];  // places of the owner's own notes: "source" or "source:folder/" (empty here; set live)
  ideaExclude: string[];   // places that take no part (empty here; set live)
  ideaJoinTimeoutMs: number;
  // M42: real research, standard by default, deep on request (D64): models, caps and ceilings per depth
  researchStandard: DepthSettings;
  researchDeep: DepthSettings;
  deepConfirmAboveUsd: number;        // D74: deep research asks to confirm only when its estimate exceeds this (default $1; 0 = always)
  researchMemexMinCoverage: number;  // a keyword-found memex item is a source only when it has this share of the question's words
  webUrl: string;
  chatHelpUrl: string;
  webmcp: boolean;
  webmcpTrialToken: string;
}

const ROLES: Record<string, InstanceRole> = {
  '#memex': 'core', '#memex/triage': 'triage', '#memex/research': 'research', '#memex/enrich': 'enrich', '#memex/web': 'web',
};

/** The role from the bus name, bare (`#memex`) or qualified (`#memex@<realm>`) (M27). */
function roleOf(name: string): InstanceRole {
  const { base, realm } = parseName(name);
  const role = ROLES[base];
  if (!role || realm === '') throw new Error(`memex: unknown instance name ${name}`);
  return role;
}

/**
 * The settings with the local realm learnt from the daemon (`status` answers `realm`), for a process
 * started under a bare name. A qualified name already says its realm; the daemon is not asked to
 * override it. The spelling of the derived names does not change.
 */
export function withLocalRealm(s: Settings, realm: unknown): Settings {
  if (s.localRealm || typeof realm !== 'string' || !realm.trim()) return s;
  return { ...s, localRealm: realm.trim().toLowerCase() };
}

/**
 * The settings of a process ready to serve: its local realm must be known. A bare-named process
 * whose daemon did not answer `realm` in its status stops at start (M27), rather than run and refuse
 * every qualified sender; `why` says what the status call gave.
 */
export function requireLocalRealm(s: Settings, realm: unknown, why = ''): Settings {
  const out = withLocalRealm(s, realm);
  if (!out.localRealm) throw new Error(`memex: started as ${s.name} but the bus status has no realm (status.realm${why ? `: ${why}` : ' is missing'}); a bare name needs it to tell local names from another realm's`);
  return out;
}

export function loadSettings(env: Record<string, string | undefined> = process.env): Settings {
  const name = env.AGENT_BUS_NAME ?? env.MEMEX_NAME;
  if (!name) throw new Error('memex: AGENT_BUS_NAME is not set');
  const realm = name.includes('@') ? name.slice(name.indexOf('@') + 1) : '';
  const role = roleOf(name);
  const at = (n: string) => (realm ? `${n}@${realm}` : n);
  let cfg: Record<string, unknown> = {};
  if (env.AGENT_BUS_CONFIG) {
    try { cfg = JSON.parse(env.AGENT_BUS_CONFIG); } catch { throw new Error('memex: AGENT_BUS_CONFIG is not JSON'); }
  }
  const unit = (x: number) => Math.min(1, Math.max(0, x));
  const yes = (k: string) => cfg[k] === true || cfg[k] === 'yes';
  const num = (k: string, d: number) => { const v = Number(cfg[k]); return cfg[k] !== undefined && cfg[k] !== '' && Number.isFinite(v) ? v : d; };
  const str = (k: string, d: string) => (typeof cfg[k] === 'string' ? (cfg[k] as string) : d);
  const list = (k: string): string[] => (Array.isArray(cfg[k]) ? (cfg[k] as unknown[]).map(String) : typeof cfg[k] === 'string' ? (cfg[k] as string).split(',') : [])
    .map(x => x.trim()).filter(Boolean);
  const work = env.AGENT_BUS_WORK ?? env.MEMEX_DATA ?? '';
  return {
    name, realm, localRealm: realmOf(name), role,
    owner: str('owner', 'owner'),
    core: at('#memex'), triage: at('#memex/triage'), research: at('#memex/research'), enrich: at('#memex/enrich'), web: at('#memex/web'),
    listen: str('listen', '127.0.0.1:7377'),
    allowedHosts: str('allowed_hosts', 'localhost,127.0.0.1').split(',').map(x => x.trim()).filter(Boolean),
    mailIn: at('#memex/mail.in'), folderIn: at('#memex/folder.in'), chatIn: at('#memex/chat.in'), ai: at('#ai'), fetch: at('#fetch'),
    linear: cfg.linear === true || cfg.linear === 'yes' ? at('#linear') : '',
    tinyfish: cfg.tinyfish === true || cfg.tinyfish === 'yes' ? at('#tinyfish') : '',
    dataDir: str('data_dir', work ? `${work}/db` : ''),
    webSessions: work ? `${work}/web-sessions.json` : '',
    dailyUsd: num('daily_cents', 1000) / 100,
    workers: num('workers', 4),
    recategorizeParallel: Math.min(16, Math.max(1, Math.trunc(num('recategorize_parallel', 8)))),
    recategorizePack: Math.min(50, Math.max(1, Math.trunc(num('recategorize_pack', 20)))),
    recategorizeConfirmAboveUsd: Math.max(0, num('recategorize_confirm_above_usd', 1)),
    researchModel: str('research_model', 'perplexity/sonar'),
    triageModel: str('triage_model', 'typesafe/jev-1.14'),
    maxModelChars: num('max_model_chars', 12000),
    maxOriginalBytes: num('max_original_bytes', 5 * 1024 * 1024),
    fetchSources: num('fetch_sources', 3),
    textModel: str('text_model', 'openai/gpt-6-luna'),
    extractModel: str('extract_model', str('text_model', 'openai/gpt-6-luna')),
    extractMinLineRatio: Math.min(1, Math.max(0.5, num('extract_min_line_ratio', 0.95))),
    extractMinParagraphRatio: Math.min(1, Math.max(0.1, num('extract_min_paragraph_ratio', 0.5))),
    embedModel: str('embed_model', 'openai/text-embedding-3-small'),
    backupDir: str('backup_dir', work ? `${work}/backups` : ''),
    backupKeep: num('backup_keep', 7),
    imapAgent: str('imap_agent', ''),
    mailFolder: str('mail_folder', ''),
    mailExternalModels: cfg.mail_external_models === true || cfg.mail_external_models === 'yes',
    mailManageSubscription: cfg.mail_manage_subscription === true || cfg.mail_manage_subscription === 'yes',
    unclearBelow: num('unclear_below', 0.6),
    digestWeight: Math.max(0, num('digest_weight', 0)),
    searchLanguages: str('search_languages', ''),
    keywordWeights: { a: unit(num('search_weight_a', 0)), b: unit(num('search_weight_b', 0)), d: unit(num('search_weight_d', 0)), or: unit(num('search_keyword_or', 0)),
      rrf: unit(num('search_keyword_rrf', 1)), ab: yes('search_keyword_ab'),
      exact: yes('search_keyword_exact'), tail: unit(num('search_keyword_tail', 1)), strict: yes('search_keyword_or_strict'), tie: yes('search_tie_vector'),
      orvec: unit(num('search_keyword_or_vec_min', 0)), orcap: unit(num('search_keyword_or_vec_cap', 0)) },
    junkDays: num('junk_days', 30),
    mergeMinutes: num('merge_minutes', 5),
    askAgent: str('ask_agent', ''),
    askChat: str('ask_chat', ''),
    askButtons: cfg.ask_buttons === true || cfg.ask_buttons === 'yes',
    askPerDay: num('ask_per_day', 10),
    ideaTopicModel: str('idea_topic_model', str('text_model', 'openai/gpt-6-luna')),
    ideaJoinModel: str('idea_join_model', 'openai/gpt-6.2-sol'),
    ideaRunMaxDocs: Math.max(1, Math.trunc(num('idea_run_max_docs', 400))),
    ideaOwnNotes: list('idea_own_notes'),
    ideaExclude: list('idea_exclude'),
    ideaJoinTimeoutMs: Math.max(30, num('idea_join_timeout_sec', 600)) * 1000,
    researchStandard: depth('standard', { ...DEFAULT_DEPTHS.standard, searchModel: str('research_model', DEFAULT_DEPTHS.standard.searchModel) }),
    researchDeep: depth('deep', DEFAULT_DEPTHS.deep),
    deepConfirmAboveUsd: Math.max(0, num('deep_confirm_above_usd', DEFAULT_DEEP_CONFIRM_ABOVE_USD)),
    researchMemexMinCoverage: Math.min(1, Math.max(0, num('research_memex_min_coverage', 0.6))),
    webUrl: str('web_url', 'http://localhost:7377').replace(/\/+$/, ''),
    chatHelpUrl: str('chat_help_url', 'https://memex.work/chat-commands').replace(/\/+$/, ''),
    webmcp: str('webmcp', 'on') === 'on',
    webmcpTrialToken: str('webmcp_trial_token', ''),
  };
  /** research_<depth>_<key> overrides one setting of a depth (models by name, numbers within sane bounds). */
  function depth(d: 'standard' | 'deep', base: DepthSettings): DepthSettings {
    const k = (x: string) => `research_${d}_${x}`;
    const int = (x: string, v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.trunc(num(k(x), v))));
    const usd = (x: string, v: number, hi: number) => Math.min(hi, Math.max(0, num(k(x), v)));
    return {
      planModel: str(k('plan_model'), base.planModel), searchModel: str(k('search_model'), base.searchModel), writeModel: str(k('write_model'), base.writeModel),
      refs: int('refs', base.refs, 1, 30), rounds: int('rounds', base.rounds, 1, 4), queries: int('queries', base.queries, 1, 10),
      ceilingUsd: usd('ceiling_usd', base.ceilingUsd, 5), refChars: int('ref_chars', base.refChars, 500, 20000),
      writeTokens: int('write_tokens', base.writeTokens, 500, 32000), writeReserveUsd: usd('writer_reserve_usd', num(k('write_reserve_usd'), base.writeReserveUsd), 5),   // kept back for the writer; tune from measured runs
      searchUsd: usd('search_usd', base.searchUsd, 1),
    };
  }
}
