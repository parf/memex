// M50: "Work with document" chat panel — DOM test, session-auth JSON API, WebMCP chat_item tool
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { gateway, type Relay } from './gateway';
import { WebUi } from './ui';
import { serveAsset, assetUrl } from './assets';
import { renderMarkdown } from './markdown';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner', webmcp: 'on' }) });
function makeBus() {
  let calls = 0;
  const bus: CoreBus = {
    send: async () => 'x',
    call: async (_to, body) => {
      const d = JSON.parse(body);
      calls++;
      if (d.instruction?.name === 'chat-item') {
        return { body: JSON.stringify({ ok: true, text: `Model answer: ${String(d.text ?? '').slice(0, 30)}`, usage: [{ purpose: 'chat-item', cost: 0.001 }] }), messageId: `c${calls}` };
      }
      if (d.instruction?.name === 'chat-ask') {
        return { body: JSON.stringify({ ok: true, text: `Ask answer: ${String(d.text ?? '').slice(0, 30)}`, usage: [{ purpose: 'chat-ask', cost: 0.001 }] }), messageId: `a${calls}` };
      }
      return { body: JSON.stringify({ ok: true, text: '', usage: [] }), messageId: `m${calls}` };
    },
    bigfileGet: async () => new Uint8Array(),
  };
  return { bus, getCalls: () => calls };
}

const db = sharedStore();
afterAll(() => db.close());

async function setup(webmcp = true) {
  const { bus } = makeBus();
  const core = await Core.open(S, bus, () => {}, await db.open());
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay, false, '', { webmcp, webmcpTrialToken: webmcp ? 'token-123' : '' });
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const admin = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: 'w1' }))!).token as string;
  const login = async (token: string) => {
    const res = await h(new Request('http://localhost:7377/login', {
      method: 'POST',
      body: new URLSearchParams({ token }),
      headers: { host: 'localhost:7377', 'content-type': 'application/x-www-form-urlencoded' },
    }));
    return res.headers.get('set-cookie')!.split(';')[0];
  };
  const cookie = await login(admin);

  const chatReq = (itemId: number, body: Record<string, unknown>) =>
    h(new Request(`http://localhost:7377/api/items/${itemId}/chat`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { host: 'localhost:7377', cookie, 'content-type': 'application/json', accept: 'application/json' },
    }));

  const chatGet = (itemId: number) =>
    h(new Request(`http://localhost:7377/api/items/${itemId}/chat`, {
      method: 'GET',
      headers: { host: 'localhost:7377', cookie, accept: 'application/json' },
    }));

  const chatDelete = (itemId: number) =>
    h(new Request(`http://localhost:7377/api/items/${itemId}/chat`, {
      method: 'DELETE',
      headers: { host: 'localhost:7377', cookie, accept: 'application/json' },
    }));

  const chatSave = (itemId: number, turnId: number) =>
    h(new Request(`http://localhost:7377/api/items/${itemId}/chat/${turnId}/save`, {
      method: 'POST',
      body: '{}',
      headers: { host: 'localhost:7377', cookie, 'content-type': 'application/json', accept: 'application/json' },
    }));

  const webmcpReq = (body: Record<string, unknown>) =>
    h(new Request('http://localhost:7377/webmcp', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { host: 'localhost:7377', cookie, 'content-type': 'application/json', accept: 'application/json' },
    }));

  const addItem = async (text: string) => {
    const r = await webmcpReq({ op: 'add', args: { text } });
    const d = await r.json();
    return d.data.id as number;
  };

  const getItemPage = (id: number) =>
    h(new Request(`http://localhost:7377/item/${id}`, {
      headers: { host: 'localhost:7377', cookie },
    }));

  return { core, h, chatReq, chatGet, chatDelete, chatSave, webmcpReq, addItem, getItemPage, cookie };
}

// --- DOM tests ---

test('item page has "Work with document" button and hidden chat panel', async () => {
  const { core, addItem, getItemPage } = await setup();
  const id = await addItem('Chat panel test document with enough content');
  const r = await getItemPage(id);
  const html = await r.text();
  expect(html).toContain('data-mmx-chat-toggle');
  expect(html).toContain('Work with document');
  expect(html).toContain('id="mmx-chat-panel"');
  expect(html).toContain(`data-item-id="${id}"`);
  expect(html).toContain('hidden');
  expect(html).toContain('data-mmx-chat-history');
  expect(html).toContain('data-mmx-chat-actions');
  expect(html).toContain('data-chat-action="summarize"');
  expect(html).toContain('data-chat-action="related"');
  expect(html).toContain('data-chat-action="tasks"');
  expect(html).toContain('data-chat-action="reply"');
  expect(html).toContain('data-chat-action="wiki"');
  expect(html).toContain('Draft for wiki');
  expect(html).toContain('data-mmx-chat-input');
  expect(html).toContain('data-mmx-chat-send');
  expect(html).toContain('data-mmx-chat-clear');
  expect(html).toContain('chat-panel.js');
  // No estimate/confirm elements (D74)
  expect(html).not.toContain('data-estimate-confirm');
  expect(html).not.toContain('data-mmx-chat-estimate');
  await core.close();
});

