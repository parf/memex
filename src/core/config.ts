// Settings, read once at start (Core.md: "one settings model, read once").
// Names come from the bus (AGENT_BUS_NAME), never from the repository.

export type InstanceRole = 'core' | 'triage' | 'enrich' | 'research';

export interface Settings {
  name: string;            // this process's bus name, e.g. #memex@example
  realm: string;           // the part after @
  role: InstanceRole;
  owner: string;           // the user who owns this installation's items (one user in the MVP, H8)
  core: string;            // #memex@<realm>
  triage: string;          // #memex/triage@<realm>
  research: string;        // #memex/research@<realm>
  enrich: string;          // #memex/enrich@<realm>
  mailIn: string;          // #memex/mail.in@<realm>
  folderIn: string;        // #memex/folder.in@<realm>
  chatIn: string;          // #memex/chat.in@<realm>
  ai: string;              // #ai@<realm>
  fetch: string;           // #fetch@<realm>
  dataDir: string;         // where the database lives (core only)
  dailyUsd: number;        // hard daily limit on paid model and fetch calls
  workers: number;         // concurrent jobs in the core
  researchModel: string;
  triageModel: string;
  maxModelChars: number;   // largest text sent to a model (H36)
  maxOriginalBytes: number;// largest original stored (H36)
  fetchSources: number;    // how many cited pages research reads
}

function roleOf(name: string): InstanceRole {
  if (/^#memex\/enrich@/.test(name)) return 'enrich';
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
    core: at('#memex'), triage: at('#memex/triage'), research: at('#memex/research'), enrich: at('#memex/enrich'),
    mailIn: at('#memex/mail.in'), folderIn: at('#memex/folder.in'), chatIn: at('#memex/chat.in'), ai: at('#ai'), fetch: at('#fetch'),
    dataDir: str('data_dir', work ? `${work}/db` : ''),
    dailyUsd: num('daily_cents', 100) / 100,
    workers: num('workers', 4),
    researchModel: str('research_model', 'perplexity/sonar'),
    triageModel: str('triage_model', 'typesafe/jev-1.14'),
    maxModelChars: num('max_model_chars', 12000),
    maxOriginalBytes: num('max_original_bytes', 5 * 1024 * 1024),
    fetchSources: num('fetch_sources', 3),
  };
}
