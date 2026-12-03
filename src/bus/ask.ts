// Bus: asking the owner in a chat (Ops.md, folders). memex posts a question about an Unclear item, or a
// daily digest, through a chat agent (#telegram/<owner>); the owner's reply to that post comes back to
// #memex with `re` = the post's bus message id. A reply is a decision word, or for the digest lines of
// "<id> <decision>". Buttons, when the chat agent has them, send the same words.

export const DECISIONS = ['note', 'task', 'junk', 'research', 'purge'] as const;
export type Decision = typeof DECISIONS[number];

const WORDS: Record<string, Decision> = {
  note: 'note', 'заметка': 'note', ok: 'note', 'ок': 'note', 'да': 'note', yes: 'note', keep: 'note', content: 'note',
  task: 'task', 'задача': 'task', todo: 'task',
  junk: 'junk', spam: 'junk', 'мусор': 'junk', 'спам': 'junk', 'нет': 'junk', no: 'junk', ignore: 'junk',
  research: 'research', 'исследуй': 'research', 'ресерч': 'research', 'ресёрч': 'research',
  purge: 'purge', delete: 'purge', 'удали': 'purge', 'удалить': 'purge',
};

/** The words a person typed (or a button sent): one decision, or null. */
export function decisionOf(text: string): Decision | null {
  const w = text.trim().toLowerCase().replace(/^[^\p{L}]+/u, '').split(/[\s,.!:;]+/, 1)[0] ?? '';
  return WORDS[w] ?? null;
}

/** "[parf (TG)] text" from the chat agent: the text only. */
export function replyText(body: string): string {
  return body.replace(/^\s*\[[^\]]*\]\s*/, '').trim();
}

/** The post that only says where the chat agent put our message ("<chat> message <n>"), or its error. */
export function isPostReceipt(body: string): boolean {
  return /^\s*\S+ message \d+\s*$/.test(body) || /^error:/i.test(body.trim());
}

const short = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

export function questionText(it: { id: number; title: string; source: string; author: string | null }): string {
  return `❓ memex #${it.id} (${it.source}${it.author ? `, ${it.author}` : ''}): «${short(it.title, 160)}»\n` +
    `What is it? Reply: note / task / junk / research / purge`;
}

export interface DigestData {
  unclear: { id: number; title: string }[]; unclearCount: number;
  proposals: { id: number; title: string }[]; proposalCount: number;
  junkCount: number; junkDays: number;
}

export function digestText(d: DigestData): string | null {
  if (!d.unclearCount && !d.proposalCount && !d.junkCount) return null;
  const lines = [`📋 memex today: unclear ${d.unclearCount}, proposals ${d.proposalCount}, junk ${d.junkCount} (purged after ${d.junkDays} days)`];
  if (d.unclear.length) lines.push('', 'Unclear:', ...d.unclear.map(x => `#${x.id} ${short(x.title, 80)}`));
  if (d.proposals.length) lines.push('', 'Proposals (research?):', ...d.proposals.map(x => `#${x.id} ${short(x.title, 80)}`));
  lines.push('', 'Reply with lines like "123 junk", "124 research", "125-130 note"; "junk purge" empties Junk now.');
  return lines.join('\n');
}

/** "238-243, 250 #251": the ids, or null when a range is backwards or too long (at most 50 items). */
export function idList(text: string): number[] | null {
  const out: number[] = [];
  for (const part of text.replace(/#/g, '').split(/[\s,]+/).filter(Boolean).join(' ').replace(/\s*-\s*/g, '-').split(' ')) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return null;
    const from = Number(m[1]), to = Number(m[2] ?? m[1]);
    if (to < from || to - from > 49) return null;
    for (let i = from; i <= to; i++) out.push(i);
  }
  return out.length <= 50 ? out : null;
}

/** Lines of a digest reply: "<id> <decision>" pairs, and whether "junk purge" was asked. */
export function digestLines(text: string): { items: { id: number; decision: Decision }[]; purgeJunk: boolean; unknown: string[] } {
  const items: { id: number; decision: Decision }[] = [];
  const unknown: string[] = [];
  let purgeJunk = false;
  for (const raw of text.split(/\n|;/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(junk|мусор)\s+(purge|удали(ть)?)$/i.test(line)) { purgeJunk = true; continue; }
    // "123 junk", "junk 123", "238-243 research", "238, 240 241 note", "#238 #240 research"
    const IDS = String.raw`#?\d+(?:\s*-\s*#?\d+)?(?:[\s,]+#?\d+(?:\s*-\s*#?\d+)?)*`;
    const a = line.match(new RegExp(`^(${IDS})\\s+(\\D.*)$`));
    const b = a ? null : line.match(new RegExp(`^(\\D.*?)\\s+(${IDS})$`));
    const ids = idList(a ? a[1] : b ? b[2] : '');
    const d = a ? decisionOf(a[2]) : b ? decisionOf(b[1]) : null;
    if (ids && ids.length && d) for (const id of ids) items.push({ id, decision: d }); else unknown.push(line);
  }
  return { items, purgeJunk, unknown };
}

/** The buttons under a question: a tap comes back as a reply whose text is the decision word. */
export const QUESTION_BUTTONS = [[
  { text: 'Note', data: 'note' }, { text: 'Task', data: 'task' }, { text: 'Junk', data: 'junk' },
  { text: 'Research', data: 'research' }, { text: 'Purge', data: 'purge' },
]];
