// Mail connector: turns one forward from an #imap/* agent into a candidate item (Connectors.md, Ingest.md).
// The forward body is one warning line, then the raw RFC 822 mail.
import PostalMime from 'postal-mime';
import { contentHash } from '../core/hash.js';
import type { NewItem } from '../storage/db.js';

export function splitForward(body: string): string {
  // the first line is the agent's untrusted-content warning; the raw mail starts after it
  const nl = body.indexOf('\n');
  const first = nl >= 0 ? body.slice(0, nl) : body;
  return /untrusted content/i.test(first) ? body.slice(nl + 1) : body;
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

export async function mailToItem(forwardBody: string, maxOriginalBytes: number): Promise<NewItem> {
  const raw = splitForward(forwardBody);
  const bytes = new TextEncoder().encode(raw);
  const hash = contentHash(bytes);
  const mail = await PostalMime.parse(raw);
  const text = (mail.text && mail.text.trim()) || (mail.html ? htmlToText(mail.html) : '');
  const from = mail.from ? (mail.from.name ? `${mail.from.name} <${mail.from.address}>` : mail.from.address ?? '') : '';
  const messageId = (mail.messageId ?? '').trim();
  return {
    kind: 'mail',
    source: 'mail',
    sourceKey: messageId || `hash:${hash}`,
    contentHash: hash,
    title: (mail.subject ?? '').trim() || '(no subject)',
    body: text,
    author: from || null,
    sentAt: mail.date ? new Date(mail.date).toISOString() : null,
    extra: {
      message_id: messageId || null,
      to: (mail.to ?? []).map(a => a.address).filter(Boolean),
      attachments: (mail.attachments ?? []).map(a => ({ name: a.filename, type: a.mimeType, size: a.content ? (a.content as ArrayBuffer).byteLength : null })),
      auth_results: headerValue(raw, 'Authentication-Results'),
    },
    original: { bytes: bytes.length > maxOriginalBytes ? bytes.slice(0, maxOriginalBytes) : bytes, truncated: bytes.length > maxOriginalBytes },
    firstJob: 'triage',
  };
}

function headerValue(raw: string, name: string): string | null {
  const head = raw.split(/\r?\n\r?\n/, 1)[0];
  const m = head.match(new RegExp(`^${name}:([^\\n]*(?:\\n[ \\t][^\\n]*)*)`, 'im'));
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 1000) : null;
}
