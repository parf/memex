// Access (Access.md, H30, H54): who is asking and what they may do. Every caller that is not the
// admin in person is a principal of its own, with a role and a scope; the default scope is nothing
// private. Tokens are made by memex, shown once, and kept only as a SHA-256 hash.
import { createHash, randomBytes } from 'node:crypto';
import type { Principal, Role } from '../core/model.js';
import { adminPrincipal } from '../core/model.js';
import type { Store } from '../storage/db.js';
import { LocalNames } from '../bus/names.js';

/** Which roles may call each operation. Admin operations are for the admin only. */
export const OPS: Record<string, Role[]> = {
  help: ['admin', 'client', 'capture', 'reader', 'agent'],
  add: ['admin', 'client', 'capture', 'agent'],
  link: ['admin', 'client', 'capture', 'agent'],
  research: ['admin', 'client', 'capture', 'agent'],      // without the right it leaves a suggestion (H25)
  search: ['admin', 'client', 'agent'],
  feed: ['admin', 'client', 'agent', 'reader'],
  get: ['admin', 'client', 'agent'],
  // M50: the item chat is a person's own thread (item, user); an agent has none
  chatitem: ['admin', 'client'],
  chathistory: ['admin', 'client'],
  chatclear: ['admin', 'client'],
  chatsave: ['admin', 'client'],
  original: ['admin', 'client', 'agent'],
  similar: ['admin', 'client', 'agent'],
  related: ['admin', 'client', 'agent'],
  duplicates: ['admin', 'client', 'agent'],
  facets: ['admin', 'client', 'agent'],
  tags: ['admin', 'client', 'agent'],
  runs: ['admin', 'client', 'agent'],
  'research-runs': ['admin', 'client'],
  status: ['admin', 'client', 'agent'],
  mark: ['admin'],
  vote: ['admin', 'client'],   // M29: thumbs up or down, kept on the document
  route: ['admin'],
  category: ['admin'],
  archive: ['admin'],
  unarchive: ['admin'],
  undo: ['admin'],
  trace: ['admin'],
  usage: ['admin'],
  sources: ['admin'],
  source: ['admin'],
  confirm: ['admin'],
  suggestions: ['admin'],
  folder: ['admin'],
  held: ['admin'],
  purge: ['admin'],
  token: ['admin'],
  principals: ['admin'],
  scope: ['admin'],
  limit: ['admin'],
  backup: ['admin'],
  audit: ['admin'],
  golden: ['admin'],
  categories: ['admin'],
  setcategories: ['admin'],
  groups: ['admin'],
  group: ['admin'],
  share: ['admin'],
  resummarize: ['admin'],
  recategorize: ['admin'],
  recatstatus: ['admin'],
  researchmixed: ['admin'],   // M53: lists reports that may mix subjects (reads only)
  recatstop: ['admin'],
  renamecategory: ['admin'],
  describecategory: ['admin'],
  repairpages: ['admin'],
  extractpass: ['admin'], // M46: one-time pass over stored page documents
  digestbackfill: ['admin'], // M44: once, a digest vector for every summarized item
  reindex: ['admin'],        // M47: the keyword index built again (a dry run counts)
  agent: ['admin'],      // D57: grant, revoke, list, migrate bus-agent grants
  settings: ['admin', 'client'],  // M38: own per-user settings (languages)
  ideas: ['admin'],      // M36: a person only (role admin, a name without '#'), checked in the API
  idea: ['admin'],
  categorysuggest: ['admin'],
  categoryproposals: ['admin'],
  rewrite: ['admin'],    // M38: the owner or an admin (v1, CEO 2026-12-17); the core checks the owner as well
  noindex: ['admin', 'client'],   // M43: the item's owner or an admin, checked in the API
  index: ['admin', 'client'],
  noindexpass: ['admin'],         // M43: the one-time pass; without yes the counts only
  refcleanup: ['admin'],          // M42: one-time backfill of research_references; --yes to apply
  enrichmissing: ['admin'],       // re-queue enrich for eligible items missing summary or body vectors
  tagcleanup: ['admin'],          // M52: strip junk tags and re-digest; --yes to apply
};

