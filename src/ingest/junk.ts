// Ingest: the free check before triage (M43, D65). A note or chat message with no URL that is a single word,
// a command typed in the wrong place, or one of memex's own replies echoed back is junk: flagged out of the
// index at arrival, routed to Junk, and no model is called for it. Whole text only: "add milk to list" is a note.
import { isCommandWord } from '../bus/commands.js';
import { isOwnReply } from '../bus/replies.js';

export interface JunkInput {
  kind: string; title: string; text: string; url?: string | null; researchMarker?: boolean;
}

/** Scripts written without spaces between words: one "word" there can be a whole sentence. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const URL_RE = /\bhttps?:\/\/|\bwww\.[^\s.]+\.\w/i;
/** An argument of a typed command: an id or a number (show 479, recent 10, #479). */
const ARG = /^#?\d+$/;
const CORE_WORDS = new Set(['mmx', 'memex']);

/** Why this candidate is junk by the free check, or null when it is not (then triage decides, as before). */
export function freeJunkReason(c: JunkInput): string | null {
  if (c.kind !== 'note' && c.kind !== 'message') return null;
  if (c.url || c.researchMarker) return null;
  const title = c.title.trim(), text = c.text.trim();
  // a title of its own (not the first words of the text) is part of what was written
  const all = !text ? title : !title || text.startsWith(title) || title.endsWith('…') ? text : `${title}\n${text}`;
  if (!all) return null;
  if (isOwnReply(all) || isOwnReply(text)) return "memex's own reply";   // its replies carry a link: before the URL rule
  if (URL_RE.test(all)) return null;
  const words = all.split(/\s+/);
  if (words.length === 1) {
    if (NO_SPACES.test(all)) return null;
    return isCommandWord(words[0].replace(/[.!?]+$/, '')) ? 'a command word' : 'a single word';
  }
  // "mmx search cats", "memex show 12": a command meant for the command line
  if (CORE_WORDS.has(words[0].toLowerCase()) && isCommandWord(words[1])) return 'a command';
  // "show 479", "recent 10": a command word and ids or numbers only
  if (isCommandWord(words[0]) && words.slice(1).every(w => ARG.test(w))) return 'a command';
  return null;
}
