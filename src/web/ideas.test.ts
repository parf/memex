// M36 web read-only UI tests (panel Top/New ideas, 2y/5y feed scope, /ideas, /ideas/:id, IDEA chips)
// against made-up IdeaOps answers (no live API or database needed for IDEA ops yet).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { ideaChips } from './ideas';
import type { IdeaBrief, IdeaOps } from '../core/ideas-api';

const db = sharedStore();
afterAll(() => db.close());

const ADMIN_TOK = `mmx_${'a'.repeat(8)}_${'b'.repeat(32)}`;

function mkBrief(over: Partial<IdeaBrief> & { id: number; name: string }): IdeaBrief {
  return {
    other_names: [], meaning: null, state: 'final', parent: null, children: [], joined: [], merged_into: null,
    count: 2, first_added: '2025-01-10T00:00:00Z', last_added: '2026-12-01T00:00:00Z', decided_at: '2026-11-15T00:00:00Z',
    ...over,
  };
}

function makeTestApp(opts: { anyIdeas?: boolean; topIdeas?: IdeaBrief[]; newIdeas?: IdeaBrief[] } = {}) {
  const anyIdeas = opts.anyIdeas ?? true;
  const topIdeas = opts.topIdeas ?? [
    mkBrief({ id: 1, name: 'persistent agent memory', meaning: 'Memory that survives across agent sessions.', count: 8, other_names: ['durable agent memory'] }),
    mkBrief({ id: 2, name: 'hybrid search', count: 5, parent: { id: 1, name: 'persistent agent memory' } }),
  ];
  const newIdeas = opts.newIdeas ?? [
    mkBrief({ id: 3, name: 'compiled truth', count: 3, decided_at: '2026-12-10T00:00:00Z' }),
  ];
  const joinedIdea = mkBrief({ id: 9, name: 'old agent memory', merged_into: { id: 1, name: 'persistent agent memory' } });

  const relay: Relay = async (_hash, _surface, op, args) => {
    if (op === 'help') return { ok: true, data: { operations: ['feed', 'search', 'get', 'ideas', 'idea', 'status', 'sources', 'facets'], you: { name: 'owner', role: 'admin', sees_private: true, may_research: true } } };
    if (op === 'facets') return { ok: true, data: { sources: [], categories: [{ name: 'ai', count: 2 }], uncategorized: 0, kinds: [], routes: [], topTags: [{ name: 'memory', count: 2 }], newTags: [], total: 2 } };
    if (op === 'sources') return { ok: true, data: { sources: [] } };
    if (op === 'status') return { ok: true, data: { items: 2, jobs: {}, daily_limit_usd: 1, spent_today_usd: 0, left_usd: 1, confirm_count: 0, idea_suggestions: 3 } };
    if (op === 'feed' || op === 'search') {
      return {
        ok: true,
        data: [
          {
            id: 101, kind: 'note', title: 'Agent memory patterns', source: 'note', created_at: '2026-12-01T10:00:00Z',
            snippet: 'Notes on durable memory.', summary: 'Summary of durable memory.', tags: ['memory'],
            ideas: [
              { id: 1, name: 'persistent agent memory' },
              { id: 2, name: 'hybrid search' },
              { id: 3, name: 'compiled truth' },
              { id: 4, name: 'fourth idea' },
            ],
          },
          { id: 102, kind: 'page', title: 'Plain page without ideas', source: 'link', created_at: '2026-11-20T10:00:00Z', snippet: 'No ideas here.', tags: [] },
        ],
      };
    }
    if (op === 'get') {
      return {
        ok: true,
        data: {
          id: 101, kind: 'note', title: 'Agent memory patterns', body: 'Full text of durable memory.', source: 'note', route: 'content',
          created_at: '2026-12-01T10:00:00Z', read: false, starred: false, votes: { up: 0, down: 0, mine: null },
          extra: { enrich: { summarize: { title: 'Agent memory patterns', summary: 'Summary.', tags: ['memory'] } } },
          ideas: [{ id: 1, name: 'persistent agent memory' }, { id: 3, name: 'compiled truth' }],
        },
      };
    }
    if (op === 'related' || op === 'duplicates' || op === 'runs') return { ok: true, data: [] };
    if (op === 'categories') return { ok: true, data: { categories: { ai: 'AI' } } };
    if (op === 'groups') return { ok: true, data: { groups: [], all: [] } };
    if (op === 'ideas') {
      const isNew = Boolean(args.made_since);
      const list = !anyIdeas ? [] : isNew ? newIdeas : topIdeas;
      const ans: IdeaOps['ideas']['answer'] = { period: (args.since ?? args.made_since ?? 'all') as any, ideas: list, total: list.length, any_ideas: anyIdeas };
      return { ok: true, data: ans };
    }
    if (op === 'idea' && args.action === 'get') {
      const id = Number(args.id);
      if (id === 9) return { ok: true, data: { idea: joinedIdea, documents: [] } };
      const ans: IdeaOps['get']['answer'] = {
        idea: topIdeas[0],
        documents: [
          { item: 101, title: 'Agent memory patterns', kind: 'note', created_at: '2026-12-01T10:00:00Z', quote: 'Memory that survives across sessions.', via: null, how: 'person' },
          { item: 102, title: 'Child doc', kind: 'page', created_at: '2026-11-15T10:00:00Z', quote: null, quote_changed: true, via: { id: 2, name: 'hybrid search', kind: 'child' }, how: 'name' },
          { item: 103, title: null, kind: 'note', created_at: '2026-11-10T10:00:00Z', quote: null, via: { id: 9, name: 'old agent memory', kind: 'joined' }, how: 'vector' },
        ],
      };
      return { ok: true, data: ans };
    }
    return { ok: false, error: 'not-found', message: `unknown ${op}` };
  };

  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const signIn = async () => {
    const r = await req('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: ADMIN_TOK }) });
    return r.headers.get('set-cookie')!.split(';')[0];
  };
  return { req, signIn };
}

test('M36 web: panel Top/New ideas, cookies, hidden when no IDEAs, and 2y/5y active feed period with way back', async () => {
  const { req, signIn } = makeTestApp();
  const sid = await signIn();

  // 1. Feed shows Top ideas (All) and New ideas (3M), IDEA chips (max 3 + "+1"), and no noise on item without ideas
  const feedRes = await req('/', { headers: { cookie: sid } });
  expect(feedRes.status).toBe(200);
  const html = await feedRes.text();
  expect(html).toContain('data-mmx-sec="topIdeas"');
  expect(html).toContain('data-mmx-sec="newIdeas"');
  expect(html).toContain('persistent agent memory');
  expect(html).toContain('compiled truth');
  expect(html).toContain('All ideas →');
  // Feed card 101 has 4 ideas -> shows 3 chips + "+1"
  expect(html).toContain('class="mmx-idea-chip"');
  expect(html).toContain('>+1</a>');

  // 2. Period changes persist in cookies mx_ideas_top / mx_ideas_new
  const pRes = await req('/?ideas_top=2y&ideas_new=1y', { headers: { cookie: sid } });
  const sc = pRes.headers.get('set-cookie') ?? '';
  expect(sc).toContain('mx_ideas_top=2y');
  expect(sc).toContain('mx_ideas_new=1y');

  // 3. Feed opened at 2y/all with idea=<id> shows active 2Y dropdown button, leaves 2y/5y out of feed menu,
  //    does NOT overwrite mx_scope cookie, and removing the idea (chip, panel toggle, or Clear) drops since too
  const allIdeaRes = await req('/?idea=1&since=all', { headers: { cookie: `${sid}; mx_scope=2w` } });
  expect(allIdeaRes.headers.get('set-cookie') ?? '').not.toContain('mx_scope=');
  const allIdeaHtml = await allIdeaRes.text();
  expect(allIdeaHtml).toContain('aria-label="Remove idea persistent agent memory"');
  // Chip href drops both idea and since
  const chipHref = allIdeaHtml.match(/href="([^"]+)"[^>]*aria-label="Remove idea persistent agent memory"/)![1];
  expect(chipHref).not.toContain('idea=');
  expect(chipHref).not.toContain('since=');
  // Second click on active idea in panel drops both idea and since
  const panelActiveHref = allIdeaHtml.match(/href="([^"]+)" class="mmx-facet-link active" aria-current="true"><span class="mmx-facet-label d-inline-flex align-items-center gap-1"><svg[^>]*>[\s\S]*?<\/svg><span>persistent agent memory<\/span>/)![1];
  expect(panelActiveHref).not.toContain('idea=');
  expect(panelActiveHref).not.toContain('since=');
  // Clear button also drops since when an idea is active
  expect(allIdeaHtml).toContain('href="/" class="btn btn-outline-secondary btn-sm memex-icon-btn"');

  // Period menu is NOT nested inside <summary>
  expect(allIdeaHtml).not.toMatch(/<summary>[^<]*<span[^>]*>[^<]*<details class="mmx-more-menu mmx-panel-period"/);
  expect(allIdeaHtml).toContain('</details><details class="mmx-more-menu mmx-panel-period">');

  const y2Res = await req('/?idea=1&since=2y', { headers: { cookie: sid } });
  const y2Html = await y2Res.text();
  expect(y2Html).toContain('2Y ▾');
  expect(y2Res.headers.get('set-cookie') ?? '').not.toContain('mx_scope=2y');
  // Feed menu dropdown itself does not offer 2y or 5y
  const scopeSection = y2Html.split('data-mmx-scope-switch')[1].split('role="search"')[0];
  expect(scopeSection).not.toContain('since=2y');
  expect(scopeSection).not.toContain('since=5y');

  // 4. When any_ideas is false -> neither IDEA section is rendered in panel
  const emptyApp = makeTestApp({ anyIdeas: false });
  const sidEmpty = await emptyApp.signIn();
  const emptyHtml = await (await emptyApp.req('/', { headers: { cookie: sidEmpty } })).text();
  expect(emptyHtml).not.toContain('data-mmx-sec="topIdeas"');
  expect(emptyHtml).not.toContain('data-mmx-sec="newIdeas"');

  // 5. When any_ideas is true but period has 0 rows -> section stays with period switch + "None in this period."
  const zeroPeriodApp = makeTestApp({ anyIdeas: true, topIdeas: [], newIdeas: [] });
  const sidZero = await zeroPeriodApp.signIn();
  const zeroHtml = await (await zeroPeriodApp.req('/', { headers: { cookie: sidZero } })).text();
  expect(zeroHtml).toContain('data-mmx-sec="topIdeas"');
  expect(zeroHtml).toContain('None in this period.');
});

