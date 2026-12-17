// Connectors: mail (Connectors.md). An #imap/* subscription forwards each new mail to #memex/mail.in:
// one warning line, then the raw mail. A forward is sent once and never repeated, so the connector
// also catches up from its saved date on a schedule. IMAP exposes no UIDVALIDITY, so the key is the
// Message-ID (or a content hash without one); UIDs are only handles inside one catch-up pass
// (AB expert answer of 2026-12-02, correcting H40). memex judges no sender (D49).
import PostalMime from 'postal-mime';
import type { Connector, ConnectorIO, Delivery } from './contract.js';
import { contentHash } from '../core/hash.js';
import { hasResearchMarker } from '../research/marker.js';

const HEADER_LINE = /^[A-Za-z][A-Za-z0-9-]*:[ \t]/;

/**
 * The raw mail inside what the IMAP agent sends: a forward starts with one warning line, a `read`
 * answer with a "UID n (…)" line and an "External email: …" line. Both are dropped: the mail starts
 * at its first header line (a header name has no spaces).
 */
export function splitForward(body: string): string {
  const lines = body.split('\n');
  const max = Math.min(lines.length, 6);
  let i = 0;
  while (i < max && !HEADER_LINE.test(lines[i])) i++;
  return i < max ? lines.slice(i).join('\n') : body;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

function headerValue(raw: string, name: string): string | null {
  const head = raw.split(/\r?\n\r?\n/, 1)[0];
  const m = head.match(new RegExp(`^${name}:([^\\n]*(?:\\n[ \\t][^\\n]*)*)`, 'im'));
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 1000) : null;
}

export async function parseMail(raw: string) {
  const bytes = new TextEncoder().encode(raw);
  const mail = await PostalMime.parse(raw);
  const text = (mail.text && mail.text.trim()) || (mail.html ? htmlToText(mail.html) : '');
  const from = mail.from ? (mail.from.name ? `${mail.from.name} <${mail.from.address}>` : mail.from.address ?? '') : '';
  const messageId = (mail.messageId ?? '').trim();
  const subject = (mail.subject ?? '').trim() || '(no subject)';
  const audience = [...(mail.to ?? []), ...(mail.cc ?? [])].map(a => a.address).filter((x): x is string => Boolean(x));
  return {
    bytes, text, from, subject, audience, messageId,
    key: messageId || `hash:${contentHash(bytes)}`,
    sentAt: mail.date ? new Date(mail.date).toISOString() : null,
    attachments: (mail.attachments ?? []).map(a => ({ name: a.filename, type: a.mimeType, size: a.content ? (a.content as ArrayBuffer).byteLength : null })),
    authResults: headerValue(raw, 'Authentication-Results'),
  };
}

