// Ingest: the free check before triage (M43, D65). A note or chat message that is only small talk ("ok",
// "спасибо", "+") or one of memex's own replies echoed back is junk: flagged out of the index at arrival, routed
// to Junk, and no model is called for it. A single word or a short message is not junk: in a chat it is a
// research request (isShortRequest, parf 2026-12-17). The words are the chat connector's own (SMALL_TALK).
import { isOwnReply } from '../bus/replies.js';
import { isSmallTalk } from '../research/marker.js';

export interface JunkInput {
  kind: string; title: string; text: string; url?: string | null; researchMarker?: boolean;
}

/** Why this candidate is junk by the free check, or null when it is not (then triage decides, as before). */
export function freeJunkReason(c: JunkInput): string | null {
  if (c.kind !== 'note' && c.kind !== 'message') return null;
  if (c.researchMarker) return null;
  const title = c.title.trim(), text = c.text.trim();
  if (isOwnReply(text) || (!text && isOwnReply(title))) return "memex's own reply";   // its replies carry a link
  if (c.url) return null;
  // a title of its own (not the first words of the text) is part of what was written
  const all = !text ? title : !title || text.toLowerCase().startsWith(title.toLowerCase()) || title.endsWith('…') ? text : `${title}\n${text}`;
  if (!all || all.includes('\n')) return null;
  return isSmallTalk(all) ? 'small talk' : null;
}
