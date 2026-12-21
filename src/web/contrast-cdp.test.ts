import { test, expect, describe, beforeAll, afterAll } from 'bun:test';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { resolve, join } from 'path';
import { tmpdir } from 'os';
import { spawn, type Subprocess } from 'bun';

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find(p => { try { return Bun.file(p).size > 0; } catch { return false; } });

const tablerCss = (() => { try { return readFileSync(resolve(__dirname, '../../node_modules/@tabler/core/dist/css/tabler.min.css'), 'utf8'); } catch { return ''; } })();
const assetsSrc = (() => { try { return readFileSync(resolve(__dirname, 'assets.ts'), 'utf8'); } catch { return ''; } })();

function extractMemexCss(): string {
  const marker = 'const MEMEX_CSS = `';
  const start = assetsSrc.indexOf(marker);
  if (start === -1) return '';
  const cssStart = start + marker.length;
  for (let i = cssStart; i < assetsSrc.length; i++) {
    if (assetsSrc[i] === '`' && assetsSrc[i - 1] !== '\\') return assetsSrc.slice(cssStart, i);
  }
  return '';
}

const memexCss = extractMemexCss();

function loginHtml(theme: string): string {
  const bsAttr = theme === 'dark' ? ' data-bs-theme="dark"' : '';
  return `<!doctype html><html lang="en"${bsAttr}><head><meta charset="utf-8">` +
    `<style>${tablerCss}</style><style>${memexCss}</style></head>` +
    `<body><div class="card"><div class="card-body">` +
    `<input id="t" type="password" class="form-control">` +
    `<button id="btn" class="btn btn-primary" type="button">Sign in</button>` +
    `</div></div></body></html>`;
}

function parseRgb(s: string): string | null {
  const m = s.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return null;
  return '#' + [m[1], m[2], m[3]].map(c => parseInt(c).toString(16).padStart(2, '0')).join('');
}

type CdpSend = (method: string, params?: any, sid?: string) => Promise<any>;

describe.skipIf(!CHROME)('CDP contrast (requires Chrome)', () => {
  let proc: Subprocess;
  let wsUrl: string;
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'cdp-contrast-'));
    proc = spawn({
      cmd: [CHROME!, '--headless=new', '--no-sandbox', '--disable-gpu',
        '--remote-debugging-port=0', `--user-data-dir=${tmpDir}/chrome`, 'about:blank'],
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const decoder = new TextDecoder();
    let buf = '';
    const stderr = proc.stderr as ReadableStream<Uint8Array>;
    const reader = stderr.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value);
      const m = buf.match(/ws:\/\/[^\s]+/);
      if (m) { wsUrl = m[0]; reader.releaseLock(); break; }
    }
    if (!wsUrl) throw new Error('Chrome did not expose DevTools WebSocket');
  });

  afterAll(async () => {
    try { proc?.kill(); } catch {}
    if (proc) {
      const timeout = setTimeout(() => { try { proc.kill(9); } catch {} }, 3000);
      try { await proc.exited; } catch {}
      clearTimeout(timeout);
    }
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  async function openTab(html: string): Promise<{ send: CdpSend; close: () => Promise<void> }> {
    const htmlPath = `${tmpDir}/page-${Date.now()}.html`;
    writeFileSync(htmlPath, html);

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = rej; });
    let id = 1;
    const pending = new Map<number, (v: any) => void>();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); p(msg.result ?? msg.error); }
    };
    const send: CdpSend = (method, params = {}, sid?) => {
      const myId = id++;
      return new Promise(resolve => {
        pending.set(myId, resolve);
        const msg: any = { id: myId, method, params };
        if (sid) msg.sessionId = sid;
        ws.send(JSON.stringify(msg));
      });
    };

    const { targetId } = await send('Target.createTarget', { url: `file://${htmlPath}` });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('DOM.enable', {}, sessionId);
    await send('CSS.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await new Promise(r => setTimeout(r, 600));

    const tabSend: CdpSend = (m, p = {}) => send(m, p, sessionId);
    return {
      send: tabSend,
      close: async () => { await send('Target.closeTarget', { targetId }); ws.close(); },
    };
  }

  async function forceFocus(tab: { send: CdpSend }, selector: string): Promise<void> {
    const docRes = await tab.send('DOM.getDocument');
    const nodeRes = await tab.send('DOM.querySelector', { nodeId: docRes.root.nodeId, selector });
    await tab.send('CSS.forcePseudoState', { nodeId: nodeRes.nodeId, forcedPseudoClasses: ['focus'] });
    await new Promise(r => setTimeout(r, 100));
  }

  async function evaluate(tab: { send: CdpSend }, expr: string): Promise<string> {
    const res = await tab.send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return res?.result?.value ?? '';
  }

  test('light: focused .form-control ring token = #066fd1', async () => {
    const tab = await openTab(loginHtml('light'));
    try {
      await forceFocus(tab, '#t');
      const val = await evaluate(tab, `getComputedStyle(document.querySelector('#t')).getPropertyValue('--mmx-focus-ring').trim()`);
      expect(val).toBe('#066fd1');
    } finally { await tab.close(); }
  });

  test('dark: focused .form-control ring token = #3585d4', async () => {
    const tab = await openTab(loginHtml('dark'));
    try {
      await forceFocus(tab, '#t');
      const val = await evaluate(tab, `getComputedStyle(document.querySelector('#t')).getPropertyValue('--mmx-focus-ring').trim()`);
      expect(val).toBe('#3585d4');
    } finally { await tab.close(); }
  });

  test('light: .btn-primary background-color = #0064c3', async () => {
    const tab = await openTab(loginHtml('light'));
    try {
      const raw = await evaluate(tab, `getComputedStyle(document.querySelector('#btn')).backgroundColor`);
      expect(parseRgb(raw)).toBe('#0064c3');
    } finally { await tab.close(); }
  });

  test('dark: .btn-primary background-color = #0064c3', async () => {
    const tab = await openTab(loginHtml('dark'));
    try {
      const raw = await evaluate(tab, `getComputedStyle(document.querySelector('#btn')).backgroundColor`);
      expect(parseRgb(raw)).toBe('#0064c3');
    } finally { await tab.close(); }
  });
});
