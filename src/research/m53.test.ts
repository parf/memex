// M53 (D77): one subject per report. A request whose name means several things is split (2–3), put to the owner
// (4–5) or sent back to be narrowed (6+); children never fork; the fork note is out of the index. Made-up doors only.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { ingest } from '../ingest/ingest';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { researchSteps, chooseQuestion, forkInto } from './steps';
import { runResearch, runRealResearch, type ResearchDoors, type RealPayload } from './work';
import { DEFAULT_DEPTHS, checkSubject, forkPlan, mixedPhrase, FORK_LIST_MAX } from './rules';
import { RESEARCH_PLAN, RESEARCH_SEARCH, RESEARCH_GAP, RESEARCH_WRITE, RESEARCH_PICK, RESEARCH_SUBJECT } from '../models/instructions';
import { parseCommand } from '../bus/commands';
import { adminPrincipal, isIndexable, type SourcePolicy } from '../core/model';
import type { Store } from '../storage/db';
import { Api } from '../api/api';
import { Access } from '../access/access';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const TD = { ...DEFAULT_DEPTHS.standard, planModel: 'plan', searchModel: 'sonar', writeModel: 'text', refs: 3, writeReserveUsd: 0.01, ceilingUsd: 0.2 };
const instructions = { plan: RESEARCH_PLAN, search: RESEARCH_SEARCH, gap: RESEARCH_GAP, write: RESEARCH_WRITE, pick: RESEARCH_PICK, subject: RESEARCH_SUBJECT };

