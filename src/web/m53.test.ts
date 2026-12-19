// M53 (D77) through the running core: the chat question and a numbered reply, the To confirm card (amber edge, one
// primary, no cost) and the feed strip rows. Made-up executors: the subject check names `things` things.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { handleExecutorMessage, type Doors, type InMessage } from '../bus/executor';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { adminPrincipal } from '../core/model';
import { RESEARCH_PLAN, RESEARCH_GAP, RESEARCH_SEARCH, RESEARCH_PICK, RESEARCH_SUBJECT } from '../models/instructions';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', ask_agent: '#telegram/o@t', ask_chat: '-100' }) });
const db = sharedStore();
afterAll(() => db.close());

let things = 1;
let searches = 0;
const doors: Doors = {
  async decide(model) { return { answers: {}, cost: 0, model, messageId: 'd' }; },
  async chat(model, sys) {
    if (sys === RESEARCH_PLAN.text) return { text: '{"questions":["what"],"outline":["What"],"queries":["api-anything"]}', citations: [], cost: 0.001, model, messageId: 'p' };
    if (sys === RESEARCH_GAP.text) return { text: '{"missing":[],"queries":[]}', citations: [], cost: 0.001, model, messageId: 'g' };
    if (sys === RESEARCH_PICK.text) return { text: '{"urls":[]}', citations: [], cost: 0.001, model, messageId: 'k' };
    if (sys === RESEARCH_SEARCH.text) { searches++; return { text: 'answer', citations: [{ url: `https://w${searches}.example.org/a`, title: 'A' }], cost: 0.001, model, messageId: 's' + searches }; }
    if (sys === RESEARCH_SUBJECT.text) {
      if (things < 2) return { text: '{"one":true}', citations: [], cost: 0.001, model, messageId: 'j' };
      return { text: JSON.stringify({ one: false, name: 'api-anything', candidates: Array.from({ length: things }, (_, i) => ({ name: `Thing ${i + 1}`, line: `kind ${i + 1}`, url: `https://w${searches}.example.org/a` })) }), citations: [], cost: 0.001, model, messageId: 'j' };
    }
    return { text: '## Summary\nIt is a tool [1].', citations: [], cost: 0.001, model, messageId: 'w', finish: 'stop' };
  },
  async embed(model, input) { return { vectors: input.map(() => [1, 0, 0, 0]), cost: 0, model, messageId: 'e' }; },
  async fetch(url) { return { page: { url, final_url: url, status: 200, title: 'T', text: `api-anything facts on ${url}.`, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/markdown' }, messageId: 'f' }; },
};

function fakeBus() {
  const pending: Promise<void>[] = [];
  const sent: { to: string; body: string; id: string }[] = [];
  let core!: Core;
  let n = 0;
  const role = (to: string) => to === S.triage ? 'triage' : to === S.enrich ? 'enrich' : to === S.research ? 'research' : null;
  const bus: CoreBus = {
    async send(to, body, opt) {
      const id = `m${++n}`;
      sent.push({ to, body, id });
      const r = role(to);
      if (r) pending.push((async () => {
        const answer = await handleExecutorMessage(r, S.core, doors, { from: S.core, body, topic: opt?.topic, message_id: id }, S.embedModel);
        if (answer !== null) await core.result({ from: to, body: answer, topic: opt?.topic, message_id: `a${id}` });
      })());
      return id;
    },
    async call() { throw new Error('no bus'); },
    async bigfileGet() { return new Uint8Array(); },
  };
  return { bus, sent, setCore: (c: Core) => { core = c; }, settle: async () => { while (pending.length) await Promise.all(pending.splice(0)); } };
}

async function setup() {
  const f = fakeBus();
  const core = await Core.open(S, f.bus, () => {}, await db.open());
  f.setCore(core);
  const drain = async () => {
    for (let i = 0; i < 16; i++) {
      await core.worker.tick();
      await f.settle();
      const r = await core.store.db.query<{ n: number }>(`select count(*)::int n from jobs where state in ('ready','running') and step='research'`);
      if (!r.rows[0].n) break;
      await Bun.sleep(5);
    }
  };
  const relay: Relay = async (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const tok = JSON.parse((await core.command(msg('parf', 'token issue boss admin')))!).token as string;
  const lr = await req('/login', { method: 'POST', body: new URLSearchParams({ token: tok }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const admin = { cookie: lr.headers.get('set-cookie')!.split(';')[0] };
  // a client with the research right (scope research): it may not use To confirm (admin), it picks on the item page
  const ct = JSON.parse((await core.command(msg('parf', 'token issue cli1 client')))!).token as string;
  await core.command(msg('parf', 'scope cli1 research'));
  await core.command(msg('parf', 'scope cli1 private'));   // it sees the owner's private requests
  const lc = await req('/login', { method: 'POST', body: new URLSearchParams({ token: ct }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const client = { cookie: lc.headers.get('set-cookie')!.split(';')[0] };
  return { core, f, drain, req, admin, client };
}

const msg = (from: string, body: string, extra: Partial<InMessage> = {}): InMessage => ({ from, body, message_id: 'x' + Math.random(), ...extra });
const research = async (core: Core, text: string) => JSON.parse((await core.command(msg('parf', `research ${text}`)))!).id as number;

test('chat: 5 things → the question in plain words, one line and link each; the reply "1 3" researches those two', async () => {
  const { core, f, drain } = await setup();
  things = 5;
  const id = await research(core, 'api-anything');
  await drain();
  expect(((await core.store.items.internal(id))!.extra as any).research.state).toBe('choose');
  const post = f.sent.find(x => x.to === '#telegram/o@t')!;
  expect(post.body).toStartWith('post -100 I found 5 different "api-anything". Which one? Reply with numbers, e.g. "2" or "1 3".\n1. Thing 1 — kind 1 https://w1.example.org/a\n');
  expect(post.body).toContain('\n5. Thing 5 — kind 5 ');
  things = 3;   // the children's doors would split again: a child never asks
  expect(await core.command(msg('#telegram/o@t', '[parf (TG)] hmm', { re: post.id }))).toBe('❓ pick one or more of 1 to 5');
  const reply = await core.command(msg('#telegram/o@t', '[parf (TG)] 1 3', { re: post.id }));
  const rs = ((await core.store.items.internal(id))!.extra as any).research;
  expect(rs.state).toBe('forked');
  expect(reply).toBe(`✅ researching ${rs.children.map((k: number) => '#' + k).join(' ')}`);
  expect((await core.store.items.internal(rs.children[1]))!.title).toBe('research: api-anything — Thing 3');
  await drain();
  for (const k of rs.children) expect(['done', 'capped']).toContain(((await core.store.items.internal(k))!.extra as any).research.state);
  expect(f.sent.filter(x => x.to === '#telegram/o@t')).toHaveLength(1);                         // no second question
  // the same reply again finds nothing to pick
  expect(await core.command(msg('#telegram/o@t', '[parf (TG)] 2', { re: post.id }))).toBeNull();
  // the ask chat is the configured owner's: another person's request is never asked there (picked on the web)
  await core.store.db.query(`update items set owner='someone' where id=$1`, [id]);
  await (core as any).askChoice(id, 'I found 5 different "x". Which one?');
  expect(f.sent.filter(x => x.to === '#telegram/o@t')).toHaveLength(1);
  await core.close();
});

test('web: the strip row and the To confirm card (amber edge, checkboxes for one or more, "Research matches" the one primary, Dismiss in the same btn-list, no cost; the badge counts it); a pick researches', async () => {
  const { core, drain, req, admin } = await setup();
  things = 4;
  const id = await research(core, 'api-anything web');
  await drain();
  const feed = await (await req('/', { headers: admin })).text();
  const row = feed.match(/<div class="mmx-research-entry mmx-edge-amber[^"]*" data-mmx-research-entry="choose">[^]*?<\/div>/)![0];
  expect(row).toContain('found 4 different “api-anything”: select one or more');
  expect(row).toContain(`href="/confirm#pick-${id}"`);
  const page = await (await req('/confirm', { headers: admin })).text();
  expect(page).not.toContain('Which one');                                                       // the title and the checkboxes say the same: one or more
  // one amber edge on the To confirm card, like its neighbours; the rows carry none
  expect(page).toMatch(/<div class="card[^"]*mmx-edge-amber[^"]*"[^>]*>\s*<div class="card-header">\s*<h3 class="card-title">Research: select one or more matches/);
  const card = page.match(new RegExp(`<div class="list-group-item" id="pick-${id}"[^]*?Dismiss</button></form></div></div>`))![0];
  expect(card).toContain(`Select one or more matches for <a href="/item/${id}" class="fw-medium">“api-anything”</a>.`);
  expect(card).not.toContain('Found 4 different');
  // each select-matches card is one decision in the To confirm badge
  expect((await core.api.call(adminPrincipal('owner'), 'status', {}) as any).data.confirm_count).toBe(1);
  // Research matches and Dismiss share one btn-list (its gap), the submit reaching its form by the form attribute
  expect(card).toMatch(new RegExp(`<div class="btn-list mt-2"><button form="choose-${id}" class="btn btn-primary btn-sm">Research matches</button><form method=post action="/confirm" class="memex-inline">[^]*?>Dismiss</button></form></div>`));
  expect(card).toContain(`id="choose-${id}" data-mmx-choose-form`);
  expect(card.match(/type="checkbox" name="pick"/g)).toHaveLength(4);
  expect(card.match(/btn-primary/g)).toHaveLength(1);
  expect(card).toMatch(/<a href="https:\/\/w\d+\.example\.org\/a" rel="noopener noreferrer" target="_blank"/);   // art. 3: the page it was found at
  expect(card).not.toMatch(/USD|\$\d/);                                                         // D74: no cost shown
  expect(page.match(/badge[^>]*>Select matches/)).toBeNull();                                       // the badge is for the item page
  expect(card).toContain(`action="/item/${id}/research" id="choose-${id}" data-mmx-choose-form`);
  const f = card.match(/name=_f value="([^"]+)"/)![1];
  const body = new URLSearchParams({ _f: f, action: 'pick', back: '/confirm' });
  body.append('pick', '2'); body.append('pick', '4');
  const r = await req(`/item/${id}/research`, { method: 'POST', body, headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(r.status).toBe(303);
  expect(r.headers.get('location')).toStartWith('/confirm');
  const rs = ((await core.store.items.internal(id))!.extra as any).research;
  expect(rs.state).toBe('forked');
  expect(rs.children).toHaveLength(2);
  expect(await (await req('/confirm', { headers: admin })).text()).not.toContain(`id="pick-${id}"`);
  expect(await (await req('/', { headers: admin })).text()).not.toContain('data-mmx-research-entry="choose"');
  // the item page of the split request leads to the fork note, which links each child
  const fn = await (await req(`/item/${rs.report}`, { headers: admin })).text();
  expect(fn).toContain(`href="/item/${rs.children[0]}"`);
  await core.close();
});

test('web: 6+ things → a narrow row (amber edge) with a few of them, Refine and Dismiss, no Retry; Refine opens Add with the words; Dismiss clears it', async () => {
  const { core, drain, req, admin } = await setup();
  things = 8;
  const id = await research(core, 'api-anything many');
  await drain();
  const feed = await (await req('/', { headers: admin })).text();
  const row = feed.match(/<div class="mmx-research-entry mmx-edge-amber[^"]*" data-mmx-research-entry="narrow">[^]*?<\/form><\/span><\/div>/)![0];
  expect(row).toMatch(new RegExp(`<span class="btn-list"><a href="/add\\?text=api-anything%20many&amp;refine=${id}" class="btn btn-outline-primary btn-sm py-0 px-2">Refine</a><form `));
  // opened from Refine: Research first, the one primary and the default submit; Add secondary; the refine hint
  const add = await (await req(`/add?text=api-anything%20many&refine=${id}`, { headers: admin })).text();
  expect(add).toMatch(/<textarea id="add-text" name="text"[^>]*>api-anything many<\/textarea>/);
  expect(add).toContain('Add detail to narrow your research.');
  expect(add).toMatch(/<div class="btn-list align-items-center">\s*<button name="action" value="research" class="btn btn-primary memex-icon-btn">[^]*?Research<\/button>\s*<button name="action" value="add" class="btn btn-outline-primary memex-icon-btn">/);
  expect(add).toContain('data-mmx-research-depth');
  expect(add).toContain('<input type=hidden name=refine value="1">');
  // a plain Add is unchanged
  const plain = await (await req('/add', { headers: admin })).text();
  expect(plain).toMatch(/<div class="btn-list align-items-center">\s*<button name="action" value="add" class="btn btn-primary memex-icon-btn">/);
  expect(plain).not.toContain('Add detail to narrow your research.');
  expect(plain).not.toContain('name=refine');
  expect(await (await req('/add?text=%3Cb%3Ex', { headers: admin })).text()).toContain('>&lt;b&gt;x</textarea>');
  expect(row).toContain('— 8 matches for “api-anything”, among them');
  expect(row.match(/>Thing \d</g)).toHaveLength(5);
  expect(row).toContain('Add detail to narrow your search.');
  expect(row).toContain('>Dismiss</button>');
  expect(row).not.toContain('Retry');
  expect(await (await req(`/item/${id}`, { headers: admin })).text()).toContain('Found 8 different &quot;api-anything&quot;: narrow the request: reword it and research again');
  const f = row.match(/name=_f value="([^"]+)"/)![1];
  const r = await req('/confirm', { method: 'POST', body: new URLSearchParams({ _f: f, item: String(id), action: 'dismiss', back: '/' }), headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(r.status).toBe(303);
  expect(await (await req('/', { headers: admin })).text()).not.toContain('data-mmx-research-entry="narrow"');
  await core.close();
});

test('web: a split request\'s fork note shows in the feed where its report would; the request\'s page leads to it', async () => {
  const { core, drain, req, admin } = await setup();
  things = 2;
  const id = await research(core, 'api-anything split');
  await drain();
  const rs = ((await core.store.items.internal(id))!.extra as any).research;
  expect(rs.state).toBe('forked');
  const feed = await (await req('/', { headers: admin })).text();
  expect(feed).toContain(`href="/item/${rs.report}"`);                               // listed, though out of the index
  expect(feed).toContain('Found 2 different');
  // not in search: its text only names other items (keyword search finds the children's reports, not the note)
  const found = await (await req('/?q=different', { headers: admin })).text();
  expect(found).not.toContain(`href="/item/${rs.report}"`);
  expect(((await core.api.call(adminPrincipal('owner'), 'search', { q: 'different' })) as any).data.map((x: any) => x.id)).not.toContain(rs.report);
  expect(((await core.api.call(adminPrincipal('owner'), 'search', { q: 'Thing' })) as any).data.map((x: any) => x.id)).not.toContain(rs.report);
  const page = await req(`/item/${id}`, { headers: admin });
  expect(page.status).toBe(200);
  expect(await page.text()).toContain(`/item/${rs.report}`);
  await core.close();
});

test('web: a client owner picks on the request\'s page (the strip leads there, not to To confirm); the page shows the form', async () => {
  const { core, drain, req, client } = await setup();
  things = 4;
  const id = await research(core, 'api-anything client');
  await drain();
  const feed = await (await req('/', { headers: client })).text();
  expect(feed).toContain(`href="/item/${id}#pick-${id}"`);
  const page = await (await req(`/item/${id}`, { headers: client })).text();
  const form = page.match(/<div class="mmx-edge-amber" id="pick-\d+">[^]*?Research matches<\/button><\/div><\/div>/)![0];
  expect(form).toContain('Found 4 different &quot;api-anything&quot;: pick one or more to research');
  expect(form.match(/type="checkbox" name="pick"/g)).toHaveLength(4);
  expect(form.match(/btn-primary/g)).toHaveLength(1);
  const f = form.match(/name=_f value="([^"]+)"/)![1];
  const body = new URLSearchParams({ _f: f, action: 'pick', back: `/item/${id}` });
  body.append('pick', '3');
  const r = await req(`/item/${id}/research`, { method: 'POST', body, headers: { ...client, 'content-type': 'application/x-www-form-urlencoded' } });
  expect(r.status).toBe(303);
  const rs = ((await core.store.items.internal(id))!.extra as any).research;
  expect(rs.state).toBe('forked');
  expect(rs.children).toHaveLength(1);
  expect((await core.store.items.internal(rs.children[0]))!.title).toBe('research: api-anything — Thing 3');
  await core.close();
});
