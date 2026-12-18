// Connectors: chat (Connectors.md). #slack and #telegram/<owner> forward messages of one channel or
// chat into #memex/chat.in: JSON text only, topic slack or telegram, tag = channel or chat id. Edits
// and removals are not forwarded, so an item keeps the text it arrived with. Telegram replays what
// arrived while it was down; Slack does not. Membership of the chat is recorded when known.
import type { Connector } from './contract.js';
import { hasResearchMarker, isShortRequest } from '../research/marker.js';
import { isOwnReply } from '../bus/replies.js';

interface SlackMsg { channel: string; channel_name?: string; user?: string; user_name?: string; text: string; ts: string; thread_ts?: string }
interface TelegramMsg { chat: string; chat_name?: string; user?: number | string; user_name?: string; text: string; message_id: number; reply_to?: number }

export const chatConnector: Connector = {
  info: {
    name: 'chat', help: 'Messages of one Slack channel or Telegram chat, forwarded into #memex/chat.in. Edits and removals are not forwarded upstream; Telegram replays after downtime, Slack does not; messages during a pause are kept and stored on resume.',
    settings: { agent: '#slack or #telegram/<owner>', channel: 'channel or chat id', members: 'who is in the chat (recorded, H57)', short_research: 'a message that is only a link or a short name/phrase starts research (default true)', replies: 'all | requests | off — which stored messages get a reply in the chat (default requests)', reply_authors: 'chat user ids or usernames whose messages get replies; empty (default) means everyone' },
    secrets: [], can: { push: true, catchUp: false, editsRemovals: false },
    defaults: { externalModels: false, acceptsResearch: true, visibility: 'private' }, stateVersion: 1,
  },

  async parse(src, d) {
    let m: any;
    try { m = JSON.parse(d.body); } catch { return [{ kind: 'skip', reason: 'not a chat forward' }]; }
    const want = String((src.settings as any).channel ?? '');
    const members = ((src.settings as any).members as string[]) ?? [];
    const slack = d.topic === 'slack' || 'ts' in m;
    const chatId = String(slack ? (m as SlackMsg).channel : (m as TelegramMsg).chat);
    if (want && chatId !== want && d.tag !== want) return [{ kind: 'skip', reason: 'message from another chat' }];
    const text = String(m.text ?? '').trim();
    if (!text) return [{ kind: 'skip', reason: 'empty message' }];
    if (isOwnReply(text)) return [{ kind: 'skip', reason: 'own reply echo' }];
    const id = slack ? (m as SlackMsg).ts : String((m as TelegramMsg).message_id);
    const where = slack ? `#${m.channel_name ?? chatId}` : (m.chat_name ?? chatId);
    const author = String(m.user_name ?? m.user ?? '');
    const first = text.split('\n')[0];
    const short = !hasResearchMarker(first, text) && (src.settings as any).short_research !== false && !(m.thread_ts ?? m.reply_to) && isShortRequest(text);
    return [{ kind: 'candidate', candidate: {
      kind: 'message', source: 'chat', sourceKey: `${slack ? 'slack' : 'telegram'}:${chatId}:${id}`,
      title: first.length > 120 ? first.slice(0, 117) + '…' : first, text, original: new TextEncoder().encode(d.body),
      author: author || null,
      sentAt: slack ? new Date(Number(id.split('.')[0]) * 1000).toISOString() : (d.receivedAt ?? null),
      audience: members,
      // a link alone, or just a name or phrase, is a research request; replies stay conversation
      researchMarker: hasResearchMarker(first, text) || short,
      extra: { ...(short ? { short_request: true } : {}), chat: { network: slack ? 'slack' : 'telegram', id: chatId, name: where, message: id, thread: m.thread_ts ?? m.reply_to ?? null }, bus_message_id: d.messageId },
    } }];
  },

  async test(settings, io) {
    const agent = typeof settings.agent === 'string' ? settings.agent.trim() : '';
    const channel = settings.channel !== undefined && settings.channel !== null ? String(settings.channel).trim() : '';
    if (!agent || !channel) return { ok: false, message: 'chat source needs agent and channel', sample: [] };
    if (!io) return { ok: false, message: 'cannot check chat source: no bus connection on this surface', sample: [] };
    try {
      const r = await io.call(agent, 'status', 15000);
      const body = r.body.trim();
      if (!body || /^error:/i.test(body)) return { ok: false, message: `${agent} returned error: ${body.slice(0, 160) || 'empty status'}`, sample: [] };
      return { ok: true, message: `${agent} answered status for channel ${channel}`, sample: [body.slice(0, 120)] };
    } catch (e) {
      return { ok: false, message: `${agent} unreachable: ${(e as Error).message.slice(0, 160)}`, sample: [] };
    }
  },
};
