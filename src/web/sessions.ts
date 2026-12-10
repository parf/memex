// Web sessions (H33): kept across restarts of #memex/web in a small file in its work directory, for a
// fixed 30 days from sign-in. The file holds sha256(session id) → the token's hash, who, expires: never
// the raw session id and never the token. Form tokens stay in memory: an old form after a restart fails once.
import { readFileSync, writeFileSync, renameSync, mkdirSync, chmodSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { sha256 } from '../access/access.js';
import type { Who } from './admin.js';

export const SESSION_DAYS = 30;
const DAY = 864e5;
const MAX_SESSIONS = 1000;

export interface Session { hash: string; forms: Set<string>; expires: number; who: Who | null }
interface Kept { hash: string; who: Who | null; expires: number }

export class Sessions {
  /** By sha256 of the session id. */
  private readonly byId = new Map<string, Session>();

  /** `file`: where they are kept; empty keeps them in memory only (tests, no work directory). */
  constructor(private readonly file = '', private readonly now: () => number = Date.now, private readonly log: (m: string) => void = () => {}) {
    this.load();
  }

  get size(): number { return this.byId.size; }

  /** The live session of a cookie value, or undefined (an expired one is dropped). */
  get(sid: string): Session | undefined {
    const k = sha256(sid);
    const s = this.byId.get(k);
    if (s && s.expires <= this.now()) { this.byId.delete(k); this.save(); return undefined; }
    return s;
  }

  /** A new session for a token hash; its expiry is fixed at sign-in. */
  add(sid: string, hash: string, who: Who | null): Session {
    this.prune();
    while (this.byId.size >= MAX_SESSIONS) this.byId.delete(this.byId.keys().next().value!);
    const s: Session = { hash, who, forms: new Set(), expires: this.now() + SESSION_DAYS * DAY };
    this.byId.set(sha256(sid), s);
    this.save();
    return s;
  }

  /** A newer reading of who signed in (from /me) is kept across restarts too. */
  refresh(sid: string, who: Who | null): void {
    const s = this.byId.get(sha256(sid));
    if (s && who && JSON.stringify(s.who) !== JSON.stringify(who)) { s.who = who; this.save(); }
  }

  delete(sid: string): void { if (this.byId.delete(sha256(sid))) this.save(); }

  /** Ends every session of a token hash (the token was refused: revoked or gone). */
  endToken(hash: string): void {
    let n = 0;
    for (const [k, s] of this.byId) if (s.hash === hash) { this.byId.delete(k); n++; }
    if (n) this.save();
  }

  private prune(): void { const t = this.now(); for (const [k, s] of this.byId) if (s.expires <= t) this.byId.delete(k); }

  private load(): void {
    if (!this.file) return;
    let raw: string;
    try { raw = readFileSync(this.file, 'utf8'); } catch { return; }   // first start: no file yet
    try {
      const d = JSON.parse(raw);
      const t = this.now();
      for (const [k, v] of Object.entries((d?.sessions ?? {}) as Record<string, Kept>)) {
        if (!/^[0-9a-f]{64}$/.test(k) || typeof v?.hash !== 'string' || !/^[0-9a-f]{64}$/.test(v.hash) || typeof v.expires !== 'number' || v.expires <= t) continue;
        this.byId.set(k, { hash: v.hash, who: v.who ?? null, expires: v.expires, forms: new Set() });
      }
    } catch { this.log('web sessions: the sessions file is not readable; everyone signs in again'); }
  }

  /** Atomic: a fresh 0600 file beside it, then a rename over it. */
  private save(): void {
    if (!this.file) return;
    const sessions: Record<string, Kept> = {};
    for (const [k, s] of this.byId) sessions[k] = { hash: s.hash, who: s.who, expires: s.expires };
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      try { unlinkSync(tmp); } catch { /* none left over */ }
      writeFileSync(tmp, JSON.stringify({ v: 1, sessions }), { mode: 0o600, flag: 'wx' });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.file);
    } catch (e) {
      this.log(`web sessions not saved: ${(e as Error).message.slice(0, 160)}`);
      try { unlinkSync(tmp); } catch { /* nothing */ }
    }
  }
}
