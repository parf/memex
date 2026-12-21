// CDP regression test for mobile item ⋯ menu (≤575.98px):
// - Trigger stays at its exact position after tap (no jump onto a new line).
// - Menu opens inline below the toolbar (position: static in [data-mmx-item-menu-slot]) and scrolls into view (bottom <= viewport height) even on a long rewrite.
// - Card ⋯ and list ⋯ triggers also do not jump on tap at 375px.
// - Desktop (1280px) remains unchanged (absolute popover inside details[data-mmx-item-menu]).
import { test, expect, afterAll } from 'bun:test';
import { existsSync } from 'node:fs';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
const db = sharedStore();
afterAll(() => db.close());

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => existsSync(p));

test('375px item ⋯ stays in place and scrolls inline menu into view on long rewrite; card/list ⋯ do not jump; desktop unchanged', async () => {
  if (!CHROME) return;
  const core = await Core.open(S, nobus, () => {}, await db.open());
  const enc = (t: string) => new TextEncoder().encode(t);
  await core.store.groups.create('team', 'Team group', 'owner');

  // Seed an original + long rewritten item (with summary, tags, rewrite banner, and long body)
  const orig = await core.store.items.store({
    kind: 'page', source: 'link', sourceKey: 'im-orig-1', contentHash: 'h-im-orig',
    title: 'Multi-Region Distributed Storage Failover Notes',
    body: 'Original long notes about multi-region storage failover.',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc('orig'), truncated: false },
  });
  const longBody = Array.from({ length: 18 }, (_, i) => `## Section ${i + 1}\n\nDetailed architecture notes on storage compaction, write amplification, and failover latency across distributed regions.`).join('\n\n');
  const rw = await core.store.items.store({
    kind: 'page', source: 'link', sourceKey: 'im-rw-1', contentHash: 'h-im-rw',
    title: 'Multi-Region Storage Failover & Compaction Guide',
    body: longBody,
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: enc(longBody), truncated: false },
  });
  await core.store.items.mergeExtra(rw.id, {
    enrich: {
      summarize: {
        title: 'Multi-Region Storage Failover & Compaction Guide',
        summary: 'Clean structured guide covering failover latency, write amplification, and continuous compaction benchmarks.',
        tags: ['distributed-systems', 'postgresql', 'architecture'],
      },
    },
    rewrite: {
      of: orig.id,
      length: 'shorter',
      lang: 'en',
      model: 'test-model',
      version: 1,
      how: 'Clear headings and bullet points',
    },
  });

  const relay: Relay = (th, surf, op, args) => core.relay(JSON.stringify({ token_hash: th, surface: surf, op, args }));
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'owner', body: 'token issue boss admin', message_id: 'im-tok' }))!).token as string;
  const loginRes = await h(new Request('http://127.0.0.1:7377/login', {
    method: 'POST', body: new URLSearchParams({ token: admin }),
    headers: { host: '127.0.0.1:7377', 'content-type': 'application/x-www-form-urlencoded' },
  }));
  const sidCookie = loginRes.headers.get('set-cookie')!.split(';')[0];

  const srv: ReturnType<typeof Bun.serve> = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req): Promise<Response> {
      const headers = new Headers(req.headers);
      headers.set('host', `127.0.0.1:${srv.port}`);
      headers.set('cookie', sidCookie);
      const u = new URL(req.url);
      return (await h(new Request(`http://127.0.0.1:${srv.port}${u.pathname}${u.search}`, { method: req.method, headers }))) ?? new Response('404', { status: 404 });
    },
  });
  const base = `http://127.0.0.1:${srv.port}`;

  const cdpPort = 19700 + Math.floor(Math.random() * 1000);
  const chrome = Bun.spawn([
    CHROME, '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${cdpPort}`, '--window-size=375,812', 'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' });

  let ws: WebSocket | null = null;
  try {
    let wsUrl = '';
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as any[];
        const p = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (p) { wsUrl = p.webSocketDebuggerUrl; break; }
      } catch {}
      await Bun.sleep(100);
    }
    expect(wsUrl).toBeTruthy();
    ws = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => { ws!.onopen = () => res(); ws!.onerror = rej; });
    let seq = 1;
    const pend = new Map<number, { res: (v: any) => void; rej: (e: any) => void }>();
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pend.has(m.id)) {
        const p = pend.get(m.id)!;
        pend.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message));
        else p.res(m.result);
      }
    };
    const cdp = (method: string, params: Record<string, any> = {}) => new Promise<any>((res, rej) => {
      const id = seq++;
      pend.set(id, { res, rej });
      ws!.send(JSON.stringify({ id, method, params }));
    });
    const evalJson = async (expr: string) => JSON.parse((await cdp('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value);

    await cdp('Page.enable');

    // 1. Phone 375x812 on long rewrite item page
    await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await cdp('Page.navigate', { url: `${base}/item/${rw.id}` });
    await Bun.sleep(500);

    const before = await evalJson(`(() => {
      var s = document.querySelector('details[data-mmx-item-menu] > summary');
      var r = s.getBoundingClientRect();
      return JSON.stringify({ x: r.left, docY: r.top + window.scrollY, w: r.width, h: r.height });
    })()`);

    await cdp('Runtime.evaluate', { expression: `document.querySelector('details[data-mmx-item-menu] > summary').click()` });
    await Bun.sleep(200);

    const after = await evalJson(`(() => {
      var d = document.querySelector('details[data-mmx-item-menu]');
      var s = d.querySelector('summary');
      var slot = document.querySelector('[data-mmx-item-menu-slot]');
      var dd = slot ? slot.querySelector('.mmx-more-dropdown') : null;
      var sr = s.getBoundingClientRect();
      var dr = dd ? dd.getBoundingClientRect() : null;
      return JSON.stringify({
        open: d.hasAttribute('open'),
        x: sr.left,
        docY: sr.top + window.scrollY,
        slotHidden: slot ? slot.hasAttribute('hidden') : true,
        inSlot: Boolean(dd),
        pos: dd ? getComputedStyle(dd).position : null,
        menuBottom: dr ? dr.bottom : null,
        menuTop: dr ? dr.top : null,
        vh: window.innerHeight,
        sw: document.documentElement.scrollWidth,
      });
    })()`);

    expect(after.open).toBe(true);
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.docY - before.docY)).toBeLessThanOrEqual(1);
    expect(after.slotHidden).toBe(false);
    expect(after.inSlot).toBe(true);
    expect(after.pos).toBe('static');
    expect(after.menuBottom).toBeLessThanOrEqual(after.vh + 1);
    expect(after.menuTop).toBeGreaterThanOrEqual(0);
    expect(after.sw).toBeLessThanOrEqual(375);

    // Close again -> undocks cleanly
    await cdp('Runtime.evaluate', { expression: `document.querySelector('details[data-mmx-item-menu] > summary').click()` });
    await Bun.sleep(150);
    const closed = await evalJson(`(() => {
      var d = document.querySelector('details[data-mmx-item-menu]');
      var slot = document.querySelector('[data-mmx-item-menu-slot]');
      return JSON.stringify({ open: d.hasAttribute('open'), slotHidden: slot.hasAttribute('hidden'), backInDet: Boolean(d.querySelector('.mmx-more-dropdown')) });
    })()`);
    expect(closed).toEqual({ open: false, slotHidden: true, backInDet: true });

    // 2. Phone 375x812 card ⋯ and list ⋯ do not jump on tap
    for (const [path, sel] of [
      ['/', '.mmx-card-head-acts details.mmx-more-menu > summary'],
      ['/?view=list', '.mmx-list-more > summary'],
    ] as const) {
      await cdp('Page.navigate', { url: `${base}${path}` });
      await Bun.sleep(450);
      const b = await evalJson(`(() => { var s = document.querySelector(${JSON.stringify(sel)}); var r = s.getBoundingClientRect(); return JSON.stringify({ x: r.left, docY: r.top + window.scrollY }); })()`);
      await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)}).click()` });
      await Bun.sleep(150);
      const a = await evalJson(`(() => { var s = document.querySelector(${JSON.stringify(sel)}); var r = s.getBoundingClientRect(); return JSON.stringify({ open: s.parentElement.hasAttribute('open'), x: r.left, docY: r.top + window.scrollY }); })()`);
      expect(a.open).toBe(true);
      expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.docY - b.docY)).toBeLessThanOrEqual(1);
    }

    // 3. Desktop 1280x900: item ⋯ stays an absolute popover inside details[data-mmx-item-menu]
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: `${base}/item/${rw.id}` });
    await Bun.sleep(450);
    await cdp('Runtime.evaluate', { expression: `document.querySelector('details[data-mmx-item-menu] > summary').click()` });
    await Bun.sleep(150);
    const desk = await evalJson(`(() => {
      var d = document.querySelector('details[data-mmx-item-menu]');
      var slot = document.querySelector('[data-mmx-item-menu-slot]');
      var dd = d.querySelector('.mmx-more-dropdown');
      return JSON.stringify({ open: d.hasAttribute('open'), slotHidden: slot.hasAttribute('hidden'), pos: dd ? getComputedStyle(dd).position : null });
    })()`);
    expect(desk).toEqual({ open: true, slotHidden: true, pos: 'absolute' });
  } finally {
    ws?.close();
    chrome.kill();
    await chrome.exited;
    srv.stop(true);
    await core.close();
  }
}, 30000);
