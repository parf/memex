// Syndication (Syndication.md): the owner's newest items as RSS 2.0. Each entry carries the AI title
// and summary and a link to the Item screen; no item body, no remote content.

import { bodySnippet } from '../models/guard.js';
import { displaySourceTitle } from '../core/sources.js';
import { safeHttpUrl, shortUrl } from '../core/url.js';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

interface FeedHit { id: number; title: string; ai_title?: string | null; title_by_person?: boolean; kind: string; source: string; source_title?: string | null; url?: string | null; created_at: string; summary?: string | null; extra?: any; snippet?: string; body?: string }

export function rss(title: string, base: string, items: FeedHit[]): string {
  const entries = items.map(it => {
    const typed = Boolean(it.title_by_person || it.extra?.title_by_person || it.extra?.link?.title);
    const t = (typed ? it.title : (it.ai_title ?? it.extra?.enrich?.summarize?.title ?? it.title)) || '(no title)';
    const sum = (it.summary || it.extra?.enrich?.summarize?.summary || it.snippet || bodySnippet(it.body, t, 240)).trim();
    const safeOrig = safeHttpUrl(it.url);
    const desc = safeOrig ? `${sum}${sum ? ' — ' : ''}${shortUrl(safeOrig)}` : sum;
    const link = `${base}/item/${it.id}`;
    return `<item><title>${esc(t)}</title><link>${esc(link)}</link><guid isPermaLink="false">memex-${it.id}</guid>` +
      `<pubDate>${new Date(it.created_at).toUTCString()}</pubDate><category>${esc(it.kind)}</category><category>${esc(displaySourceTitle(it.source, it.source_title))}</category>` +
      `<description>${esc(desc)}</description></item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0"><channel><title>${esc(title)}</title><link>${esc(base)}/</link>` +
    `<description>${esc(title)}: newest items</description>\n${entries}\n</channel></rss>\n`;
}
