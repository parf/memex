// Bus: chat commands (M45, D67). A recognised command from the owner or reply_authors
// is answered and never stored as an item. Pure module: parsing, reply texts.
import { RESEARCH_LIST_WORDS } from '../research/marker.js';

export type ChatCommandKind =
  | 'search' | 'more' | 'ask' | 'note' | 'help'
  | 'status' | 'recent' | 'runs'
  | 'deep' | 'again' | 'archive' | 'undo' | 'star' | 'rewrite'
  | 'yes';

export interface ParsedChatCommand {
  kind: ChatCommandKind;
  args: string;
}

const SEARCH_RE = /^\/?\s*(?:search|find|s|найди|поиск)(?:@\S+)?(?:\s+|$)/iu;
const ASK_RE = /^\/?\s*(?:ask|\?)(?:@\S+)?(?:\s+|$)/iu;
const NOTE_RE = /^\/?\s*(?:note:\s*|\+\s)/iu;
const HELP_RE = /^\/?\s*help(?:@\S+)?\s*$/iu;
const STATUS_RE = /^\/?\s*(?:status|today)(?:@\S+)?\s*$/iu;
const RECENT_RE = /^\/?\s*(?:recent|list|ls)(?:@\S+)?(?:\s+(\d+))?\s*$/iu;
// "research list" (item 479): the research runs, never a research of the word "list" (quoted, "list" is researched)
const RUNS_RE = new RegExp(`^\\/?\\s*(?:research\\s*:?\\s*(?:${RESEARCH_LIST_WORDS.join('|')})|runs)(?:@\\S+)?\\s*$`, 'iu');
const MORE_RE = /^\/?\s*more(?:@\S+)?\s*$/iu;
const DEEP_RE = /^\/?\s*deep(?:@\S+)?\s*$/iu;
const AGAIN_RE = /^\/?\s*again(?:@\S+)?\s*$/iu;
const ARCHIVE_RE = /^\/?\s*archive(?:@\S+)?\s*$/iu;
const UNDO_RE = /^\/?\s*undo(?:@\S+)?\s*$/iu;
const STAR_RE = /^\/?\s*star(?:@\S+)?\s*$/iu;
const REWRITE_RE = /^\/?\s*rewrite(?:@\S+)?\s*$/iu;
const YES_RE = /^\/?\s*yes(?:@\S+)?\s*$/iu;

export function parseChatCommand(text: string): ParsedChatCommand | null {
  let m: RegExpMatchArray | null;
  if ((m = text.match(SEARCH_RE))) return { kind: 'search', args: text.slice(m[0].length).trim() };
  if ((m = text.match(ASK_RE))) return { kind: 'ask', args: text.slice(m[0].length).trim() };
  if ((m = text.match(NOTE_RE))) return { kind: 'note', args: text.slice(m[0].length).trim() };
  if (HELP_RE.test(text)) return { kind: 'help', args: '' };
  if (STATUS_RE.test(text)) return { kind: 'status', args: '' };
  if ((m = text.match(RECENT_RE))) return { kind: 'recent', args: m[1] ?? '' };
  if (RUNS_RE.test(text)) return { kind: 'runs', args: '' };
  if (MORE_RE.test(text)) return { kind: 'more', args: '' };
  if (DEEP_RE.test(text)) return { kind: 'deep', args: '' };
  if (AGAIN_RE.test(text)) return { kind: 'again', args: '' };
  if (ARCHIVE_RE.test(text)) return { kind: 'archive', args: '' };
  if (UNDO_RE.test(text)) return { kind: 'undo', args: '' };
  if (STAR_RE.test(text)) return { kind: 'star', args: '' };
  if (REWRITE_RE.test(text)) return { kind: 'rewrite', args: '' };
  if (YES_RE.test(text)) return { kind: 'yes', args: '' };
  return null;
}

/** Commands that leak titles or cost: only in replies=all chat (the owner's private chat). */
const PRIVATE_ONLY = new Set<ChatCommandKind>(['search', 'more', 'ask', 'status', 'recent', 'runs']);

