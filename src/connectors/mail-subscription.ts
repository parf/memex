// Mail forward subscription management (M5, H63, Q9, D49, T-60):
// At startup (when `mail_manage_subscription` is enabled), ensure each enabled mail source has
// an #imap/* forward subscription matching its folder and target (#memex/mail.in).
// - Reuses any existing subscription for the same folder and target (whoever created it),
//   reporting any filter difference without editing or deleting it.
// - Creates one only when `sub list` is clearly understood (never on empty/unrecognized output),
//   no matching subscription exists, no saved subscription id is missing from the list, and
//   either sender patterns (`from`), a regex `filter`, or explicit `from: "*"` is configured.
// - Refuses creation when an existing subscription differs only in folder letter case.
// - Persists subscription errors in meta (not wiped by catch-up) until cleared on a later
//   successful check or when `mail_manage_subscription` is disabled.
// - Never logs sender addresses, filter text, or raw `sub list` lines.
import type { Store } from '../storage/db.js';
import type { SourceRow } from '../storage/sources.js';
import type { ConnectorIO } from './contract.js';
import { LocalNames, parseName } from '../bus/names.js';

export interface ParsedSubscription {
  id: string;
  folder: string;
  target: string;
  creator?: string;
  from?: string[];
  rejected?: number;
  filter?: string;
}

export type SubListParseResult =
  | { ok: true; subscriptions: ParsedSubscription[] }
  | { ok: false; error: string };

export type FromConfig =
  | { kind: 'none' }
  | { kind: 'all' }                  // explicit `from: "*"` (owner decision T-60)
  | { kind: 'patterns'; patterns: string[] };

export type EnsureSubResult =
  | { status: 'reused'; id: string; diff?: string }
  | { status: 'created'; id: string }
  | { status: 'refused'; error: string }
  | { status: 'error'; error: string };

export const SUB_ERROR_META_PREFIX = 'mail_sub_error:';

const TARGET_RE = /^#[A-Za-z0-9._/@-]+$/;
const FOLDER_RE = /^[A-Za-z0-9._/+-]{1,128}$/;
const SENDER_PATTERN_RE = /^(?:\*|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+)@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const MAX_FROM_PATTERNS = 20;
const MAX_FILTER_LEN = 200;

export async function getMailSubError(store: Store, sourceName: string): Promise<string | null> {
  const v = await store.getMeta(`${SUB_ERROR_META_PREFIX}${sourceName}`);
  return v || null;
}

export async function setMailSubError(store: Store, sourceName: string, error: string | null): Promise<void> {
  const key = `${SUB_ERROR_META_PREFIX}${sourceName}`;
  if (!error) {
    if (await store.getMeta(key)) await store.setMeta(key, '');
    return;
  }
  await store.setMeta(key, error.slice(0, 300));
}

export async function clearAllMailSubErrors(store: Store): Promise<void> {
  for (const src of await store.sources.list()) {
    if (src.connector !== 'mail') continue;
    await setMailSubError(store, src.name, null);
  }
}

/** Validate a bus target name (no whitespace, control chars, or flag injection). */
export function validateTarget(target: string): string {
  const t = target.trim();
  if (!t || !TARGET_RE.test(t) || t.includes('--')) {
    throw new Error('invalid subscription target');
  }
  return t;
}

/** Validate an IMAP folder name before building a `sub add` command (no arg/flag injection). */
export function validateFolder(folder: string): string {
  const f = folder.trim();
  if (!f || f.startsWith('-') || !FOLDER_RE.test(f)) {
    throw new Error('invalid mail folder name');
  }
  return f;
}

/**
 * Validate and normalise `from` setting:
 * - missing/empty -> `{ kind: 'none' }`
 * - `"*"` or `["*"]` -> `{ kind: 'all' }` (all mail in folder; cannot be mixed with other patterns)
 * - list / comma-separated `user@domain` or `*@domain` (max 20) -> `{ kind: 'patterns', patterns }`
 */
