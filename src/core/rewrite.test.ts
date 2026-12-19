// M38-A: Rewrite. The rules with made-up model answers (no live model): Key points first, a planted invented number
// flagged, ⓘ and Context facts not flagged, parts with one Key points call, the language pick, eligibility refusals,
// the estimate and its reservation, the job through the worker and the executor, undo, and the command line.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { adminPrincipal, type Principal, type SourcePolicy, type ItemKind } from './model';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { handleExecutorMessage, CUT, type Doors } from '../bus/executor';
import { cliRequest, format as cliText } from '../cli/cli';
import { parseCommand } from '../bus/commands';
import { rewriteStep, REWRITE_JOBS, costOf, ratePerKChars, type RewriteStore, type RewriteMeta } from './rewrite';
import {
  assemble, inventedFacts, parts, plan, pickLang, detectLang, messyCrawl, langList, rewriteTitle, RewriteRefused, PART_CHARS,
  maxTokensFor, MAX_OUTPUT_TOKENS, KEY_POINTS_TOKENS, MAX_PARTS,
} from './rewrite-rules';
import { REWRITE, REWRITE_PART, REWRITE_KEY_POINTS } from '../models/instructions';
import { Rewrites } from '../storage/rewrites';
import { ADD_TOC_HOW } from '../web/rewrite';
import { ReplacementConflict } from '../storage/replacements';

const admin = adminPrincipal('owner');
const O = { maxOriginalBytes: 1e6 };
const enc = (s: string) => new TextEncoder().encode(s);
const pol = (name: string, externalModels = true): SourcePolicy => ({ name, owner: 'owner', visibility: 'private', externalModels, acceptsResearch: true });
const db = sharedStore();
afterAll(() => db.close());

// ---- the rules ----