/** Commands that spend or change something: only from owner or reply_authors. */
const AUTH_REQUIRED = new Set<ChatCommandKind>(['deep', 'again', 'archive', 'undo', 'star', 'rewrite', 'yes']);

/** Commands that answer a reply to memex's post. */
export const REPLY_COMMANDS = new Set<ChatCommandKind>(['deep', 'again', 'archive', 'undo', 'star', 'rewrite']);

/** Stateful: only valid when pending state exists for the chat. */
export const STATEFUL_COMMANDS = new Set<ChatCommandKind>(['more', 'yes']);

export function needsPrivateChat(kind: ChatCommandKind): boolean {
  return PRIVATE_ONLY.has(kind);
}

export function needsAuth(kind: ChatCommandKind): boolean {
  return AUTH_REQUIRED.has(kind);
}

// ---- reply texts ----

export function privateChatText(): string {
  return 'Use the private chat for this command.';
}

export function helpText(chatHelpUrl: string): string {
  const lines = [
    'search <query> — find items (~$0.001)',
    'ask <question> — answer from your items (~$0.01–0.03)',
    'note: <text> or + <text> — save without research',
    'more — next 5 search results',
    'status — today\'s spend and limit',
    'recent [n] or list — last saved items',
    'research list — open and recent research requests',
    'Replies to memex: deep, again, archive, undo, star, rewrite',
  ];
  if (chatHelpUrl) lines.push(chatHelpUrl);
  return lines.join('\n');
}

export function statusText(o: { spent: number; limit: number; left: number; running: number; savedToday: number }): string {
  const lines = [
    `Spent today: $${o.spent.toFixed(3)} / $${o.limit.toFixed(2)}`,
    `Left: $${o.left.toFixed(3)}`,
  ];
  if (o.running > 0) lines.push(`Research running: ${o.running}`);
  lines.push(`Items saved today: ${o.savedToday}`);
  return lines.join('\n');
}

export interface SearchHit {
  id: number;
  title: string;
  summary: string;
  starred: boolean;
  vote: number;
}

export function searchResultText(hits: SearchHit[], offset: number, total: number, webUrl: string, query: string): string {
  if (hits.length === 0) return offset === 0 ? 'Nothing found.' : 'No more results.';
  const lines = hits.map(h => {
    const icon = h.starred ? '★' : (h.vote > 0 ? '👍' : '·');
    const link = `${webUrl}/item/${h.id}`;
    const summary = h.summary.length > 80 ? h.summary.slice(0, 77) + '…' : h.summary;
    return `${icon} ${h.title} — ${summary} — ${link}`;
  });
  const remaining = total - offset - hits.length;
  if (remaining > 0) lines.push(`${remaining} more: ${webUrl}/search?q=${encodeURIComponent(query)}`);
  return lines.join('\n');
}

export function recentText(items: { id: number; title: string }[], webUrl: string): string {
  if (items.length === 0) return 'No items saved recently.';
  // the header marks the list as memex's own: an echo is never stored as a note (art. 6)
  return ['Recent:', ...items.map(i => `${i.title} — ${webUrl}/item/${i.id}`)].join('\n');
}

export function runsText(rs: { id: number; title: string; state: string; reason: string | null }[], webUrl: string): string {
  if (rs.length === 0) return 'No open research requests.';
  return rs.map(r => `${r.state}: ${r.title} — ${webUrl}/item/${r.id}${r.reason ? ` (${r.reason.slice(0, 80)})` : ''}`).join('\n');
}

export function notSavedCommandText(reason: string, chatHelpUrl: string): string {
  return `Not saved: ${reason}. Commands: ${chatHelpUrl}`;
}

export function askAnswerText(answer: string, sources: { id: number; title: string }[], webUrl: string, cost: number): string {
  const lines = [answer];
  if (sources.length > 0) {
    lines.push('', 'Sources:');
    for (const s of sources) lines.push(`· ${s.title} — ${webUrl}/item/${s.id}`);
  } else lines.push('', 'Sources: none');   // art. 3: no source cited; and it marks the answer as memex's own (art. 6)
  if (cost > 0) lines.push(`\n($${cost.toFixed(3)})`);
  return lines.join('\n');
}