export function validateFromConfig(raw: unknown): FromConfig {
  if (raw === undefined || raw === null || raw === '') return { kind: 'none' };
  const items = Array.isArray(raw)
    ? raw.map(x => String(x ?? '').trim())
    : typeof raw === 'string'
      ? raw.split(',').map(x => x.trim())
      : null;
  if (!items) throw new Error('mail source `from` must be "*", a list of sender patterns, or a comma-separated string');
  const cleaned = items.filter(Boolean);
  if (!cleaned.length) return { kind: 'none' };
  if (cleaned.includes('*')) {
    if (cleaned.length > 1) throw new Error('mail source `from`: "*" cannot be mixed with other sender patterns');
    return { kind: 'all' };
  }
  if (cleaned.length > MAX_FROM_PATTERNS) {
    throw new Error(`mail source \`from\` has ${cleaned.length} patterns (max ${MAX_FROM_PATTERNS})`);
  }
  const out: string[] = [];
  for (const p of cleaned) {
    if (!SENDER_PATTERN_RE.test(p)) {
      throw new Error('invalid sender pattern in `from` (expected user@domain, *@domain, or "*")');
    }
    const low = p.toLowerCase();
    if (!out.includes(low)) out.push(low);
  }
  return { kind: 'patterns', patterns: out };
}