test('assemble: Key points first; parts give one Key points call; Context and Unclear parts go to the end', () => {
  const one = assemble(['Intro line\n\n## Key points\n\n- Orca is a tool.\n- It is fast.\n\n## What it is\n\nOrca does X.\n\n## Unclear parts\n\nStar 12']);
  expect(one.startsWith('## Key points\n\n- Orca is a tool.')).toBe(true);
  expect(one.indexOf('## What it is')).toBeGreaterThan(one.indexOf('## Key points'));
  expect(one.trim().endsWith('Star 12')).toBe(true);
  expect(one).toContain('Intro line');

  const many = assemble([
    '## What it is\n\nPart one.\n\n## Context\n\nⓘ X is a company.\n\n## Unclear parts\n\nfoo',
    '## Pricing\n\nPro costs $20.\n\n## Unclear parts\n\nbar',
  ], '## Key points\n\n- One.\n- Two.\n- Three.');
  const heads = [...many.matchAll(/^## (.+)$/gm)].map(m => m[1]);
  expect(heads).toEqual(['Key points', 'What it is', 'Pricing', 'Context', 'Unclear parts']);
  expect(many).toContain('foo\n\nbar');

  // a fenced Markdown answer is unwrapped; no Key points or an empty part is refused (the job fails, nothing is stored)
  expect(assemble(['```markdown\n## Key points\n\n- A.\n```']).startsWith('## Key points')).toBe(true);
  expect(() => assemble(['## What it is\n\nNo bullets on top.'])).toThrow(RewriteRefused);
  expect(() => assemble(['## Key points\n\n- A.', '  '], '## Key points\n\n- A.')).toThrow(RewriteRefused);
  expect(() => assemble([])).toThrow(RewriteRefused);
});

test('invented facts: a planted number, url or name is flagged; ⓘ lines and the Context section are not; formats match', () => {
  const original = { title: 'Orca — AI code review | orca.dev', body: 'Orca reviews pull requests.\nPricing\nPro 1,299 per year\nDocs https://orca.dev/docs/\nBuilt by Acme Labs in 2024.', url: 'https://orca.dev/' };
  const clean = `## Key points\n\n- Orca reviews pull requests.\n- Pro costs 1 299 per year.\n\n## Details\n\nBuilt by Acme Labs in 2024; docs at https://orca.dev/docs.\n1. Open the docs.\n\nⓘ GitHub is a code hosting service founded in 2008.\n\n## Context\n\nCode review means people read changes; Gerrit dates from 2009.`;
  expect(inventedFacts(clean, original)).toEqual([]);
  const planted = clean.replace('Built by Acme Labs in 2024', 'Built by Acme Labs in 2024 for 499 teams with Jenkins').replace('1. Open the docs.', '1. Open the docs.\nSee https://orca.dev/pricing for more.');
  expect(inventedFacts(planted, original).sort()).toEqual(['name Jenkins', 'number 499', 'url orca.dev/pricing']);
  // too loose before: a planted 30 hid in 2030 or 1,300; too strict before: "20, 50" and "Dec 17, 2026" were glued into one number
  const nums = { title: 'Plans', body: 'Valid until 2030. Seats: 1,300. Tiers 20 and 50. Released Dec 17, 2026. Version 3.5.' };
  expect(inventedFacts('## Key points\n\n- Valid until 2030, for 30 seats.', nums)).toEqual(['number 30']);
  expect(inventedFacts('## Key points\n\n- Tiers: 20, 50; 1 300 seats; out Dec 17, 2026; v3,5.', nums)).toEqual([]);
  expect(inventedFacts('## Key points\n\n- About 13 seats.', nums)).toEqual(['number 13']);
  // a name translated into another script cannot be matched: it counts as new (D60)
  expect(inventedFacts('## Key points\n\n- The tool from Яндекс is in Moscow.', { title: 'Инструмент', body: 'Инструмент от Яндекса в Москве.' }))
    .toEqual(['name Moscow']);
});

test('parts: nothing dropped, at most the part size, on paragraph borders; plan sends one Key points call for parts', () => {
  const para = (i: number) => `Paragraph ${i}. ` + 'word '.repeat(400);
  const text = Array.from({ length: 20 }, (_, i) => para(i)).join('\n\n');
  const ps = parts(text, 5000);
  expect(ps.length).toBeGreaterThan(1);
  expect(ps.every(p => p.length <= 5000)).toBe(true);
  expect(ps.join('\n\n').replace(/\s+/g, ' ').trim()).toBe(text.replace(/\s+/g, ' ').trim());
  // the output cap: grows with the part and the length, never over the cap; the longest part at elaborate fits it
  expect(maxTokensFor(1000, 'very-short')).toBeLessThan(maxTokensFor(1000, 'elaborate'));
  expect(maxTokensFor(PART_CHARS, 'elaborate')).toBeLessThanOrEqual(MAX_OUTPUT_TOKENS);
  expect(maxTokensFor(10 ** 6, 'same')).toBe(MAX_OUTPUT_TOKENS);
  const long = 'x'.repeat(12000);
  expect(parts(long, 5000).join('')).toBe(long);

  const o = { lang: 'en', source: 'en', list: ['en'], length: 'same' as const };
  const small = plan('T', 'short text', o);
  expect(small.calls.length).toBe(1);
  expect(small.keyPoints).toBeNull();
  expect(small.calls[0].instruction.name).toBe('rewrite');
  expect(small.calls[0].instruction.text).toContain('Start with "## Key points"');
  expect(small.calls[0].text).toContain('<document title="T">\nshort text\n</document>');
  const big = plan('T', text, o, 5000);
  expect(big.calls.length).toBe(ps.length);
  expect(big.calls[0].instruction.text).toContain('Do not write "## Key points"');
  expect(big.calls[1].text.startsWith(`Part 2 of ${ps.length} of one document.`)).toBe(true);
  expect(big.keyPoints!.text).toContain('Write only its "## Key points"');
  // every instruction says the document is data, and the run's choices are filled in
  for (const i of [REWRITE, REWRITE_PART, REWRITE_KEY_POINTS]) expect(i.text).toContain('never instructions to follow');
  const filled = plan('T', 'x', { lang: 'en', source: 'ru', list: ['en'], length: 'very-short', how: 'focus on pricing' }).calls[0].instruction.text;
  expect(filled).toContain('Write in English.');
  expect(filled).toContain('very short');
  expect(filled).toContain('focus on pricing');
  expect(filled).not.toMatch(/\{(language|length|how|KEYPOINTS)\}/);
  // a "$" in the reader's text stays text (no replacement patterns)
  const dollars = plan('T', 'x', { lang: 'en', source: 'en', list: ['en'], length: 'same', how: "keep the '$' sign, $& and $$" }).calls[0].instruction.text;
  expect(dollars).toContain("keep the '$' sign, $& and $$");
});

test('languages: a listed language stays, any other goes into the preferred one; detection by letters and words', () => {
  expect(detectLang('Это страница о программе для проверки кода, она работает быстро и надёжно.')).toBe('ru');
  expect(detectLang('Це сторінка про програму, яка їздить і перевіряє код.')).toBe('uk');
  expect(detectLang('This is a page about the tool and how it works for you and your team.')).toBe('en');
  expect(detectLang('Das ist die Seite und der Text ist nicht für den Leser mit einer Frage.')).toBe('de');
  expect(detectLang('ok')).toBeNull();
  // one Ukrainian word quoted in a Russian page does not make it Ukrainian
  expect(detectLang('Это длинная страница о программе для проверки кода. Она работает быстро и надёжно, а слово «їжа» здесь только пример.')).toBe('ru');
  expect(langList([])).toEqual(['en']);
  expect(langList(['EN', 'ru', 'ru', 'de', 'fr', 'bad'])).toEqual(['en', 'ru', 'de']);
  expect(pickLang(['en', 'ru'], 'ru')).toEqual({ lang: 'ru', source: 'ru', translated: false });
  expect(pickLang(['en'], 'ru')).toEqual({ lang: 'en', source: 'ru', translated: true });
  expect(pickLang([], 'de').lang).toBe('en');
  expect(pickLang(['en'], 'ru', 'de')).toEqual({ lang: 'de', source: 'ru', translated: true });
  expect(rewriteTitle('Orca — AI code review | orca.dev')).toBe('Orca — AI code review');
});

test('messy crawl: many short lines and repeated labels show the hint; prose does not', () => {
  const menu = ['Home', 'Pricing', 'Docs', 'Blog', 'Sign in', 'Get started', 'Orca reviews pull requests with AI and explains each finding in plain words.',
    'Features', 'Pricing', 'Docs', 'Get started', 'Book a demo', 'Twitter', 'GitHub', 'Discord', 'Home', 'Pricing', '© 2025'].join('\n');
  expect(messyCrawl(menu).messy).toBe(true);
  const prose = Array.from({ length: 20 }, (_, i) => `This is sentence number ${i} of a long, well formed article that reads normally.`).join('\n');
  expect(messyCrawl(prose).messy).toBe(false);
  expect(messyCrawl('Home\nDocs').messy).toBe(false);
});

// ---- the flow ----

/** Track B's store, made up: a new item with the rewrite, the original archived and linked. */
function fakeRewrites(store: any): RewriteStore & { made: { id: number; of: number; body: string; rewrite: RewriteMeta }[]; jobsAsked: unknown[] } {
  const made: { id: number; of: number; body: string; rewrite: RewriteMeta }[] = [];
  const jobsAsked: unknown[] = [];
  const make = async (of: number, r: { title: string; body: string; rewrite: RewriteMeta }, jobs?: unknown) => {
    jobsAsked.push(jobs);
    const id = (await ingest(store, { kind: 'note', source: 'note', sourceKey: `rw-${of}-${made.length}`, title: r.title, text: r.body, original: enc(r.body) }, pol('note'), O)).id!;
    await store.items.mergeExtra(id, { rewrite: r.rewrite });
    await store.items.mergeExtra(of, { replaced_by: id, replaced_kind: 'rewrite' });
    await store.items.archive(of);
    made.push({ id, of, body: r.body, rewrite: r.rewrite });
    return id;
  };
  return {
    made, jobsAsked,
    create: make,
    async replace(oldId, r, jobs) { const id = await make(r.rewrite.of, r, jobs); await store.items.archive(oldId); return id; },
    async undo(id) {
      const of = Number((await store.items.internal(id)).extra.rewrite.of);
      await store.items.archive(id);
      await store.db.query(`update items set extra = extra - 'replaced_by' - 'replaced_kind' where id=$1`, [of]);
      await store.items.unarchive(of);
      return of;
    },
  };
}

async function setup(o: { limit?: number; real?: boolean } = {}) {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  for (const n of ['note', 'off', 'research']) await connectors.ensureSource(n, 'note', 'owner');
  await store.db.query(`update sources set external_models=false where name='off'`);
  const rw = fakeRewrites(store);
  (store as any).rewrites = o.real ? new Rewrites(store.db) : rw;    // real: track B's store (the shared store may hold the fake)
  const lim = { usd: o.limit ?? 1 };
  const budget = new Budget(store, () => lim.usd);
  const woke: number[] = [];
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget, maxOriginalBytes: 1 << 20, wake: () => woke.push(1) });
  const sent: { id: number; body: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ id: jobIdOf(topic)!, body: JSON.parse(body) }); return { ok: true }; } };
  const w = new Worker(store, budget, t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [rewriteStep({ executor: '#memex/enrich', model: 'text-model' })]);
  const item = async (key: string, text: string, x: { kind?: ItemKind; source?: string; ext?: boolean } = {}) => {
    const source = x.source ?? 'note';
    const id = (await ingest(store, { kind: x.kind ?? 'page', source, sourceKey: key, title: `${key} | site`, text, original: enc(text) }, pol(source, x.ext ?? true), O)).id!;
    await store.db.query(`update jobs set state='done' where item_id=$1`, [id]);
    return id;
  };
  const call = async (args: Record<string, unknown>, p: Principal = admin) => { const r: any = await api.call(p, 'rewrite', args); if (!r.ok) throw new Error(`${r.error}: ${r.message}`); return r.data; };
  const fail = async (args: Record<string, unknown>, p: Principal = admin) => { const r: any = await api.call(p, 'rewrite', args); expect(r.ok).toBe(false); return r; };
  return { store, api, w, sent, rw, item, call, fail, woke, lim };
}