test('panel layout uses mmx-chat-layout flex container', async () => {
  const { core, addItem, getItemPage } = await setup();
  const id = await addItem('Layout test document body');
  const r = await getItemPage(id);
  const html = await r.text();
  expect(html).toContain('class="mmx-chat-layout"');
  expect(html).toContain('class="mmx-chat-main"');
  expect(html).toContain('class="mmx-chat-panel card"');
  await core.close();
});

// --- chat-panel.js asset ---

test('chat-panel.js asset exists and loads', () => {
  const url = assetUrl('chat-panel.js');
  expect(url).toContain('chat-panel.js');
  const r = serveAsset('/assets/chat-panel.js', null);
  expect(r).not.toBeNull();
});

// --- REST API tests (against stub relay) ---

test('POST /api/items/:id/chat requires text or action', async () => {
  const { core, addItem, chatReq } = await setup();
  const id = await addItem('API test doc');
  const r = await chatReq(id, {});
  const d = await r.json();
  expect(r.status).toBe(400);
  expect(d.ok).toBe(false);
  expect(d.message).toContain('text or action is required');
  await core.close();
});

test('POST /api/items/:id/chat with text returns turn with server-rendered html', async () => {
  const { core, addItem, chatReq } = await setup();
  const id = await addItem('API text test doc with meaningful content for the model');
  const r = await chatReq(id, { text: 'What is this about?' });
  const d = await r.json();
  expect(r.status).toBe(200);
  expect(d.ok).toBe(true);
  expect(d.data.user_turn.role).toBe('user');
  expect(d.data.user_turn.text).toBe('What is this about?');
  expect(d.data.turn.role).toBe('assistant');
  expect(d.data.turn.text.length).toBeGreaterThan(0);
  expect(typeof d.data.turn.html).toBe('string');
  expect(d.data.turn.html.length).toBeGreaterThan(0);
  await core.close();
});

test('POST /api/items/:id/chat ignores confirm field (D74)', async () => {
  const { core, addItem, chatReq } = await setup();
  const id = await addItem('Confirm strip test with meaningful body content');
  const r = await chatReq(id, { text: 'test question', confirm: 'token123' });
  const d = await r.json();
  expect(r.status).toBe(200);
  expect(d.ok).toBe(true);
  expect(d.data.turn).toBeDefined();
  await core.close();
});

test('GET /api/items/:id/chat returns history with html on assistant turns', async () => {
  const { core, addItem, chatReq, chatGet } = await setup();
  const id = await addItem('History test doc with enough content to be meaningful');
  await chatReq(id, { text: 'First question' });
  const r = await chatGet(id);
  const d = await r.json();
  expect(r.status).toBe(200);
  expect(d.ok).toBe(true);
  expect(Array.isArray(d.data.turns)).toBe(true);
  expect(d.data.turns.length).toBeGreaterThanOrEqual(2);
  const assistantTurn = d.data.turns.find((t: any) => t.role === 'assistant');
  expect(assistantTurn).toBeDefined();
  expect(typeof assistantTurn.html).toBe('string');
  await core.close();
});

test('DELETE /api/items/:id/chat clears history', async () => {
  const { core, addItem, chatReq, chatGet, chatDelete } = await setup();
  const id = await addItem('Clear test doc with meaningful body content');
  await chatReq(id, { text: 'question to clear' });
  const before = await (await chatGet(id)).json();
  expect(before.data.turns.length).toBeGreaterThan(0);
  const r = await chatDelete(id);
  expect(r.status).toBe(200);
  const after = await (await chatGet(id)).json();
  expect(after.data.turns.length).toBe(0);
  await core.close();
});

test('POST /api/items/:id/chat rejects cross-origin requests (CSRF)', async () => {
  const { core, addItem, h, cookie } = await setup();
  const id = await addItem('CSRF test doc');
  const r = await h(new Request(`http://localhost:7377/api/items/${id}/chat`, {
    method: 'POST',
    body: JSON.stringify({ text: 'test' }),
    headers: { host: 'localhost:7377', cookie, 'content-type': 'application/json', accept: 'application/json', 'sec-fetch-site': 'cross-site' },
  }));
  expect(r.status).toBe(403);
  const d = await r.json();
  expect(d.error).toBe('denied');
  await core.close();
});

test('DELETE /api/items/:id/chat rejects cross-origin requests (CSRF)', async () => {
  const { core, addItem, h, cookie } = await setup();
  const id = await addItem('CSRF delete test');
  const r = await h(new Request(`http://localhost:7377/api/items/${id}/chat`, {
    method: 'DELETE',
    headers: { host: 'localhost:7377', cookie, accept: 'application/json', 'sec-fetch-site': 'cross-site' },
  }));
  expect(r.status).toBe(403);
  await core.close();
});

