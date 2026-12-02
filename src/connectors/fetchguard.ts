// Connectors: memex's own check of an address before it asks #fetch (H32). #fetch has the full guard
// (resolve once, check every address, again after each redirect); this refuses the obvious cases
// early: non-web schemes, private, loopback, link-local and tailnet (CGNAT) ranges, local names.
import { canonicalUrl } from '../core/url.js';

function ipv4Private(h: string): boolean {
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

function ipv6Private(h: string): boolean {
  const x = h.replace(/^\[|\]$/g, '').toLowerCase();
  if (!x.includes(':')) return false;
  return x === '::1' || x === '::' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^::ffff:/.test(x) || x.startsWith('fd7a:115c:a1e0');
}

export function addressAllowed(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const url = canonicalUrl(raw);
  if (!url) return { ok: false, reason: 'not a web address' };
  const u = new URL(url);
  const h = u.hostname;
  if (u.username || u.password) return { ok: false, reason: 'address carries credentials' };
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home|arpa|ts\.net)$/.test(h) || !h.includes('.') && !h.includes(':'))
    return { ok: false, reason: 'local name' };
  if (ipv4Private(h) || ipv6Private(h)) return { ok: false, reason: 'private or local address' };
  return { ok: true, url };
}
