// The web surface (Web.md): seven server-made screens (Feed, Search, Item, Add, To confirm, Sources,
// Status). No script, no remote content: item text is shown as inert text. A session starts from a
// token; every write carries a one-time form token (H33). Everything goes through the API relay.
import { randomBytes } from 'node:crypto';
import type { ApiResult } from '../api/api.js';
import { sha256 } from '../access/access.js';
import type { Relay } from './gateway.js';
import { esc } from './rss.js';

interface Session { hash: string; forms: Set<string>; expires: number }

const DAY = 864e5;
const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; img-src 'self'";

export class WebUi {
  private sessions = new Map<string, Session>();
  constructor(private relay: Relay, private secureCookie = false) {}

  readonly handle = async (req: Request, url: URL): Promise<Response | null> => {
    const path = url.pathname;
    if (path === '/login') return req.method === 'POST' ? this.login(req) : page('Sign in', loginForm());
    const sid = cookie(req, 'mx_s');
    const s = sid ? this.sessions.get(sid) : undefined;
    if (!s || s.expires < Date.now()) { if (sid) this.sessions.delete(sid); return redirect('/login'); }
    const call = (op: string, args: Record<string, unknown> = {}) => this.relay(s.hash, 'web', op, args);
    const form = () => { const f = randomBytes(12).toString('hex'); s.forms.add(f); if (s.forms.size > 200) s.forms.delete(s.forms.values().next().value!); return f; };

    if (req.method === 'POST') {
      const fd = await req.formData().catch(() => null);
      const f = String(fd?.get('_f') ?? '');
      if (!fd || !s.forms.delete(f)) return page('Expired', `<p>This form was already used or has expired. <a href="${esc(path)}">Back</a></p>`, 403);
      const v = (k: string) => { const x = fd.get(k); return x === null ? undefined : String(x); };
      if (path === '/logout') { this.sessions.delete(sid!); return redirect('/login', 'mx_s=; Path=/; Max-Age=0'); }
      if (path === '/add') {
        const text = (v('text') ?? '').trim();
        const research = v('research') === 'on';
        const r = /^https?:\/\/\S+$/i.test(text) ? await call('link', { url: text, research }) : await call('add', { text, research });
        return r.ok ? redirect(`/item/${(r.data as any).id}`) : this.err(r);
      }
      const im = path.match(/^\/item\/(\d+)\/(mark|research|route|archive)$/);
      if (im) {
        const id = Number(im[1]);
        const args: Record<string, unknown> = { id };
        if (im[2] === 'mark') { const k = v('what'); if (k === 'read' || k === 'unread') args.read = k === 'read'; else args.starred = k === 'star'; }
        if (im[2] === 'route') args.route = v('route');
        const r = await call(im[2], args);
        return r.ok ? redirect(`/item/${id}`) : this.err(r);
      }
      if (path === '/confirm') {
        const args: Record<string, unknown> = {};
        for (const k of ['estimate', 'job', 'item', 'suggestion', 'action', 'yes']) if (v(k) !== undefined) args[k] = v(k);
        const r = await call('confirm', args);
        return r.ok ? redirect('/confirm') : this.err(r);
      }
      if (path === '/sources') {
        const args: Record<string, unknown> = { action: v('action'), name: v('name') };
        if (v('connector')) args.connector = v('connector');
        if (v('external_models') !== undefined) args.external_models = v('external_models') === 'yes';
        if (v('accepts_research') !== undefined) args.accepts_research = v('accepts_research') === 'yes';
        if (v('settings')?.trim()) { try { args.settings = JSON.parse(v('settings')!); } catch { return page('Sources', '<p class=err>Settings must be JSON.</p>', 400); } }
        const r = await call('source', args);
        if (!r.ok) return this.err(r);
        if (args.action === 'test') return page('Source test', `<pre>${esc(JSON.stringify(r.data, null, 2))}</pre><p><a href="/sources">Back</a></p>`);
        return redirect('/sources');
      }
      return page('Not found', '<p>Unknown action.</p>', 404);
    }

    // ---- screens ----
    if (path === '/' || path === '/feed') {
      const args: Record<string, unknown> = { limit: 50 };
      for (const k of ['source', 'category', 'kind', 'order', 'read', 'starred', 'route']) { const x = url.searchParams.get(k); if (x) args[k] = x; }
      const r = await call('feed', args);
      return r.ok ? page('Feed', filterBar(url, '/') + hits(r.data as any[])) : this.err(r);
    }
    if (path === '/search') {
      const q = url.searchParams.get('q') ?? '';
      if (!q.trim()) return page('Search', searchBox(''));
      const args: Record<string, unknown> = { q, limit: 50 };
      for (const k of ['source', 'category', 'kind']) { const x = url.searchParams.get(k); if (x) args[k] = x; }
      const r = await call('search', args);
      return r.ok ? page('Search', searchBox(q) + hits(r.data as any[])) : this.err(r);
    }
    const it = path.match(/^\/item\/(\d+)(\/original)?$/);
    if (it) {
      const id = Number(it[1]);
      if (it[2]) {
        const r = await call('original', { id });
        if (!r.ok) return this.err(r);
        const d = r.data as any;
        return new Response(d.text ?? `(binary, ${d.size} bytes)`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'no-store' } });
      }
      const r = await call('get', { id });
      if (!r.ok) return this.err(r);
      const item = r.data as any;
      const [rel, runs, parentRuns] = await Promise.all([
        call('related', { id }),
        call('runs', { id }),
        item.kind === 'report' && item.parent_id ? call('runs', { id: item.parent_id }) : Promise.resolve(null),
      ]);
      const reportRun = parentRuns?.ok ? (parentRuns.data as any[]).find(x => x.report_item === item.id) ?? null : null;
      return page(item.title, itemView(item, rel.ok ? rel.data as any[] : [], runs.ok ? runs.data as any[] : [], form, reportRun));
    }
    if (path === '/add') return page('Add', `<form method=post action="/add">${hidden(form())}<textarea name=text rows=6 placeholder="A link or a text" required></textarea>
      <label><input type=checkbox name=research> research this</label> <button>Add</button></form>`);
    if (path === '/confirm') {
      const [st, sug, held] = await Promise.all([call('status'), call('suggestions'), call('held')]);
      if (!st.ok) return this.err(st);
      return page('To confirm', confirmView(st.data as any, sug.ok ? sug.data as any[] : [], held.ok ? held.data as any[] : [], form));
    }
    if (path === '/sources') {
      const r = await call('sources');
      return r.ok ? page('Sources', sourcesView(r.data as any, form)) : this.err(r);
    }
    if (path === '/status') {
      const r = await call('status');
      return r.ok ? page('Status', `<pre>${esc(JSON.stringify(r.data, null, 2))}</pre>`) : this.err(r);
    }
    return null;
  };

  private async login(req: Request): Promise<Response> {
    const fd = await req.formData().catch(() => null);
    const token = String(fd?.get('token') ?? '').trim();
    if (!/^mx_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}$/.test(token)) return page('Sign in', '<p class=err>That is not a memex token.</p>' + loginForm(), 401);
    const hash = sha256(token);
    const r = await this.relay(hash, 'web', 'help', {});
    if (!r.ok) return page('Sign in', '<p class=err>Token refused.</p>' + loginForm(), 401);
    const sid = randomBytes(24).toString('base64url');
    this.sessions.set(sid, { hash, forms: new Set(), expires: Date.now() + 7 * DAY });
    return redirect('/', `mx_s=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 86400}${this.secureCookie ? '; Secure' : ''}`);
  }

  private err(r: ApiResult): Response {
    if (r.ok) return page('OK', '');
    if (r.message === 'no valid token') return redirect('/login');
    return page('Not possible', `<p class=err>${esc(r.message)}</p>`, r.error === 'denied' ? 403 : r.error === 'not-found' ? 404 : r.error === 'bad-request' ? 400 : 500);
  }
}

