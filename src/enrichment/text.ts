// Enrichment: text helpers with no model: fingerprints for near copies, chunks for vectors, explicit links.
import { contentHash } from '../core/hash.js';

const WORD = /[\p{L}\p{N}]+/gu;

export function words(text: string): string[] { return (text.toLowerCase().match(WORD) ?? []); }

/** 64-bit SimHash over 3-word shingles: near copies differ in few bits (D40: dedup by text fingerprints). */
export function simhash(text: string): bigint {
  const w = words(text);
  const shingles = w.length < 3 ? [w.join(' ')] : w.slice(0, -2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  const acc = new Array<number>(64).fill(0);
  for (const s of shingles) {
    const h = BigInt('0x' + contentHash(s));
    for (let b = 0; b < 64; b++) acc[b] += (h >> BigInt(b)) & 1n ? 1 : -1;
  }
  let out = 0n;
  for (let b = 0; b < 64; b++) if (acc[b] > 0) out |= 1n << BigInt(b);
  return out;
}

/** Chunks of about `size` characters on paragraph or sentence borders. */
export function chunk(text: string, size = 1500, max = 16): string[] {
  const t = text.replace(/\r/g, '').trim();
  if (!t) return [];
  if (t.length <= size) return [t];
  const parts = t.split(/\n{2,}|(?<=[.!?])\s+(?=[A-ZА-Я0-9#\-*])/u);
  const out: string[] = [];
  let cur = '';
  for (const p of parts) {
    if (cur && (cur.length + p.length + 1) > size) { out.push(cur); cur = ''; }
    if (p.length > size) { for (let i = 0; i < p.length; i += size) out.push(p.slice(i, i + size)); continue; }
    cur = cur ? `${cur}\n${p}` : p;
    if (out.length >= max) break;
  }
  if (cur && out.length < max) out.push(cur);
  return out.slice(0, max);
}

/** Explicit links: [[wikilinks]] (as page names) and web addresses. */
export function explicitLinks(text: string): { wikilinks: string[]; urls: string[] } {
  const wikilinks = [...new Set([...text.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)].map(m => m[1].trim()))];
  const urls = [...new Set([...text.matchAll(/https?:\/\/[^\s<>()"'\]]+/g)].map(m => m[0].replace(/[.,;:!?]+$/, '')))];
  return { wikilinks, urls };
}

export function hamming(a: bigint, b: bigint): number {
  let x = BigInt.asUintN(64, a ^ b), n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}
