// M36 web read-only UI tests (panel Top/New ideas, 2y/5y feed scope, /ideas, /ideas/:id, IDEA chips)
// against made-up IdeaOps answers (no live API or database needed for IDEA ops yet).
import { test, expect, afterAll, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { advance, runInline, type ModelCall } from '../core/idea-run';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { ideaChips, ideaReviewView, ideaSuggestionsCard } from './ideas';
import { serveAsset } from './assets';
import { ALL_ICON_NAMES, FILLED_ICONS, buildIconBundle } from './icons';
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

  // 1. /ideas directory: "All time ▾", single Updated column, no redundant counter or pager on 1 page, "Ideas" wording
  const dirHtml = await (await req('/ideas', { headers: { cookie: sid } })).text();
  expect(dirHtml).toContain('All time ▾');
  expect(dirHtml).toContain('>Updated<');
  expect(dirHtml).not.toContain('First added');
  expect(dirHtml).not.toContain('Last added');
  expect(dirHtml).not.toContain('2 ideas');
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
  expect(ideasPage.html).toContain('action="/ideas/suggestions"');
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

test('M37 web end-to-end on real Core with stubbed model: suggest/cancel/go, /ideas/review (accept child without parent, reject parent with child at Later, join existing, preserve Later edits, reload), and model suggestions', async () => {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
  const store = await db.open();
  const core = await Core.open(S, nobus, () => {}, store);
  const relay: Relay = async (token_hash, surface, op, args) => JSON.parse(JSON.stringify(await core.relay(JSON.stringify({ token_hash, surface, op, args }))));
  const h = gateway({ relay, allowedHosts: ['localhost'], ui: new WebUi(relay).handle });
  const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

  const adminTok = JSON.parse((await core.command({ from: 'owner', body: 'token issue boss admin', message_id: 'm37t1' }))!).token as string;
  const clientTok = JSON.parse((await core.command({ from: 'owner', body: 'token issue claude client', message_id: 'm37t2' }))!).token as string;

  // Enable external models on the default note source so items are eligible for M37 runs
  await store.db.query(`update sources set external_models = true where name = 'note'`);

  const addContent = async (body: string, mid: string) => {
    const id = JSON.parse((await core.command({ from: 'owner', body: `add ${body}`, message_id: mid }))!).id as number;
    await store.db.query(`update items set route = 'content' where id = $1`, [id]);
    return id;
  };
  const it0 = await addContent('Seed document about agent memory across runs.', 'm37i0');
  await addContent('First essay on zebra caching and quokka routing in distributed systems.', 'm37i1');
  await addContent('Second study on zebra caching and quokka routing benchmarks.', 'm37i2');
  await addContent('Deep dive on narwhal indexing and alpaca sharding for storage engines.', 'm37i3');
  await addContent('Field notes on narwhal indexing and alpaca sharding trade-offs.', 'm37i4');
  await addContent('Notes on wombat memory buffers and agent memory persistence.', 'm37i5');
  await addContent('Follow-up on wombat memory design and agent memory recall.', 'm37i6');

  // Create one existing final IDEA ("agent memory")
  const existingId = JSON.parse((await core.command({ from: 'owner', body: 'idea agent memory', message_id: 'm37idea0' }))!).idea.id as number;
  // Reject any free M36 suggestions on it5/it6? No, leave it5/it6 so we can verify "read by the model" too — or check suggestions!
  const PHRASES = ['zebra caching', 'quokka routing', 'narwhal indexing', 'alpaca sharding', 'wombat memory'];
  let stopAfterOne: (() => Promise<void>) | null = null;
  const fake: ModelCall = async o => {
    const usage = [{ purpose: o.purpose, model: o.model, cost: 0.0001, inputChars: o.text.length, cut: false, messageId: null } as any];
    const low = o.text.toLowerCase();
    let out: unknown = { pairs: [] };
    if (o.purpose === 'idea-topics') {
      out = { topics: PHRASES.filter(p => low.includes(p)) };
      if (stopAfterOne) { const fn = stopAfterOne; stopAfterOne = null; await fn(); }
    } else if (o.purpose === 'idea-join') {
      out = {
        topics: [
          { name: 'zebra caching', meaning: 'Caching layer for fast reads.', aka: [] },
          { name: 'quokka routing', meaning: 'Request routing across cache shards.', aka: [], parent: 'zebra caching' },
          { name: 'narwhal indexing', meaning: 'Inverted and vector index structures.', aka: [] },
          { name: 'alpaca sharding', meaning: 'Partitioning index data across nodes.', aka: [], parent: 'narwhal indexing' },
          { name: 'wombat memory', meaning: 'Long-term working memory buffers.', aka: [] },
        ],
      };
    } else if (o.purpose === 'idea-check') {
      const [head, doc] = o.text.split('\n\n<document');
      const lines = head.split('\n').slice(1).map(l => /^(\d+)\. ([^:]+)/.exec(l)).filter(Boolean) as RegExpExecArray[];
      out = { topics: lines.filter(m => doc.toLowerCase().includes(m[2].toLowerCase())).map(m => ({ n: Number(m[1]), quote: m[2] })) };
    } else if (o.purpose === 'idea-pairs') {
      const pairs: any[] = [];
      for (const line of o.text.split('\n')) {
        const m = /^(\d+)\.\s+(.+)/.exec(line);
        if (!m) continue;
        const n = Number(m[1]);
        const body = m[2].toLowerCase();
        if (body.includes('zebra caching') && body.includes('quokka routing')) pairs.push({ n, verdict: 'part', keep: 'zebra caching' });
        else if (body.includes('narwhal indexing') && body.includes('alpaca sharding')) pairs.push({ n, verdict: 'part', keep: 'narwhal indexing' });
        else pairs.push({ n, verdict: 'different' });
      }
      out = { pairs };
    }
    return { text: JSON.stringify(out), model: o.model, usage };
  };
  const drive = async () => {
    const ideaRunSettings = {
      topicModel: S.ideaTopicModel, joinModel: S.ideaJoinModel, maxDocs: S.ideaRunMaxDocs,
      maxModelChars: S.maxModelChars, ownPlaces: S.ideaOwnNotes, exclude: S.ideaExclude, joinTimeoutMs: S.ideaJoinTimeoutMs,
    };
    const deps = { store, call: fake, settings: ideaRunSettings, limitUsd: () => 5 };
    for (let i = 0; i < 30; i++) {
      const ran = await runInline(deps);
      const ph = await advance(deps);
      if (!ran && (ph === null || ph === 'done')) break;
    }
  };

  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const signIn = async (tok: string) => {
    const r = await req('/login', { method: 'POST', headers: FORM, body: new URLSearchParams({ token: tok }) });
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const get = async (path: string) => { const x = await req(path, { headers: { cookie } }); return { status: x.status, html: await x.text() }; };
    const formOf = async (path: string) => (await get(path)).html.match(/name=_f value="([0-9a-f]+)"/)![1];
    const post = async (path: string, fields: [string, string][], fromPath: string) => {
      const f = await formOf(fromPath);
      return req(path, { method: 'POST', headers: { cookie, ...FORM }, body: new URLSearchParams([['_f', f], ...fields]) });
    };
    return { get, post, cookie };
  };

  const admin = await signIn(adminTok);
  const client = await signIn(clientTok);

  // 1. /ideas idle -> Suggest -> waiting (Start + Cancel) -> Cancel -> back to normal button only (no stopped banner!)
  const idle = await admin.get('/ideas');
  expect(idle.html).toContain('Find new ideas</button>');
  expect((await admin.post('/ideas/suggest', [], '/ideas')).status).toBe(303);
  const waiting = await admin.get('/ideas');
  expect(waiting.html).toContain('action="/ideas/suggest/go"');
  expect(waiting.html).toContain('>Cancel</button>');
  const cancelRunId = waiting.html.match(/action="\/ideas\/suggest\/stop"[^>]*>[\s\S]*?name=run value="(\d+)"/)![1];
  expect((await admin.post('/ideas/suggest/stop', [['run', cancelRunId]], '/ideas')).status).toBe(303);
  const afterCancel = await admin.get('/ideas');
  expect(afterCancel.html).toContain('Find new ideas</button>');
  expect(afterCancel.html).not.toContain('Suggest ideas stopped');

  // 1b. Suggest -> Start -> stop after ONE answer -> shows Stopped + Continue + Discard -> Discard -> normal button only
  expect((await admin.post('/ideas/suggest', [], '/ideas')).status).toBe(303);
  const waitDisc = await admin.get('/ideas');
  const discRunId = waitDisc.html.match(/action="\/ideas\/suggest\/go"[^>]*>[\s\S]*?name=run value="(\d+)"/)![1];
  expect((await admin.post('/ideas/suggest/go', [['run', discRunId]], '/ideas')).status).toBe(303);
  stopAfterOne = async () => {
    expect((await admin.post('/ideas/suggest/stop', [['run', discRunId]], '/ideas')).status).toBe(303);
  };
  await runInline({
    store, call: fake, limitUsd: () => 5,
    settings: {
      topicModel: S.ideaTopicModel, joinModel: S.ideaJoinModel, maxDocs: S.ideaRunMaxDocs,
      maxModelChars: S.maxModelChars, ownPlaces: S.ideaOwnNotes, exclude: S.ideaExclude, joinTimeoutMs: S.ideaJoinTimeoutMs,
    },
  });
  const stoppedWithWork = await admin.get('/ideas');
  expect(stoppedWithWork.html).toContain('Suggest ideas stopped');
  expect(stoppedWithWork.html).toContain('>Continue</button>');
  expect(stoppedWithWork.html).toContain('>Discard</button>');
  expect((await admin.post('/ideas/suggest/stop', [['run', discRunId]], '/ideas')).status).toBe(303);
  const afterDiscard = await admin.get('/ideas');
  expect(afterDiscard.html).toContain('Find new ideas</button>');
  expect(afterDiscard.html).not.toContain('Suggest ideas stopped');
  expect(afterDiscard.html).not.toContain('>Discard</button>');

  // 2. Suggest -> Start -> drive real run to completion
  expect((await admin.post('/ideas/suggest', [], '/ideas')).status).toBe(303);
  const waiting2 = await admin.get('/ideas');
  const runId = waiting2.html.match(/action="\/ideas\/suggest\/go"[^>]*>[\s\S]*?name=run value="(\d+)"/)![1];
  expect((await admin.post('/ideas/suggest/go', [['run', runId]], '/ideas')).status).toBe(303);
  await drive();

  // /ideas now shows inline Waiting for you · 5 with per-row amber edges, Saved tab, single Save button, and no duplicate counts
  const afterRun = await admin.get('/ideas');
  expect(afterRun.html).toContain('action="/ideas/review"');
  expect(afterRun.html).toContain('Waiting for you · 5');
  expect(afterRun.html).toContain('>Saved</a>');
  expect(afterRun.html).toContain('>Suggested</a>');
  expect(afterRun.html).not.toContain('5 suggested ideas');
  expect(afterRun.html.match(/<button class="btn btn-primary btn-sm[^>]*>Save /g)?.length).toBe(1);
  expect(afterRun.html).toContain('Ctrl+Enter');
  expect(afterRun.html.match(/mmx-prop-row[^"]*mmx-edge-amber/g)?.length).toBe(5);
  expect(afterRun.html).toContain('aria-label="Suggested ideas count">5</span>');
  expect(afterRun.html.match(/href="\/ideas"[^>]*><span class="nav-link-title">Ideas/g)?.length).toBe(1);

  // 3. /ideas/review renders all 5 real proposals, Later checked, children indented, ⋯ overflow menu, zero inline styles
  const rev = await admin.get('/ideas/review');
  expect(rev.status).toBe(200);
  expect(rev.html).toContain('Suggested ideas (5)');
  expect(rev.html).toContain('value="later" checked');
  expect(rev.html).toContain('mmx-prop-child');
  expect(rev.html).toContain('mmx-prop-overflow');
  expect(rev.html).toContain('data-mmx-prop-edit=');
  expect(rev.html).not.toContain('mmx-prop-pencil');
  expect(rev.html).not.toContain('More…');
  expect(rev.html).not.toContain('style=');
  expect(rev.html).not.toContain('data-mmx-review-dirty="1"');

  // Parse real proposal IDs & original doc lists from the rendered form
  const parseProposal = (name: string) => {
    const re = new RegExp(`data-proposal-id="(\\d+)">[\\s\\S]*?name="orig_docs_\\1" value="([^"]*)"[\\s\\S]*?name="orig_name_\\1" value="${name}"[\\s\\S]*?name="orig_meaning_\\1" value="([^"]*)"[\\s\\S]*?name="orig_parent_\\1" value="([^"]*)"`);
    const m = rev.html.match(re);
    if (!m) throw new Error(`missing proposal ${name}`);
    return { id: m[1], docs: m[2], meaning: m[3], origParent: m[4] };
  };
  const pZebra = parseProposal('zebra caching');
  const pQuokka = parseProposal('quokka routing');
  const pNarwhal = parseProposal('narwhal indexing');
  const pAlpaca = parseProposal('alpaca sharding');
  const pWombat = parseProposal('wombat memory');

  const rowFields = (
    p: ReturnType<typeof parseProposal>,
    origName: string,
    opts: { verdict: 'accept' | 'reject' | 'later'; name?: string; meaning?: string; into?: string; parent?: string; checkedDocs?: string[] },
  ): [string, string][] => {
    const docs = opts.checkedDocs ?? p.docs.split(',').filter(Boolean);
    const parentVal = opts.parent ?? (p.origParent.includes(':') ? p.origParent.split(':')[1] : '');
    return [
      ['proposal_id', p.id],
      [`orig_docs_${p.id}`, p.docs],
      [`orig_name_${p.id}`, origName],
      [`orig_meaning_${p.id}`, p.meaning],
      [`orig_parent_${p.id}`, p.origParent],
      [`verdict_${p.id}`, opts.verdict],
      [`name_${p.id}`, opts.name ?? origName],
      [`meaning_${p.id}`, opts.meaning ?? p.meaning],
      [`into_${p.id}`, opts.into ?? ''],
      [`parent_${p.id}`, parentVal],
      ...docs.map(d => [`doc_${p.id}`, d] as [string, string]),
    ];
  };

  // 4. CSRF required on /ideas/review
  expect((await req('/ideas/review', { method: 'POST', headers: { cookie: admin.cookie, ...FORM }, body: new URLSearchParams() })).status).toBe(403);

  // 5. Unticking all documents of an accepted IDEA refuses without saving and marks form dirty
  const rNoDocs = await admin.post('/ideas/review', [
    ...rowFields(pZebra, 'zebra caching', { verdict: 'accept', name: 'zebra edited', checkedDocs: [] }),
  ], '/ideas/review');
  expect(rNoDocs.status).toBe(303);
  const afterNoDocs = await admin.get('/ideas/review');
  expect(afterNoDocs.html).toContain('Select at least one document to accept this idea.');
  expect(afterNoDocs.html).toContain('value="zebra edited"');
  expect(afterNoDocs.html).toContain('data-mmx-review-dirty="1"');

  // 5b. All rows left at Later with edits: keeps edits, marks form dirty, and says "Nothing decided yet; your edits are kept."
  const rAllLater = await admin.post('/ideas/review', [
    ...rowFields(pZebra, 'zebra caching', { verdict: 'later', name: 'zebra kept draft', meaning: 'Kept even with nothing decided.' }),
  ], '/ideas/review');
  expect(rAllLater.status).toBe(303);
  const afterAllLater = await admin.get('/ideas/review');
  expect(afterAllLater.html).toContain('Nothing decided yet; your edits are kept.');
  expect(afterAllLater.html).toContain('value="zebra kept draft"');
  expect(afterAllLater.html).toContain('Kept even with nothing decided.');
  expect(afterAllLater.html).toContain('data-mmx-review-dirty="1"');

  // 6. Real Save:
  //    - accept child (quokka routing) WITHOUT its parent (zebra caching stays Later with edited name)
  //    - reject parent (narwhal indexing) while its child (alpaca sharding) stays Later with edited meaning
  //    - join wombat memory into existing final IDEA ("agent memory")
  const rSave = await admin.post('/ideas/review', [
    ...rowFields(pZebra, 'zebra caching', { verdict: 'later', name: 'zebra later edit' }),
    ...rowFields(pQuokka, 'quokka routing', { verdict: 'accept' }),
    ...rowFields(pNarwhal, 'narwhal indexing', { verdict: 'reject' }),
    ...rowFields(pAlpaca, 'alpaca sharding', { verdict: 'later', meaning: 'Alpaca later meaning.' }),
    ...rowFields(pWombat, 'wombat memory', { verdict: 'accept', into: String(existingId) }),
  ], '/ideas/review');
  expect(rSave.status).toBe(303);

  const afterSave = await admin.get('/ideas/review');
  expect(afterSave.html).toContain('1 accepted · 1 joined · 1 rejected · 1 child idea saved at top level (proposed parent not accepted)');
  // Kept Later edits are preserved AND form is marked dirty so browser warns on leaving
  expect(afterSave.html).toContain('data-mmx-review-dirty="1"');
  expect(afterSave.html).toContain('value="zebra later edit"');
  expect(afterSave.html).toContain('Alpaca later meaning.');

  // 7. Reload /ideas/review: only zebra caching and alpaca sharding remain as proposals; alpaca sharding is no longer a child of rejected narwhal indexing
  const reloaded = await admin.get('/ideas/review');
  expect(reloaded.html).toContain('Suggested ideas (2)');
  expect(reloaded.html).toContain(`data-proposal-id="${pZebra.id}"`);
  expect(reloaded.html).toContain(`data-proposal-id="${pAlpaca.id}"`);
  expect(reloaded.html).not.toContain(`data-proposal-id="${pQuokka.id}"`);
  expect(reloaded.html).not.toContain(`data-proposal-id="${pNarwhal.id}"`);
  expect(reloaded.html).not.toContain(`data-proposal-id="${pWombat.id}"`);
  expect(reloaded.html).toContain(`<option value="${pQuokka.id}">quokka routing</option>`);
  expect(reloaded.html).not.toContain('mmx-prop-child');
  expect(reloaded.html).not.toContain('data-mmx-review-dirty="1"');

  // Verify accepted child is top-level in /ideas and joined idea appears on existing idea's page
  const dirAfter = await admin.get('/ideas');
  expect(dirAfter.html).toContain('quokka routing');
  const existingPage = await admin.get(`/ideas/${existingId}`);
  expect(existingPage.html).toContain('wombat memory');

  // 8. Client session is denied /ideas/review (GET and empty POST) and /ideas/suggest
  expect((await client.get('/ideas/review')).status).toBe(403);
  expect((await client.post('/ideas/review', [], '/')).status).toBe(403);
  expect((await client.post('/ideas/suggest', [], '/')).status).toBe(403);

  await core.close();
});

test('M37 /ideas/review: pagination above 200 keeps ?page= on save/refusal, and stale page keeps parent already accepted as final', async () => {
  const seenProposalsArgs: any[] = [];
  let lastDecide: any = null;
  const page2Proposals = [{
    id: 302, name: 'stale child', other_names: [], meaning: 'Child whose parent became final.',
    parent: { id: 301, name: 'already final parent', state: 'suggested' as const },
    why: 'sources' as const, run: 9, created_at: '2026-12-16T00:00:00Z',
    documents: [{ item: 55, title: 'Doc 55', kind: 'note', created_at: '2026-12-16T00:00:00Z', quote: null, own_note: false }],
  }];
  const relay: Relay = async (_h, _s, op, args) => {
    if (op === 'help') return { ok: true, data: { operations: ['feed', 'ideas', 'idea', 'status'], you: { name: 'owner', role: 'admin', sees_private: true, may_research: true } } };
    if (op === 'status') return { ok: true, data: { confirm_count: 0, idea_suggestions: 0 } };
    if (op === 'ideas') return { ok: true, data: { period: 'all', total: 0, any_ideas: false, ideas: [] } };
    if (op === 'idea') {
      if (args.action === 'proposals') {
        seenProposalsArgs.push({ limit: args.limit, offset: args.offset });
        return { ok: true, data: { proposals: page2Proposals, total: 205 } };
      }
      if (args.action === 'get' && args.id === 301) {
        return { ok: true, data: { idea: { id: 301, name: 'already final parent', state: 'final' }, documents: [] } };
      }
      if (args.action === 'decide') {
        lastDecide = args.ideas;
        return { ok: true, data: { accepted: [{ id: 302, name: 'stale child' }], joined: [], rejected: [], skipped: 0 } };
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
    return req(path, { method: 'POST', headers: { cookie, ...FORM }, body: new URLSearchParams([['_f', f], ...fields]) });
  };

  // Page 1 loads 200 and links to ?page=2; page 2 loads offset 200 and embeds back=/ideas/review?page=2
  const p1 = await get('/ideas/review');
  expect(p1.html).toContain('href="/ideas/review?page=2"');
  expect(seenProposalsArgs).toContainEqual({ limit: 200, offset: 0 });

  const p2 = await get('/ideas/review?page=2');
  expect(seenProposalsArgs).toContainEqual({ limit: 200, offset: 200 });
  expect(p2.html).toContain('name=back value="/ideas/review?page=2"');

  // Refusal on page 2 redirects back to /ideas/review?page=2
  const rRefuse = await post('/ideas/review', [
    ['back', '/ideas/review?page=2'],
    ['proposal_id', '302'], ['orig_docs_302', '55'], ['orig_name_302', 'stale child'], ['orig_meaning_302', 'Child whose parent became final.'], ['orig_parent_302', 'suggested:301'],
    ['verdict_302', 'accept'], ['name_302', 'stale child'], ['meaning_302', 'Child whose parent became final.'], ['parent_302', '301'],
  ], '/ideas/review?page=2');
  expect(rRefuse.status).toBe(303);
  expect(rRefuse.headers.get('location')).toBe('/ideas/review?page=2');
  await get('/ideas/review?page=2'); // consume refusal notice

  // Stale page: parent 301 is already final -> accepting child 302 keeps parent: 301 (NOT null) and redirects to ?page=2
  const rAccept = await post('/ideas/review', [
    ['back', '/ideas/review?page=2'],
    ['proposal_id', '302'], ['orig_docs_302', '55'], ['orig_name_302', 'stale child'], ['orig_meaning_302', 'Child whose parent became final.'], ['orig_parent_302', 'suggested:301'],
    ['verdict_302', 'accept'], ['name_302', 'stale child'], ['meaning_302', 'Child whose parent became final.'], ['parent_302', '301'], ['doc_302', '55'],
  ], '/ideas/review?page=2');
  expect(rAccept.status).toBe(303);
  expect(rAccept.headers.get('location')).toBe('/ideas/review?page=2');
  expect(lastDecide).toEqual([{ id: 302, verdict: 'accept', parent: 301, accept_items: [55], reject_items: [] }]);
  const afterAccept = await get('/ideas/review?page=2');
  expect(afterAccept.html).toContain('Saved: 1 accepted.');
  expect(afterAccept.html).not.toContain('proposed parent not accepted');
});

test('M37 web UI states: failed/capped/stopped with Discard+Continue, too-many reason, done-empty-once, and model suggestion badge', async () => {
  let runStatus: any = null;
  let suggestResp: any = { run: null, state: 'too-many', reason: 'too many eligible documents (600 > 400)', items: 600, max_items: 400 };
  const relay: Relay = async (_h, _s, op, args) => {
    if (op === 'help') return { ok: true, data: { operations: ['feed', 'ideas', 'idea', 'status'], you: { name: 'owner', role: 'admin', sees_private: true, may_research: true } } };
    if (op === 'status') return { ok: true, data: { confirm_count: 0, idea_suggestions: 1 } };
    if (op === 'ideas') return { ok: true, data: { period: 'all', total: 0, any_ideas: false, ideas: [] } };
    if (op === 'idea') {
      if (args.action === 'proposals') return { ok: true, data: { proposals: [], total: 0 } };
      if (args.action === 'suggest-status') return runStatus ? { ok: true, data: runStatus } : { ok: false, error: 'not-found', message: 'no run' };
      if (args.action === 'suggest') return { ok: true, data: suggestResp };
      if (args.action === 'suggest-stop') {
        runStatus = { ...runStatus, state: 'stopped', finished_at: '2026-12-16T01:00:00Z' };
        return { ok: true, data: runStatus };
      }
      if (args.action === 'suggestions') {
        return {
          ok: true,
          data: {
            total: 1,
            suggestions: [{ idea: { id: 1, name: 'agent memory' }, item: 10, title: 'Doc A', created_at: '2026-12-10T00:00:00Z', quote: 'Quote A', how: 'model', score: 1 }],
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
    return req(path, { method: 'POST', headers: { cookie, ...FORM }, body: new URLSearchParams([['_f', f], ...fields]) });
  };

  // too-many shows API's reason string
  expect((await post('/ideas/suggest', [], '/ideas')).status).toBe(303);
  expect((await get('/ideas')).html).toContain('too many eligible documents (600 &gt; 400)');

  // failed, capped, stopped (with spend) each show Continue + Discard; Discard ends it and restores normal button
  const baseRun = { run: 9, phase: 'topics', items: 42, max_items: 400, not_eligible: {}, own_notes: 2, calls: 86, cost_usd: 0.12, cost_label: 'up to 0.12 USD', spent_usd: 0.03, documents: { topics: { done: 10, open: 32, failed: 2 }, checking: { done: 0, open: 42, failed: 0 } }, created_at: '2026-12-16', decided_at: '2026-12-16', finished_at: null };
  runStatus = { ...baseRun, state: 'confirmed' };
  expect((await get('/ideas')).html).toContain('topics 10/42 (2 failed)');

  runStatus = { ...baseRun, state: 'failed', phase: 'joining', error: 'timeout' };
  const fHtml = (await get('/ideas')).html;
  expect(fHtml).toContain('Suggest ideas failed at joining');
  expect(fHtml).toContain('>Continue</button>');
  expect(fHtml).toContain('>Discard</button>');

  runStatus = { ...baseRun, state: 'capped' };
  const cHtml = (await get('/ideas')).html;
  expect(cHtml).toContain('Stopped at the limit of up to 0.12 USD');
  expect(cHtml).toContain('32 documents left');
  expect(cHtml).toContain('>Discard</button>');

  runStatus = { ...baseRun, state: 'stopped' };
  const sHtml = (await get('/ideas')).html;
  expect(sHtml).toContain('Suggest ideas stopped');
  expect(sHtml).toContain('>Discard</button>');
  expect((await post('/ideas/suggest/stop', [['run', '9']], '/ideas')).status).toBe(303);
  const afterDiscard = (await get('/ideas')).html;
  expect(afterDiscard).toContain('Find new ideas</button>');
  expect(afterDiscard).not.toContain('Suggest ideas stopped');

  // done with 0 new shows notice once; done with failed > 0 also shows failed count once
  runStatus = { ...baseRun, state: 'done', run: 10, suggested: 0, added_to_final: 0, documents: { topics: { done: 10, open: 0, failed: 0 }, checking: { done: 10, open: 0, failed: 0 } }, finished_at: '2026-12-16T02:00:00Z' };
  expect((await get('/ideas')).html).toContain('The last suggestion run found no new ideas.');
  expect((await get('/ideas')).html).not.toContain('The last suggestion run found no new ideas.');

  runStatus = { ...baseRun, state: 'done', run: 11, suggested: 3, added_to_final: 0, documents: { topics: { done: 10, open: 0, failed: 2 }, checking: { done: 10, open: 0, failed: 1 } }, finished_at: '2026-12-16T02:05:00Z' };
  expect((await get('/ideas')).html).toContain('The last suggestion run finished with 3 failed documents (left out).');
  expect((await get('/ideas')).html).not.toContain('3 failed documents');

  // /ideas/suggestions shows "read by the model" and nothing ticked
  const sug = await get('/ideas/suggestions');
  expect(sug.html).toContain('read by the model');
  expect(sug.html).not.toMatch(/name=pair[^>]*checked/);
});

test('icon bundle includes pencil and every icon used in src/web, and ideaReviewView renders proposals', () => {
  const bundle = buildIconBundle();
  expect(bundle['outline/pencil']).toContain('<svg');
  for (const name of ALL_ICON_NAMES) {
    expect(bundle[`outline/${name}`]).toContain('<svg');
    if (FILLED_ICONS.has(name)) expect(bundle[`filled/${name}`]).toContain('<svg');
  }
  // Every literal icon('...') call in src/web/*.ts must be bundled so standalone dist/web.js never throws
  const webDir = import.meta.dir;
  for (const file of readdirSync(webDir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const src = readFileSync(join(webDir, file), 'utf8');
    for (const m of src.matchAll(/\bicon\(\s*'([a-z0-9-]+)'/g)) {
      expect(bundle[`outline/${m[1]}`], `${file} uses icon('${m[1]}') missing from buildIconBundle()`).toContain('<svg');
    }
  }

  // Realistic proposal data shape: top-level, child of suggested, child of final, held item, quote, aliases
  const html = ideaReviewView(
    {
      proposals: [
        {
          id: 101,
          name: 'local indexing',
          other_names: ['offline index'],
          meaning: 'Keep search fast without remote calls.',
          parent: null,
          documents: [
            { item: 10, title: 'Indexing notes', kind: 'note', created_at: '2026-12-10T00:00:00Z', quote: 'Local index runs in milliseconds.', own_note: true },
            { item: 11, title: null, kind: 'mail', created_at: '2026-12-11T00:00:00Z', quote: null, own_note: false },
          ],
          why: 'own-note',
          run: 7,
          created_at: '2026-12-17T00:00:00Z',
        },
        {
          id: 102,
          name: 'prefix cache',
          other_names: [],
          meaning: '',
          parent: { id: 101, name: 'local indexing', state: 'suggested' },
          documents: [
            { item: 12, title: 'Cache design', kind: 'file', created_at: '2026-12-12T00:00:00Z', quote: null, own_note: false },
          ],
          why: 'sources',
          run: 7,
          created_at: '2026-12-17T00:00:00Z',
        },
        {
          id: 103,
          name: 'snapshot restore',
          other_names: [],
          meaning: 'Restore backups into memory for checks.',
          parent: { id: 1, name: 'persistent agent memory', state: 'final' },
          documents: [],
          why: 'sources',
          run: 7,
          created_at: '2026-12-17T00:00:00Z',
        },
      ],
      total: 3,
    },
    [mkBrief({ id: 1, name: 'persistent agent memory' })],
    () => 'tok123',
  );
  expect(html).toContain('mmx-prop-overflow');
  expect(html).toContain('data-mmx-prop-edit="101"');
  expect(html).not.toContain('icon-tabler-pencil');
  expect(html).toContain('local indexing');
  expect(html).toContain('(held item)');
  expect(html).toContain('in persistent agent memory');
});

test('gateway catch-all logs method, path, message and stack to stderr while returning generic 500', async () => {
  const h = gateway({
    relay: async () => ({ ok: true, data: {} }),
    allowedHosts: ['localhost'],
    ui: async () => { throw new Error('boom on review'); },
  });
  let logged = '';
  const spy = spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    logged += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write);
  try {
    const res = await h(new Request('http://localhost:7377/ideas/review?page=2', { headers: { host: 'localhost:7377' } }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ ok: false, error: 'failed', message: 'request failed' });
    expect(JSON.stringify(body)).not.toContain('boom on review');
    expect(logged).toContain('GET');
    expect(logged).toContain('/ideas/review');
    expect(logged).toContain('boom on review');
    expect(logged).toContain('at ');
  } finally {
    spy.mockRestore();
  }
});

test('select-all markup on /ideas/suggestions and /ideas/review (progressive enhancement, M36/M37 rules) and theme CSS', async () => {
  // /ideas/suggestions: non-empty list has hidden Select all with no name and nothing checked
  const sugHtml = ideaSuggestionsCard(
    {
      suggestions: [
        { idea: { id: 1, name: 'local indexing' }, item: 10, title: 'Doc A', created_at: '2026-12-10T00:00:00Z', quote: null, how: 'model', score: 0.9 },
        { idea: { id: 1, name: 'local indexing' }, item: 11, title: 'Doc B', created_at: '2026-12-11T00:00:00Z', quote: null, how: 'name', score: 0.8 },
      ],
      total: 2,
    },
    () => 'tok1',
    '/ideas/suggestions',
  );
  expect(sugHtml).toContain('mmx-select-all" hidden>');
  expect(sugHtml).toContain('data-mmx-select-all="pair"');
  expect(sugHtml).not.toMatch(/<input[^>]*data-mmx-select-all[^>]*\bname=/);
  expect(sugHtml).not.toMatch(/<input[^>]*data-mmx-select-all[^>]*\bchecked\b/);
  expect(sugHtml).not.toMatch(/<input[^>]*name=pair[^>]*\bchecked\b/);

  // Empty suggestions list omits select-all
  const emptySugHtml = ideaSuggestionsCard({ suggestions: [], total: 0 }, () => 'tok1', '/ideas/suggestions');
  expect(emptySugHtml).not.toContain('data-mmx-select-all');

  // /ideas/review: proposal with documents has hidden Select all; proposal with 0 documents omits it; docs start checked
  const revHtml = ideaReviewView(
    {
      proposals: [
        {
          id: 201,
          name: 'topic one',
          other_names: [],
          meaning: 'Meaning.',
          parent: null,
          documents: [
            { item: 10, title: 'Doc A', kind: 'note', created_at: '2026-12-10T00:00:00Z', quote: null, own_note: false },
            { item: 11, title: 'Doc B', kind: 'note', created_at: '2026-12-11T00:00:00Z', quote: null, own_note: false },
          ],
          why: 'sources',
          run: 7,
          created_at: '2026-12-17T00:00:00Z',
        },
        {
          id: 202,
          name: 'topic empty',
          other_names: [],
          meaning: '',
          parent: null,
          documents: [],
          why: 'sources',
          run: 7,
          created_at: '2026-12-17T00:00:00Z',
        },
      ],
      total: 2,
    },
    [],
    () => 'tok2',
  );
  expect(revHtml).toContain('mmx-select-all" hidden>');
  expect(revHtml).toContain('data-mmx-select-all="doc_201"');
  expect(revHtml).not.toContain('data-mmx-select-all="doc_202"');
  expect(revHtml).not.toMatch(/<input[^>]*data-mmx-select-all[^>]*\bname=/);
  expect(revHtml).toMatch(/name="doc_201" value="10" checked/);
  expect(revHtml).toMatch(/name="doc_201" value="11" checked/);

  // CSS hides .mmx-select-all[hidden] even with d-flex and uses Tabler theme vars for light + dark
  const css = await serveAsset('/assets/memex.css')!.text();
  expect(css).toContain('.mmx-select-all[hidden] { display: none !important; }');
  expect(css).toContain('var(--tblr-bg-surface-secondary)');
});

test('memex.js select-all script toggles visible checkboxes, tracks indeterminate state, and never ticks on load', async () => {
  const js = await serveAsset('/assets/memex.js')!.text();

  // Minimal DOM harness to execute MEMEX_JS select-all behavior directly
  class FakeEl {
    tagName = 'DIV';
    attrs = new Map<string, string>();
    classes = new Set<string>();
    children: FakeEl[] = [];
    parent: FakeEl | null = null;
    hidden = false;
    constructor(tag = 'DIV', attrs: Record<string, string> = {}, classes: string[] = []) {
      this.tagName = tag.toUpperCase();
      for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
      for (const c of classes) this.classes.add(c);
      if (this.attrs.has('hidden')) this.hidden = true;
    }
    append(...kids: FakeEl[]) {
      for (const k of kids) { k.parent = this; this.children.push(k); }
      return this;
    }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    matches(sel: string): boolean {
      if (sel === '[hidden]') return this.hidden;
      if (sel === '.mmx-select-all') return this.classes.has('mmx-select-all');
      if (sel === 'form') return this.tagName === 'FORM';
      if (sel === '[data-mmx-select-scope]') return this.attrs.has('data-mmx-select-scope');
      if (sel === 'input[type="checkbox"]') return this instanceof FakeInput && this.type === 'checkbox';
      if (sel === 'input[type="checkbox"][data-mmx-select-all]') return this instanceof FakeInput && this.type === 'checkbox' && this.attrs.has('data-mmx-select-all');
      return false;
    }
    closest(sel: string): FakeEl | null {
      let cur: FakeEl | null = this;
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parent; }
      return null;
    }
    querySelectorAll(sel: string): FakeEl[] {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => {
        for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); }
      };
      walk(this);
      return out;
    }
    querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
    addEventListener() {}
  }
  class FakeInput extends FakeEl {
    type = 'checkbox';
    checked = false;
    indeterminate = false;
    disabled = false;
    get name() { return this.attrs.get('name') ?? ''; }
    constructor(attrs: Record<string, string> = {}, checked = false) {
      super('INPUT', attrs);
      this.checked = checked;
    }
  }
  class FakeForm extends FakeEl {
    constructor() { super('FORM'); }
  }

  function runScript(root: FakeEl) {
    const listeners: Record<string, ((e: any) => void)[]> = {};
    const doc = {
      querySelectorAll: (s: string) => root.querySelectorAll(s),
      querySelector: (s: string) => root.querySelector(s),
      getElementById: () => null,
      addEventListener: (ev: string, fn: (e: any) => void) => { (listeners[ev] ??= []).push(fn); },
      activeElement: null,
      documentElement: { setAttribute() {}, removeAttribute() {}, classList: { toggle() {} } },
    };
    const win: any = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
    const run = new Function('document', 'window', 'HTMLElement', 'Element', 'Node', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLFormElement', js);
    run(doc, win, FakeEl, FakeEl, FakeEl, FakeInput, FakeEl, FakeForm);
    return (target: FakeInput) => {
      for (const fn of listeners['change'] ?? []) fn({ target });
    };
  }

  // Scenario 1: /ideas/suggestions (all unchecked on load + one hidden row)
  const sugRoot = new FakeEl();
  const sugForm = new FakeForm();
  const sugWrap = new FakeEl('LABEL', { hidden: '' }, ['mmx-select-all']);
  const sugMaster = new FakeInput({ 'data-mmx-select-all': 'pair' }, false);
  sugWrap.append(sugMaster);
  const p1 = new FakeInput({ name: 'pair', value: '1:10' }, false);
  const p2 = new FakeInput({ name: 'pair', value: '1:11' }, false);
  const hiddenRow = new FakeEl('LABEL', { hidden: '' });
  const pHidden = new FakeInput({ name: 'pair', value: '1:12' }, false);
  hiddenRow.append(pHidden);
  sugForm.append(sugWrap, p1, p2, hiddenRow);
  sugRoot.append(sugForm);

  const fireSugChange = runScript(sugRoot);
  // Load: unhidden, nothing ticked, not indeterminate
  expect(sugWrap.hidden).toBe(false);
  expect(p1.checked).toBe(false);
  expect(p2.checked).toBe(false);
  expect(pHidden.checked).toBe(false);
  expect(sugMaster.checked).toBe(false);
  expect(sugMaster.indeterminate).toBe(false);

  // Tick Select all -> ticks visible rows only
  sugMaster.checked = true;
  fireSugChange(sugMaster);
  expect(p1.checked).toBe(true);
  expect(p2.checked).toBe(true);
  expect(pHidden.checked).toBe(false);
  expect(sugMaster.checked).toBe(true);
  expect(sugMaster.indeterminate).toBe(false);

  // Untick one row -> indeterminate
  p1.checked = false;
  fireSugChange(p1);
  expect(sugMaster.checked).toBe(false);
  expect(sugMaster.indeterminate).toBe(true);

  // Untick Select all -> unticks all visible rows
  sugMaster.checked = false;
  fireSugChange(sugMaster);
  expect(p1.checked).toBe(false);
  expect(p2.checked).toBe(false);
  expect(sugMaster.checked).toBe(false);
  expect(sugMaster.indeterminate).toBe(false);

  // Scenario 2: /ideas/review (two proposals, docs start ticked by M37's rule)
  const revRoot = new FakeEl();
  const revForm = new FakeForm();
  const w1 = new FakeEl('LABEL', { hidden: '' }, ['mmx-select-all']);
  const m1 = new FakeInput({ 'data-mmx-select-all': 'doc_101' }, false);
  w1.append(m1);
  const d1a = new FakeInput({ name: 'doc_101', value: '10' }, true);
  const d1b = new FakeInput({ name: 'doc_101', value: '11' }, true);
  const w2 = new FakeEl('LABEL', { hidden: '' }, ['mmx-select-all']);
  const m2 = new FakeInput({ 'data-mmx-select-all': 'doc_102' }, false);
  w2.append(m2);
  const d2a = new FakeInput({ name: 'doc_102', value: '12' }, true);
  revForm.append(w1, d1a, d1b, w2, d2a);
  revRoot.append(revForm);

  const fireRevChange = runScript(revRoot);
  expect(w1.hidden).toBe(false);
  expect(w2.hidden).toBe(false);
  expect(m1.checked).toBe(true);
  expect(m1.indeterminate).toBe(false);
  expect(m2.checked).toBe(true);
  expect(m2.indeterminate).toBe(false);

  // Untick m1 -> unticks only doc_101, leaves doc_102 checked
  m1.checked = false;
  fireRevChange(m1);
  expect(d1a.checked).toBe(false);
  expect(d1b.checked).toBe(false);
  expect(d2a.checked).toBe(true);
  expect(m2.checked).toBe(true);

  // Tick one doc_101 -> m1 indeterminate
  d1a.checked = true;
  fireRevChange(d1a);
  expect(m1.checked).toBe(false);
  expect(m1.indeterminate).toBe(true);
});
