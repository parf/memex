// M37: an IDEAs run on a backup file, without the live database (the trial before the release). The backup is opened
// in memory and never written; the run is the same code as in the core, with the model passed in. What it prints
// and writes holds the owner's titles and names: it goes where the person running it says, never into the repository.
import { readFileSync, writeFileSync } from 'node:fs';
import { Store } from '../storage/db.js';
import type { Principal } from '../core/model.js';
import { suggest, advance, runInline, statusOf, type ModelCall, type IdeaRunSettings } from '../core/idea-run.js';
import { proposals } from '../core/idea-review.js';

export interface TrialOptions {
  backup: string;
  owner: string;              // whose documents (the person's user)
  person: string;             // the person's name (not a bus agent)
  go: boolean;                // without it: only the count and the estimate, nothing sent
  settings: IdeaRunSettings;
  limitUsd: number;           // the trial's daily limit
  parallel: number;           // per-document calls at once
  items?: number[];           // only these items (the trial's page set); the rest counted as not in the list
  out?: string;               // the result as JSON (status and proposals with titles)
  save?: string;              // the database after the run, as a dump (to look at it in a web of its own)
  log?: (m: string) => void;
}

export async function ideaTrial(o: TrialOptions, call: ModelCall) {
  const log = o.log ?? (() => {});
  if (o.person.startsWith('#')) throw new Error('the trial runs for a person, not a bus agent');
  const store = await Store.trialFromDump(new Blob([readFileSync(o.backup)]));
  try {
    const p: Principal = { name: o.person, user: o.owner, role: 'admin', seesPrivate: true, mayResearch: true };
    const first: any = await suggest(store, o.settings, p, o.items ? { only: o.items } : {});
    log(`counted: ${first.state}, ${first.items} documents${first.cost_label ? `, ${first.cost_label}` : ''}`);
    if (!o.go || first.state !== 'waiting') return { status: first, proposals: null };
    await store.ideaRuns.go(first.run, p.name);
    const deps = { store, call, settings: o.settings, limitUsd: () => o.limitUsd, log };
    for (let i = 0; i < 10000; i++) {
      const ran = await runInline(deps, o.parallel);
      const phase = await advance(deps);
      const r = (await store.ideaRuns.get(first.run))!;
      if (r.phase === 'done' || !['confirmed'].includes(r.state)) break;
      if (!ran && phase === null) { log('nothing moves (the daily limit?): stopping the trial'); break; }
      if (ran || phase) log(`phase ${r.phase}`);
    }
    const status = await statusOf(store, o.settings, (await store.ideaRuns.get(first.run))!);
    const props = status.state === 'done' ? await proposals(store, p, 500, 0) : null;
    log(`${status.state}: ${status.suggested ?? 0} suggested, spent ${status.spent_usd} USD`);
    if (o.out) writeFileSync(o.out, JSON.stringify({ status, proposals: props }, null, 1), { mode: 0o600 });
    if (o.save) writeFileSync(o.save, new Uint8Array(await (await store.dump()).arrayBuffer()), { mode: 0o600 });
    return { status, proposals: props };
  } finally { await store.close(); }
}
