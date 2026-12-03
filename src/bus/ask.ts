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
  lines.push('', 'Reply with lines like "123 junk", "124 research", "125 note"; "junk purge" empties Junk now.');
  return lines.join('\n');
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
    const a = line.match(/^#?(\d+)\s+(.+)$/);          // "123 junk"
    const b = a ? null : line.match(/^(.+?)\s+#?(\d+)$/); // "junk 123"
    const id = a ? Number(a[1]) : b ? Number(b[2]) : NaN;
    const d = a ? decisionOf(a[2]) : b ? decisionOf(b[1]) : null;
    if (Number.isFinite(id) && d) items.push({ id, decision: d }); else unknown.push(line);
  }
  return { items, purgeJunk, unknown };
}
