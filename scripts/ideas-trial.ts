// M37: an IDEAs run on a copy of a backup, for the trial before the release (run by the CEO, judged by the owner).
//   bun scripts/ideas-trial.ts <backup.tar.gz> --owner <user> --person <name> [--go] [--out result.json] [--save after.tar.gz]
//     [--ai '#ai'] [--topic-model m] [--join-model m] [--max-docs 400] [--own source[:folder/]]... [--exclude source[:folder/]]...
//     [--limit-usd 1] [--parallel 6] [--max-chars 12000] [--items ids.txt]
// --items: a file of item ids, one per line: the run takes exactly those (of the documents that may take part).
// Without --go it only counts and estimates (free). The backup file is read, never written. The models are called
// through the agent-bus command (`agent-bus call <ai>`), as the trial did: a paid call needs the owner's approval.
import { ideaTrial } from '../src/ops/idea-trial.ts';
import type { ModelCall } from '../src/core/idea-run.ts';

const args = process.argv.slice(2);
const flag = (k: string) => args.includes(k);
const one = (k: string, d?: string) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const many = (k: string) => args.flatMap((a, i) => a === k && args[i + 1] ? [args[i + 1]] : []);
const backup = args[0];
const owner = one('--owner'), person = one('--person');
if (!backup || backup.startsWith('--') || !owner || !person) {
  console.error('usage: bun scripts/ideas-trial.ts <backup.tar.gz> --owner <user> --person <name> [--go] [--out file.json] [--save file.tar.gz] …');
  process.exit(2);
}
const ai = one('--ai', '#ai')!;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['AGENT_BUS_SESSION_FILE', 'AGENT_BUS_TOKEN', 'AGENT_BUS_NAME'].includes(k))) as Record<string, string>;

/** One chat call through the agent-bus command; the answer's text and its cost. */
const call: ModelCall = async o => {
  const body = JSON.stringify({ model: o.model, messages: [{ role: 'system', content: o.instruction.text }, { role: 'user', content: o.text }] });
  const wait = Math.ceil(o.timeoutMs / 1000);
  const p = Bun.spawn(['agent-bus', 'call', ai, '-', '--body', `--wait=${wait}s`], { stdin: new TextEncoder().encode(body), stdout: 'pipe', stderr: 'pipe', env });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  if (code !== 0) throw new Error(`agent-bus call failed (${code})`);
  const d = JSON.parse(out);
  const cost = Number(d.usage?.cost ?? 0);
  return { text: String(d.choices?.[0]?.message?.content ?? ''), model: String(d.model ?? o.model),
    usage: [{ purpose: o.purpose, model: String(d.model ?? o.model), cost, inputChars: o.text.length, cut: false, messageId: null, instruction: `${o.instruction.name}@${o.instruction.version}` } as any] };
};

const r = await ideaTrial({
  backup, owner, person, go: flag('--go'),
  settings: {
    topicModel: one('--topic-model', 'openai/gpt-6-luna')!, joinModel: one('--join-model', 'openai/gpt-6.2-sol')!,
    maxDocs: Number(one('--max-docs', '400')), maxModelChars: Number(one('--max-chars', '12000')),
    ownPlaces: many('--own'), exclude: many('--exclude'), joinTimeoutMs: 600000,
  },
  limitUsd: Number(one('--limit-usd', '1')), parallel: Math.max(1, Number(one('--parallel', '6'))),
  out: one('--out'), save: one('--save'), log: m => console.error(m),
  ...(one('--items') ? { items: (await Bun.file(one('--items')!).text()).split(/\s+/).filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n) && n > 0) } : {}),
}, call);
console.log(JSON.stringify(r.status, null, 1));
if (r.proposals && !one('--out')) for (const x of r.proposals.proposals) console.log(`${x.documents.length}\t${x.parent ? '  ' : ''}${x.name}${x.why === 'own-note' ? ' (own note)' : ''}`);