// made-up search results: each search cites two pages; the subject check names `n` things found at them
function doors(o: { things?: number; costs?: Record<string, number> } = {}) {
  const calls: { kind: string; user: string }[] = [];
  let s = 0;
  const d: ResearchDoors = {
    async decide(model) { return { answers: {}, cost: 0, model, messageId: 'd' }; },
    async chat(model, sys, user) {
      const kind = sys === RESEARCH_PLAN.text ? 'plan' : sys === RESEARCH_GAP.text ? 'gap' : sys === RESEARCH_SEARCH.text ? 'search'
        : sys === RESEARCH_PICK.text ? 'pick' : sys === RESEARCH_SUBJECT.text ? 'subject' : 'write';
      calls.push({ kind, user });
      const cost = o.costs?.[kind] ?? 0.01;
      if (kind === 'plan') return { text: '{"questions":["what is it"],"outline":["What it is"],"queries":["api-anything","api-anything github"]}', citations: [], cost, model, messageId: 'p' };
      if (kind === 'gap') return { text: '{"missing":[],"queries":[]}', citations: [], cost, model, messageId: 'g' };
      if (kind === 'pick') return { text: '{"urls":[]}', citations: [], cost, model, messageId: 'k' };
      if (kind === 'search') { s++; return { text: `api-anything answer ${s}`, citations: [{ url: `https://s${s}.example.org/a`, title: `A${s}` }, { url: `https://s${s}.example.org/b`, title: `B${s}` }], cost, model, messageId: 's' + s }; }
      if (kind === 'subject') {
        const n = o.things ?? 1;
        if (n < 2) return { text: '{"one":true}', citations: [], cost, model, messageId: 'j' };
        const cands = Array.from({ length: n }, (_, i) => ({ name: `Thing ${i + 1}`, line: `the ${i + 1}th api-anything`, url: i === 0 ? 'https://s1.example.org/a' : i === 1 ? 'https://made-up.example.net/x' : 'https://s2.example.org/b' }));
        return { text: JSON.stringify({ one: false, name: 'api-anything', candidates: cands }), citations: [], cost, model, messageId: 'j' };
      }
      return { text: '## Summary\napi-anything is a tool [1].', citations: [], cost, model, messageId: 'w', finish: 'stop' };
    },
    async fetch(url) {
      return { page: { url, final_url: url, status: 200, title: 'T ' + url, text: `api-anything facts on ${url}.`, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/markdown' }, messageId: 'f' };
    },
  };
  return { d, calls };
}

const payload = (over: Partial<RealPayload> = {}): RealPayload => ({
  run: 1, subject: 'api-anything', body: '', mode: 'topic', depth: 'standard', cfg: TD, budgetUsd: TD.ceilingUsd, timeBudgetMs: 60_000,
  links: [], have: [], known: [], languages: ['en'], instructions, ...over,
});

// ---- rules ----

test('the subject answer, checked by code: a made-up source is dropped, a broken or single answer is one subject; the counts decide', () => {
  const seen = new Set(['https://a.example.org/1', 'https://b.example.org/2']);
  const r = checkSubject(JSON.stringify({ one: false, name: 'orca', candidates: [
    { name: 'Orca terminal', line: 'a GPU terminal', url: 'https://a.example.org/1' },
    { name: 'Orca screen reader', line: 'GNOME accessibility', url: 'https://invented.example.com/' },
    { name: 'orca terminal', line: 'the same again', url: 'https://b.example.org/2' },   // a repeat (case aside)
  ] }), seen);
  expect(r).toEqual({ name: 'orca', candidates: [
    { name: 'Orca terminal', line: 'a GPU terminal', url: 'https://a.example.org/1' },
    { name: 'Orca screen reader', line: 'GNOME accessibility', url: null },   // art. 3: never a source the run did not see
  ] });
  // the same page with a trailing slash is the page the run saw (kept as the run saw it)
  expect(checkSubject(JSON.stringify({ candidates: [{ name: 'X', url: 'https://a.example.org/1/' }, { name: 'Y', url: 'https://b.example.org/2' }] }), seen))
    .toEqual({ name: 'X', candidates: [{ name: 'X', line: '', url: 'https://a.example.org/1' }, { name: 'Y', line: '', url: 'https://b.example.org/2' }] });
  expect(checkSubject('{"one":true}', seen)).toEqual({ one: true });
  expect(checkSubject('not json', seen)).toEqual({ one: true });
  expect(checkSubject('{"candidates":[{"name":"only one"}]}', seen)).toEqual({ one: true });
  const many = checkSubject(JSON.stringify({ candidates: Array.from({ length: 20 }, (_, i) => ({ name: `T${i}` })) }), seen);
  expect('candidates' in many && many.candidates.length).toBe(FORK_LIST_MAX);
  expect([1, 2, 3, 4, 5, 6, 12].map(forkPlan)).toEqual(['one', 'auto', 'auto', 'ask', 'ask', 'narrow', 'narrow']);
  expect(chooseQuestion('api-anything', [{ name: 'A', line: 'first', url: 'https://a.example.org/' }, { name: 'B', line: '', url: null }]))
    .toBe('I found 2 different "api-anything". Which one? Reply with numbers, e.g. "2" or "1 3".\n1. A — first https://a.example.org/\n2. B (AI, no page cited)');
});

test('mixed reports by phrase: an ambiguity phrase is found and quoted; an ordinary report is not', () => {
  expect(mixedPhrase('Note: "api-anything" is not one project but three unrelated repositories.')).toBe('not one project');
  expect(mixedPhrase('There are two unrelated projects sharing the name.')).toBe('two unrelated projects');
  expect(mixedPhrase('The term is ambiguous in the literature.')).toBe('The term is ambiguous');
  expect(mixedPhrase('Orca is a terminal that renders on the GPU. It has several themes.')).toBeNull();
  expect(parseCommand('research mixed')).toEqual({ op: 'researchmixed', args: {} });
  expect(parseCommand('research "mixed"')).toEqual({ op: 'add', args: { text: 'mixed', research: true } });   // the word itself
});

// ---- the run in the executor ----

test('run: after round 1 one subject check; two things stop the run before the writer and answer the candidates', async () => {
  const { d, calls } = doors({ things: 2 });
  const r = await runRealResearch(d, payload());
  expect(calls.map(c => c.kind)).toEqual(['plan', 'search', 'search', 'subject']);   // no writer: nothing mixed is written
  expect(calls[3].user).toContain('api-anything answer 1');
  expect(calls[3].user).toContain('https://s1.example.org/a');
  const f = (r.result as any).fork;
  expect(f.name).toBe('api-anything');
  expect(f.candidates.map((c: any) => c.url)).toEqual(['https://s1.example.org/a', null]);   // the made-up page is dropped
  expect(r.result.report).toBe('');
  expect(r.result.spent_usd).toBeCloseTo(0.04, 6);                                  // the check is counted in the run
  expect((r.result as any).instructions.subject).toBe('research-subject@1');
});

test('run: one thing writes as before; a child never checks; a link is one page; a short budget skips the check and says so', async () => {
  const one = doors({ things: 1 });
  const r1 = await runRealResearch(one.d, payload());
  expect(one.calls.map(c => c.kind)).toEqual(['plan', 'search', 'search', 'subject', 'write']);
  expect(r1.result.report).toContain('## Summary');
  const kid = doors({ things: 3 });
  const r2 = await runRealResearch(kid.d, payload({ child: true }));
  expect(kid.calls.map(c => c.kind)).not.toContain('subject');                     // depth 1: a child never forks
  expect((r2.result as any).fork).toBeUndefined();
  const link = doors({ things: 3 });
  await runRealResearch(link.d, payload({ mode: 'link', links: ['https://s1.example.org/a'] }));
  expect(link.calls.map(c => c.kind)).not.toContain('subject');
  // the ceiling leaves no room for the check once the searches are paid (writer reserve kept): it is skipped, noted
  const tight = doors({ things: 3, costs: { plan: 0.01, search: 0.09 } });
  const r3 = await runRealResearch(tight.d, payload());
  expect(tight.calls.map(c => c.kind)).not.toContain('subject');
  expect(r3.result.notes).toContain('subject check skipped');
  expect(r3.result.report).toContain('## Summary');
});

// ---- the core: fork note, children, the owner's pick ----

class Loop implements JobTransport {
  sent: { topic: string; body: any; to: string }[] = [];
  async send(to: string, topic: string, body: string) { this.sent.push({ to, topic, body: JSON.parse(body) }); return { ok: true }; }
}

async function setup(asked: { id: number; text: string }[] = []) {
  const s = await db.open();
  const t = new Loop();
  const S = { triageExecutor: '#t', researchExecutor: '#r', triageModel: 'jev', searchModel: 'sonar', textModel: 'text', maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 3,
    depths: { standard: TD, deep: { ...DEFAULT_DEPTHS.deep, planModel: 'plan', searchModel: 'sonar', writeModel: 'text', refs: 3, writeReserveUsd: 0.01, ceilingUsd: 0.5 } },
    memexMinCoverage: 0.6, askOwner: async (id: number, text: string) => { asked.push({ id, text }); } };
  const w = new Worker(s, new Budget(s, () => 5), t, { concurrency: 4, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, researchSteps(S));
  const connectors = new Connectors(s, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors, budget: new Budget(s, () => 5), maxOriginalBytes: 1e6, embedQuery: async () => ({ model: 'toy', vector: [1, 0, 0] }) });
  return { s, t, w, api };
}

async function drive(s: Store, w: Worker, t: Loop, things: (payload: any) => number, sent: any[] = []) {
  for (let i = 0; i < 12; i++) {
    await w.tick();
    await Bun.sleep(5);
    const batch = t.sent.splice(0);
    if (!batch.length) { const r = await s.db.query<{ n: number }>(`select count(*)::int n from jobs where state in ('ready','running') and step='research'`); if (!r.rows[0].n) break; continue; }
    for (const m of batch) {
      sent.push(m.body);
      const out = await runResearch(doors({ things: things(m.body.payload) }).d, m.body.payload);
      await w.onResult(jobIdOf(m.topic)!, JSON.stringify({ ok: true, ...out }));
    }
  }
}

async function request(s: Store, key: string) {
  const r = await ingest(s, { kind: 'note', source: 'note', sourceKey: key, title: 'research: api-anything', text: 'research: api-anything', original: enc(key), researchMarker: true }, note, { maxOriginalBytes: 1e6, by: admin });
  return r.id!;
}

test('2 things: two linked children researched on their own (never forking), a fork note out of the index in the request\'s place', async () => {
  const { s, t, w, api } = await setup();
  const req = await request(s, 'm53-two');
  const sent: any[] = [];
  await drive(s, w, t, p => p.child ? 3 : 2, sent);   // a child's doors would answer 3 things: it never asks
  const it = await s.items.internal(req);
  const rs = (it!.extra as any).research;
  expect(rs.state).toBe('forked');
  expect(rs.children).toHaveLength(2);
  // the fork note: one line per thing with the page it was found at (or none) and a link to its research
  const fn = await s.items.internal(rs.report);
  expect(fn!.kind).toBe('report');
  expect(fn!.title).toBe('Found 2 different "api-anything"');
  expect(fn!.body).toContain(`**Thing 1** — the 1th api-anything Found at <https://s1.example.org/a>. Research: [#${rs.children[0]}](/item/${rs.children[0]})`);
  // art. 3: the made-up page is dropped, and the line is marked as the AI's own words
  expect(fn!.body).toContain(`**Thing 2** — the 2th api-anything (AI, no page cited) Research: [#${rs.children[1]}](/item/${rs.children[1]})`);
  expect(fn!.body).not.toContain('made-up.example.net');
  expect(fn!.noindex).toBe('request');
  expect(isIndexable(fn!)).toBe(false);
  expect((await s.replacements.of(req))?.id).toBe(rs.report);                     // it takes the request's place
  // the children: pure requests like the parent, linked back, researched at standard depth with their own reports
  for (const [i, c] of rs.children.entries()) {
    const k = await s.items.internal(c);
    expect(k!.parent_id).toBe(req);
    expect(k!.owner).toBe('owner');
    expect(k!.archived_at).not.toBeNull();
    expect((k!.extra as any).fork_of).toBe(req);
    expect((k!.extra as any).research).toMatchObject({ how: 'fork', depth: 'standard', fork_of: req, state: 'capped' });   // done, at the made-up 3-reference cap
    expect(k!.title).toBe(`research: api-anything — Thing ${i + 1}`);
    const rep = await s.items.internal((k!.extra as any).research.report);
    expect(rep!.body).toContain('## Summary');
    expect(rep!.noindex).toBeNull();                                                // a child's report is a document
  }
  // three research jobs: the parent and two children; only the parent was checked for a subject
  expect(sent.filter(b => b.payload.child)).toHaveLength(2);
  expect(sent.filter(b => !b.payload.child)).toHaveLength(1);
  const runs = await s.runs.ofItem(req);
  expect(runs[0]).toMatchObject({ state: 'done' });
  expect(runs[0].note).toContain('forked into 2');
  // the fork note is skipped by the IDEA pass and the digest pass; the children's reports are not
  const el = await s.ideaRuns.eligible(admin, [], []);
  expect(el.ids).not.toContain(rs.report);
  expect((await s.items.digestsMissing('toy')).ids).not.toContain(rs.report);
  // a request forks once: a retry or Research again of a split request is refused (its parts are researched instead)
  const again = await api.call(admin, 'confirm', { item: req, action: 'retry' });
  expect(again.ok).toBe(false);
  expect((again as any).message).toContain(`its research was split: see item ${rs.report}`);
  const rerun = await api.call(admin, 'research', { id: req });
  expect(rerun.ok).toBe(false);
  expect((rerun as any).message).toContain(`its research was split: see item ${rs.report}; use Research again on one of its parts`);
  await s.close();
});

test('5 things: nothing runs; the owner is asked in plain words; a pick starts only the picked, once', async () => {
  const asked: { id: number; text: string }[] = [];
  const { s, t, w, api } = await setup(asked);
  const req = await request(s, 'm53-five');
  await drive(s, w, t, p => p.child ? 1 : 5);
  const rs = (await s.items.internal(req))!.extra as any;
  expect(rs.research).toMatchObject({ state: 'choose', name: 'api-anything', total: 5 });
  expect(rs.research.candidates).toHaveLength(5);
  expect(asked).toHaveLength(1);
  expect(asked[0].text).toStartWith('I found 5 different "api-anything". Which one? Reply with numbers, e.g. "2" or "1 3".\n1. Thing 1 — the 1th api-anything https://s1.example.org/a\n2. Thing 2');
  expect((await s.db.query(`select id from items where extra->>'fork_of' = $1`, [String(req)])).rows).toHaveLength(0);
  // the pick: out of range or none is refused; a pick of 2 and 4 makes two children and the fork note
  expect((await api.call(admin, 'research', { id: req, pick: [9] })).ok).toBe(false);
  expect((await api.call(admin, 'research', { id: req, pick: [] })).ok).toBe(false);
  // not the owner: no pick, even when the request is visible to that person (a public request)
  await s.db.query(`update items set visibility='public' where id=$1`, [req]);
  const other = await api.call({ ...admin, role: 'client', user: 'other', name: 'other', seesPrivate: false, mayResearch: true } as any, 'research', { id: req, pick: [1] });
  expect(other.ok).toBe(false);
  expect((other as any).message).toBe('only the owner or an admin may pick');
  await s.db.query(`update items set visibility='private' where id=$1`, [req]);
  const r = await api.call(admin, 'research', { id: req, pick: [2, 4, 2] });
  expect(r.ok).toBe(true);
  const kids = (r as any).data.children as number[];
  expect(kids).toHaveLength(2);
  expect((await s.items.internal(kids[1]))!.title).toBe('research: api-anything — Thing 4');
  const after = ((await s.items.internal(req))!.extra as any).research;
  expect(after.state).toBe('forked');
  expect((await s.items.internal(after.report))!.body).toContain('Found 2 different "api-anything"');
  // a second pick is refused (it no longer asks); the children run as normal standard runs
  expect((await api.call(admin, 'research', { id: req, pick: [1] })).ok).toBe(false);
  await drive(s, w, t, () => 1);
  for (const k of kids) expect(((await s.items.internal(k))!.extra as any).research.state).toBe('capped');   // done at the 3-reference cap
  await s.close();
});

test('7 things: narrow the request: the first 5 shown, nothing runs, no question; Dismiss clears it', async () => {
  const asked: { id: number; text: string }[] = [];
  const { s, t, w, api } = await setup(asked);
  const req = await request(s, 'm53-seven');
  await drive(s, w, t, () => 7);
  const rs = ((await s.items.internal(req))!.extra as any).research;
  expect(rs).toMatchObject({ state: 'narrow', total: 7, reason: 'Found 7 different "api-anything": narrow the request' });
  expect(rs.candidates).toHaveLength(5);
  expect(asked).toHaveLength(0);
  expect((await api.call(admin, 'research', { id: req, pick: [1] })).ok).toBe(false);   // nothing to pick from
  const act = await s.requests.active('owner');
  expect(act.find(a => a.id === req)).toMatchObject({ state: 'narrow', name: 'api-anything', total: 7 });
  expect((await api.call(admin, 'confirm', { item: req, action: 'dismiss' })).ok).toBe(true);
  expect((await s.requests.active('owner')).find(a => a.id === req)).toBeUndefined();
  await s.close();
});

test('researchmixed lists reports by phrase, with the phrase, and changes nothing (admin only)', async () => {
  const { s, api } = await setup();
  const policy: SourcePolicy = { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false };
  const mk = async (key: string, text: string) => (await ingest(s, { kind: 'report', source: 'research', sourceKey: key, title: `Research: ${key}`, text, original: enc(text) }, policy, { maxOriginalBytes: 1e6 })).id!;
  const mixed = await mk('mx-1', '## Summary\n"api-anything" is not one project: three unrelated repositories share the name.');
  const plain = await mk('mx-2', '## Summary\nOrca is a terminal.');
  const before = (await s.db.query(`select id, body, archived_at from items where id in ($1,$2) order by id`, [mixed, plain])).rows;
  const r = await api.call(admin, 'researchmixed', {});
  expect(r.ok).toBe(true);
  const list = (r as any).data.reports as any[];
  expect(list.find(x => x.id === mixed)).toMatchObject({ phrase: 'not one project', archived: false });
  expect(list.find(x => x.id === plain)).toBeUndefined();
  expect((await s.db.query(`select id, body, archived_at from items where id in ($1,$2) order by id`, [mixed, plain])).rows).toEqual(before);
  expect((await api.call({ ...admin, role: 'client' } as any, 'researchmixed', {})).ok).toBe(false);
  await s.close();
});

test('Research again on a request with a report: a split archives the earlier (mixed) report and links it, never deletes it (art. 4)', async () => {
  const { s, t, w, api } = await setup();
  const req = await request(s, 'm53-again');
  await drive(s, w, t, () => 1);                                                   // first run: one report, as before
  const first = ((await s.items.internal(req))!.extra as any).research.report as number;
  expect((await s.replacements.of(req))?.id).toBe(first);
  expect((await api.call(admin, 'research', { id: req })).ok).toBe(true);
  await drive(s, w, t, p => p.child ? 1 : 2);
  const rs = ((await s.items.internal(req))!.extra as any).research;
  expect(rs.state).toBe('forked');
  const fn = await s.items.internal(rs.report);
  expect((await s.replacements.of(req))?.id).toBe(rs.report);
  expect(fn!.body).toContain(`The earlier report, which mixed them, is archived: [#${first}](/item/${first})`);
  expect((fn!.extra as any).fork.earlier).toBe(first);
  const old = await s.items.internal(first);
  expect(old).not.toBeNull();                                                      // kept
  expect(old!.archived_at).not.toBeNull();                                         // archived
  await s.close();
});

test('the fork note: a model\'s words carry no Markdown of their own (art. 6); a page is an autolink', async () => {
  const { s } = await setup();
  const req = await request(s, 'm53-md');
  const it = (await s.items.internal(req))!;
  const r = await forkInto(s, it, 'x*y', [
    { n: 1, name: '[click](/item/1) **bold**', line: '<b>hi</b> `code`', url: 'https://a.example.org/p' },
    { n: 2, name: 'Plain', line: '', url: null },
  ], 1e6);
  const body = (await s.items.internal(r.note))!.body;
  expect(body).toContain('Found 2 different "x\\*y"');
  expect(body).toContain('- **\\[click\\]\\(/item/1\\) \\*\\*bold\\*\\*** — \\<b\\>hi\\</b\\> \\`code\\` Found at <https://a.example.org/p>.');
  expect(body).toContain('- **Plain** (AI, no page cited) Research:');
  await s.close();
});