/** Validate an optional regex filter (max 200 chars, no whitespace/control/unescaped `/`, compiles with /imsu). */
export function validateFilterRegex(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new Error('mail source `filter` must be a string');
  let pat = raw.trim();
  if (!pat) return null;
  if (pat.startsWith('/') && pat.endsWith('/') && pat.length >= 2) pat = pat.slice(1, -1);
  if (!pat) return null;
  if (pat.length > MAX_FILTER_LEN) throw new Error(`mail source \`filter\` exceeds ${MAX_FILTER_LEN} characters`);
  if (/[\x00-\x1f\x7f\s]/.test(pat)) throw new Error('mail source `filter` must not contain whitespace or control characters');
  // Reject unescaped forward slashes so /regex/ framing cannot break out into extra arguments
  if (/(^|[^\\])(\\\\)*\//.test(pat)) throw new Error('mail source `filter` must escape forward slashes (\\/)');
  try { new RegExp(pat, 'imsu'); } catch { throw new Error('invalid mail source `filter` regex'); }
  return pat;
}

/** Build the `#imap` `sub add` command after validating every argument. */
export function buildSubAddCommand(opts: { target: string; folder: string; from: FromConfig; filter: string | null }): string {
  const target = validateTarget(opts.target);
  const folder = validateFolder(opts.folder);
  const filter = validateFilterRegex(opts.filter);
  if (opts.from.kind === 'none' && !filter) {
    throw new Error('refused to create mail subscription: configure sender patterns (`from`), a `filter` regex, or `from: "*"` for all mail in the folder');
  }
  const parts = ['sub', 'add', target];
  if (opts.from.kind === 'patterns') parts.push(`from=${opts.from.patterns.join(',')}`);
  if (filter) parts.push(`/${filter}/`);
  parts.push('--folder', folder);
  return parts.join(' ');
}

function normFolder(f: string): string {
  return f.trim().toUpperCase() === 'INBOX' ? 'INBOX' : f.trim();
}

function parseFromList(raw: string): string[] {
  return raw.split(',').map(x => x.trim().toLowerCase()).filter(Boolean).sort();
}

/**
 * Defensively parse the answer of `#imap` `sub list`.
 * - An empty or whitespace-only response is NOT treated as "no subscriptions" (returns `ok: false`).
 * - Only explicit empty answers ("no subscriptions", "none", "0 subscriptions", "[]") return `[]`.
 * - Accepts JSON arrays / `{ subscriptions: [...] }` or structured lines with id, folder, target
 *   (plus optional from=, rejected=, /filter/, creator=).
 * - Any unrecognized output returns `{ ok: false }` (without echoing raw lines) so caller creates nothing.
 */
export function parseSubList(body: string): SubListParseResult {
  const trimmed = body.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty sub list response' };
  }
  if (/^(?:no subscriptions?\.?|none\.?|0 subscriptions?\.?|\[\])$/i.test(trimmed)) {
    return { ok: true, subscriptions: [] };
  }
  if (/^(?:error|refused|denied|failed)\s*:/i.test(trimmed)) {
    return { ok: false, error: 'sub list returned an error response' };
  }

  // 1. JSON format (array or { subscriptions: [...] })
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.error) {
        return { ok: false, error: 'sub list returned an error response' };
      }
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : null;
      if (!arr) return { ok: false, error: 'unrecognized sub list JSON format' };
      const out: ParsedSubscription[] = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') return { ok: false, error: 'unrecognized sub list JSON entry' };
        const id = String(item.id ?? item.tag ?? '').trim();
        const folder = String(item.folder ?? '').trim();
        const target = String(item.target ?? '').trim();
        if (!id || !folder || !target) return { ok: false, error: 'sub list JSON entry missing id, folder, or target' };
        const from = Array.isArray(item.from)
          ? item.from.map((x: unknown) => String(x).trim().toLowerCase()).filter(Boolean).sort()
          : typeof item.from === 'string' && item.from.trim() ? parseFromList(item.from) : undefined;
        const rejected = typeof item.rejected === 'number' && Number.isFinite(item.rejected) ? item.rejected : undefined;
        const filter = typeof item.filter === 'string' && item.filter.trim() ? item.filter.trim().replace(/^\/|\/$/g, '') : undefined;
        const creator = typeof item.creator === 'string' && item.creator.trim() ? item.creator.trim() : undefined;
        out.push({
          id, folder, target,
          ...(creator ? { creator } : {}),
          ...(from?.length ? { from } : {}),
          ...(rejected !== undefined ? { rejected } : {}),
          ...(filter ? { filter } : {}),
        });
      }
      return { ok: true, subscriptions: out };
    } catch {
      return { ok: false, error: 'unrecognized sub list response: invalid JSON' };
    }
  }

  // 2. Structured text lines (one subscription per line with id + folder + target)
  const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const out: ParsedSubscription[] = [];
  for (const line of lines) {
    if (/^subscriptions?(?:\s*\(\d+\))?:?$/i.test(line)) continue;
    if (/^id\s+folder\s+target\b/i.test(line) || /^[-=]{3,}$/.test(line)) continue;

    const idMatch = /\bid[=:]\s*([A-Za-z0-9._-]+)/i.exec(line) ?? /^([A-Za-z0-9._-]+)(?:\s|:)/.exec(line);
    const folderMatch = /\bfolder[=:]\s*(\S+)/i.exec(line) ?? /--folder\s+(\S+)/i.exec(line);
    const explicitTarget = /\btarget[=:]\s*(#\S+)/i.exec(line);
    let rawTarget: string | null = explicitTarget ? explicitTarget[1] : null;
    if (!rawTarget) {
      // Without explicit target=, a line with multiple #names is ambiguous — treat as not understood.
      const hashMatches = [...line.matchAll(/(?:^|[\s=:])(#[A-Za-z0-9._/@-]+)/g)];
      if (hashMatches.length !== 1) {
        return { ok: false, error: 'unrecognized sub list response format' };
      }
      rawTarget = hashMatches[0][1];
    }
    if (!idMatch || !folderMatch || !rawTarget) {
      return { ok: false, error: 'unrecognized sub list response format' };
    }
    const id = idMatch[1].replace(/[,;:]$/, '');
    const folder = folderMatch[1].replace(/[,;]$/, '');
    const target = rawTarget.replace(/[,;]$/, '');
    const fromMatch = /\bfrom[=:]\s*(\S+)/i.exec(line);
    const rejMatch = /\brejected[=:]\s*(\d+)/i.exec(line);
    const filterMatch = /\bfilter[=:]\s*(\/[^/\s]+\/|\S+)/i.exec(line) ?? /(?:^|\s)\/([^/\s]+)\/(?:\s|$)/.exec(line);
    const creatorMatch = /\bcreator[=:]\s*(\S+)/i.exec(line);
    const from = fromMatch ? parseFromList(fromMatch[1].replace(/[,;]$/, '')) : undefined;
    const rejected = rejMatch ? Number(rejMatch[1]) : undefined;
    const rawFilter = filterMatch ? filterMatch[1].replace(/[,;]$/, '') : undefined;
    const filter = rawFilter && rawFilter !== '-' && rawFilter !== '(none)' ? rawFilter.replace(/^\/|\/$/g, '') : undefined;
    const creator = creatorMatch ? creatorMatch[1].replace(/[,;]$/, '') : undefined;
    out.push({
      id, folder, target,
      ...(creator ? { creator } : {}),
      ...(from?.length ? { from } : {}),
      ...(rejected !== undefined ? { rejected } : {}),
      ...(filter ? { filter } : {}),
    });
  }

  if (!out.length) {
    return { ok: false, error: 'unrecognized sub list response format' };
  }
  return { ok: true, subscriptions: out };
}

/**
 * Parse the answer of `#imap` `sub add`.
 * - Any `error:` / `refused:` / `denied:` / `failed:` prefix or JSON `{ error }` is treated as an error.
 * - Never guesses an id from a loose English word; only accepts explicit `id=...`, JSON `{ id }`,
 *   or an id token containing a digit/separator after `created`/`added`.
 */
export function parseSubAddResponse(body: string): { ok: true; id: string | null } | { ok: false; error: string } {
  const trimmed = body.trim();
  if (!trimmed) return { ok: false, error: 'empty sub add response' };
  if (/^(?:error|refused|denied|failed)\s*:/i.test(trimmed)) {
    return { ok: false, error: 'sub add refused by imap agent' };
  }
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && obj.error) return { ok: false, error: 'sub add refused by imap agent' };
      if (obj && (typeof obj.id === 'string' || typeof obj.id === 'number')) {
        const id = String(obj.id).trim();
        if (id) return { ok: true, id };
      }
      return { ok: true, id: null };
    } catch {
      return { ok: false, error: 'sub add returned invalid JSON' };
    }
  }
  const explicit = /\bid[=:]\s*([A-Za-z0-9._-]+)/i.exec(trimmed);
  if (explicit) return { ok: true, id: explicit[1] };
  // Only accept a token after created/added if it looks like an identifier (contains a digit or hyphen/underscore)
  const created = /^(?:created|added)(?:\s+subscription)?\s+([A-Za-z0-9._-]+)\b/i.exec(trimmed);
  if (created && /[\d_-]/.test(created[1])) return { ok: true, id: created[1] };
  if (/^[A-Za-z0-9._-]{1,64}$/.test(trimmed) && /[\d_-]/.test(trimmed)) return { ok: true, id: trimmed };
  return { ok: true, id: null };
}

