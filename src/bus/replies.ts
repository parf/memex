// Bus: chat replies (M40, D62). When memex stores a message from Telegram or Slack, or finishes
// research on it, it replies in the same chat. Pure module: reply texts, decision logic, at-most-once
// state. The core sends through the source's own chat agent.

export type ReplyMode = 'all' | 'requests' | 'off';

const OWN_RE = /^(?:Saved|Already saved|Report): .+\/item\/\d+/;
const OWN_SHORT_RE = /^(?:Researching|Research failed|Not saved): /;
export function isOwnReply(text: string): boolean {
  return OWN_RE.test(text) || OWN_SHORT_RE.test(text);
}

export interface ChatExtra {
  network: 'slack' | 'telegram';
  id: string;
  name: string;
  message: string;
  thread: string | null;
}

export interface ReplyState {
  saved?: boolean;
  researching?: boolean;
  report?: boolean;
  failed?: boolean;
  not_saved?: boolean;
}

export function itemLink(webUrl: string, id: number): string {
  const base = webUrl.replace(/\/+$/, '');
  return `${base}/item/${id}`;
}

function short(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

export function savedText(title: string, link: string): string {
  return `Saved: ${short(title, 120)} ${link}`;
}

export function alreadySavedText(title: string, link: string): string {
  return `Already saved: ${short(title, 120)} ${link}`;
}

export function researchingText(subject: string): string {
  return `Researching: ${short(subject, 160)}`;
}

export function reportText(title: string, link: string, costUsd: number): string {
  const cost = costUsd > 0 ? ` (${costUsd.toFixed(4)} USD)` : '';
  return `Report: ${short(title, 120)} ${link}${cost}`;
}

export function researchFailedText(reason: string): string {
  return `Research failed: ${short(reason, 200)}`;
}

export function notSavedText(reason: string): string {
  return `Not saved: ${short(reason, 160)}`;
}

/** How many replies this item has already received. */
export function replyCount(state: ReplyState | undefined): number {
  if (!state) return 0;
  let n = 0;
  if (state.saved || state.not_saved) n++;
  if (state.researching) n++;
  if (state.report || state.failed) n++;
  return n;
}

/** Whether a reply should be sent for this ingest outcome. */
export function shouldReply(o: {
  mode: ReplyMode;
  status: string;
  held: boolean;
  research: string | null;
  replyState: ReplyState | undefined;
}): { kind: 'saved' | 'already-saved' | 'researching' | 'not-saved' | 'none'; } {
  if (o.mode === 'off') return { kind: 'none' };
  const count = replyCount(o.replyState);
  if (count >= 2) return { kind: 'none' };

  if (o.held) {
    if (o.mode === 'all' && !o.replyState?.not_saved) return { kind: 'not-saved' };
    return { kind: 'none' };
  }

  if (o.research === 'queued') {
    if (!o.replyState?.researching) return { kind: 'researching' };
    return { kind: 'none' };
  }

  if (o.status === 'stored') {
    if (o.mode === 'all' && !o.replyState?.saved) return { kind: 'saved' };
    return { kind: 'none' };
  }

  if (o.status === 'duplicate') {
    if (o.mode === 'all' && !o.replyState?.saved) return { kind: 'already-saved' };
    return { kind: 'none' };
  }

  return { kind: 'none' };
}

/** Whether a reply should be sent when research finishes. */
export function shouldReplyResearch(o: {
  mode: ReplyMode;
  state: 'done' | 'capped' | 'failed';
  replyState: ReplyState | undefined;
}): { kind: 'report' | 'failed' | 'none' } {
  if (o.mode === 'off') return { kind: 'none' };
  const count = replyCount(o.replyState);
  if (count >= 2) return { kind: 'none' };

  if (o.state === 'failed') {
    if (!o.replyState?.failed) return { kind: 'failed' };
    return { kind: 'none' };
  }

  if (!o.replyState?.report) return { kind: 'report' };
  return { kind: 'none' };
}

/** The JSON body to send to a chat agent for a reply to a specific message. */
export function replyBody(chat: ChatExtra, text: string): string {
  if (chat.network === 'slack') {
    return JSON.stringify({ method: 'post', channel: chat.id, thread_ts: chat.thread ?? chat.message, text });
  }
  return JSON.stringify({ method: 'post', channel: chat.id, reply_to: chat.message, text });
}
