// Secrets: the scan of arriving text, the exclude list, setting validation and the redacting logger
// (Secrets.md, H35, H51). Simple on purpose: it catches the obvious, not everything.

/** Bump when PATTERNS change: stored items with an older version get a free re-scan job. */
// Adding the new mmx_ prefix did not raise this: no mmx_ token existed before this release, so stored items cannot hold one.
export const PATTERNS_VERSION = 2;

interface Pattern { kind: string; re: RegExp; group?: number }

const PATTERNS: Pattern[] = [
  { kind: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: 'memex-token', re: /\b(?:mmx|mx)_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}/g },
  { kind: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{10,}/g },
  { kind: 'openai-style-key', re: /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{20,}/g },
  { kind: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
  { kind: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g },
  { kind: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'google-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'telegram-bot-token', re: /\b[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}\b/g },
  { kind: 'stripe-key', re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { kind: 'url-credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{4,})@/gi, group: 1 },
  // "password: value", "api_key = value" lines: only the value is masked
  { kind: 'assigned-secret', re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']?([^\s"'`,;]{6,})/gi, group: 1 },
];

/** Values that only look like assignments: placeholders and references to a name, not a value. */
const PLACEHOLDER = /^(?:\*+|x{4,}|\.\.\.|<[^>]+>|\$\{?[A-Z_][A-Z0-9_]*\}?|%[A-Z_]+%|changeme|example|your[_-]?\w*|null|none|true|false|redacted|\[secret:[a-z-]+\])$/i;

export interface ScanHit { kind: string; start: number; end: number }
export interface ScanResult { masked: string; hits: ScanHit[]; held: boolean; version: number }

export function scanText(text: string): ScanResult {
  const hits: ScanHit[] = [];
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    for (const m of text.matchAll(p.re)) {
      const value = p.group ? m[p.group] : m[0];
      if (!value || PLACEHOLDER.test(value)) continue;
      const start = (m.index ?? 0) + (p.group ? m[0].indexOf(value) : 0);
      hits.push({ kind: p.kind, start, end: start + value.length });
    }
  }
  // drop overlaps: keep the first and longest
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: ScanHit[] = [];
  for (const h of hits) if (!kept.length || h.start >= kept[kept.length - 1].end) kept.push(h);
  let masked = '';
  let at = 0;
  for (const h of kept) { masked += text.slice(at, h.start) + `[secret:${h.kind}]`; at = h.end; }
  masked += text.slice(at);
  return { masked, hits: kept, held: kept.length > 0, version: PATTERNS_VERSION };
}

// ---- the exclude list for folders (Secrets.md §4), applied by the folder connector ----

export const DEFAULT_EXCLUDES = [
  '.env', '.env.*', '*.pem', '*.key', '*.p12', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', '.npmrc', '.netrc', '.pgpass',
  '.git/', '.ssh/', '.gnupg/', 'secrets/', '.claude*/', '.aws/', '.kube/', 'credentials.json',
];

function globToRe(g: string): RegExp {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
}

/** True if any segment of the path matches the list: a name pattern on files, "dir/" on any directory. */
export function excluded(path: string, list: string[] = DEFAULT_EXCLUDES): boolean {
  const segs = path.split('/').filter(Boolean);
  for (const pat of list) {
    if (pat.endsWith('/')) {
      const inner = pat.slice(0, -1);
      if (inner.includes('/')) { if (('/' + segs.join('/') + '/').includes('/' + inner + '/')) return true; continue; }
      const re = globToRe(inner);
      if (segs.slice(0, -1).some(s => re.test(s))) return true;
    } else {
      const re = globToRe(pat);
      if (segs.length && re.test(segs[segs.length - 1])) return true;
    }
  }
  return false;
}

// ---- settings: a setting may name a secret, never hold one ----

function entropy(s: string): number {
  const f = new Map<string, number>();
  for (const c of s) f.set(c, (f.get(c) ?? 0) + 1);
  let e = 0;
  for (const n of f.values()) { const p = n / s.length; e -= p * Math.log2(p); }
  return e;
}

/** Rejects a value-shaped string: a known secret format, or a long random-looking token. */
export function settingLooksLikeSecret(value: unknown): boolean {
  if (typeof value !== 'string') return value !== null && typeof value === 'object' ? scanText(JSON.stringify(value)).held : false;
  if (scanText(value).held) return true;
  const v = value.trim();
  if (v.length < 20 || /\s/.test(v)) return false;
  if (/^(?:[a-z]+:\/\/|\/|~\/|#|\.\.?\/)/i.test(v) && !/[?&](?:key|token|secret)=/i.test(v)) return false; // URLs, paths, bus names
  if (/^[A-Z][A-Z0-9_]+$/.test(v)) return false; // an environment variable name
  return /[A-Za-z]/.test(v) && /[0-9]/.test(v) && entropy(v) > 3.5;
}

export function validateSettings(settings: Record<string, unknown>): string[] {
  const bad: string[] = [];
  for (const [k, v] of Object.entries(settings)) {
    if (settingLooksLikeSecret(v)) bad.push(k);
    else if (v && typeof v === 'object') for (const x of Object.values(v as object)) if (settingLooksLikeSecret(x)) { bad.push(k); break; }
  }
  return bad;
}

// ---- the redacting logger ----

export function redact(line: string, max = 300): string {
  const m = scanText(line).masked;
  return m.length > max ? m.slice(0, max) + '…' : m;
}

export function makeLogger(prefix: string, write: (s: string) => void = s => process.stderr.write(s + '\n')) {
  return (msg: string) => write(`${new Date().toISOString()} ${prefix} ${redact(msg)}`);
}
