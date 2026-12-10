// Core: the canonical form of a web address, so the same page has one item whichever source it came
// through (H45): lower-case scheme and host, no fragment, no tracking parameters, no default port,
// no trailing slash except the root.
import { domainToUnicode } from 'node:url';

const TRACKING = /^(utm_[a-z]+|gclid|fbclid|mc_cid|mc_eid|igshid|ref|ref_src|yclid|_hsenc|_hsmi|mkt_tok)$/i;

export function canonicalUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, '');
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
  const keep = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  u.search = keep.length ? '?' + new URLSearchParams(keep).toString() : '';
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString();
}

export function isUrl(s: string): boolean { return canonicalUrl(s) !== null && /^https?:\/\/\S+$/i.test(s.trim()); }

/** Only http(s) URLs are safe to render as links (never javascript:, data:, etc.). */
export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Shorten an http(s) URL middle-out to ~max chars: drop scheme and www., keep the full host
 * (IDN shown as Unicode), keep the last path segment + short query with an ellipsis in the middle.
 */
export function shortUrl(raw: string, max = 48): string {
  const safe = safeHttpUrl(raw);
  if (!safe) return String(raw ?? '').trim().slice(0, max);
  const u = new URL(safe);
  const unicodeHost = domainToUnicode(u.hostname) || u.hostname;
  const host = unicodeHost.replace(/^www\./i, '') + (u.port ? `:${u.port}` : '');
  const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
  const query = u.search;
  const full = `${host}${path}${query}`;
  if (full.length <= max) return full;

  const segs = path.split('/').filter(Boolean);
  const lastSeg = segs.length ? `/${segs[segs.length - 1]}` : '';
  const tailRaw = `${lastSeg}${query}`;
  if (!tailRaw) return host;
  const sep = segs.length > 1 ? '/…' : '';
  if (host.length + sep.length + tailRaw.length <= max) {
    return `${host}${sep}${tailRaw}`;
  }
  const tailBudget = Math.max(8, max - host.length - sep.length);
  const clippedTail = tailRaw.length > tailBudget
    ? `${tailRaw.slice(0, Math.max(4, tailBudget - 1))}…`
    : tailRaw;
  return `${host}${sep}${clippedTail}`;
}
