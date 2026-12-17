// Mail forward subscription management (M5, H63, Q9, D49):
// At startup (when `mail_manage_subscription` is enabled), ensure each enabled mail source has
// an #imap/* forward subscription matching its folder and target (#memex/mail.in).
// - Reuses any existing subscription for the same folder and target (whoever created it),
//   reporting any filter difference without editing or deleting it.
// - Creates one only when `sub list` is clearly understood and no matching subscription exists,
//   and only when sender patterns (`from`) or a regex `filter` are configured.
// - Never deletes or edits a subscription it did not create, never creates duplicates, and never
//   blocks startup or catch-up on failure.
import type { Store } from '../storage/db.js';
import type { SourceRow } from '../storage/sources.js';
import type { ConnectorIO } from './contract.js';
import { LocalNames } from '../bus/names.js';

export interface ParsedSubscription {
  id: string;
  folder: string;
  target: string;
  creator?: string;
  from?: string[];
  filter?: string;
}

export type SubListParseResult =
  | { ok: true; subscriptions: ParsedSubscription[] }
  | { ok: false; error: string };

export type EnsureSubResult =
  | { status: 'reused'; id: string; diff?: string }
  | { status: 'created'; id: string | null }
  | { status: 'refused'; error: string }
  | { status: 'error'; error: string };

const TARGET_RE = /^#[A-Za-z0-9._/@-]+$/;
const FOLDER_RE = /^[A-Za-z0-9._/+-]{1,128}$/;
const SENDER_PATTERN_RE = /^(?:\*|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+)@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const MAX_FROM_PATTERNS = 20;
const MAX_FILTER_LEN = 200;

/** Validate a bus target name (no whitespace, control chars, or flag injection). */
export function validateTarget(target: string): string {
  const t = target.trim();
  if (!t || !TARGET_RE.test(t) || t.includes('--')) {
    throw new Error(`invalid subscription target: ${JSON.stringify(target)}`);
  }
  return t;
}

/** Validate an IMAP folder name before building a `sub add` command (no arg/flag injection). */
export function validateFolder(folder: string): string {
  const f = folder.trim();
  if (!f || f.startsWith('-') || !FOLDER_RE.test(f)) {
    throw new Error(`invalid mail folder name: ${JSON.stringify(folder)}`);
  }
  return f;
}

/** Validate and normalise sender patterns (`user@domain` or `*@domain`, at most 20). */
export function validateFromPatterns(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === '') return [];
  const items = Array.isArray(raw)
    ? raw.map(x => String(x ?? '').trim())
    : typeof raw === 'string'
      ? raw.split(',').map(x => x.trim())
      : null;
  if (!items) throw new Error('mail source `from` must be a list of sender patterns or comma-separated string');
  const cleaned = items.filter(Boolean);
  if (cleaned.length > MAX_FROM_PATTERNS) {
    throw new Error(`mail source \`from\` has ${cleaned.length} patterns (max ${MAX_FROM_PATTERNS})`);
  }
  const out: string[] = [];
  for (const p of cleaned) {
    if (!SENDER_PATTERN_RE.test(p)) {
      throw new Error(`invalid sender pattern in \`from\`: ${JSON.stringify(p)} (expected user@domain or *@domain)`);
    }
    const low = p.toLowerCase();
    if (!out.includes(low)) out.push(low);
  }
  return out;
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
  try { new RegExp(pat, 'imsu'); } catch (e) { throw new Error(`invalid mail source \`filter\` regex: ${(e as Error).message}`); }
  return pat;
}

