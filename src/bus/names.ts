// Bus names (M27): Agent Bus lets a local record go by its bare name (`#memex`) as well as its
// qualified one (`#memex@<realm>`). Every place that compares bus names goes through LocalNames, so
// both local spellings are one identity and a foreign realm stays a different one.
//
// Rules: names are trimmed and lower-cased (as the daemon and SDK read them) and split at the first
// `@`. A bare name is local. A qualified name is local only when its realm is the local realm. The
// local realm is never taken from an incoming name: when it is unknown (a bare-named process that
// has not asked the daemon yet) a bare name never equals a qualified one, so nothing foreign passes.

export interface BusName { base: string; realm: string | null }

export function parseName(name: string): BusName {
  const n = String(name ?? '').trim().toLowerCase();
  const at = n.indexOf('@');
  return at < 0 ? { base: n, realm: null } : { base: n.slice(0, at), realm: n.slice(at + 1) };
}

/** The realm a name carries, '' for a bare name. */
export const realmOf = (name: string) => parseName(name).realm ?? '';

export class LocalNames {
  readonly realm: string;
  /** `realm` is the local realm, '' when unknown. */
  constructor(realm: string) { this.realm = String(realm ?? '').trim().toLowerCase(); }

  /** The identity of a name: bare and local-qualified spellings give the same key. '' for no name. */
  key(name: string): string {
    const { base, realm } = parseName(name);
    if (!base) return '';
    if (realm === null) return this.realm ? `${base}@${this.realm}` : base;
    return `${base}@${realm}`;
  }

  /** Whether two names are the same bus identity. */
  same(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    const ka = this.key(a);
    return ka !== '' && ka === this.key(b);
  }

  /** Whether a name is in this realm (a bare name always is). */
  isLocal(name: string): boolean {
    const { realm } = parseName(name);
    return realm === null || (this.realm !== '' && realm === this.realm);
  }

  /**
   * The spellings a stored name may have been saved under, the given one first: for a local name its
   * bare and its qualified form; for a foreign name only itself. Used to look up saved rows (grants)
   * without rewriting them.
   */
  spellings(name: string): string[] {
    const raw = String(name ?? '').trim();
    const { base, realm } = parseName(raw);
    if (!base) return [];
    const out = [raw];
    // the lower-case forms are added even when the given name differs only in case: the bus delivers lower case
    const add = (s: string) => { if (!out.includes(s)) out.push(s); };
    if (this.isLocal(raw)) {
      add(base);
      if (this.realm) add(`${base}@${this.realm}`);
    } else if (realm !== null) add(`${base}@${realm}`);
    return out;
  }

  /** A set of names compared by identity. */
  set(names: string[]): { has(name: string): boolean } {
    const keys = new Set(names.map(n => this.key(n)).filter(Boolean));
    return { has: (name: string) => { const k = this.key(name); return k !== '' && keys.has(k); } };
  }
}
