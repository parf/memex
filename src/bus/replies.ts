// Bus: chat replies (M40, D62). When memex stores a message from Telegram or Slack, or finishes
// research on it, it replies in the same chat. Pure module: reply texts, decision logic, at-most-once
// state. The core sends through the source's own chat agent.
// Reply state is per message: each chat message gets its own replies (at most two), keyed by
// network:chat:message_id. The state lives on the item at extra.replies[messageKey].

export type ReplyMode = 'all' | 'requests' | 'off';

const OWN_RE = /^(?:Saved|Already saved|Report): .+\/item\/\d+/;
const OWN_SHORT_RE = /^(?:⚠\s*)?(?:Researching|Research failed|Not saved): /;
const OWN_CMD_RE = /^(?:⚠\s*)?(?:search <query>|Spent today:|Nothing found\.|No items saved|No previous search|Use the private chat|Usage: (?:search|ask|note)|Command "|(?:★|👍|·) .+ — .+\/item\/\d+|Daily budget used up\.|Daily limit(?::| is \$0:) |Search failed:|Could not (?:answer|rewrite|star(?: item)?|archive(?: item)?|restart research|start deep research|save note|check status|list recent items|undo|confirm|run command):|No items found that can answer|Found \d+ item|Starred — .+\/item\/\d+|Archived — .+\/item\/\d+|Undone: (?:archived|research stopped)|Too late to undo|Research already started|Confirmation expired\.|Nothing to confirm\.|Deep research (?:will use ~\$|costs up to \$|started)|Research restarted — .+\/item\/\d+|Rewrite (?:will use budget|started)|Unknown pending action:|Error: |No open research requests\.|No more results\.|Recent:\n.+ — \S+\/item\/\d+|(?:queued|running|suggested|failed|capped|choose|narrow): .+ — \S+\/item\/\d+)/;
const OWN_ASK_RE = /\nSources:\n· .+ — .+\/item\/\d+|\n\nSources: none(?:\n|$)/;
export function isOwnReply(text: string): boolean {
  return OWN_RE.test(text) || OWN_SHORT_RE.test(text) || OWN_CMD_RE.test(text) || OWN_ASK_RE.test(text);
}

export interface ChatExtra {
  network: 'slack' | 'telegram';
  id: string;
  name: string;
  message: string;
  thread: string | null;
  author?: string;
}

export interface ReplyState {
  pending?: boolean;
  saved?: boolean;
  researching?: boolean;
  report?: boolean;
  failed?: boolean;
  not_saved?: boolean;
}

export function messageKey(chat: ChatExtra): string {
  return `${chat.network}:${chat.id}:${chat.message}`;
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
  return `⚠ Research failed: ${short(reason, 180)} — reply again to retry.`;
}

export function notSavedText(reason: string): string {
  return `Not saved: ${short(reason, 160)}`;
}

/** How many replies this message has already received. */
export function replyCount(state: ReplyState | undefined): number {
  if (!state) return 0;
  let n = 0;
  if (state.saved || state.not_saved) n++;
  if (state.researching) n++;
  if (state.report || state.failed) n++;
  return n;
}

/** Whether a reply should be sent at ingest time (not for 'saved' — that waits for enrich). */
export function shouldReplyIngest(o: {
  mode: ReplyMode;
  status: string;
  held: boolean;
  research: string | null;
  replyState: ReplyState | undefined;
  hasEnrich: boolean;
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
    if (o.mode === 'all' && !o.replyState?.saved && !o.hasEnrich) return { kind: 'saved' };
    return { kind: 'none' };
  }

  if (o.status === 'duplicate') {
    if (o.mode === 'all' && !o.replyState?.saved) return { kind: 'already-saved' };
    return { kind: 'none' };
  }

  return { kind: 'none' };
}

/** Whether a "Saved" reply should be sent after the enrich step finishes. */
export function shouldReplySaved(o: {
  mode: ReplyMode;
  replyState: ReplyState | undefined;
}): boolean {
  if (o.mode !== 'all') return false;
  if (replyCount(o.replyState) >= 2) return false;
  return !o.replyState?.saved;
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