test('M36 web: /ideas directory, /ideas/:id detail (quotes, quote_changed, held, child vs joined remove), joined page, and item chips', async () => {
  const { req, signIn } = makeTestApp();
  const sid = await signIn();

  // 1. /ideas directory: "All time ▾", single count, no redundant pager on 1 page, single date form, "Ideas" wording
  const dirHtml = await (await req('/ideas', { headers: { cookie: sid } })).text();
  expect(dirHtml).toContain('All time ▾');
  expect(dirHtml).toContain('First added');
  expect(dirHtml).toContain('Last added');
  expect(dirHtml).toContain('2 ideas');
  expect(dirHtml).not.toContain('1–2 of 2');
  expect(dirHtml).not.toContain('IDEAs');
  expect(dirHtml).toContain('persistent agent memory');
  expect(dirHtml).toContain('Memory that survives across agent sessions.');
  expect(dirHtml).toContain('href="/ideas/1"');

  // 2. /ideas/1 detail page
  const detHtml = await (await req('/ideas/1', { headers: { cookie: sid } })).text();
  expect(detHtml).toContain('Memory that survives across sessions.');
  expect(detHtml).toContain('Quote no longer matches current text.');
  expect(detHtml).toContain('(held item)');
  expect(detHtml).toContain('Remove from hybrid search'); // child via
  expect(detHtml).toContain('View in feed →');

  // 3. /ideas/9 joined IDEA page -> shows only "Joined into" and "Undo join"
  const joinedHtml = await (await req('/ideas/9', { headers: { cookie: sid } })).text();
  expect(joinedHtml).toContain('Joined into <a href="/ideas/1"');
  expect(joinedHtml).toContain('Undo join');
  expect(joinedHtml).not.toContain('View in feed →');

  // 4. Item page shows IDEA chips linking to /ideas/:id
  const itemHtml = await (await req('/item/101', { headers: { cookie: sid } })).text();
  expect(itemHtml).toContain('href="/ideas/1"');
  expect(itemHtml).toContain('href="/ideas/3"');

  // 5. ideaChips returns empty string when empty
  expect(ideaChips([])).toBe('');
  expect(ideaChips(undefined)).toBe('');
});

