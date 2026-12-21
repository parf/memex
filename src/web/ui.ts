// The web surface (Web.md): seven server-made screens (Feed, Search, Item, Add, To confirm, Sources,
// Status) plus Sign in, styled with Tabler (@tabler/core, MIT, D50). No inline script, no remote
// content: item text is shown as inert text. A session starts from a token; every write carries a
// one-time form token (H33). Everything goes through the API relay.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { resolve } from 'node:path';
import type { ApiResult } from '../api/api.js';
import { sha256 } from '../access/access.js';
import { DEFAULT_LABELS, ESTIMATE_USD } from '../models/instructions.js';
import { bodySnippet } from '../models/guard.js';
import { ITEM_KINDS, ROUTES } from '../core/model.js';
import { DEFAULT_WEB_SCOPE, TIME_SCOPES, parseScope, scopeInfo, type TimeScope } from '../core/scope.js';
import { displaySourceTitle } from '../core/sources.js';
import { normTag, normTags } from '../core/tags.js';
import { safeHttpUrl, shortUrl } from '../core/url.js';
import { isShortRequest } from '../research/marker.js';
import { assetUrl, serveAsset } from './assets.js';
import type { Relay } from './gateway.js';
import { renderMarkdown, shouldRenderMarkdown, safeHref } from './markdown.js';
import { esc } from './rss.js';
import { LocalNames } from '../bus/names.js';
import { icon } from './icons.js';
import { stoppedEarly } from '../research/rules.js';
import { listOf, CAT_UNSCORED, type CatEntry } from '../core/catlist.js';
import { ideaChips, addIdeaControl, ideasDirectoryView, ideaDetailView, ideaSuggestionsCard, ideaReviewView, type AddIdeaDraft, type IdeaReviewDraft, type IdeaReviewRowDraft } from './ideas.js';
import { formatHiddenLine, type HiddenCounts } from '../search/search.js';
import { researchSubject } from '../research/marker.js';
import { itemMoreMenu, improveRow, ADD_TOC_HOW, rewriteHint, rewriteFormCard, rewritePendingBanner, rewriteBanners, languagesCard, rewriteMetaOf, replacedByRewriteId } from './rewrite.js';
import type { RewriteEstimate } from '../core/rewrite.js';
import { isLength } from '../core/rewrite-rules.js';
import type { IdeaBrief, IdeaDecision, IdeaOps, IdeaPeriod, IdeaRunBusy, IdeaRunStatus } from '../core/ideas-api.js';
import { runCost, upTo } from '../core/recategorize.js';
import { userBlock, settingsNavFor, meView, usersView, issuedView, auditView, statusView, limitView, groupsView, shareCard, formatParkedJob, type Who, type ThemePref } from './admin.js';
import { estimateNeedsDecision } from '../core/estimates.js';
import { recatActionsCard, recatProgressCard, proposalsView, type RecatStatus, type SuggestSummary, type ProposalsData, type ApplyResult } from './categories.js';
import { tagsView } from './tags.js';

import { Sessions, SESSION_DAYS } from './sessions.js';

type Notice =
  | { kind: 'archived'; id: number; title: string }
  | { kind: 'unarchived'; id: number; title: string }
  | { kind: 'deleted'; title: string }
  | { kind: 'info'; text: string }
  | { kind: 'info-html'; html: string }
  | { kind: 'error-html'; html: string };

const CSP = "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const WEBMCP_OPS = new Set(['search', 'get', 'add', 'link', 'research', 'rewrite', 'ask', 'chatitem']);
const WEBMCP_PAID = new Set(['research', 'rewrite', 'ask', 'chatitem']);
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
function webmcpArgs(op: string, raw: Record<string, unknown>): Record<string, unknown> {
  switch (op) {
    case 'search': return { q: String(raw.q ?? raw.query ?? ''), limit: Math.min(Math.max(1, Number(raw.limit) || 5), 20) };
    case 'get': return { id: Number(raw.id) };
    case 'add': return { text: String(raw.text ?? ''), ...(raw.title ? { title: String(raw.title) } : {}), research: false, deep: false };
    case 'link': return { url: String(raw.url ?? ''), research: false, deep: false, ...(raw.note ? { note: String(raw.note) } : {}) };
    case 'research': return { id: Number(raw.id), deep: !!raw.deep };
    case 'rewrite': return { id: Number(raw.id) };
    case 'ask': return { question: String(raw.question ?? '') };
    case 'chatitem': { const a: Record<string, unknown> = { id: Number(raw.id) }; if (raw.text) a.text = String(raw.text); if (raw.action) a.action = String(raw.action); return a; }
    default: return {};
  }
}
function webmcpPick(d: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (d[k] !== undefined) out[k] = d[k];
  return out;
}
function webmcpOutput(op: string, data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  if (Array.isArray(data)) {
    const keys = ['id', 'title', 'snippet', 'url', 'kind', 'category', 'score'];
    return data.map(h => webmcpPick(h as Record<string, unknown>, keys));
  }
  const d = data as Record<string, unknown>;
  switch (op) {
    case 'get': return webmcpPick(d, ['id', 'title', 'body', 'url', 'kind', 'category', 'source', 'source_title', 'created_at', 'references']);
    case 'add': case 'link': return webmcpPick(d, ['id', 'title', 'status']);
    case 'rewrite': return webmcpPick(d, ['id', 'rewrite_id', 'state', 'job']);
    case 'research': return webmcpPick(d, ['id', 'status', 'job']);
    case 'ask': return webmcpPick(d, ['answer', 'sources', 'cost_usd']);
    case 'chatitem': return webmcpPick(d, ['turn', 'user_turn', 'refused']);
    default: return d;
  }
}
const WEBMCP_PENDING_TTL_MS = 5 * 60_000;
const WEBMCP_RESULT_TTL_MS = 10 * 60_000;
interface WebmcpPending {
  id: string;
  sid: string;
  op: 'research' | 'rewrite' | 'ask';
  token: string;
  formToken: string;
  summary: string;
  estimate: string;
  createdAt: number;
  expiresAt: number;
  state: 'waiting' | 'confirmed' | 'cancelled' | 'expired';
  inFlight?: boolean;
  result?: unknown;
  error?: { error: string; message: string };
}
function webmcpPendingItemHtml(p: WebmcpPending, back: string): string {
  return `<div class="mmx-webmcp-item" data-webmcp-pending="${esc(p.id)}">` +
    `<div class="mmx-webmcp-meta">` +
      `<span class="badge bg-primary-lt text-primary text-uppercase">${esc(p.op)}</span>` +
      `<span class="fw-medium">${esc(p.summary)}</span>` +
      `<span class="text-secondary small">${esc(p.estimate)}</span>` +
    `</div>` +
    `<form method="post" action="/webmcp/confirm" class="mmx-webmcp-actions">` +
      hidden(p.formToken) +
      `<input type="hidden" name="pending" value="${esc(p.id)}">` +
      `<input type="hidden" name="back" value="${esc(back)}">` +
      `<button type="submit" name="action" value="confirm" class="btn btn-sm btn-primary">Confirm</button>` +
      `<button type="submit" name="action" value="cancel" class="btn btn-sm btn-outline-secondary">Cancel</button>` +
    `</form>` +
  `</div>`;
}
function webmcpBarHtml(items: WebmcpPending[], back: string): string {
  return `<div id="mmx-webmcp-bar" class="mmx-webmcp-bar" data-back="${esc(back)}" aria-live="polite">${items.map(p => webmcpPendingItemHtml(p, back)).join('')}</div>`;
}

const NAV_ITEMS: { href: string; label: string }[] = [
  { href: '/', label: 'Feed' },
];
const ADMIN_IDEAS_NAV = { href: '/ideas', label: 'Ideas' };
const ADMIN_NAV = [
  { href: '/confirm', label: 'To confirm' },
];

/** Classify a /add submission into an API call (link vs add, research true vs false). */
export function classifyAddInput(
  rawText: string,
  action: 'add' | 'research' = 'add',
  optionalNote?: string,
): { op: 'link'; url: string; research: boolean; note?: string } | { op: 'add'; text: string; research: boolean; note?: string } {
  const text = rawText.trim();
  const urlMatch = text.match(/<?(https?:\/\/[^\s<>]+)>?/i);
  const url = urlMatch ? urlMatch[1].replace(/[.,;)]+$/, '') : null;
  const rest = url && urlMatch ? `${text.slice(0, urlMatch.index!)}${text.slice(urlMatch.index! + urlMatch[0].length)}`.replace(/\s+/g, ' ').trim() : text;
  const combineNote = (extra: string) => [extra, optionalNote?.trim()].filter(Boolean).join('\n\n') || undefined;

  if (action === 'research') {
    if (url) return { op: 'link', url, research: true, ...(combineNote(rest) ? { note: combineNote(rest) } : {}) };
    return { op: 'add', text, research: true, ...(optionalNote?.trim() ? { note: optionalNote.trim() } : {}) };
  }
  // action === 'add': research automatically for URL, short text (marker.ts), or URL + short text; store only for longer text
  if (url && (!rest || isShortRequest(rest))) {
    return { op: 'link', url, research: true, ...(combineNote(rest) ? { note: combineNote(rest) } : {}) };
  }
  if (!url && isShortRequest(text)) {
    return { op: 'add', text, research: true, ...(optionalNote?.trim() ? { note: optionalNote.trim() } : {}) };
  }
  return { op: 'add', text, research: false, ...(optionalNote?.trim() ? { note: optionalNote.trim() } : {}) };
}

declare const __MEMEX_VERSION__: string | undefined;
declare const __MEMEX_GIT_SHA__: string | undefined;
declare const __MEMEX_DOCS_URL__: string | undefined;

let cachedPkg: { version?: string; homepage?: string; repository?: string | { url?: string } } | null | undefined;
function readPkgMeta() {
  if (cachedPkg !== undefined) return cachedPkg;
  try {
    cachedPkg = JSON.parse(readFileSync(resolve(import.meta.dir, '../../package.json'), 'utf8'));
  } catch {
    cachedPkg = null;
  }
  return cachedPkg;
}

function fallbackPkgVersion(): string {
  const v = readPkgMeta()?.version;
  return typeof v === 'string' && v ? v : '0.1.0';
}

