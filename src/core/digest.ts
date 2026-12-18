// M44 (D66): an item's digest, its quintessence for the second vector set: the title, the AI title and summary,
// the tags (a person's picks included) and the names of the owner's accepted IDEAs. Categories stay out (broad, and
// already filters). No digest without a summary: such an item is found by its body only. Definitions only, no I/O.
import { createHash } from 'node:crypto';

/** Bump when the digest's text changes shape: a digest is then embedded again the next time its job runs. */
export const DIGEST_FORMAT = 'digest@1';
/** A digest is one short embedding input. */
export const DIGEST_MAX_CHARS = 2000;

interface DigestSource { title: string; extra: unknown }

const clean = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/** The digest text, or null when the item has no summary yet. `ideas`: names of the owner's accepted IDEAs. */
export function digestText(it: DigestSource, ideas: string[] = []): string | null {
  const sum = (it.extra as { enrich?: { summarize?: { title?: unknown; summary?: unknown; tags?: unknown } } } | null)?.enrich?.summarize;
  const summary = clean(sum?.summary);
  if (!summary) return null;
  const title = clean(it.title), aiTitle = clean(sum?.title);
  const tags = Array.isArray(sum?.tags) ? [...new Set(sum!.tags.map(clean).filter(Boolean))] : [];
  const names = [...new Set(ideas.map(clean).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const lines = [
    title,
    ...(aiTitle && aiTitle.toLowerCase() !== title.toLowerCase() ? [aiTitle] : []),
    summary,
    ...(tags.length ? [`Tags: ${tags.join(', ')}`] : []),
    ...(names.length ? [`IDEAs: ${names.join(', ')}`] : []),
  ].filter(Boolean);
  return lines.join('\n').slice(0, DIGEST_MAX_CHARS);
}

/** What a stored digest was made from: the format and the text. An unchanged hash is not embedded again. */
export function digestHash(text: string): string {
  return createHash('sha256').update(`${DIGEST_FORMAT}\n${text}`).digest('hex');
}