/**
 * D57 switches Parf may change (each one place):
 * - a hand-made '#' row with role admin stays an admin (kept and listed on /users as "admin, not a grant");
 * - a grant with no group and no flag lets the agent ask status and see nothing (status-only grant).
 * (`ask: help` stays open to every sender: it is answered in the core before any principal is made.)
 */
export const KEEP_AGENT_ADMIN_ROWS = true;
export const STATUS_ONLY_GRANT = true;

/** A bus agent's name as a grant takes it: '#', a path, an optional @realm (M27 spellings). */
export const AGENT_NAME = /^#[A-Za-z0-9][A-Za-z0-9._\/-]{0,80}(@[A-Za-z0-9.-]{1,80})?$/;

/** What a granted agent's flags allow beyond reading through its groups (D57). */
export function grantRefusal(p: Principal, op: string, args: Record<string, unknown>): string | null {
  if (!p.grant) return null;
  if ((op === 'add' || op === 'link' || (op === 'research' && args.url !== undefined)) && !p.mayAdd)
    return `${op} needs a grant with --add`;
  if (op === 'research' && !p.mayAdd && !p.mayResearch) return 'research needs a grant with --add or --research';
  if (!STATUS_ONLY_GRANT && op === 'status' && !p.mayAdd && !p.mayResearch) return 'status needs a grant with a group or a flag';
  return null;
}

/** Operations that write an audit line (Ops.md). */
export const AUDITED = new Set(['source', 'confirm', 'purge', 'token', 'scope', 'limit', 'route', 'category', 'archive', 'unarchive', 'undo', 'backup', 'research', 'setcategories', 'group', 'share', 'resummarize', 'recategorize', 'recatstop', 'renamecategory', 'describecategory', 'categorysuggest', 'categoryproposals', 'repairpages', 'extractpass', 'digestbackfill', 'idea', 'rewrite', 'noindex', 'index', 'noindexpass', 'refcleanup', 'reindex', 'enrichmissing', 'tagcleanup']);
// 'agent' writes its own lines (grant, revoke, migrate go, with before and after); a listing writes none

