// Settings, read once at start (Core.md: "one settings model, read once").
// Names come from the bus (AGENT_BUS_NAME), never from the repository.

export type InstanceRole = 'core' | 'triage' | 'enrich' | 'research' | 'web';

export interface Settings {
  name: string;            // this process's bus name, e.g. #memex@example
  realm: string;           // the part after @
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
  dailyUsd: number;        // hard daily limit on paid model and fetch calls
  workers: number;         // concurrent jobs in the core
  researchModel: string;
  triageModel: string;
  maxModelChars: number;   // largest text sent to a model (H36)
  maxOriginalBytes: number;// largest original stored (H36)
  fetchSources: number;    // how many cited pages research reads
  textModel: string;       // summaries and link reports
  embedModel: string;      // vectors (H41: every vector is tagged with it)
  backupDir: string;       // where daily backups go (core only); empty = no backups
  backupKeep: number;
  imapAgent: string;       // the mail source's IMAP agent; empty = no mail source made at start
  mailFolder: string;
  mailExternalModels: boolean; // the owner's answer for the mail source (H34), asked once at setup
  unclearBelow: number;    // a triage label less sure than this goes to the Unclear folder
  junkDays: number;        // Junk is purged after this many days
  mergeMinutes: number;    // chat messages of one author closer than this are one item
  askAgent: string;        // the chat agent (e.g. #telegram/<owner>) memex asks the owner through; empty = no asking
  askChat: string;         // the chat it asks in
  askButtons: boolean;    // questions carry Telegram buttons (the chat agent must support them)
  askPerDay: number;       // at most this many questions a day (asked in one round an hour)
}

function roleOf(name: string): InstanceRole {
  if (/^#memex\/enrich@/.test(name)) return 'enrich';
  if (/^#memex\/web@/.test(name)) return 'web';
  if (/^#memex\/triage@/.test(name)) return 'triage';
  if (/^#memex\/research@/.test(name)) return 'research';
  if (/^#memex@/.test(name)) return 'core';
  throw new Error(`memex: unknown instance name ${name}`);
}

export function loadSettings(env: Record<string, string | undefined> = process.env): Settings {
  const name = env.AGENT_BUS_NAME ?? env.MEMEX_NAME;
  if (!name) throw new Error('memex: AGENT_BUS_NAME is not set');
  const realm = name.includes('@') ? name.slice(name.indexOf('@') + 1) : '';
  const at = (n: string) => (realm ? `${n}@${realm}` : n);
  let cfg: Record<string, unknown> = {};
  if (env.AGENT_BUS_CONFIG) {
    try { cfg = JSON.parse(env.AGENT_BUS_CONFIG); } catch { throw new Error('memex: AGENT_BUS_CONFIG is not JSON'); }
  }
  const num = (k: string, d: number) => { const v = Number(cfg[k]); return cfg[k] !== undefined && cfg[k] !== '' && Number.isFinite(v) ? v : d; };
  const str = (k: string, d: string) => (typeof cfg[k] === 'string' ? (cfg[k] as string) : d);
  const work = env.AGENT_BUS_WORK ?? env.MEMEX_DATA ?? '';
  return {
    name, realm, role: roleOf(name),
    owner: str('owner', 'owner'),
    core: at('#memex'), triage: at('#memex/triage'), research: at('#memex/research'), enrich: at('#memex/enrich'), web: at('#memex/web'),
    listen: str('listen', '127.0.0.1:7377'),
    allowedHosts: str('allowed_hosts', 'localhost,127.0.0.1').split(',').map(x => x.trim()).filter(Boolean),
    mailIn: at('#memex/mail.in'), folderIn: at('#memex/folder.in'), chatIn: at('#memex/chat.in'), ai: at('#ai'), fetch: at('#fetch'),
    linear: cfg.linear === true || cfg.linear === 'yes' ? at('#linear') : '',
    tinyfish: cfg.tinyfish === true || cfg.tinyfish === 'yes' ? at('#tinyfish') : '',
    dataDir: str('data_dir', work ? `${work}/db` : ''),
    dailyUsd: num('daily_cents', 100) / 100,
    workers: num('workers', 4),
    researchModel: str('research_model', 'perplexity/sonar'),
    triageModel: str('triage_model', 'typesafe/jev-1.14'),
    maxModelChars: num('max_model_chars', 12000),
    maxOriginalBytes: num('max_original_bytes', 5 * 1024 * 1024),
    fetchSources: num('fetch_sources', 3),
    textModel: str('text_model', 'openai/gpt-6-luna'),
    embedModel: str('embed_model', 'openai/text-embedding-3-small'),
    backupDir: str('backup_dir', work ? `${work}/backups` : ''),
    backupKeep: num('backup_keep', 7),
    imapAgent: str('imap_agent', ''),
    mailFolder: str('mail_folder', ''),
    mailExternalModels: cfg.mail_external_models === true || cfg.mail_external_models === 'yes',
    unclearBelow: num('unclear_below', 0.6),
    junkDays: num('junk_days', 30),
    mergeMinutes: num('merge_minutes', 5),
    askAgent: str('ask_agent', ''),
    askChat: str('ask_chat', ''),
    askButtons: cfg.ask_buttons === true || cfg.ask_buttons === 'yes',
    askPerDay: num('ask_per_day', 10),
  };
}