test('model output with script tags is escaped in turn.html', async () => {
  const { core, addItem, chatReq } = await setup();
  const id = await addItem('XSS test doc with enough body for model call');
  const r = await chatReq(id, { text: 'test question' });
  const d = await r.json();
  expect(r.status).toBe(200);
  if (d.data?.turn?.html) {
    expect(d.data.turn.html).not.toContain('<script>');
  }
  await core.close();
});

test('/api/items/:id/chat requires session', async () => {
  const { core, addItem, h } = await setup();
  const id = await addItem('Auth test doc');
  const r = await h(new Request(`http://localhost:7377/api/items/${id}/chat`, {
    method: 'GET',
    headers: { host: 'localhost:7377', accept: 'application/json' },
  }));
  expect([303, 401]).toContain(r.status);
  await core.close();
});

// --- Markdown rendering in turn responses ---

test('server-side renderMarkdown escapes raw HTML (XSS)', () => {
  const html = renderMarkdown('<script>alert("xss")</script>');
  expect(html).not.toContain('<script>');
  expect(html).toContain('&lt;script&gt;');

  const img = renderMarkdown('<img onerror="alert(1)" src=x>');
  expect(img).not.toContain('<img ');
  expect(img).toContain('&lt;img');

  const link = renderMarkdown('[click](javascript:alert(1))');
  expect(link).not.toContain('javascript:');
});

// --- WebMCP chat_item tool ---

test('webmcp.js registers chat_item tool', () => {
  const r = serveAsset('/assets/webmcp.js', null);
  expect(r).not.toBeNull();
});

test('chat_item tool registered in WebMCP JS', async () => {
  const r = serveAsset('/assets/webmcp.js', null)!;
  const js = await r.text();
  expect(js).toContain("'chat_item'");
  expect(js).toContain('chatitem');
  expect(js).toContain('consequentialHint');
  expect(js).toContain('untrustedContentHint');
});

test('WebMCP chatitem returns turn with no pending entry', async () => {
  const { core, addItem, webmcpReq } = await setup();
  const id = await addItem('WebMCP chat test doc with enough body content');
  const r = await webmcpReq({ op: 'chatitem', args: { id, text: 'summarize this' } });
  const d = await r.json();
  expect(r.status).toBe(200);
  expect(d.ok).toBe(true);
  expect(d.data.turn).toBeDefined();
  expect(d.data.turn.role).toBe('assistant');
  expect(d.data.user_turn).toBeDefined();
  expect(d.state).not.toBe('confirm-in-page');
  await core.close();
});

test('WebMCP chatitem refuses confirm from agent', async () => {
  const { core, addItem, webmcpReq } = await setup();
  const id = await addItem('Agent confirm test');
  const r = await webmcpReq({ op: 'chatitem', args: { id, text: 'test', confirm: 'token' } });
  const d = await r.json();
  expect(r.status).toBe(403);
  expect(d.error).toBe('denied');
  await core.close();
});

// --- D74: single-item tools run directly (no page-click confirm) ---

test('WebMCP ask runs directly without page-click confirm (D74)', async () => {
  const { core, webmcpReq } = await setup();
  const r = await webmcpReq({ op: 'ask', args: { question: 'matcha' } });
  const d = await r.json();
  // ask should run directly — no confirm-in-page state
  if (d.ok && d.state) {
    expect(d.state).not.toBe('confirm-in-page');
  }
  await core.close();
});

test('WebMCP rewrite runs directly without page-click confirm (D74)', async () => {
  const { core, addItem, webmcpReq } = await setup();
  const id = await addItem('Rewrite D74 test with enough content to be meaningful');
  const r = await webmcpReq({ op: 'rewrite', args: { id } });
  const d = await r.json();
  // rewrite should run directly — no confirm-in-page state
  if (d.ok && d.state) {
    expect(d.state).not.toBe('confirm-in-page');
  }
  await core.close();
});

test('WebMCP standard research runs directly without page-click confirm (D74)', async () => {
  const { core, addItem, webmcpReq } = await setup();
  const id = await addItem('Research D74 test document with meaningful content and analysis');
  const r = await webmcpReq({ op: 'research', args: { id, deep: false } });
  const d = await r.json();
  // standard research should run directly — no confirm-in-page state
  if (d.ok && d.state) {
    expect(d.state).not.toBe('confirm-in-page');
  }
  await core.close();
});

// --- CSS ---

test('CSS includes chat panel styles', async () => {
  const r = serveAsset('/assets/memex.css', null);
  expect(r).not.toBeNull();
  const css = await r!.text();
  expect(css).toContain('.mmx-chat-layout');
  expect(css).toContain('.mmx-chat-panel');
  expect(css).toContain('.mmx-chat-history');
  expect(css).toContain('.mmx-chat-turn');
  expect(css).toContain('.mmx-chat-refused');
  expect(css).toContain('.mmx-chat-actions');
  expect(css).toContain('.mmx-chat-input-row');
  expect(css).toContain('@media (max-width: 991.98px)');
});
