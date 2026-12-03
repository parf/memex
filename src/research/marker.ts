// AI Research Assistant: the research marker, found without a model (H25). Only the start of the
// subject or of the first line counts; quoted, forwarded or fetched text that merely says
// "research" never does.
const MARKER = /^\s*(?:research|ресерч|ресёрч|исследуй|исследовать|#research)\s*[:\-—]\s*/i;

export function hasResearchMarker(title: string, body = ''): boolean {
  if (MARKER.test(title)) return true;
  const first = body.split('\n').find(l => l.trim()) ?? '';
  return !/^\s*>/.test(first) && MARKER.test(first) && !/^(?:re|fwd?|aw|wg)\s*:/i.test(title.trim());
}

/** The subject of a research request: the marker removed. */
export function researchSubject(title: string, body = ''): string {
  if (MARKER.test(title)) return title.replace(MARKER, '').trim();
  const first = body.split('\n').find(l => l.trim()) ?? title;
  return first.replace(MARKER, '').trim() || title.trim();
}

const SMALL_TALK = /^(ok(ay)?|ок|ага|угу|да|нет|yes|no|yep|nope|thanks?|thank you|thx|спасибо|спс|hi|hello|hey|привет|пока|bye|good|great|cool|nice|супер|отлично|понял|ясно|done|готово|\+|-)$/i;

/**
 * A chat message that is only a link, or only a name or short phrase, asks for research (parf,
 * 2026-12-03): one line, a link alone, or at most six words with a letter in them, not small talk.
 */
export function isShortRequest(text: string): boolean {
  const t = text.trim();
  if (!t || t.includes('\n')) return false;
  if (/^<?https?:\/\/\S+>?$/i.test(t)) return true;
  const words = t.split(/\s+/);
  if (words.length > 6 || t.length > 80 || !/\p{L}/u.test(t)) return false;
  return !SMALL_TALK.test(t.replace(/[!.…,)(\s]+$/u, '').replace(/^[!.…,(\s]+/u, ''));
}