test('M36 web end-to-end with real Core: + Idea, edits (rename/alias/meaning/nest/join/unjoin/archive/remove/match), Proposals (nothing ticked), CSRF, and client denial', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const relay: Relay = async (token_hash, surface, op, args) => JSON.parse(JSON.stringify(await core.relay(JSON.stringify({ token_hash, surface, op, args }))));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

  const adminTok = JSON.parse((await core.command({ from: 'owner', body: 'token issue boss admin', message_id: 't1' }))!).token as string;
  const clientTok = JSON.parse((await core.command({ from: 'owner', body: 'token issue claude client', message_id: 't2' }))!).token as string;
  const it1 = JSON.parse((await core.command({ from: 'owner', body: 'add Persistent agent memory keeps state across sessions.', message_id: 'i1' }))!).id as number;
  const it2 = JSON.parse((await core.command({ from: 'owner', body: 'add Another note mentioning persistent agent memory and durable memory.', message_id: 'i2' }))!).id as number;
  const it3 = JSON.parse((await core.command({ from: 'owner', body: 'add Read the **bold architecture** in [the design spec](https://example.com/spec) for details.', message_id: 'i3' }))!).id as number;

  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const signIn = async (tok: string) => {
    const r = await req('/login', { method: 'POST', headers: FORM, body: new URLSearchParams({ token: tok }) });
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const get = async (path: string) => { const x = await req(path, { headers: { cookie } }); return { status: x.status, html: await x.text(), headers: x.headers }; };
    const formOf = async (path: string) => (await get(path)).html.match(/name=_f value="([0-9a-f]+)"/)![1];
    const post = async (path: string, fields: Record<string, string | string[]>, fromPath = '/') => {
      const f = await formOf(fromPath);
      const body = new URLSearchParams();
      body.set('_f', f);
      for (const [k, v] of Object.entries(fields)) {
        for (const item of Array.isArray(v) ? v : [v]) body.append(k, item);
      }
      const x = await req(path, { method: 'POST', headers: { cookie, ...FORM }, body });
      return { status: x.status, html: await x.text(), headers: x.headers };
    };
    return { get, post, cookie };
  };

  const admin = await signIn(adminTok);
  const client = await signIn(clientTok);

  // 1. CSRF required on + Idea POST
  const noCsrf = await req(`/item/${it1}/idea`, { method: 'POST', headers: { cookie: admin.cookie, ...FORM }, body: new URLSearchParams({ name: 'bad' }) });
  expect(noCsrf.status).toBe(403);

  // 2. + Idea on /item/:id creates idea with quote & meaning, and matching suggests it2 in /ideas/suggestions (nothing ticked)
  const rCreate = await admin.post(`/item/${it1}/idea`, {
    name: 'persistent agent memory',
    quote: 'keeps state across sessions',
    meaning: 'Memory across runs.',
  }, `/item/${it1}`);
  expect(rCreate.status).toBe(303);

  const itemPage = await admin.get(`/item/${it1}`);
  expect(itemPage.html).toContain('persistent agent memory');
  expect(itemPage.html).toContain('+ Idea');
  expect(itemPage.html).toContain('maxlength="120"');
  expect(itemPage.html).toContain('maxlength="400"');
  expect(itemPage.html).toContain('maxlength="600"');
  // Save notice has real link to /ideas/suggestions?idea=<id>
  expect(itemPage.html).toMatch(/href="\/ideas\/suggestions\?idea=\d+" class="alert-link">1 suggested document<\/a>/);

  const ideasPage = await admin.get('/ideas');
  expect(ideasPage.status).toBe(200);
  expect(ideasPage.html).toContain('persistent agent memory');
  expect(ideasPage.html).toContain('href="/ideas/suggestions"');
  expect(ideasPage.html).toContain('Suggested documents (1)');

  const ideaId = Number(ideasPage.html.match(/href="\/ideas\/(\d+)"/)![1]);

  // Idea page links to its own suggested documents when > 0
  const detPre = await admin.get(`/ideas/${ideaId}`);
  expect(detPre.html).toContain(`href="/ideas/suggestions?idea=${ideaId}"`);
  expect(detPre.html).toContain('Suggested documents (1)');

  // Feed Review… menu carries idea=<id> in its filter query
  const feedWithIdea = await admin.get(`/?idea=${ideaId}&since=all`);
  expect(feedWithIdea.html).toContain(`value="idea=${ideaId}"`);

  // 3. /ideas/suggestions ("Suggested documents") is the one place: /proposals is gone, /confirm has no idea suggestions
  expect((await admin.get('/proposals')).status).toBe(404);
  const confirmPage = await admin.get('/confirm');
  expect(confirmPage.html).not.toContain('id="idea-suggestions"');

  const sugPage = await admin.get(`/ideas/suggestions?idea=${ideaId}`);
  expect(sugPage.status).toBe(200);
  expect(sugPage.html).toContain('<title>Suggested documents');
  expect(sugPage.html).toContain(`value="${ideaId}:${it2}"`);
  expect(sugPage.html).toContain('has the name');
  expect(sugPage.html).not.toMatch(/name=pair[^>]*checked/);

  // Accept suggestion -> it2 is now on /ideas/:id
  const rAccept = await admin.post('/ideas/suggestions', { action: 'accept', pair: [`${ideaId}:${it2}`], back: `/ideas/suggestions?idea=${ideaId}` }, `/ideas/suggestions?idea=${ideaId}`);
  expect(rAccept.status).toBe(303);
  const det1 = await admin.get(`/ideas/${ideaId}`);
  expect(det1.html).toContain('2 documents');
  expect(det1.html).toContain('keeps state across sessions');

  // 4. + Idea validation & error handling: both name & existing_id refused as alert-danger preserving draft, duplicate name links idea name
  const rBoth = await admin.post(`/item/${it1}/idea`, {
    name: 'conflicting draft',
    existing_id: String(ideaId),
    quote: 'keeps state',
    meaning: 'Draft meaning.',
  }, `/item/${it1}`);
  expect(rBoth.status).toBe(303);
  const afterBoth = await admin.get(`/item/${it1}`);
  expect(afterBoth.html).toContain('alert-danger');
  expect(afterBoth.html).toContain('not both');
  expect(afterBoth.html).toContain('data-mmx-idea-add open');
  expect(afterBoth.html).toContain('value="conflicting draft"');
  expect(afterBoth.html).toContain('value="keeps state"');
  expect(afterBoth.html).toContain('value="Draft meaning."');

  const rDup = await admin.post(`/item/${it2}/idea`, { name: 'persistent agent memory' }, `/item/${it2}`);
  expect(rDup.status).toBe(303);
  const afterDup = await admin.get(`/item/${it2}`);
  expect(afterDup.html).toContain('alert-danger');
  expect(afterDup.html).toContain(`href="/ideas/${ideaId}" class="alert-link">persistent agent memory</a>`);

  // 5. Edits on /ideas/:id: rename (keep_old), add-name, match, remove-name, meaning, remove-item, archive/unarchive
  expect((await admin.post(`/ideas/${ideaId}/rename`, { name: 'agent memory', keep_old: 'yes' }, `/ideas/${ideaId}`)).status).toBe(303);
  const detRenamed = await admin.get(`/ideas/${ideaId}`);
  expect(detRenamed.html).toContain('persistent agent memory'); // kept as other name
  // × remove button is inside Edit idea…, NOT outside it
  const [beforeEdit, insideEdit] = detRenamed.html.split('<summary class="btn btn-outline-secondary btn-sm">Edit idea…</summary>');
  expect(beforeEdit).toContain('persistent agent memory');
  expect(beforeEdit).not.toContain('/remove-name');
  expect(insideEdit).toContain('/remove-name');

  expect((await admin.post(`/ideas/${ideaId}/add-name`, { name: 'durable memory' }, `/ideas/${ideaId}`)).status).toBe(303);
  expect((await admin.post(`/ideas/${ideaId}/match`, {}, `/ideas/${ideaId}`)).status).toBe(303);
  expect((await admin.post(`/ideas/${ideaId}/remove-name`, { name: 'durable memory' }, `/ideas/${ideaId}`)).status).toBe(303);
  expect((await admin.post(`/ideas/${ideaId}/meaning`, { meaning: 'Updated meaning.' }, `/ideas/${ideaId}`)).status).toBe(303);
  expect((await admin.get(`/ideas/${ideaId}`)).html).toContain('Updated meaning.');

  // Create second idea, nest it, then un-nest, join, and unjoin
  await admin.post(`/item/${it2}/idea`, { name: 'short term cache' }, `/item/${it2}`);
  const id2 = Number((await admin.get('/ideas')).html.match(/href="\/ideas\/(\d+)"[^>]*>(?:(?!<\/a>)[\s\S])*?<span>short term cache<\/span>/)![1]);
  expect((await admin.post(`/ideas/${id2}/nest`, { parent: String(ideaId) }, `/ideas/${id2}`)).status).toBe(303);
  expect((await admin.get(`/ideas/${id2}`)).html).toContain(`in <a href="/ideas/${ideaId}">`);
  expect((await admin.post(`/ideas/${id2}/nest`, { parent: '' }, `/ideas/${id2}`)).status).toBe(303);
  expect((await admin.post(`/ideas/${id2}/join`, { into: String(ideaId) }, `/ideas/${id2}`)).status).toBe(303);
  expect((await admin.get(`/ideas/${id2}`)).html).toContain(`Joined into <a href="/ideas/${ideaId}"`);
  // On head idea page, "undo" for joined idea is inside Edit idea…, not outside
  const headWithJoined = await admin.get(`/ideas/${ideaId}`);
  const [headBefore, headInside] = headWithJoined.html.split('<summary class="btn btn-outline-secondary btn-sm">Edit idea…</summary>');
  expect(headBefore).toContain('short term cache');
  expect(headBefore).not.toContain('/unjoin');
  expect(headInside).toContain(`/ideas/${id2}/unjoin`);
  expect((await admin.post(`/ideas/${id2}/unjoin`, {}, `/ideas/${id2}`)).status).toBe(303);
  expect((await admin.get(`/ideas/${id2}`)).html).not.toContain('Joined into');

  // Remove document + archive/unarchive: archived idea shows ONLY Unarchive (no Edit idea…, no Find documents, no Remove)
  expect((await admin.post(`/ideas/${ideaId}/remove-item`, { item: String(it2), back: `/ideas/${ideaId}` }, `/ideas/${ideaId}`)).status).toBe(303);
  expect((await admin.get(`/ideas/${ideaId}`)).html).toContain('1 document');
  expect((await admin.post(`/ideas/${ideaId}/archive`, {}, `/ideas/${ideaId}`)).status).toBe(303);
  const archDet = await admin.get(`/ideas/${ideaId}`);
  expect(archDet.html).toContain('Archived');
  expect(archDet.html).toContain('>Unarchive</button>');
  expect(archDet.html).not.toContain('Edit idea…');
  expect(archDet.html).not.toContain('Find documents');
  expect(archDet.html).not.toContain('/remove-item');
  expect((await admin.post(`/ideas/${ideaId}/unarchive`, {}, `/ideas/${ideaId}`)).status).toBe(303);

  // 6. Quote selected across bold text and a link on a formatted item page is accepted
  const fmtPage = await admin.get(`/item/${it3}`);
  expect(fmtPage.html).toContain('<strong>bold architecture</strong>');
  expect(fmtPage.html).toContain('href="https://example.com/spec"');
  const rFmt = await admin.post(`/item/${it3}/idea`, {
    name: 'formatted quote idea',
    quote: 'bold architecture in the design spec',
  }, `/item/${it3}`);
  expect(rFmt.status).toBe(303);
  const fmtAfter = await admin.get(`/item/${it3}`);
  expect(fmtAfter.html).not.toContain('alert-danger');
  expect(fmtAfter.html).toContain('formatted quote idea');
  const fmtId = Number(fmtAfter.html.match(/href="\/ideas\/(\d+)"[^>]*>(?:(?!<\/a>)[\s\S])*?<span>formatted quote idea<\/span>/)![1]);
  expect((await admin.get(`/ideas/${fmtId}`)).html).toContain('bold architecture in the design spec');

  // 7. Client session is denied /ideas and /ideas/suggestions and sees no + Idea
  expect((await client.get('/ideas')).status).toBe(403);
  expect((await client.get('/ideas/suggestions')).status).toBe(403);

  await core.close();
});