/** Build the `#imap` `sub add` command after validating every argument. */
export function buildSubAddCommand(opts: { target: string; folder: string; from: string[]; filter: string | null }): string {
  const target = validateTarget(opts.target);
  const folder = validateFolder(opts.folder);
  const from = validateFromPatterns(opts.from);
  const filter = validateFilterRegex(opts.filter);
  if (!from.length && !filter) {
    throw new Error('refused to create mail subscription without sender patterns (`from`) or `filter`');
  }
  const parts = ['sub', 'add', target];
  if (from.length) parts.push(`from=${from.join(',')}`);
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
 * Because the exact live text format is not yet captured, this parser accepts:
 *   - Explicit empty responses ("no subscriptions", "none", "0 subscriptions", "[]")
 *   - JSON arrays or `{ subscriptions: [...] }`
 *   - Structured key=value or key: value lines containing id, target, and folder
 * If the response is non-empty and cannot be clearly understood, returns `{ ok: false }` so the
 * caller creates NOTHING (preventing duplicate subscriptions).
 */
export function parseSubList(body: string): SubListParseResult {
  const trimmed = body.trim();
  if (!trimmed || /^(?:no subscriptions?\.?|none\.?|0 subscriptions?\.?|\[\])$/i.test(trimmed)) {
    return { ok: true, subscriptions: [] };
  }

  // 1. JSON format (array or { subscriptions: [...] })
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : null;
      if (!arr) return { ok: false, error: 'unrecognized sub list JSON: expected array or { subscriptions }' };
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
        const filter = typeof item.filter === 'string' && item.filter.trim() ? item.filter.trim().replace(/^\/|\/$/g, '') : undefined;
        const creator = typeof item.creator === 'string' && item.creator.trim() ? item.creator.trim() : undefined;
        out.push({ id, folder, target, ...(creator ? { creator } : {}), ...(from?.length ? { from } : {}), ...(filter ? { filter } : {}) });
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
    // Skip obvious summary/header lines like "Subscriptions (2):" or "ID  FOLDER  TARGET ..."
    if (/^subscriptions?(?:\s*\(\d+\))?:?$/i.test(line)) continue;
    if (/^id\s+folder\s+target\b/i.test(line) || /^[-=]{3,}$/.test(line)) continue;

    const idMatch = /\bid[=:]\s*(\S+)/i.exec(line) ?? /^([A-Za-z0-9._-]+)(?:\s|:)/.exec(line);
    const folderMatch = /\bfolder[=:]\s*(\S+)/i.exec(line) ?? /--folder\s+(\S+)/i.exec(line);
    const targetMatch = /\btarget[=:]\s*(#\S+)/i.exec(line) ?? /(?:^|\s)(#[A-Za-z0-9._/@-]+)(?:\s|$)/.exec(line);
    if (!idMatch || !folderMatch || !targetMatch) {
      return { ok: false, error: `unrecognized sub list line: ${line.slice(0, 120)}` };
    }
    const id = idMatch[1].replace(/[,;:]$/, '');
    const folder = folderMatch[1].replace(/[,;]$/, '');
    const target = targetMatch[1].replace(/[,;]$/, '');
    const fromMatch = /\bfrom[=:]\s*(\S+)/i.exec(line);
    const filterMatch = /\bfilter[=:]\s*(\/[^/\s]+\/|\S+)/i.exec(line) ?? /(?:^|\s)\/([^/\s]+)\/(?:\s|$)/.exec(line);
    const creatorMatch = /\bcreator[=:]\s*(\S+)/i.exec(line);
    const from = fromMatch ? parseFromList(fromMatch[1].replace(/[,;]$/, '')) : undefined;
    const rawFilter = filterMatch ? filterMatch[1].replace(/[,;]$/, '') : undefined;
    const filter = rawFilter && rawFilter !== '-' && rawFilter !== '(none)' ? rawFilter.replace(/^\/|\/$/g, '') : undefined;
    const creator = creatorMatch ? creatorMatch[1].replace(/[,;]$/, '') : undefined;
    out.push({ id, folder, target, ...(creator ? { creator } : {}), ...(from?.length ? { from } : {}), ...(filter ? { filter } : {}) });
  }

  if (!out.length) {
    return { ok: false, error: `unrecognized sub list response: ${trimmed.slice(0, 120)}` };
  }
  return { ok: true, subscriptions: out };
}

/** Extract the subscription id returned by `#imap` `sub add`. */
export function parseSubAddId(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && (typeof obj.id === 'string' || typeof obj.id === 'number')) return String(obj.id).trim() || null;
    } catch { /* fall through */ }
  }
  const m = /\bid[=:]\s*([A-Za-z0-9._-]+)/i.exec(trimmed)
    ?? /\b(?:created|added|subscription)\s+(?:id\s+)?([A-Za-z0-9._-]+)/i.exec(trimmed);
  if (m) return m[1];
  if (/^[A-Za-z0-9._-]{1,64}$/.test(trimmed)) return trimmed;
  return null;
}

function describeFilterDiff(existing: ParsedSubscription, wantFrom: string[], wantFilter: string | null): string | null {
  const diffs: string[] = [];
  const exFrom = [...(existing.from ?? [])].map(x => x.toLowerCase()).sort();
  const desFrom = [...wantFrom].map(x => x.toLowerCase()).sort();
  if (exFrom.join(',') !== desFrom.join(',')) {
    diffs.push(`from differs (live=${exFrom.join(',') || 'none'}, configured=${desFrom.join(',') || 'none'})`);
  }
  const exFilter = existing.filter ?? null;
  if (exFilter !== wantFilter) {
    diffs.push(`filter differs (live=${exFilter ?? 'none'}, configured=${wantFilter ?? 'none'})`);
  }
  return diffs.length ? diffs.join('; ') : null;
}

