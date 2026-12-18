// The local endpoint (Api.md, Web.md, Syndication.md, Mcp.md): the one HTTP door for the CLI's token
// clients, MCP, syndication readers, desktop capture and the browser. It runs as #memex/web (a
// separate package with host network) and relays every request to #memex over the bus with the
// token's SHA-256 hash: the core decides who it is. Every request is checked for the expected host
// and origin (H33); reachable locally and over Tailscale only (H14).
import type { ApiResult } from '../api/api.js';
import type { Surface } from '../core/model.js';
import { sha256 } from '../access/access.js';
import { redact } from '../secrets/scan.js';
import { rss } from './rss.js';

export type Relay = (tokenHash: string, surface: Surface, op: string, args: Record<string, unknown>) => Promise<ApiResult>;

export interface GatewayOptions {
  relay: Relay;
  allowedHosts: string[];
  /** The web screens; given the request and the session's token hash (if any). */
  ui?: (req: Request, url: URL) => Promise<Response | null>;
  title?: string;
}

const TOKEN = /^(?:mmx|mx)_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}$/;

export function statusOf(r: ApiResult): number {
  if (r.ok) return 200;
  if (r.error === 'denied') return r.message === 'no valid token' ? 401 : 403;
  return r.error === 'bad-request' ? 400 : r.error === 'not-found' ? 404 : 500;
}

/** The token from a request header: Bearer, or basic authentication's password (Syndication.md). */
export function tokenOf(req: Request): string | null {
  const h = req.headers.get('authorization') ?? '';
  let t: string | null = null;
  if (/^bearer\s+/i.test(h)) t = h.replace(/^bearer\s+/i, '').trim();
  else if (/^basic\s+/i.test(h)) {
    try { const raw = atob(h.replace(/^basic\s+/i, '').trim()); t = raw.slice(raw.indexOf(':') + 1); } catch { t = null; }
  }
  return t && TOKEN.test(t) ? t : null;
}

/** H33: only the expected host names; a browser's Origin must be one of them too. */
export function hostAllowed(req: Request, allowed: string[]): boolean {
  const host = (req.headers.get('host') ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!allowed.map(h => h.toLowerCase()).includes(host)) return false;
  const origin = req.headers.get('origin');
  if (origin && origin !== 'null') {
    try { if (!allowed.map(h => h.toLowerCase()).includes(new URL(origin).hostname.toLowerCase())) return false; } catch { return false; }
  } else if (origin === 'null' && req.headers.get('sec-fetch-site') !== 'same-origin') return false;   // a browser marks its own same-origin requests; pages cannot forge Sec- headers
  return true;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
export const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY' };

export function gateway(o: GatewayOptions): (req: Request) => Promise<Response> {
  return async req => {
    const res = await route(o, req).catch(err => {
      let path = req.url;
      try { path = new URL(req.url).pathname; } catch {}
      const detail = err instanceof Error
        ? (err.stack && err.stack.includes(err.message) ? err.stack : `${err.message}${err.stack ? `\n${err.stack}` : ''}`)
        : String(err);
      process.stderr.write(`${new Date().toISOString()} memex/web 500 ${req.method} ${path}: ${redact(detail)}\n`);
      return json(500, { ok: false, error: 'failed', message: 'request failed' });
    });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
    return res;
  };
}

async function route(o: GatewayOptions, req: Request): Promise<Response> {
  if (!hostAllowed(req, o.allowedHosts)) return new Response('wrong host', { status: 421 });
  const url = new URL(req.url);
  if (url.pathname === '/health') return new Response('ok');

  // ---- M50: the item chat as REST paths onto the same ops (chatitem, chathistory, chatclear, chatsave) ----
  const c = url.pathname.match(/^\/api\/items\/(\d+)\/chat(?:\/(\d+)\/save)?$/);
  if (c) {
    const op = c[2] ? (req.method === 'POST' ? 'chatsave' : null)
      : req.method === 'POST' ? 'chatitem' : req.method === 'GET' ? 'chathistory' : req.method === 'DELETE' ? 'chatclear' : null;
    if (!op) return json(405, { ok: false, error: 'bad-request', message: c[2] ? 'use POST' : 'use GET, POST or DELETE' });
    const token = tokenOf(req);
    if (!token) {   // no bearer token: the web screens may serve the same path with the page's session (the item panel)
      if (o.ui) { const r = await o.ui(req, url); if (r) return r; }
      return json(401, { ok: false, error: 'denied', message: 'no valid token' });
    }
    let args: Record<string, unknown> = {};
    if (op === 'chatitem') {
      const text = await req.text();
      if (text.trim()) {
        try { args = JSON.parse(text); } catch { return json(400, { ok: false, error: 'bad-request', message: 'body is not JSON' }); }
        if (!args || typeof args !== 'object' || Array.isArray(args)) return json(400, { ok: false, error: 'bad-request', message: 'body is a JSON object' });
      }
    }
    const r = await o.relay(sha256(token), surfaceOf(req.headers.get('x-memex-surface')), op, { ...args, id: Number(c[1]), ...(c[2] ? { turn: Number(c[2]) } : {}) });
    return json(statusOf(r), r);
  }

  // ---- API for token clients: POST /api/<op> with a JSON body of arguments ----
  const m = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (m) {
    if (req.method !== 'POST') return json(405, { ok: false, error: 'bad-request', message: 'use POST' });
    const token = tokenOf(req);
    if (!token) return json(401, { ok: false, error: 'denied', message: 'no valid token' });
    let args: Record<string, unknown> = {};
    const text = await req.text();
    if (text.trim()) {
      try { args = JSON.parse(text); } catch { return json(400, { ok: false, error: 'bad-request', message: 'body is not JSON' }); }
      if (!args || typeof args !== 'object' || Array.isArray(args)) return json(400, { ok: false, error: 'bad-request', message: 'body is a JSON object' });
    }
    const surface = surfaceOf(req.headers.get('x-memex-surface'));
    const r = await o.relay(sha256(token), surface, m[1], args);
    return json(statusOf(r), r);
  }

  // ---- syndication: GET /feed.xml with the feed token in a header, never in the address ----
  if (url.pathname === '/feed.xml') {
    const token = tokenOf(req);
    if (!token) return new Response('token required', { status: 401, headers: { 'www-authenticate': 'Basic realm="memex feed"' } });
    const args: Record<string, unknown> = { limit: Number(url.searchParams.get('limit') ?? 50) };
    for (const k of ['source', 'kind', 'category', 'order']) { const v = url.searchParams.get(k); if (v) args[k] = v; }
    const r = await o.relay(sha256(token), 'web', 'feed', args);
    if (!r.ok) return new Response(r.message, { status: statusOf(r) });
    const base = `${url.protocol}//${url.host}`;
    return new Response(rss(o.title ?? 'memex', base, r.data as any[]), { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'no-store' } });
  }

  if (o.ui) { const r = await o.ui(req, url); if (r) return r; }
  return new Response('not found', { status: 404 });
}

function surfaceOf(v: string | null): Surface {
  return v === 'mcp' || v === 'cli' || v === 'desktop' || v === 'web' ? v : 'api';
}