/** Compare existing subscription filter against configured `from` / `filter` without exposing values. */
function describeFilterDiff(existing: ParsedSubscription, wantFrom: FromConfig, wantFilter: string | null): string | null {
  const diffs: string[] = [];
  const exFrom = [...(existing.from ?? [])].map(x => x.toLowerCase()).sort();
  const exFilter = existing.filter ?? null;

  // Existing "no from= and no filter" equals configured `from: "*"` (with no filter)
  if (wantFrom.kind === 'all') {
    if (exFrom.length > 0) diffs.push('from differs');
  } else if (wantFrom.kind === 'patterns') {
    const desFrom = [...wantFrom.patterns].sort();
    if (exFrom.join(',') !== desFrom.join(',')) diffs.push('from differs');
  } else {
    // wantFrom.kind === 'none' (filter-only)
    if (exFrom.length > 0) diffs.push('from differs');
  }

  if (exFilter !== wantFilter) {
    diffs.push('filter differs');
  }
  return diffs.length ? diffs.join('; ') : null;
}

/**
 * Ensure a single enabled mail source has a matching `#imap` forward subscription.
 * Never deletes or edits an existing subscription; never creates a duplicate when `sub list`
 * fails, is empty/unrecognized, misses a previously saved `subscription` id, or matches only
 * with different folder letter case.
 */
