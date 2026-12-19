// M37 web & CLI acceptance tests (Plans/mvp/TODO.md#M37).
// Tests only, no product changes, no live model calls (fake in-process enrich executor).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway } from './gateway';
import { WebUi } from './ui';
import { cliRequest, format } from '../cli/cli';
import { normIdeaName } from '../storage/ideas';
import { advance, runInline, runSettings, type ModelCall } from '../core/idea-run';
import type { IdeaRunStatus } from '../core/ideas-api';

const db = sharedStore();
afterAll(() => db.close());

const enc = (s: string) => new TextEncoder().encode(s);

interface FakeResponder {
  topics?: (text: string) => string;
  join?: (text: string) => string;
  check?: (text: string) => string;
  pairs?: (text: string) => string;
}

async function setup(responder: FakeResponder = {}) {
  const s = loadSettings({
    AGENT_BUS_NAME: '#memex@t',
    AGENT_BUS_CONFIG: JSON.stringify({
      owner: 'owner',
      idea_own_notes: ['note'],
      idea_run_max_docs: 100,
    }),
  });
  const store = await db.open();
  const bus: CoreBus = {
    async send() { return 'm-send'; },
    async call() { return { body: '{}', messageId: 'm-call' }; },
    async bigfileGet() { return new Uint8Array(); },
  };

  const core = await Core.open(s, bus, () => {}, store);
  const relay = (hash: string, surface: any, op: string, args: any) =>
    core.relay(JSON.stringify({ token_hash: hash, surface, op, args }));
  const ui = new WebUi(relay);
  const handle = gateway({ relay, allowedHosts: ['127.0.0.1'], ui: (req, url) => ui.handle(req, url) });

  const admin = (await core.access.issue('owner-web', 'admin', 'web')).token;
  const adminOtherSession = (await core.access.issue('owner-web-2', 'admin', 'web2')).token;
  const secondPerson = (await core.access.issue('kim-web', 'admin', 'kim')).token;
  await store.db.query(`update principals set user_name = 'kim' where name = 'kim-web'`);
  const client = (await core.access.issue('cli-user', 'client', 'cli', { seesPrivate: true })).token;
  const member = (await core.access.issue('member-user', 'client', 'member', { seesPrivate: false })).token;
  await store.db.query(`update principals set user_name = 'member' where name = 'member-user'`);
  const reader = (await core.access.issue('rss-user', 'reader', 'rss')).token;
  const capture = (await core.access.issue('cap-user', 'capture', 'cap')).token;

  const req = (path: string, init: RequestInit & { token?: string; cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', '127.0.0.1');
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    if (init.cookie) headers.set('cookie', init.cookie);
    return handle(new Request(`http://127.0.0.1${path}`, { ...init, headers }));
  };

  const login = async (token: string): Promise<string> => {
    const r = await req('/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
    expect(r.status).toBe(303);
    return r.headers.get('set-cookie')!.split(';')[0];
  };

  const csrfFrom = (html: string, action?: string): string => {
    if (action) {
      const escaped = action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`<form[^>]*action="${escaped}"[^>]*>[\\s\\S]*?name=(?:"_f"|_f)\\s+value="([0-9a-f]+)"`);
      const m = html.match(re);
      if (!m) throw new Error(`no CSRF token _f found for form action="${action}"`);
      return m[1];
    }
    const m = html.match(/name=(?:"_f"|_f)\s+value="([0-9a-f]+)"/);
    if (!m) throw new Error('no CSRF token _f found in HTML');
    return m[1];
  };

  const postForm = (path: string, cookie: string, fields: Record<string, string | string[]>) => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      if (Array.isArray(v)) for (const x of v) body.append(k, x);
      else body.set(k, v);
    }
    return req(path, {
      method: 'POST', cookie,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
  };

  let seq = 0;
  const addItem = async (
    body: string,
    opts: { title?: string; source?: string; kind?: 'note' | 'article'; owner?: string; externalModels?: boolean } = {},
  ): Promise<number> => {
    const key = `m37w-${++seq}`;
    const source = opts.source ?? 'note';
    const owner = opts.owner ?? 'owner';
    const stored = await core.store.items.store({
      kind: opts.kind ?? (source === 'note' ? 'note' : 'article'),
      source,
      sourceKey: key,
      contentHash: `m37wh-${key}`,
      title: opts.title ?? `Doc ${seq}`,
      body,
      owner,
      visibility: 'private',
      trust: 'trusted',
      original: { bytes: enc(body), truncated: false },
    });
    await core.store.db.query(`update items set route = 'content' where id = $1`, [stored.id]);
    return stored.id;
  };

  /** Insert a suggested IDEA proposal directly in DB (for fast, deterministic UI/scale tests). */
  const seedProposal = async (opts: {
    owner?: string;
    name: string;
    otherNames?: string[];
    meaning?: string;
    docs: { item: number; quote?: string | null }[];
    parentId?: number | null;
    why?: 'sources' | 'own-note';
  }): Promise<number> => {
    const owner = opts.owner ?? 'owner';
    const r = await core.store.db.query<{ id: number }>(
      `insert into ideas(owner, name, meaning, state, origin, made_by, parent, why)
       values($1, $2, $3, 'suggested', 'model', $1, $4, $5) returning id::int id`,
      [owner, opts.name, opts.meaning ?? null, opts.parentId ?? null, opts.why ?? 'sources'],
    );
    const id = r.rows[0].id;
    const names = [opts.name, ...(opts.otherNames ?? [])];
    for (let i = 0; i < names.length; i++) {
      await core.store.db.query(
        `insert into idea_names(idea_id, owner, name, norm, main, live) values($1, $2, $3, $4, $5, true)`,
        [id, owner, names[i], normIdeaName(names[i]), i === 0],
      );
    }
    for (const d of opts.docs) {
      await core.store.db.query(
        `insert into idea_items(idea_id, item_id, quote, state, origin, how) values($1, $2, $3, 'suggested', 'model', 'model')
         on conflict (idea_id, item_id) do nothing`,
        [id, d.item, d.quote ?? null],
      );
    }
    return id;
  };

  const fakeCall: ModelCall = async o => {
    const text = o.purpose === 'idea-topics'
      ? (responder.topics ? responder.topics(o.text) : '{"topics":[]}')
      : o.purpose === 'idea-join'
        ? (responder.join ? responder.join(o.text) : '{"topics":[]}')
        : o.purpose === 'idea-check'
          ? (responder.check ? responder.check(o.text) : '{"topics":[]}')
          : (responder.pairs ? responder.pairs(o.text) : '{"pairs":[]}');
    return {
      text,
      model: o.model,
      usage: [{ purpose: o.purpose, model: o.model, cost: 0.001, inputChars: o.text.length, cut: false, messageId: null } as any],
    };
  };

  const pump = async (maxSteps = 40) => {
    const deps = { store, call: fakeCall, settings: runSettings(s), limitUsd: () => 5 };
    for (let i = 0; i < maxSteps; i++) {
      const ran = await runInline(deps);
      const ph = await advance(deps);
      if (!ran && (ph === null || ph === 'done')) break;
    }
  };

  return {
    core, req, login, csrfFrom, postForm, addItem, seedProposal, pump,
    admin, adminOtherSession, secondPerson, client, member, reader, capture,
  };
}

/** Extract all hidden metadata fields from a /ideas/review HTML page so tests submit a realistic form. */
function parseReviewForm(html: string): {
  csrf: string;
  ids: number[];
  fields: Record<string, string | string[]>;
} {
  const mForm = html.match(/<form[^>]*action="\/ideas\/review"[^>]*>([\s\S]*?)<\/form>/);
  if (!mForm) throw new Error('no /ideas/review form found');
  const body = mForm[1];
  const csrfM = body.match(/name=(?:"_f"|_f)\s+value="([0-9a-f]+)"/);
  if (!csrfM) throw new Error('no _f token in /ideas/review form');
  const ids: number[] = [];
  const fields: Record<string, string | string[]> = { _f: csrfM[1] };
  const push = (k: string, v: string) => {
    const cur = fields[k];
    if (cur === undefined) fields[k] = v;
    else if (Array.isArray(cur)) cur.push(v);
    else fields[k] = [cur, v];
  };
  const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  for (const m of body.matchAll(/<input\b([^>]+)>/g)) {
    const attrs = m[1];
    const type = attrs.match(/type=(?:"([^"]+)"|([^\s>]+))/)?.[1] ?? attrs.match(/type=([^\s>]+)/)?.[1] ?? 'text';
    const name = attrs.match(/name=(?:"([^"]+)"|([^\s>]+))/)?.[1] ?? attrs.match(/name=([^\s>]+)/)?.[1];
    if (!name || name === '_f') continue;
    const val = decode(attrs.match(/value="([^"]*)"/)?.[1] ?? '');
    if (type === 'hidden') {
      if (name === 'proposal_id') ids.push(Number(val));
      push(name, val);
    } else if (type === 'radio' || type === 'checkbox') {
      if (/\bchecked\b/.test(attrs)) push(name, val);
    } else {
      push(name, val);
    }
  }
  for (const m of body.matchAll(/<textarea\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) {
    push(m[1], decode(m[2]));
  }
  for (const m of body.matchAll(/<select\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const sel = m[2].match(/<option\b[^>]*value="([^"]*)"[^>]*\bselected\b/);
    push(m[1], sel ? decode(sel[1]) : '');
  }
  return { csrf: csrfM[1], ids, fields };
}

// ---------------------------------------------------------------------------
// 1. CSRF on every M37 write + /ideas banner + settings menu & panel line
// ---------------------------------------------------------------------------

test('M37 web 1: CSRF _f required & single-use on every write, /ideas run banner, settings badge, and feed panel line', async () => {
  const h = await setup({
    topics: () => JSON.stringify({ topics: ['local first sync'] }),
    join: () => JSON.stringify({
      topics: [{ name: 'local first sync', meaning: 'Apps that work offline first.', aka: [] }],
    }),
    check: () => JSON.stringify({
      topics: [{ n: 0, quote: 'sync without servers' }],
    }),
    pairs: () => JSON.stringify({ pairs: [] }),
  });

  await h.addItem('We want local first sync so apps can sync without servers cleanly.', { title: 'Sync note 1', source: 'blog-a' });
  await h.addItem('Another article on local first sync so apps can sync without servers.', { title: 'Sync note 2', source: 'blog-b' });
  const cookie = await h.login(h.admin);

  // Every M37 POST without _f or with bogus _f is refused with 403
  for (const p of ['/ideas/suggest', '/ideas/suggest/go', '/ideas/suggest/stop', '/ideas/review']) {
    expect((await h.postForm(p, cookie, {})).status).toBe(403);
    expect((await h.postForm(p, cookie, { _f: 'deadbeef' })).status).toBe(403);
  }

  // GET /ideas has Suggest ideas button with valid _f; single-use check
  const ideasHtml1 = await (await h.req('/ideas', { cookie })).text();
  expect(ideasHtml1).toContain('Find new ideas');
  const tokSuggest = h.csrfFrom(ideasHtml1, '/ideas/suggest');

  const rSug = await h.postForm('/ideas/suggest', cookie, { _f: tokSuggest });
  expect(rSug.status).toBe(303);
  expect(rSug.headers.get('location')).toBe('/ideas');
  // Reusing the same _f token must fail 403
  expect((await h.postForm('/ideas/suggest', cookie, { _f: tokSuggest })).status).toBe(403);

  // Waiting banner shows Start and Cancel forms, both with _f
  const ideasHtml2 = await (await h.req('/ideas', { cookie })).text();
  expect(ideasHtml2).toContain('Suggest ideas:');
  expect(ideasHtml2).toContain('2 documents');
  const runId = Number(ideasHtml2.match(/action="\/ideas\/suggest\/go"[\s\S]*?name=run value="(\d+)"/)![1]);
  const tokGo = h.csrfFrom(ideasHtml2, '/ideas/suggest/go');
  const tokCancel = h.csrfFrom(ideasHtml2, '/ideas/suggest/stop');
  expect(tokGo).not.toBe(tokCancel);

  // Start the run
  const rGo = await h.postForm('/ideas/suggest/go', cookie, { _f: tokGo, run: String(runId) });
  expect(rGo.status).toBe(303);
  expect((await h.postForm('/ideas/suggest/go', cookie, { _f: tokGo, run: String(runId) })).status).toBe(403);

  // While confirmed/going, /ideas shows running banner with Refresh + Stop
  const ideasHtml3 = await (await h.req('/ideas', { cookie })).text();
  expect(ideasHtml3).toContain('Suggesting ideas');
  expect(ideasHtml3).toContain('action="/ideas/suggest/stop"');

  // Let the run finish
  await h.pump();

  // After completion: settings menu has Ideas badge (1), feed panel has Suggested ideas line (even with 0 final ideas), /ideas has Suggested ideas (1)
  const feedHtml = await (await h.req('/', { cookie })).text();
  expect(feedHtml).toContain('href="/ideas"');
  expect(feedHtml).toMatch(/href="\/ideas"[\s\S]*?>Ideas<[\s\S]*?>1</);
  expect(feedHtml).toContain('href="/ideas/review"');
  expect(feedHtml).toContain('Suggested ideas');

  const ideasHtml4 = await (await h.req('/ideas', { cookie })).text();
  expect(ideasHtml4).toContain('Waiting for you · 1');
  expect(ideasHtml4).toContain('mmx-edge-amber');

  // /ideas/review shows the proposal and accepts it; reusing its _f fails 403
  const revHtml = await (await h.req('/ideas/review', { cookie })).text();
  expect(revHtml).toContain('local first sync');
  const form = parseReviewForm(revHtml);
  expect(form.ids).toHaveLength(1);
  form.fields[`verdict_${form.ids[0]}`] = 'accept';
  const rSave = await h.postForm('/ideas/review', cookie, form.fields);
  expect(rSave.status).toBe(303);
  expect((await h.postForm('/ideas/review', cookie, form.fields)).status).toBe(403);

  // Now 0 proposals remain: badge & panel Suggested ideas line disappear
  const feedAfter = await (await h.req('/', { cookie })).text();
  expect(feedAfter).not.toContain('href="/ideas/review"');
});

// ---------------------------------------------------------------------------
// 2. Zero trace for member, client, reader, capture, and second person (incl. going run)
// ---------------------------------------------------------------------------

test('M37 web 2: no trace for member, client, reader, capture, or second person (including a going run)', async () => {
  const h = await setup({
    // Do not auto-finish: we want the run to stay in 'confirmed' (going) state while others probe
    topics: () => JSON.stringify({ topics: [] }),
  });

  const d1 = await h.addItem('Secret architecture note about distributed storage.', { title: 'Secret Arch' });
  await h.seedProposal({
    owner: 'owner',
    name: 'quantum consensus',
    meaning: 'Owner private proposed idea.',
    docs: [{ item: d1, quote: 'distributed storage' }],
  });

  // Owner starts a run and confirms it (so it is actively going!)
  const ownerCookie = await h.login(h.admin);
  const h1 = await (await h.req('/ideas', { cookie: ownerCookie })).text();
  await h.postForm('/ideas/suggest', ownerCookie, { _f: h.csrfFrom(h1, '/ideas/suggest') });
  const h2 = await (await h.req('/ideas', { cookie: ownerCookie })).text();
  const runId = Number(h2.match(/action="\/ideas\/suggest\/go"[\s\S]*?name=run value="(\d+)"/)![1]);
  await h.postForm('/ideas/suggest/go', ownerCookie, { _f: h.csrfFrom(h2, '/ideas/suggest/go'), run: String(runId) });

  // Non-person web roles: client and member — zero trace on / and 403 on all M37 routes
  for (const [label, tok] of [
    ['client', h.client],
    ['member', h.member],
  ] as const) {
    const c = await h.login(tok);
    const home = await (await h.req('/', { cookie: c })).text();
    expect(home, `${label} must not see /ideas/review`).not.toContain('/ideas/review');
    expect(home, `${label} must not see Suggested ideas`).not.toContain('Suggested ideas');
    expect(home, `${label} must not see Ideas in settings`).not.toContain('href="/ideas"');
    expect(home, `${label} must not see proposal name`).not.toContain('quantum consensus');

    expect((await h.req('/ideas', { cookie: c })).status, `${label} GET /ideas`).toBe(403);
    expect((await h.req('/ideas/review', { cookie: c })).status, `${label} GET /ideas/review`).toBe(403);

    const anyCsrf = h.csrfFrom(home);
    expect((await h.postForm('/ideas/suggest', c, { _f: anyCsrf })).status, `${label} POST suggest`).toBe(403);
    const home2 = await (await h.req('/', { cookie: c })).text();
    expect((await h.postForm('/ideas/suggest/go', c, { _f: h.csrfFrom(home2), run: String(runId) })).status, `${label} POST go`).toBe(403);
    const home3 = await (await h.req('/', { cookie: c })).text();
    expect((await h.postForm('/ideas/suggest/stop', c, { _f: h.csrfFrom(home3), run: String(runId) })).status, `${label} POST stop`).toBe(403);
    const home4 = await (await h.req('/', { cookie: c })).text();
    expect((await h.postForm('/ideas/review', c, { _f: h.csrfFrom(home4), proposal_id: '1', verdict_1: 'reject' })).status, `${label} POST review`).toBe(403);
    const home5 = await (await h.req('/', { cookie: c })).text();
    expect((await h.postForm('/ideas/review', c, { _f: h.csrfFrom(home5) })).status, `${label} empty POST review`).toBe(403);
  }

  // Non-web roles (reader, capture): cannot log in (403) and denied on /api/idea M37 ops
  for (const [label, tok] of [['reader', h.reader], ['capture', h.capture]] as const) {
    const lr = await h.req('/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tok }),
    });
    expect(lr.status, `${label} web login`).toBe(403);
    for (const action of ['suggest', 'suggest-status', 'proposals'] as const) {
      const ar = await h.req('/api/idea', { method: 'POST', token: tok, body: JSON.stringify({ action }) });
      expect((await ar.json() as any).ok, `${label} api ${action}`).toBe(false);
    }
  }

  // Second person (kim, role=admin, owner='kim'):
  // - NO trace of owner's proposals or owner's going run on /, /ideas, or /ideas/review!
  const kimCookie = await h.login(h.secondPerson);
  const kimHome = await (await h.req('/', { cookie: kimCookie })).text();
  expect(kimHome).not.toContain('/ideas/review');
  expect(kimHome).not.toContain('Suggested ideas');
  expect(kimHome).not.toContain('quantum consensus');
  // Settings menu has Ideas link for kim (a person), but NO proposal badge
  expect(kimHome).toContain('href="/ideas"');
  expect(kimHome).not.toMatch(/href="\/ideas"[\s\S]{0,120}bg-primary-lt/);

  const kimIdeas = await (await h.req('/ideas', { cookie: kimCookie })).text();
  expect(kimIdeas).not.toContain('Suggesting ideas');
  expect(kimIdeas).not.toContain('Another idea suggestion run');
  expect(kimIdeas).not.toContain('Suggested ideas');
  expect(kimIdeas).not.toContain('quantum consensus');
  expect(kimIdeas).not.toContain(`value="${runId}"`);

  const kimReview = await (await h.req('/ideas/review', { cookie: kimCookie })).text();
  expect(kimReview).toContain('No suggested ideas waiting for review');
  expect(kimReview).not.toContain('quantum consensus');

  // Kim cannot stop or start owner's run
  await h.postForm('/ideas/suggest/stop', kimCookie, { _f: h.csrfFrom(kimIdeas, '/ideas/suggest'), run: String(runId) });
  const ownerIdeasStillGoing = await (await h.req('/ideas', { cookie: ownerCookie })).text();
  expect(ownerIdeasStillGoing).toContain('Suggesting ideas');

  // If kim explicitly clicks "Suggest ideas", kim gets only generic busy message (no numbers, no run id, no owner name)
  const kimIdeas2 = await (await h.req('/ideas', { cookie: kimCookie })).text();
  const rKimSug = await h.postForm('/ideas/suggest', kimCookie, { _f: h.csrfFrom(kimIdeas2, '/ideas/suggest') });
  expect(rKimSug.status).toBe(303);
  const kimIdeasAfter = await (await h.req('/ideas', { cookie: kimCookie })).text();
  expect(kimIdeasAfter).toContain('Another idea suggestion run is currently in progress');
  expect(kimIdeasAfter).not.toContain(`#${runId}`);
  expect(kimIdeasAfter).not.toContain('owner');
});

// ---------------------------------------------------------------------------
// 3. HTML escaping in names, sentences (meanings), quotes, and titles
// ---------------------------------------------------------------------------

test('M37 web 3: HTML in names, sentences, quotes, titles, and aliases is escaped on /ideas/review, /ideas, and /', async () => {
  const h = await setup();
  const xssTitle = '</a><script>alert("title")</script>';
  const xssQuote = '</blockquote><img src=x onerror=alert("quote")>';
  const xssName = '<script>alert("name")</script> x';
  const xssAlias = '<svg onload=alert("alias")> y';
  const xssMeaning = '</textarea><script>alert("meaning")</script> & "ok"';
  const xssExisting = '</option><script>alert("exist")</script> z';

  const d1 = await h.addItem(`Body containing ${xssQuote} verbatim for quote match.`, { title: xssTitle });
  // Create an existing final idea with HTML chars (for join/parent select options)
  const rExist = await h.req('/api/idea', {
    method: 'POST', token: h.admin,
    body: JSON.stringify({ action: 'create', name: xssExisting, item: d1 }),
  });
  expect((await rExist.json() as any).ok).toBe(true);

  const pid = await h.seedProposal({
    name: xssName,
    otherNames: [xssAlias],
    meaning: xssMeaning,
    docs: [{ item: d1, quote: xssQuote }],
  });

  const cookie = await h.login(h.admin);
  const revHtml = await (await h.req('/ideas/review', { cookie })).text();

  // Raw dangerous tags/breakouts must NEVER appear unescaped
  for (const bad of [
    '<script>alert(',
    '<img src=x onerror=',
    '<svg onload=',
    '</textarea><script>',
    '</option><script>',
    '</blockquote><img',
    '</a><script>',
  ]) {
    expect(revHtml).not.toContain(bad);
  }
  // Escaped versions MUST appear
  expect(revHtml).toContain('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;');
  expect(revHtml).toContain('&lt;/textarea&gt;&lt;script&gt;alert(&quot;meaning&quot;)&lt;/script&gt;');
  expect(revHtml).toContain('&lt;/blockquote&gt;&lt;img src=x onerror=alert(&quot;quote&quot;)&gt;');
  expect(revHtml).toContain('&lt;/a&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;');
  expect(revHtml).toContain('&lt;svg onload=alert(&quot;alias&quot;)&gt;');
  expect(revHtml).toContain('&lt;/option&gt;&lt;script&gt;alert(&quot;exist&quot;)&lt;/script&gt;');

  // Accept it and verify /ideas directory and / feed panel also escape it cleanly
  const form = parseReviewForm(revHtml);
  form.fields[`verdict_${pid}`] = 'accept';
  expect((await h.postForm('/ideas/review', cookie, form.fields)).status).toBe(303);

  const ideasHtml = await (await h.req('/ideas', { cookie })).text();
  expect(ideasHtml).not.toContain('<script>alert(');
  expect(ideasHtml).toContain('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;');

  const feedHtml = await (await h.req('/', { cookie })).text();
  expect(feedHtml).not.toContain('<script>alert(');
});

// ---------------------------------------------------------------------------
// 4. Draft edits kept on "Later" and after a refusal, isolated per session
// ---------------------------------------------------------------------------

test('M37 web 4: edits kept after refusal and on Later, and never shown to another session', async () => {
  const h = await setup();
  const d1 = await h.addItem('Doc one about caching layers.');
  const d2 = await h.addItem('Doc two about query planners.');
  const p1 = await h.seedProposal({ name: 'caching layers', meaning: 'Orig 1', docs: [{ item: d1 }] });
  const p2 = await h.seedProposal({ name: 'query planners', meaning: 'Orig 2', docs: [{ item: d2 }] });

  const cookieA = await h.login(h.admin);
  const cookieB = await h.login(h.adminOtherSession);

  // 4a. Refusal (accept p1 with 0 documents checked): draft preserved for Session A, NOT for Session B
  const rev1 = await (await h.req('/ideas/review', { cookie: cookieA })).text();
  const f1 = parseReviewForm(rev1);
  f1.fields[`verdict_${p1}`] = 'accept';
  f1.fields[`name_${p1}`] = 'edited cache name';
  f1.fields[`meaning_${p1}`] = 'Edited meaning one';
  delete f1.fields[`doc_${p1}`]; // uncheck all docs -> triggers refusal
  f1.fields[`verdict_${p2}`] = 'later';
  f1.fields[`name_${p2}`] = 'edited planner name';
  f1.fields[`meaning_${p2}`] = 'Edited meaning two';

  const rRefuse = await h.postForm('/ideas/review', cookieA, f1.fields);
  expect(rRefuse.status).toBe(303);

  // Session B loads /ideas/review BEFORE Session A reloads: must see clean DB values only!
  const revB = await (await h.req('/ideas/review', { cookie: cookieB })).text();
  expect(revB).not.toContain('edited cache name');
  expect(revB).not.toContain('edited planner name');
  expect(revB).not.toContain('Edited meaning one');
  expect(revB).not.toContain('Select at least one document');
  expect(revB).toContain('caching layers');
  expect(revB).toContain('query planners');

  // Session A reloads: sees error AND both edited drafts
  const revA = await (await h.req('/ideas/review', { cookie: cookieA })).text();
  expect(revA).toContain('Select at least one document');
  expect(revA).toContain('edited cache name');
  expect(revA).toContain('Edited meaning one');
  expect(revA).toContain('edited planner name');
  expect(revA).toContain('Edited meaning two');

  // 4b. Partial save: accept p1, keep p2 at Later with edits -> p2 edits preserved for Session A, not Session B
  const f2 = parseReviewForm(revA);
  f2.fields[`verdict_${p1}`] = 'accept';
  f2.fields[`doc_${p1}`] = String(d1);
  f2.fields[`verdict_${p2}`] = 'later';
  f2.fields[`name_${p2}`] = 'later kept name';
  f2.fields[`meaning_${p2}`] = 'Later kept meaning';
  expect((await h.postForm('/ideas/review', cookieA, f2.fields)).status).toBe(303);

  const revB2 = await (await h.req('/ideas/review', { cookie: cookieB })).text();
  expect(revB2).not.toContain('later kept name');
  expect(revB2).toContain('query planners');

  const revA2 = await (await h.req('/ideas/review', { cookie: cookieA })).text();
  expect(revA2).toContain('later kept name');
  expect(revA2).toContain('Later kept meaning');

  // 4c. All rows left at "Later" with edits: edits MUST be preserved when clicking Save
  const f3 = parseReviewForm(revA2);
  f3.fields[`verdict_${p2}`] = 'later';
  f3.fields[`name_${p2}`] = 'all later edited name';
  f3.fields[`meaning_${p2}`] = 'All later edited meaning';
  expect((await h.postForm('/ideas/review', cookieA, f3.fields)).status).toBe(303);
  const revA3 = await (await h.req('/ideas/review', { cookie: cookieA })).text();
  expect(revA3).toContain('all later edited name');
  expect(revA3).toContain('All later edited meaning');
});

// ---------------------------------------------------------------------------
// 5. 46 suggestions and >100 (105) suggestions: reachability & cross-limit parent/child
// ---------------------------------------------------------------------------

test('M37 web 5a: 46 suggestions load on one page and save in a single batch', async () => {
  const h = await setup();
  const d1 = await h.addItem('Document for 46 suggestions test.');
  const ids: number[] = [];
  for (let i = 1; i <= 46; i++) {
    ids.push(await h.seedProposal({ name: `batch idea ${i}`, meaning: `Meaning ${i}`, docs: [{ item: d1 }] }));
  }
  const cookie = await h.login(h.admin);
  const rev = await (await h.req('/ideas/review', { cookie })).text();
  expect(rev).toContain('Suggested ideas (46)');
  const form = parseReviewForm(rev);
  expect(form.ids).toHaveLength(46);

  // Decide 20 accept, 20 reject, 6 later in one Save
  for (let i = 0; i < 20; i++) form.fields[`verdict_${form.ids[i]}`] = 'accept';
  for (let i = 20; i < 40; i++) form.fields[`verdict_${form.ids[i]}`] = 'reject';
  for (let i = 40; i < 46; i++) form.fields[`verdict_${form.ids[i]}`] = 'later';

  const rSave = await h.postForm('/ideas/review', cookie, form.fields);
  expect(rSave.status).toBe(303);

  const after = await (await h.req('/ideas/review', { cookie })).text();
  expect(after).toContain('20 accepted');
  expect(after).toContain('20 rejected');
  expect(after).toContain('Suggested ideas (6)');
  expect(parseReviewForm(after).ids).toHaveLength(6);
});

test('M37 web 5b: >200 suggestions (205) — ?page=2 reachability and child keeping parent across the 200 boundary', async () => {
  const h = await setup();
  const d1 = await h.addItem('Doc A for scale test.');
  const d2 = await h.addItem('Doc B for scale test.');

  // 199 top-level proposals with 2 docs each -> occupy positions 1..199 (ordered by doc count desc, id asc)
  for (let i = 1; i <= 199; i++) {
    await h.seedProposal({ name: `top batch ${i}`, docs: [{ item: d1 }, { item: d2 }] });
  }
  // Parent at position 200 (1 doc), its child at position 201 (1 doc), plus 4 more (total 205)
  const parent200 = await h.seedProposal({ name: 'boundary parent', docs: [{ item: d1 }] });
  const child201 = await h.seedProposal({ name: 'boundary child', parentId: parent200, docs: [{ item: d1 }] });
  for (let i = 1; i <= 4; i++) {
    await h.seedProposal({ name: `tail idea ${i}`, docs: [{ item: d1 }] });
  }

  const cookie = await h.login(h.admin);
  const rev1 = await (await h.req('/ideas/review', { cookie })).text();
  expect(rev1).toContain('Suggested ideas (205)');
  expect(rev1).toContain('page=2');
  const f1 = parseReviewForm(rev1);
  expect(f1.ids).toHaveLength(200);
  expect(f1.ids[199]).toBe(parent200);
  expect(f1.ids).not.toContain(child201);

  // Page 2 is reachable directly via ?page=2 without deciding any of the first 200
  const revPage2 = await (await h.req('/ideas/review?page=2', { cookie })).text();
  const fPage2 = parseReviewForm(revPage2);
  expect(fPage2.ids).toHaveLength(5);
  expect(fPage2.ids).toContain(child201);

  // Accept parent200 on page 1 -> reload page 1 -> child201 shifts into view and keeps parent200 (now final)
  f1.fields[`verdict_${parent200}`] = 'accept';
  expect((await h.postForm('/ideas/review', cookie, f1.fields)).status).toBe(303);

  const rev2 = await (await h.req('/ideas/review', { cookie })).text();
  const f2 = parseReviewForm(rev2);
  expect(f2.ids).toContain(child201);
  expect(rev2).toContain('in boundary parent');
  expect(f2.fields[`parent_${child201}`]).toBe(String(parent200));

  // Accept child201 and verify it stays nested under parent200
  f2.fields[`verdict_${child201}`] = 'accept';
  expect((await h.postForm('/ideas/review', cookie, f2.fields)).status).toBe(303);
  const detail = await (await h.req('/api/idea', {
    method: 'POST', token: h.admin, body: JSON.stringify({ action: 'get', id: child201 }),
  })).json() as any;
  expect(detail.ok).toBe(true);
  expect(detail.data.idea.parent?.id).toBe(parent200);
});

// ---------------------------------------------------------------------------
// 6. Stale /ideas/review page where somebody already decided some of the IDEAs
// ---------------------------------------------------------------------------

test('M37 web 6: save from an old page after another session already decided a proposal or its suggested parent', async () => {
  const h = await setup();
  const d1 = await h.addItem('Doc for stale page test.');
  const p1 = await h.seedProposal({ name: 'stale first', docs: [{ item: d1 }] });
  const p2 = await h.seedProposal({ name: 'stale second', docs: [{ item: d1 }] });
  const pParent = await h.seedProposal({ name: 'stale parent', docs: [{ item: d1 }] });
  const pChild = await h.seedProposal({ name: 'stale child', parentId: pParent, docs: [{ item: d1 }] });

  const cookieA = await h.login(h.admin);
  const oldRev = await (await h.req('/ideas/review', { cookie: cookieA })).text();

  // Another session (via API/CLI) already accepts p1 and pParent
  const rDec = await h.req('/api/idea', {
    method: 'POST', token: h.adminOtherSession,
    body: JSON.stringify({
      action: 'decide',
      ideas: [
        { id: p1, verdict: 'accept', accept_items: [d1], reject_items: [] },
        { id: pParent, verdict: 'accept', accept_items: [d1], reject_items: [] },
      ],
    }),
  });
  expect((await rDec.json() as any).ok).toBe(true);

  // 6a. Submitting the old page deciding BOTH already-decided p1 and undecided p2 -> all-or-nothing refusal, p2 keeps draft
  const f1 = parseReviewForm(oldRev);
  f1.fields[`verdict_${p1}`] = 'accept';
  f1.fields[`verdict_${p2}`] = 'accept';
  f1.fields[`name_${p2}`] = 'stale second renamed';
  const rStale = await h.postForm('/ideas/review', cookieA, f1.fields);
  expect(rStale.status).toBe(303);

  const afterStale = await (await h.req('/ideas/review', { cookie: cookieA })).text();
  expect(afterStale).toContain('not a waiting suggestion');
  expect(afterStale).toContain('stale second renamed'); // draft preserved for remaining row
  expect(parseReviewForm(afterStale).ids).not.toContain(p1);
  expect(parseReviewForm(afterStale).ids).toContain(p2);

  // 6b. Submitting the old page leaving already-accepted pParent at Later and accepting pChild:
  // pParent is ALREADY final, so pChild should NOT be silently detached from pParent!
  const cookieA2 = await h.login(h.admin);
  const oldRevForChild = oldRev; // has orig_parent_<pChild> = suggested:<pParent>
  const freshCsrf = h.csrfFrom(await (await h.req('/ideas/review', { cookie: cookieA2 })).text(), '/ideas/review');
  const fChild = parseReviewForm(oldRevForChild);
  fChild.fields._f = freshCsrf;
  fChild.fields[`verdict_${p1}`] = 'later';
  fChild.fields[`verdict_${p2}`] = 'later';
  fChild.fields[`verdict_${pParent}`] = 'later';
  fChild.fields[`verdict_${pChild}`] = 'accept';
  expect((await h.postForm('/ideas/review', cookieA2, fChild.fields)).status).toBe(303);

  const childRes = await (await h.req('/api/idea', {
    method: 'POST', token: h.admin, body: JSON.stringify({ action: 'get', id: pChild }),
  })).json() as any;
  expect(childRes.ok).toBe(true);
  expect(childRes.data.idea.parent?.id).toBe(pParent);
});

// ---------------------------------------------------------------------------
// 7. CLI: mmx ideas suggest [go <run> | status [<run>] | stop <run>]
// ---------------------------------------------------------------------------

test('M37 CLI: mmx ideas suggest parsing, validation, formatting, and end-to-end run lifecycle', async () => {
  // Parsing
  expect(cliRequest(['ideas', 'suggest']).cmd).toEqual({ op: 'idea', args: { action: 'suggest' } });
  expect(cliRequest(['ideas', 'suggest', 'go', '7']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-go', run: 7 } });
  expect(cliRequest(['ideas', 'suggest', 'status']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-status' } });
  expect(cliRequest(['ideas', 'suggest', 'status', '7']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-status', run: 7 } });
  expect(cliRequest(['ideas', 'suggest', 'stop', '7']).cmd).toEqual({ op: 'idea', args: { action: 'suggest-stop', run: 7 } });

  // Bad args rejected
  for (const bad of [
    ['ideas', 'suggest', 'go'],
    ['ideas', 'suggest', 'go', '0'],
    ['ideas', 'suggest', 'go', 'abc'],
    ['ideas', 'suggest', 'stop'],
    ['ideas', 'suggest', 'stop', '-1'],
    ['ideas', 'suggest', 'status', '0'],
    ['ideas', 'suggest', 'status', '1', '2'],
    ['ideas', 'suggest', 'bogus'],
  ]) {
    expect(() => cliRequest(bad), bad.join(' ')).toThrow();
  }

  const h = await setup({
    topics: () => JSON.stringify({ topics: ['cli smoke idea'] }),
    join: () => JSON.stringify({
      topics: [{ name: 'cli smoke idea', meaning: 'Verified via CLI.', aka: [] }],
    }),
    check: () => JSON.stringify({
      topics: [{ n: 0, quote: 'cli smoke test' }],
    }),
    pairs: () => JSON.stringify({ pairs: [] }),
  });

  const runCli = async (argv: string[], token = h.admin) => {
    const { cmd } = cliRequest(argv);
    const r = await h.req(`/api/${cmd.op}`, { method: 'POST', token, body: JSON.stringify(cmd.args) });
    const j: any = await r.json();
    return { status: r.status, j, text: j.ok ? format(cmd.op, j.data) : '' };
  };

  // Empty -> nothing
  const emptyRes = await runCli(['ideas', 'suggest']);
  expect(emptyRes.j.ok).toBe(true);
  expect(emptyRes.text).toContain('no eligible documents');

  // Add 2 docs from 2 sources -> waiting
  await h.addItem('A note for the cli smoke test of ideas suggest.', { source: 'cli-a' });
  await h.addItem('Second note for the cli smoke test of ideas suggest.', { source: 'cli-b' });
  const waitRes = await runCli(['ideas', 'suggest']);
  expect(waitRes.j.ok).toBe(true);
  const runId = (waitRes.j.data as IdeaRunStatus).run!;
  expect(waitRes.text).toContain(`run #${runId}`);
  expect(waitRes.text).toContain(`mmx ideas suggest go ${runId}`);

  // Start -> confirmed
  const goRes = await runCli(['ideas', 'suggest', 'go', String(runId)]);
  expect(goRes.j.ok).toBe(true);
  expect(goRes.text).toContain('running');

  // Status (with and without run id)
  const st1 = await runCli(['ideas', 'suggest', 'status']);
  const st2 = await runCli(['ideas', 'suggest', 'status', String(runId)]);
  expect(st1.j.ok).toBe(true);
  expect(st2.j.ok).toBe(true);
  expect(st1.text).toContain(`run #${runId}`);

  // Client is denied, second person sees busy on suggest and not-found on status/stop
  expect((await runCli(['ideas', 'suggest'], h.client)).j.ok).toBe(false);
  const kimBusy = await runCli(['ideas', 'suggest'], h.secondPerson);
  expect(kimBusy.j.ok).toBe(true);
  expect(kimBusy.j.data.state).toBe('busy');
  expect(kimBusy.text).toContain('another person');
  expect((await runCli(['ideas', 'suggest', 'status', String(runId)], h.secondPerson)).j.error).toBe('not-found');
  expect((await runCli(['ideas', 'suggest', 'stop', String(runId)], h.secondPerson)).j.error).toBe('not-found');

  // Finish the run -> status shows done
  await h.pump();
  const doneSt = await runCli(['ideas', 'suggest', 'status', String(runId)]);
  expect(doneSt.j.ok).toBe(true);
  expect(doneSt.text).toContain('done');
  expect(doneSt.text).toContain('1 suggested idea');
});