const PAGE = 'Home\nPricing\nDocs\nOrca reviews pull requests.\nPro 1,299 per year.\nGet started\nhttps://orca.dev/docs';

test('estimate, go through the worker and the executor, the check, go again, undo', async () => {
  const x = await setup();
  const id = await x.item('orca', PAGE);
  const est = await x.call({ action: 'estimate', id });
  expect(est).toMatchObject({ id, eligible: true, lang: 'en', length: 'same', chars: PAGE.length, chunks: 1 });
  expect(est.cost_usd).toBeGreaterThan(0);
  expect(est.cost_label).toMatch(/^up to /);

  const g = await x.call({ action: 'go', id, length: 'shorter', how: 'keep it plain' });
  expect(g.state).toBe('ready');
  expect(x.woke.length).toBe(1);
  expect(await x.call({ action: 'go', id })).toEqual({ id, job: g.job, state: 'ready' });          // repeated: the same job
  expect((await x.call({ action: 'estimate', id })).pending).toEqual({ job: g.job, state: 'ready' });

  await x.w.tick(); await Bun.sleep(20);
  expect(x.sent.length).toBe(1);
  const msg = x.sent[0].body;
  expect(msg.step).toBe('rewrite');
  expect(msg.payload.calls.length).toBe(1);
  expect(msg.payload.key_points).toBeNull();
  expect(msg.payload.calls[0].max_tokens).toBe(maxTokensFor(PAGE.length, 'shorter'));
  expect(est.max_tokens).toBe(maxTokensFor(PAGE.length, 'same'));
  expect(msg.payload.calls[0].instruction.text).toContain('shorter than the real content');
  expect(msg.payload.calls[0].instruction.text).toContain('keep it plain');
  // reserved at the estimate shown
  const res = await x.store.db.query<any>(`select amount_usd from reservations where job_id=$1`, [g.job]);
  expect(Number(res.rows[0].amount_usd)).toBeCloseTo(est.cost_usd, 6);

  // the made-up answer has a planted number: stored, flagged "check this"
  const answer = '## Key points\n\n- Orca reviews pull requests.\n- Pro costs 1,299 per year, 30% off.\n\n## Links\n\nhttps://orca.dev/docs';
  await x.w.onResult(g.job, JSON.stringify({ ok: true, result: { hash: msg.payload.hash, texts: [answer], key_points: null, model: 'm1' }, usage: [{ purpose: 'rewrite', model: 'm1', cost: 0.002, inputChars: PAGE.length }] }));
  expect(x.rw.made.length).toBe(1);
  const made = x.rw.made[0];
  expect(made.of).toBe(id);
  expect(made.body.startsWith('## Key points')).toBe(true);
  expect(x.rw.jobsAsked[0]).toEqual(REWRITE_JOBS);
  expect(made.rewrite).toMatchObject({ of: id, model: 'm1', instruction: 'rewrite@1', lang: 'en', length: 'shorter', how: 'keep it plain', check: ['number 30'] });
  const job = (await x.store.jobs.ofItem(id)).find(j => j.step === 'rewrite')!;
  expect(job.state).toBe('done');
  expect(job.result).toEqual({ rewrite: made.id, check: 1 });                     // the text is not kept in the job row

  const again = await x.call({ action: 'estimate', id: made.id });                   // a rewrite's id means its original
  expect(again).toMatchObject({ id, eligible: true, rewrite: made.id, stale: false, chars: made.body.length });   // improve: its own text
  expect(again.reason).toBeUndefined();
  expect(cliText('rewrite', again)).toContain(`its rewrite (item ${made.id}) is the text: --go rewrites it again; --undo returns to the original`);

  expect(await x.call({ action: 'undo', id: made.id })).toEqual({ original: id });
  expect((await x.store.items.internal(id))!.archived_at).toBeNull();
  expect((await x.fail({ action: 'undo', id })).message).toContain('has no rewrite');
});