export async function ensureMailSubscription(
  store: Store,
  src: SourceRow,
  target: string,
  io: ConnectorIO,
  localRealm: string | null,
  log: (m: string) => void = () => {},
  isCancelled: () => boolean = () => false,
): Promise<EnsureSubResult> {
  const settings = (src.settings ?? {}) as Record<string, unknown>;
  const imapAgent = typeof settings.imap_agent === 'string' ? settings.imap_agent.trim() : '';
  const rawFolder = typeof settings.folder === 'string' ? settings.folder.trim() : '';
  if (!imapAgent || !rawFolder) {
    const error = 'mail subscription: source needs imap_agent and folder';
    await setMailSubError(store, src.name, error);
    return { status: 'refused', error };
  }

  let folder: string;
  let validTarget: string;
  let wantFrom: FromConfig;
  let wantFilter: string | null;
  try {
    folder = validateFolder(rawFolder);
    validTarget = validateTarget(target);
    wantFrom = validateFromConfig(settings.from);
    wantFilter = validateFilterRegex(settings.filter);
  } catch (e) {
    const error = (e as Error).message;
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'refused', error };
  }

  if (isCancelled()) return { status: 'error', error: 'cancelled' };

  // 1. Always list first; if listing fails, do nothing and record the error.
  let listBody: string;
  try {
    const res = await io.call(imapAgent, 'sub list', 30000);
    listBody = res.body;
  } catch (e) {
    const error = `sub list failed: ${(e as Error).message}`;
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: sub list failed`);
    return { status: 'error', error };
  }

  if (isCancelled()) return { status: 'error', error: 'cancelled' };

  // 2. Parse defensively; if empty or unclear, create nothing and record the error.
  const parsed = parseSubList(listBody);
  if (!parsed.ok) {
    await setMailSubError(store, src.name, parsed.error);
    log(`mail subscription ${src.name}: ${parsed.error}`);
    return { status: 'error', error: parsed.error };
  }

  const names = new LocalNames(localRealm ?? '');
  const targetNormFolder = normFolder(folder);
  const forTarget = parsed.subscriptions.filter(sub => names.same(sub.target, validTarget));

  // 3. Reuse any existing subscription matching folder and target (whoever created it).
  const existing = forTarget.find(sub => normFolder(sub.folder) === targetNormFolder);
  if (existing) {
    if (settings.subscription !== existing.id) {
      await store.sources.update(src.name, { settings: { ...settings, subscription: existing.id } });
    }
    await setMailSubError(store, src.name, null);
    const diff = describeFilterDiff(existing, wantFrom, wantFilter);
    if (diff) {
      log(`mail subscription ${src.name}: reusing ${existing.id} (${diff}; unchanged)`);
    }
    return { status: 'reused', id: existing.id, ...(diff ? { diff } : {}) };
  }

  // 4. Case-only folder mismatch: create nothing and report it.
  const caseOnly = forTarget.find(sub => sub.folder.toLowerCase() === folder.toLowerCase());
  if (caseOnly) {
    const error = `existing subscription ${caseOnly.id} differs only in folder letter case; refusing to create duplicate`;
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'refused', error };
  }

  // 4b. Unknown local realm: keep M27 (never equate bare vs @realm), but refuse to create a
  //     duplicate if a listed subscription on the same folder (ignoring case) has the same base
  //     target and is not provably another realm.
  if (!names.realm) {
    const tParsed = parseName(validTarget);
    const ambiguous = parsed.subscriptions.find(sub => {
      if (sub.folder.toLowerCase() !== folder.toLowerCase()) return false;
      const sParsed = parseName(sub.target);
      if (sParsed.base !== tParsed.base) return false;
      if (sParsed.realm !== null && tParsed.realm !== null && sParsed.realm !== tParsed.realm) return false;
      return true;
    });
    if (ambiguous) {
      const error = `existing subscription ${ambiguous.id} has the same base target on this folder but local realm is unknown; set AGENT_BUS_REALM or record the subscription id`;
      await setMailSubError(store, src.name, error);
      log(`mail subscription ${src.name}: ${error}`);
      return { status: 'refused', error };
    }
  }

  // 5. If source already has a saved subscription id that is missing from sub list, create nothing.
  const savedId = typeof settings.subscription === 'string' ? settings.subscription.trim() : '';
  if (savedId) {
    const error = `saved subscription ${savedId} is not visible in sub list; refusing to create duplicate`;
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'refused', error };
  }

  // 6. Create only when sender patterns, filter, or explicit from: "*" are configured.
  if (wantFrom.kind === 'none' && !wantFilter) {
    const error = 'refused to create mail subscription: configure sender patterns (`from`), a `filter` regex, or `from: "*"` for all mail in the folder';
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'refused', error };
  }

  const cmd = buildSubAddCommand({ target: validTarget, folder, from: wantFrom, filter: wantFilter });
  let addBody: string;
  try {
    const addRes = await io.call(imapAgent, cmd, 30000);
    addBody = addRes.body;
  } catch (e) {
    const error = `sub add failed: ${(e as Error).message}`;
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: sub add failed`);
    return { status: 'error', error };
  }

  if (isCancelled()) return { status: 'error', error: 'cancelled' };

  const addParsed = parseSubAddResponse(addBody);
  if (!addParsed.ok) {
    await setMailSubError(store, src.name, addParsed.error);
    log(`mail subscription ${src.name}: ${addParsed.error}`);
    return { status: 'error', error: addParsed.error };
  }

  let createdId = addParsed.id;
  if (!createdId) {
    // Confirm with a second `sub list` when no id could be read clearly from `sub add`.
    try {
      const confirmRes = await io.call(imapAgent, 'sub list', 30000);
      const confirmParsed = parseSubList(confirmRes.body);
      if (confirmParsed.ok) {
        const found = confirmParsed.subscriptions.find(
          sub => normFolder(sub.folder) === targetNormFolder && names.same(sub.target, validTarget),
        );
        if (found) createdId = found.id;
      }
    } catch { /* fall through to error below */ }
  }

  if (!createdId) {
    const error = 'sub add returned no clear id and confirmation sub list did not show the subscription';
    await setMailSubError(store, src.name, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'error', error };
  }

  if (settings.subscription !== createdId) {
    await store.sources.update(src.name, { settings: { ...settings, subscription: createdId } });
  }
  await setMailSubError(store, src.name, null);
  log(`mail subscription ${src.name}: created ${createdId}`);
  return { status: 'created', id: createdId };
}

/** Run `ensureMailSubscription` for every enabled mail source. Never throws. */
export async function ensureMailSubscriptions(
  store: Store,
  target: string,
  io: ConnectorIO,
  localRealm: string | null,
  log: (m: string) => void = () => {},
  isCancelled: () => boolean = () => false,
): Promise<Map<string, EnsureSubResult>> {
  const results = new Map<string, EnsureSubResult>();
  for (const src of await store.sources.list()) {
    if (isCancelled()) break;
    if (src.connector !== 'mail' || !src.enabled) continue;
    try {
      results.set(src.name, await ensureMailSubscription(store, src, target, io, localRealm, log, isCancelled));
    } catch (e) {
      const error = (e as Error).message;
      log(`mail subscription ${src.name}: ${error}`);
      results.set(src.name, { status: 'error', error });
    }
  }
  return results;
}
