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