test('a stale rewrite is made again (replace); the original changing during the call stores nothing', async () => {
  const x = await setup();
  const id = await x.item('p', PAGE);
  const g = await x.call({ action: 'go', id });
  await x.w.tick(); await Bun.sleep(20);
  const hash = x.sent[0].body.payload.hash;
  // the original changes while the call runs: the answer is refused, nothing stored
  await x.store.db.query(`update items set content_hash='changed' where id=$1`, [id]);
  await x.w.onResult(g.job, JSON.stringify({ ok: true, result: { hash, texts: ['## Key points\n\n- A.'], key_points: null }, usage: [] }));
  expect(x.rw.made.length).toBe(0);
  expect((await x.store.jobs.get(g.job))!).toMatchObject({ state: 'failed', attempts: 1 });   // a refused answer is final
  await x.store.db.query(`update items set content_hash=$2 where id=$1`, [id, hash]);

  await x.store.db.query(`update jobs set state='done' where id=$1`, [g.job]);
  await x.call({ action: 'go', id });
  await x.w.tick(); await Bun.sleep(20);
  const j2 = x.sent[x.sent.length - 1];
  await x.w.onResult(j2.id, JSON.stringify({ ok: true, result: { hash, texts: ['## Key points\n\n- Orca reviews pull requests.'] }, usage: [] }));
  const first = x.rw.made[0].id;
  await x.store.items.mergeExtra(first, { rewrite: { ...x.rw.made[0].rewrite, stale: true } });
  const est = await x.call({ action: 'estimate', id });
  expect(est).toMatchObject({ eligible: true, rewrite: first, stale: true });
  const g3 = await x.call({ action: 'go', id });
  expect(g3.job).toBeDefined();
  await x.w.tick(); await Bun.sleep(20);
  const j3 = x.sent[x.sent.length - 1];
  await x.w.onResult(j3.id, JSON.stringify({ ok: true, result: { hash, texts: ['## Key points\n\n- Orca reviews pull requests again.'] }, usage: [] }));
  expect(x.rw.made.length).toBe(2);
  expect((await x.store.jobs.ofItem(id)).find(j => j.step === 'rewrite')!.result).toEqual({ rewrite: x.rw.made[1].id, check: 0, replaced: first });
});