/**
 * Ensure a single enabled mail source has a matching `#imap` forward subscription.
 * Never deletes or edits an existing subscription; never creates a duplicate when `sub list`
 * fails or cannot be parsed.
 */
export async function ensureMailSubscription(
  store: Store,
  src: SourceRow,
  target: string,
  io: ConnectorIO,
  localRealm: string | null,
  log: (m: string) => void = () => {},
): Promise<EnsureSubResult> {
  const settings = (src.settings ?? {}) as Record<string, unknown>;
  const imapAgent = typeof settings.imap_agent === 'string' ? settings.imap_agent.trim() : '';
  const rawFolder = typeof settings.folder === 'string' ? settings.folder.trim() : '';
  if (!imapAgent || !rawFolder) {
    const error = 'mail subscription: source needs imap_agent and folder';
    await store.sources.ran(src.name, {}, error);
    return { status: 'refused', error };
  }

  let folder: string;
  let validTarget: string;
  let wantFrom: string[];
  let wantFilter: string | null;
  try {
    folder = validateFolder(rawFolder);
    validTarget = validateTarget(target);
    wantFrom = validateFromPatterns(settings.from);
    wantFilter = validateFilterRegex(settings.filter);
  } catch (e) {
    const error = (e as Error).message;
    await store.sources.ran(src.name, {}, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'refused', error };
  }

  // 1. Always list first; if listing fails, do nothing and record the error.
  let listBody: string;
  try {
    const res = await io.call(imapAgent, 'sub list', 30000);
    listBody = res.body;
  } catch (e) {
    const error = `sub list failed: ${(e as Error).message}`;
    await store.sources.ran(src.name, {}, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'error', error };
  }

  // 2. Parse defensively; if unclear, create nothing and record the error.
  const parsed = parseSubList(listBody);
  if (!parsed.ok) {
    await store.sources.ran(src.name, {}, parsed.error);
    log(`mail subscription ${src.name}: ${parsed.error}`);
    return { status: 'error', error: parsed.error };
  }

  // 3. Reuse any existing subscription matching folder and target (whoever created it).
  const targetNormFolder = normFolder(folder);
  const names = new LocalNames(localRealm ?? '');
  const existing = parsed.subscriptions.find(
    sub => normFolder(sub.folder) === targetNormFolder && names.same(sub.target, validTarget),
  );
  if (existing) {
    if (settings.subscription !== existing.id) {
      await store.sources.update(src.name, { settings: { ...settings, subscription: existing.id } });
    }
    const diff = describeFilterDiff(existing, wantFrom, wantFilter);
    if (diff) {
      log(`mail subscription ${src.name}: reusing ${existing.id} (${diff}; unchanged)`);
    }
    return { status: 'reused', id: existing.id, ...(diff ? { diff } : {}) };
  }

  // 4. Create only when sender patterns or filter are configured (never forward whole folder).
  if (!wantFrom.length && !wantFilter) {
    const error = 'refused to create mail subscription without sender patterns (`from`) or `filter`';
    await store.sources.ran(src.name, {}, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'refused', error };
  }

  const cmd = buildSubAddCommand({ target: validTarget, folder, from: wantFrom, filter: wantFilter });
  try {
    const addRes = await io.call(imapAgent, cmd, 30000);
    const id = parseSubAddId(addRes.body);
    if (id && settings.subscription !== id) {
      await store.sources.update(src.name, { settings: { ...settings, subscription: id } });
    }
    log(`mail subscription ${src.name}: created ${id ?? '(id unknown)'} for ${folder} -> ${validTarget}`);
    return { status: 'created', id };
  } catch (e) {
    const error = `sub add failed: ${(e as Error).message}`;
    await store.sources.ran(src.name, {}, error);
    log(`mail subscription ${src.name}: ${error}`);
    return { status: 'error', error };
  }
}

/** Run `ensureMailSubscription` for every enabled mail source. Never throws. */
export async function ensureMailSubscriptions(
  store: Store,
  target: string,
  io: ConnectorIO,
  localRealm: string | null,
  log: (m: string) => void = () => {},
): Promise<Map<string, EnsureSubResult>> {
  const results = new Map<string, EnsureSubResult>();
  for (const src of await store.sources.list()) {
    if (src.connector !== 'mail' || !src.enabled) continue;
    try {
      results.set(src.name, await ensureMailSubscription(store, src, target, io, localRealm, log));
    } catch (e) {
      const error = (e as Error).message;
      log(`mail subscription ${src.name}: ${error}`);
      results.set(src.name, { status: 'error', error });
    }
  }
  return results;
}