export function may(p: Principal, op: string): boolean {
  const roles = OPS[op];
  return Boolean(roles && roles.includes(p.role));
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** The source settings that name an upstream agent (mail, folder, chat connectors). */
const UPSTREAM_SETTINGS = ['imap_agent', 'filescan_agent', 'agent'] as const;

export class Access {
  constructor(private store: Store, private owner: string, private names: LocalNames = new LocalNames('')) {}

  /**
   * A bus sender: a person (no #) on the bus is the admin in person (the bus admits only who the
   * Owner allowed). An agent acts only by an explicit grant (D57): its groups to read, --add, --research;
   * with no grant it is role 'none' and may do nothing (only the bus's `ask: help` is answered, before this).
   */
  async ofBusSender(from: string): Promise<Principal> {
    if (!from.startsWith('#')) return adminPrincipal(this.owner);
    // a grant saved under either local spelling of the sender applies, whatever its case; the spelling it came in
    // wins, except that an admin row of the same agent is never hidden by an agent row beside it (M27, D57)
    const rows = (await this.rowsOf(from)).map(f => f.row);
    const row = (KEEP_AGENT_ADMIN_ROWS ? rows.find(r => r.role === 'admin') : undefined) ?? rows[0] ?? null;
    if (row && row.role === 'admin' && KEEP_AGENT_ADMIN_ROWS)
      return { name: row.name, user: row.user_name, role: 'admin', seesPrivate: true, mayResearch: true };
    if (row && row.role === 'agent') {
      await this.store.access.seen(row.name).catch(() => {});
      return { name: row.name, user: row.user_name, role: 'agent', seesPrivate: false, mayResearch: row.may_research, mayAdd: Boolean(row.may_add), grant: true };
    }
    // a hand-made row with another role (client, reader, capture) stays what it says, as before D57; listed on /users
    if (row && row.role !== 'admin') return { name: row.name, user: row.user_name, role: row.role as Role, seesPrivate: row.sees_private, mayResearch: row.may_research };
    // an upstream agent delivers to its source's inbox and nothing else (Access.md): a command from it is refused
    const role: Role = (await this.isUpstream(from)) ? 'upstream' : 'none';
    return { name: from, user: this.owner, role, seesPrivate: false, mayResearch: false };
  }

  /** A bus name's identity: both local spellings give one key (M27). */
  identity(name: string): string { return this.names.key(name); }

  /** Every principals row saved under a local spelling of a bus name, the given spelling first. */
  async rowsOf(name: string): Promise<{ name: string; row: import('../storage/access.js').PrincipalRow }[]> {
    // compared without case (a row saved in capitals is found); the given spelling first, an exact match before others
    const spellings = this.names.spellings(name).map(s => s.toLowerCase()).filter((s, i, a) => a.indexOf(s) === i);
    const rows = await this.store.access.principalsNamed(spellings);
    const rank = (n: string) => spellings.indexOf(n.toLowerCase()) * 2 + (n === name ? 0 : 1);
    return rows.sort((a, b) => rank(a.name) - rank(b.name)).map(row => ({ name: row.name, row }));
  }

  /** The principals row saved under either local spelling of a bus name (M27), with the spelling it has. */
  async rowOf(name: string): Promise<{ name: string; row: import('../storage/access.js').PrincipalRow } | null> {
    return (await this.rowsOf(name))[0] ?? null;
  }

  /** Whether a bus name is some source's upstream agent (either local spelling; another realm's is not). */
  private async isUpstream(from: string): Promise<boolean> {
    for (const src of await this.store.sources.list()) {
      for (const k of UPSTREAM_SETTINGS) {
        const v = (src.settings as Record<string, unknown> | undefined)?.[k];
        if (typeof v === 'string' && this.names.same(v, from)) return true;
      }
    }
    return false;
  }

  /** A token presented by a client (MCP, web, syndication, desktop). */
  async ofToken(token: string | null | undefined): Promise<Principal | null> {
    if (!token || !/^(?:mmx|mx)_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}$/.test(token)) return null;
    return this.ofTokenHash(sha256(token));
  }

  /** The local endpoint hashes the token itself, so the token never travels over the bus. */
  async ofTokenHash(hash: string | null | undefined): Promise<Principal | null> {
    if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
    const row = await this.store.access.tokenByHash(hash);
    if (!row) return null;
    return { name: row.name, user: row.user_name, role: row.role as Role, seesPrivate: row.sees_private, mayResearch: row.may_research };
  }

  /** Make a principal with one token; the token is returned once and never stored. */
  async issue(name: string, role: Role, label = '', scope: { seesPrivate?: boolean; mayResearch?: boolean } = {}): Promise<{ token: string; id: string }> {
    if (!/^[a-z0-9][a-z0-9._-]{1,40}$/i.test(name)) throw new Error('principal name: letters, digits, . _ - only');
    const existing = await this.store.access.principal(name);
    if (existing && existing.role !== role) throw new Error(`principal ${name} exists with role ${existing.role}`);
    // a new client sees nothing private until the admin widens its scope (H30); the admin token sees all
    const seesPrivate = role === 'admin' ? true : existing?.sees_private ?? scope.seesPrivate ?? false;
    const mayResearch = role === 'admin' ? true : existing?.may_research ?? scope.mayResearch ?? false;
    await this.store.access.upsertPrincipal({ name, user_name: this.owner, role, sees_private: seesPrivate, may_research: mayResearch });
    const id = randomBytes(4).toString('hex');
    const token = `mmx_${id}_${randomBytes(24).toString('base64url')}`;
    await this.store.access.addToken(id, sha256(token), name, label);
    return { token, id };
  }
}