export const mailConnector: Connector = {
  info: {
    name: 'mail', help: 'Mail forwarded by an #imap/* agent into #memex/mail.in, with catch-up from the saved date.',
    settings: { imap_agent: 'the #imap/<account> agent', folder: 'the mailbox folder', from: 'sender patterns (user@domain or *@domain, max 20)', filter: 'optional regex filter (max 200 chars, /imsu)', subscription: 'the forward subscription id (tag)' },
    secrets: [], can: { push: true, catchUp: true, editsRemovals: false },
    defaults: { externalModels: false, acceptsResearch: true, visibility: 'private' }, stateVersion: 1,
  },

  async parse(_src, d) {
    const raw = splitForward(d.body);
    if (!raw.trim()) return [{ kind: 'skip', reason: 'empty forward' }];
    if (!/^[A-Za-z][A-Za-z0-9-]*:[ \t]/m.test(raw.split(/\r?\n\r?\n/, 1)[0])) throw new Error('not a mail: no header lines');
    const m = await parseMail(raw);
    return [{ kind: 'candidate', candidate: {
      kind: 'mail', source: 'mail', sourceKey: m.key, title: m.subject, text: m.text, original: m.bytes,
      author: m.from || null, sentAt: m.sentAt, audience: m.audience,
      researchMarker: hasResearchMarker(m.subject, m.text),
      extra: { message_id: m.messageId || null, attachments: m.attachments, auth_results: m.authResults, bus_message_id: d.messageId, delivery: d.topic ?? null },
    } }];
  },

  async catchUp(src, io) {
    const s = src.settings as { imap_agent?: string; folder?: string };
    if (!s.imap_agent || !s.folder) throw new Error('mail source needs imap_agent and folder');
    const state = src.state as { since?: string; uids?: number[] };
    const since = state.since ?? new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    const f = `--folder ${s.folder}`;
    await io.call(s.imap_agent, `sync 100 ${f}`, 60000);
    const found = await io.call(s.imap_agent, `search --since ${since} --limit 100 ${f}`, 60000);
    const uids = [...found.body.matchAll(/^UID (\d+)/gm)].map(m => Number(m[1]));
    const seen = new Set(state.uids ?? []);
    const deliveries: Delivery[] = [];
    const byDelivery = new Map<string, number>();
    for (const uid of uids) {
      if (seen.has(uid)) continue;
      const raw = await readMail(io, s.imap_agent, uid, f);
      if (raw === null) continue;
      const d: Delivery = { body: raw, from: s.imap_agent, topic: 'catch-up', messageId: `uid:${uid}`, backlog: uids.length > 20 };
      deliveries.push(d);
      byDelivery.set(d.messageId, uid);
    }
    const today = new Date().toISOString().slice(0, 10);
    const keep = [...new Set([...(state.uids ?? []), ...uids])].sort((a, b) => b - a).slice(0, 2000);
    return {
      deliveries,
      state: { since: since < today ? since : today, uids: keep, last_pass: new Date().toISOString() },
      // a stored mail is marked read; nothing relies on that mark (Connectors.md)
      after: async stored => {
        const ids = [...stored].map(k => byDelivery.get(k)).filter((x): x is number => x !== undefined);
        if (ids.length) await io.call(s.imap_agent!, `mark ${ids.join(',')} read ${f}`, 60000).catch(() => undefined);
      },
    };
  },

  async test(settings, io) {
    const imap = typeof settings.imap_agent === 'string' ? settings.imap_agent.trim() : '';
    const folder = typeof settings.folder === 'string' ? settings.folder.trim() : '';
    if (!imap || !folder) return { ok: false, message: 'mail source needs imap_agent and folder', sample: [] };
    if (/[\s\x00-\x1f\x7f]/.test(folder) || folder.startsWith('-')) return { ok: false, message: 'invalid mail folder name', sample: [] };
    if (!io) return { ok: false, message: 'cannot check mail source: no bus connection on this surface', sample: [] };
    try {
      const r = await io.call(imap, `search --limit 5 --folder ${folder}`, 15000);
      if (/^error:/i.test(r.body.trim())) return { ok: false, message: `${imap} refused folder ${folder}: ${r.body.trim().slice(0, 160)}`, sample: [] };
      const lines = r.body.split('\n').map(l => l.trim()).filter(l => /^UID \d+/i.test(l)).slice(0, 5);
      return { ok: true, message: `${imap} folder ${folder} is searchable (${lines.length} sample item${lines.length === 1 ? '' : 's'})`, sample: lines };
    } catch (e) {
      return { ok: false, message: `${imap} unreachable: ${(e as Error).message.slice(0, 160)}`, sample: [] };
    }
  },
};

/** One raw mail by UID without marking it; a mail above the answer cap is fetched in parts as a bigfile. */
async function readMail(io: ConnectorIO, imap: string, uid: number, f: string): Promise<string | null> {
  try {
    const r = await io.call(imap, `read ${uid} --no-mark ${f}`, 60000);
    return r.body;
  } catch (e) {
    if (!/large|cap|256|size|too big/i.test((e as Error).message)) throw e;
    const headers = await io.call(imap, `headers ${uid} ${f}`, 60000);
    const name = `memex-mail-${uid}-${Date.now()}`;
    const parts = await io.call(imap, `parts ${uid} ${f}`, 60000);
    const textPart = parts.body.match(/^(\S+)\s+text\/plain/m)?.[1] ?? parts.body.match(/^(\S+)\s+text\/html/m)?.[1] ?? '1';
    await io.call(imap, `part ${uid} ${textPart} --bigfile ${name} ${f}`, 120000);
    const bytes = await io.bigfileGet(imap, name);
    // the part is decoded text: keep the real headers except the content ones, and say what follows
    const head = splitForward(headers.body).trim().replace(/^Content-(Type|Transfer-Encoding):[^\n]*(?:\n[ \t][^\n]*)*\n?/gim, '');
    const type = /text\/html/.test(parts.body.split('\n').find(l => l.startsWith(textPart + ' ')) ?? '') ? 'text/html' : 'text/plain';
    return `${head}\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${new TextDecoder().decode(bytes)}`;
  }
}