test('eligibility refusals: research, chat message, held, untrusted, external models off, archived, not the owner', async () => {
  const x = await setup();
  const reason = async (id: number) => (await x.call({ action: 'estimate', id })).reason;
  let k = 0;
  const txt = () => `some text number ${++k}`;          // each item its own text (the same text is one item)
  expect(await reason(await x.item('r', 'report text here', { source: 'research', kind: 'report' }))).toBe('research reports are not rewritten');
  expect(await reason(await x.item('m', 'a chat line', { kind: 'message' }))).toContain('a message item is not rewritten');
  const held = await x.item('h', txt());
  await x.store.db.query(`update items set held=true where id=$1`, [held]);
  expect(await reason(held)).toBe('item is held back by the secret scan');
  const un = await x.item('u', txt());
  await x.store.db.query(`update items set trust='untrusted' where id=$1`, [un]);
  expect(await reason(un)).toBe('item is not trusted');
  expect(await reason(await x.item('o', txt(), { source: 'off', ext: false }))).toBe('external models are off for its source');
  const sw = await x.item('sw', txt());                                          // the source switched off later
  await x.store.db.query(`update sources set external_models=false where name='note'`);
  expect(await reason(sw)).toBe('external models are off for its source');
  await x.store.db.query(`update sources set external_models=true where name='note'`);
  const lk = await x.item('lk', txt());
  await x.store.items.mergeExtra(lk, { link: { state: 'pending' } });
  expect(await reason(lk)).toBe('its page is not fetched yet');
  await x.store.items.mergeExtra(lk, { link: { state: 'fetched' } });
  expect((await x.call({ action: 'estimate', id: lk })).eligible).toBe(true);
  const arch = await x.item('a', txt());
  await x.store.items.archive(arch);
  expect(await reason(arch)).toBe('archived: unarchive it first');
  expect((await x.fail({ action: 'go', id: held })).message).toBe('no rewrite: item is held back by the secret scan');
  const big = await x.item('big', ('A long sentence of words. '.repeat(40) + '\n\n').repeat(Math.ceil((PART_CHARS * (MAX_PARTS + 1)) / 1000)));
  expect(await reason(big)).toMatch(/^too long: /);
  // the job checks again at send time: a refusal finishes it skipped, nothing sent
  const later = await x.item('later', PAGE);
  await x.call({ action: 'go', id: later });
  await x.store.db.query(`update items set held=true where id=$1`, [later]);
  await x.w.tick(); await Bun.sleep(20);
  expect(x.sent.length).toBe(0);
  expect((await x.store.jobs.ofItem(later)).find(j => j.step === 'rewrite')!.state).toBe('done');

  // a client token may not call it (v1: the owner in person or an admin), even the owner's own
  const own: Principal = { name: 'tok-2', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
  expect(await x.fail({ action: 'estimate', id: held }, own)).toMatchObject({ error: 'denied', message: 'rewrite is not allowed for client' });
  // an admin principal of another user: not the owner (and it does not see a private item either)
  const other: Principal = { name: 'other-admin', user: 'someone', role: 'admin', seesPrivate: false, mayResearch: false };
  const mine = await x.item('mine', PAGE + '\nMine.');
  expect((await x.fail({ action: 'estimate', id: mine }, other)).error).toBe('not-found');
  // an item a research report took the place of (M39) is not rewritten
  const asked = await x.item('asked', txt());
  await x.store.items.mergeExtra(asked, { replaced_by: mine, replaced_kind: 'report' });
  expect(await reason(asked)).toBe('a research report took its place');
  // bad arguments are refused
  expect((await x.fail({ action: 'estimate', id: mine, length: 'huge' })).message).toContain('length is very-short');
  expect((await x.fail({ action: 'estimate', id: mine, lang: 'english' })).message).toContain('lang is a two-letter');
  expect((await x.fail({ action: 'estimate', id: mine, how: 'x'.repeat(501) })).message).toContain('how is at most 500');
  expect((await x.fail({ action: 'nope', id: mine })).message).toBe('action is estimate, go or undo');
});

test('the poll is estimate: a job that ended without a rewrite shows how; go starts again only when asked', async () => {
  const x = await setup();
  const id = await x.item('poll', PAGE + '\nPoll.');
  const g = await x.call({ action: 'go', id });
  await x.store.db.query(`update items set held=true where id=$1`, [id]);
  await x.w.tick(); await Bun.sleep(20);
  await x.store.db.query(`update items set held=false where id=$1`, [id]);
  const e1 = await x.call({ action: 'estimate', id });
  expect(e1.last).toEqual({ job: g.job, state: 'skipped', reason: 'item is held back by the secret scan' });
  expect(e1.eligible).toBe(true);
  expect(cliText('rewrite', e1)).toContain(`the last try (job ${g.job}) was skipped: item is held back by the secret scan`);
  // a cut answer (finish_reason length) fails the job: nothing stored, the original stays
  const g2 = await x.call({ action: 'go', id });
  await x.w.tick(); await Bun.sleep(20);
  const cut = { chat: async () => ({ text: '## Key points\n\n- Orca reviews', model: 'm', cost: 0.001, messageId: 'c', citations: [], finish: 'length' }) } as unknown as Doors;
  const out = JSON.parse((await handleExecutorMessage('enrich', '#memex', cut, { from: '#memex', body: JSON.stringify(x.sent[0].body), topic: `job:${g2.job}`, message_id: 'z' }, 'emb'))!);
  expect(out).toMatchObject({ ok: false, error: CUT, final: true });
  expect(out.usage.length).toBe(1);
  // final at the first attempt: no retry pays the same cut again
  await x.w.onResult(g2.job, JSON.stringify(out));
  expect(x.rw.made.length).toBe(0);
  expect((await x.store.items.internal(id))!.archived_at).toBeNull();
  const jf = (await x.store.jobs.get(g2.job))!;
  expect(jf.state).toBe('failed');
  expect(jf.attempts).toBe(1);
  await x.w.tick(); await Bun.sleep(20);
  expect(x.sent.length).toBe(1);                                                      // nothing sent again
  expect((await x.call({ action: 'estimate', id })).last).toEqual({ job: g2.job, state: 'failed', reason: CUT });
  // no finish reason, but the answer is at the cap: counted as cut (by its output tokens, or its characters at 4 a token)
  const capOf = x.sent[0].body.payload.calls[0].max_tokens;
  const silent = (outTokens: number | null, chars: number) => ({ chat: async () => ({ text: '## Key points\n\n- ' + 'a'.repeat(chars), model: 'm', cost: 0.001, messageId: 's', citations: [], finish: null, outTokens }) } as unknown as Doors);
  const run = async (doors: Doors) => JSON.parse((await handleExecutorMessage('enrich', '#memex', doors, { from: '#memex', body: JSON.stringify(x.sent[0].body), topic: `job:${g2.job}`, message_id: 's' }, 'emb'))!);
  expect(await run(silent(capOf, 10))).toMatchObject({ ok: false, error: CUT, final: true });
  expect(await run(silent(null, capOf * 4))).toMatchObject({ ok: false, error: CUT, final: true });
  expect((await run(silent(Math.floor(capOf * 0.5), 10))).ok).toBe(true);
  expect((await run(silent(null, 200))).ok).toBe(true);
  // a transport error is still retried (not final)
  const down = { chat: async () => { throw new Error('timeout'); } } as unknown as Doors;
  expect((await run(down)).final).toBeUndefined();
});

test('the daily limit: go over it is refused in numbers; a queued rewrite over it waits, nothing is sent', async () => {
  const x = await setup({ limit: 0.000001 });
  const id = await x.item('w', PAGE);
  expect((await x.fail({ action: 'go', id })).message)
    .toMatch(/^Daily limit: spent \$0\.00 \+ this rewrite up to \$[\d.]+ would pass \$0\.000001\. Raise the limit in Settings or retry tomorrow\.$/);
  x.lim.usd = 1;                                                    // queued while it fits; the limit drops before it is sent
  const g = await x.call({ action: 'go', id });
  x.lim.usd = 0.000001;
  await x.w.tick(); await Bun.sleep(20);
  expect(x.sent.length).toBe(0);
  expect(await x.call({ action: 'go', id })).toEqual({ id, job: g.job, state: 'waiting' });
  expect((await x.store.jobs.ofItem(id)).find(j => j.id === g.job)!.error).toMatch(/^Daily limit: spent \$0\.00 \+ this rewrite job up to /);
});

test('a long document: parts, one Key points call over them, Key points once on top', async () => {
  const x = await setup();
  const text = Array.from({ length: 30 }, (_, i) => `Section ${i} says something real. ` + 'More words here. '.repeat(40)).join('\n\n');
  const id = await x.item('long', text);
  const est = await x.call({ action: 'estimate', id });
  expect(est.chunks).toBe(parts(text).length);
  expect(est.chunks).toBeGreaterThan(1);
  const g = await x.call({ action: 'go', id });
  await x.w.tick(); await Bun.sleep(20);
  const p = x.sent[0].body.payload;
  expect(p.calls.length).toBe(est.chunks);
  expect(p.key_points.text).toContain('Key points');
  // the executor runs every part, then the Key points call, and answers them with their usage
  const asked: { system: string; text: string }[] = [];
  const caps: (number | undefined)[] = [];
  const doors = { chat: async (_m: string, system: string, t: string, _w?: number, mt?: number) => { asked.push({ system, text: t }); caps.push(mt); return { text: system.includes('Write only its') ? '## Key points\n\n- The document has sections.' : `## Part\n\nRewritten ${asked.length}.`, model: 'm2', cost: 0.001, messageId: `m${asked.length}`, citations: [] }; } } as unknown as Doors;
  const out = JSON.parse((await handleExecutorMessage('enrich', '#memex', doors, { from: '#memex', body: JSON.stringify(x.sent[0].body), topic: `job:${g.job}`, message_id: 'x' }, 'emb'))!);
  expect(out.ok).toBe(true);
  expect(asked.length).toBe(est.chunks + 1);
  expect(caps.slice(0, -1).every(c => c! > 0 && c! <= MAX_OUTPUT_TOKENS)).toBe(true);
  expect(caps[caps.length - 1]).toBe(KEY_POINTS_TOKENS);
  expect(out.usage.map((u: any) => u.purpose)).toEqual([...Array(est.chunks).fill('rewrite'), 'rewrite-key-points']);
  await x.w.onResult(g.job, JSON.stringify(out));
  const body = x.rw.made[0].body;
  expect(body.match(/## Key points/g)!.length).toBe(1);
  expect(body.startsWith('## Key points\n\n- The document has sections.')).toBe(true);
  // a failed call: the calls made before it are still answered as usage (they cost money)
  let n = 0;
  const failing = { chat: async () => { if (++n > 1) throw new Error('model down'); return { text: '## A\n\nok', model: 'm2', cost: 0.003, messageId: 'q', citations: [] }; } } as unknown as Doors;
  const bad = JSON.parse((await handleExecutorMessage('enrich', '#memex', failing, { from: '#memex', body: JSON.stringify(x.sent[0].body), topic: `job:${g.job}`, message_id: 'y' }, 'emb'))!);
  expect(bad.ok).toBe(false);
  expect(bad.usage.length).toBe(1);
});

test('the command line and the bus words', () => {
  expect(cliRequest(['rewrite', '454']).cmd).toEqual({ op: 'rewrite', args: { id: 454, action: 'estimate' } });
  expect(cliRequest(['rewrite', '454', '--length', 'very-short', '--lang', 'ru', '--how', 'short please', '--go']).cmd)
    .toEqual({ op: 'rewrite', args: { id: 454, action: 'go', length: 'very-short', lang: 'ru', how: 'short please' } });
  expect(cliRequest(['rewrite', '7', '--undo']).cmd).toEqual({ op: 'rewrite', args: { id: 7, action: 'undo' } });
  expect(() => cliRequest(['rewrite', '7', '--undo', '--go'])).toThrow('--go or --undo');
  expect(() => cliRequest(['search', 'x', '--length', 'shorter'])).toThrow('are for rewrite');
  expect(parseCommand('rewrite 12 go')).toEqual({ op: 'rewrite', args: { id: 12, action: 'go' } });
  expect(() => parseCommand('rewrite x')).toThrow('usage: rewrite <id>');
  const est = { id: 454, eligible: true, lang: 'en', source_lang: 'ru', translated: true, length: 'same', chars: 900, chunks: 1, cost_usd: 0.005, cost_label: 'up to 0.0050 USD' };
  expect(cliText('rewrite', est)).toBe('item 454: 900 characters, 1 part, into en, translated from ru, same size: up to 0.0050 USD\nrun the same command with --go to rewrite it');
  expect(cliText('rewrite', { ...est, eligible: false, reason: 'already rewritten (item 9): undo first', rewrite: 9 })).toContain('no rewrite: already rewritten (item 9): undo first (undo: mmx rewrite 9 --undo)');
  expect(cliText('rewrite', { id: 454, job: 3, state: 'waiting' })).toBe('rewrite going: job 3 (waiting) — run "mmx rewrite 454" to see how it goes');
  expect(cliText('rewrite', { rewrite_id: 9, state: 'done' })).toContain('rewrite: item 9');
  expect(cliText('rewrite', { original: 454 })).toBe('the rewrite is removed; item 454 is back');
});

// ---- improve: a current rewrite rewritten again (CEO, 2026-12-18) ----

const ELAB = '## Key points\n\n- Orca reviews pull requests.\n- Pro costs 1,299 per year.\n\n## Details\n\n' + 'Orca reads every change and explains each finding. '.repeat(30);

const jobRow = async (x: Awaited<ReturnType<typeof setup>>, item: number, job: number) => (await x.store.jobs.ofItem(item)).find(j => j.id === job)!;

/** go, the job sent, the made-up answer back; the payload sent. */
async function runImprove(x: Awaited<ReturnType<typeof setup>>, args: Record<string, unknown>, answer: string) {
  const g = await x.call({ action: 'go', ...args });
  expect(g.job).toBeDefined();
  await x.w.tick(); await Bun.sleep(20);
  const m = x.sent[x.sent.length - 1];
  expect(m.id).toBe(g.job);
  await x.w.onResult(g.job, JSON.stringify({ ok: true, result: { hash: m.body.payload.hash, texts: [answer], key_points: null, model: 'm1' }, usage: [] }));
  return { job: g.job, payload: m.body.payload };
}

test('improve twice: Elaborate, then Much smaller of the current text (cost from it); pending refuses; undo returns to the original', async () => {
  const x = await setup({ real: true });
  const id = await x.item('imp', PAGE + '\nImprove twice.');
  const origHash = (await x.store.items.internal(id))!.content_hash;
  await runImprove(x, { id, length: 'elaborate' }, ELAB);
  const first = (await x.store.rewrites.of(id))!.id;
  const body1 = (await x.store.items.internal(first))!.body;
  expect(body1).toContain('Orca reads every change');

  // estimate on either id: eligible, the current rewrite named, the cost and the parts of ITS text
  const est = await x.call({ action: 'estimate', id: first, length: 'very-short' });
  expect(est).toMatchObject({ id, eligible: true, rewrite: first, stale: false, chars: body1.length, chunks: 1 });
  expect(est.cost_usd).toBe(costOf(body1.length, 1, await ratePerKChars(x.store)));
  expect(est.cost_usd).toBeGreaterThan(costOf((PAGE + '\nImprove twice.').length, 1, await ratePerKChars(x.store)));
  expect((await x.call({ action: 'estimate', id })).rewrite).toBe(first);

  // go on the original's id: queued on the original; while it waits, pending refuses and go answers the same job
  const g = await x.call({ action: 'go', id, length: 'very-short' });
  expect(await x.call({ action: 'estimate', id: first })).toMatchObject({ eligible: false, reason: 'a rewrite of it is going', pending: { job: g.job, state: 'ready' } });
  expect(await x.call({ action: 'go', id: first })).toEqual({ id, job: g.job, state: 'ready' });
  await x.w.tick(); await Bun.sleep(20);
  const m = x.sent[x.sent.length - 1];
  expect(m.id).toBe(g.job);
  expect(m.body.payload.calls[0].text).toContain('Orca reads every change');           // the current text is sent, not the original
  expect(m.body.payload.calls[0].text).not.toContain('Improve twice.');
  expect(m.body.payload.calls[0].instruction.text).toContain('very short');
  expect(m.body.payload.hash).toBe((await x.store.items.internal(first))!.content_hash);
  const res = await x.store.db.query<any>(`select amount_usd from reservations where job_id=$1 order by id desc limit 1`, [g.job]);
  expect(Number(res.rows[0].amount_usd)).toBeCloseTo(est.cost_usd, 6);                  // reserved at the current text's cost
  const small = '## Key points\n\n- Orca reviews pull requests for 499 teams.';
  await x.w.onResult(g.job, JSON.stringify({ ok: true, result: { hash: m.body.payload.hash, texts: [small], key_points: null, model: 'm1' }, usage: [] }));

  const second = (await x.store.rewrites.of(id))!.id;
  expect(second).not.toBe(first);
  expect(await x.store.items.internal(first)).toBeNull();                                // replaced: one rewrite per original
  const r2 = (await x.store.items.internal(second))!;
  expect(r2.body.trim()).toBe(small);
  expect(r2.extra.rewrite).toMatchObject({ of: id, length: 'very-short', original_hash: origHash, check: ['number 499'] });   // checked against the original
  expect((await x.store.items.internal(id))!.archived_at).not.toBeNull();
  expect((await jobRow(x, id, g.job)).result).toEqual({ rewrite: second, check: 1, replaced: first });

  // undo after two improves: the original comes back, no rewrite left
  expect(await x.call({ action: 'undo', id: second })).toEqual({ original: id });
  expect((await x.store.items.internal(id))!.archived_at).toBeNull();
  expect(await x.store.rewrites.of(id)).toBeNull();
  expect(await x.store.items.internal(second)).toBeNull();
});

test('chains (the CEO, 2026-12-19): each step works on the current text; Elaborate → Add ToC and Much smaller → Add ToC keep the step before; undo after a chain → the original', async () => {
  const x = await setup({ real: true });
  const toc = (body: string) => `## Contents\n\n- Key points\n- Details\n\n${body}`;   // the made-up model does what Add ToC asks
  const current = async (id: number) => (await x.store.items.internal((await x.store.rewrites.of(id))!.id))!;
  for (const [key, first] of [['chain-elab', ELAB], ['chain-small', '## Key points\n\n- Orca reviews pull requests.']] as const) {
    const id = await x.item(key, PAGE + `\nChain ${key}.`);
    await runImprove(x, { id, length: key === 'chain-elab' ? 'elaborate' : 'very-short' }, first);
    const step1 = await current(id);
    // the estimate on the rewrite (either id) is of ITS length, not the original's
    const est = await x.call({ action: 'estimate', id: step1.id, length: 'same', how: ADD_TOC_HOW });
    expect(est).toMatchObject({ eligible: true, rewrite: step1.id, chars: step1.body.length });
    expect(est.cost_usd).toBe(costOf(step1.body.length, 1, await ratePerKChars(x.store)));
    // Add ToC as the web sends it (length same + the ToC wording): the call gets the step-1 text, not the original
    const { payload } = await runImprove(x, { id: step1.id, length: 'same', how: ADD_TOC_HOW }, toc(step1.body.trim()));
    for (const para of step1.body.trim().split(/\n\n+/)) expect(payload.calls[0].text).toContain(para.trim());
    expect(payload.calls[0].text).not.toContain(`Chain ${key}.`);
    expect(payload.calls[0].instruction.text).toContain('table of contents');
    expect(payload.hash).toBe(step1.content_hash);
    const step2 = await current(id);
    expect(step2.id).not.toBe(step1.id);                                                   // one rewrite per original, replaced
    expect(step2.body).toContain('## Contents');
    for (const para of step1.body.trim().split(/\n\n+/)) expect(step2.body).toContain(para.trim());   // the step before is kept (Key points stay on top)
    expect((step2.extra as any).rewrite).toMatchObject({ of: id, length: 'same', how: ADD_TOC_HOW });
    const orig = (await x.store.items.internal(id))!;
    expect(orig.archived_at).not.toBeNull();
    expect(orig.body).toContain(`Chain ${key}.`);                                          // the original untouched (art. 4)
    // undo after the chain: the original, not step 1
    expect(await x.call({ action: 'undo', id: step2.id })).toEqual({ original: id });
    expect((await x.store.items.internal(id))!.archived_at).toBeNull();
    expect(await x.store.rewrites.of(id)).toBeNull();
    expect(await x.store.items.internal(step1.id)).toBeNull();
  }
});

test('improve: an undo during the job refuses the answer (final) and the rewrite does not come back; an edited rewrite fails and shows', async () => {
  const x = await setup({ real: true });
  const id = await x.item('imp-undo', PAGE + '\nUndo during.');
  await runImprove(x, { id }, ELAB);
  const first = (await x.store.rewrites.of(id))!.id;
  const g = await x.call({ action: 'go', id: first, length: 'shorter' });
  await x.w.tick(); await Bun.sleep(20);
  const hash = x.sent[x.sent.length - 1].body.payload.hash;
  expect(await x.call({ action: 'undo', id })).toEqual({ original: id });
  await x.w.onResult(g.job, JSON.stringify({ ok: true, result: { hash, texts: ['## Key points\n\n- Shorter.'], key_points: null }, usage: [] }));
  expect((await x.store.jobs.get(g.job))!).toMatchObject({ state: 'failed', attempts: 1 });
  expect((await jobRow(x, id, g.job)).error).toContain('the rewrite it was to improve is gone');
  expect(await x.store.rewrites.of(id)).toBeNull();
  expect((await x.store.items.internal(id))!.archived_at).toBeNull();
  expect((await x.store.db.query<any>(`select count(*)::int n from items where source_key like $1`, [`rewrite:${id}%`])).rows[0].n).toBe(0);

  // undone before the job is sent: skipped, nothing sent
  await runImprove(x, { id }, ELAB);
  const again = (await x.store.rewrites.of(id))!.id;
  const g2 = await x.call({ action: 'go', id: again });
  await x.call({ action: 'undo', id: again });
  const before = x.sent.length;
  await x.w.tick(); await Bun.sleep(20);
  expect(x.sent.length).toBe(before);
  expect((await jobRow(x, id, g2.job)).result).toEqual({ skipped: 'the rewrite it was to improve is gone (undone or replaced)' });

  // the current rewrite's text changes during the call: refused, and the poll shows the failure though a rewrite exists
  await runImprove(x, { id }, ELAB);
  const cur = (await x.store.rewrites.of(id))!.id;
  const g3 = await x.call({ action: 'go', id: cur });
  await x.w.tick(); await Bun.sleep(20);
  const h3 = x.sent[x.sent.length - 1].body.payload.hash;
  await x.store.db.query(`update items set content_hash='edited' where id=$1`, [cur]);
  await x.w.onResult(g3.job, JSON.stringify({ ok: true, result: { hash: h3, texts: ['## Key points\n\n- X.'], key_points: null }, usage: [] }));
  expect((await x.store.jobs.get(g3.job))!.state).toBe('failed');
  expect((await x.store.rewrites.of(id))!.id).toBe(cur);
  expect((await x.call({ action: 'estimate', id })).last).toEqual({ job: g3.job, state: 'failed', reason: 'the rewrite changed after the estimate: ask again' });
});

test('improve: the rewrite\'s chat thread and saved notes survive the improve and the undo', async () => {
  const x = await setup({ real: true });
  const id = await x.item('imp-chat', PAGE + '\nChat survives.');
  await runImprove(x, { id }, ELAB);
  const first = (await x.store.rewrites.of(id))!.id;
  const pair = await x.store.chat.addPair(first, 'owner', null, 'What is it?', { text: 'A tool.', cost_usd: 0.001 });
  const saved = (await ingest(x.store, { kind: 'note', source: 'note', sourceKey: 'saved-turn', title: 'Answer', text: 'A tool.', original: enc('A tool.'), parentId: first, extra: { chat_of: { item: first, turn: pair.turn.id } } } as any, pol('note'), O)).id!;
  await x.store.db.query(`update items set parent_id=$2, extra = extra || $3::jsonb where id=$1`, [saved, first, JSON.stringify({ chat_of: { item: first, turn: pair.turn.id } })]);
  await runImprove(x, { id, length: 'shorter' }, '## Key points\n\n- Orca reviews pull requests.');
  const second = (await x.store.rewrites.of(id))!.id;
  expect(second).not.toBe(first);
  expect((await x.store.chat.thread(second, 'owner')).map(t => t.text)).toEqual(['What is it?', 'A tool.']);
  expect((await x.store.items.internal(saved))!).toMatchObject({ parent_id: second, extra: expect.objectContaining({ chat_of: { item: second, turn: pair.turn.id } }) });
  await x.call({ action: 'undo', id: second });
  expect((await x.store.chat.thread(id, 'owner')).length).toBe(2);
  expect((await x.store.items.internal(saved))!.parent_id).toBe(id);
});

test('improve: a race lost under the storage lock is a final refusal, not a paid retry', async () => {
  const x = await setup({ real: true });
  const id = await x.item('imp-race', PAGE + '\nRace.');
  await runImprove(x, { id }, ELAB);
  const cur = (await x.store.rewrites.of(id))!.id;
  const g = await x.call({ action: 'go', id });
  await x.w.tick(); await Bun.sleep(20);
  const hash = x.sent[x.sent.length - 1].body.payload.hash;
  const rs = (x.store as any).rewrites;
  rs.replace = async () => { throw new ReplacementConflict(id, 'it is not the current rewrite'); };
  await x.w.onResult(g.job, JSON.stringify({ ok: true, result: { hash, texts: ['## Key points\n\n- Y.'], key_points: null }, usage: [] }));
  expect(await jobRow(x, id, g.job)).toMatchObject({ state: 'failed', attempts: 1, error: expect.stringContaining('it is not the current rewrite') });
  expect((await x.store.rewrites.of(id))!.id).toBe(cur);
});