// ---- pieces ----

function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return null;
}
const redirect = (to: string, setCookie?: string) => new Response(null, { status: 303, headers: { location: to, ...(setCookie ? { 'set-cookie': setCookie } : {}) } });
const hidden = (f: string) => `<input type=hidden name=_f value="${f}">`;
const loginForm = () => `<form method=post action="/login"><input name=token type=password placeholder="mx_… token" autocomplete=off required> <button>Sign in</button></form>`;
const searchBox = (q: string) => `<form action="/search"><input name=q value="${esc(q)}" placeholder="Search" autofocus> <button>Search</button></form>`;

function filterBar(url: URL, action: string): string {
  const sel = (name: string, opts: string[]) => `<select name=${name}><option value="">${name}</option>${opts.map(o => `<option${url.searchParams.get(name) === o ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
  const src = `<input name=source size=8 placeholder=source value="${esc(url.searchParams.get('source') ?? '')}">`;
  const cat = `<input name=category size=8 placeholder=category value="${esc(url.searchParams.get('category') ?? '')}">`;
  return `<form action="${action}" class=filters>${src} ${cat} ${sel('kind', ['mail', 'message', 'file', 'page', 'note', 'report'])} ${sel('order', ['newest', 'important'])} ${sel('read', ['true', 'false'])} ${sel('starred', ['true'])} ${sel('route', ['content', 'research-suggested', 'ignore'])} <button>Filter</button></form>`;
}

function hits(list: any[]): string {
  if (!list.length) return '<p class=muted>Nothing here.</p>';
  return `<ul class=hits>${list.map(h => `<li><a href="/item/${h.id}">${esc(h.title || '(no title)')}</a> <span class=muted>${esc(h.kind)} · ${esc(h.source)} · ${esc(String(h.created_at).slice(0, 10))}${h.category ? ' · ' + esc(h.category) : ''}</span>` +
    `${h.summary || h.snippet ? `<div class=snip>${esc(String(h.summary ?? h.snippet).replace(/<\/?b>/g, ''))}</div>` : ''}</li>`).join('')}</ul>`;
}

const fmtCost = (c: unknown): string | null =>
  typeof c === 'number' && Number.isFinite(c) ? `${(c > 0 && c < 0.0001 ? c.toFixed(6) : c.toFixed(4))} USD` : null;

function itemView(it: any, related: any[], runs: any[], form: () => string, reportRun: any = null): string {
  const e = it.extra ?? {};
  const sum = e.enrich?.summarize;
  const btn = (action: string, label: string, extra = '') => `<form method=post action="/item/${it.id}/${action}" class=inline>${hidden(form())}${extra}<button>${label}</button></form>`;
  const cites: { url: string; title?: string }[] = Array.isArray(e.citations) ? e.citations : [];
  const runCost = reportRun ? fmtCost(reportRun.cost_usd) : null;
  const parent = it.parent_id ? `<p><b>${it.kind === 'report' ? 'Research for' : 'Part of'}:</b> <a href="/item/${esc(it.parent_id)}">#${esc(it.parent_id)}</a>${e.mode ? ` <span class=muted>(${esc(e.mode)})</span>` : ''}${runCost ? ` · <span class=muted>cost: ${esc(runCost)}</span>` : ''}</p>` : '';
  const sources = cites.length ? `<h3>Sources</h3><ol>${cites.map(c => (/^memex:item\/\d+$/.test(c.url) ? `<li><a href="/item/${esc(c.url.split('/')[1])}">${esc(c.title || c.url)}</a> <span class=muted>in memex</span></li>` : `<li><a href="${esc(c.url)}" rel="noreferrer noopener">${esc(c.title || c.url)}</a> <span class=muted>${esc(c.url)}</span></li>`)).join('')}</ol>` : '';
  const fails: { url: string; reason?: string }[] = Array.isArray(e.failed) ? e.failed : Array.isArray(e.research?.failed) ? e.research.failed.map((u: string) => ({ url: u })) : [];
  const failedList = fails.length ? `<h3 class=err>Failed to open</h3><ul>${fails.map(f => `<li class=err>${esc(f.url)}${f.reason ? ` <span class=muted>${esc(f.reason)}</span>` : ''}</li>`).join('')}</ul>` : '';
  const research = e.research ? `<p><b>Research:</b> ${esc(e.research.state)}${e.research.reason ? ' — ' + esc(e.research.reason) : ''}</p>` : '';
  return `<p class=muted>${esc(it.kind)} from <b>${esc(it.source)}</b>${it.author ? ' by ' + esc(it.author) : ''} · ${esc(String(it.created_at).slice(0, 16))}${it.url ? ` · <a href="${esc(it.url)}" rel="noreferrer noopener">${esc(it.url)}</a>` : ''}${it.held ? ' · <b>held back</b>' : ''}</p>
  ${sum ? `<div class=sum><b>${esc(sum.title)}</b><p>${esc(sum.summary)}</p>${(sum.tags ?? []).map((t: string) => `<span class=tag>${esc(t)}</span>`).join(' ')}</div>` : ''}
  ${parent}
  ${research}
  ${it.held ? `<p class=err>Held back by the secret scan: not sent to any model. ${['release', 'purge'].map(a => `<form method=post action="/confirm" class=inline>${hidden(form())}<input type=hidden name=item value="${it.id}"><input type=hidden name=action value=${a}><button>${a === 'release' ? 'Release' : 'Purge'}</button></form>`).join(' ')}</p>` : ''}
  <p>${btn('mark', it.state?.read ? 'Mark unread' : 'Mark read', `<input type=hidden name=what value="${it.state?.read ? 'unread' : 'read'}">`)} ${btn('mark', it.state?.starred ? 'Unstar' : 'Star', `<input type=hidden name=what value="${it.state?.starred ? 'unstar' : 'star'}">`)} ${btn('research', 'Research this')} ${btn('archive', 'Archive')} <a href="/item/${it.id}/original">Original</a></p>
  <pre class=body>${esc(it.body)}</pre>
  ${sources}
  ${failedList}
  ${runs.length ? `<h3>Research runs</h3><ul>${runs.map(r => { const cost = fmtCost(r.cost_usd); return `<li>run ${esc(r.id)}: ${esc(r.state)}${cost ? `, ${esc(cost)}` : ''}${r.report_item ? ` — <a href="/item/${esc(r.report_item)}">report</a>` : ''}</li>`; }).join('')}</ul>` : ''}
  ${related.length ? `<h3>Related</h3><ul>${related.map(r => `<li><a href="/item/${r.id}">${esc(r.title)}</a> <span class=muted>${esc(r.how)}</span></li>`).join('')}</ul>` : ''}`;
}

function confirmView(st: any, sug: any[], held: any[], form: () => string): string {
  const f = (fields: Record<string, string | number | boolean>, label: string) =>
    `<form method=post action="/confirm" class=inline>${hidden(form())}${Object.entries(fields).map(([k, v]) => `<input type=hidden name=${k} value="${esc(v)}">`).join('')}<button>${label}</button></form>`;
  const est = (st.estimates ?? []).map((e: any) => `<li>${esc(e.source)}: ${esc(e.reason)} — ${esc(e.items)} items, about ${esc(Number(e.cost_usd).toFixed(2))} USD ${f({ estimate: e.id, yes: true }, 'Go')} ${f({ estimate: e.id, yes: false }, 'Decline')}</li>`).join('');
  const parked = (st.parked ?? []).map((j: any) => `<li>job ${esc(j.id)} (${esc(j.step)}) on <a href="/item/${esc(j.item_id)}">item ${esc(j.item_id)}</a>: ${esc(j.error ?? '')} ${f({ job: j.id, action: 'retry' }, 'Retry')} ${f({ job: j.id, action: 'drop' }, 'Drop')}</li>`).join('');
  const s = sug.map(x => `<li><a href="/item/${x.id}">${esc(x.title)}</a> <span class=muted>${esc(x.reason ?? '')}</span> ${f({ suggestion: x.id }, 'Research')}</li>`).join('');
  return `<h3>Research suggestions</h3>${s ? `<ul>${s}</ul>` : '<p class=muted>None.</p>'}
  <h3>Estimates</h3>${est ? `<ul>${est}</ul>` : '<p class=muted>None.</p>'}
  <h3>Parked jobs</h3>${parked ? `<ul>${parked}</ul>` : '<p class=muted>None.</p>'}
  <h3>Held back by the secret scan</h3>${held.length ? `<ul>${held.map(x => `<li><a href="/item/${x.id}">${esc(x.title)}</a> <span class=muted>${esc((x.scan_hits ?? []).join(', '))}</span> ${f({ item: x.id, action: 'release' }, 'Release')} ${f({ item: x.id, action: 'purge' }, 'Purge')}</li>`).join('')}</ul>` : `<p class=muted>${esc(st.held_items ?? 0)} items.</p>`}`;
}

function sourcesView(d: any, form: () => string): string {
  const act = (name: string, action: string, label: string) => `<form method=post action="/sources" class=inline>${hidden(form())}<input type=hidden name=name value="${esc(name)}"><input type=hidden name=action value=${action}><button>${label}</button></form>`;
  const rows = (d.sources ?? []).map((s: any) => `<tr><td>${esc(s.name)}</td><td>${esc(s.connector)}</td><td>${s.enabled ? 'on' : 'paused'}</td><td>${s.external_models ? 'yes' : 'no'}</td><td>${s.accepts_research ? 'yes' : 'no'}</td><td>${esc(s.last_run ?? '')}</td><td>${esc(s.last_error ?? '')}</td>` +
    `<td>${s.enabled ? act(s.name, 'pause', 'Pause') : act(s.name, 'resume', 'Resume')} ${act(s.name, 'sync', 'Sync')}</td></tr>`).join('');
  const conns = (d.connectors ?? []).map((c: any) => `<option>${esc(c.name)}</option>`).join('');
  return `<table><tr><th>name</th><th>connector</th><th>state</th><th>external models</th><th>research</th><th>last run</th><th>last error</th><th></th></tr>${rows}</table>
  <h3>Add a source</h3><form method=post action="/sources">${hidden(form())}
  <input name=name placeholder=name required> <select name=connector>${conns}</select>
  <label>External models allowed? <select name=external_models><option value=no>no</option><option value=yes>yes</option></select></label>
  <label>Research requests accepted? <select name=accepts_research><option value=no>no</option><option value=yes>yes</option></select></label>
  <textarea name=settings rows=3 placeholder='settings as JSON, e.g. {"filescan_agent":"#filescan/notes@…","root":"notes"} — names only, never a secret'></textarea>
  <button name=action value=test>Test</button> <button name=action value=add>Add</button></form>`;
}

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)} · memex</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:0 16px}nav{display:flex;gap:1rem;flex-wrap:wrap;padding:.8rem 0;border-bottom:1px solid #8884}
nav a{text-decoration:none}.muted{opacity:.65;font-size:.9em}.hits{list-style:none;padding:0}.hits li{margin:.7rem 0}.snip{opacity:.8;font-size:.92em}.err{color:#c33}
pre{white-space:pre-wrap;word-break:break-word}.body{border-left:3px solid #8884;padding-left:1rem}.inline{display:inline}.tag{border:1px solid #8886;border-radius:3px;padding:0 .3em;font-size:.85em}
textarea,input[name=q]{width:100%;box-sizing:border-box}table{border-collapse:collapse;width:100%;font-size:.9em}td,th{border-bottom:1px solid #8883;padding:.3rem;text-align:left}.filters{margin:.5rem 0}</style></head>
<body><nav><a href="/">Feed</a><a href="/search">Search</a><a href="/add">Add</a><a href="/confirm">To confirm</a><a href="/sources">Sources</a><a href="/status">Status</a></nav>
<h2>${esc(title)}</h2>${body}</body></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, 'cache-control': 'no-store' } });
}