test('M37 web: /ideas suggest control, /ideas/review (dense, Later default, child parent:null, unticked-all refusal, API refusal draft preservation, skipped count), and model suggestions', async () => {
  let runStatus: any = null;
  let lastDecide: any = null;
  let decideResult: any = { ok: true, data: { accepted: [{ id: 102, name: 'child idea' }], joined: [], rejected: [], skipped: 2 } };
  const proposals = [
    {
      id: 101, name: 'parent topic', other_names: ['alias one'], meaning: 'Broad topic sentence.',
      parent: null, why: 'sources' as const, run: 5, created_at: '2026-12-16T00:00:00Z',
      documents: [
        { item: 10, title: 'Doc A', kind: 'page', created_at: '2026-12-10T00:00:00Z', quote: 'Quote A', own_note: false },
        { item: 11, title: 'Doc B', kind: 'note', created_at: '2026-12-11T00:00:00Z', quote: null, own_note: true },
      ],
    },
    {
      id: 102, name: 'child topic', other_names: [], meaning: 'Narrow child topic.',
      parent: { id: 101, name: 'parent topic', state: 'suggested' as const }, why: 'own-note' as const, run: 5, created_at: '2026-12-16T00:00:00Z',
      documents: [
        { item: 11, title: 'Doc B', kind: 'note', created_at: '2026-12-11T00:00:00Z', quote: 'Quote B', own_note: true },
      ],
    },
  ];
  const relay: Relay = async (_h, _s, op, args) => {
    if (op === 'help') return { ok: true, data: { operations: ['feed', 'ideas', 'idea', 'status'], you: { name: 'owner', role: 'admin', sees_private: true, may_research: true } } };
    if (op === 'status') return { ok: true, data: { confirm_count: 0, idea_suggestions: 1 } };
    if (op === 'ideas') return { ok: true, data: { period: 'all', total: 1, any_ideas: true, ideas: [{ id: 1, name: 'existing idea', other_names: [], meaning: null, state: 'final', parent: null, children: [], joined: [], merged_into: null, count: 2, first_added: '2026-01-01', last_added: '2026-12-01', decided_at: '2026-01-01' }] } };
    if (op === 'idea') {
      if (args.action === 'proposals') return { ok: true, data: { proposals, total: proposals.length } };
      if (args.action === 'suggest-status') return runStatus ? { ok: true, data: runStatus } : { ok: false, error: 'not-found', message: 'no run' };
      if (args.action === 'suggest') {
        runStatus = { run: 9, state: 'waiting', phase: null, items: 42, max_items: 500, not_eligible: {}, own_notes: 5, calls: 86, cost_usd: 0.12, cost_label: 'up to 0.12 USD', spent_usd: 0, documents: { topics: { done: 0, open: 42, failed: 0 }, checking: { done: 0, open: 42, failed: 0 } }, created_at: '2026-12-16', decided_at: null, finished_at: null };
        return { ok: true, data: runStatus };
      }
      if (args.action === 'suggest-go') {
        runStatus = { ...runStatus, state: 'confirmed', phase: 'topics', documents: { topics: { done: 10, open: 32, failed: 0 }, checking: { done: 0, open: 42, failed: 0 } } };
        return { ok: true, data: runStatus };
      }
      if (args.action === 'suggest-stop') {
        runStatus = { ...runStatus, state: 'stopped' };
        return { ok: true, data: runStatus };
      }
      if (args.action === 'get' && args.id === 1) {
        return { ok: true, data: { idea: { id: 1, name: 'existing idea' }, documents: [] } };
      }
      if (args.action === 'decide') {
        lastDecide = args.ideas;
        return decideResult;
      }
      if (args.action === 'suggestions') {
        return {
          ok: true,
          data: {
            total: 1,
            suggestions: [{ idea: { id: 1, name: 'existing idea' }, item: 10, title: 'Doc A', created_at: '2026-12-10T00:00:00Z', quote: 'Quote A', how: 'model', score: 1 }],
          },
        };
      }
    }
    return { ok: false, error: 'not-found', message: `unknown ${op}` };
  };

  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const login = await req('/login', { method: 'POST', headers: FORM, body: new URLSearchParams({ token: ADMIN_TOK }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const get = async (path: string) => { const x = await req(path, { headers: { cookie } }); return { status: x.status, html: await x.text() }; };
  const formOf = async (path: string) => (await get(path)).html.match(/name=_f value="([0-9a-f]+)"/)![1];
  const post = async (path: string, fields: [string, string][], fromPath: string) => {
    const f = await formOf(fromPath);
    const body = new URLSearchParams([['_f', f], ...fields]);
    return req(path, { method: 'POST', headers: { cookie, ...FORM }, body });
  };

  // 1. /ideas idle: only "Suggest ideas" button + "Suggested ideas (2)" link + Settings menu has "Ideas" with badge 2
  const idle = await get('/ideas');
  expect(idle.html).toContain('Suggest ideas</button>');
  expect(idle.html).toContain('href="/ideas/review"');
  expect(idle.html).toContain('Suggested ideas (2)');
  expect(idle.html).toContain('href="/ideas"><span>Ideas</span> <span class="badge bg-primary-lt text-primary ms-auto">2</span></a>');
  expect(idle.html).not.toContain('up to 0.12 USD');

  // 2. Suggest -> waiting (shows count + up to $x + Start + Cancel) -> go -> confirmed (progress + failed count + Stop) -> failed / capped / stopped / done-empty-once
  expect((await post('/ideas/suggest', [], '/ideas')).status).toBe(303);
  const waiting = await get('/ideas');
  expect(waiting.html).toContain('42 documents · up to 0.12 USD');
  expect(waiting.html).toContain('action="/ideas/suggest/go"');
  expect(waiting.html).toContain('>Cancel</button>');

  expect((await post('/ideas/suggest/go', [['run', '9']], '/ideas')).status).toBe(303);
  runStatus = { ...runStatus, documents: { topics: { done: 10, open: 32, failed: 2 }, checking: { done: 0, open: 42, failed: 0 } } };
  const running = await get('/ideas');
  expect(running.html).toContain('topics 10/42 (2 failed)');
  expect(running.html).toContain('action="/ideas/suggest/stop"');

  runStatus = { ...runStatus, state: 'failed', phase: 'joining', error: 'timeout' };
  const failedView = await get('/ideas');
  expect(failedView.html).toContain('Suggest ideas failed at joining');
  expect(failedView.html).toContain('timeout');
  expect(failedView.html).toContain('>Continue</button>');

  runStatus = { ...runStatus, state: 'capped', phase: 'topics', cost_label: 'up to 0.12 USD' };
  const cappedView = await get('/ideas');
  expect(cappedView.html).toContain('Stopped at the limit of up to 0.12 USD');
  expect(cappedView.html).toContain('32 documents left');
  expect(cappedView.html).toContain('>Continue</button>');

  runStatus = { ...runStatus, state: 'stopped', phase: 'topics' };
  const stoppedView = await get('/ideas');
  expect(stoppedView.html).toContain('Suggest ideas stopped');
  expect(stoppedView.html).toContain('32 documents left');
  expect(stoppedView.html).toContain('>Continue</button>');

  runStatus = { ...runStatus, state: 'done', run: 9, suggested: 0, added_to_final: 0 };
  const doneEmpty1 = await get('/ideas');
  expect(doneEmpty1.html).toContain('The last suggestion run found no new ideas.');
  const doneEmpty2 = await get('/ideas');
  expect(doneEmpty2.html).not.toContain('The last suggestion run found no new ideas.');
  runStatus = null;

  // 3. /ideas/suggestions shows "read by the model" for how: 'model' and nothing ticked
  const sug = await get('/ideas/suggestions');
  expect(sug.html).toContain('read by the model');
  expect(sug.html).not.toMatch(/name=pair[^>]*checked/);

  // 4. /ideas/review: Later checked by default, docs pre-ticked & folded, target=_blank on doc link, pencil, no subtitle noise
  const rev = await get('/ideas/review');
  expect(rev.status).toBe(200);
  expect(rev.html).toContain('Suggested ideas (2)');
  expect(rev.html).not.toContain('Nothing chosen in advance');
  expect(rev.html).toContain('value="later" checked');
  expect(rev.html).toContain('name="doc_101" value="10" checked');
  expect(rev.html).toContain('href="/item/10" class="fw-medium text-reset" target="_blank" rel="noopener"');
  expect(rev.html).toContain('mmx-prop-pencil');
  expect(rev.html).toContain('mmx-prop-child');
  expect(rev.html).not.toContain('style=');

  // 5. CSRF required on /ideas/review POST
  expect((await req('/ideas/review', { method: 'POST', headers: { cookie, ...FORM }, body: new URLSearchParams() })).status).toBe(403);

  // 6. Unticking every document of an accepted IDEA refuses without calling decide & preserves typed edits
  lastDecide = null;
  const rNoDocs = await post('/ideas/review', [
    ['proposal_id', '101'], ['orig_docs_101', '10,11'], ['orig_name_101', 'parent topic'], ['orig_meaning_101', 'Broad topic sentence.'], ['orig_parent_101', ''],
    ['verdict_101', 'accept'], ['name_101', 'edited parent'], ['meaning_101', 'Edited meaning.'],
    ['proposal_id', '102'], ['orig_docs_102', '11'], ['orig_name_102', 'child topic'], ['orig_meaning_102', 'Narrow child topic.'], ['orig_parent_102', 'suggested:101'],
    ['verdict_102', 'later'], ['name_102', 'child topic'], ['meaning_102', 'Narrow child topic.'], ['doc_102', '11'],
  ], '/ideas/review');
  expect(rNoDocs.status).toBe(303);
  expect(lastDecide).toBeNull();
  const afterNoDocs = await get('/ideas/review');
  expect(afterNoDocs.html).toContain('Select at least one document to accept this idea.');
  expect(afterNoDocs.html).toContain('value="edited parent"');
  expect(afterNoDocs.html).toContain('Edited meaning.');

  // 7. Accepting a child when its proposed parent is NOT accepted sends parent: null and notes it + skipped count,
  //    AND preserves edits made on rows left at "Later"
  const rChildOnly = await post('/ideas/review', [
    ['proposal_id', '101'], ['orig_docs_101', '10,11'], ['orig_name_101', 'parent topic'], ['orig_meaning_101', 'Broad topic sentence.'], ['orig_parent_101', ''],
    ['verdict_101', 'later'], ['name_101', 'later edited name'], ['meaning_101', 'Later edited meaning.'], ['doc_101', '10'],
    ['proposal_id', '102'], ['orig_docs_102', '11'], ['orig_name_102', 'child topic'], ['orig_meaning_102', 'Narrow child topic.'], ['orig_parent_102', 'suggested:101'],
    ['verdict_102', 'accept'], ['name_102', 'child topic'], ['meaning_102', 'Narrow child topic.'], ['parent_102', '101'], ['doc_102', '11'],
  ], '/ideas/review');
  expect(rChildOnly.status).toBe(303);
  expect(lastDecide).toEqual([{ id: 102, verdict: 'accept', parent: null, accept_items: [11], reject_items: [] }]);
  const afterChild = await get('/ideas/review');
  expect(afterChild.html).toContain('1 child idea saved at top level (proposed parent not accepted)');
  expect(afterChild.html).toContain('2 documents skipped (no longer visible)');
  // Edits on row 101 (left at Later) survived the successful Save:
  expect(afterChild.html).toContain('value="later edited name"');
  expect(afterChild.html).toContain('Later edited meaning.');
  expect(afterChild.html).toContain('name="doc_101" value="10" checked');
  expect(afterChild.html).not.toContain('name="doc_101" value="11" checked');

  // 8. API refusal from decide shows alert-danger with linked idea name and preserves every edit & tick
  decideResult = { ok: false, error: 'bad-request', message: 'the name is already an IDEA: 1' };
  const rRefused = await post('/ideas/review', [
    ['proposal_id', '101'], ['orig_docs_101', '10,11'], ['orig_name_101', 'parent topic'], ['orig_meaning_101', 'Broad topic sentence.'], ['orig_parent_101', ''],
    ['verdict_101', 'accept'], ['name_101', 'existing idea'], ['meaning_101', 'Kept after refusal.'], ['doc_101', '10'],
  ], '/ideas/review');
  expect(rRefused.status).toBe(303);
  const afterRefused = await get('/ideas/review');
  expect(afterRefused.html).toContain('alert-danger');
  expect(afterRefused.html).toContain('href="/ideas/1" class="alert-link">existing idea</a>');
  expect(afterRefused.html).toContain('Kept after refusal.');
  expect(afterRefused.html).toContain('name="doc_101" value="10" checked');
  expect(afterRefused.html).not.toContain('name="doc_101" value="11" checked');
});
