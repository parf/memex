// Core: the canonical form of a web address, so the same page has one item whichever source it came
// through (H45): lower-case scheme and host, no fragment, no tracking parameters, no default port,
// no trailing slash except the root.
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
