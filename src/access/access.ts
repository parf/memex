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
  original: ['admin', 'client', 'agent'],
  similar: ['admin', 'client', 'agent'],
  related: ['admin', 'client', 'agent'],
  duplicates: ['admin', 'client', 'agent'],
  facets: ['admin', 'client', 'agent'],
  tags: ['admin', 'client', 'agent'],
  runs: ['admin', 'client', 'agent'],
  status: ['admin', 'client', 'agent'],
  mark: ['admin'],
  vote: ['admin', 'client'],   // M29: thumbs up or down, kept on the document
  route: ['admin'],
  category: ['admin'],
  archive: ['admin'],
  unarchive: ['admin'],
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
  recatstop: ['admin'],
  renamecategory: ['admin'],
  repairpages: ['admin'],
  categorysuggest: ['admin'],
  categoryproposals: ['admin'],
};

/** Operations that write an audit line (Ops.md). */
export const AUDITED = new Set(['source', 'confirm', 'purge', 'token', 'scope', 'limit', 'route', 'category', 'archive', 'unarchive', 'backup', 'research', 'setcategories', 'group', 'share', 'resummarize', 'recategorize', 'recatstop', 'renamecategory', 'categorysuggest', 'categoryproposals', 'repairpages']);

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
   * Owner allowed); an agent is its own principal, by default reading nothing private (H30).
   */
  async ofBusSender(from: string): Promise<Principal> {
    if (!from.startsWith('#')) return adminPrincipal(this.owner);
    // a grant saved under either local spelling of the sender applies; the spelling it came in wins (M27)
    let row = null;
    for (const name of this.names.spellings(from)) if ((row = await this.store.access.principal(name))) break;
    if (row) return { name: row.name, user: row.user_name, role: row.role as Role, seesPrivate: row.sees_private, mayResearch: row.may_research };
    // an upstream agent delivers to its source's inbox and nothing else (Access.md): a command from it is refused
    const role: Role = (await this.isUpstream(from)) ? 'upstream' : 'agent';
    return { name: from, user: this.owner, role, seesPrivate: false, mayResearch: false };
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
    if (!token || !/^mx_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}$/.test(token)) return null;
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
    const token = `mx_${id}_${randomBytes(24).toString('base64url')}`;
    await this.store.access.addToken(id, sha256(token), name, label);
    return { token, id };
  }
}