export function docsUrlFromRepo(raw: string): string | null {
  const clean = raw.trim().replace(/\.git$/, '').replace(/#.*$/, '').replace(/\/+$/, '');
  if (!clean) return null;
  return safeHttpUrl(`${clean}/blob/main/docs/README.md`);
}

export function memexDocsUrl(): string | null {
  if (typeof __MEMEX_DOCS_URL__ === 'string' && __MEMEX_DOCS_URL__) return safeHttpUrl(__MEMEX_DOCS_URL__);
  const pkg = readPkgMeta();
  const raw = (typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url) || pkg?.homepage || '';
  return docsUrlFromRepo(raw);
}

export function memexVersion(): string {
  const v = typeof __MEMEX_VERSION__ === 'string' && __MEMEX_VERSION__ ? __MEMEX_VERSION__ : fallbackPkgVersion();
  const sha = typeof __MEMEX_GIT_SHA__ === 'string' && __MEMEX_GIT_SHA__ ? __MEMEX_GIT_SHA__ : '';
  return sha ? `${v} (${sha})` : v;
}

export interface WebUiMeta { version?: string; hostname?: string;
  /** where sessions are kept across restarts (the web agent's work directory); empty: memory only */
  sessionsFile?: string; log?: (m: string) => void; now?: () => number;
  webmcp?: boolean; webmcpTrialToken?: string }

export class WebUi {
  private readonly sessions: Sessions;
  private readonly notices = new Map<string, Notice>();
  private readonly ideaDrafts = new Map<string, { itemId: number; draft: AddIdeaDraft }>();
  private readonly reviewDrafts = new Map<string, IdeaReviewDraft>();
  private readonly seenEmptyRuns = new Map<string, number>();
  private readonly lastLists = new Map<string, string>();
  private readonly names: LocalNames;
  private readonly version: string;
  private readonly host: string;
  private readonly now: () => number;
  private readonly webmcp: boolean;
  private readonly webmcpTrialToken: string;
  private readonly webmcpHead: string;
  private readonly confirmTokens = new Map<string, { sid: string; op: string; args: Record<string, unknown>; ts: number }>();
  private readonly webmcpPending = new Map<string, WebmcpPending>();
  /** `localRealm`: the bus realm memex runs in, for telling local names from another realm's (M27). */
  constructor(private relay: Relay, private secureCookie = false, localRealm = '', meta: WebUiMeta = {}) {
    this.names = new LocalNames(localRealm);
    this.version = meta.version ?? memexVersion();
    this.host = meta.hostname ?? osHostname();
    this.now = meta.now ?? Date.now;
    this.sessions = new Sessions(meta.sessionsFile ?? '', this.now, meta.log ?? (() => {}));
    this.webmcp = meta.webmcp ?? false;
    this.webmcpTrialToken = meta.webmcpTrialToken ?? '';
    this.webmcpHead = this.webmcp
      ? `<script src="${assetUrl('webmcp.js')}" defer></script>${this.webmcpTrialToken ? `<meta http-equiv="origin-trial" content="${esc(this.webmcpTrialToken)}">` : ''}`
      : '';
  }

  readonly handle = async (req: Request, url: URL): Promise<Response | null> => {
    const path = url.pathname;
    // Static UI assets (Tabler CSS/JS + memex.css) are served before session auth so the
    // unauthenticated /login screen renders with Tabler styling. Still gated by gateway hostAllowed.
    if (path === '/favicon.ico') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
      return new Response(null, { status: 302, headers: { location: assetUrl('memex-mark.svg'), 'cache-control': 'no-cache' } });
    }
    if (path.startsWith('/assets/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
      return serveAsset(path, url.searchParams.get('v'));
    }
    const theme = resolveTheme(req);
    if (path === '/login') return req.method === 'POST' ? this.login(req, theme) : authPage('Sign in', loginForm(), 200, { version: this.version, hostname: this.host, theme });
    const sid = cookie(req, 'mx_s');
    const s = sid ? this.sessions.get(sid) : undefined;
    if (!s) {
      if (path === '/webmcp' || path === '/webmcp/pending') return jsonResponse(401, { ok: false, error: 'denied', message: 'not signed in; sign in to memex' });
      if (path === '/webmcp/confirm' && (req.headers.get('accept') ?? '').includes('application/json')) return jsonResponse(401, { ok: false, error: 'denied', message: 'not signed in; sign in to memex' });
      return redirect('/login');
    }
    const noticeKey = sha256(sid!);
    // the relay checks the token on every request: a refused (revoked) token ends its sessions
    const call = async (op: string, args: Record<string, unknown> = {}) => {
      const r = await this.relay(s.hash, 'web', op, args);
      if (!r.ok && r.message === 'no valid token') this.sessions.endToken(s.hash);
      return r;
    };
    const form = () => { const f = randomBytes(12).toString('hex'); s.forms.add(f); if (s.forms.size > 1000) s.forms.delete(s.forms.values().next().value!); return f; };
    let statusCache: Promise<ApiResult> | null = null;
    const getStatus = () => (statusCache ??= call('status'));
    const isPerson = s.who?.role === 'admin' && !String(s.who.name ?? '').includes('#');
    let proposalsCountCache: Promise<number> | null = null;
    const getProposalsCount = () => (proposalsCountCache ??= (async () => {
      if (!isPerson) return 0;
      try {
        const r = await call('idea', { action: 'proposals', limit: 1 });
        if (!r.ok) return 0;
        const n = Number((r.data as any)?.total ?? 0);
        return Number.isFinite(n) && n > 0 ? n : 0;
      } catch {
        return 0;
      }
    })());
    const confirmCount = async (): Promise<number | null> => {
      if (s.who?.role !== 'admin') return null;
      try {
        const st = await getStatus();
        if (!st.ok) return null;
        const c = (st.data as any)?.confirm_count;
        return typeof c === 'number' && Number.isFinite(c) ? c : null;
      } catch {
        return null;
      }
    };
    const wide = cookie(req, 'mx_wide') === '1';
    const currentBack = `${url.pathname}${url.search}`;
    const P = async (title: string, body: string, status = 200, active = '', showHeader = false, extraOpts: { hasPanel?: boolean; panelCollapsed?: boolean; setCookie?: string | string[] } = {}) =>
      page(title, body, status, active, s.who, form, {
        showHeader,
        confirmCount: await confirmCount(),
        ideaProposalsCount: await getProposalsCount(),
        wide,
        theme,
        back: currentBack,
        webmcpHead: this.webmcpHead,
        webmcpBar: this.webmcp ? webmcpBarHtml(this.listPendingForSession(sid!), currentBack) : '',
        ...extraOpts,
      });
    const errBack = safeLocalBack(refererBack(req, url, path), '/');
    const errRetry = req.method === 'GET' ? `${path}${url.search}` : null;
    const err = (r: ApiResult) => this.err(r, (t, b, st) => P(t, b, st, '', true), errBack, errRetry, path);

    // M49: session-authenticated JSON API for WebMCP tools and pending-confirm bar
    if (req.method === 'GET' && path === '/webmcp/pending') {
      return this.handleWebMCPPending(sid!);
    }
    if (req.method === 'POST' && path === '/webmcp') {
      return this.handleWebMCP(req, sid!, call, form);
    }

    // M50: session-authenticated JSON API for item chat
    const chatMatch = path.match(/^\/api\/items\/(\d+)\/chat(?:\/(\d+)\/save)?$/);
    if (chatMatch) {
      const itemId = Number(chatMatch[1]);
      const turnSave = chatMatch[2] ? Number(chatMatch[2]) : null;
      return this.handleItemChat(req, sid!, call, itemId, turnSave);
    }

    if (req.method === 'POST') {
      const fd = await req.formData().catch(() => null);
      const f = String(fd?.get('_f') ?? '');
      if (!fd || !s.forms.delete(f)) {
        if (path === '/webmcp/confirm' && (req.headers.get('accept') ?? '').includes('application/json')) {
          return jsonResponse(403, { ok: false, error: 'denied', message: 'invalid or expired form token' });
        }
        return P('Expired', `<div class="alert alert-warning" role="alert">This form was already used or has expired. <a href="${esc(path)}" class="alert-link">Back</a></div>`, 403, '', true);
      }
      const v = (k: string) => { const x = fd.get(k); return x === null ? undefined : String(x); };
      if (path === '/logout') { this.clearWebmcpPending(sid!); this.sessions.delete(sid!); return redirect('/login', 'mx_s=; Path=/; Max-Age=0'); }
      if (path === '/webmcp/confirm') {
        return this.handleWebMCPConfirm(req, sid!, v, call, noticeKey);
      }
      if (path === '/theme') {
        const next = v('theme');
        if (next !== 'auto' && next !== 'light' && next !== 'dark') {
          return P('Invalid theme', '<div class="alert alert-warning" role="alert">Unknown theme choice.</div><a href="/" class="btn btn-outline-secondary">Back</a>', 400, '', true);
        }
        return redirect(safeLocalBack(v('back'), '/'), `mx_theme=${next}; Path=/; Max-Age=31536000; SameSite=Lax`);
      }
      if (path === '/me/languages') {
        const raw = [v('lang1'), v('lang2'), v('lang3')].map(x => (x ?? '').trim().toLowerCase()).filter(Boolean);
        const set: string[] = [];
        for (const c of raw) if (!set.includes(c)) set.push(c);
        const r = await call('settings', { action: 'languages', set });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          return redirect(`/me?lang_err=${encodeURIComponent(r.message)}`);
        }
        return redirect('/me?saved=languages');
      }
      if (path === '/add') {
        const text = (v('text') ?? '').trim();
        const action = v('action') === 'research' ? 'research' : 'add';
        const title = (v('title') ?? '').trim() || undefined;
        const note = (v('note') ?? '').trim() || undefined;
        const category = (v('category') ?? '').trim() || undefined;
        const depth: 'standard' | 'deep' = v('depth') === 'deep' ? 'deep' : 'standard';
        if (!text) {
          const cr = await call('categories');
          const cats = cr.ok ? (cr.data as any).categories : DEFAULT_LABELS.category;
          return P('Add', errorLine('Enter a link, topic, or note.') + addView(form, { text, title, note, category, depth, refine: v('refine') === '1' }, cats), 400, '/add');
        }
        const plan = classifyAddInput(text, action, note);
        const deep = depth === 'deep';
        const common = { ...(title ? { title } : {}), ...(category ? { category } : {}), ...(plan.note ? { note: plan.note } : {}), ...(deep && plan.research ? { deep: true } : {}) };
        const r = plan.op === 'link'
          ? await call('link', { url: plan.url, research: plan.research, ...common })
          : await call('add', { text: plan.text, research: plan.research, ...common });
        // no id: it was there already and is not the reader's to see; back to the feed
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          const cr = await call('categories');
          const cats = cr.ok ? (cr.data as any).categories : DEFAULT_LABELS.category;
          const st = r.error === 'bad-request' ? 400 : r.error === 'not-found' ? 404 : 500;
          const msg = r.error === 'bad-request' && r.message ? r.message : "Couldn't connect. Your draft is here. Try again.";
          return P('Add', errorLine(msg) + addView(form, { text, title, note, category, depth, refine: v('refine') === '1' }, cats), st, '/add');
        }
        const d = r.data as any;
        if (!d?.id) return redirect('/');
        if (d.research === 'waiting' && Number(d.estimate) > 0) {
          const cl = typeof d.cost_label === 'string' && d.cost_label ? `&deep_cost=${encodeURIComponent(d.cost_label)}` : '';
          return redirect(`/item/${d.id}?deep_est=${Number(d.estimate)}${cl}`);
        }
        return redirect(`/item/${d.id}`);
      }
      const itemRewriteUndo = path.match(/^\/item\/(\d+)\/rewrite\/undo$/);
      if (itemRewriteUndo) {
        const id = Number(itemRewriteUndo[1]);
        const r = await call('rewrite', { action: 'undo', id });
        if (!r.ok) return err(r);
        const orig = Number((r.data as any)?.original ?? id);
        return redirect(`/item/${orig}`);
      }
      const itemRewrite = path.match(/^\/item\/(\d+)\/rewrite$/);
      if (itemRewrite) {
        const id = Number(itemRewrite[1]);
        const preset = (v('preset') ?? '').trim();
        const isAddToc = preset === 'add-toc';
        const length = isAddToc ? 'same' : (v('length') ?? '').trim();
        const lang = (v('lang') ?? '').trim();
        const how = isAddToc ? ADD_TOC_HOW : (v('how') ?? '').trim();
        const args: Record<string, unknown> = { action: 'go', id };
        if (length) args.length = length;
        if (lang) args.lang = lang;
        if (how) args.how = how;
        const r = await call('rewrite', args);
        if (!r.ok) {
          if (r.error === 'denied' || r.error === 'not-found') return err(r);
          const openForm = v('from_form') === '1' ? 'rewrite=1&' : '';
          return redirect(`/item/${id}?${openForm}rewrite_err=${encodeURIComponent(r.message)}`);
        }
        const origId = Number((r.data as any)?.id) || id;
        return redirect(`/item/${origId}?rewriting=1`);
      }
      const itemShare = path.match(/^\/item\/(\d+)\/share$/);
      if (itemShare) {
        const id = Number(itemShare[1]);
        const group = (v('group') ?? '').trim();
        const r = await call('share', { action: v('action'), item: id, group });
        if (!r.ok) return err(r);
        const unc = Number((r.data as any)?.unshared_private_citations ?? 0);
        return redirect(unc > 0 ? `/item/${id}?unshared_cites=${unc}&shared_group=${encodeURIComponent(group)}` : `/item/${id}`);
      }
      const itemDel = path.match(/^\/item\/(\d+)\/delete$/);
      if (itemDel) {
        const id = Number(itemDel[1]);
        const prev = await call('get', { id });
        const title = prev.ok ? displayItemTitle(prev.data) : `#${id}`;
        const r = await call('purge', { id });
        if (!r.ok) return err(r);
        this.notices.set(noticeKey, { kind: 'deleted', title });
        const back = v('back');
        return redirect(safeLocalBack(back, '/'));
      }
      const im = path.match(/^\/item\/(\d+)\/(mark|research|route|category|archive|unarchive|vote|noindex|index)$/);
      if (im) {
        const id = Number(im[1]);
        const op = im[2];
        const args: Record<string, unknown> = { id };
        if (op === 'mark') { const k = v('what'); if (k === 'read' || k === 'unread') args.read = k === 'read'; else args.starred = k === 'star'; }
        if (op === 'route') args.route = v('route');
        if (op === 'category') args.category = v('category');
        if (op === 'vote') args.value = v('value');
        if (op === 'research' && v('depth') === 'deep') args.deep = true;
        if (op === 'research' && v('action') === 'pick') args.pick = fd.getAll('pick').map(x => Number(x));
        if (op === 'research' && v('action') === 'dismiss') args.dismiss = true;   // the owner's or an admin's: no research, the note stays   // M53: the checked things
        let itemTitle = `#${id}`;
        if (op === 'archive' || op === 'unarchive') {
          const prev = await call('get', { id });
          if (prev.ok) itemTitle = displayItemTitle(prev.data);
        }
        const r = await call(op, args);
        if (!r.ok) return err(r);
        const back = v('back');
        if (op === 'archive') {
          this.notices.set(noticeKey, { kind: 'archived', id, title: itemTitle });
          return redirect(safeLocalBackWithAnchor(back, '/', id));
        }
        if (op === 'unarchive') {
          this.notices.set(noticeKey, { kind: 'unarchived', id, title: itemTitle });
          return redirect(safeLocalBackWithAnchor(back, `/item/${id}`, id));
        }
        if (op === 'vote' || op === 'mark') {
          return redirect(safeLocalBackWithAnchor(back, `/item/${id}`, id));
        }
        if (op === 'research') {
          const rd = r.data as any;
          if (rd?.research === 'waiting' && Number(rd?.estimate) > 0) {
            const cl = typeof rd.cost_label === 'string' && rd.cost_label ? `&deep_cost=${encodeURIComponent(rd.cost_label)}` : '';
            return redirect(`/item/${id}?deep_est=${Number(rd.estimate)}${cl}`);
          }
          if (back) return redirect(safeLocalBackWithAnchor(back, `/item/${id}`, id));
        }
        return redirect(`/item/${id}`);
      }
      if (path === '/feed/mark-read') {
        const rawIds = (v('ids') ?? '').split(',').map(x => Number(x.trim())).filter(n => Number.isInteger(n) && n > 0).slice(0, 100);
        if (rawIds.length) {
          const r = await call('mark', { ids: rawIds, read: true });
          if (!r.ok) return err(r);
        }
        return redirect(safeLocalBack(v('back'), '/'));
      }
      if (path === '/feed/review') {
        const op = v('op') ?? 'recategorize';
        const filter = v('filter') ?? '';
        const limit = Number(v('limit') ?? '50');
        if (op === 'recategorize') {
          const r = await call('recategorize', { filter, limit });
          if (!r.ok) {
            if (r.error === 'denied') return err(r);
            return redirect(`/config/categories?recat_err=${encodeURIComponent(r.message)}`);
          }
          const d = r.data as any;
          if (d?.state === 'nothing') return redirect(`/config/categories?recat_note=${encodeURIComponent('No eligible items to re-categorize.')}`);
          return redirect('/config/categories');
        }
        if (op === 'suggest') {
          const r = await call('categorysuggest', { go: true, filter, limit });
          if (!r.ok) {
            if (r.error === 'denied') return err(r);
            const [pr, sug] = await Promise.all([call('categoryproposals'), call('categorysuggest')]);
            return P('Category proposals', proposalsView(pr.ok ? pr.data as ProposalsData : null, form, { suggest: sug.ok ? sug.data as SuggestSummary : null, error: r.message }), 400, '/config/categories');
          }
          return redirect('/config/categories/suggest');
        }
        return P('Not found', '<div class="alert alert-warning" role="alert">Unknown review action.</div>', 404, '/');
      }
      if (path === '/confirm') {
        const args: Record<string, unknown> = {};
        for (const k of ['estimate', 'job', 'item', 'suggestion'] as const) {
          const val = v(k);
          if (val !== undefined) { const n = Number(val); args[k] = Number.isFinite(n) ? n : val; }
        }
        for (const k of ['action', 'yes'] as const) if (v(k) !== undefined) args[k] = v(k);
        const r = await call('confirm', args);
        return r.ok ? redirect(safeLocalBack(v('back'), '/confirm')) : err(r);
      }
      if (path === '/config/categories/recategorize') {
        const category = v('category')?.trim();
        const scope = v('scope') ?? 'uncategorized';
        const r = await call('recategorize', category ? { category } : { scope });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          return redirect(`/config/categories?recat_err=${encodeURIComponent(r.message)}`);
        }
        const d = r.data as any;
        if (d?.state === 'nothing') return redirect(`/config/categories?recat_note=${encodeURIComponent('No eligible items to re-categorize.')}`);
        return redirect('/config/categories');
      }
      if (path === '/config/categories/recatstop') {
        const r = await call('recatstop', { run: Number(v('run')) });
        return r.ok ? redirect('/config/categories') : err(r);
      }
      if (path === '/config/categories/suggest') {
        const action = v('action') ?? 'go';
        if (action === 'go') {
          const mode = v('mode') === 'expand' ? 'expand' : 'new';
          const r = await call('categorysuggest', { go: true, mode });
          if (!r.ok) {
            if (r.error === 'denied') return err(r);
            const [pr, sug, expSug] = await Promise.all([call('categoryproposals'), call('categorysuggest'), call('categorysuggest', { mode: 'expand' })]);
            return P('Category proposals', proposalsView(pr.ok ? pr.data as ProposalsData : null, form, { suggest: sug.ok ? sug.data as SuggestSummary : null, expandSuggest: expSug.ok ? expSug.data as SuggestSummary : null, error: r.message }), 400, '/config/categories');
          }
          return redirect('/config/categories/suggest');
        }
        if (action === 'accept' || action === 'reject') {
          const args: Record<string, unknown> = { action, id: v('id') };
          if (action === 'accept') {
            if (v('name') !== undefined) args.name = v('name');
            if (v('description') !== undefined) args.description = v('description');
          }
          const r = await call('categoryproposals', args);
          if (!r.ok) {
            if (r.error === 'denied') return err(r);
            const pr = await call('categoryproposals');
            return P('Category proposals', proposalsView(pr.ok ? pr.data as ProposalsData : null, form, { error: r.message }), 400, '/config/categories');
          }
          return redirect('/config/categories/suggest');
        }
        if (action === 'apply') {
          const r = await call('categoryproposals', { action: 'apply' });
          if (!r.ok) {
            if (r.error === 'denied') return err(r);
            const pr = await call('categoryproposals');
            return P('Category proposals', proposalsView(pr.ok ? pr.data as ProposalsData : null, form, { error: r.message }), 400, '/config/categories');
          }
          const d = r.data as any;
          return P('Category proposals', proposalsView((d.proposals ?? null) as ProposalsData | null, form, { apply: d as ApplyResult }), 200, '/config/categories');
        }
        return P('Not found', '<div class="alert alert-warning" role="alert">Unknown action.</div>', 404, '/config/categories');
      }
      if (path === '/config/categories') {
        const yaml = v('yaml') ?? '';
        const action = v('action') ?? 'preview';
        if (action === 'save') {
          const r = await call('setcategories', { yaml });
          if (!r.ok) {
            if (r.error === 'denied') return err(r);
            return P('Categories', categoriesView(yaml, form, { error: r.message }), 400, '/config/categories');
          }
          return redirect('/config/categories?saved=1');
        }
        const r = await call('categories', { preview: yaml });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          return P('Categories', categoriesView(yaml, form, { error: r.message }), 400, '/config/categories');
        }
        const d = r.data as any;
        return P('Categories', categoriesView(yaml, form, { preview: d.preview, count: Object.keys(d.categories ?? {}).length }), 200, '/config/categories');
      }
      const srcCats = path.match(/^\/sources\/([^/]+)\/categories$/);
      if (srcCats) {
        let name: string;
        try { name = decodeURIComponent(srcCats[1]); } catch { return P('Not found', '<div class="alert alert-warning" role="alert">Invalid source name.</div>', 400, '/sources'); }
        const normCat = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '-');
        const clearAll = v('clear_categories') === '1';
        const confirmYes = v('yes') === 'true';
        const catSet = new Set<string>();
        const descriptions: Record<string, string> = {};
        if (!clearAll) {
          for (const raw of fd.getAll('categories').map(String)) {
            for (const part of raw.split(',')) {
              const id = normCat(part);
              if (id) catSet.add(id);
            }
          }
          const addRaw = v('add_category') ?? '';
          for (const part of addRaw.split(',')) {
            const id = normCat(part);
            if (id) catSet.add(id);
          }
          const newId = normCat(v('new_category_id') ?? '');
          const newDesc = (v('new_category_desc') ?? '').trim();
          if (newId) {
            catSet.add(newId);
            if (newDesc) descriptions[newId] = newDesc;
          }
          const descIds = fd.getAll('cat_desc_id').map(String);
          const descVals = fd.getAll('cat_desc_val').map(String);
          for (let i = 0; i < descIds.length; i++) {
            const id = normCat(descIds[i]);
            const desc = (descVals[i] ?? '').trim();
            if (id && desc) descriptions[id] = desc;
          }
        }
        const categories = [...catSet];
        const modeRaw = (v('category_mode') ?? '').trim();
        const category_mode = modeRaw === 'add' ? 'add' : 'fixed';
        const rules: Record<string, string[]> = {};
        if (!clearAll) {
          const prefixes = fd.getAll('rule_prefix').map(String);
          const ruleCats = fd.getAll('rule_categories').map(String);
          for (let i = 0; i < prefixes.length; i++) {
            const pref = prefixes[i].trim();
            const list = (ruleCats[i] ?? '').split(',').map(normCat).filter(Boolean);
            if (pref && list.length) rules[pref] = [...new Set(list)];
          }
        }
        const hasRules = Object.keys(rules).length > 0;
        const hasSetting = categories.length > 0 || hasRules;
        const args: Record<string, unknown> = {
          action: 'set',
          name,
          categories,
          ...(hasSetting ? { category_mode, category_rules: rules, replace_rules: true } : {}),
          ...(Object.keys(descriptions).length ? { category_descriptions: descriptions } : {}),
          ...(confirmYes ? { yes: true } : {}),
        };
        const r = await call('source', args);
        if (!r.ok) return err(r);
        const d = r.data as any;
        if (!hasSetting) return redirect(`/sources/${encodeURIComponent(name)}?cats_cleared=1`);
        if (d?.applied === true) return redirect(`/sources/${encodeURIComponent(name)}?cats_applied=${Number(d.items ?? 0)}`);
        // Dry-run: re-render source edit page with "applies to N items" + Confirm (= --yes)
        const [srcsRes, gr, cr] = await Promise.all([call('sources'), call('groups', { source: name }), call('categories')]);
        if (!srcsRes.ok) return err(srcsRes);
        const src = ((srcsRes.data as any).sources ?? []).find((x: any) => x.name === name) ?? d;
        const srcGroups = gr.ok ? { shared: (gr.data as any).groups as string[], all: ((gr.data as any).all as any[]).map((x: any) => x.name as string) } : null;
        const knownCats: Record<string, string> = cr.ok && (cr.data as any)?.categories ? (cr.data as any).categories : {};
        return P(
          `Edit source: ${src.name}`,
          sourceEditView(src, form, srcGroups, {
            knownCats,
            dryRun: { items: Number(d?.items ?? 0), categories, mode: category_mode, rules },
          }),
          200,
          '/sources',
          true,
        );
      }
      const srcShare = path.match(/^\/sources\/([^/]+)\/share$/);
      if (srcShare) {
        let name: string;
        try { name = decodeURIComponent(srcShare[1]); } catch { return P('Not found', '<div class="alert alert-warning" role="alert">Invalid source name.</div>', 400, '/sources'); }
        const r = await call('share', { action: v('action'), source: name, group: (v('group') ?? '').trim() });
        return r.ok ? redirect(`/sources/${encodeURIComponent(name)}`) : err(r);
      }
      const sm = path.match(/^\/sources\/([^/]+)$/);
      if (sm) {
        let name: string;
        try { name = decodeURIComponent(sm[1]); } catch { return P('Not found', '<div class="alert alert-warning" role="alert">Invalid source name.</div>', 400, '/sources'); }
        const args: Record<string, unknown> = { action: 'set', name };
        const draft = {
          title: v('title'),
          external_models: v('external_models') !== undefined ? v('external_models') === 'yes' : undefined,
          accepts_research: v('accepts_research') !== undefined ? v('accepts_research') === 'yes' : undefined,
          visibility: v('visibility'),
          priority: v('priority'),
          settingsRaw: v('settings'),
        };
        const renderSourceErr = async (opts: { error?: string; settingsError?: string; priorityError?: string }, status: number) => {
          const [srcsRes, gr, cr] = await Promise.all([call('sources'), call('groups', { source: name }), call('categories')]);
          const src = srcsRes.ok ? ((srcsRes.data as any).sources ?? []).find((x: any) => x.name === name) : null;
          const fallbackMsg = opts.error || opts.settingsError || opts.priorityError || 'Could not save source.';
          if (!src) return P(`Edit source: ${name}`, `<div class="alert alert-danger" role="alert">${esc(fallbackMsg)}</div><a href="/sources" class="btn btn-outline-secondary">Back</a>`, status, '/sources');
          const srcGroups = gr.ok ? { shared: (gr.data as any).groups as string[], all: ((gr.data as any).all as any[]).map((x: any) => x.name as string) } : null;
          const knownCats: Record<string, string> = cr.ok && (cr.data as any)?.categories ? (cr.data as any).categories : {};
          return P(`Edit source: ${src.name}`, sourceEditView(src, form, srcGroups, { knownCats, ...opts, draft }), status, '/sources', true);
        };
        if (v('title') !== undefined) args.title = v('title');
        if (v('external_models') !== undefined) args.external_models = v('external_models') === 'yes';
        if (v('accepts_research') !== undefined) args.accepts_research = v('accepts_research') === 'yes';
        if (v('visibility')) args.visibility = v('visibility');
        if (v('priority')?.trim()) {
          const pr = Number(v('priority')!.trim());
          if (!Number.isFinite(pr)) return renderSourceErr({ priorityError: 'Enter a valid number.' }, 400);
          args.priority = pr;
        }
        if (v('settings')?.trim()) {
          try { args.settings = JSON.parse(v('settings')!); }
          catch { return renderSourceErr({ settingsError: 'Enter valid JSON.' }, 400); }
        }
        const r = await call('source', args);
        if (!r.ok) {
          if (r.error === 'denied' || r.error === 'not-found') return err(r);
          return renderSourceErr({ error: r.message }, r.error === 'bad-request' ? 400 : 500);
        }
        const d = r.data as any;
        if (Number(d?.skipped_items ?? 0) > 0) {
          return redirect(`/sources/${encodeURIComponent(name)}?ext_skipped=${Number(d.skipped_items)}`);
        }
        return redirect('/sources');
      }
      if (path === '/groups') {
        const action = v('action');
        const r = action === 'create' ? await call('group', { action: 'create', name: (v('name') ?? '').trim(), description: (v('description') ?? '').trim() })
          : action === 'delete' ? await call('group', { action: 'delete', name: (v('name') ?? '').trim() })
          : action === 'addmember' ? await call('group', { action: 'addmember', name: (v('name') ?? '').trim(), principal: (v('principal') ?? '').trim() })
          : action === 'removemember' ? await call('group', { action: 'removemember', name: (v('name') ?? '').trim(), principal: (v('principal') ?? '').trim() })
          : action === 'sharesource' ? await call('share', { action: 'add', group: (v('group') ?? '').trim(), source: (v('source') ?? '').trim() })
          : action === 'unsharesource' ? await call('share', { action: 'remove', group: (v('group') ?? '').trim(), source: (v('source') ?? '').trim() })
          : null;
        if (!r) return P('Not found', '<div class="alert alert-warning" role="alert">Unknown action.</div>', 404);
        return r.ok ? redirect('/groups') : err(r);
      }
      if (path === '/users') {
        const action = v('action');
        if (action === 'issue') {
          const name = (v('name') ?? '').trim();
          const r = await call('token', { action: 'issue', name, role: v('role'), label: (v('label') ?? '').trim() });
          // the token is shown on this answer only: no redirect, never in an address, never stored here
          return r.ok ? P('Token issued', issuedView(r.data as any, name), 200, '/users') : err(r);
        }
        if (action === 'agentgrant') {
          const r = await call('agent', { action: 'grant', name: (v('name') ?? '').trim(), groups: fd.getAll('groups').map(String), add: v('add') === 'yes', research: v('research') === 'yes' });
          return r.ok ? redirect('/users') : err(r);
        }
        if (action === 'agentrevoke') {
          const r = await call('agent', { action: 'revoke', name: (v('name') ?? '').trim() });
          return r.ok ? redirect('/users') : err(r);
        }
        const r = action === 'revoke' ? await call('token', { action: 'revoke', id: v('id') })
          : action === 'scope' ? await call('scope', { name: v('name'), ...(v('sees_private') ? { sees_private: v('sees_private') === 'yes' } : {}), ...(v('may_research') ? { may_research: v('may_research') === 'yes' } : {}) })
          : null;
        if (!r) return P('Not found', '<div class="alert alert-warning" role="alert">Unknown action.</div>', 404);
        return r.ok ? redirect('/users') : err(r);
      }
      if (path === '/config/limit') {
        const raw = (v('usd') ?? '').trim();
        const back = (q: string) => redirect(`/config/limit?${q}`);
        // an empty field is not 0 (0 stops every paid call): refused with the draft kept
        if (!raw || !Number.isFinite(Number(raw))) return back(`err=${encodeURIComponent('Enter an amount in USD, e.g. 10.')}&usd=${encodeURIComponent(raw)}`);
        const r = await call('limit', { usd: Number(raw) });
        if (!r.ok) return r.error === 'denied' ? err(r) : back(`err=${encodeURIComponent(r.message)}&usd=${encodeURIComponent(raw)}`);
        return back('saved=1');
      }
      if (path === '/status' && v('action') === 'limit') {
        const r = await call('limit', { usd: Number(v('usd')) });
        return r.ok ? redirect('/status') : err(r);
      }
      if (path === '/sources') {
        const args: Record<string, unknown> = { action: v('action'), name: v('name') };
        if (v('connector')) args.connector = v('connector');
        if (v('title') !== undefined) args.title = v('title');
        if (v('external_models') !== undefined) args.external_models = v('external_models') === 'yes';
        if (v('accepts_research') !== undefined) args.accepts_research = v('accepts_research') === 'yes';
        if (v('settings')?.trim()) { try { args.settings = JSON.parse(v('settings')!); } catch { return P('Sources', '<div class="alert alert-danger" role="alert">Settings must be JSON.</div><a href="/sources" class="btn btn-outline-secondary">Back</a>', 400, '/sources'); } }
        const r = await call('source', args);
        if (!r.ok) return err(r);
        if (args.action === 'test') return P('Source test', `<div class="card mb-3"><div class="card-body"><pre class="memex-pre mb-0">${esc(JSON.stringify(r.data, null, 2))}</pre></div></div><a href="/sources" class="btn btn-outline-secondary">Back</a>`, 200, '/sources');
        return redirect('/sources');
      }
      const itemIdeaPost = path.match(/^\/item\/(\d+)\/idea$/);
      if (itemIdeaPost) {
        const itemId = Number(itemIdeaPost[1]);
        const existingRaw = (v('existing_id') ?? '').trim();
        const name = (v('name') ?? '').trim();
        const quote = (v('quote') ?? '').trim() || undefined;
        const meaning = (v('meaning') ?? '').trim() || undefined;
        const saveDraft = () => this.ideaDrafts.set(noticeKey, {
          itemId,
          draft: { name, existing_id: existingRaw, quote: quote ?? '', meaning: meaning ?? '' },
        });
        let r: ApiResult;
        if (existingRaw && name) {
          saveDraft();
          this.notices.set(noticeKey, { kind: 'error-html', html: esc('Enter a new idea name or choose an existing idea, not both.') });
          return redirect(`/item/${itemId}`);
        } else if (existingRaw && /^\d+$/.test(existingRaw)) {
          r = await call('idea', { action: 'add-item', id: Number(existingRaw), item: itemId, ...(quote ? { quote } : {}) });
        } else if (name) {
          r = await call('idea', { action: 'create', name, item: itemId, ...(quote ? { quote } : {}), ...(meaning ? { meaning } : {}) });
        } else {
          saveDraft();
          this.notices.set(noticeKey, { kind: 'error-html', html: esc('Enter an idea name or choose an existing idea.') });
          return redirect(`/item/${itemId}`);
        }
        if (!r.ok) {
          saveDraft();
          this.notices.set(noticeKey, { kind: 'error-html', html: await formatIdeaErrorHtml(r.message || 'Could not save idea.', call) });
          return redirect(`/item/${itemId}`);
        }
        const d = r.data as any;
        if (d?.documents_with_name !== undefined) {
          const sug = Number(d.suggested ?? 0);
          if (sug > 0) {
            const sugHref = d.idea?.id ? `/ideas/suggestions?idea=${d.idea.id}` : '/ideas/suggestions';
            this.notices.set(noticeKey, {
              kind: 'info-html',
              html: `Idea saved · <a href="${sugHref}" class="alert-link">${sug} suggested ${sug === 1 ? 'document' : 'documents'}</a>.`,
            });
          } else {
            const extra = d.documents_with_name === 0 ? ' · 0 documents contain this name' : '';
            this.notices.set(noticeKey, { kind: 'info', text: `Idea saved${extra}.` });
          }
        } else {
          this.notices.set(noticeKey, { kind: 'info', text: 'Added to idea.' });
        }
        return redirect(`/item/${itemId}`);
      }
      if (path === '/ideas/suggest') {
        const r = await call('idea', { action: 'suggest' });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          this.notices.set(noticeKey, { kind: 'error-html', html: await formatIdeaErrorHtml(r.message || 'Could not start idea suggestion estimate.', call) });
          return redirect('/ideas');
        }
        const d = r.data as IdeaRunStatus | IdeaRunBusy;
        if (d.state === 'busy') {
          this.notices.set(noticeKey, { kind: 'info', text: 'Another idea suggestion run is currently in progress.' });
        } else if (d.state === 'nothing') {
          this.notices.set(noticeKey, { kind: 'info', text: 'No eligible documents to suggest ideas from.' });
        } else if (d.state === 'too-many') {
          this.notices.set(noticeKey, { kind: 'error-html', html: esc(d.reason || `${d.items} eligible documents exceeds the run limit of ${d.max_items}. Nothing started.`) });
        }
        return redirect('/ideas');
      }
      if (path === '/ideas/suggest/go') {
        const run = Number(v('run'));
        const r = await call('idea', { action: 'suggest-go', run });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          this.notices.set(noticeKey, { kind: 'error-html', html: await formatIdeaErrorHtml(r.message || 'Could not start idea run.', call) });
        } else {
          this.notices.set(noticeKey, { kind: 'info', text: 'Idea suggestion run started.' });
        }
        return redirect('/ideas');
      }
      if (path === '/ideas/suggest/stop') {
        const run = Number(v('run'));
        const r = await call('idea', { action: 'suggest-stop', run });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          this.notices.set(noticeKey, { kind: 'error-html', html: await formatIdeaErrorHtml(r.message || 'Could not stop idea run.', call) });
        } else {
          this.notices.set(noticeKey, { kind: 'info', text: 'Idea suggestion run stopped. Paid answers are kept for resume.' });
        }
        return redirect('/ideas');
      }
      if (path === '/ideas/review') {
        if (!isPerson) return P('Not possible', '<div class="alert alert-danger" role="alert">idea is not allowed for your role</div>', 403, '/', true);
        const back = safeLocalBack(v('back'), '/ideas/review');
        const proposalIds = fd.getAll('proposal_id').map(Number).filter(n => Number.isInteger(n) && n > 0);
        const draftRows: Record<number, IdeaReviewRowDraft> = {};
        const meta = new Map<number, { origDocs: number[]; origName: string; origMeaning: string; origParent: string }>();
        let hasDocError = false;

        for (const id of proposalIds) {
          const rawV = v(`verdict_${id}`);
          const verdict: 'accept' | 'reject' | 'later' = rawV === 'accept' || rawV === 'reject' ? rawV : 'later';
          const name = (v(`name_${id}`) ?? '').trim();
          const meaning = (v(`meaning_${id}`) ?? '').trim();
          const origDocs = (v(`orig_docs_${id}`) ?? '').split(',').filter(Boolean).map(Number).filter(n => Number.isInteger(n) && n > 0);
          const origName = (v(`orig_name_${id}`) ?? '').trim();
          const origMeaning = (v(`orig_meaning_${id}`) ?? '').trim();
          const origParent = (v(`orig_parent_${id}`) ?? '').trim();
          const checkedDocs = new Set(fd.getAll(`doc_${id}`).map(Number).filter(n => Number.isInteger(n) && n > 0));
          const into = (v(`into_${id}`) ?? '').trim();
          const parent = (v(`parent_${id}`) ?? '').trim();
          const row: IdeaReviewRowDraft = { verdict, name, meaning, checkedDocs, into, parent };
          if (verdict === 'accept' && origDocs.length > 0 && origDocs.filter(x => checkedDocs.has(x)).length === 0) {
            row.error = 'Select at least one document to accept this idea.';
            hasDocError = true;
          }
          draftRows[id] = row;
          meta.set(id, { origDocs, origName, origMeaning, origParent });
        }

        if (hasDocError) {
          this.reviewDrafts.set(noticeKey, { rows: draftRows });
          this.notices.set(noticeKey, { kind: 'error-html', html: esc('Some accepted ideas have no documents selected. Tick at least one document or choose Later/Reject.') });
          return redirect(back);
        }

        const collectLaterEdits = () => {
          const laterRows: Record<number, IdeaReviewRowDraft> = {};
          let hasLaterEdits = false;
          for (const id of proposalIds) {
            const row = draftRows[id];
            if (row.verdict !== 'later') continue;
            const m = meta.get(id)!;
            const origPId = m.origParent.includes(':') ? m.origParent.split(':')[1] : '';
            const docsChanged = row.checkedDocs.size !== m.origDocs.length || m.origDocs.some(x => !row.checkedDocs.has(x));
            if (row.name !== m.origName || row.meaning !== m.origMeaning || row.into !== '' || row.parent !== origPId || docsChanged) {
              laterRows[id] = row;
              hasLaterEdits = true;
            }
          }
          return { laterRows, hasLaterEdits };
        };

        const acceptedSuggestedIds = new Set<number>();
        for (const id of proposalIds) {
          const row = draftRows[id];
          if (row.verdict === 'accept' && !row.into) acceptedSuggestedIds.add(id);
        }

        const parentIsFinalCache = new Map<number, boolean>();
        const isParentFinalNow = async (pid: number): Promise<boolean> => {
          const cached = parentIsFinalCache.get(pid);
          if (cached !== undefined) return cached;
          const gr = await call('idea', { action: 'get', id: pid, limit: 1 });
          const isFinal = Boolean(gr.ok && (gr.data as any)?.idea?.state === 'final');
          parentIsFinalCache.set(pid, isFinal);
          return isFinal;
        };

        const decisions: IdeaDecision[] = [];
        let topLevelChildren = 0;
        for (const id of proposalIds) {
          const row = draftRows[id];
          if (row.verdict === 'later') continue;
          if (row.verdict === 'reject') {
            decisions.push({ id, verdict: 'reject' });
            continue;
          }
          const m = meta.get(id)!;
          const accept_items = m.origDocs.filter(x => row.checkedDocs.has(x));
          const reject_items = m.origDocs.filter(x => !row.checkedDocs.has(x));
          const nameOpt = row.name && row.name !== m.origName ? { name: row.name } : {};
          const meaningOpt = row.meaning !== m.origMeaning ? { meaning: row.meaning } : {};

          if (row.into && /^\d+$/.test(row.into)) {
            decisions.push({ id, verdict: 'join', into: Number(row.into), ...nameOpt, ...meaningOpt, accept_items, reject_items });
            continue;
          }

          let parentOpt: { parent?: number | null } = {};
          const origPId = m.origParent.includes(':') ? m.origParent.split(':')[1] : '';
          if (row.parent === '') {
            if (m.origParent) parentOpt = { parent: null };
          } else if (/^\d+$/.test(row.parent)) {
            const pid = Number(row.parent);
            const isSuggestedParent = pid in draftRows || m.origParent === `suggested:${pid}`;
            if (isSuggestedParent && !acceptedSuggestedIds.has(pid)) {
              if (await isParentFinalNow(pid)) {
                parentOpt = { parent: pid };
              } else {
                parentOpt = { parent: null };
                topLevelChildren++;
              }
            } else if (row.parent !== origPId) {
              parentOpt = { parent: pid };
            }
          }
          decisions.push({ id, verdict: 'accept', ...nameOpt, ...meaningOpt, ...parentOpt, accept_items, reject_items });
        }

        if (!decisions.length) {
          const { laterRows, hasLaterEdits } = collectLaterEdits();
          if (hasLaterEdits) {
            this.reviewDrafts.set(noticeKey, { rows: laterRows });
            this.notices.set(noticeKey, { kind: 'info', text: 'Nothing decided yet; your edits are kept.' });
          } else {
            this.notices.set(noticeKey, { kind: 'info', text: 'No decisions selected (all left for later).' });
          }
          return redirect(back);
        }

        const r = await call('idea', { action: 'decide', ideas: decisions });
        if (!r.ok) {
          if (r.error === 'denied') return err(r);
          this.reviewDrafts.set(noticeKey, { rows: draftRows });
          this.notices.set(noticeKey, { kind: 'error-html', html: await formatIdeaErrorHtml(r.message || 'Could not save decisions.', call) });
          return redirect(back);
        }
        const ans = r.data as IdeaOps['decide']['answer'];
        const { laterRows, hasLaterEdits } = collectLaterEdits();
        if (hasLaterEdits) this.reviewDrafts.set(noticeKey, { rows: laterRows });
        const parts: string[] = [];
        if (ans.accepted?.length) parts.push(`${ans.accepted.length} accepted`);
        if (ans.joined?.length) parts.push(`${ans.joined.length} joined`);
        if (ans.rejected?.length) parts.push(`${ans.rejected.length} rejected`);
        if (topLevelChildren > 0) parts.push(`${topLevelChildren} child ${topLevelChildren === 1 ? 'idea' : 'ideas'} saved at top level (proposed parent not accepted)`);
        if (ans.skipped > 0) parts.push(`${ans.skipped} ${ans.skipped === 1 ? 'document' : 'documents'} skipped (no longer visible)`);
        this.notices.set(noticeKey, { kind: 'info', text: `Saved: ${parts.join(' · ') || 'done'}.` });
        return redirect(back);
      }
      if (path === '/ideas/suggestions') {
        const action = v('action') === 'reject' ? 'reject' : 'accept';
        const back = safeLocalBack(v('back'), '/ideas/suggestions');
        const pairs: { idea: number; item: number }[] = [];
        for (const raw of fd.getAll('pair').map(String)) {
          const m = raw.match(/^(\d+):(\d+)$/);
          if (m) pairs.push({ idea: Number(m[1]), item: Number(m[2]) });
        }
        if (!pairs.length) {
          this.notices.set(noticeKey, { kind: 'error-html', html: esc('No suggestions selected.') });
          return redirect(back);
        }
        const r = await call('idea', { action, pairs });
        if (!r.ok) return err(r);
        const d = r.data as any;
        const n = action === 'accept' ? Number(d.accepted ?? 0) : Number(d.rejected ?? 0);
        this.notices.set(noticeKey, { kind: 'info', text: `${action === 'accept' ? 'Accepted' : 'Rejected'} ${n} suggested ${n === 1 ? 'document' : 'documents'}.` });
        return redirect(back);
      }
      const ideaPost = path.match(/^\/ideas\/(\d+)\/(rename|add-name|remove-name|meaning|nest|join|unjoin|remove-item|archive|unarchive|match)$/);
      if (ideaPost) {
        const id = Number(ideaPost[1]);
        const act = ideaPost[2];
        const back = safeLocalBack(v('back'), `/ideas/${id}`);
        let r: ApiResult;
        if (act === 'rename') {
          r = await call('idea', { action: 'rename', id, name: (v('name') ?? '').trim(), keep_old: v('keep_old') === 'yes' });
        } else if (act === 'add-name' || act === 'remove-name') {
          r = await call('idea', { action: act, id, name: (v('name') ?? '').trim() });
        } else if (act === 'meaning') {
          const m = (v('meaning') ?? '').trim();
          r = await call('idea', { action: 'meaning', id, meaning: m || null });
        } else if (act === 'nest') {
          const p = (v('parent') ?? '').trim();
          r = await call('idea', { action: 'nest', id, parent: p && /^\d+$/.test(p) ? Number(p) : null });
        } else if (act === 'join') {
          const into = Number(v('into'));
          r = await call('idea', { action: 'join', into, from: id });
          if (r.ok) {
            this.notices.set(noticeKey, { kind: 'info', text: 'Ideas joined.' });
            return redirect(`/ideas/${into}`);
          }
        } else if (act === 'unjoin') {
          r = await call('idea', { action: 'unjoin', id });
        } else if (act === 'remove-item') {
          r = await call('idea', { action: 'remove-item', id, item: Number(v('item')) });
        } else if (act === 'match') {
          r = await call('idea', { action: 'match', id });
          if (r.ok) {
            const n = Number((r.data as any)?.suggested ?? 0);
            if (n > 0) {
              this.notices.set(noticeKey, {
                kind: 'info-html',
                html: `Found ${n} new suggested ${n === 1 ? 'document' : 'documents'} — <a href="/ideas/suggestions?idea=${id}" class="alert-link">review suggested documents</a>.`,
              });
            } else {
              this.notices.set(noticeKey, { kind: 'info', text: 'No new matching documents found.' });
            }
            return redirect(back);
          }
        } else {
          r = await call('idea', { action: act, id });
        }
        if (!r.ok) {
          this.notices.set(noticeKey, { kind: 'error-html', html: await formatIdeaErrorHtml(r.message || 'Could not update idea.', call) });
          return redirect(back);
        }
        if (act === 'add-name') {
          this.notices.set(noticeKey, { kind: 'info', text: 'Other name added. Use "Find documents" to match items with it.' });
        }
        return redirect(back);
      }
      return P('Not found', '<div class="alert alert-warning" role="alert">Unknown action.</div>', 404);
    }

    // ---- screens ----
    const canVote = s.who?.role === 'admin' || s.who?.role === 'client';
    const isAdmin = s.who?.role === 'admin';
    const currentUrl = `${url.pathname}${url.search}`;
    if (path === '/' || path === '/feed') {
      this.lastLists.set(noticeKey, currentUrl);
      const q = (url.searchParams.get('q') ?? '').trim();
      const pageNum = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
      const pageSize = 50;
      const showArchived = isAdmin && url.searchParams.get('archived') === 'true';
      const showAll = Boolean(q && url.searchParams.get('all') === 'true');
      const orderParam = url.searchParams.get('order') ?? '';
      const order = q
        ? (orderParam === 'newest' || orderParam === 'important' ? orderParam : 'relevant')
        : (orderParam === 'important' ? 'important' : 'newest');
      const ideaParam = url.searchParams.get('idea');
      const activeIdeaId = ideaParam && /^\d+$/.test(ideaParam) ? Number(ideaParam) : null;
      const paramScope = parseScope(url.searchParams.get('since'));
      const cookieScope = parseScope(cookie(req, 'mx_scope'));
      const scope: TimeScope = paramScope ?? cookieScope ?? DEFAULT_WEB_SCOPE;
      // Do not overwrite mx_scope while filtering by an idea or using an ideasOnly period (2y/5y)
      const scopeCookie = paramScope && activeIdeaId === null && !scopeInfo(paramScope).ideasOnly ? `mx_scope=${paramScope}; Path=/; Max-Age=31536000; SameSite=Lax` : undefined;
      const paramView = parseView(url.searchParams.get('view'));
      const cookieView = parseView(cookie(req, 'mx_view'));
      const view: FeedView = paramView ?? cookieView ?? 'cards';
      const viewCookie = paramView ? `mx_view=${paramView}; Path=/; Max-Age=31536000; SameSite=Lax` : undefined;
      const paramIdeasTop = parseScope(url.searchParams.get('ideas_top'));
      const ideasTopPeriod: IdeaPeriod = (paramIdeasTop ?? parseScope(cookie(req, 'mx_ideas_top')) ?? 'all') as IdeaPeriod;
      const ideasTopCookie = paramIdeasTop ? `mx_ideas_top=${paramIdeasTop}; Path=/; Max-Age=31536000; SameSite=Lax` : undefined;
      const paramIdeasNew = parseScope(url.searchParams.get('ideas_new'));
      const ideasNewPeriod: IdeaPeriod = (paramIdeasNew ?? parseScope(cookie(req, 'mx_ideas_new')) ?? '3m') as IdeaPeriod;
      const ideasNewCookie = paramIdeasNew ? `mx_ideas_new=${paramIdeasNew}; Path=/; Max-Age=31536000; SameSite=Lax` : undefined;
      const setCookies = [scopeCookie, viewCookie, ideasTopCookie, ideasNewCookie].filter((c): c is string => Boolean(c));
      const filterArgs: Record<string, unknown> = {};
      for (const k of ['source', 'category', 'kind', 'read', 'starred', 'route']) { const x = url.searchParams.get(k); if (x) filterArgs[k] = x; }
      if (activeIdeaId !== null) filterArgs.idea = activeIdeaId;
      if (scope !== 'all') filterArgs.since = scope;
      const activeTags = normTags(url.searchParams.getAll('tag'));
      if (activeTags.length) filterArgs.tag = activeTags;
      if (showArchived) filterArgs.archived = true;
      const args: Record<string, unknown> = { ...filterArgs, limit: pageSize + 1, offset: (pageNum - 1) * pageSize, order };
      if (q) {
        args.q = q;
        args.with_reason = true;
        if (showAll) args.all = true;
      }
      const facetArgs: Record<string, unknown> = { ...filterArgs, ...(q ? { q } : {}), ...(showAll && isAdmin ? { archived: true } : {}) };
      const { since: _s, ...ideaBaseFilters } = facetArgs;
      const [r, fac, srcsRes, stRes, ideasTopRes, ideasNewRes, researchRunsRes] = await Promise.all([
        call(q ? 'search' : 'feed', args),
        call('facets', facetArgs),
        isAdmin ? call('sources') : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        isAdmin ? getStatus() : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        isAdmin ? call('ideas', { ...ideaBaseFilters, since: ideasTopPeriod, sort: 'count', limit: 50 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        isAdmin ? call('ideas', { ...ideaBaseFilters, made_since: ideasNewPeriod, sort: 'newest', limit: 50 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        !q && pageNum === 1 && canVote ? call('research-runs', { limit: 20 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
      ]);
      const ideasTopData = ideasTopRes.ok ? (ideasTopRes.data as IdeaOps['ideas']['answer']) : null;
      const ideasNewData = ideasNewRes.ok ? (ideasNewRes.data as IdeaOps['ideas']['answer']) : null;
      let activeIdea: { id: number; name: string } | null = null;
      if (activeIdeaId !== null) {
        const found = ideasTopData?.ideas.find(i => i.id === activeIdeaId) ?? ideasNewData?.ideas.find(i => i.id === activeIdeaId);
        if (found) activeIdea = { id: found.id, name: found.name };
        else if (isAdmin) {
          const gr = await call('idea', { action: 'get', id: activeIdeaId, limit: 1 });
          if (gr.ok && (gr.data as any)?.idea) activeIdea = { id: (gr.data as any).idea.id, name: (gr.data as any).idea.name };
        }
        if (!activeIdea) activeIdea = { id: activeIdeaId, name: `#${activeIdeaId}` };
      }
      const recatPerItemUsd = stRes.ok && typeof (stRes.data as any)?.recat_per_item_usd === 'number'
        ? (stRes.data as any).recat_per_item_usd as number
        : undefined;
      if (!r.ok) return err(r);
      const rows = Array.isArray(r.data) ? (r.data as any[]) : (Array.isArray((r.data as any)?.hits) ? ((r.data as any).hits as any[]) : []);
      const searchHidden: HiddenCounts | null = q && !Array.isArray(r.data) && (r.data as any)?.hidden ? ((r.data as any).hidden as HiddenCounts) : null;
      const hiddenLine = formatHiddenLine(searchHidden);
      const hiddenRow = q && hiddenLine
        ? `<div class="mmx-search-hidden text-secondary small mt-2" data-mmx-search-hidden><a href="${esc(toggleHref(url, '/', 'all', 'true'))}" class="link-secondary">${esc(hiddenLine)}</a></div>`
        : '';
      const hasNext = rows.length > pageSize;
      const items = hasNext ? rows.slice(0, pageSize) : rows;
      const facets: Facets = fac.ok
        ? { sources: [], categories: [], uncategorized: 0, kinds: [], routes: [], topTags: [], newTags: [], total: 0, ...(fac.data as Partial<Facets>) }
        : { sources: [], categories: [], uncategorized: 0, kinds: [], routes: [], topTags: [], newTags: [], total: 0 };
      const sourceStatus = new Map<string, { state: 'paused' | 'error' | 'disabled'; tip: string }>();
      if (isAdmin && srcsRes.ok) {
        for (const src of ((srcsRes.data as any)?.sources ?? [])) {
          if (src.last_error) {
            const shortErr = String(src.last_error).replace(/\s+/g, ' ').trim().slice(0, 60);
            const when = src.last_run ? `, ${relativeDate(src.last_run)}` : '';
            sourceStatus.set(src.name, { state: 'error', tip: `Last run failed: ${shortErr}${when}` });
          } else if (!src.enabled) {
            const since = src.last_run ? ` since ${String(src.last_run).slice(11, 16) || relativeDate(src.last_run)}` : '';
            sourceStatus.set(src.name, { state: 'paused', tip: `Paused${since}` });
          }
        }
      }
      const rawTotal = typeof facets.total === 'number' ? facets.total : null;
      const total = rawTotal !== null && q && !showAll && searchHidden ? Math.max(items.length, rawTotal - searchHidden.downvoted) : rawTotal;
      const panelCollapsed = cookie(req, 'mx_panel') === '0';
      const closedSections = new Set(decodeURIComponent(cookie(req, 'mx_panel_sec') ?? '').split(',').filter(Boolean));
      const noticeHtml = renderNotice(this.notices, noticeKey, form, currentUrl);
      const singlePage = pageNum <= 1 && !hasNext && (total === null || total <= pageSize);
      const topPager = paginationBar(url, '/', { page: pageNum, pageSize, count: items.length, hasNext, total }, 'top');
      const bottomPager = paginationBar(url, '/', { page: pageNum, pageSize, count: items.length, hasNext, total }, 'bottom');
      const unreadIds = items.filter(it => !it.read).map(it => it.id);
      const markReadLabel = singlePage ? 'Mark read' : `Mark read (page ${pageNum})`;
      const markReadBtn = () => isAdmin && unreadIds.length
        ? `<form method=post action="/feed/mark-read" class="memex-inline">${hidden(form())}<input type=hidden name=ids value="${unreadIds.join(',')}"><input type=hidden name=back value="${esc(currentUrl)}"><button class="btn btn-outline-secondary btn-sm memex-icon-btn" title="Mark items on this page read">${icon('checks')}${markReadLabel}</button></form>`
        : '';
      const pagerWrap = (bar: string, pos: 'top' | 'bottom') => {
        const mr = pos === 'top' ? markReadBtn() : '';
        if (!bar && !mr) return '';
        return `<div class="d-flex flex-wrap align-items-center justify-content-between gap-2 ${pos === 'top' ? 'mb-2' : 'mt-3'}">${bar}${mr}</div>`;
      };
      const hasFilters = Boolean(q || scope !== DEFAULT_WEB_SCOPE || activeTags.length || activeIdeaId !== null || ['source', 'category', 'kind', 'read', 'starred', 'route', ...(isAdmin ? ['archived'] : [])].some(k => url.searchParams.get(k)));
      const expandBtn = `<button type="button" class="btn btn-ghost-secondary btn-sm btn-icon mmx-tip mmx-panel-expand" data-mmx-panel-toggle aria-expanded="${panelCollapsed ? 'false' : 'true'}" aria-controls="mmx-facets-drawer" aria-label="Show panel" data-tip="Show panel (Ctrl+B)" data-tip-pos="right">${icon('layout-sidebar-left-expand')}</button>`;
      const sourceTitles = new Map<string, string>();
      if (isAdmin && srcsRes.ok) {
        for (const src of ((srcsRes.data as any)?.sources ?? [])) {
          sourceTitles.set(src.name, displaySourceTitle(src.name, src.title));
        }
      }
      for (const b of facets.sources) sourceTitles.set(b.name, displaySourceTitle(b.name, b.title));
      const ideasProposalsCount = await getProposalsCount();
      const activeResearchRuns: ActiveResearchRun[] = researchRunsRes.ok && Array.isArray(researchRunsRes.data)
        ? (researchRunsRes.data as ActiveResearchRun[])
        : [];
      const pendingEstimates: { id: number; cost_usd: number }[] = stRes.ok && Array.isArray((stRes.data as any)?.estimates)
        ? ((stRes.data as any).estimates as { id: number; cost_usd: number }[])
        : [];
      const researchStripHtml = researchRunsStrip(activeResearchRuns, form, currentUrl, { isAdmin, estimates: pendingEstimates });
      const hasFacetEntries = facets.categories.length > 0 || facets.sources.length > 0 || facets.kinds.length > 0 || facets.routes.length > 0
        || (facets.topTags?.length ?? 0) > 0 || (facets.newTags?.length ?? 0) > 0
        || Boolean(ideasTopData?.ideas.length) || Boolean(ideasNewData?.ideas.length)
        || ideasProposalsCount > 0;
      const showFacetPanel = !(q && items.length === 0 && (total === 0 || total === null) && !hasFacetEntries);
      const shell = showFacetPanel
        ? `<div class="mmx-feed-shell${panelCollapsed ? ' mmx-panel-collapsed' : ''}">` +
          facetPanel(url, '/', facets, { isAdmin, sourceStatus, closedSections, panelCollapsed, ideasTop: ideasTopData, ideasNew: ideasNewData, ideasTopPeriod, ideasNewPeriod, activeIdeaId, ideasProposalsCount }) +
          expandBtn +
          `<div class="mmx-feed-main">` +
          noticeHtml +
          filterBar(url, '/', q, isAdmin, order, scope, view, form, recatPerItemUsd, activeIdea, sourceTitles) +
          researchStripHtml +
          pagerWrap(topPager, 'top') +
          hits(items, form, currentUrl, { canVote, isAdmin, q, order, url, hasFilters, scope, view, offset: (pageNum - 1) * pageSize }) +
          hiddenRow +
          pagerWrap(bottomPager, 'bottom') +
          `</div></div>`
        : `<div class="mmx-feed-main">` +
          noticeHtml +
          filterBar(url, '/', q, isAdmin, order, scope, view, form, recatPerItemUsd, activeIdea, sourceTitles) +
          researchStripHtml +
          pagerWrap(topPager, 'top') +
          hits(items, form, currentUrl, { canVote, isAdmin, q, order, url, hasFilters, scope, view, offset: (pageNum - 1) * pageSize }) +
          hiddenRow +
          pagerWrap(bottomPager, 'bottom') +
          `</div>`;
      return P('Feed', shell, 200, '/', false, { hasPanel: showFacetPanel, panelCollapsed, setCookie: setCookies.length ? setCookies : undefined });
    }
    if (path === '/search') {
      const to = url.search ? `/${url.search}` : '/';
      return new Response(null, { status: 302, headers: { location: to } });
    }
    if (path === '/tags') {
      const sortParam = url.searchParams.get('sort') ?? 'count';
      const sort: 'count' | 'name' | 'newest' = sortParam === 'name' || sortParam === 'newest' ? sortParam : 'count';
      const prefix = (url.searchParams.get('prefix') ?? '').trim();
      const pageNum = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
      const pageSize = 50;
      const r = await call('tags', { sort, ...(prefix ? { prefix } : {}), limit: pageSize, offset: (pageNum - 1) * pageSize });
      if (!r.ok) return err(r);
      const d = r.data as { tags: { name: string; count: number; first_seen: string }[]; total: number };
      const hasNext = (pageNum - 1) * pageSize + d.tags.length < d.total;
      const pager = (pos: 'top' | 'bottom') => paginationBar(url, '/tags', { page: pageNum, pageSize, count: d.tags.length, hasNext, total: d.total }, pos);
      return P('Tags', tagsView(url, d, { sort, prefix, pager, relativeDate }), 200, '/tags', true);
    }
    if (path === '/ideas') {
      const period: IdeaPeriod = (parseScope(url.searchParams.get('since')) ?? 'all') as IdeaPeriod;
      const sortParam = url.searchParams.get('sort') ?? 'count';
      const sort: 'count' | 'name' | 'newest' = sortParam === 'name' || sortParam === 'newest' ? sortParam : 'count';
      const state: 'final' | 'archived' = url.searchParams.get('state') === 'archived' ? 'archived' : 'final';
      const tab: 'ideas' | 'suggested' | 'archived' = state === 'archived'
        ? 'archived'
        : url.searchParams.get('tab') === 'suggested'
          ? 'suggested'
          : 'ideas';
      const pageNum = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
      const pageSize = 50;
      const needProposals = isAdmin && tab !== 'archived';
      const [r, stRes, proposalsCount, runRes, propRes, allIdeasRes, sugRes] = await Promise.all([
        call('ideas', { since: period, sort, state, limit: pageSize, offset: (pageNum - 1) * pageSize }),
        isAdmin ? getStatus() : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        getProposalsCount(),
        isAdmin ? call('idea', { action: 'suggest-status' }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        needProposals ? call('idea', { action: 'proposals', limit: 200 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        needProposals ? call('ideas', { state: 'final', limit: 500 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
        needProposals ? call('idea', { action: 'suggestions', limit: 100 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
      ]);
      if (!r.ok) return err(r);
      const data = r.data as IdeaOps['ideas']['answer'];
      const hasNext = (pageNum - 1) * pageSize + data.ideas.length < data.total;
      const pager = (pos: 'top' | 'bottom') => paginationBar(url, '/ideas', { page: pageNum, pageSize, count: data.ideas.length, hasNext, total: data.total }, pos);
      const suggestionsCount = stRes.ok && typeof (stRes.data as any)?.idea_suggestions === 'number' ? (stRes.data as any).idea_suggestions : 0;
      const runStatus = runRes.ok ? (runRes.data as IdeaRunStatus | IdeaRunBusy) : null;
      const propData = propRes.ok ? (propRes.data as IdeaOps['proposals']['answer']) : null;
      const existingIdeas: IdeaBrief[] = allIdeasRes.ok ? (allIdeasRes.data as IdeaOps['ideas']['answer']).ideas : [];
      const draft = this.reviewDrafts.get(noticeKey) ?? null;
      if (draft) this.reviewDrafts.delete(noticeKey);
      const reviewBack = tab === 'suggested' ? '/ideas?tab=suggested' : '/ideas';
      const proposalsHtml = propData && propData.proposals.length > 0
        ? ideaReviewView(propData, existingIdeas, form, draft, {
            backUrl: reviewBack,
            embedded: true,
            heading: `Waiting for you · ${propData.total}`,
            edgeCls: 'mmx-edge-amber',
          })
        : '';
      const sugData = sugRes.ok ? (sugRes.data as IdeaOps['suggestions']['answer']) : null;
      const suggestionsHtml = sugData && sugData.suggestions.length > 0
        ? ideaSuggestionsCard(sugData, form, reviewBack, null)
        : '';
      let doneRunNotice: string | null = null;
      if (runStatus && runStatus.state === 'done' && runStatus.run !== null) {
        const failedDocs = Number(runStatus.documents?.topics?.failed ?? 0) + Number(runStatus.documents?.checking?.failed ?? 0);
        const emptyNew = (runStatus.suggested ?? 0) === 0 && (runStatus.added_to_final ?? 0) === 0;
        if ((emptyNew || failedDocs > 0) && this.seenEmptyRuns.get(noticeKey) !== runStatus.run) {
          this.seenEmptyRuns.set(noticeKey, runStatus.run);
          if (emptyNew && failedDocs > 0) {
            doneRunNotice = `The last suggestion run found no new ideas (${failedDocs} ${failedDocs === 1 ? 'document' : 'documents'} failed and ${failedDocs === 1 ? 'was' : 'were'} left out).`;
          } else if (emptyNew) {
            doneRunNotice = 'The last suggestion run found no new ideas.';
          } else {
            doneRunNotice = `The last suggestion run finished with ${failedDocs} failed ${failedDocs === 1 ? 'document' : 'documents'} (left out).`;
          }
        }
      }
      const noticeHtml = renderNotice(this.notices, noticeKey, form, '/ideas');
      return P('Ideas', noticeHtml + ideasDirectoryView(url, data, { period, sort, state, tab, pager, pageSize, suggestionsCount, proposalsCount, proposalsHtml, suggestionsHtml, runStatus, doneRunNotice, form: isAdmin ? form : undefined }), 200, '/ideas', true);
    }
    if (path === '/ideas/review') {
      const pageSize = 200;
      const pageNum = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
      const [r, allRes] = await Promise.all([
        call('idea', { action: 'proposals', limit: pageSize, offset: (pageNum - 1) * pageSize }),
        call('ideas', { state: 'final', limit: 500 }),
      ]);
      if (!r.ok) return err(r);
      const data = r.data as IdeaOps['proposals']['answer'];
      const existingIdeas: IdeaBrief[] = allRes.ok ? (allRes.data as IdeaOps['ideas']['answer']).ideas : [];
      const draft = this.reviewDrafts.get(noticeKey) ?? null;
      if (draft) this.reviewDrafts.delete(noticeKey);
      const backUrl = pageNum > 1 ? `/ideas/review?page=${pageNum}` : '/ideas/review';
      const hasNext = (pageNum - 1) * pageSize + data.proposals.length < data.total;
      const pager = (pos: 'top' | 'bottom') => paginationBar(url, '/ideas/review', { page: pageNum, pageSize, count: data.proposals.length, hasNext, total: data.total }, pos);
      const noticeHtml = renderNotice(this.notices, noticeKey, form, backUrl);
      return P('Suggested ideas', noticeHtml + ideaReviewView(data, existingIdeas, form, draft, { backUrl, pager, pageSize }), 200, '/ideas', false);
    }
    if (path === '/ideas/suggestions') {
      const ideaParam = url.searchParams.get('idea');
      const filterIdeaId = ideaParam && /^\d+$/.test(ideaParam) ? Number(ideaParam) : undefined;
      const [r, ideaRes] = await Promise.all([
        call('idea', { action: 'suggestions', ...(filterIdeaId ? { id: filterIdeaId } : {}), limit: 100 }),
        filterIdeaId ? call('idea', { action: 'get', id: filterIdeaId, limit: 1 }) : Promise.resolve<ApiResult | null>(null),
      ]);
      if (!r.ok) return err(r);
      const filterIdea = ideaRes?.ok ? { id: filterIdeaId!, name: (ideaRes.data as IdeaOps['get']['answer']).idea.name } : null;
      const backUrl = filterIdea ? `/ideas/suggestions?idea=${filterIdea.id}` : '/ideas/suggestions';
      const noticeHtml = renderNotice(this.notices, noticeKey, form, backUrl);
      return P('Suggested documents', noticeHtml + ideaSuggestionsCard(r.data as IdeaOps['suggestions']['answer'], form, backUrl, filterIdea), 200, '/ideas', false);
    }
    const ideaMatch = path.match(/^\/ideas\/(\d+)$/);
    if (ideaMatch) {
      const id = Number(ideaMatch[1]);
      const period: IdeaPeriod = (parseScope(url.searchParams.get('since')) ?? 'all') as IdeaPeriod;
      const pageNum = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
      const pageSize = 50;
      const [r, allRes, sugRes] = await Promise.all([
        call('idea', { action: 'get', id, since: period, limit: pageSize, offset: (pageNum - 1) * pageSize }),
        call('ideas', { state: 'final', limit: 500 }),
        call('idea', { action: 'suggestions', id, limit: 1 }),
      ]);
      if (!r.ok) return err(r);
      const data = r.data as IdeaOps['get']['answer'];
      const allIdeas: IdeaBrief[] = allRes.ok ? (allRes.data as IdeaOps['ideas']['answer']).ideas : [];
      const suggestionsCount = sugRes.ok ? Number((sugRes.data as IdeaOps['suggestions']['answer']).total ?? 0) : 0;
      const totalDocs = data.idea.count;
      const hasNext = (pageNum - 1) * pageSize + data.documents.length < totalDocs;
      const pager = (pos: 'top' | 'bottom') => paginationBar(url, `/ideas/${id}`, { page: pageNum, pageSize, count: data.documents.length, hasNext, total: totalDocs }, pos);
      const noticeHtml = renderNotice(this.notices, noticeKey, form, `/ideas/${id}`);
      return P(data.idea.name, noticeHtml + ideaDetailView(url, data, { period, pager, pageSize, kindIcon, form, allIdeas, suggestionsCount }), 200, '/ideas', false);
    }
    const rwStatus = path.match(/^\/item\/(\d+)\/rewrite-status$/);
    if (rwStatus) {
      const id = Number(rwStatus[1]);
      const r = await call('rewrite', { action: 'estimate', id });
      const jh = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
      if (!r.ok) return new Response(JSON.stringify({ state: 'error', message: r.message }), { status: r.error === 'denied' ? 403 : r.error === 'not-found' ? 404 : 400, headers: jh });
      const d = r.data as RewriteEstimate;
      if (d.pending) return new Response(JSON.stringify({ state: 'pending', jobState: d.pending.state }), { status: 200, headers: jh });
      if (d.rewrite && !d.stale) return new Response(JSON.stringify({ state: 'done', rewrite_id: d.rewrite }), { status: 200, headers: jh });
      return new Response(JSON.stringify({ state: 'idle' }), { status: 200, headers: jh });
    }
    const delGet = path.match(/^\/item\/(\d+)\/delete$/);
    if (delGet) {
      if (!isAdmin) return P('Not possible', '<div class="alert alert-danger" role="alert">purge is not allowed for your role</div>', 403, '/', true);
      const id = Number(delGet[1]);
      const r = await call('get', { id });
      if (!r.ok) return err(r);
      const back = safeLocalBack(url.searchParams.get('back') ?? refererBack(req, url, `/item/${id}`) ?? this.lastLists.get(noticeKey), '/');
      return P('Delete item', deleteConfirmView(r.data as any, form, back), 200, '/', true);
    }
    const it = path.match(/^\/item\/(\d+)(\/original)?$/);
    if (it) {
      const id = Number(it[1]);
      if (it[2]) {
        const r = await call('original', { id });
        if (!r.ok) return err(r);
        const d = r.data as any;
        return new Response(d.text ?? `(binary, ${d.size} bytes)`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'no-store' } });
      }
      const r = await call('get', { id });
      if (!r.ok) return err(r);
      const item = r.data as any;
      if (!item.state?.read) {
        await call('mark', { id, read: true }).catch(() => {});
        if (!item.state) item.state = {};
        item.state.read = true;
      }
      const rawCites: any[] = Array.isArray(item.references) && item.references.length
        ? item.references
        : (Array.isArray(item.extra?.citations) ? item.extra.citations : []);
      const citeIds: number[] = [...new Set(
        rawCites
          .flatMap(c => {
            const ids: number[] = [];
            if (typeof c?.url === 'string') {
              const m = /^memex:item\/(\d+)$/.exec(c.url);
              if (m) ids.push(Number(m[1]));
            }
            if (Number.isSafeInteger(Number(c?.item_id)) && Number(c?.item_id) > 0) ids.push(Number(c.item_id));
            return ids;
          }),
      )].slice(0, 50);
      const rwMeta = rewriteMetaOf(item.extra);
      const replacedBy = replacedByRewriteId(item.extra);
      const replacedByReport = item.extra?.replaced_kind === 'report' && Number.isSafeInteger(Number(item.extra?.replaced_by)) && Number(item.extra?.replaced_by) > 0
        ? Number(item.extra.replaced_by)
        : null;
      const rewriteFormOpen = url.searchParams.get('rewrite') === '1';
      const reqLengthRaw = url.searchParams.get('length') ?? '';
      const reqLength = isLength(reqLengthRaw) ? reqLengthRaw : undefined;
      const reqLang = (url.searchParams.get('lang') ?? '').trim().toLowerCase() || undefined;
      const waitingEstId = item.extra?.research?.state === 'waiting' && Number(item.extra?.research?.estimate) > 0
        ? Number(item.extra.research.estimate)
        : null;
      const [rel, runs, dups, parentRuns, parentItemRes, citedRes, rwEstRes, rwOrigRes, rwTargetRes, stRes, repTargetRes] = await Promise.all([
        call('related', { id }),
        call('runs', { id }),
        call('duplicates', { id }),
        item.kind === 'report' && item.parent_id ? call('runs', { id: item.parent_id }) : Promise.resolve(null),
        item.parent_id ? call('get', { id: item.parent_id }) : Promise.resolve(null),
        Promise.all(citeIds.map(async cid => [cid, await call('get', { id: cid })] as const)),
        isAdmin ? call('rewrite', { action: 'estimate', id, ...(rewriteFormOpen && reqLength ? { length: reqLength } : {}), ...(rewriteFormOpen && reqLang ? { lang: reqLang } : {}) }) : Promise.resolve(null),
        rwMeta ? call('get', { id: rwMeta.of }) : Promise.resolve(null),
        replacedBy ? call('get', { id: replacedBy }) : Promise.resolve(null),
        isAdmin && waitingEstId ? getStatus() : Promise.resolve(null),
        replacedByReport ? call('get', { id: replacedByReport }) : Promise.resolve(null),
      ]);
      const replacedReport = replacedByReport
        ? { id: replacedByReport, title: repTargetRes?.ok ? displayItemTitle(repTargetRes.data) : null }
        : null;
      let deepPending: { estimate: number; costLabel: string } | null = null;
      if (isAdmin && waitingEstId) {
        const estRow = stRes?.ok ? ((stRes.data as any)?.estimates ?? []).find((x: any) => Number(x.id) === waitingEstId) : null;
        if (estRow) {
          deepPending = { estimate: waitingEstId, costLabel: upTo(Number(estRow.cost_usd ?? 0)) };
        }
      }
      const rewriteEst = rwEstRes?.ok ? (rwEstRes.data as RewriteEstimate) : null;
      if (url.searchParams.get('rewriting') === '1' && rewriteEst?.rewrite && !rewriteEst.stale && !rewriteEst.pending) {
        return redirect(`/item/${rewriteEst.rewrite}`);
      }
      const rewriteOrigTitle = rwOrigRes?.ok ? displayItemTitle(rwOrigRes.data) : null;
      const rewriteTargetTitle = rwTargetRes?.ok ? displayItemTitle(rwTargetRes.data) : null;
      const parentTitle = parentItemRes?.ok ? displayItemTitle(parentItemRes.data) : null;
      const citedItems = new Map<number, { title: string; excerpt: string } | null>();
      for (const [cid, res] of citedRes) {
        if (!res.ok) { citedItems.set(cid, null); continue; }
        const d = res.data as any;
        const rawText = String(d.extra?.enrich?.summarize?.summary || d.body || '').replace(/\s+/g, ' ').trim();
        const excerpt = rawText.length > 240 ? `${rawText.slice(0, 239)}…` : rawText;
        citedItems.set(cid, { title: String(d.title || `#${cid}`), excerpt });
      }
      const parentRunList: any[] = parentRuns?.ok && Array.isArray(parentRuns.data) ? (parentRuns.data as any[]) : [];
      const reportRun = parentRunList.find(x => x.report_item === item.id) ?? null;
      const earlierReports = item.kind === 'report'
        ? parentRunList
            .filter(x => x.report_item !== null && Number(x.report_item) !== item.id)
            .map(x => ({
              id: Number(x.report_item),
              title: typeof x.report_title === 'string' && x.report_title ? x.report_title : null,
              date: shortMonthDay(x.finished_at || x.report_created_at || x.created_at),
            }))
        : [];
      const [cr, gr, ideasRes] = await Promise.all([
        call('categories'),
        isAdmin ? call('groups', { item: id }) : Promise.resolve(null),
        isAdmin ? call('ideas', { state: 'final', limit: 500 }) : Promise.resolve<ApiResult>({ ok: false, error: 'denied', message: '' }),
      ]);
      const catList = Object.keys(cr.ok ? (cr.data as any).categories : DEFAULT_LABELS.category);
      const existingIdeas: IdeaBrief[] = ideasRes.ok ? (ideasRes.data as IdeaOps['ideas']['answer']).ideas : [];
      const unsharedCites = Number(url.searchParams.get('unshared_cites') ?? '0');
      const sharedGroup = url.searchParams.get('shared_group') ?? '';
      const shareWarn = unsharedCites > 0 && sharedGroup
        ? `This report cites ${unsharedCites} private item${unsharedCites === 1 ? '' : 's'} not shared with group ${sharedGroup}; their excerpts stay hidden, but the report text may summarize them.`
        : undefined;
      const itemGroups = gr?.ok ? { shared: (gr.data as any).groups as string[], all: ((gr.data as any).all as any[]).map((x: any) => x.name as string), warning: shareWarn } : null;
      const itemTitle = displayItemTitle(item);
      const backUrl = safeLocalBack(url.searchParams.get('back') ?? refererBack(req, url, `/item/${id}`) ?? this.lastLists.get(noticeKey), '/');
      const noticeHtml = renderNotice(this.notices, noticeKey, form, `/item/${id}`);
      const pendingDraft = this.ideaDrafts.get(noticeKey);
      const ideaDraft = pendingDraft?.itemId === id ? (this.ideaDrafts.delete(noticeKey), pendingDraft.draft) : null;
      const view: FeedView = parseView(cookie(req, 'mx_view')) ?? 'cards';
      const rewriteCtx: ItemRewriteCtx = {
        est: rewriteEst,
        canRewrite: Boolean(rwEstRes?.ok),
        formOpen: rewriteFormOpen,
        error: url.searchParams.get('rewrite_err') ?? undefined,
        origTitle: rewriteOrigTitle,
        targetTitle: rewriteTargetTitle,
      };
      return P(itemTitle, noticeHtml + itemView(item, rel.ok ? rel.data as any[] : [], runs.ok ? runs.data as any[] : [], form, reportRun, dups.ok ? dups.data as any[] : [], citedItems, catList, { isAdmin, canVote, view }, itemGroups, backUrl, parentTitle, existingIdeas, ideaDraft, rewriteCtx, deepPending, { earlierReports, replacedReport }), 200, '/', true);
    }
    if (path === '/add') {
      const cr = await call('categories');
      const cats = cr.ok ? (cr.data as any).categories : DEFAULT_LABELS.category;
      const pre = (url.searchParams.get('text') ?? '').slice(0, 2000);   // Refine on the strip: the request's words
      const refine = /^\d+$/.test(url.searchParams.get('refine') ?? '');  // research intent: Research is the primary
      return P('Add', addView(form, { ...(pre ? { text: pre } : {}), refine }, cats), 200, '/add');
    }
    if (path === '/confirm') {
      const [st, sug, held, catSug, runs] = await Promise.all([
        getStatus(),
        call('suggestions'),
        call('held'),
        isAdmin ? call('categorysuggest') : Promise.resolve(null),
        call('research-runs', { limit: 50 }),
      ]);
      if (!st.ok) return err(st);
      const noticeHtml = renderNotice(this.notices, noticeKey, form, '/confirm');
      return P('To confirm', noticeHtml + confirmView(
        st.data as any,
        sug.ok ? sug.data as any[] : [],
        held.ok ? held.data as any[] : [],
        form,
        catSug?.ok ? catSug.data as SuggestSummary : null,
        runs.ok ? (runs.data as ActiveResearchRun[]).filter(r => r.state === 'choose') : [],
      ), 200, '/confirm');
    }
    if (path === '/sources') {
      const r = await call('sources');
      return r.ok ? P('Sources', sourcesView(r.data as any, form), 200, '/sources') : err(r);
    }
    const smGet = path.match(/^\/sources\/([^/]+)$/);
    if (smGet) {
      let name: string;
      try { name = decodeURIComponent(smGet[1]); } catch { return P('Not found', '<div class="alert alert-warning" role="alert">Invalid source name.</div>', 400, '/sources'); }
      const [r, gr, cr] = await Promise.all([call('sources'), call('groups', { source: name }), call('categories')]);
      if (!r.ok) return err(r);
      const src = ((r.data as any).sources ?? []).find((x: any) => x.name === name);
      if (!src) return P('Not found', `<div class="alert alert-warning" role="alert">No source <strong>${esc(name)}</strong>. <a href="/sources" class="alert-link">Back to sources</a></div>`, 404, '/sources');
      const srcGroups = gr.ok ? { shared: (gr.data as any).groups as string[], all: ((gr.data as any).all as any[]).map((x: any) => x.name as string) } : null;
      const knownCats: Record<string, string> = cr.ok && (cr.data as any)?.categories ? (cr.data as any).categories : {};
      const appliedParam = url.searchParams.get('cats_applied');
      const appliedCount = appliedParam !== null && /^\d+$/.test(appliedParam) ? Number(appliedParam) : null;
      const cleared = url.searchParams.get('cats_cleared') === '1';
      const extSkippedParam = url.searchParams.get('ext_skipped');
      const extSkippedCount = extSkippedParam !== null && /^\d+$/.test(extSkippedParam) ? Number(extSkippedParam) : null;
      return P(`Edit source: ${src.name}`, sourceEditView(src, form, srcGroups, { knownCats, appliedCount, cleared, extSkippedCount }), 200, '/sources', true);
    }
    if (path === '/config/categories/suggest') {
      if (!isAdmin) return err({ ok: false, error: 'denied', message: `categoryproposals is not allowed for ${s.who?.role ?? 'user'}` });
      const [pr, sug, expSug] = await Promise.all([call('categoryproposals'), call('categorysuggest'), call('categorysuggest', { mode: 'expand' })]);
      if (!pr.ok && pr.error === 'denied') return err(pr);
      return P('Category proposals', proposalsView(
        pr.ok ? pr.data as ProposalsData : null,
        form,
        { suggest: sug.ok ? sug.data as SuggestSummary : null, expandSuggest: expSug.ok ? expSug.data as SuggestSummary : null },
      ), 200, '/config/categories');
    }
    if (path === '/config/categories') {
      const [r, st, sug, expSug, fac] = await Promise.all([call('categories'), call('recatstatus'), call('categorysuggest'), call('categorysuggest', { mode: 'expand' }), call('facets')]);
      if (!r.ok) return err(r);
      const d = r.data as any;
      const suggest = sug.ok ? sug.data as SuggestSummary : null;
      const expandSuggest = expSug.ok ? expSug.data as SuggestSummary : null;
      const uncat = suggest ? suggest.uncategorized : (fac.ok ? Number((fac.data as any)?.uncategorized ?? 0) : 0);
      const topCards = recatActionsCard(form, {
        uncategorized: uncat,
        suggest,
        expandSuggest,
        notice: url.searchParams.get('recat_note') ?? undefined,
        error: url.searchParams.get('recat_err') ?? undefined,
      }) + (st.ok ? recatProgressCard(st.data as RecatStatus, form) : '');
      return P('Categories', topCards + categoriesView(d.yaml, form, { saved: url.searchParams.get('saved') === '1', isDefault: d.is_default, count: Object.keys(d.categories ?? {}).length }), 200, '/config/categories');
    }
    if (path === '/config/limit') {
      if (s.who?.role !== 'admin') return err({ ok: false, error: 'denied', message: 'the daily limit is set by an admin' });
      const r = await call('usage', { days: 1 });
      if (!r.ok) return err(r);
      const q = url.searchParams;
      return P('Daily limit', limitView(r.data as any, form, { saved: q.get('saved') === '1', error: q.get('err') ?? undefined, draft: q.get('err') ? q.get('usd') ?? '' : undefined }), 200, '/config/limit');
    }
    if (path === '/status') {
      const r = await getStatus();
      if (!r.ok) return err(r);
      const admin = s.who?.role === 'admin';
      const usage = admin ? await call('usage', { days: 7 }) : null;
      return P('Status', statusView(r.data, usage?.ok ? usage.data : null, admin, form), 200, '/status');
    }
    if (path === '/me') {
      const [r, langRes] = await Promise.all([
        call('help'),
        canVote ? call('settings', { action: 'languages' }) : Promise.resolve(null),
      ]);
      if (!r.ok) return err(r);
      s.who = whoOf(r.data) ?? s.who;   // the shell refreshes here; elsewhere it shows what sign-in read
      this.sessions.refresh(sid!, s.who);
      const langHtml = langRes?.ok
        ? languagesCard((langRes.data as { languages?: string[] })?.languages ?? [], form, {
            saved: url.searchParams.get('saved') === 'languages',
            error: url.searchParams.get('lang_err') ?? undefined,
          })
        : '';
      return P('Account', langHtml + meView(r.data as any), 200, '/me', true);
    }
    if (path === '/groups') {
      const [gr, pr, sr] = await Promise.all([call('groups'), call('principals'), call('sources')]);
      if (!gr.ok) return err(gr);
      return P('Groups', groupsView(gr.data as any[], pr.ok ? pr.data as any[] : [], sr.ok ? ((sr.data as any).sources ?? []) : [], form), 200, '/groups');
    }
    if (path === '/users') {
      const [r, ag, gr] = await Promise.all([call('principals'), call('agent', { action: 'list' }), call('groups')]);
      const bus = ag.ok ? { grants: ag.data as any[], groups: gr.ok ? (gr.data as any[]).map(g => String(g.name)) : [] } : undefined;
      return r.ok ? P('Users', usersView(r.data as any[], form, this.names, bus), 200, '/users') : err(r);
    }
    if (path === '/users/audit') {
      const before = Number(url.searchParams.get('before'));
      const r = await call('audit', { limit: 50, ...(Number.isInteger(before) && before > 0 ? { before } : {}) });
      return r.ok ? P('Audit log', auditView(r.data as any[], 50), 200, '/users', true) : err(r);
    }
    return null;
  };

  private mintConfirmToken(sid: string, op: string, args: Record<string, unknown>): string {
    const tok = randomBytes(16).toString('hex');
    this.confirmTokens.set(tok, { sid, op, args, ts: this.now() });
    if (this.confirmTokens.size > 500) { const it = this.confirmTokens.keys().next(); if (!it.done) this.confirmTokens.delete(it.value); }
    return tok;
  }

  private redeemConfirmToken(tok: string, sid: string): { op: string; args: Record<string, unknown> } | null {
    const c = this.confirmTokens.get(tok);
    if (!c) return null;
    if (c.sid !== sid) return null;
    if (this.now() - c.ts > WEBMCP_PENDING_TTL_MS) { this.confirmTokens.delete(tok); return null; }
    this.confirmTokens.delete(tok);
    return { op: c.op, args: c.args };
  }

  private sweepWebmcpPending(): void {
    const now = this.now();
    for (const [id, entry] of this.webmcpPending) {
      if (entry.state === 'waiting' && !entry.inFlight && now > entry.expiresAt) {
        entry.state = 'expired';
        this.confirmTokens.delete(entry.token);
      }
      if (entry.state !== 'waiting' && !entry.inFlight && now - entry.createdAt > WEBMCP_RESULT_TTL_MS) {
        this.webmcpPending.delete(id);
      }
    }
  }

  private createWebmcpPending(
    sid: string,
    op: 'research' | 'rewrite' | 'ask',
    goArgs: Record<string, unknown>,
    summary: string,
    estimate: string,
    formToken: string,
  ): WebmcpPending {
    this.sweepWebmcpPending();
    const now = this.now();
    const token = this.mintConfirmToken(sid, op, goArgs);
    const id = randomBytes(16).toString('hex');
    const entry: WebmcpPending = {
      id,
      sid,
      op,
      token,
      formToken,
      summary,
      estimate,
      createdAt: now,
      expiresAt: now + WEBMCP_PENDING_TTL_MS,
      state: 'waiting',
    };
    this.webmcpPending.set(id, entry);
    if (this.webmcpPending.size > 500) {
      const it = this.webmcpPending.keys().next();
      if (!it.done) {
        const oldest = this.webmcpPending.get(it.value);
        if (oldest) this.confirmTokens.delete(oldest.token);
        this.webmcpPending.delete(it.value);
      }
    }
    return entry;
  }

  private listPendingForSession(sid: string): WebmcpPending[] {
    this.sweepWebmcpPending();
    const out: WebmcpPending[] = [];
    for (const entry of this.webmcpPending.values()) {
      if (entry.sid === sid && entry.state === 'waiting' && !entry.inFlight) out.push(entry);
    }
    return out;
  }

  private clearWebmcpPending(sid: string): void {
    for (const [id, entry] of this.webmcpPending) {
      if (entry.sid === sid) {
        this.confirmTokens.delete(entry.token);
        this.webmcpPending.delete(id);
      }
    }
  }

  private handleWebMCPPending(sid: string): Response {
    if (!this.webmcp) return jsonResponse(403, { ok: false, error: 'disabled', message: 'WebMCP is off' });
    const now = this.now();
    const items = this.listPendingForSession(sid).map(p => ({
      id: p.id,
      op: p.op,
      summary: p.summary,
      estimate: p.estimate,
      expires_in_s: Math.max(0, Math.ceil((p.expiresAt - now) / 1000)),
      _f: p.formToken,
    }));
    return jsonResponse(200, { ok: true, pending: items });
  }

  private async handleWebMCPConfirm(
    req: Request,
    sid: string,
    v: (k: string) => string | undefined,
    call: (op: string, args?: Record<string, unknown>) => Promise<ApiResult>,
    noticeKey: string,
  ): Promise<Response> {
    const wantsJson = (req.headers.get('accept') ?? '').includes('application/json');
    const back = safeLocalBack(v('back'), '/');
    const reply = (status: number, body: Record<string, unknown>, notice?: Notice) => {
      if (wantsJson) return jsonResponse(status, body);
      if (notice) this.notices.set(noticeKey, notice);
      return redirect(back);
    };
    if (!this.webmcp) return reply(403, { ok: false, error: 'disabled', message: 'WebMCP is off' }, { kind: 'error-html', html: 'WebMCP is off.' });
    const pendingId = (v('pending') ?? '').trim();
    const action = v('action') === 'cancel' ? 'cancel' : 'confirm';
    this.sweepWebmcpPending();
    const entry = pendingId ? this.webmcpPending.get(pendingId) : undefined;
    if (!entry || entry.sid !== sid) {
      return reply(404, { ok: false, error: 'not-found', message: 'pending confirmation not found' }, { kind: 'error-html', html: 'Pending confirmation not found.' });
    }
    if (entry.inFlight) {
      return reply(409, { ok: false, error: 'conflict', state: 'waiting', message: 'confirmation already in progress' }, { kind: 'info', text: 'Confirmation is already running.' });
    }
    if (entry.state === 'expired') {
      return reply(410, { ok: false, error: 'expired', state: 'expired', message: 'confirmation expired' }, { kind: 'error-html', html: 'That confirmation expired.' });
    }
    if (entry.state !== 'waiting') {
      return reply(409, { ok: false, error: 'conflict', state: entry.state, message: `already ${entry.state}` }, { kind: 'info', text: `Already ${entry.state}.` });
    }
    if (action === 'cancel') {
      entry.state = 'cancelled';
      this.confirmTokens.delete(entry.token);
      return reply(200, { ok: true, state: 'cancelled', pending: entry.id }, { kind: 'info', text: `Cancelled ${entry.op}.` });
    }
    const c = this.redeemConfirmToken(entry.token, sid);
    if (!c) {
      entry.state = 'expired';
      return reply(403, { ok: false, error: 'denied', state: 'expired', message: 'invalid or expired confirmation' }, { kind: 'error-html', html: 'Confirmation expired or already used.' });
    }
    entry.inFlight = true;
    try {
      const goArgs = c.op === 'rewrite' ? { ...c.args, action: 'go' } : c.args;
      const r = await call(c.op, goArgs);
      entry.state = 'confirmed';
      if (!r.ok) {
        entry.error = { error: r.error, message: r.message };
        return reply(200, { ok: false, state: 'confirmed', pending: entry.id, error: r.error, message: r.message }, { kind: 'error-html', html: esc(`${entry.op} failed: ${r.message}`) });
      }
      entry.result = webmcpOutput(c.op, r.data);
      return reply(200, { ok: true, state: 'confirmed', pending: entry.id, data: entry.result }, { kind: 'info', text: `Confirmed ${entry.op}.` });
    } finally {
      entry.inFlight = false;
    }
  }

  private async handleWebMCP(
    req: Request,
    sid: string,
    call: (op: string, args?: Record<string, unknown>) => Promise<ApiResult>,
    form: () => string,
  ): Promise<Response> {
    if (!this.webmcp) return jsonResponse(403, { ok: false, error: 'disabled', message: 'WebMCP is off' });
    const ct = req.headers.get('content-type');
    if (!ct || !ct.includes('application/json')) return jsonResponse(400, { ok: false, error: 'bad-request', message: 'content-type must be application/json' });
    const origin = req.headers.get('origin');
    const fetchSite = req.headers.get('sec-fetch-site');
    if (fetchSite && fetchSite !== 'same-origin') return jsonResponse(403, { ok: false, error: 'denied', message: 'cross-origin request refused' });
    if (origin) {
      const u = URL.parse(origin);
      const reqHost = req.headers.get('host');
      if (u && reqHost && u.host !== reqHost) return jsonResponse(403, { ok: false, error: 'denied', message: 'origin mismatch' });
    }
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return jsonResponse(400, { ok: false, error: 'bad-request', message: 'body is not JSON' }); }
    const raw = (body.args && typeof body.args === 'object' ? body.args : {}) as Record<string, unknown>;
    // M49: paid tools cannot be confirmed by the agent — only by a click in the page
    if (body.confirm !== undefined || raw.confirm !== undefined) {
      return jsonResponse(403, { ok: false, error: 'denied', message: 'paid actions must be confirmed in the page' });
    }
    // Read-only status poll for a pending confirmation; never confirms
    const pendingId = typeof body.pending === 'string' ? body.pending.trim()
      : (typeof raw.pending === 'string' ? raw.pending.trim() : '');
    if (pendingId) {
      this.sweepWebmcpPending();
      const entry = this.webmcpPending.get(pendingId);
      const opFilter = typeof body.op === 'string' ? body.op : '';
      if (!entry || entry.sid !== sid || (opFilter && opFilter !== 'status' && opFilter !== entry.op)) {
        return jsonResponse(404, { ok: false, error: 'not-found', message: 'unknown pending id' });
      }
      if (entry.inFlight || entry.state === 'waiting') {
        return jsonResponse(200, { ok: true, state: 'waiting', pending: entry.id });
      }
      if (entry.state === 'cancelled' || entry.state === 'expired') {
        return jsonResponse(200, { ok: true, state: entry.state, pending: entry.id });
      }
      if (entry.error) {
        return jsonResponse(200, { ok: false, state: 'confirmed', pending: entry.id, error: entry.error.error, message: entry.error.message });
      }
      return jsonResponse(200, { ok: true, state: 'confirmed', pending: entry.id, data: entry.result });
    }
    const op = String(body.op ?? '');
    if (!WEBMCP_OPS.has(op)) return jsonResponse(400, { ok: false, error: 'bad-request', message: `unknown op: ${op}` });
    const args = webmcpArgs(op, raw);
    // D74: ask is two-step in core (estimate → go); chain them server-side
    if (op === 'ask') {
      const est = await call('ask', { question: args.question });
      if (!est.ok) return jsonResponse(est.error === 'denied' ? 403 : est.error === 'not-found' ? 404 : 400, { ok: false, error: est.error, message: est.message });
      const ed = est.data as Record<string, unknown>;
      if (!ed.pending_id) return jsonResponse(200, { ok: true, data: webmcpOutput(op, ed) });
      const go = await call('ask', { action: 'go', pending_id: ed.pending_id });
      if (!go.ok) return jsonResponse(go.error === 'denied' ? 403 : 400, { ok: false, error: go.error, message: go.message });
      return jsonResponse(200, { ok: true, data: webmcpOutput(op, go.data) });
    }
    // D74: rewrite is two-step in core (estimate → go); chain them server-side
    if (op === 'rewrite') {
      const est = await call('rewrite', { id: args.id, action: 'estimate' });
      if (!est.ok) return jsonResponse(est.error === 'not-found' ? 404 : 400, { ok: false, error: est.error, message: est.message });
      const ed = est.data as Record<string, unknown>;
      if (!ed.eligible) return jsonResponse(200, { ok: true, state: 'ineligible', reason: ed.reason, id: ed.id });
      const go = await call('rewrite', { id: args.id, action: 'go' });
      if (!go.ok) return jsonResponse(go.error === 'not-found' ? 404 : 400, { ok: false, error: go.error, message: go.message });
      return jsonResponse(200, { ok: true, data: webmcpOutput(op, go.data) });
    }
    if (op === 'research' && args.deep) {
      // deep research: server may return pending — keep page-click confirm
      const r = await call(op, args);
      if (!r.ok) return jsonResponse(r.error === 'not-found' ? 404 : r.error === 'denied' ? 403 : 400, { ok: false, error: r.error, message: r.message });
      const d = r.data as Record<string, unknown>;
      if (d.pending_id || d.estimate || d.confirm) {
        const p = this.createWebmcpPending(sid, 'research', { id: args.id, deep: true }, `Item #${args.id}`, 'Deep research · uses AI budget', form());
        return jsonResponse(200, { ok: true, state: 'confirm-in-page', pending: p.id, op, id: args.id, deep: true });
      }
      return jsonResponse(200, { ok: true, data: webmcpOutput(op, r.data) });
    }
    const r = await call(op, args);
    if (!r.ok) return jsonResponse(r.error === 'denied' ? 403 : r.error === 'not-found' ? 404 : 400, { ok: false, error: r.error, message: r.message });
    return jsonResponse(200, { ok: true, data: webmcpOutput(op, r.data) });
  }

  private async handleItemChat(
    req: Request,
    sid: string,
    call: (op: string, args?: Record<string, unknown>) => Promise<ApiResult>,
    itemId: number,
    turnSave: number | null,
  ): Promise<Response> {
    // CSRF checks for state-changing requests
    if (req.method === 'POST' || req.method === 'DELETE') {
      const fetchSite = req.headers.get('sec-fetch-site');
      if (fetchSite && fetchSite !== 'same-origin') return jsonResponse(403, { ok: false, error: 'denied', message: 'cross-origin request refused' });
      const origin = req.headers.get('origin');
      if (origin) {
        const u = URL.parse(origin);
        const reqHost = req.headers.get('host');
        if (u && reqHost && u.host !== reqHost) return jsonResponse(403, { ok: false, error: 'denied', message: 'origin mismatch' });
      }
    }
    if (req.method === 'POST') {
      const ct = req.headers.get('content-type');
      if (!ct || !ct.includes('application/json')) return jsonResponse(400, { ok: false, error: 'bad-request', message: 'content-type must be application/json' });
    }
    if (turnSave !== null) {
      if (req.method !== 'POST') return jsonResponse(405, { ok: false, error: 'bad-request', message: 'use POST' });
      const r = await call('chatsave', { id: itemId, turn: turnSave });
      if (!r.ok) return jsonResponse(r.error === 'not-found' ? 404 : 400, { ok: false, error: r.error, message: r.message });
      return jsonResponse(200, { ok: true, data: r.data });
    }
    if (req.method === 'GET') {
      const r = await call('chathistory', { id: itemId });
      if (!r.ok) return jsonResponse(r.error === 'not-found' ? 404 : 400, { ok: false, error: r.error, message: r.message });
      const hist = r.data as Record<string, any>;
      if (Array.isArray(hist.turns)) {
        for (const t of hist.turns) {
          if (t.role !== 'user' && t.text) t.html = renderMarkdown(String(t.text));
        }
      }
      return jsonResponse(200, { ok: true, data: hist });
    }
    if (req.method === 'DELETE') {
      const r = await call('chatclear', { id: itemId });
      if (!r.ok) return jsonResponse(r.error === 'not-found' ? 404 : 400, { ok: false, error: r.error, message: r.message });
      return jsonResponse(200, { ok: true, data: r.data });
    }
    if (req.method !== 'POST') return jsonResponse(405, { ok: false, error: 'bad-request', message: 'use POST, GET or DELETE' });
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return jsonResponse(400, { ok: false, error: 'bad-request', message: 'body is not JSON' }); }
    const args: Record<string, unknown> = { id: itemId };
    if (typeof body.text === 'string' && body.text.trim()) args.text = body.text.trim();
    if (typeof body.action === 'string') args.action = body.action;
    if (!args.text && !args.action) return jsonResponse(400, { ok: false, error: 'bad-request', message: 'text or action is required' });
    const r = await call('chatitem', args);
    if (!r.ok) return jsonResponse(r.error === 'denied' ? 403 : r.error === 'not-found' ? 404 : 400, { ok: false, error: r.error, message: r.message });
    const d = r.data as Record<string, any>;
    if (d.turn?.text) d.turn.html = renderMarkdown(String(d.turn.text));
    return jsonResponse(200, { ok: true, data: d });
  }

  private async login(req: Request, theme: ResolvedTheme = { pref: 'auto' }): Promise<Response> {
    const fd = await req.formData().catch(() => null);
    const token = String(fd?.get('token') ?? '').trim();
    if (!/^(?:mmx|mx)_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}$/.test(token)) return authPage('Sign in', '<div class="alert alert-danger" role="alert">That is not a memex token.</div>' + loginForm(), 401, { version: this.version, hostname: this.host, theme });
    const hash = sha256(token);
    const r = await this.relay(hash, 'web', 'help', {});
    if (!r.ok) return authPage('Sign in', '<div class="alert alert-danger" role="alert">Token refused.</div>' + loginForm(), 401, { version: this.version, hostname: this.host, theme });
    const who = whoOf(r.data);
    if (who?.role === 'reader' || who?.role === 'capture') {
      return authPage('Sign in', '<div class="alert alert-danger" role="alert">This token is not for the web screens.</div>' + loginForm(), 403, { version: this.version, hostname: this.host, theme });
    }
    const sid = randomBytes(24).toString('base64url');
    this.sessions.add(sid, hash, who);
    return redirect('/', `mx_s=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${this.secureCookie ? '; Secure' : ''}`);
  }

  private err(
    r: ApiResult,
    P: (title: string, body: string, status?: number) => Response | Promise<Response> = page,
    backHref = '/',
    retryHref: string | null = null,
    reqPath = '',
  ): Response | Promise<Response> {
    if (r.ok) return P('OK', '');
    if (r.message === 'no valid token') return redirect('/login');
    const status = r.error === 'denied' ? 403 : r.error === 'not-found' ? 404 : r.error === 'bad-request' ? 400 : 500;
    let title = 'Something went wrong';
    let headline = 'Try again in a moment.';
    if (status === 404) {
      const itemM = r.message.match(/^no item (\d+)$/i);
      const srcM = r.message.match(/^no source (.+)$/i);
      if (itemM) {
        title = 'Item not found';
        headline = `We couldn't find item ${itemM[1]}.`;
      } else if (srcM) {
        title = 'Source not found';
        headline = `We couldn't find source ${srcM[1]}.`;
      } else {
        title = 'Not found';
        headline = "We couldn't find that.";
      }
    } else if (status === 403) {
      title = 'Access denied';
      if (/\bis not allowed\b/i.test(r.message)) {
        const screenName =
          reqPath.startsWith('/sources') ? 'Sources'
          : reqPath.startsWith('/users/audit') ? 'Audit log'
          : reqPath.startsWith('/users') ? 'Users'
          : reqPath.startsWith('/groups') ? 'Groups'
          : reqPath.startsWith('/config/categories') ? 'Categories'
          : reqPath.startsWith('/confirm') ? 'To confirm'
          : reqPath.startsWith('/status') ? 'Status'
          : reqPath.startsWith('/ideas') ? 'Ideas'
          : 'this page';
        headline = `Your role can't open ${screenName}.`;
      } else {
        headline = r.message || "Your role can't open this page.";
      }
    } else if (status === 400) {
      title = 'Could not complete that';
      headline = r.message || 'Check your input and try again.';
    }
    const safeBack = safeLocalBack(backHref, '/');
    const retryBtn = status === 500 && retryHref
      ? `<a href="${esc(safeLocalBack(retryHref, '/'))}" class="btn btn-primary btn-sm">Retry</a>`
      : '';
    const body = `<div class="alert alert-danger mmx-edge-red" role="alert" data-mmx-error-page>
      <div class="d-flex align-items-start gap-2">
        <span class="text-danger mt-1" aria-hidden="true">${icon('alert-triangle')}</span>
        <div>
          <div class="fw-medium">${esc(headline)}</div>
          <div class="btn-list mt-2">${retryBtn}<a href="${esc(safeBack)}" class="btn btn-outline-secondary btn-sm">Back</a></div>
        </div>
      </div>
    </div>`;
    return P(title, body, status);
  }
}

// ---- pieces ----

function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return null;
}
const redirect = (to: string, setCookie?: string) => new Response(null, { status: 303, headers: { location: to, ...(setCookie ? { 'set-cookie': setCookie } : {}) } });
const hidden = (f: string) => `<input type=hidden name=_f value="${f}">`;

/** Tooltip: appends mmx-tip class + data-tip + aria-label to an open class attribute.
 *  Usage: `class="btn${tip('Help')}"` → `class="btn mmx-tip" data-tip="Help" aria-label="Help"` */
function tip(text: string, pos?: 'below' | 'right'): string {
  const cls = pos ? ` mmx-tip mmx-tip-${pos}` : ' mmx-tip';
  return `${cls}" data-tip="${esc(text)}" aria-label="${esc(text)}`;
}

/** Left-edge accent class string. */
function edge(kind: 'red' | 'amber' | 'grey'): string {
  return ` mmx-edge-${kind}`;
}

/** Error banner: ⚠ + red left edge + escaped text. */
function errorLine(text: string): string {
  return `<div class="alert alert-danger${edge('red')} d-flex align-items-center gap-2" role="alert"><span class="text-danger" aria-hidden="true">${icon('alert-triangle')}</span><span>${esc(text)}</span></div>`;
}

/** Empty-state hint: muted centered text with optional pre-built action buttons HTML. */
function emptyHint(msg: string, actions?: string): string {
  return `<div class="card"><div class="card-body text-center py-4"><p class="text-secondary ${actions ? 'mb-3' : 'mb-0'}">${msg}</p>${actions ? `<div class="btn-list justify-content-center">${actions}</div>` : ''}</div></div>`;
}

/** Details-based popover (⋯ menu, dropdown). summary = everything after `<summary ` up to `</summary>` (the helper adds both tags). */
function morePopover(summary: string, body: string, opts?: { cls?: string; attrs?: string; menuCls?: string }): string {
  const extra = opts?.cls != null ? opts.cls : 'd-inline-block';
  const clsAttr = extra ? `mmx-more-menu ${extra}` : 'mmx-more-menu';
  const attrs = opts?.attrs ? ` ${opts.attrs}` : '';
  const menuCls = opts?.menuCls ?? 'dropdown-menu-end';
  return `<details class="${clsAttr}"${attrs}><summary ${summary}</summary><div class="dropdown-menu ${menuCls} mmx-more-dropdown">${body}</div></details>`;
}

const loginForm = () => `<form method=post action="/login"><div class="mb-3"><label class="form-label" for="login-token">Access token</label><input id="login-token" name=token type=password class="form-control" placeholder="mmx_… token" autocomplete=off required autofocus></div><div class="form-footer"><button class="btn btn-primary w-100">Sign in</button></div></form>`;

function safeLocalBack(raw: string | null | undefined, fallback: string): string {
  const clean = typeof raw === 'string' ? raw.split('#')[0] : '';
  return clean && /^\/(?!\/)/.test(clean) ? clean : fallback;
}

function safeLocalBackWithAnchor(raw: string | null | undefined, fallback: string, anchorId: number): string {
  const clean = typeof raw === 'string' ? raw.split('#')[0] : '';
  if (clean && /^\/(?!\/)/.test(clean)) return `${clean}#i${anchorId}`;
  return fallback;
}

function refererBack(req: Request, currentUrl: URL, excludePath: string): string | null {
  const ref = req.headers.get('referer');
  if (!ref) return null;
  try {
    const u = new URL(ref);
    if (u.origin !== currentUrl.origin) return null;
    if (u.pathname === excludePath || u.pathname.startsWith(`${excludePath}/`)) return null;
    const candidate = `${u.pathname}${u.search}`;
    return /^\/(?!\/)/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/** Turn API IDEA error messages with bare numeric IDs into escaped HTML with linked idea names. */
async function formatIdeaErrorHtml(
  message: string,
  call: (op: string, args?: Record<string, unknown>) => Promise<ApiResult>,
): Promise<string> {
  const re = /(already an IDEA:\s*|IDEA\s+|joined into\s+|inside\s+)(\d+)/g;
  const ids = new Set<number>();
  for (const m of message.matchAll(re)) ids.add(Number(m[2]));
  if (!ids.size) return esc(message);
  const names = new Map<number, string>();
  await Promise.all([...ids].map(async id => {
    const r = await call('idea', { action: 'get', id, limit: 1 });
    if (r.ok && (r.data as any)?.idea?.name) names.set(id, String((r.data as any).idea.name));
  }));
  let out = '';
  let last = 0;
  for (const m of message.matchAll(re)) {
    const idx = m.index!;
    const prefix = m[1];
    const id = Number(m[2]);
    out += esc(message.slice(last, idx)) + esc(prefix);
    const name = names.get(id);
    out += name ? `<a href="/ideas/${id}" class="alert-link">${esc(name)}</a>` : esc(m[2]);
    last = idx + m[0].length;
  }
  out += esc(message.slice(last));
  return out;
}

function renderNotice(notices: Map<string, Notice>, key: string, form: () => string, backUrl: string): string {
  const n = notices.get(key);
  if (!n) return '';
  notices.delete(key);
  if (n.kind === 'archived') {
    return `<div class="alert alert-info d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3" role="status"><span>Archived: <strong>${esc(n.title)}</strong> · <form method=post action="/item/${n.id}/unarchive" class="memex-inline">${hidden(form())}<input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-link btn-sm p-0 align-baseline">Undo</button></form></span></div>`;
  }
  if (n.kind === 'unarchived') {
    return `<div class="alert alert-success mb-3" role="status">Unarchived: <strong>${esc(n.title)}</strong></div>`;
  }
  if (n.kind === 'info') {
    return `<div class="alert alert-info mb-3" role="status">${esc(n.text)}</div>`;
  }
  if (n.kind === 'info-html') {
    return `<div class="alert alert-info mb-3" role="status">${n.html}</div>`;
  }
  if (n.kind === 'error-html') {
    return `<div class="alert alert-danger mb-3" role="alert">${n.html}</div>`;
  }
  return `<div class="alert alert-info mb-3" role="status">Deleted: <strong>${esc(n.title)}</strong></div>`;
}

function deleteConfirmView(it: any, form: () => string, backUrl: string): string {
  const title = displayItemTitle(it);
  return `<div class="card${edge('amber')}"><div class="card-body">
    <h2 class="card-title mb-2">Delete item ${esc(it.id)} '${esc(title)}' permanently?</h2>
    <p class="text-secondary mb-3">This permanently removes the text, original and search data. You can't undo this.</p>
    <div class="d-flex align-items-center justify-content-between gap-2">
      <form method=post action="/item/${it.id}/delete" class="memex-inline">${hidden(form())}<input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-danger memex-icon-btn">${icon('trash')}Delete permanently</button></form>
      <a href="${esc(backUrl)}" class="btn btn-outline-secondary">Cancel</a>
    </div>
  </div></div>`;
}

interface FacetBucket { name: string; title?: string; count: number; first_seen?: string }
interface Facets {
  sources: FacetBucket[];
  categories: FacetBucket[];
  uncategorized: number;
  kinds: FacetBucket[];
  routes: FacetBucket[];
  topTags?: FacetBucket[];
  newTags?: FacetBucket[];
  total: number;
}

function kindIcon(kind: string): string {
  switch (kind) {
    case 'mail': return icon('mail');
    case 'message': return icon('message');
    case 'file': return icon('file-text');
    case 'page': return icon('world');
    case 'report': return icon('report');
    default: return icon('note');
  }
}

export function kindLabel(kind: string): string {
  switch (kind) {
    case 'page': return 'Web page';
    case 'report': return 'Research report';
    case 'note': return 'Note';
    case 'mail': return 'Mail';
    case 'file': return 'File';
    case 'message': return 'Message';
    default: return kind || 'Note';
  }
}

export function highlightSnippet(raw: string): string {
  // Escape all HTML first, then convert only Postgres ts_headline <b>...</b> markers to <mark>
  return esc(raw).replace(/&lt;b&gt;([\s\S]*?)&lt;\/b&gt;/g, '<mark>$1</mark>');
}

export function relativeDate(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return String(iso ?? '').slice(0, 10);
  const diffSec = Math.floor((nowMs - ts) / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 7) return `${diffDay}d ago`;
  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameYear = d.getUTCFullYear() === now.getUTCFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

function dayHeaderLabel(iso: string, now = new Date()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return String(iso ?? '').slice(0, 10) || 'Unknown';
  const d = new Date(ts);
  const dayKey = (x: Date) => `${x.getUTCFullYear()}-${x.getUTCMonth()}-${x.getUTCDate()}`;
  if (dayKey(d) === dayKey(now)) return 'Today';
  const y = new Date(now.getTime() - 864e5);
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

const ALL_ROUTES = ['content', 'research', 'research-suggested', 'unclear', 'ignore', 'note', 'junk'] as const;
const SETTABLE_ROUTES = new Set<string>(ROUTES);

export function routeLabel(route: string): string {
  switch (route) {
    case 'content': return 'Content';
    case 'research-suggested': return 'Research suggested';
    case 'research': return 'Researched';
    case 'junk': return 'Junk';
    case 'note': return 'Notes';
    case 'unclear': return 'Unclear';
    case 'ignore': return 'Ignored';
    default: return route;
  }
}

function toggleHref(url: URL, basePath: string, key: string, val: string | null): string {
  const q = new URLSearchParams(url.searchParams);
  q.delete('page');
  if (val === null) q.delete(key); else q.set(key, val);
  const s = q.toString();
  return s ? `${basePath}?${s}` : basePath;
}

function tagHref(url: URL | null, basePath: string, tag: string, mode: 'add' | 'remove' = 'add'): string {
  const n = normTag(tag);
  const q = url ? new URLSearchParams(url.searchParams) : new URLSearchParams();
  q.delete('page');
  const existing = normTags(q.getAll('tag'));
  q.delete('tag');
  const next = mode === 'remove'
    ? existing.filter(t => t !== n)
    : (n && !existing.includes(n) ? [...existing, n] : existing);
  for (const t of next) q.append('tag', t);
  const s = q.toString();
  return s ? `${basePath}?${s}` : basePath;
}

function facetPanel(
  url: URL,
  basePath: string,
  facets: Facets,
  opts: {
    isAdmin: boolean;
    sourceStatus: Map<string, { state: 'paused' | 'error' | 'disabled'; tip: string }>;
    closedSections: Set<string>;
    panelCollapsed?: boolean;
    ideasTop?: IdeaOps['ideas']['answer'] | null;
    ideasNew?: IdeaOps['ideas']['answer'] | null;
    ideasTopPeriod?: IdeaPeriod;
    ideasNewPeriod?: IdeaPeriod;
    activeIdeaId?: number | null;
    ideasProposalsCount?: number;
  },
): string {
  const renderSection = (
    secKey: string,
    title: string,
    paramKey: string,
    items: { value: string; label: string; count: number; prefixHtml?: string }[],
  ) => {
    const selected = url.searchParams.get(paramKey) ?? '';
    const openAttr = opts.closedSections.has(secKey) ? '' : ' open';
    const seen = new Set(items.map(i => i.value));
    const list = [...items];
    if (selected && !seen.has(selected)) {
      list.unshift({ value: selected, label: selected === '__uncategorized__' ? 'Uncategorized' : selected, count: 0 });
    }
    const allActive = !selected;
    const reserveDot = secKey === 'source' && list.some(i => Boolean(i.prefixHtml));
    const dotSlot = reserveDot ? '<span class="mmx-src-dot-slot" aria-hidden="true"></span>' : '';
    const rows = [
      `<li><a href="${esc(toggleHref(url, basePath, paramKey, null))}" class="mmx-facet-link mmx-facet-all"${allActive ? ' aria-current="true"' : ''}><span class="mmx-facet-label">${dotSlot}All</span></a></li>`,
      ...list.map(it => {
        const active = selected === it.value;
        const prefix = it.prefixHtml || dotSlot;
        return `<li><a href="${esc(toggleHref(url, basePath, paramKey, it.value))}" class="mmx-facet-link${active ? ' active' : ''}"${active ? ' aria-current="true"' : ''} title="${esc(it.label)}"><span class="mmx-facet-label">${prefix}<span>${esc(it.label)}</span></span><span class="mmx-facet-count">${it.count}</span></a></li>`;
      }),
    ].join('');
    return `<details class="mmx-facet-sec" data-mmx-sec="${secKey}"${openAttr}><summary>${esc(title)}${icon('chevron-down')}</summary><ul class="mmx-facet-list">${rows}</ul></details>`;
  };

  const catItems = facets.categories.map(b => ({ value: b.name, label: b.name, count: b.count }));
  if (facets.uncategorized > 0 || url.searchParams.get('category') === '__uncategorized__') {
    catItems.push({ value: '__uncategorized__', label: 'Uncategorized', count: facets.uncategorized });
  }

  const srcItems = facets.sources.map(b => {
    let dot = '';
    if (opts.isAdmin) {
      const st = opts.sourceStatus.get(b.name);
      if (st) {
        const cls = st.state === 'error' ? 'bg-danger' : st.state === 'paused' ? 'bg-warning' : 'bg-secondary';
        dot = `<span class="mmx-src-dot mmx-tip ${cls}" data-tip="${esc(st.tip)}" aria-label="${esc(st.tip)}"></span>`;
      }
    }
    return { value: b.name, label: displaySourceTitle(b.name, b.title), count: b.count, prefixHtml: dot };
  });

  const activeTags = normTags(url.searchParams.getAll('tag'));
  const activeTagSet = new Set(activeTags);
  const moreParam = new Set((url.searchParams.get('more_tags') ?? '').split(',').filter(Boolean));
  const moreToggleHref = (key: 'top' | 'new' | 'itop' | 'inew', currentlyExpanded: boolean) => {
    const q = new URLSearchParams(url.searchParams);
    q.delete('page');
    const next = new Set(moreParam);
    if (currentlyExpanded) next.delete(key); else next.add(key);
    if (next.size) q.set('more_tags', [...next].join(',')); else q.delete('more_tags');
    const s = q.toString();
    return s ? `${basePath}?${s}` : basePath;
  };
  const renderTagSection = (secKey: 'topTags' | 'newTags', paramToken: 'top' | 'new', title: string, periodScope: TimeScope, items: FacetBucket[], footerLink = '') => {
    if (!items.length) return '';
    const openAttr = opts.closedSections.has(secKey) ? '' : ' open';
    const expanded = opts.closedSections.has(`more:${secKey}`) || moreParam.has(paramToken);
    const extraCount = Math.max(0, items.length - 10);
    const pInfo = scopeInfo(periodScope);
    const rows = items.slice(0, 50).map((it, idx) => {
      const active = activeTagSet.has(it.name);
      const hiddenCls = idx >= 10 && !expanded ? ' class="d-none"' : '';
      const extraAttr = idx >= 10 ? ` data-mmx-more-item="${secKey}"` : '';
      const href = tagHref(url, basePath, it.name, active ? 'remove' : 'add');
      const tip = secKey === 'newTags' && it.first_seen ? ` data-tip="First seen ${esc(relativeDate(it.first_seen))}"` : '';
      const tipCls = tip ? ' mmx-tip' : '';
      return `<li${hiddenCls}${extraAttr}><a href="${esc(href)}" class="mmx-facet-link${active ? ' active' : ''}${tipCls}"${active ? ' aria-current="true"' : ''}${tip}><span class="mmx-facet-label">#${esc(it.name)}</span><span class="mmx-facet-count">${it.count}</span></a></li>`;
    }).join('');
    const moreLink = extraCount > 0
      ? `<li><a href="${esc(moreToggleHref(paramToken, expanded))}" class="mmx-facet-link text-secondary small" data-mmx-more="${secKey}" data-mmx-more-count="${extraCount}">${expanded ? 'Show less' : `Show more (${extraCount})`}</a></li>`
      : '';
    return `<details class="mmx-facet-sec" data-mmx-sec="${secKey}"${openAttr}><summary><span>${esc(title)} · <span class="mmx-tip" data-tip="${esc(pInfo.tip)}" aria-label="${esc(pInfo.tip)}">${esc(pInfo.label)}</span></span>${icon('chevron-down')}</summary><ul class="mmx-facet-list">${rows}${moreLink}${footerLink}</ul></details>`;
  };

  const renderIdeaSection = (
    secKey: 'topIdeas' | 'newIdeas',
    paramToken: 'itop' | 'inew',
    title: string,
    periodParam: 'ideas_top' | 'ideas_new',
    activePeriod: IdeaPeriod,
    clickSince: IdeaPeriod,
    data: IdeaOps['ideas']['answer'] | null | undefined,
    footerLink = '',
  ) => {
    if (!data?.any_ideas) return '';
    const openAttr = opts.closedSections.has(secKey) ? '' : ' open';
    const expanded = opts.closedSections.has(`more:${secKey}`) || moreParam.has(paramToken);
    const items = data.ideas;
    const extraCount = Math.max(0, items.length - 10);
    const pInfo = scopeInfo(activePeriod as TimeScope);
    const periodMenu = morePopover(
      `aria-label="${esc(title)} period: ${esc(pInfo.tip)}">${esc(pInfo.label)} ▾`,
      TIME_SCOPES.map(s => {
        const q = new URLSearchParams(url.searchParams);
        q.set(periodParam, s.key);
        q.delete('page');
        const on = s.key === activePeriod;
        return `<a href="${esc(`${basePath}?${q.toString()}`)}" class="dropdown-item d-flex align-items-center justify-content-between${on ? ' active' : ''}"${on ? ' aria-current="true"' : ''}><span>${esc(s.label)}</span><span class="text-secondary small">${esc(s.tip)}</span></a>`;
      }).join(''),
      { cls: 'mmx-panel-period' }
    );
    const rows = items.length ? items.slice(0, 50).map((it, idx) => {
      const active = opts.activeIdeaId === it.id;
      const hiddenCls = idx >= 10 && !expanded ? ' class="d-none"' : '';
      const extraAttr = idx >= 10 ? ` data-mmx-more-item="${secKey}"` : '';
      const q = new URLSearchParams(url.searchParams);
      q.delete('page');
      if (active) { q.delete('idea'); q.delete('since'); }
      else { q.set('idea', String(it.id)); q.set('since', clickSince); }
      const href = q.toString() ? `${basePath}?${q.toString()}` : basePath;
      return `<li${hiddenCls}${extraAttr}><a href="${esc(href)}" class="mmx-facet-link${active ? ' active' : ''}"${active ? ' aria-current="true"' : ''}><span class="mmx-facet-label d-inline-flex align-items-center gap-1">${icon('bulb')}<span>${esc(it.name)}</span></span><span class="mmx-facet-count">${it.count}</span></a></li>`;
    }).join('') : `<li class="text-secondary small px-2 py-1">None in this period.</li>`;
    const moreLink = extraCount > 0
      ? `<li><a href="${esc(moreToggleHref(paramToken, expanded))}" class="mmx-facet-link text-secondary small" data-mmx-more="${secKey}" data-mmx-more-count="${extraCount}">${expanded ? 'Show less' : `Show more (${extraCount})`}</a></li>`
      : '';
    // Period menu is a sibling of <details>, never nested inside <summary>, so opening it never folds the section
    return `<div class="mmx-facet-sec-wrap"><details class="mmx-facet-sec" data-mmx-sec="${secKey}"${openAttr}><summary><span>${esc(title)}</span>${icon('chevron-down')}</summary><ul class="mmx-facet-list">${rows}${moreLink}${footerLink}</ul></details>${periodMenu}</div>`;
  };

  const kindItems = facets.kinds.map(b => ({ value: b.name, label: b.name, count: b.count, prefixHtml: kindIcon(b.name) }));
  const routeItems = facets.routes.map(b => ({ value: b.name, label: routeLabel(b.name), count: b.count }));
  const allTagsFooter = `<li><a href="/tags" class="mmx-facet-link text-secondary small mmx-tip" data-tip="Browse all tags">All tags →</a></li>`;
  const pendingIdeasLine = opts.ideasProposalsCount && opts.ideasProposalsCount > 0
    ? `<li><a href="/ideas/review" class="mmx-facet-link text-primary small"><span class="mmx-facet-label d-inline-flex align-items-center gap-1">${icon('bulb')}<span>Suggested ideas</span></span><span class="mmx-facet-count">${opts.ideasProposalsCount}</span></a></li>`
    : '';
  const allIdeasFooter = `${pendingIdeasLine}<li><a href="/ideas" class="mmx-facet-link text-secondary small mmx-tip" data-tip="Browse all ideas">All ideas →</a></li>`;
  const pendingOnlyIdeasSec = !opts.ideasTop?.any_ideas && pendingIdeasLine
    ? `<details class="mmx-facet-sec" data-mmx-sec="topIdeas" open><summary><span>Ideas</span>${icon('chevron-down')}</summary><ul class="mmx-facet-list">${pendingIdeasLine}</ul></details>`
    : '';

  const body = renderSection('category', 'Category', 'category', catItems) +
    pendingOnlyIdeasSec +
    renderIdeaSection('topIdeas', 'itop', 'Top ideas', 'ideas_top', opts.ideasTopPeriod ?? 'all', opts.ideasTopPeriod ?? 'all', opts.ideasTop, allIdeasFooter) +
    renderIdeaSection('newIdeas', 'inew', 'New ideas', 'ideas_new', opts.ideasNewPeriod ?? '3m', 'all', opts.ideasNew) +
    renderTagSection('topTags', 'top', 'Top tags', '3m', facets.topTags ?? [], allTagsFooter) +
    renderTagSection('newTags', 'new', 'New tags', '2w', facets.newTags ?? []) +
    renderSection('source', 'Source', 'source', srcItems) +
    renderSection('kind', 'Kind', 'kind', kindItems) +
    (routeItems.length > 0 || url.searchParams.get('route') ? renderSection('route', 'Route', 'route', routeItems) : '');

  const collapseBtn = `<button type="button" class="btn btn-ghost-secondary btn-sm btn-icon mmx-tip mmx-panel-collapse d-none d-xl-inline-flex" data-mmx-panel-toggle aria-expanded="${opts.panelCollapsed ? 'false' : 'true'}" aria-controls="mmx-facets-drawer" aria-label="Hide panel" data-tip="Hide panel (Ctrl+B)" data-tip-pos="right">${icon('layout-sidebar-left-collapse')}</button>`;
  return `<aside id="mmx-facets-drawer" class="mmx-panel offcanvas-xl offcanvas-start" tabindex="-1" aria-label="Facets">
    <div class="offcanvas-header border-bottom">
      <h2 class="offcanvas-title h4 mb-0">Filters</h2>
      <button type="button" class="btn-close" data-bs-dismiss="offcanvas" data-bs-target="#mmx-facets-drawer" aria-label="Close"></button>
    </div>
    <div class="offcanvas-body">
      <div class="card w-100"><div class="card-body p-2 position-relative">${collapseBtn}${body}</div></div>
    </div>
  </aside>`;
}

type FeedView = 'cards' | 'list';
function parseView(raw: string | null | undefined): FeedView | null {
  if (raw === 'cards' || raw === 'list') return raw;
  return null;
}

const REVIEW_FILTER_KEYS = ['q', 'category', 'source', 'kind', 'route', 'tag', 'idea', 'read', 'unread', 'starred', 'order'] as const;

function reviewFilterQuery(url: URL): string {
  const out = new URLSearchParams();
  for (const k of REVIEW_FILTER_KEYS) {
    for (const v of url.searchParams.getAll(k)) {
      if (v) out.append(k, v);
    }
  }
  return out.toString();
}

function filterBar(
  url: URL,
  action: string,
  q = '',
  isAdmin = false,
  order: 'relevant' | 'newest' | 'important' = 'newest',
  scope: TimeScope = DEFAULT_WEB_SCOPE,
  view: FeedView = 'cards',
  form?: () => string,
  recatPerItemUsd?: number,
  activeIdea: { id: number; name: string } | null = null,
  sourceTitles?: ReadonlyMap<string, string>,
): string {
  const sourceParam = url.searchParams.get('source') ?? '';
  const categoryParam = url.searchParams.get('category') ?? '';
  const kindParam = url.searchParams.get('kind') ?? '';
  const routeParam = url.searchParams.get('route') ?? '';
  const readParam = url.searchParams.get('read') ?? '';
  const starredParam = url.searchParams.get('starred') ?? '';
  const archivedParam = isAdmin ? (url.searchParams.get('archived') ?? '') : '';
  const isUnread = readParam === 'false';
  const isStarred = starredParam === 'true';
  const isArchived = archivedParam === 'true';
  const activeTags = normTags(url.searchParams.getAll('tag'));
  const hasFilters = Boolean(q || activeTags.length || activeIdea || ['source', 'category', 'kind', 'read', 'starred', 'route', ...(isAdmin ? ['archived'] : [])].some(k => url.searchParams.get(k)));

  const primaryScopes = TIME_SCOPES.filter(s => s.primary);
  const moreScopes = TIME_SCOPES.filter(s => !s.primary && !s.ideasOnly);
  const scopeMeta = scopeInfo(scope);
  // Show 2y/5y as active when opened from an IDEA, even though the feed's own menu leaves them out
  const activeMore = moreScopes.find(s => s.key === scope) ?? (scopeMeta.ideasOnly ? scopeMeta : null);
  const scopeButtons = primaryScopes.map(s => {
    const active = scope === s.key;
    const cls = active ? 'btn-primary' : 'btn-outline-secondary';
    return `<a href="${esc(toggleHref(url, action, 'since', s.key))}" class="btn ${cls}${tip(s.tip)}"${active ? ' aria-current="true"' : ''}>${s.label}</a>`;
  }).join('');
  const scopeDropdown = morePopover(
    `class="btn btn-sm ${activeMore ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip d-inline-flex align-items-center gap-1" aria-label="${esc(activeMore ? activeMore.tip : 'More periods')}" data-tip="${esc(activeMore ? activeMore.tip : 'More periods')}">${activeMore ? `${esc(activeMore.label)} ▾` : 'Dates ▾'}`,
    moreScopes.map(s => `<a href="${esc(toggleHref(url, action, 'since', s.key))}" class="dropdown-item d-flex align-items-center justify-content-between${scope === s.key ? ' active' : ''} mmx-tip" aria-label="${esc(s.tip)}" data-tip="${esc(s.tip)}"${scope === s.key ? ' aria-current="true"' : ''}><span>${esc(s.label)}</span><span class="text-secondary small">${esc(s.tip)}</span></a>`).join(''),
    { cls: 'mmx-scope-menu d-inline-block', menuCls: 'dropdown-menu-start' }
  );
  const scopeSwitch = `<div class="d-inline-flex align-items-center gap-1" data-mmx-scope-switch role="group" aria-label="Time scope"><div class="btn-group btn-group-sm">${scopeButtons}</div>${scopeDropdown}</div>`;

  const orderButtons = q
    ? `<a href="${esc(toggleHref(url, action, 'order', null))}" class="btn ${order === 'relevant' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip mmx-tip-below" data-tip="Best match first"${order === 'relevant' ? ' aria-current="true"' : ''}>Relevant</a>` +
      `<a href="${esc(toggleHref(url, action, 'order', 'newest'))}" class="btn ${order === 'newest' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip mmx-tip-below" data-tip="Newest first"${order === 'newest' ? ' aria-current="true"' : ''}>New</a>` +
      `<a href="${esc(toggleHref(url, action, 'order', 'important'))}" class="btn ${order === 'important' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip mmx-tip-below" data-tip="Upvoted and recent first"${order === 'important' ? ' aria-current="true"' : ''}>Important</a>`
    : `<a href="${esc(toggleHref(url, action, 'order', null))}" class="btn ${order !== 'important' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip mmx-tip-below" data-tip="Newest first"${order !== 'important' ? ' aria-current="true"' : ''}>New</a>` +
      `<a href="${esc(toggleHref(url, action, 'order', 'important'))}" class="btn ${order === 'important' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip mmx-tip-below" data-tip="Upvoted and recent first"${order === 'important' ? ' aria-current="true"' : ''}>Important</a>`;
  const orderToggle = `<div class="btn-group btn-group-sm" role="group" aria-label="Order">${orderButtons}</div>`;
  const readToggle = `<div class="btn-group btn-group-sm" role="group" aria-label="Read">` +
    `<a href="${esc(toggleHref(url, action, 'read', null))}" class="btn ${!isUnread ? 'btn-primary' : 'btn-outline-secondary'}"${!isUnread ? ' aria-current="true"' : ''}>All</a>` +
    `<a href="${esc(toggleHref(url, action, 'read', 'false'))}" class="btn ${isUnread ? 'btn-primary' : 'btn-outline-secondary'}"${isUnread ? ' aria-current="true"' : ''}>Unread</a>` +
    `</div>`;
  const starHref = toggleHref(url, action, 'starred', isStarred ? null : 'true');
  const archHref = toggleHref(url, action, 'archived', isArchived ? null : 'true');
  const starSwitch = `<a href="${esc(starHref)}" class="btn btn-sm btn-icon d-none d-sm-inline-flex align-items-center justify-content-center mmx-tip ${isStarred ? 'btn-warning' : 'btn-outline-secondary'}" aria-pressed="${isStarred ? 'true' : 'false'}" aria-label="Starred only" data-tip="Starred only">${icon('star', isStarred)}</a>`;
  const archivedSwitch = isAdmin
    ? `<a href="${esc(archHref)}" class="btn btn-sm btn-icon d-none d-sm-inline-flex align-items-center justify-content-center mmx-tip ${isArchived ? 'btn-primary' : 'btn-outline-secondary'}" aria-pressed="${isArchived ? 'true' : 'false'}" aria-label="Include archived" data-tip="Include archived">${icon('archive', isArchived)}</a>`
    : '';
  const moreActive = isStarred || isArchived;
  const moreMenu = morePopover(
    `class="btn btn-sm ${moreActive ? 'btn-primary' : 'btn-outline-secondary'}" aria-label="More filters" title="More filters">Filters ▾`,
    `<a href="${esc(starHref)}" class="dropdown-item d-flex align-items-center gap-2${isStarred ? ' active' : ''}" aria-pressed="${isStarred ? 'true' : 'false'}">${icon('star', isStarred)}Starred</a>` +
      (isAdmin ? `<a href="${esc(archHref)}" class="dropdown-item d-flex align-items-center gap-2${isArchived ? ' active' : ''}" aria-pressed="${isArchived ? 'true' : 'false'}">${icon('archive')}Archived</a>` : ''),
    { cls: 'd-sm-none' }
  );
  const hiddenKeys = ['source', 'category', 'kind', 'route', 'read', 'starred', 'since', 'view', 'idea', ...(isAdmin ? ['archived'] : [])];
  const keepHidden = hiddenKeys.map(k => {
    const val = url.searchParams.get(k);
    return val ? `<input type=hidden name=${k} value="${esc(val)}">` : '';
  }).join('') +
    activeTags.map(t => `<input type=hidden name=tag value="${esc(t)}">`).join('') +
    (url.searchParams.get('order') ? `<input type=hidden name=order value="${esc(url.searchParams.get('order')!)}">` : '');
  const removeIdeaHref = (() => {
    const q = new URLSearchParams(url.searchParams);
    q.delete('page');
    q.delete('idea');
    q.delete('since');
    const s = q.toString();
    return s ? `${action}?${s}` : action;
  })();
  const activeIdeaChip = activeIdea
    ? `<a href="${esc(removeIdeaHref)}" class="btn btn-sm btn-primary memex-icon-btn" aria-label="Remove idea ${esc(activeIdea.name)}" title="Remove idea filter">${icon('bulb')}${esc(activeIdea.name)} ${icon('x')}</a>`
    : '';
  const activeTagChips = activeTags.map(t =>
    `<a href="${esc(tagHref(url, action, t, 'remove'))}" class="btn btn-sm btn-primary memex-icon-btn" aria-label="Remove tag ${esc(t)}" title="Remove tag #${esc(t)}">#${esc(t)} ${icon('x')}</a>`,
  ).join('');
  const clearParams = new URLSearchParams();
  // When clearing an idea filter, also drop since so the feed returns to the remembered mx_scope period
  for (const k of (activeIdea ? ['order', 'view'] : ['since', 'order', 'view']) as readonly string[]) {
    const v = url.searchParams.get(k);
    if (v) clearParams.set(k, v);
  }
  const clearQs = clearParams.toString();
  const clearHref = clearQs ? `${action}?${clearQs}` : action;
  const viewSwitch = `<div class="btn-group btn-group-sm ms-auto" role="group" aria-label="View" data-mmx-view-switch>` +
    `<a href="${esc(toggleHref(url, action, 'view', 'cards'))}" class="btn ${view === 'cards' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip" data-mmx-view="cards" aria-label="Cards view" data-tip="Cards view (v)"${view === 'cards' ? ' aria-current="true"' : ''}>${icon('layout-grid')}</a>` +
    `<a href="${esc(toggleHref(url, action, 'view', 'list'))}" class="btn ${view === 'list' ? 'btn-primary' : 'btn-outline-secondary'} mmx-tip" data-mmx-view="list" aria-label="List view" data-tip="List view (v)"${view === 'list' ? ' aria-current="true"' : ''}>${icon('list')}</a>` +
    `</div>`;
  let reviewMenu = '';
  if (isAdmin && form) {
    const rf = reviewFilterQuery(url);
    const per = recatPerItemUsd ?? ESTIMATE_USD.categorize;
    const limitOpts = ([25, 50, 100, 200] as const).map(n =>
      `<option value="${n}"${n === 50 ? ' selected' : ''}>${n} items · ${esc(upTo(runCost(n, per)))}</option>`,
    ).join('');
    const sugCost = upTo(ESTIMATE_USD.suggest ?? 0.02);
    reviewMenu = `<details class="mmx-more-menu" data-mmx-review-menu>` +
      `<summary class="btn btn-sm btn-outline-secondary" aria-label="Review filtered items">Review ▾</summary>` +
      `<div class="dropdown-menu dropdown-menu-end mmx-more-dropdown p-2">` +
        `<div class="dropdown-header px-1 py-1">Review filtered items</div>` +
        `<form method=post action="/feed/review" class="d-flex flex-column gap-2 px-1">` +
          `${hidden(form())}<input type=hidden name=filter value="${esc(rf)}">` +
          `<div class="d-flex align-items-center gap-2"><label class="form-label mb-0 small text-secondary" for="mmx-review-limit">Items</label><select id="mmx-review-limit" name=limit class="form-select form-select-sm w-auto">${limitOpts}</select></div>` +
          `<button name=op value=recategorize class="btn btn-primary btn-sm text-nowrap">Re-categorize</button>` +
          `<button name=op value=suggest class="btn btn-outline-primary btn-sm text-nowrap">Suggest categories (${esc(sugCost)})</button>` +
        `</form>` +
      `</div></details>`;
  }

  const removeQHref = (() => {
    const p = new URLSearchParams(url.searchParams);
    p.delete('page');
    p.delete('q');
    p.delete('all');
    const s = p.toString();
    return s ? `${action}?${s}` : action;
  })();
  const filterChip = (key: string, href: string, text: string, aria: string, title: string) =>
    `<a href="${esc(href)}" class="btn btn-sm btn-primary memex-icon-btn" data-mmx-filter-chip="${key}" aria-label="${esc(aria)}" title="${esc(title)}">${esc(text)} ${icon('x')}</a>`;
  const chipParts: string[] = [];
  if (q) {
    chipParts.push(filterChip('q', removeQHref, `“${q}”`, `Remove search ${q}`, 'Remove search filter'));
  }
  if (sourceParam) {
    const srcLabel = sourceTitles?.get(sourceParam) ?? displaySourceTitle(sourceParam);
    chipParts.push(filterChip('source', toggleHref(url, action, 'source', null), `source: ${srcLabel}`, `Remove source ${srcLabel}`, 'Remove source filter'));
  }
  if (categoryParam) {
    const catLabel = categoryParam === '__uncategorized__' ? 'Uncategorized' : categoryParam;
    chipParts.push(filterChip('category', toggleHref(url, action, 'category', null), `category: ${catLabel}`, `Remove category ${catLabel}`, 'Remove category filter'));
  }
  if (kindParam) {
    const kLabel = kindLabel(kindParam);
    chipParts.push(filterChip('kind', toggleHref(url, action, 'kind', null), `kind: ${kLabel}`, `Remove kind ${kLabel}`, 'Remove kind filter'));
  }
  if (routeParam) {
    chipParts.push(filterChip('route', toggleHref(url, action, 'route', null), `route: ${routeParam}`, `Remove route ${routeParam}`, 'Remove route filter'));
  }
  if (readParam) {
    const rLabel = readParam === 'false' ? 'unread' : readParam === 'true' ? 'read' : `read: ${readParam}`;
    chipParts.push(filterChip('read', toggleHref(url, action, 'read', null), rLabel, `Remove ${rLabel} filter`, 'Remove read filter'));
  }
  if (starredParam) {
    const sLabel = starredParam === 'true' ? 'starred' : `starred: ${starredParam}`;
    chipParts.push(filterChip('starred', toggleHref(url, action, 'starred', null), sLabel, `Remove ${sLabel} filter`, 'Remove starred filter'));
  }
  if (archivedParam) {
    const aLabel = archivedParam === 'true' ? 'archived' : `archived: ${archivedParam}`;
    chipParts.push(filterChip('archived', toggleHref(url, action, 'archived', null), aLabel, `Remove ${aLabel} filter`, 'Remove archived filter'));
  }
  if (activeIdeaChip) chipParts.push(activeIdeaChip);
  if (activeTagChips) chipParts.push(activeTagChips);

  const queryOnly = Boolean(q && chipParts.length === 1);
  const queryClearBtn = queryOnly
    ? `<a href="${esc(clearHref)}" class="btn btn-outline-secondary btn-sm memex-icon-btn" data-mmx-clear-search>${icon('x')}Clear</a>`
    : '';
  const activeFiltersRow = hasFilters && !queryOnly
    ? `<div class="mmx-active-filters d-flex flex-wrap align-items-center gap-2 mt-2" data-mmx-active-filters>` +
        `<span class="mmx-active-filters-label">Filters:</span>` +
        `${chipParts.join('')}` +
        `<a href="${esc(clearHref)}" class="btn btn-outline-secondary btn-sm memex-icon-btn">${icon('x')}Clear</a>` +
      `</div>`
    : '';

  return `<div class="mmx-filter-bar mb-2"><div class="d-flex flex-wrap align-items-center gap-2">
    ${scopeSwitch}
    <form action="${action}" role="search" class="d-flex flex-grow-1 mmx-search-form">${keepHidden}<div class="input-group input-group-sm"><input type="search" name=q value="${esc(q)}" class="form-control" placeholder="Search…" aria-label="Search"><button class="btn btn-primary memex-icon-btn" aria-label="Search">${icon('search')}</button></div></form>
    ${queryClearBtn}${orderToggle}${readToggle}${starSwitch}${archivedSwitch}${moreMenu}
    ${viewSwitch}${reviewMenu}
  </div>${activeFiltersRow}</div>`;
}

export function pageNumbers(current: number, totalPages: number | null): (number | '…')[] {
  if (totalPages === null) {
    if (current <= 1) return [1];
    if (current === 2) return [1, 2];
    if (current === 3) return [1, 2, 3];
    return [1, '…', current - 1, current];
  }
  if (totalPages <= 1) return [1];
  const pages = new Set<number>([1, totalPages]);
  for (let p = current - 1; p <= current + 1; p++) {
    if (p >= 1 && p <= totalPages) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | '…')[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push('…');
    out.push(sorted[i]);
  }
  return out;
}

function feedTotal(url: URL, facets: Facets, q: string): number | null {
  if (q) return null;
  const active = ['source', 'category', 'kind', 'read', 'starred', 'route'].filter(k => url.searchParams.get(k));
  if (active.length === 0) return facets.sources.reduce((s, b) => s + b.count, 0);
  if (active.length === 1 && active[0] === 'source') {
    const src = url.searchParams.get('source')!;
    return facets.sources.find(b => b.name === src)?.count ?? 0;
  }
  if (active.length === 1 && active[0] === 'category') {
    const cat = url.searchParams.get('category')!;
    return facets.categories.find(b => b.name === cat)?.count ?? 0;
  }
  return null;
}

export interface PaginationOpts {
  page: number;
  pageSize: number;
  count: number;
  hasNext: boolean;
  total: number | null;
}

export function paginationBar(url: URL, basePath: string, o: PaginationOpts, pos: 'top' | 'bottom' = 'bottom'): string {
  if (o.count <= 0 && o.page <= 1) return '';
  const start = o.count > 0 ? (o.page - 1) * o.pageSize + 1 : 0;
  const end = o.count > 0 ? start + o.count - 1 : 0;
  const totalPages = o.total !== null ? Math.max(1, Math.ceil(o.total / o.pageSize)) : null;
  const singlePage = o.page <= 1 && !o.hasNext && (totalPages === null || totalPages <= 1);
  const isSearch = Boolean(url.searchParams.get('q')?.trim());
  const rangeText = o.count === 0
    ? (o.total !== null ? `0 of ${o.total}` : (isSearch ? '0 results' : '0 items'))
    : singlePage
      ? (() => {
          const n = o.total ?? o.count;
          const noun = isSearch ? (n === 1 ? 'result' : 'results') : (n === 1 ? 'item' : 'items');
          return `${n} ${noun}`;
        })()
      : o.total !== null
        ? `${start}–${end} of ${o.total}`
        : `${start}–${end}${o.hasNext ? '+' : ''}`;
  if (singlePage) {
    return pos === 'top' ? `<div class="text-secondary small mb-2">${esc(rangeText)}</div>` : '';
  }
  const href = (p: number) => {
    const q = new URLSearchParams(url.searchParams);
    if (p <= 1) q.delete('page'); else q.set('page', String(p));
    const s = q.toString();
    return s ? `${basePath}?${s}` : basePath;
  };
  const prevDisabled = o.page <= 1;
  const nextDisabled = totalPages !== null ? o.page >= totalPages : !o.hasNext;
  const nums = pageNumbers(o.page, totalPages).map(n => {
    if (n === '…') return '<li class="page-item disabled"><span class="page-link" aria-hidden="true">…</span></li>';
    if (n === o.page) return `<li class="page-item active" aria-current="page"><span class="page-link">${n}</span></li>`;
    return `<li class="page-item"><a class="page-link" href="${esc(href(n))}">${n}</a></li>`;
  }).join('');
  return `<nav aria-label="Feed pages" class="d-flex flex-wrap align-items-center gap-2 ${pos === 'top' ? 'mb-2' : 'mt-3'}">
    <span class="text-secondary small">${esc(rangeText)} ·</span>
    <ul class="pagination pagination-sm m-0">
      <li class="page-item${prevDisabled ? ' disabled' : ''}">${prevDisabled ? '<span class="page-link" aria-disabled="true">« Previous</span>' : `<a class="page-link" href="${esc(href(o.page - 1))}">« Previous</a>`}</li>
      ${nums}
      <li class="page-item${nextDisabled ? ' disabled' : ''}">${nextDisabled ? '<span class="page-link" aria-disabled="true">Next »</span>' : `<a class="page-link" href="${esc(href(o.page + 1))}">Next »</a>`}</li>
    </ul>
  </nav>`;
}

interface Votes { up: number; down: number; mine: 'up' | 'down' | null }

function voteControls(id: number, raw: Partial<Votes> | undefined, form: () => string, backUrl: string | null, canVote: boolean, cardMode = false): string {
  const up = Number(raw?.up ?? 0);
  const down = Number(raw?.down ?? 0);
  const mine = raw?.mine === 'up' || raw?.mine === 'down' ? raw.mine : null;
  if (!canVote) {
    if (!up && !down) return '';
    const parts: string[] = [];
    if (up > 0) parts.push(`${icon('thumb-up')}<span>${up}</span>`);
    if (down > 0) parts.push(`${icon('thumb-down')}<span>${down}</span>`);
    return `<span class="text-secondary small d-inline-flex align-items-center gap-1" aria-label="Votes: ${up} up, ${down} down">${parts.join(' · ')}</span>`;
  }
  const back = backUrl ? `<input type=hidden name=back value="${esc(backUrl)}">` : '';
  const upVal = mine === 'up' ? 'none' : 'up';
  const downVal = mine === 'down' ? 'none' : 'down';
  const upOn = mine === 'up';
  const downOn = mine === 'down';
  const upCls = `btn btn-sm mmx-toggle mmx-toggle-up${upOn ? ' mmx-act-pressed' : (cardMode ? ' mmx-vote-idle' : '')} memex-icon-btn${cardMode ? ' mmx-act-btn' : ''}`;
  const downCls = `btn btn-sm mmx-toggle mmx-toggle-down${downOn ? ' mmx-act-pressed' : (cardMode ? ' mmx-vote-idle' : '')} memex-icon-btn${cardMode ? ' mmx-act-btn' : ''}`;
  const upAria = `Upvote, ${up} ${up === 1 ? 'vote' : 'votes'}`;
  const downAria = `Downvote, ${down} ${down === 1 ? 'vote' : 'votes'}`;
  const upCount = up > 0 ? `<span>${up}</span>` : '';
  const downCount = down > 0 ? `<span>${down}</span>` : '';
  return `<form method=post action="/item/${id}/vote" class="memex-inline d-inline-flex align-items-center gap-1">${hidden(form())}${back}<button name=value value="${upVal}" class="${upCls} mmx-tip" aria-label="${upAria}" title="Upvote (+)" data-tip="Upvote (+)" aria-pressed="${upOn}" data-shortcut-action="up">${icon('thumb-up', upOn)}${upCount}</button><button name=value value="${downVal}" class="${downCls} mmx-tip" aria-label="${downAria}" title="Downvote: hide from search (-)" data-tip="Downvote: hide from search (-)" aria-pressed="${downOn}" data-shortcut-action="down">${icon('thumb-down', downOn)}${downCount}</button></form>`;
}

/**
 * M30: one chip per category of an item, with a Harvey ball for its weight (classes from memex.css; the
 * page allows no inline style). A person's choice is the full ball, "chosen by a person".
 */
export function catChips(list: readonly CatEntry[], sourceName?: string): string {
  return list.map(c => {
    const p = Math.min(100, Math.max(30, Math.round(c.weight * 20) * 5));
    if (c.by === 'source' && !c.by_person) {
      const tip = sourceName ? `set by the source ${sourceName}` : 'set by the source';
      const aria = `${c.category}, ${tip}`;
      return `<span class="badge bg-secondary-lt cat mmx-cat-by-source mmx-tip" tabindex="0" title="${esc(tip)}" data-tip="${esc(tip)}" aria-label="${esc(aria)}"><span class="hb p100" aria-hidden="true"></span>${esc(c.category)}<span class="mmx-cat-src-mark">by source</span></span>`;
    }
    const label = c.by_person ? `${c.category}, chosen by a person` : `${c.category}, ${Math.round(c.weight * 100)}% confidence`;
    return `<span class="badge bg-secondary-lt cat${tip(label)}" tabindex="0"><span class="hb p${c.by_person ? 100 : p}" aria-hidden="true"></span>${esc(c.category)}</span>`;
  }).join(' ');
}

function displayHitTitle(h: any): string {
  const typed = Boolean(h.title_by_person);
  return (typed ? h.title : (h.ai_title || h.title)) || '(no title)';
}

function displayItemTitle(it: any): string {
  const typed = Boolean(it.extra?.title_by_person || it.extra?.link?.title);
  return (typed ? it.title : (it.extra?.enrich?.summarize?.title || it.title)) || '(no title)';
}

function hits(
  list: any[],
  form?: () => string,
  backUrl: string | null = null,
  opts: { canVote: boolean; isAdmin: boolean; q?: string; order?: string; url?: URL; hasFilters?: boolean; scope?: TimeScope; view?: FeedView; offset?: number } = { canVote: false, isAdmin: false },
): string {
  if (!list.length) {
    const q = opts.q ?? '';
    if (!q && opts.scope && opts.scope !== 'all') {
      const phrase = scopeInfo(opts.scope).phrase;
      const wider: { key: TimeScope; label: string } | null =
        opts.scope === '1w' || opts.scope === '2w' ? { key: '1m', label: 'Show 1 month' }
          : opts.scope === '1m' ? { key: '3m', label: 'Show 3 months' }
            : null;
      const u = opts.url ?? new URL('http://localhost/');
      const widerLink = wider ? ` · <a href="${esc(toggleHref(u, '/', 'since', wider.key))}">${wider.label}</a>` : '';
      const allLink = ` · <a href="${esc(toggleHref(u, '/', 'since', 'all'))}">Show all</a>`;
      return `<div class="card"><div class="card-body text-secondary py-4 text-center">Nothing in ${esc(phrase)}${widerLink}${allLink}</div></div>`;
    }
    if (q) {
      return `<p class="text-secondary small py-2 mb-0" data-mmx-empty-search>No results for "${esc(q)}".</p>`;
    }
    const clearBtns: string[] = [];
    if (opts.hasFilters) {
      if (opts.scope && opts.scope !== DEFAULT_WEB_SCOPE) {
        clearBtns.push(`<a href="/?since=${DEFAULT_WEB_SCOPE}" class="btn btn-primary btn-sm">Clear filters</a>`);
      }
    } else {
      clearBtns.push(`<a href="/add" class="btn btn-primary btn-sm">Add something</a>`);
    }
    const msg = opts.hasFilters
      ? 'No items match these filters.'
      : 'Nothing here yet.';
    return emptyHint(msg, clearBtns.length ? clearBtns.join('') : undefined);
  }

  return feedCards(list, form, backUrl, opts);
}

/** Shared card / list renderer used by the front-page feed and the item page's Related section. */
function feedCards(
  list: any[],
  form?: () => string,
  backUrl: string | null = null,
  opts: { canVote: boolean; isAdmin: boolean; q?: string; order?: string; url?: URL; view?: FeedView; offset?: number } = { canVote: false, isAdmin: false },
): string {
  if (!list.length) return '';
  const backField = backUrl ? `<input type=hidden name=back value="${esc(backUrl)}">` : '';
  const delBack = backUrl ? `?back=${encodeURIComponent(backUrl)}` : '';
  const renderCard = (h: any) => {
    const unread = !h.read;
    const starred = Boolean(h.starred);
    const archived = Boolean(h.archived);
    const demoted = Boolean(h.demoted);
    const mine = h.vote ?? h.votes?.mine ?? null;
    const isDownvoted = mine === 'down';
    const isReport = h.kind === 'report';
    const citeCount = typeof h.citations_count === 'number' ? h.citations_count : null;
    const starBtn = form && opts.isAdmin
      ? `<form method=post action="/item/${h.id}/mark" class="memex-inline">${hidden(form())}${backField}<input type=hidden name=what value="${starred ? 'unstar' : 'star'}"><button class="btn btn-sm btn-icon mmx-act-btn mmx-toggle mmx-toggle-star mmx-tip${starred ? ' mmx-act-pressed' : ''}" aria-label="${starred ? 'Unstar' : 'Star'}" title="${starred ? 'Unstar (s)' : 'Star (s)'}" data-tip="${starred ? 'Unstar (s)' : 'Star (s)'}" aria-pressed="${starred ? 'true' : 'false'}" data-shortcut-action="star">${icon('star', starred)}</button></form>`
      : (starred ? `<span class="badge bg-yellow-lt${tip('Starred')}">${icon('star', true)}</span>` : '');
    const votesHtml = form ? voteControls(h.id, h.votes, form, backUrl, opts.canVote, true) : '';
    const cardMoreMenu = form && opts.isAdmin ? morePopover(
      `class="btn btn-sm btn-icon btn-ghost-secondary mmx-tip" data-tip="More" aria-label="More actions">${icon('dots-vertical')}`,
      `<form method=post action="/item/${h.id}/mark" class="memex-inline">${hidden(form())}${backField}<input type=hidden name=what value="${unread ? 'read' : 'unread'}"><button class="dropdown-item" data-shortcut-action="read">${icon(unread ? 'eye' : 'eye-off')} ${unread ? 'Mark read' : 'Mark unread'}</button></form>` +
      `<form method=post action="/item/${h.id}/${archived ? 'unarchive' : 'archive'}" class="memex-inline">${hidden(form())}${backField}<button class="dropdown-item" data-shortcut-action="archive">${icon(archived ? 'archive-off' : 'archive')} ${archived ? 'Unarchive' : 'Archive'}</button></form>` +
      `<form method=post action="/item/${h.id}/research" class="memex-inline">${hidden(form())}${backField}<button class="dropdown-item">${icon('flask')} Research</button></form>` +
      `<a href="/item/${h.id}/delete${delBack}" class="dropdown-item text-danger">${icon('trash')} Delete</a>`
    ) : '';
    const summaryHtml = opts.q && h.snippet
      ? `<p class="mmx-summary mmx-clamp-3 mb-2">${highlightSnippet(String(h.snippet))}</p>`
      : (h.summary || h.snippet ? `<p class="mmx-summary mmx-clamp-3 mb-2">${esc(String(h.summary || h.snippet).replace(/<\/?b>/g, ''))}</p>` : '');

    const tags: string[] = Array.isArray(h.tags) ? h.tags : [];
    const shownTags = tags.slice(0, 2).map(t => `<a href="${esc(tagHref(opts.url ?? null, '/', t, 'add'))}" class="badge bg-secondary-lt text-reset text-decoration-none">#${esc(t)}</a>`).join('');
    const moreTags = tags.length > 2 ? `<span class="badge bg-secondary-lt">+${tags.length - 2}</span>` : '';
    const srcName = String(h.source ?? '');
    const catsHtml = catChips(Array.isArray(h.categories) ? h.categories : h.category ? [{ category: h.category, weight: CAT_UNSCORED }] : [], srcName || undefined);
    const sourceLabel = srcName ? displaySourceTitle(srcName, h.source_title) : '';
    const fullTs = String(h.created_at ?? '');
    const relDate = fullTs ? relativeDate(fullTs) : '';
    const researchBadge = researchStatusBadge(h.research_status);
    const held = Boolean(h.held);
    const rs = h.research_status?.state;
    const edgeCls = held || rs === 'failed'
      ? edge('red')
      : rs === 'held' || rs === 'waiting' || rs === 'suggested'
        ? edge('amber')
        : rs === 'ready' || rs === 'running' || rs === 'queued'
          ? edge('grey')
          : '';
    const heldBadge = held ? '<span class="badge bg-danger text-danger-fg"><span aria-hidden="true">⚠</span> Held back</span>' : '';

    const sourceHref = opts.url ? toggleHref(opts.url, '/', 'source', srcName) : `/?source=${encodeURIComponent(srcName)}`;
    const sourcesBadge = isReport && citeCount !== null
      ? `<span class="badge bg-purple-lt">${citeCount} source${citeCount === 1 ? '' : 's'}</span>`
      : '';
    const cardSafeUrl = safeHttpUrl(h.url);
    const cardUrlHtml = cardSafeUrl
      ? `<div class="mmx-card-url mb-1"><a href="${esc(cardSafeUrl)}" target="_blank" rel="noopener noreferrer" class="text-secondary small d-inline-flex align-items-center gap-1 mmx-tip text-decoration-none" data-tip="${esc(cardSafeUrl)}" aria-label="${esc(cardSafeUrl)}"><span>${esc(shortUrl(cardSafeUrl))}</span>${icon('external-link')}</a></div>`
      : '';

    return `<article id="i${h.id}" class="card mmx-card${unread ? ' mmx-unread' : ''}${edgeCls}${demoted ? ' mmx-demoted' : ''}${archived ? ' mmx-archived' : ''}" data-shortcut-card data-item-id="${h.id}">
      <div class="card-body d-flex flex-column p-3">
        <div class="mmx-card-head d-flex align-items-start gap-2 mb-1">
          <span class="mmx-kind-icon mmx-tip text-secondary d-inline-flex align-items-center" tabindex="0" data-tip="${esc(kindLabel(h.kind))}" aria-label="${esc(kindLabel(h.kind))}">${kindIcon(h.kind)}</span>
          <h3 class="mmx-title mmx-clamp-2 flex-grow-1">${unread ? '<span class="visually-hidden">Unread </span>' : ''}<a data-shortcut-open href="/item/${h.id}" class="text-reset">${esc(displayHitTitle(h))}</a></h3>
          <div class="mmx-card-head-acts d-inline-flex align-items-center gap-1">${votesHtml}${starBtn}${cardMoreMenu}</div>
        </div>
        ${cardUrlHtml}
        ${summaryHtml}
        <div class="mmx-card-footer mt-auto pt-2 border-top">
          <div class="mmx-card-meta d-flex flex-wrap align-items-center gap-1 text-secondary small">
            <a href="${esc(sourceHref)}" class="text-reset text-decoration-none">${esc(sourceLabel)}</a>
            <span>·</span>
            <time datetime="${esc(fullTs)}" title="${esc(fullTs)}">${esc(relDate)}</time>
            ${sourcesBadge}
            ${heldBadge}
            ${researchBadge}
            ${isDownvoted ? '<span class="badge bg-warning-lt" data-mmx-downvoted-badge>Downvoted</span>' : ''}
            ${archived ? '<span class="badge bg-secondary text-secondary-fg">Archived</span>' : ''}
            ${catsHtml}
            ${ideaChips(h.ideas, { max: 3, itemHref: `/item/${h.id}` })}
            ${shownTags}${moreTags}
          </div>
        </div>
      </div>
    </article>`;
  };

  // M34 Y-View: dense HN-style list rows without summaries
  if (opts.view === 'list') {
    const startRank = (opts.offset ?? 0) + 1;
    const renderRow = (h: any, idx: number) => {
      const unread = !h.read;
      const starred = Boolean(h.starred);
      const archived = Boolean(h.archived);
      const demoted = Boolean(h.demoted);
      const isReport = h.kind === 'report';
      const citeCount = typeof h.citations_count === 'number' ? h.citations_count : null;
      const up = Number(h.votes?.up ?? 0);
      const mine = h.votes?.mine === 'up' || h.votes?.mine === 'down' ? h.votes.mine : null;
      const upVal = mine === 'up' ? 'none' : 'up';
      const upOn = mine === 'up';
      const upAria = `${upOn ? 'Remove upvote' : 'Upvote'}, ${up} ${up === 1 ? 'vote' : 'votes'}`;
      const upCtrl = form && opts.canVote
        ? `<form method=post action="/item/${h.id}/vote" class="memex-inline">${hidden(form())}${backField}<button name=value value="${upVal}" class="btn btn-sm mmx-toggle mmx-toggle-up${upOn ? ' mmx-act-pressed' : ''} memex-icon-btn mmx-list-up-btn" aria-label="${upAria}" title="${upOn ? 'Remove upvote (+)' : 'Upvote (+)'}" aria-pressed="${upOn}" data-shortcut-action="up">${icon('thumb-up', upOn)}</button></form>`
        : (up > 0 ? `<span class="mmx-list-up-static text-secondary" aria-hidden="true">${icon('thumb-up')}</span>` : '');
      const cardSafeUrl = safeHttpUrl(h.url);
      const domain = cardSafeUrl ? shortUrl(cardSafeUrl).split('/')[0] : '';
      const domainHtml = cardSafeUrl && domain
        ? `<a href="${esc(cardSafeUrl)}" target="_blank" rel="noopener noreferrer" class="mmx-list-domain text-secondary text-decoration-none">(${esc(domain)})</a>`
        : '';
      const srcName = String(h.source ?? '');
      const sourceLabel = srcName ? displaySourceTitle(srcName, h.source_title) : '';
      const sourceHref = opts.url ? toggleHref(opts.url, '/', 'source', srcName) : `/?source=${encodeURIComponent(srcName)}`;
      const fullTs = String(h.created_at ?? '');
      const relDate = fullTs ? relativeDate(fullTs) : '';
      const primaryCatEntry = Array.isArray(h.categories) ? h.categories[0] : null;
      const primaryCat: string = primaryCatEntry?.category || h.category || '';
      const primaryCatBySource = Boolean(primaryCatEntry?.by === 'source' && !primaryCatEntry?.by_person);
      const tags: string[] = Array.isArray(h.tags) ? h.tags.slice(0, 2) : [];
      const researchBadge = researchStatusBadge(h.research_status);
      const held = Boolean(h.held);
      const rs = h.research_status?.state;
      const edgeCls = held || rs === 'failed'
        ? edge('red')
        : rs === 'held' || rs === 'waiting' || rs === 'suggested'
          ? edge('amber')
          : rs === 'ready' || rs === 'running' || rs === 'queued'
            ? edge('grey')
            : '';
      const metaParts: string[] = [
        ...(up > 0 ? [`<span>${up} ${up === 1 ? 'point' : 'points'}</span>`] : []),
        `<a href="${esc(sourceHref)}" class="text-reset text-decoration-none">${esc(sourceLabel)}</a>`,
        `<time datetime="${esc(fullTs)}" title="${esc(fullTs)}">${esc(relDate)}</time>`,
      ];
      if (primaryCat) {
        const catHref = toggleHref(opts.url ?? new URL('http://x/'), '/', 'category', primaryCat);
        const bySrcMark = primaryCatBySource
          ? ` <span class="mmx-cat-src-mark" title="${esc(srcName ? `set by the source ${srcName}` : 'set by the source')}">by source</span>`
          : '';
        metaParts.push(`<a href="${esc(catHref)}" class="text-reset text-decoration-none">${esc(primaryCat)}</a>${bySrcMark}`);
      }
      if (Array.isArray(h.ideas) && h.ideas.length) {
        metaParts.push(ideaChips(h.ideas, { max: 2, itemHref: `/item/${h.id}` }));
      }
      if (tags.length) {
        metaParts.push(tags.map(t => `<a href="${esc(tagHref(opts.url ?? null, '/', t, 'add'))}" class="text-reset text-decoration-none">#${esc(t)}</a>`).join(' '));
      }
      if (isReport && citeCount !== null && citeCount > 0) {
        metaParts.push(`<span>${citeCount} source${citeCount === 1 ? '' : 's'}</span>`);
      }
      if (held) metaParts.push('<span class="badge bg-danger text-danger-fg"><span aria-hidden="true">⚠</span> Held back</span>');
      if (researchBadge) metaParts.push(researchBadge);
      if (opts.q && starred) metaParts.push(`<span class="mmx-hit-mark text-warning" title="Starred" aria-label="Starred">${icon('star', true)}</span>`);
      if (opts.q && mine === 'up') metaParts.push(`<span class="mmx-hit-mark text-success" title="Upvoted" aria-label="Upvoted">${icon('thumb-up', true)}</span>`);
      if (mine === 'down') metaParts.push('<span class="badge bg-warning-lt" data-mmx-downvoted-badge>Downvoted</span>');
      if (archived) metaParts.push('<span class="badge bg-secondary text-secondary-fg">Archived</span>');
      const listStarBtn = form && opts.isAdmin
        ? `<form method=post action="/item/${h.id}/mark" class="memex-inline">${hidden(form())}${backField}<input type=hidden name=what value="${starred ? 'unstar' : 'star'}"><button class="mmx-list-toggle mmx-toggle mmx-toggle-star" data-shortcut-action="star" aria-label="${starred ? 'Unstar' : 'Star'}" title="${starred ? 'Unstar (s)' : 'Star (s)'}" aria-pressed="${starred ? 'true' : 'false'}">${icon('star', starred)}</button></form>`
        : '';
      const listMoreMenu = form && opts.isAdmin ? morePopover(
        `class="mmx-list-toggle" aria-label="More actions" title="More">${icon('dots-vertical')}`,
        `<form method=post action="/item/${h.id}/mark" class="memex-inline">${hidden(form())}${backField}<input type=hidden name=what value="${unread ? 'read' : 'unread'}"><button class="dropdown-item" data-shortcut-action="read">${icon(unread ? 'eye' : 'eye-off')} ${unread ? 'Mark read' : 'Mark unread'}</button></form>` +
        `<form method=post action="/item/${h.id}/${archived ? 'unarchive' : 'archive'}" class="memex-inline">${hidden(form())}${backField}<button class="dropdown-item" data-shortcut-action="archive">${icon(archived ? 'archive-off' : 'archive')} ${archived ? 'Unarchive' : 'Archive'}</button></form>` +
        `<a href="/item/${h.id}/delete${delBack}" class="dropdown-item text-danger">${icon('trash')} Delete</a>`,
        { cls: 'mmx-list-more' }
      ) : '';
      return `<li id="i${h.id}" class="mmx-list-row${unread ? ' mmx-unread' : ''}${edgeCls}${demoted ? ' mmx-demoted' : ''}${archived ? ' mmx-archived' : ''}" data-shortcut-card data-item-id="${h.id}">` +
        `<div class="mmx-list-line1"><span class="mmx-list-rank text-secondary">${startRank + idx}.</span>${upCtrl}<span class="mmx-list-title-wrap"><a data-shortcut-open href="/item/${h.id}" class="mmx-list-title">${unread ? '<span class="visually-hidden">Unread </span>' : ''}${esc(displayHitTitle(h))}</a>${domainHtml ? ` ${domainHtml}` : ''}</span>${listStarBtn}${listMoreMenu}</div>` +
        `<div class="mmx-list-line2">${metaParts.join(' <span aria-hidden="true">·</span> ')}</div>` +
        `</li>`;
    };
    return `<ol class="mmx-list card list-unstyled mb-0">${list.map(renderRow).join('')}</ol>`;
  }

  // Group by day headers in Newest order (when not searching)
  if (!opts.q && opts.order === 'newest') {
    const groups: { label: string; cards: string[] }[] = [];
    for (const h of list) {
      const label = dayHeaderLabel(String(h.created_at ?? ''));
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.cards.push(renderCard(h));
      else groups.push({ label, cards: [renderCard(h)] });
    }
    return groups.map(g => `<h2 class="mmx-day-hdr">${esc(g.label)}</h2><div class="mmx-grid">${g.cards.join('')}</div>`).join('');
  }
  return `<div class="mmx-grid">${list.map(renderCard).join('')}</div>`;
}

const fmtCost = (c: unknown): string | null =>
  typeof c === 'number' && Number.isFinite(c) ? `${(c > 0 && c < 0.0001 ? c.toFixed(6) : c.toFixed(4))} USD` : null;

const fmtUsdShort = (c: unknown): string | null => {
  if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) return null;
  const fixed = c < 0.001 ? c.toFixed(6) : c.toFixed(4);
  return `$${Number(fixed)}`;
};

function shortMonthDay(iso: unknown): string | null {
  if (!iso) return null;
  const ts = iso instanceof Date ? iso.getTime() : typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function researchStatusBadge(st: { state: string; reason?: string | null } | undefined): string {
  if (!st || !st.state) return '';
  const mk = (cls: string, tip: string, label: string) =>
    `<span class="badge ${cls} mmx-tip" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}">${esc(label)}</span>`;
  switch (st.state) {
    case 'ready':
    case 'queued':
      return mk('bg-secondary-lt text-secondary', 'Research queued', 'Research queued');
    case 'running':
      return mk('bg-secondary-lt text-secondary', 'Researching…', 'Researching…');
    case 'waiting': {
      const tip = st.reason === 'daily_limit' ? 'Daily limit reached. Raise the limit in Settings or retry tomorrow.' : (st.reason || 'Research waiting');
      return mk('bg-warning-lt', tip, 'Research waiting');
    }
    case 'held': {
      const tip = st.reason || 'Waiting for estimate approval';
      return mk('bg-warning-lt', tip, 'Review estimate');
    }
    case 'suggested': {
      const tip = st.reason || 'Waiting for your confirm';
      return mk('bg-warning-lt', tip, 'Confirm research');
    }
    case 'failed': {
      const tip = st.reason ? `Research failed: ${st.reason}` : 'Research failed';
      return mk('bg-danger-lt', tip, 'Research failed');
    }
    case 'choose':   // M53: the name means several things; the owner picks on To confirm
      return mk('bg-warning-lt', st.reason || 'Select one or more matches to research', 'Select matches');
    case 'narrow':
      return mk('bg-warning-lt', st.reason || 'Too many different things: narrow the request', 'Narrow the request');
    case 'not-allowed': {
      const tip = st.reason || 'External models off for this source';
      return mk('bg-secondary-lt', tip, 'Not researched');
    }
    default:
      return '';
  }
}

interface ActiveResearchRun {
  id: number;
  title: string;
  body: string;
  state: 'queued' | 'running' | 'waiting' | 'suggested' | 'failed' | 'capped' | 'choose' | 'narrow';
  reason: string | null;
  /** M53: the shared name and its distinct things (choose: the owner picks; narrow: too many, shown in part) */
  name?: string | null;
  candidates?: { name: string; line: string; url: string | null }[] | null;
  total?: number | null;
  created_at: string;
  /** its job waits for the daily limit: the words in numbers (it goes on by itself when the limit is raised) */
  limit_wait?: string | null;
  estimate?: number | null;
  cost_label?: string | null;
}

/** M39: quiet strip at the top of the feed showing the viewer's open and failed research requests. */
function researchRunsStrip(
  runs: readonly ActiveResearchRun[],
  form: () => string,
  backUrl: string,
  opts: { isAdmin: boolean; estimates: readonly { id: number; cost_usd: number }[] },
): string {
  if (!runs.length) return '';
  const rows = runs.map(r => {
    const subj = researchSubject(r.title || '', r.body || '') || r.title || r.body || `#${r.id}`;
    if (r.limit_wait) {
      return `<div class="mmx-research-entry d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="limit">` +
        `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span><a href="/item/${r.id}" class="text-reset fw-medium">${esc(subj)}</a> <span class="text-danger">— ⚠ ${esc(r.limit_wait.slice(0, 240))}</span></span></span>` +
        (opts.isAdmin ? `<a href="/config/limit" class="btn btn-outline-primary btn-sm py-0 px-2">Raise the limit</a>` : '') +
        `</div>`;
    }
    if (r.state === 'choose') {
      return `<div class="mmx-research-entry${edge('amber')} d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="choose">` +
        `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span><a href="/item/${r.id}" class="text-reset fw-medium">${esc(subj)}</a> <span class="text-secondary">— found ${esc(r.total ?? r.candidates?.length ?? 0)} different “${esc(r.name || subj)}”: select one or more</span></span></span>` +
        `<a href="${opts.isAdmin ? `/confirm#pick-${r.id}` : `/item/${r.id}#pick-${r.id}`}" class="btn btn-outline-primary btn-sm py-0 px-2">Choose</a></div>`;
    }
    if (r.state === 'narrow') {
      const shown = (r.candidates ?? []).map(c => c.url && safeHref(c.url) ? `<a href="${esc(c.url)}" rel="noopener noreferrer" target="_blank">${esc(c.name)}</a>` : esc(c.name)).join(', ');
      return `<div class="mmx-research-entry${edge('amber')} d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="narrow">` +
        `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span><a href="/item/${r.id}" class="text-reset fw-medium">${esc(subj)}</a> <span class="text-secondary">— ${esc(r.total ?? 0)} matches for “${esc(r.name || subj)}”, among them ${shown}. Add detail to narrow your search.</span></span></span>` +
        `<span class="btn-list">` +
          // Refine: the Add form with the request's words, to make them narrower and press Research
          `<a href="/add?text=${encodeURIComponent(subj)}&amp;refine=${r.id}" class="btn btn-outline-primary btn-sm py-0 px-2">Refine</a>` +
          `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=item value="${r.id}"><input type=hidden name=action value="dismiss"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-outline-secondary btn-sm py-0 px-2">Dismiss</button></form>` +
        `</span></div>`;
    }
    if (r.state === 'failed' || r.state === 'capped') {
      const reason = String(r.reason || (r.state === 'capped' ? 'it stopped early' : 'unknown error')).slice(0, 140);
      return `<div class="mmx-research-entry${edge('red')} d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="failed">` +
        `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span><span class="text-danger fw-medium">Research failed:</span> <a href="/item/${r.id}" class="text-reset fw-medium">${esc(subj)}</a> <span class="text-secondary">— ${esc(reason)}</span></span></span>` +
        `<span class="btn-list">` +
          `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=item value="${r.id}"><input type=hidden name=action value="retry"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-outline-primary btn-sm py-0 px-2"><span class="text-danger me-1" aria-hidden="true">⚠</span>Retry</button></form>` +
          `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=item value="${r.id}"><input type=hidden name=action value="dismiss"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-outline-secondary btn-sm py-0 px-2">Dismiss</button></form>` +
        `</span></div>`;
    }
    if (r.state === 'waiting') {
      const estId = Number.isSafeInteger(Number(r.estimate)) && Number(r.estimate) > 0 ? Number(r.estimate) : null;
      const estRow = estId ? opts.estimates.find(e => Number(e.id) === estId) : null;
      const costLabel = r.cost_label || (estRow ? upTo(Number(estRow.cost_usd ?? 0)) : '');
      const actions = estId && opts.isAdmin
        ? `<span class="btn-list">` +
            `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=estimate value="${estId}"><input type=hidden name=yes value="true"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-primary btn-sm py-0 px-2">Confirm</button></form>` +
            `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=estimate value="${estId}"><input type=hidden name=yes value="false"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-outline-secondary btn-sm py-0 px-2">Decline</button></form>` +
          `</span>`
        : `<a href="/item/${r.id}" class="btn btn-outline-primary btn-sm py-0 px-2">Confirm</a>`;
      return `<div class="mmx-research-entry d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="waiting">` +
        `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span>Researching: <a href="/item/${r.id}" class="fw-medium text-reset">${esc(subj)}</a>${costLabel ? ` <span class="text-secondary">(${esc(costLabel)})</span>` : ''}</span></span>` +
        `${actions}</div>`;
    }
    if (r.state === 'suggested') {
      // Research: the same word and the same act as on To confirm (the admin's; the request runs on the click, D74)
      const act = opts.isAdmin ? `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=suggestion value="${r.id}"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-outline-primary btn-sm py-0 px-2">Research</button></form>` : '';
      // the owner sees only his own requests here; Dismiss: no research, the note stays
      const dismiss = `<form method=post action="/item/${r.id}/research" class="memex-inline">${hidden(form())}<input type=hidden name=action value="dismiss"><input type=hidden name=back value="${esc(backUrl)}"><button class="btn btn-outline-secondary btn-sm py-0 px-2">Dismiss</button></form>`;
      return `<div class="mmx-research-entry${edge('amber')} d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="suggested">` +
        `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span>Research suggested: <a href="/item/${r.id}" class="fw-medium text-reset">${esc(subj)}</a></span></span>` +
        `<span class="btn-list">${act}${dismiss}</span></div>`;
    }
    return `<div class="mmx-research-entry d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-research-entry="active">` +
      `<span class="d-inline-flex align-items-center gap-1 text-break">${icon('flask')}<span>Researching: <a href="/item/${r.id}" class="fw-medium text-reset">${esc(subj)}</a></span></span>` +
    `</div>`;
  }).join('');
  return `<div class="mmx-research-strip mb-2" data-mmx-research-strip>${rows}</div>`;
}

function renderResearchBlock(
  it: any,
  runs: any[],
  form: () => string,
  isAdmin: boolean,
  deepPending: { estimate: number; costLabel: string } | null = null,
): string {
  const e = it.extra ?? {};
  const curRoute: string = it.route ?? '';
  const job = it.research_job as { id?: number; state: string; wait_reason?: string | null; error?: string | null } | undefined;
  const er = e.research as { state?: string; reason?: string | null; depth?: string; estimate?: number } | undefined;
  const show = curRoute === 'research' || curRoute === 'research-suggested' || runs.length > 0 || Boolean(job) || Boolean(er) || Boolean(deepPending);
  if (!show) return '';

  const doneRuns = runs.filter(r => r.report_item !== null);
  const parts: string[] = [];

  // Pending / terminal status line
  let statusHtml = '';
  let statusCls = 'text-secondary';
  if (deepPending && isAdmin) {
    statusHtml = `<div class="d-flex flex-wrap align-items-center justify-content-between gap-2" data-mmx-deep-confirm>` +
      `<span>Deep research waiting for confirmation (<strong data-mmx-deep-cost>${esc(deepPending.costLabel)}</strong>)</span>` +
      `<span class="btn-list">` +
        `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=estimate value="${deepPending.estimate}"><input type=hidden name=yes value="true"><input type=hidden name=back value="/item/${it.id}"><button class="btn btn-primary btn-sm">Confirm</button></form>` +
        `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=estimate value="${deepPending.estimate}"><input type=hidden name=yes value="false"><input type=hidden name=back value="/item/${it.id}"><button class="btn btn-outline-secondary btn-sm">Decline</button></form>` +
      `</span></div>`;
    statusCls = 'text-warning';
  } else if (job?.state === 'running') {
    statusHtml = er?.depth === 'deep' ? 'Deep researching…' : 'Researching…';
    statusCls = 'text-azure';
  } else if (job?.state === 'waiting') {
    // the daily limit: its numbers and the way out (raising the limit lets the job go at once)
    statusHtml = job.wait_reason === 'daily_limit'
      ? `⚠ ${esc(job.error || 'Daily limit reached. Raise the limit in Settings or retry tomorrow.')}`
      : `Waiting: ${esc(job.wait_reason || 'paused')}`;
    statusCls = job.wait_reason === 'daily_limit' ? 'text-danger' : 'text-warning';
  } else if (job?.state === 'ready') {
    statusHtml = er?.depth === 'deep' ? 'Deep research queued' : 'Research queued';
    statusCls = 'text-azure';
  } else if (er?.state === 'waiting') {
    statusHtml = er.estimate
      ? `Deep research waiting for confirmation · <a href="/confirm">Confirm</a>`
      : 'Deep research waiting for page fetch';
    statusCls = 'text-warning';
  } else if (job?.state === 'held' || (!job && (er?.state === 'suggested' || (curRoute === 'research-suggested' && doneRuns.length === 0 && er?.state !== 'dismissed')))) {
    statusHtml = `Waiting for your confirm · <a href="/confirm">Confirm</a>`;
    statusCls = 'text-warning';
  } else if (job?.state === 'failed' || (!job && er?.state === 'failed')) {
    const shortErr = String(job?.error || er?.reason || 'unknown error').slice(0, 140);
    const retryForm = isAdmin && job?.id
      ? ` · <form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=job value="${esc(job.id)}"><input type=hidden name=action value="retry"><input type=hidden name=back value="/item/${it.id}"><button class="btn btn-sm btn-outline-danger py-0 px-2">Retry</button></form>`
      : '';
    statusHtml = `Research failed: ${esc(shortErr)}${retryForm}`;
    statusCls = 'text-danger';
  } else if (er?.state === 'choose') {   // M53: the owner picks which of its things to research
    const cands = Array.isArray((er as { candidates?: unknown }).candidates) ? (er as { candidates: ChooseCandidate[] }).candidates : [];
    statusHtml = `<div class="mmx-edge-amber" id="pick-${it.id}"><div>${esc(er.reason || 'Found several different things')}</div>${chooseForm(it.id, cands, form, `/item/${it.id}`)}</div>`;
    statusCls = 'text-body';
  } else if (er?.state === 'narrow') {
    statusHtml = `${esc(er.reason || 'Found too many different things')}: reword it and research again`;
    statusCls = 'text-warning';
  } else if (er?.state === 'not-allowed') {
    statusHtml = `Not researched: ${esc(er.reason || 'external models off for this source')}`;
    statusCls = 'text-secondary';
  } else if (!job && (er?.state === 'queued' || (curRoute === 'research' && doneRuns.length === 0))) {
    statusHtml = er?.depth === 'deep' ? 'Deep research queued' : 'Research queued';
    statusCls = 'text-azure';
  } else if (doneRuns.length === 0 && runs.length > 0) {
    const last = runs[runs.length - 1];
    statusHtml = `Research ${esc(last.state)}${last.note ? `: ${esc(String(last.note).slice(0, 140))}` : ''}`;
  }

  if (statusHtml) {
    parts.push(`<div class="${statusCls} fw-medium${doneRuns.length ? ' mb-2' : ''}">${statusHtml}</div>`);
  }

  for (const r of doneRuns) {
    const repTitle = String(r.report_title || r.subject || `Report #${r.report_item}`);
    const refs: { item_id: number; url: string; title?: string }[] = Array.isArray(r.refs) ? r.refs : [];
    const sourcesCount = typeof r.report_citations_count === 'number' ? r.report_citations_count : 0;
    const fetchedCount = refs.filter(ref => typeof ref.url === 'string' && !ref.url.startsWith('memex:')).length;
    const meta: string[] = [];
    const runDepth = typeof r.depth === 'string' && r.depth ? r.depth : (typeof er?.depth === 'string' && er.depth ? er.depth : '');
    if (runDepth) meta.push(runDepth);
    if (sourcesCount > 0) meta.push(`${sourcesCount} source${sourcesCount === 1 ? '' : 's'}`);
    if (fetchedCount > 0) meta.push(`${fetchedCount} page${fetchedCount === 1 ? '' : 's'} fetched`);
    const cost = fmtUsdShort(r.cost_usd);
    if (cost) meta.push(cost);
    const early = r.state === 'capped' ? stoppedEarly(r.note) : null;   // done with its report; what limited it, in plain words
    if (early) meta.push(early);
    const dt = shortMonthDay(r.finished_at || r.report_created_at || r.created_at);
    if (dt) meta.push(dt);
    const metaStr = meta.length ? ` <span class="text-secondary">· ${esc(meta.join(' · '))}</span>` : '';
    const refList = refs.length
      ? `<ul class="mb-0 mt-2 small">${refs.map(ref => `<li><a href="/item/${esc(ref.item_id)}">${esc(ref.title || ref.url)}</a>${ref.title && ref.url && !ref.url.startsWith('memex:') ? ` <span class="text-secondary">${esc(ref.url)}</span>` : ''}</li>`).join('')}</ul>`
      : '';
    parts.push(`<div class="mmx-research-run"><div>Research report: <a href="/item/${esc(r.report_item)}" class="fw-medium">${esc(repTitle)}</a> <span class="text-secondary">(#${esc(r.report_item)})</span>${metaStr}</div>${refList}</div>`);
  }

  if (!parts.length) return '';
  return `<div class="card mb-3"><div class="card-header py-2"><h3 class="card-title h5 mb-0 d-inline-flex align-items-center gap-1">${icon('flask')}Research</h3></div><div class="card-body py-2">${parts.join('<hr class="my-2">')}</div></div>`;
}

interface ItemRewriteCtx {
  est: RewriteEstimate | null;
  canRewrite: boolean;
  formOpen: boolean;
  error?: string;
  origTitle: string | null;
  targetTitle: string | null;
}

function itemView(
  it: any, related: any[], runs: any[], form: () => string, reportRun: any = null,
  duplicates: any[] = [], citedItems: Map<number, { title: string; excerpt: string } | null> = new Map(),
  cats: string[] = Object.keys(DEFAULT_LABELS.category),
  perms: { isAdmin: boolean; canVote: boolean; view?: FeedView } = { isAdmin: true, canVote: true },
  itemGroups: { shared: string[]; all: string[]; warning?: string } | null = null,
  backUrl = '/',
  parentTitle: string | null = null,
  existingIdeas: readonly IdeaBrief[] = [],
  ideaDraft: AddIdeaDraft | null = null,
  rewriteCtx: ItemRewriteCtx | null = null,
  deepPending: { estimate: number; costLabel: string } | null = null,
  m39Ctx: { earlierReports?: { id: number; title: string | null; date: string | null }[]; replacedReport?: { id: number; title: string | null } | null } = {},
): string {
  const e = it.extra ?? {};
  const sum = e.enrich?.summarize;
  const sumText = sum ? String(sum.summary || bodySnippet(it.body, sum.title || it.title, 240)).trim() : '';
  const curCategory: string = e.enrich?.categorize?.category ?? '';
  const curRoute: string = it.route ?? '';
  const archived = Boolean(it.archived_at);
  const starred = Boolean(it.state?.starred);
  const read = Boolean(it.state?.read);
  const iconBtn = (action: string, svg: string, label: string, extra = '', cls = 'btn btn-outline-secondary btn-sm btn-icon', keyHint = '', shortcut = '') => {
    const tip = keyHint ? `${label} (${keyHint})` : label;
    return `<form method=post action="/item/${it.id}/${action}" class="memex-inline">${hidden(form())}${extra}<button class="${cls} mmx-tip" aria-label="${esc(label)}" title="${esc(tip)}" data-tip="${esc(tip)}"${shortcut ? ` data-shortcut-action="${shortcut}"` : ''}>${svg}</button></form>`;
  };
  const btn = (action: string, label: string, extra = '', cls = 'btn btn-outline-secondary btn-sm memex-icon-btn', title = '', shortcut = '') =>
    `<form method=post action="/item/${it.id}/${action}" class="memex-inline">${hidden(form())}${extra}<button class="${cls}"${title ? ` title="${esc(title)}"` : ''}${shortcut ? ` data-shortcut-action="${shortcut}"` : ''}>${label}</button></form>`;
  const cites: { n?: number; url: string | null; title?: string | null; read_at?: string | null; passages?: string[]; item_id?: number | null; picked_from?: string; hidden?: boolean }[] =
    Array.isArray(it.references) && it.references.length
      ? it.references
      : (Array.isArray(e.citations) ? e.citations : []);
  const citeTitleByUrl = new Map<string, string>();
  for (const c of cites) if (c.url && c.title) citeTitleByUrl.set(c.url, c.title);
  const rs = e.research_settings as { depth?: string; plan_model?: string; search_model?: string; write_model?: string; refs?: number; rounds?: number; ceiling_usd?: number } | undefined;
  const reportDepth = rs?.depth || (typeof e.depth === 'string' ? e.depth : '') || (typeof e.mode === 'string' ? e.mode : '');
  const spentCost = fmtUsdShort(e.spent_usd) ?? (reportRun ? fmtCost(reportRun.cost_usd) : null);
  const runModels = rs ? [rs.plan_model, rs.search_model, rs.write_model].filter(Boolean) : [];
  const runDetailHtml = rs && (runModels.length || rs.refs || rs.rounds)
    ? `<details class="mmx-run-detail mt-1 small text-secondary" data-mmx-run-detail><summary>Run details</summary><div class="mt-1">${[
        rs.depth ? `depth: ${esc(rs.depth)}` : '',
        spentCost ? `spent: ${esc(spentCost)}` : '',
        rs.plan_model ? `plan: <code>${esc(rs.plan_model)}</code>` : '',
        rs.search_model ? `search: <code>${esc(rs.search_model)}</code>` : '',
        rs.write_model ? `write: <code>${esc(rs.write_model)}</code>` : '',
        rs.refs ? `refs cap: ${esc(rs.refs)}` : '',
        rs.rounds ? `rounds: ${esc(rs.rounds)}` : '',
      ].filter(Boolean).join(' · ')}</div></details>`
    : '';
  const earlierList = m39Ctx.earlierReports ?? [];
  const earlierHtml = earlierList.length
    ? `<div class="small text-secondary mt-1" data-mmx-earlier-reports>Earlier reports: ${earlierList.map(r => `<a href="/item/${r.id}" class="link-secondary">#${r.id}${r.date ? ` (${esc(r.date)})` : ''}</a>`).join(' · ')}</div>`
    : '';
  const parentLinkText = parentTitle || `#${it.parent_id}`;
  const parent = it.parent_id
    ? `<div class="alert alert-info mb-3 d-block" role="alert"><div class="text-break"><strong>${it.kind === 'report' ? 'Research for' : 'Part of'}:</strong> <a href="/item/${esc(it.parent_id)}" class="alert-link">${esc(parentLinkText)}</a>${reportDepth ? ` <span class="badge bg-azure-lt ms-1">${esc(reportDepth)}</span>` : ''}${spentCost ? ` · <span class="text-secondary">cost: ${esc(spentCost)}</span>` : ''}</div>${earlierHtml}${runDetailHtml}</div>`
    : (runDetailHtml ? `<div class="alert alert-info mb-3 d-block" role="alert">${runDetailHtml}</div>` : '');
  const replacedByReportHtml = m39Ctx.replacedReport
    ? `<div class="alert alert-info mb-3 py-2" role="alert" data-mmx-replaced-by-report><strong>Replaced by report</strong> <a href="/item/${m39Ctx.replacedReport.id}" class="alert-link">#${m39Ctx.replacedReport.id}${m39Ctx.replacedReport.title ? ` — ${esc(m39Ctx.replacedReport.title)}` : ''}</a></div>`
    : '';
  const renderPassages = (passages: unknown) => {
    const list = Array.isArray(passages) ? passages.map(x => String(x ?? '').trim()).filter(Boolean) : [];
    if (!list.length) return '';
    return `<details class="mmx-cite-passages mt-1"><summary class="text-secondary small">${list.length} quoted passage${list.length === 1 ? '' : 's'}</summary><div class="mt-1">${list.map(p => `<blockquote class="mmx-idea-quote mb-1">${esc(p)}</blockquote>`).join('')}</div></details>`;
  };
  const sources = cites.length ? `<div class="card mb-3" data-mmx-sources><div class="card-header"><h3 class="card-title">Sources</h3></div><div class="card-body"><ol class="mb-0">${cites.map((c, idx) => {
    const cidAttr = `id="cite-${idx + 1}"`;
    if (c.hidden) {
      const num = Number.isSafeInteger(Number(c.n)) && Number(c.n) > 0 ? Number(c.n) : idx + 1;
      return `<li ${cidAttr} class="mb-2"><span class="text-secondary">#${num} (not visible)</span></li>`;
    }
    const urlStr = typeof c.url === 'string' ? c.url : '';
    const m = /^memex:item\/(\d+)$/.exec(urlStr);
    if (m) {
      const cid = Number(m[1]);
      const resolved = citedItems.get(cid);
      if (!resolved) {
        const num = Number.isSafeInteger(Number(c.n)) && Number(c.n) > 0 ? Number(c.n) : idx + 1;
        return `<li ${cidAttr} class="mb-2"><span class="text-secondary">#${num} (not visible)</span></li>`;
      }
      const title = resolved.title || c.title || urlStr;
      const excerpt = resolved.excerpt ? `<div class="text-secondary small mt-1">${esc(resolved.excerpt)}</div>` : '';
      return `<li ${cidAttr} class="mb-2"><a href="/item/${cid}" class="fw-medium">${esc(title)}</a> <span class="badge bg-secondary-lt">in memex</span>${excerpt}${renderPassages(c.passages)}</li>`;
    }
    const pickedFromLabel = c.picked_from ? (citeTitleByUrl.get(c.picked_from) || c.picked_from) : '';
    const picked = pickedFromLabel ? ` <span class="badge bg-azure-lt">picked from ${esc(pickedFromLabel)}</span>` : '';
    const savedId = Number.isSafeInteger(Number(c.item_id)) && Number(c.item_id) > 0 ? Number(c.item_id) : null;
    const savedLink = savedId && citedItems.get(savedId)
      ? ` <a href="/item/${savedId}" class="badge bg-secondary-lt text-reset text-decoration-none">in memex</a>`
      : '';
    const readDate = c.read_at ? (shortMonthDay(c.read_at) || String(c.read_at).slice(0, 10)) : null;
    const readHtml = readDate ? ` <span class="text-secondary small" title="${esc(c.read_at)}">· read ${esc(readDate)}</span>` : '';
    const safeUrl = safeHttpUrl(urlStr);
    const titleHtml = safeUrl
      ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(c.title || urlStr)}</a>`
      : `<span>${esc(c.title || urlStr)}</span>`;
    return `<li ${cidAttr} class="mb-2">${titleHtml}${picked}${savedLink}${readHtml} <span class="text-secondary small">${esc(urlStr)}</span>${renderPassages(c.passages)}</li>`;
  }).join('')}</ol></div></div>` : '';
  const fails: { url: string; reason?: string }[] = Array.isArray(e.failed) ? e.failed : Array.isArray(e.research?.failed) ? e.research.failed.map((u: string) => ({ url: u })) : [];
  const failedList = fails.length ? `<div class="alert alert-danger mb-3" role="alert"><h4 class="alert-title">Failed to open</h4><ul class="mb-0">${fails.map(f => `<li>${esc(f.url)}${f.reason ? ` <span class="text-secondary">${esc(f.reason)}</span>` : ''}</li>`).join('')}</ul></div>` : '';
  const research = renderResearchBlock(it, runs, form, perms.isAdmin, deepPending);
  const runTs = (r: any): number => {
    const raw = r.finished_at || r.report_created_at || r.created_at;
    if (!raw) return 0;
    const t = raw instanceof Date ? raw.getTime() : typeof raw === 'string' ? Date.parse(raw) : NaN;
    return Number.isFinite(t) ? t : 0;
  };
  const doneRuns = runs.filter(r => r.report_item !== null);
  const lastRun = doneRuns.length
    ? doneRuns.reduce((best, cur) => (runTs(cur) > runTs(best) ? cur : best))
    : null;
  const lastResearchedDate = lastRun ? shortMonthDay(lastRun.finished_at || lastRun.report_created_at || lastRun.created_at) : null;
  const researchAgainTip = lastResearchedDate ? `Last researched ${lastResearchedDate}` : 'Already researched';
  const researchPrimaryBtn = lastRun
    ? `<form method=post action="/item/${it.id}/research" class="memex-inline">${hidden(form())}<button class="btn btn-outline-primary btn-sm memex-icon-btn mmx-tip" data-tip="${esc(researchAgainTip)}" aria-label="${esc(`Research again (${researchAgainTip})`)}">${icon('flask')}Research again</button></form>`
    : btn('research', `${icon('flask')}Research`, '', 'btn btn-outline-primary btn-sm memex-icon-btn');
  const researchDepthMenu = morePopover(
    `class="btn btn-outline-primary btn-sm px-2" aria-label="Research depth" title="Standard or Deep research">▾`,
    `<form method=post action="/item/${it.id}/research" class="m-0">${hidden(form())}<input type=hidden name=depth value="standard"><button class="dropdown-item">Standard (default)</button></form>` +
      `<form method=post action="/item/${it.id}/research" class="m-0">${hidden(form())}<input type=hidden name=depth value="deep"><button class="dropdown-item">Deep</button></form>`,
    { attrs: 'data-mmx-research-depth-menu', menuCls: 'dropdown-menu-start' }
  );
  const researchBtnHtml = `<span class="d-inline-flex align-items-center gap-1" data-mmx-research-control>${researchPrimaryBtn}${researchDepthMenu}</span>`;
  const routeChoices: string[] = [...ALL_ROUTES];
  if (curRoute && !routeChoices.includes(curRoute)) routeChoices.push(curRoute);
  const routeForm = `<form method=post action="/item/${it.id}/route" class="d-flex align-items-center gap-2">${hidden(form())}<label class="form-label mb-0 small text-secondary" for="item-route">Route</label><select id="item-route" name=route class="form-select form-select-sm w-auto" data-autosubmit>${routeChoices.map(r => `<option value="${esc(r)}"${curRoute === r ? ' selected' : ''}${SETTABLE_ROUTES.has(r) ? '' : ' disabled'}>${esc(routeLabel(r))}</option>`).join('')}</select><noscript><button class="btn btn-outline-secondary btn-sm">Set</button></noscript></form>`;
  const categoryForm = `<form method=post action="/item/${it.id}/category" class="d-flex align-items-center gap-2">${hidden(form())}<label class="form-label mb-0 small text-secondary" for="item-category">Category</label><select id="item-category" name=category class="form-select form-select-sm w-auto" data-autosubmit><option value=""${curCategory ? '' : ' selected'} disabled>choose…</option>${cats.map(c => `<option value="${esc(c)}"${curCategory === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select><noscript><button class="btn btn-outline-secondary btn-sm">Set</button></noscript></form>`;
  const backField = `<input type=hidden name=back value="${esc(backUrl)}">`;
  const delHref = `/item/${it.id}/delete?back=${encodeURIComponent(backUrl)}`;
  const itemSafeUrl = safeHttpUrl(it.url);
  const itemUrlHtml = itemSafeUrl
    ? `<span class="d-inline-flex align-items-center gap-1">· <a href="${esc(itemSafeUrl)}" target="_blank" rel="noopener noreferrer" class="d-inline-flex align-items-center gap-1 text-break">${esc(itemSafeUrl)}${icon('external-link')}</a><button type="button" class="btn btn-ghost-secondary btn-sm btn-icon mmx-tip" data-mmx-copy="${esc(itemSafeUrl)}" aria-label="Copy URL" title="Copy URL" data-tip="Copy URL">${icon('copy')}</button></span>`
    : '';
  const rwMeta = rewriteMetaOf(e);
  const replacedBy = replacedByRewriteId(e);
  const rwEst = rewriteCtx?.est ?? null;
  const rwBannersHtml = rewriteBanners(it.id, {
    rw: rwMeta,
    origTitle: rewriteCtx?.origTitle ?? null,
    replacedBy,
    targetTitle: rewriteCtx?.targetTitle ?? null,
    est: rwEst,
    canRewrite: Boolean(rewriteCtx?.canRewrite),
    form,
  });
  const rwPendingHtml = rwEst?.pending ? rewritePendingBanner(rwEst.id || it.id, rwEst.pending) : '';
  const rwMenuHtml = itemMoreMenu(
    it.id,
    rwEst,
    perms.isAdmin ? { noindex: (it as { noindex?: string | null }).noindex ?? null, hidden: hidden(form()) } : null,
    perms.isAdmin && itemGroups && !itemGroups.shared.length && itemGroups.all.length
      ? { groups: itemGroups.all, hidden: hidden(form()) }
      : null,
    perms.isAdmin ? delHref : null,
  );
  const improveRowHtml = improveRow(it.id, rwEst, form);
  const rwErrBannerHtml = rewriteCtx?.error && !rewriteCtx.formOpen
    ? `<div class="alert alert-danger py-2 mb-3 small" role="alert" data-mmx-rewrite-err>${esc(rewriteCtx.error)}</div>`
    : '';
  const rwFormHtml = rewriteCtx?.formOpen && rwEst?.eligible
    ? rewriteFormCard(it.id, rwEst, form, {
        length: rwMeta?.length,
        lang: rwMeta?.lang,
        how: rwMeta?.how ?? undefined,
        error: rewriteCtx.error,
      })
    : '';
  const rwHintHtml = rewriteHint(it.id, String(it.body ?? ''), rwEst, Boolean(rwMeta), Boolean(rewriteCtx?.formOpen));
  const normTitle = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const pageTitleNorm = normTitle(displayItemTitle(it));
  const rawSumTitle = sum?.title ? String(sum.title) : '';
  const sumTitleNorm = normTitle(rawSumTitle);
  const sameTitle = !sumTitleNorm || sumTitleNorm === pageTitleNorm
    || (pageTitleNorm.endsWith('…') && sumTitleNorm.startsWith(pageTitleNorm.slice(0, -1).trim()))
    || (sumTitleNorm.endsWith('…') && pageTitleNorm.startsWith(sumTitleNorm.slice(0, -1).trim()));
  const sumTitle = sameTitle ? '' : rawSumTitle;
  const sumTags = sum && Array.isArray(sum.tags) ? sum.tags : [];
  const sumCardHtml = sum && (sumTitle || sumText || sumTags.length)
    ? `<div class="card mb-3"><div class="card-status-top bg-primary"></div><div class="card-body">${sumTitle ? `<h3 class="card-title mb-2">${esc(sumTitle)}</h3>` : ''}${sumText ? `<p class="${sumTags.length ? 'mb-2' : 'mb-0'}">${esc(sumText)}</p>` : ''}${sumTags.length ? `<div class="d-flex flex-wrap gap-1">${sumTags.map((t: string) => `<a href="${esc(tagHref(null, '/', t, 'add'))}" class="badge bg-secondary-lt text-reset text-decoration-none">#${esc(t)}</a>`).join('')}</div>` : ''}</div></div>`
    : '';
  return `<div class="d-flex flex-wrap align-items-center gap-2 text-secondary small mb-3">
    <span class="mmx-kind-icon mmx-tip text-secondary d-inline-flex align-items-center" tabindex="0" data-tip="${esc(kindLabel(it.kind))}" aria-label="${esc(kindLabel(it.kind))}">${kindIcon(it.kind)}</span>
    ${catChips(listOf(e.enrich?.categorize), String(it.source ?? '') || undefined)}
    ${ideaChips(it.ideas, { linkToIdeaPage: true })}
    <span>from <strong>${esc(displaySourceTitle(it.source, it.source_title))}</strong>${it.author ? ' by ' + esc(it.author) : ''}</span>
    <span>· ${esc(String(it.created_at).slice(0, 16))}</span>
    ${itemUrlHtml}
    ${archived ? '<span class="badge bg-secondary text-secondary-fg">Archived</span>' : ''}
    ${it.demoted ? '<span class="badge bg-warning-lt" title="Demoted" aria-label="Demoted">demoted</span>' : ''}
    ${it.held ? '<span class="badge bg-danger text-danger-fg">held back</span>' : ''}
    ${(it as { noindex?: string | null }).noindex ? '<span class="badge bg-secondary-lt" title="Not in search, the feed or AI enrichment">not indexed</span>' : ''}
  </div>
  ${rwErrBannerHtml}
  ${sumCardHtml}
  ${parent}
  ${replacedByReportHtml}
  ${rwBannersHtml}
  ${rwPendingHtml}
  ${research}
  ${it.held && perms.isAdmin ? `<div class="alert alert-danger mb-3" role="alert"><div class="d-flex flex-wrap align-items-center justify-content-between gap-2"><span>Held back by the secret scan: not sent to any model.</span><div class="btn-list">${['release', 'purge'].map(a => `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=item value="${it.id}"><input type=hidden name=action value=${a}><button class="btn btn-sm ${a === 'purge' ? 'btn-danger' : 'btn-outline-danger'}">${a === 'release' ? 'Release' : 'Purge'}</button></form>`).join('')}</div></div></div>` : ''}
  <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3" data-shortcut-item data-back-url="${esc(backUrl)}">
    <div class="btn-list align-items-center">
      ${voteControls(it.id, it.votes, form, null, perms.canVote)}
      ${perms.isAdmin ? iconBtn('mark', icon('eye-off'), 'Mark unread', '<input type=hidden name=what value="unread">', 'btn btn-outline-secondary btn-sm btn-icon', 'r', 'read') : ''}
      ${perms.isAdmin ? `<form method=post action="/item/${it.id}/mark" class="memex-inline">${hidden(form())}<input type=hidden name=what value="${starred ? 'unstar' : 'star'}"><button class="btn btn-sm btn-icon mmx-toggle mmx-toggle-star mmx-tip" aria-label="${starred ? 'Unstar' : 'Star'}" title="${starred ? 'Unstar (s)' : 'Star (s)'}" data-tip="${starred ? 'Unstar (s)' : 'Star (s)'}" aria-pressed="${starred ? 'true' : 'false'}" data-shortcut-action="star">${icon('star', starred)}</button></form>` : ''}
      ${researchBtnHtml}
      ${perms.isAdmin ? (archived
        ? btn('unarchive', `${icon('archive-off')}Unarchive`, '', 'btn btn-outline-primary btn-sm memex-icon-btn', 'Unarchive (e)', 'archive')
        : iconBtn('archive', icon('archive'), 'Archive', backField, 'btn btn-outline-secondary btn-sm btn-icon', 'e', 'archive')) : ''}
      ${perms.isAdmin ? addIdeaControl(it.id, form, existingIdeas, ideaDraft) : ''}
      ${improveRowHtml}
      <details class="mmx-more-menu d-inline-block" data-mmx-chat-pop>
        <summary class="btn btn-outline-secondary btn-sm memex-icon-btn">${icon('message')} AI</summary>
        <div class="dropdown-menu dropdown-menu-start mmx-more-dropdown mmx-chat-pop p-3" data-item-id="${it.id}">
          <div class="mmx-chat-hint text-secondary small" data-mmx-chat-hint>Ask a question or pick an action</div>
          <div class="mmx-chat-history" data-mmx-chat-history></div>
          <div class="d-none align-items-center justify-content-between mb-2" data-mmx-chat-clear-row>
            <span class="text-secondary small">Chat</span>
            <button type="button" class="btn btn-sm btn-link text-secondary p-0" data-mmx-chat-clear title="Clear this chat">Clear</button>
          </div>
          <div class="mmx-chat-actions d-flex flex-wrap gap-1 mb-2" data-mmx-chat-actions>
            <button class="btn btn-sm btn-outline-secondary" data-chat-action="summarize">Summarize</button>
            <button class="btn btn-sm btn-outline-secondary" data-chat-action="related">Related</button>
            <button class="btn btn-sm btn-outline-secondary" data-chat-action="tasks">Tasks</button>
            <button class="btn btn-sm btn-outline-secondary" data-chat-action="reply">Reply</button>
            <button class="btn btn-sm btn-outline-secondary" data-chat-action="wiki">Wiki</button>
          </div>
          <div class="mmx-chat-input-row d-flex gap-1">
            <textarea class="form-control form-control-sm" data-mmx-chat-input placeholder="Ask a question…" rows="1"></textarea>
            <button class="btn btn-sm btn-primary" data-mmx-chat-send>Send <kbd class="mmx-btn-kbd">Ctrl+Enter</kbd></button>
          </div>
        </div>
      </details>
      <a href="/item/${it.id}/original" class="btn btn-outline-secondary btn-sm">Original</a>
      ${rwMenuHtml}
    </div>
    ${perms.isAdmin ? `<div class="d-flex flex-wrap align-items-center gap-3">${routeForm}${categoryForm}</div>` : ''}
  </div>
  ${rwMenuHtml ? '<div class="mmx-item-menu-slot" data-mmx-item-menu-slot hidden></div>' : ''}
  ${rwFormHtml}
  ${rwHintHtml}
  <div class="card mb-3"><div class="card-body">${shouldRenderMarkdown(it) ? `<div class="memex-md">${renderMarkdown(String(it.body ?? ''), { citationCount: it.kind === 'report' ? cites.length : 0 })}</div>` : `<pre class="memex-body mb-0">${esc(it.body)}</pre>`}</div></div>
  ${sources}
  ${failedList}
  ${itemGroups && (itemGroups.shared.length > 0 || itemGroups.warning) ? shareCard(`/item/${it.id}/share`, itemGroups.shared, itemGroups.all, form, itemGroups.warning) : ''}
  ${duplicates.length ? `<div class="card mb-3"><div class="card-header"><h3 class="card-title">Duplicates</h3></div><div class="list-group list-group-flush">${duplicates.map(d => `<div class="list-group-item d-flex flex-wrap justify-content-between align-items-center gap-2"><div><a href="/item/${d.id}">${esc(d.title)}</a> <span class="text-secondary small">${esc(d.source)} · ${esc(String(d.created_at).slice(0, 10))}</span></div><span class="badge bg-secondary-lt">${esc(d.how)}</span></div>`).join('')}</div></div>` : ''}
  ${related.length ? `<section class="mmx-related mb-3" aria-label="Related"><h3 class="h4 mb-2">Related</h3>${feedCards(related, form, `/item/${it.id}`, { canVote: perms.canVote, isAdmin: perms.isAdmin, view: perms.view ?? 'cards' })}</section>` : ''}
  <script src="${assetUrl('chat-panel.js')}" defer></script>`;
}

/**
 * M53: a request whose name means several things asks which to research. One amber-edged entry per request (owner
 * action), one checkbox per candidate with the page it was found at, "Research matches" the one primary; no cost (D74).
 */
type ChooseCandidate = { name: string; line: string; url: string | null };

/**
 * M53: the pick form, the same on To confirm and on the request's page: one checkbox per thing (the pick op takes one or
 * more), "Research matches" the one primary. `extra` is more buttons for the same btn-list (Dismiss on To confirm): their
 * own forms sit after this one, and the submit reaches its form by the form attribute.
 */
function chooseForm(id: number, cands: readonly ChooseCandidate[], form: () => string, back: string, extra = ''): string {
  const boxes = cands.map((c, i) => `<label class="form-check mb-0 py-2"><input class="form-check-input" type="checkbox" name="pick" value="${i + 1}"><span class="form-check-label"><span class="fw-medium">${esc(c.name)}</span>${c.line ? ` <span class="text-secondary">— ${esc(c.line)}</span>` : ''}${c.url && safeHref(c.url) ? ` <a href="${esc(c.url)}" rel="noopener noreferrer" target="_blank" class="small text-break">${esc(c.url)}</a>` : ` <span class="text-secondary small">(AI, no page cited)</span>`}</span></label>`).join('');
  return `<form method=post action="/item/${id}/research" id="choose-${id}" data-mmx-choose-form>${hidden(form())}<input type=hidden name=action value="pick"><input type=hidden name=back value="${esc(back)}">` +
    `${boxes}</form>` +
    `<div class="btn-list mt-2"><button form="choose-${id}" class="btn btn-primary btn-sm">Research matches</button>${extra}</div>`;
}

function chooseRows(runs: readonly ActiveResearchRun[], form: () => string): string[] {
  return runs.map(r => {
    const cands = Array.isArray(r.candidates) ? r.candidates : [];
    return `<div class="list-group-item" id="pick-${r.id}" data-mmx-choose="${r.id}">` +
      `<div class="mb-1">Select one or more matches for <a href="/item/${r.id}" class="fw-medium">“${esc(r.name || researchSubject(r.title || '', r.body || '') || r.title)}”</a>.</div>` +
      chooseForm(r.id, cands, form, '/confirm',
        `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=item value="${r.id}"><input type=hidden name=action value="dismiss"><input type=hidden name=back value="/confirm"><button class="btn btn-outline-secondary btn-sm">Dismiss</button></form>`) +
      `</div>`;
  });
}

function formatSuggestionReason(reason: unknown): string {
  const raw = String(reason ?? '').trim();
  if (!raw) return '';
  if (/caller (?:may not start research|without the research right)/i.test(raw)) return 'The requester needs your approval.';
  if (/^asked by client$/i.test(raw)) return 'Requested by a client';
  return raw.replace(/asked by client/gi, 'Requested by a client');
}

function confirmView(st: any, sug: any[], held: any[], form: () => string, catSuggest: SuggestSummary | null = null, choose: readonly ActiveResearchRun[] = []): string {
  const f = (fields: Record<string, string | number | boolean>, label: string, cls = 'btn btn-outline-primary btn-sm') =>
    `<form method=post action="/confirm" class="memex-inline">${hidden(form())}${Object.entries(fields).map(([k, v]) => `<input type=hidden name=${k} value="${esc(v)}">`).join('')}<button class="${cls}">${label}</button></form>`;
  const card = (title: string, items: string[], edgeCls = '', warnGlyph = false) =>
    items.length
      ? `<div class="card mb-3${edgeCls ? ` ${edgeCls}` : ''}"><div class="card-header"><h3 class="card-title">${warnGlyph ? '<span class="text-danger me-1" aria-hidden="true">⚠</span>' : ''}${title}</h3></div><div class="list-group list-group-flush">${items.join('')}</div></div>`
      : '';
  const s = sug.map(x => {
    const why = formatSuggestionReason(x.reason);
    return `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div><a href="/item/${x.id}" class="fw-medium">${esc(x.title)}</a>${why ? ` <span class="text-secondary small">${esc(why)}</span>` : ''}</div><div class="btn-list">${f({ suggestion: x.id }, 'Research', 'btn btn-primary btn-sm')}${f({ item: x.id, action: 'dismiss' }, 'Dismiss', 'btn btn-outline-secondary btn-sm')}</div></div>`;
  });
  const titleBySource = new Map<string, string>();
  for (const src of st.sources ?? []) titleBySource.set(src.name, displaySourceTitle(src.name, src.settings?.title));
  const est = (st.estimates ?? []).filter(estimateNeedsDecision).map((e: any) => {
    const costNum = Number(e.cost_usd ?? 0);
    const costStr = costNum > 0 && costNum < 0.01 ? costNum.toFixed(4) : costNum.toFixed(2);
    const nItems = Number(e.items ?? 0);
    const reason = String(e.reason ?? '');
    const deepMatch = reason.match(/^deep research of item (\d+)$/i);
    if (deepMatch) {
      const itemId = deepMatch[1];
      return `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div><strong>Deep research</strong> · <a href="/item/${esc(itemId)}">Item ${esc(itemId)}</a> · Up to ${esc(costStr)} USD</div><div class="btn-list">${f({ estimate: e.id, yes: true }, 'Approve', 'btn btn-primary btn-sm')}${f({ estimate: e.id, yes: false }, 'Decline', 'btn btn-outline-secondary btn-sm')}</div></div>`;
    }
    const resMatch = reason.match(/^research of item (\d+)$/i);
    if (resMatch) {
      const itemId = resMatch[1];
      return `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div><strong>Research</strong> · <a href="/item/${esc(itemId)}">Item ${esc(itemId)}</a> · Up to ${esc(costStr)} USD</div><div class="btn-list">${f({ estimate: e.id, yes: true }, 'Approve', 'btn btn-primary btn-sm')}${f({ estimate: e.id, yes: false }, 'Decline', 'btn btn-outline-secondary btn-sm')}</div></div>`;
    }
    const catchUpMatch = reason.match(/^catch-up(?:\s+(\d+)\s+messages?)?$/i);
    if (catchUpMatch) {
      const srcLabel = titleBySource.get(e.source) ?? displaySourceTitle(e.source);
      const msgLabel = catchUpMatch[1] ? `Check ${catchUpMatch[1]} ${Number(catchUpMatch[1]) === 1 ? 'message' : 'messages'}` : 'Check missed messages';
      return `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div><strong>${esc(srcLabel)}</strong>: ${esc(msgLabel)}${nItems > 0 ? ` · ${esc(nItems)} ${nItems === 1 ? 'item' : 'items'}` : ''} · Up to ${esc(costStr)} USD</div><div class="btn-list">${f({ estimate: e.id, yes: true }, 'Start', 'btn btn-primary btn-sm')}${f({ estimate: e.id, yes: false }, 'Decline', 'btn btn-outline-secondary btn-sm')}</div></div>`;
    }
    const srcLabel = titleBySource.get(e.source) ?? displaySourceTitle(e.source);
    const itemsPart = nItems > 0 ? ` · ${esc(nItems)} ${nItems === 1 ? 'item' : 'items'}` : '';
    return `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div><strong>${esc(srcLabel)}</strong>: ${esc(reason)}${itemsPart} · Up to ${esc(costStr)} USD</div><div class="btn-list">${f({ estimate: e.id, yes: true }, 'Approve', 'btn btn-primary btn-sm')}${f({ estimate: e.id, yes: false }, 'Decline', 'btn btn-outline-secondary btn-sm')}</div></div>`;
  });
  const parked = (st.parked ?? []).map((j: any) => `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div>${formatParkedJob(j)}</div><div class="btn-list">${f({ job: j.id, action: 'retry' }, 'Retry', 'btn btn-outline-primary btn-sm')}${f({ job: j.id, action: 'drop' }, 'Drop', 'btn btn-outline-danger btn-sm')}</div></div>`);
  const heldRows = held.map(x => {
    const titleStr = String(x.title ?? '');
    const purgePop = `<details class="mmx-more-menu d-inline-block" data-mmx-purge-confirm="${esc(x.id)}">
      <summary class="btn btn-outline-danger btn-sm">Purge</summary>
      <div class="mmx-more-dropdown mmx-purge-pop">
        <p class="small mb-2">Delete item ${esc(x.id)} '${esc(titleStr)}' permanently? This cannot be undone.</p>
        <div class="d-flex align-items-center justify-content-between gap-2">
          <form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=item value="${esc(x.id)}"><input type=hidden name=action value="purge"><button class="btn btn-danger btn-sm">Delete permanently</button></form>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-mmx-pop-close>Cancel</button>
        </div>
      </div>
    </details>`;
    return `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div><a href="/item/${x.id}" class="fw-medium">${esc(x.title)}</a>${(x.scan_hits ?? []).length ? ` <span class="text-secondary small">${esc((x.scan_hits ?? []).join(', '))}</span>` : ''}<div class="text-secondary small mt-1">Release lets this item enter search and AI enrichment. Purge deletes it permanently.</div></div><div class="btn-list">${f({ item: x.id, action: 'release' }, 'Release', 'btn btn-outline-primary btn-sm')}${purgePop}</div></div>`;
  });
  let catCard = '';
  if (catSuggest && (catSuggest.uncategorized > 0 || catSuggest.state === 'ready')) {
    const uncatPhrase = `${esc(catSuggest.uncategorized)} uncategorized`;
    if (catSuggest.selected === 0 && catSuggest.state !== 'ready') {
      catCard = `<p class="text-secondary small mb-3">${uncatPhrase} (none summarized yet).</p>`;
    } else {
      const costLabel = catSuggest.cost_label || upTo(catSuggest.cost_usd);
      const viewBtn = catSuggest.state === 'ready' ? `<a href="/config/categories/suggest" class="btn btn-primary btn-sm">View proposals</a>` : '';
      const goBtn = `<form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="go"><button class="btn btn-outline-primary btn-sm memex-icon-btn">${icon('flask')}Suggest</button></form><span class="text-secondary small">${esc(costLabel)}</span>`;
      const readyPart = catSuggest.selected > 0 ? ` <span class="text-secondary small">· ${esc(catSuggest.selected)} ${catSuggest.selected === 1 ? 'summary' : 'summaries'} ready</span>` : '';
      catCard = `<div class="card mb-3${edge('amber')}"><div class="card-header"><h3 class="card-title">Category suggestions</h3></div><div class="card-body d-flex flex-column align-items-start gap-2"><div><strong>${esc(catSuggest.uncategorized)}</strong> uncategorized${readyPart}</div><div class="btn-list align-items-center">${viewBtn}${goBtn}</div></div></div>`;
    }
  }
  const sections = [
    choose.length ? card('Research: select one or more matches', chooseRows(choose, form), 'mmx-edge-amber') : '',
    card('Research suggestions', s, 'mmx-edge-amber'),
    catCard,
    card('Estimates', est, 'mmx-edge-amber'),
    card('Parked jobs', parked, 'mmx-edge-red', true),
    card('Held back by the secret scan', heldRows, 'mmx-edge-red', true),
  ].filter(Boolean);
  return sections.length ? sections.join('') : '<div class="card"><div class="card-body text-secondary">Nothing waiting for your confirmation.</div></div>';
}

function addView(form: () => string, vals: { text?: string; title?: string; note?: string; category?: string; depth?: 'standard' | 'deep'; refine?: boolean } = {}, categoryMap: Record<string, string> = DEFAULT_LABELS.category): string {
  const cats = Object.entries(categoryMap)
    .map(([k, desc]) => `<option value="${esc(k)}"${vals.category === k ? ' selected' : ''}>${esc(k)} — ${esc(desc)}</option>`).join('');
  const hasOpts = Boolean(vals.title || vals.note || vals.category);
  return `<div class="card"><div class="card-body"><form method=post action="/add">${hidden(form())}
    <div class="mb-3">
      <label class="form-label" for="add-text">Link, topic, or note</label>
      <textarea id="add-text" name="text" class="form-control" rows="6" placeholder="Paste a link, a short topic to research, or a longer note" required autofocus>${esc(vals.text ?? '')}</textarea>
      <div class="form-hint">${vals.refine ? 'Add detail to narrow your research.' : 'Add automatically researches a link or short topic, and stores longer text as a note. Research always starts research.'}</div>${vals.refine ? '<input type=hidden name=refine value="1">' : ''}
    </div>
    <details class="mb-3"${hasOpts ? ' open' : ''}>
      <summary class="text-secondary small mb-2">Optional: title, note, category</summary>
      <div class="row g-3 mb-3 mt-1">
        <div class="col-md-6">
          <label class="form-label" for="add-title">Title <span class="text-secondary fw-normal">(optional)</span></label>
          <input id="add-title" name="title" class="form-control" placeholder="auto-generated if empty" value="${esc(vals.title ?? '')}">
        </div>
        <div class="col-md-6">
          <label class="form-label" for="add-category">Category <span class="text-secondary fw-normal">(optional)</span></label>
          <select id="add-category" name="category" class="form-select"><option value="">Auto (triage)</option>${cats}</select>
        </div>
      </div>
      <div>
        <label class="form-label" for="add-note">Note <span class="text-secondary fw-normal">(optional)</span></label>
        <textarea id="add-note" name="note" class="form-control" rows="2" placeholder="Optional context or why this matters">${esc(vals.note ?? '')}</textarea>
      </div>
    </details>
    <div class="btn-list align-items-center">
      ${vals.refine
        // refining a request (Refine on the strip): Research first, the one primary and the default submit (Enter)
        ? `<button name="action" value="research" class="btn btn-primary memex-icon-btn">${icon('flask')}Research</button>
      <button name="action" value="add" class="btn btn-outline-primary memex-icon-btn">${icon('plus')}Add</button>`
        : `<button name="action" value="add" class="btn btn-primary memex-icon-btn">${icon('plus')}Add</button>
      <button name="action" value="research" class="btn btn-outline-primary memex-icon-btn">${icon('flask')}Research</button>`}
      <select name="depth" class="form-select form-select-sm w-auto" aria-label="Research depth" data-mmx-research-depth>
        <option value="standard"${vals.depth !== 'deep' ? ' selected' : ''}>Standard</option>
        <option value="deep"${vals.depth === 'deep' ? ' selected' : ''}>Deep</option>
      </select>
    </div>
  </form></div></div>`;
}

function categoriesView(
  yaml: string,
  form: () => string,
  o: { saved?: boolean; isDefault?: boolean; count?: number; error?: string; preview?: { removed: string[]; affected_items: number; by_category: Record<string, number> } } = {},
): string {
  const savedBanner = o.saved ? '<div class="alert alert-success mb-3" role="alert">Categories saved. Triage and Add now use the updated list.</div>' : '';
  const errBanner = o.error ? `<div class="alert alert-danger mb-3" role="alert">${esc(o.error)}</div>` : '';
  let previewBox = '';
  if (o.preview) {
    const p = o.preview;
    const cls = p.affected_items > 0 ? 'alert-warning' : 'alert-info';
    const breakdown = Object.entries(p.by_category).map(([k, n]) => `<li><strong>${esc(k)}</strong>: ${esc(n)} item${n === 1 ? '' : 's'}</li>`).join('');
    previewBox = `<div class="alert ${cls} mb-3" role="alert">
      <h4 class="alert-title">Preview (${esc(o.count ?? 0)} categories)</h4>
      <p class="mb-2">${p.affected_items > 0
        ? `<strong>${esc(p.affected_items)}</strong> existing item${p.affected_items === 1 ? '' : 's'} carry a category that would no longer exist:`
        : 'Valid YAML. <strong>0</strong> existing items carry a removed category.'}</p>
      ${breakdown ? `<ul class="mb-2">${breakdown}</ul>` : ''}
      ${p.removed.length && !breakdown ? `<p class="mb-2 small text-secondary">Removed categories (0 items): ${p.removed.map(esc).join(', ')}</p>` : ''}
      <form method=post action="/config/categories" class="mt-2">${hidden(form())}<input type=hidden name=yaml value="${esc(yaml)}"><button name=action value=save class="btn btn-primary btn-sm">Confirm and save</button></form>
    </div>`;
  }
  return `${savedBanner}${errBanner}${previewBox}<div class="card"><div class="card-header d-flex align-items-center justify-content-between">
    <h3 class="card-title mb-0">Predefined categories (YAML)</h3>
    ${o.isDefault ? '<span class="badge bg-secondary-lt">default</span>' : ''}
  </div><div class="card-body"><form method=post action="/config/categories">${hidden(form())}
    <div class="mb-3">
      <label class="form-label" for="cat-yaml">Name: description mapping</label>
      <textarea id="cat-yaml" name="yaml" class="form-control font-monospace" rows="12" required>${esc(yaml)}</textarea>
      <div class="form-hint">One <code>name: description</code> entry per line. Preview shows how many items would lose a category.</div>
    </div>
    <div class="btn-list">
      <button name="action" value="save" class="btn btn-primary">Save</button>
      <button name="action" value="preview" class="btn btn-outline-primary">Preview</button>
    </div>
  </form></div></div>`;
}

interface SourceCatEditCtx {
  knownCats?: Record<string, string>;
  dryRun?: { items: number; categories: string[]; mode: 'fixed' | 'add'; rules: Record<string, string[]> } | null;
  appliedCount?: number | null;
  cleared?: boolean;
  extSkippedCount?: number | null;
  error?: string;
  settingsError?: string;
  priorityError?: string;
  draft?: {
    title?: string;
    external_models?: boolean;
    accepts_research?: boolean;
    visibility?: string;
    priority?: string;
    settingsRaw?: string;
  };
}

function sourceEditView(
  s: any,
  form: () => string,
  srcGroups: { shared: string[]; all: string[] } | null = null,
  catCtx: SourceCatEditCtx = {},
): string {
  const action = `/sources/${encodeURIComponent(s.name)}`;
  const catsAction = `/sources/${encodeURIComponent(s.name)}/categories`;
  const title = typeof s.settings?.title === 'string' ? s.settings.title : '';
  const {
    title: _title,
    categories: rawCats,
    category_mode: rawCatMode,
    category_rules: rawCatRules,
    ...otherSettings
  } = (s.settings ?? {}) as Record<string, unknown>;
  const curCats: string[] = Array.isArray(rawCats) ? rawCats.filter((x): x is string => typeof x === 'string' && Boolean(x)) : [];
  const curMode: 'fixed' | 'add' = rawCatMode === 'add' ? 'add' : 'fixed';
  const curRules: [string, string[]][] = rawCatRules && typeof rawCatRules === 'object' && !Array.isArray(rawCatRules)
    ? Object.entries(rawCatRules as Record<string, unknown>)
        .filter(([k, v]) => Boolean(k) && Array.isArray(v) && v.length > 0)
        .map(([k, v]) => [k, (v as unknown[]).map(String).filter(Boolean)])
    : [];
  const knownCats = catCtx.knownCats ?? {};
  const knownListOpts = Object.entries(knownCats)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, desc]) => `<option value="${esc(id)}">${esc(desc && desc !== id ? `${id} — ${desc}` : id)}</option>`)
    .join('');
  const yesNo = (id: string, name: string, label: string, cur: boolean) =>
    `<div class="col-md-6"><label class="form-label" for="${id}">${label}</label><select id="${id}" name="${name}" class="form-select"><option value="no"${!cur ? ' selected' : ''}>no</option><option value="yes"${cur ? ' selected' : ''}>yes</option></select></div>`;
  const heldBadge = `${s.held_deliveries > 0 ? `<span class="badge bg-yellow-lt">${esc(s.held_deliveries)} held</span>` : ''}${s.held_stuck > 0 ? `<span class="badge bg-red-lt">${esc(s.held_stuck)} stuck</span>` : ''}`;
  const chatNote = s.connector === 'chat'
    ? '<div class="alert alert-info mb-3" role="note">Edits and removals are not forwarded; Telegram replays after downtime, Slack does not; messages during a pause are kept and stored on resume.</div>'
    : '';
  const extSkippedBanner = typeof catCtx.extSkippedCount === 'number' && catCtx.extSkippedCount > 0
    ? `<div class="alert alert-info mb-3" role="status" data-mmx-ext-models-skipped>External models enabled. <strong>${esc(catCtx.extSkippedCount)}</strong> ${catCtx.extSkippedCount === 1 ? 'item was' : 'items were'} skipped while external models were off (not queued automatically). To enrich them, run: <code>mmx admin enrich-missing --source ${esc(s.name)} --yes</code></div>`
    : '';
  const dryRunBanner = catCtx.dryRun
    ? `<div class="alert alert-info mb-3" role="status" data-mmx-source-cats-confirm>
        <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
          <div><strong>Source categories saved.</strong> Applies to <strong>${esc(catCtx.dryRun.items)}</strong> ${catCtx.dryRun.items === 1 ? 'item' : 'items'} (no model calls).</div>
          <form method=post action="${catsAction}" class="memex-inline">${hidden(form())}
            ${catCtx.dryRun.categories.map(c => `<input type=hidden name=categories value="${esc(c)}">`).join('')}
            <input type=hidden name=category_mode value="${esc(catCtx.dryRun.mode)}">
            ${Object.entries(catCtx.dryRun.rules).map(([p, list]) => `<input type=hidden name=rule_prefix value="${esc(p)}"><input type=hidden name=rule_categories value="${esc(list.join(','))}">`).join('')}
            <input type=hidden name=yes value="true">
            <button class="btn btn-primary btn-sm">Confirm</button>
          </form>
        </div>
      </div>`
    : '';
  const appliedBanner = typeof catCtx.appliedCount === 'number'
    ? `<div class="alert alert-success mb-3" role="status" data-mmx-source-cats-applied>Applied source categories to <strong>${esc(catCtx.appliedCount)}</strong> ${catCtx.appliedCount === 1 ? 'item' : 'items'}.</div>`
    : '';
  const clearedBanner = catCtx.cleared
    ? '<div class="alert alert-info mb-3" role="status" data-mmx-source-cats-cleared>Source categories cleared. Items return to normal categorization on their next categorize.</div>'
    : '';
  const chipsHtml = curCats.length
    ? curCats.map(c => `<span class="badge bg-secondary-lt mmx-cat-chip" data-mmx-cat-chip="${esc(c)}"><input type=hidden name=categories value="${esc(c)}"><span>${esc(c)}</span><button type="button" class="mmx-cat-chip-rm" data-mmx-cat-remove aria-label="Remove ${esc(c)}">&times;</button></span>`).join('')
    : '<span class="text-secondary small" data-mmx-cat-empty>None set (items use model categories).</span>';
  const rulesSection = s.connector === 'folder'
    ? `<div class="mb-3" data-mmx-cat-rules>
        <label class="form-label">Folder prefix rules <span class="text-secondary fw-normal small">(optional)</span></label>
        <div data-mmx-cat-rules-list>
          ${curRules.map(([pref, list]) => `<div class="row g-2 align-items-center mb-2 mmx-cat-rule-row" data-mmx-rule-row>
            <div class="col-sm-5"><input type=text name=rule_prefix class="form-control form-control-sm font-monospace" value="${esc(pref)}" placeholder="prefix/ (e.g. contracts/)"></div>
            <div class="col-sm-6"><input type=text name=rule_categories class="form-control form-control-sm" value="${esc(list.join(', '))}" placeholder="category ids (comma-separated)"></div>
            <div class="col-sm-1 text-end"><button type="button" class="btn btn-ghost-secondary btn-sm btn-icon" data-mmx-rule-remove aria-label="Remove rule">&times;</button></div>
          </div>`).join('')}
          <div class="row g-2 align-items-center mb-2 mmx-cat-rule-row" data-mmx-rule-row>
            <div class="col-sm-5"><input type=text name=rule_prefix class="form-control form-control-sm font-monospace" placeholder="prefix/ (e.g. contracts/)"></div>
            <div class="col-sm-6"><input type=text name=rule_categories class="form-control form-control-sm" placeholder="category ids (comma-separated)"></div>
            <div class="col-sm-1 text-end"><button type="button" class="btn btn-ghost-secondary btn-sm btn-icon" data-mmx-rule-remove aria-label="Remove rule">&times;</button></div>
          </div>
        </div>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-mmx-rule-add>+ Add rule</button>
        <div class="form-hint">Path prefix inside the folder root &rarr; category ids. Longest matching prefix wins.</div>
      </div>`
    : '';
  const catsCard = `<div class="card mb-3" data-mmx-source-categories>
    <div class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
      <h3 class="card-title mb-0">Categories</h3>
      ${curCats.length || curRules.length ? `<span class="badge bg-secondary-lt">${esc(curMode)}</span>` : ''}
    </div>
    <div class="card-body">
      ${dryRunBanner}${appliedBanner}${clearedBanner}
      <form method=post action="${catsAction}">${hidden(form())}
        <div class="mb-2">
          <div class="d-flex flex-wrap align-items-center gap-1 mb-2" data-mmx-cat-chips>${chipsHtml}</div>
          <div class="input-group input-group-sm">
            <input type=text name=add_category list="mmx-known-cats" class="form-control" data-mmx-cat-input placeholder="Add category (existing or new id)…">
            <button type="button" class="btn btn-outline-secondary" data-mmx-cat-add>Add</button>
          </div>
          <datalist id="mmx-known-cats">${knownListOpts}</datalist>
          <details class="mt-2" data-mmx-cat-create>
            <summary class="small text-secondary">Create new category with description</summary>
            <div class="row g-2 mt-1">
              <div class="col-sm-4"><input type=text name=new_category_id class="form-control form-control-sm" data-mmx-cat-create-id placeholder="new id (e.g. real-estate)"></div>
              <div class="col-sm-6"><input type=text name=new_category_desc class="form-control form-control-sm" data-mmx-cat-create-desc placeholder="Short description (optional)"></div>
              <div class="col-sm-2"><button type="button" class="btn btn-outline-primary btn-sm w-100" data-mmx-cat-create-btn>Create</button></div>
            </div>
          </details>
        </div>
        <div class="mb-3 mt-3">
          <label class="form-label">Mode</label>
          <div class="d-flex flex-wrap gap-3">
            <label class="form-check form-check-inline mb-0"><input class="form-check-input" type="radio" name="category_mode" value="fixed"${curMode === 'fixed' ? ' checked' : ''}><span class="form-check-label">Fixed <span class="text-secondary small">(replaces model categories)</span></span></label>
            <label class="form-check form-check-inline mb-0"><input class="form-check-input" type="radio" name="category_mode" value="add"${curMode === 'add' ? ' checked' : ''}><span class="form-check-label">Add <span class="text-secondary small">(merges with model categories)</span></span></label>
          </div>
        </div>
        ${rulesSection}
        <div class="btn-list">
          <button class="btn btn-primary btn-sm">Save categories</button>
          ${curCats.length || curRules.length ? '<button name="clear_categories" value="1" class="btn btn-outline-secondary btn-sm">Clear</button>' : ''}
        </div>
      </form>
    </div>
  </div>`;
  const draft = catCtx.draft;
  const formTitle = draft?.title !== undefined ? draft.title : title;
  const formExt = draft?.external_models !== undefined ? draft.external_models : Boolean(s.external_models);
  const formRes = draft?.accepts_research !== undefined ? draft.accepts_research : Boolean(s.accepts_research);
  const formVis = draft?.visibility !== undefined ? draft.visibility : (s.visibility === 'public' ? 'public' : 'private');
  const formPri = draft?.priority !== undefined ? draft.priority : String(s.priority ?? 0);
  const formSettings = draft?.settingsRaw !== undefined ? draft.settingsRaw : JSON.stringify(otherSettings, null, 2);
  const errBanner = catCtx.error
    ? `<div class="alert alert-danger${edge('red')} d-flex align-items-center gap-2 mb-3" role="alert"><span class="text-danger" aria-hidden="true">${icon('alert-triangle')}</span><span>${esc(catCtx.error)}</span></div>`
    : '';
  const titleOrName = `${title} ${s.name}`.toLowerCase();
  const connLower = String(s.connector ?? '').toLowerCase();
  const showConnector = Boolean(connLower) && !titleOrName.includes(connLower);
  const main = `${errBanner}${extSkippedBanner}${chatNote}<div class="card mb-3"><div class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
    <h3 class="card-title mb-0 d-flex flex-wrap align-items-center gap-2"><span>${esc(title || 'Settings')}</span><span class="badge ${s.enabled ? 'bg-green-lt' : 'bg-secondary-lt'}">${s.enabled ? 'On' : 'Paused'}</span>${showConnector ? `<span class="text-secondary fw-normal small">${esc(s.connector)}</span>` : ''}</h3>
    ${heldBadge ? `<div class="d-flex gap-1">${heldBadge}</div>` : ''}
  </div><div class="card-body"><form method=post action="${action}">${hidden(form())}
    <div class="mb-3"><label class="form-label" for="edit-title">Display name (optional)</label><input id="edit-title" name="title" class="form-control" maxlength="80" value="${esc(formTitle)}"><div class="form-hint">Up to 80 characters. Leave blank to use the source name.</div></div>
    <div class="row g-3 mb-3">
      ${yesNo('edit-ext', 'external_models', 'Allow external models?', formExt)}
      ${yesNo('edit-res', 'accepts_research', 'Accept research requests?', formRes)}
      <div class="col-md-6"><label class="form-label" for="edit-vis">Visibility</label><select id="edit-vis" name="visibility" class="form-select"><option value="private"${formVis !== 'public' ? ' selected' : ''}>private</option><option value="public"${formVis === 'public' ? ' selected' : ''}>public</option></select></div>
      <div class="col-md-6"><label class="form-label" for="edit-pri">Priority</label><input id="edit-pri" name="priority" type="number" class="form-control${catCtx.priorityError ? ' is-invalid' : ''}" value="${esc(formPri)}"${catCtx.priorityError ? ' autofocus aria-invalid="true"' : ''}>${catCtx.priorityError ? `<div class="invalid-feedback d-flex align-items-center gap-1${edge('red')} ps-2" role="alert" data-mmx-field-error="priority">${icon('alert-triangle')}<span>${esc(catCtx.priorityError)}</span></div>` : ''}</div>
    </div>
    <div class="mb-3"><label class="form-label" for="edit-settings">Settings (JSON)</label><textarea id="edit-settings" name="settings" class="form-control font-monospace${catCtx.settingsError ? ' is-invalid' : ''}" rows="5"${catCtx.settingsError ? ' autofocus aria-invalid="true"' : ''}>${esc(formSettings)}</textarea>${catCtx.settingsError ? `<div class="invalid-feedback d-flex align-items-center gap-1${edge('red')} ps-2" role="alert" data-mmx-field-error="settings">${icon('alert-triangle')}<span>${esc(catCtx.settingsError)}</span></div>` : ''}<div class="form-hint">Changes merge with existing settings. Enter names only. Never paste secrets.</div></div>
    <div class="d-flex align-items-center justify-content-between gap-2"><button class="btn btn-primary">Save</button><a href="/sources" class="btn btn-outline-secondary">Cancel</a></div>
  </form></div></div>`;
  const shares = srcGroups && (srcGroups.shared.length || srcGroups.all.length)
    ? shareCard(`/sources/${encodeURIComponent(s.name)}/share`, srcGroups.shared, srcGroups.all, form)
    : '';
  return main + catsCard + shares;
}

function sourcesView(d: any, form: () => string): string {
  const act = (name: string, action: string, label: string) => `<form method=post action="/sources" class="memex-inline">${hidden(form())}<input type=hidden name=name value="${esc(name)}"><input type=hidden name=action value=${action}><button class="btn btn-outline-secondary btn-sm">${label}</button></form>`;
  const list = d.sources ?? [];
  const hasLastRun = list.some((s: any) => Boolean(s.last_run));
  const hasLastError = list.some((s: any) => Boolean(s.last_error));
  const colCount = 6 + (hasLastRun ? 1 : 0) + (hasLastError ? 1 : 0);
  const rows = list.map((s: any) => {
    const title = typeof s.settings?.title === 'string' && s.settings.title ? s.settings.title : '';
    const srcCats: string[] = Array.isArray(s.settings?.categories) ? s.settings.categories.filter((x: unknown): x is string => typeof x === 'string' && Boolean(x)) : [];
    const catMode = s.settings?.category_mode === 'add' ? 'add' : 'fixed';
    const catsLine = srcCats.length
      ? `<div class="mt-1 d-flex flex-wrap gap-1">${srcCats.map(c => `<span class="badge bg-secondary-lt">${esc(c)}</span>`).join('')}<span class="text-secondary small">${esc(catMode)}</span></div>`
      : '';
    const label = title
      ? `<div class="fw-medium"><a href="/sources/${encodeURIComponent(s.name)}" class="text-reset">${esc(title)}</a></div><div class="text-secondary small">${esc(s.name)}</div>${catsLine}`
      : `<a href="/sources/${encodeURIComponent(s.name)}" class="text-reset fw-medium">${esc(s.name)}</a>${catsLine}`;
    return `<tr>
    <td data-label="Name">${label}</td>
    <td data-label="Connector"><span class="badge bg-azure-lt">${esc(s.connector)}</span></td>
    <td data-label="State"><span class="badge ${s.enabled ? 'bg-green-lt' : 'bg-secondary-lt'}">${s.enabled ? 'on' : 'paused'}</span>${s.held_deliveries > 0 ? ` <span class="badge bg-yellow-lt">${esc(s.held_deliveries)} held</span>` : ''}${s.held_stuck > 0 ? ` <span class="badge bg-red-lt">${esc(s.held_stuck)} stuck</span>` : ''}</td>
    <td data-label="External models">${s.external_models ? 'yes' : 'no'}</td>
    <td data-label="Research">${s.accepts_research ? 'yes' : 'no'}</td>
    ${hasLastRun ? `<td data-label="Last run" class="text-secondary small">${esc(s.last_run ?? '')}</td>` : ''}
    ${hasLastError ? `<td data-label="Last error" class="text-danger small">${esc(s.last_error ?? '')}</td>` : ''}
    <td class="text-end mmx-src-acts"><div class="btn-list flex-nowrap justify-content-end"><a href="/sources/${encodeURIComponent(s.name)}" class="btn btn-outline-primary btn-sm">Edit</a>${s.enabled ? act(s.name, 'pause', 'Pause') : act(s.name, 'resume', 'Resume')}${act(s.name, 'sync', 'Sync')}</div></td>
  </tr>`;
  }).join('');
  const conns = (d.connectors ?? []).map((c: any) => `<option>${esc(c.name)}</option>`).join('');
  return `<div class="card mb-3"><div class="table-responsive"><table class="table table-vcenter card-table mmx-sources-table">
    <thead><tr><th>name</th><th>connector</th><th>state</th><th>external models</th><th>research</th>${hasLastRun ? '<th>last run</th>' : ''}${hasLastError ? '<th>last error</th>' : ''}<th class="w-1"></th></tr></thead>
    <tbody>${rows || `<tr><td colspan="${colCount}" class="text-secondary">No sources configured.</td></tr>`}</tbody>
  </table></div></div>
  <div class="card"><div class="card-header"><h3 class="card-title">Add a source</h3></div><div class="card-body"><form method=post action="/sources">${hidden(form())}
    <div class="row g-3 mb-3">
      <div class="col-md-6"><label class="form-label" for="src-name">Name</label><input id="src-name" name=name class="form-control" placeholder=name required></div>
      <div class="col-md-6"><label class="form-label" for="src-conn">Connector</label><select id="src-conn" name=connector class="form-select">${conns}</select></div>
      <div class="col-12"><label class="form-label" for="src-title">Display name (optional)</label><input id="src-title" name=title class="form-control" maxlength="80"><div class="form-hint">Up to 80 characters. Leave blank to use the source name.</div></div>
      <div class="col-md-6"><label class="form-label" for="src-ext">Allow external models?</label><select id="src-ext" name=external_models class="form-select"><option value=no>no</option><option value=yes>yes</option></select></div>
      <div class="col-md-6"><label class="form-label" for="src-res">Accept research requests?</label><select id="src-res" name=accepts_research class="form-select"><option value=no>no</option><option value=yes>yes</option></select></div>
    </div>
    <div class="mb-3"><label class="form-label" for="src-settings">Settings (JSON)</label><textarea id="src-settings" name=settings class="form-control font-monospace" rows=3 placeholder='{"filescan_agent":"#filescan/notes@…","root":"notes"}'></textarea><div class="form-hint">Enter names only. Never paste secrets.</div></div>
    <div class="btn-list"><button name=action value=add class="btn btn-primary">Add</button><button name=action value=test class="btn btn-outline-secondary">Test</button></div>
  </form></div></div>`;
}

interface ResolvedTheme {
  pref: ThemePref;
  resolved?: 'light' | 'dark';
}

function parseTheme(raw: string | undefined | null): ThemePref {
  return raw === 'light' || raw === 'dark' ? raw : 'auto';
}

function resolveTheme(req: Request): ResolvedTheme {
  const pref = parseTheme(cookie(req, 'mx_theme'));
  if (pref === 'light' || pref === 'dark') return { pref, resolved: pref };
  const hint = req.headers.get('sec-ch-prefers-color-scheme')?.toLowerCase().trim();
  if (hint === 'dark' || hint === 'light') return { pref: 'auto', resolved: hint };
  return { pref: 'auto' };
}

function head(title: string, theme: ResolvedTheme = { pref: 'auto' }, extraHead = ''): string {
  const bsAttr = theme.resolved ? ` data-bs-theme="${theme.resolved}"` : '';
  return `<!doctype html><html lang="en" data-mmx-theme="${theme.pref}"${bsAttr}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · memex</title><script src="${assetUrl('theme.js')}"></script><link rel="icon" type="image/svg+xml" href="${assetUrl('memex-mark.svg')}"><link rel="apple-touch-icon" sizes="180x180" href="${assetUrl('apple-touch-icon.png')}"><link rel="stylesheet" href="${assetUrl('tabler.min.css')}"><link rel="stylesheet" href="${assetUrl('memex.css')}"><script src="${assetUrl('tabler.min.js')}" defer></script><script src="${assetUrl('memex.js')}" defer></script>${extraHead}</head>`;
}

function htmlResponse(html: string, status = 200, setCookie?: string | string[]): Response {
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': CSP,
    'cache-control': 'no-store',
    'accept-ch': 'Sec-CH-Prefers-Color-Scheme',
    'vary': 'Sec-CH-Prefers-Color-Scheme',
  });
  if (typeof setCookie === 'string') headers.append('set-cookie', setCookie);
  else if (Array.isArray(setCookie)) for (const c of setCookie) headers.append('set-cookie', c);
  return new Response(html, { status, headers });
}

const MEMEX_HERO_SVG = `<svg class="memex-hero-svg mx-auto mb-3" viewBox="0 0 320 200" width="320" height="200" fill="none" role="img" aria-label="Memex connected knowledge trails illustration">
  <rect class="mmx-hero-bg" x="8" y="8" width="304" height="184" rx="16" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1.5"/>
  <path d="M72 64 C112 64, 120 100, 160 100" stroke="#4299e1" stroke-width="2" stroke-dasharray="4 4"/>
  <path d="M72 138 C112 138, 120 100, 160 100" stroke="#4299e1" stroke-width="2"/>
  <path d="M160 100 C200 100, 208 62, 248 62" stroke="#206bc4" stroke-width="2"/>
  <path d="M160 100 C200 100, 208 140, 248 140" stroke="#667eea" stroke-width="2" stroke-dasharray="4 4"/>
  <rect class="mmx-hero-node" x="34" y="44" width="44" height="40" rx="8" fill="#ffffff" stroke="#94a3b8" stroke-width="1.5"/>
  <line x1="44" y1="58" x2="68" y2="58" stroke="#206bc4" stroke-width="2.5" stroke-linecap="round"/>
  <line x1="44" y1="67" x2="64" y2="67" stroke="#94a3b8" stroke-width="2" stroke-linecap="round"/>
  <line class="mmx-hero-line-muted" x1="44" y1="74" x2="58" y2="74" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
  <rect class="mmx-hero-node" x="34" y="118" width="44" height="40" rx="8" fill="#ffffff" stroke="#94a3b8" stroke-width="1.5"/>
  <circle cx="50" cy="134" r="6" stroke="#206bc4" stroke-width="2"/>
  <line x1="54.5" y1="138.5" x2="64" y2="148" stroke="#206bc4" stroke-width="2" stroke-linecap="round"/>
  <rect class="mmx-hero-node" x="242" y="42" width="44" height="40" rx="8" fill="#ffffff" stroke="#94a3b8" stroke-width="1.5"/>
  <line x1="252" y1="56" x2="276" y2="56" stroke="#4299e1" stroke-width="2.5" stroke-linecap="round"/>
  <line x1="252" y1="65" x2="272" y2="65" stroke="#94a3b8" stroke-width="2" stroke-linecap="round"/>
  <line class="mmx-hero-line-muted" x1="252" y1="72" x2="266" y2="72" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
  <rect class="mmx-hero-node" x="242" y="120" width="44" height="40" rx="8" fill="#ffffff" stroke="#94a3b8" stroke-width="1.5"/>
  <path d="M264 130 L267 137 L274 140 L267 143 L264 150 L261 143 L254 140 L261 137 Z" fill="#667eea"/>
  <circle cx="160" cy="100" r="30" fill="#206bc4"/>
  <circle cx="160" cy="100" r="38" stroke="#206bc4" stroke-width="1.5" opacity="0.25"/>
  <path d="M148 92 H172 M148 100 H172 M148 108 H164" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round"/>
</svg>`;

const loginHelp = () => `<details class="mt-4 pt-3 border-top" data-mmx-login-help>
  <summary class="text-secondary small fw-medium">How to get a token</summary>
  <div class="mt-2">
    <p class="text-secondary small mb-2">On the memex host, run:</p>
    <code class="memex-login-cmd mb-2">mmx token issue &lt;name&gt; admin --label web</code>
    <p class="text-secondary small mb-2">The token is shown once; paste it here.</p>
    <p class="text-secondary small mb-0">Other roles: <strong>client</strong> = an AI tool or another reader with chosen scope; <strong>reader</strong> = the private feed only.</p>
  </div>
</details>`;

function authPage(
  title: string,
  body: string,
  status = 200,
  meta: { version: string; hostname: string; theme?: ResolvedTheme } = { version: memexVersion(), hostname: osHostname() },
): Response {
  const html = `${head(title, meta.theme)}<body class="d-flex flex-column"><div class="page page-center"><div class="container container-normal py-4">
    <div class="row align-items-center g-4">
      <div class="col-lg order-1 order-lg-2">
        <div class="card card-md"><div class="card-body">
          <h2 class="h2 text-center mb-4">${esc(title)}</h2>
          ${body}
          ${loginHelp()}
        </div></div>
      </div>
      <div class="col-lg order-2 order-lg-1 text-center text-lg-start">
        <div class="mb-3"><a href="/" class="d-inline-flex flex-column align-items-center align-items-lg-start gap-2 text-reset text-decoration-none"><img src="${assetUrl('memex-mark.svg')}" alt="" width="64" height="64" class="memex-brand-mark"><span class="navbar-brand navbar-brand-autodark fs-1 fw-bold p-0">memex</span></a></div>
        ${MEMEX_HERO_SVG}
        <p class="text-secondary mb-3">Search your notes, mail, chats and files together.</p>
        <div class="d-flex justify-content-center justify-content-lg-start gap-3 small">
          <a href="https://memex.work" rel="noopener noreferrer" class="mmx-tap-link">memex.work</a>
          <span class="text-secondary">·</span>
          <a href="https://parf.dev" rel="noopener noreferrer" class="mmx-tap-link">parf.dev</a>
        </div>
      </div>
    </div>
    <footer class="text-center text-secondary small mt-4">memex ${esc(meta.version)} installed at ${esc(meta.hostname)}</footer>
  </div></div></body></html>`;
  return htmlResponse(html, status);
}

/** The signed-in principal from a `help` answer. */
function whoOf(d: unknown): Who | null {
  const y = (d as any)?.you;
  return y ? { name: String(y.name), role: String(y.role) } : null;
}

const SHORTCUTS_MODAL = `<div class="modal modal-blur fade" id="memex-shortcuts-modal" tabindex="-1" role="dialog" aria-labelledby="memex-shortcuts-title" aria-hidden="true">
  <div class="modal-dialog modal-dialog-centered" role="document">
    <div class="modal-content">
      <div class="modal-header">
        <h3 class="modal-title" id="memex-shortcuts-title">Keyboard shortcuts</h3>
        <button type="button" class="btn-close" data-shortcuts-close aria-label="Close"></button>
      </div>
      <div class="modal-body">
        <div class="row g-3 small">
          <div class="col-sm-6">
            <div class="subheader mb-2">Anywhere</div>
            <dl class="row mb-0">
              <dt class="col-4"><kbd>?</kbd></dt><dd class="col-8 mb-1">Show shortcuts</dd>
              <dt class="col-4"><kbd>/</kbd></dt><dd class="col-8 mb-1">Focus search</dd>
              <dt class="col-4"><kbd>a</kbd></dt><dd class="col-8 mb-1">Add item</dd>
              <dt class="col-4"><kbd>g</kbd> <kbd>f</kbd></dt><dd class="col-8 mb-1">Feed</dd>
              <dt class="col-4"><kbd>g</kbd> <kbd>c</kbd></dt><dd class="col-8 mb-1">To confirm</dd>
              <dt class="col-4"><kbd>g</kbd> <kbd>s</kbd></dt><dd class="col-8 mb-1">Sources</dd>
              <dt class="col-4"><kbd>g</kbd> <kbd>t</kbd></dt><dd class="col-8 mb-1">Status</dd>
              <dt class="col-4"><kbd>g</kbd> <kbd>,</kbd></dt><dd class="col-8 mb-1">Categories</dd>
              <dt class="col-4"><kbd>w</kbd></dt><dd class="col-8 mb-1">Full width</dd>
              <dt class="col-4"><kbd>v</kbd></dt><dd class="col-8 mb-1">Cards / List view</dd>
              <dt class="col-4"><kbd>t</kbd></dt><dd class="col-8 mb-1">Time scope</dd>
            </dl>
          </div>
          <div class="col-sm-6">
            <div class="subheader mb-2">Feed &amp; Item</div>
            <dl class="row mb-0">
              <dt class="col-4"><kbd>j</kbd> / <kbd>k</kbd></dt><dd class="col-8 mb-1">Next / previous card</dd>
              <dt class="col-4"><kbd>o</kbd> / <kbd>Enter</kbd></dt><dd class="col-8 mb-1">Open selected</dd>
              <dt class="col-4"><kbd>s</kbd></dt><dd class="col-8 mb-1">Star / unstar</dd>
              <dt class="col-4"><kbd>+</kbd> / <kbd>-</kbd></dt><dd class="col-8 mb-1">Thumbs up / down</dd>
              <dt class="col-4"><kbd>r</kbd></dt><dd class="col-8 mb-1">Read / unread</dd>
              <dt class="col-4"><kbd>e</kbd></dt><dd class="col-8 mb-1">Archive / unarchive</dd>
              <dt class="col-4"><kbd>u</kbd> / <kbd>Esc</kbd></dt><dd class="col-8 mb-1">Back to list</dd>
            </dl>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>`;

function page(
  title: string, body: string, status = 200, active = '', who: Who | null = null, form?: () => string,
  opts: { showHeader?: boolean; confirmCount?: number | null; ideaProposalsCount?: number; hasPanel?: boolean; panelCollapsed?: boolean; wide?: boolean; theme?: ResolvedTheme; back?: string; setCookie?: string | string[]; webmcpHead?: string; webmcpBar?: string } = {},
): Response {
  const ctr = opts.wide ? 'container-fluid px-3 px-xl-4' : 'container-xl';
  const showIdeasNav = who?.role === 'admin' && !String(who.name ?? '').includes('#');
  const showConfirm = who?.role === 'admin' && typeof opts.confirmCount === 'number' && opts.confirmCount > 0;
  const nav = [...NAV_ITEMS, ...(showIdeasNav ? [ADMIN_IDEAS_NAV] : []), ...(showConfirm ? ADMIN_NAV : [])].map(n => {
    let badge = '';
    if (n.href === '/confirm' && typeof opts.confirmCount === 'number' && opts.confirmCount > 0) {
      badge = ` <span class="badge bg-red text-red-fg ms-1" aria-label="To confirm count">${opts.confirmCount}</span>`;
    } else if (n.href === '/ideas' && opts.ideaProposalsCount && opts.ideaProposalsCount > 0) {
      badge = ` <span class="badge bg-warning-lt text-warning ms-1" aria-label="Suggested ideas count">${opts.ideaProposalsCount}</span>`;
    }
    return `<li class="nav-item${active === n.href ? ' active' : ''}"><a class="nav-link" href="${n.href}"><span class="nav-link-title">${esc(n.label)}${badge}</span></a></li>`;
  }).join('');
  const mobileSettingsList = settingsNavFor(who);
  const mobileSettings = mobileSettingsList.length
    ? `<li class="nav-item d-md-none mt-2"><span class="dropdown-header px-0">Settings</span></li>` +
      mobileSettingsList.map(n =>
        `<li class="nav-item d-md-none${active === n.href ? ' active' : ''}"><a class="nav-link" href="${n.href}"><span class="nav-link-title">${esc(n.label)}</span></a></li>`,
      ).join('')
    : '';
  const mobileFilters = opts.hasPanel
    ? `<li class="nav-item d-xl-none"><button type="button" class="nav-link btn btn-link w-100 text-start" data-mmx-panel-toggle aria-controls="mmx-facets-drawer">Filters</button></li>`
    : '';
  const mobileConfirmBadge = showConfirm
    ? `<a href="/confirm" class="d-md-none ms-1 text-decoration-none mmx-mobile-confirm" data-mmx-mobile-confirm><span>To confirm</span> <span class="badge bg-red text-red-fg">${opts.confirmCount}</span></a>`
    : '';
  const header = opts.showHeader ? `<div class="page-header d-print-none"><div class="${ctr}" data-mmx-container><h1 class="page-title">${esc(title)}</h1></div></div>` : '';
  const theme = opts.theme ?? { pref: 'auto' };
  const html = `${head(title, theme, opts.webmcpHead ?? '')}<body${opts.wide ? ' class="mmx-wide"' : ''}><div class="page">
    <header class="navbar navbar-expand-md d-print-none">
      <div class="${ctr}" data-mmx-container>
        <div class="d-flex align-items-center">
          <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navbar-menu" aria-controls="navbar-menu" aria-expanded="false" aria-label="Toggle navigation"><span class="navbar-toggler-icon"></span></button>
          <a href="/" class="navbar-brand navbar-brand-autodark pe-0 pe-md-3 fw-bold d-inline-flex align-items-center gap-2"><img src="${assetUrl('memex-mark.svg')}" alt="" width="30" height="30" class="memex-brand-mark"><span>memex</span></a>${mobileConfirmBadge}
        </div>
        ${form ? userBlock(who, form, active, Boolean(opts.wide), memexDocsUrl(), theme.pref, opts.back ?? '/', opts.ideaProposalsCount ?? 0) : ''}
        <div class="collapse navbar-collapse" id="navbar-menu"><ul class="navbar-nav">${nav}${mobileFilters}${mobileSettings}</ul></div>
      </div>
    </header>
    <div class="page-wrapper">
      ${opts.webmcpBar ? `<div class="${ctr} d-print-none" data-mmx-container>${opts.webmcpBar}</div>` : ''}
      ${header}
      <div class="page-body"><div class="${ctr}" data-mmx-container>${body}</div></div>
      ${memexDocsUrl() ? `<footer class="footer footer-transparent d-print-none py-3"><div class="${ctr} text-center text-secondary small" data-mmx-container><a href="${esc(memexDocsUrl()!)}" target="_blank" rel="noopener noreferrer" class="text-secondary d-inline-flex align-items-center gap-1"><span>Documentation</span>${icon('external-link')}</a></div></footer>` : ''}
    </div>
  </div>${SHORTCUTS_MODAL}</body></html>`;
  return htmlResponse(html, status, opts.setCookie);
}
