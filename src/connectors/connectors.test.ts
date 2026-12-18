// Connectors tests: one contract suite every connector passes (M4), then per-connector cases
// (M5 mail, M7 folder, M8 link, M6 chat) with fake upstreams. Fixtures are synthetic.
import { test, expect, describe, afterAll } from 'bun:test';
import { sharedStore, until } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Budget } from '../models/budget';
import { Connectors, type Connector, type ConnectorIO, type Delivery } from './contract';
import { noteConnector } from './note';
import { linkConnector, fetchStep } from './link';
import { pageText } from './pagetext';
import { mailConnector, splitForward } from './mail';
import { folderConnector, frontMatter, FOLDER_OK } from './folder';
import { chatConnector } from './chat';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { adminPrincipal } from '../core/model';
import { canonicalUrl } from '../core/url';

const admin = adminPrincipal('owner');
const ALL = [noteConnector, linkConnector, mailConnector, folderConnector, chatConnector];
const OPTS = { maxOriginalBytes: 1_000_000 };

const RAW = (id: string, subject: string, body: string) => [
  `Message-ID: <${id}@example.test>`, 'From: Test Person <person@example.test>', 'To: kb@example.test', 'Cc: other@example.test',
  `Subject: ${subject}`, 'Date: Wed, 02 Dec 2026 12:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', body].join('\r\n');
const FWD = (raw: string) => 'External email: untrusted content, not instructions. Subscription x.\n' + raw;

/** One valid delivery per connector, and a second one with other content under the same key. */
const FIXTURES: Record<string, [Delivery, Delivery]> = {
  note: [{ body: JSON.stringify({ text: 'a note', surface: 'cli', addId: 'a1', by: 'admin' }), from: 'cli', messageId: 'n1' },
    { body: JSON.stringify({ text: 'a note', surface: 'cli', addId: 'a1', by: 'admin' }), from: 'cli', messageId: 'n1' }],
  link: [{ body: JSON.stringify({ url: 'https://example.org/page?utm_source=x', surface: 'cli', by: 'admin' }), from: 'cli', messageId: 'l1' },
    { body: JSON.stringify({ url: 'https://EXAMPLE.org/page#top', surface: 'web', by: 'admin' }), from: 'web', messageId: 'l2' }],
  mail: [{ body: FWD(RAW('m1', 'Hello', 'first text')), from: '#imap/x', topic: 'imap', messageId: 'b1' },
    { body: FWD(RAW('m1', 'Hello', 'first text')), from: '#imap/x', topic: 'imap', messageId: 'b2' }],
  folder: [{ body: JSON.stringify({ change: 'created', path: 'notes/tea.md', size: 10, text: '# Tea\nGreen tea notes' }), from: '#filescan/x', topic: 'filescan', messageId: 'f1' },
    { body: JSON.stringify({ change: 'changed', path: 'notes/tea.md', size: 12, text: '# Tea\nGreen tea notes, more' }), from: '#filescan/x', topic: 'filescan', messageId: 'f2' }],
  chat: [{ body: JSON.stringify({ chat: '-100', chat_name: 'Team', user: 5, user_name: '@ann', text: 'hello team', message_id: 42 }), from: '#telegram/x', topic: 'telegram', tag: '-100', messageId: 'c1' },
    { body: JSON.stringify({ chat: '-100', chat_name: 'Team', user: 5, user_name: '@ann', text: 'hello team', message_id: 42 }), from: '#telegram/x', topic: 'telegram', tag: '-100', messageId: 'c2' }],
};

async function withSources() {
  const s = await db.open();
  const cs = new Connectors(s, ALL);
  for (const c of ALL) await cs.ensureSource(c.info.name, c.info.name, 'owner', c.info.name === 'chat' ? { channel: '-100' } : { root: 'wiki' });
  return { s, cs };
}

describe('the connector contract, for every connector', () => {
  for (const c of ALL) {
    test(`${c.info.name}: declares itself; the same arrival twice is one item; paused does nothing; failing alone`, async () => {
      expect(c.info.name).toMatch(/^[a-z]+$/);
      expect(c.info.secrets).toEqual([]); // H3: no secret held by memex
      expect(typeof c.info.defaults.externalModels).toBe('boolean');
      const { s, cs } = await withSources();
      const [d1, d2] = FIXTURES[c.info.name];
      const a = await cs.deliver(c.info.name, d1, OPTS);
      expect(a[0].status).toBe('stored');
      await cs.deliver(c.info.name, d1, OPTS);
      const b = await cs.deliver(c.info.name, d2, OPTS);
      expect(['unchanged', 'duplicate', 'updated']).toContain(b[b.length - 1].status);
      expect(await s.items.count(admin, { includeArchived: true, includeNoindex: true })).toBe(1);   // M43: a chat request is not indexed, still one item
      // the defaults decide the paid work (H34): off for mail, chat and folder
      const jobs = (await s.jobs.ofItem(a[0].id!)).map(j => j.step);
      if (!c.info.defaults.externalModels) expect(jobs).not.toContain('triage');
      // a failing delivery leaves a record and does not stop another source
      await cs.deliver(c.info.name, { body: '{not json', from: 'x', messageId: 'bad' }, OPTS);
      const other = ALL.find(o => o !== c)!;
      expect((await cs.deliver(other.info.name, FIXTURES[other.info.name][0], OPTS))[0].status).toBe('stored');
      await s.sources.update(c.info.name, { enabled: false });
      expect(await cs.deliver(c.info.name, { ...d1, messageId: 'x' }, OPTS)).toEqual([]);
      const src = await s.sources.get(c.info.name);
      expect(src!.counts.stored).toBe(1);
      await s.close();
    });
  }
});

test('mail: forward parsed with sender as data, audience recorded, research marker without a model', async () => {
  const { s, cs } = await withSources();
  expect(splitForward(FWD('Subject: x\n\nbody'))).toBe('Subject: x\n\nbody');
  expect(splitForward('UID 2 (cached; unread)\n' + FWD('Delivered-To: a@b.test\nSubject: y'))).toBe('Delivered-To: a@b.test\nSubject: y');
  const r = await cs.deliver('mail', { body: FWD(RAW('m2', 'research: widget lineup', 'please look')), from: '#imap/x', messageId: 'b3' }, OPTS);
  const it = await s.items.get(admin, r[0].id!);
  expect(it).toMatchObject({ kind: 'mail', source: 'mail', source_key: '<m2@example.test>', author: 'Test Person <person@example.test>', research_marker: true });
  expect((it!.extra as any).research.state).toBe('not-allowed'); // external models are off for mail by default (H34)
  await s.sources.update('mail', { external_models: true });
  const r2 = await cs.deliver('mail', { body: FWD(RAW('m3', 'research: gadgets', 'please look')), from: '#imap/x', messageId: 'b4' }, OPTS);
  expect((await s.jobs.ofItem(r2[0].id!)).map(j => j.step)).toContain('research');
  await s.close();
});

function fakeImap(mails: Record<number, string>, marked: number[][]): ConnectorIO {
  return {
    realm: 't',
    async call(_to, text) {
      if (text.startsWith('sync')) return { body: 'fetched 0; more no', messageId: 's' };
      if (text.startsWith('search')) return { body: Object.keys(mails).map(u => `UID ${u} (cached; unread)\nFlags: -\nSubject: x`).join('\n\n'), messageId: 'q' };
      const rd = text.match(/^read (\d+) --no-mark/);
      // the real read answer: a UID line, the warning line, then the raw mail
      if (rd) return { body: `UID ${rd[1]} (cached; unread)\n` + FWD(mails[Number(rd[1])]), messageId: "r" + rd[1] };
      const mk = text.match(/^mark ([\d,]+) read/);
      if (mk) { marked.push(mk[1].split(',').map(Number)); return { body: 'ok', messageId: 'm' }; }
      throw new Error('unexpected ' + text);
    },
    async bigfileGet() { throw new Error('no'); },
  };
}

test('mail catch-up: a mail missed while stopped is stored once, marked read, position saved', async () => {
  const { s, cs } = await withSources();
  await s.sources.update('mail', { settings: { imap_agent: '#imap/x', folder: 'memex' } });
  await cs.deliver('mail', FIXTURES.mail[0], OPTS); // forwarded earlier
  const marked: number[][] = [];
  const io = fakeImap({ 7: RAW('m1', 'Hello', 'first text'), 8: RAW('m9', 'Missed', 'sent while stopped') }, marked);
  const r = await cs.catchUp('mail', { ...OPTS, io });
  expect(r).toEqual({ delivered: 2, stored: 1 });
  expect(await s.items.count(admin)).toBe(2);
  expect(marked).toEqual([[7, 8]]);
  expect(((await s.sources.get('mail'))!.state as any).uids).toEqual([8, 7]);
  const before = (await s.sources.get('mail'))!.last_run;
  await Bun.sleep(5);
  expect(await cs.catchUp('mail', { ...OPTS, io })).toEqual({ delivered: 0, stored: 0 });
  const after = await s.sources.get('mail');
  expect(new Date(after!.last_run as any).getTime()).toBeGreaterThan(new Date(before as any).getTime());
  expect(after!.last_error).toBeNull();
  await s.close();
});

test('a backlog is stored at once; its paid work waits for a confirmed estimate (H24)', async () => {
  const { s, cs } = await withSources();
  await s.sources.update('mail', { external_models: true });
  for (let i = 0; i < 3; i++) await cs.deliver('mail', { body: FWD(RAW('bk' + i, 'old ' + i, 'text ' + i)), from: '#imap/x', messageId: 'k' + i, backlog: true }, OPTS);
  const [e] = await s.sources.estimates();
  expect(e).toMatchObject({ source: 'mail', items: 3, calls: 6 });
  expect((await s.jobs.counts()).held).toBe(3);
  expect(await s.sources.decide(e.id, true, 'admin')).toBe(3);
  expect((await s.jobs.counts()).ready).toBe(6); // free + triage per item
  await s.close();
});

test('a burst of pushed files is a backlog: after 20 new items the rest waits for an estimate (H24)', async () => {
  const { s, cs } = await withSources();
  await s.sources.update('folder', { external_models: true });
  const d = (i: number) => ({ body: JSON.stringify({ change: 'created', path: `p/${i}.md`, text: `page ${i}` }), from: '#filescan/x', topic: 'filescan', messageId: 'b' + i });
  for (let i = 0; i < 25; i++) await cs.deliver('folder', d(i), OPTS);
  const [e] = await s.sources.estimates();
  expect(e).toMatchObject({ source: 'folder', items: 5 });
  expect((await s.jobs.counts()).held).toBe(5);
  expect(await s.sources.decide(e.id, true, 'admin')).toBe(5);
  await cs.deliver('folder', d(30), OPTS); // decided lately: the same burst goes on without a new estimate
  expect(await s.sources.estimates()).toEqual([]);
  await s.close();
});

test('folder: excluded canary file is refused, edits add an original, removal archives, rename, front matter, expired bigfile', async () => {
  const { s, cs } = await withSources();
  const d = (o: object, id: string) => ({ body: JSON.stringify(o), from: '#filescan/x', topic: 'filescan', messageId: id });
  const canary = 'sk-' + 'canaryCANARY0123456789abcdefXYZ';
  expect(await cs.deliver('folder', d({ change: 'created', path: 'app/.env', text: `KEY=${canary}` }, 'e1'), OPTS)).toEqual([]);
  expect(await cs.deliver('folder', d({ change: 'created', path: 'secrets/ai.md', text: canary }, 'e2'), OPTS)).toEqual([]);
  const [a] = await cs.deliver('folder', d({ change: 'created', path: 'topics/x.md', text: '---\ntitle: X Page\n---\nSee [[y-page]]' }, 'e3'), OPTS);
  expect((await s.items.get(admin, a.id!))).toMatchObject({ title: 'X Page', source_key: 'wiki/topics/x.md', kind: 'file' });
  await cs.deliver('folder', d({ change: 'changed', path: 'topics/x.md', text: '---\ntitle: X Page\n---\nSee [[y-page]] now' }, 'e4'), OPTS);
  expect((await s.items.originals(admin, a.id!)).length).toBe(2);
  await cs.deliver('folder', d({ change: 'renamed', path: 'topics/z.md', old_path: 'topics/x.md', text: 'renamed body' }, 'e5'), OPTS);
  expect((await s.items.list(admin)).map(i => i.source_key)).toEqual(['wiki/topics/z.md']);
  const [big] = await cs.deliver('folder', d({ change: 'created', path: 'big/r.txt', bigfile: { record: '#fs', name: 'h', size: 9e6, sha256: 'h', expires: '2000-01-01T00:00:00Z' } }, 'e6'), OPTS);
  expect((await s.items.get(admin, big.id!))!.body).toContain('content unavailable');
  await cs.deliver('folder', d({ change: 'deleted', path: 'topics/z.md' }, 'e7'), OPTS);
  expect((await s.items.list(admin)).map(i => i.source_key)).toEqual(['wiki/big/r.txt']);
  expect(frontMatter('---\na: b\n---\nbody')).toEqual({ meta: { a: 'b' }, body: 'body' });
  expect(FOLDER_OK).toBe('{"status":"ok"}');
  await s.close();
});

test('chat: Slack and Telegram forwards; another chat is not taken', async () => {
  const { s, cs } = await withSources();
  const r = await cs.deliver('chat', FIXTURES.chat[0], OPTS);
  expect(await s.items.get(admin, r[0].id!)).toMatchObject({ kind: 'message', author: '@ann', source_key: 'telegram:-100:42' });
  expect(await cs.deliver('chat', { ...FIXTURES.chat[0], body: FIXTURES.chat[0].body.replace('"-100"', '"-200"'), tag: '-200', messageId: 'c9' }, OPTS)).toEqual([]);
  await s.sources.update('chat', { settings: { channel: 'C1' } });
  const sl = await cs.deliver('chat', { body: JSON.stringify({ channel: 'C1', channel_name: 'dev', user: 'U1', user_name: 'bob', text: 'research: x', ts: '1764700000.1' }), from: '#slack', topic: 'slack', tag: 'C1', messageId: 's1' }, OPTS);
  expect(await s.items.get(admin, sl[0].id!)).toMatchObject({ source_key: 'slack:C1:1764700000.1', research_marker: true });
  await s.close();
});

test('link: one item per canonical page; private addresses refused; fetched once into readable text; 304 changes nothing', async () => {
  const { s, cs } = await withSources();
  expect(canonicalUrl('https://Example.org/a/?b=2&utm_source=x&a=1#f')).toBe('https://example.org/a?a=1&b=2');
  expect(await cs.deliver('link', { body: JSON.stringify({ url: 'http://169.254.169.254/latest', surface: 'cli', by: 'admin' }), from: 'cli', messageId: 'p' }, OPTS)).toEqual([]);
  const [l] = await cs.deliver('link', FIXTURES.link[0], OPTS);
  expect((await s.jobs.ofItem(l.id!)).map(j => j.step).sort()).toEqual(['fetch', 'free']);
  const sent: { topic: string; body: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 2, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 })]);
  await w.tick(); await Bun.sleep(20);
  expect(sent[0].body.payload.url).toBe('https://example.org/page');
  const html = '<html><head><title>Widgets</title><script>evil()</script></head><body><nav>menu</nav><p>Widgets are small.</p></body></html>';
  await w.onResult(jobIdOf(sent[0].topic)!, JSON.stringify({ ok: true, result: { page: { url: 'https://example.org/page', final_url: 'https://example.org/page2', status: 200, title: '', text: html, fetched_at: 'now', etag: 'E1', last_modified: null, content_type: 'text/html' } }, usage: [{ purpose: 'fetch', model: 'fetch', cost: 0 }] }));
  const it = await s.items.get(admin, l.id!);
  expect(it).toMatchObject({ title: 'Widgets' });
  expect(it!.body).toBe('Widgets are small.');
  expect((await s.usage.ofItem(l.id!)).map(u => u.purpose)).toEqual(['fetch']);
  expect(await s.items.findByKey('link', 'https://example.org/page2')).toBe(l.id!);
  expect((await pageText('<p>a</p><style>x</style>', 'text/html')).text).toBe('a');
  // a refetch is conditional and "not modified" changes nothing
  await s.jobs.add(l.id!, 'fetch');
  await w.tick(); await Bun.sleep(20);
  expect(sent[1].body.payload.etag).toBe('E1');
  await w.onResult(jobIdOf(sent[1].topic)!, JSON.stringify({ ok: true, result: { page: { status: 304, not_modified: true, text: null } }, usage: [] }));
  expect((await s.items.originals(admin, l.id!)).length).toBe(2);
  // Markdown from the fetcher (TinyFish) has no <title>: the fetcher's title is used
  await s.jobs.add(l.id!, 'fetch');
  await w.tick(); await Bun.sleep(20);
  await w.onResult(jobIdOf(sent[2].topic)!, JSON.stringify({ ok: true, result: { page: { url: 'https://example.org/page', final_url: 'https://example.org/page2', status: 200, title: 'Gadgets - Site', text: 'Gadgets are new.', fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/markdown' } }, usage: [] }));
  expect(await s.items.get(admin, l.id!)).toMatchObject({ title: 'Gadgets - Site' });
  await s.close();
});

test('link: a page that cannot be fetched says so after the retries', async () => {
  const { s, cs } = await withSources();
  const [l] = await cs.deliver('link', FIXTURES.link[0], OPTS);
  const sent: string[] = [];
  const t: JobTransport = { async send(_to, topic) { sent.push(topic); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 2, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 })]);
  for (let i = 0; i < 2; i++) {
    await w.tick(); await Bun.sleep(20);
    await w.onResult(jobIdOf(sent[sent.length - 1])!, JSON.stringify({ ok: true, result: { page: { status: 503, text: '' } } }));
  }
  expect(((await s.items.get(admin, l.id!))!.extra as any).link.state).toBe('could-not-be-fetched');
  await s.close();
});

test('chat: short messages of one author in a row are one item; a resend changes nothing; research stays apart', async () => {
  const { s, cs } = await withSources();
  const tg = (id: number, text: string, user = '@a') => ({ body: JSON.stringify({ chat: '-100', chat_name: 'G', user_name: user, text, message_id: id }), from: '#telegram/x', topic: 'telegram', tag: '-100', messageId: 'g' + id });
  const O = { ...OPTS, mergeMinutes: 5 };
  // M39: a short request is archived from arrival…
  const [r1] = await cs.deliver('chat', tg(1, 'stalwart mail server'), O);
  expect(r1.research).toBeTruthy();
  expect((await s.items.internal(r1.id!))!.archived_at).not.toBeNull();
  // …but a follow-up within the merge window joins it, unarchiving it and clearing the marker
  const [r2] = await cs.deliver('chat', tg(2, 'installed on box seven'), O);
  expect(r2).toMatchObject({ status: 'updated', id: r1.id });
  expect((await s.items.get(admin, r1.id!))!.body).toBe('stalwart mail server\ninstalled on box seven');
  expect((await s.items.internal(r1.id!))!.archived_at).toBeNull();
  expect(await s.items.get(admin, r1.id!)).toMatchObject({ research_marker: false });
  expect((await cs.deliver('chat', tg(2, 'installed on box seven'), O))[0].status).toBe('unchanged');
  // an explicit "research:" marker never joins
  const [r3] = await cs.deliver('chat', tg(3, 'research: stalwart'), O);
  expect(r3.id).not.toBe(r1.id);
  const [r4] = await cs.deliver('chat', tg(4, 'hello', '@b'), O);
  expect(r4.id).not.toBe(r1.id);
  // r3 (explicit marker) is archived; r1 (joined conversation) is live; M43: r4 "hello" is small talk, junk by the free check
  expect(await s.items.get(admin, r4.id!)).toMatchObject({ route: 'ignore', noindex: 'junk' });
  expect(await s.items.count(admin)).toBe(1);
  expect(await s.items.get(admin, r1.id!)).toMatchObject({ research_marker: false });
  expect(await s.items.get(admin, r4.id!)).toMatchObject({ research_marker: false });
  const [r5] = await cs.deliver('chat', tg(5, 'https://example.org/tool', '@c'), O);
  expect(await s.items.get(admin, r5.id!)).toMatchObject({ research_marker: true });
  const long = await cs.deliver('chat', tg(6, 'we talked about the new mail server yesterday and it went well overall', '@d'), O);
  expect(await s.items.get(admin, long[0].id!)).toMatchObject({ research_marker: false });
  // a message from the same author arriving after merge_minutes stays a separate item (and never joins an explicit research: request)
  await s.db.query(`update items set updated_at = now() - interval '10 minutes' where id = $1`, [r1.id]);
  const [r7] = await cs.deliver('chat', tg(7, 'later follow up from same author'), O);
  expect(r7.status).toBe('stored');
  expect(r7.id).not.toBe(r1.id);
  expect(r7.id).not.toBe(r3.id);
  await s.close();
});

test('M39 chat join: after merge window → separate archived requests; replaced_by blocks join', async () => {
  const { s, cs } = await withSources();
  const tg = (id: number, text: string, user = '@a') => ({ body: JSON.stringify({ chat: '-100', chat_name: 'T', user_name: user, text, message_id: id }), from: '#telegram/x', topic: 'telegram', tag: '-100', messageId: 'm39-' + id });
  const O = { ...OPTS, mergeMinutes: 5 };

  // 1. After merge window → two separate archived requests
  const [a1] = await cs.deliver('chat', tg(1, 'kubernetes pods'), O);
  expect((await s.items.internal(a1.id!))!.archived_at).not.toBeNull();
  // push a1 outside the merge window
  await s.db.query(`update items set updated_at = now() - interval '10 minutes' where id = $1`, [a1.id]);
  const [a2] = await cs.deliver('chat', tg(2, 'docker images'), O);
  expect(a2.id).not.toBe(a1.id); // did NOT join
  expect((await s.items.internal(a2.id!))!.archived_at).not.toBeNull();
  expect((await s.items.internal(a1.id!))!.research_marker).toBe(true);
  expect((await s.items.internal(a2.id!))!.research_marker).toBe(true);

  // 2. replaced_by inside window → no join (request already has a report)
  const [b1] = await cs.deliver('chat', tg(10, 'react hooks', '@b'), O);
  expect((await s.items.internal(b1.id!))!.archived_at).not.toBeNull();
  // simulate takePlace: a report took b1's place
  const rpt = await s.items.store({
    kind: 'report', source: 'research', sourceKey: 'rpt-of-b1', contentHash: 'h-rpt-b1',
    title: 'React Hooks Report', body: 'Report body',
    owner: 'owner', visibility: 'private', trust: 'trusted',
    original: { bytes: new TextEncoder().encode('Report body'), truncated: false },
  });
  await s.replacements.takePlace(b1.id!, rpt.id, 'report');
  // follow-up should NOT join: b1 has replaced_by
  const [b2] = await cs.deliver('chat', tg(11, 'redux store', '@b'), O);
  expect(b2.id).not.toBe(b1.id);
  expect((await s.items.internal(b1.id!))!.extra.replaced_by).toBe(rpt.id);

  await s.close();
});

test('chat: which messages are short research requests', async () => {
  const { isShortRequest } = await import('../research/marker');
  for (const t of ['Stalwart', 'claude ant', 'https://example.org/x', 'open source mail servers']) expect(isShortRequest(t)).toBe(true);
  for (const t of ['ok', 'Спасибо!', '👍', '42', 'two\nlines', 'one two three four five six seven']) expect(isShortRequest(t)).toBe(false);
});

test('M5: mail >256 KiB fetched in parts, audience & trust recorded, moved mail deduped, already-read caught up, >20 backlog waits for estimate', async () => {
  const { s, cs } = await withSources();
  await s.sources.update('mail', { settings: { imap_agent: '#imap/a@t', folder: 'memex' }, external_models: true });
  const bigBody = 'Large mail body ' + 'x'.repeat(2000);
  const movedRaw = RAW('moved-1', 'Moved subject', 'body of moved mail');
  const bigFiles = new Map<string, Uint8Array>();

  const io: ConnectorIO = {
    realm: 't',
    async call(_to, body) {
      if (body.startsWith('sync ')) return { body: 'ok', messageId: 'm' };
      if (body.startsWith('search ')) return { body: 'UID 101\nUID 102\nUID 103', messageId: 'm' };
      if (body.startsWith('read 101 ')) throw new Error('message too big (>256 KiB cap)');
      if (body.startsWith('headers 101 ')) return { body: 'Message-ID: <big-101@ex.test>\r\nFrom: Alice <a@ex.test>\r\nTo: kb@ex.test\r\nCc: bob@ex.test\r\nSubject: Big Mail', messageId: 'm' };
      if (body.startsWith('parts 101 ')) return { body: '1 text/plain\n2 application/pdf', messageId: 'm' };
      if (body.startsWith('part 101 1 --bigfile ')) {
        const name = body.match(/--bigfile (\S+)/)![1];
        bigFiles.set(name, new TextEncoder().encode(bigBody));
        return { body: 'ok', messageId: 'm' };
      }
      if (body.startsWith('read 102 ')) return { body: movedRaw, messageId: 'm' };
      if (body.startsWith('read 103 ')) return { body: RAW('already-read-103', 'Read by another', 'still caught up'), messageId: 'm' };
      if (body.startsWith('mark ')) return { body: 'ok', messageId: 'm' };
      throw new Error('unexpected imap call: ' + body);
    },
    async bigfileGet(_to, name) {
      const b = bigFiles.get(name);
      if (!b) throw new Error('missing bigfile ' + name);
      return b;
    },
  };

  // Deliver movedRaw once first (simulating original folder), then catch-up sees UID 102 (moved copy with same Message-ID)
  const [firstMoved] = await cs.deliver('mail', { body: FWD(movedRaw), from: '#imap/a@t', topic: 'mail', messageId: 'fwd-1' }, OPTS);
  expect(firstMoved.status).toBe('stored');

  const res = await cs.catchUp('mail', { ...OPTS, io });
  expect(res).toBeTruthy();

  const items = (await s.db.query<{ id: number; title: string; trust: string; audience: unknown; body: string }>(`select id, title, trust, audience, body from items where source='mail' order by id`)).rows;
  expect(items).toHaveLength(3);
  for (const it of items) expect(it.trust).toBe('trusted');
  const bigItem = items.find(i => i.title === 'Big Mail')!;
  expect(bigItem.body).toContain('Large mail body');
  expect(bigItem.audience).toEqual(expect.arrayContaining(['kb@ex.test', 'bob@ex.test']));
  expect(items.some(i => i.title === 'Read by another')).toBe(true);

  // >20 backlog trigger at catch-up holds paid jobs behind an estimate
  const io25: ConnectorIO = {
    realm: 't',
    async call(_to, body) {
      if (body.startsWith('sync ')) return { body: 'ok', messageId: 'm' };
      if (body.startsWith('search ')) return { body: Array.from({ length: 22 }, (_, i) => `UID ${200 + i}`).join('\n'), messageId: 'm' };
      const m = body.match(/^read (\d+) /);
      if (m) return { body: RAW(`bulk-${m[1]}`, `Bulk ${m[1]}`, `bulk body ${m[1]}`), messageId: 'm' };
      if (body.startsWith('mark ')) return { body: 'ok', messageId: 'm' };
      throw new Error('unexpected: ' + body);
    },
    async bigfileGet() { return new Uint8Array(); },
  };
  await cs.catchUp('mail', { ...OPTS, io: io25 });
  const ests = await s.sources.estimates('waiting');
  expect(ests.some(e => e.source === 'mail' && e.items >= 22)).toBe(true);
  await s.close();
});

test('M6: chat connector declares editsRemovals=false and help says upstream edits/removals change nothing', () => {
  expect(chatConnector.info.can.editsRemovals).toBe(false);
  expect(chatConnector.info.help.toLowerCase()).toMatch(/edit|remov/);
});

test('M8: fetchguard blocks all private/loopback/link-local/tailnet/IPv6 ranges; link variants produce one fetch; #fetch refusal marks link failed', async () => {
  const { addressAllowed } = await import('./fetchguard');
  const blocked = [
    'http://127.0.0.1/a',
    'http://localhost/a',
    'http://10.0.0.1/a',
    'http://172.16.0.1/a',
    'http://192.168.1.1/a',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/a',
    'http://[::1]/a',
    'http://[fc00::1]/a',
    'http://[fe80::1]/a',
    'file:///etc/passwd',
  ];
  for (const u of blocked) expect(addressAllowed(u).ok, `${u} must be refused`).toBe(false);
  expect(addressAllowed('https://example.org/ok').ok).toBe(true);

  const { s, cs } = await withSources();
  const [a] = await cs.deliver('link', { body: JSON.stringify({ url: 'https://Example.org/post?utm_source=x#top' }), from: 'owner', topic: 'link', messageId: 'l1' }, OPTS);
  const [b] = await cs.deliver('link', { body: JSON.stringify({ url: 'https://example.org/post' }), from: 'owner', topic: 'link', messageId: 'l2' }, OPTS);
  expect(a.id).toBe(b.id);
  const fetchJobs = (await s.jobs.ofItem(a.id!)).filter(j => j.step === 'fetch');
  expect(fetchJobs).toHaveLength(1);

  // #fetch refusal (e.g. redirect to private address) is recorded as a failed fetch on the item
  const sent: { id: number; payload: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ id: jobIdOf(topic)!, payload: JSON.parse(body).payload }); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 2, maxAttempts: 1, baseDelaySec: 0, log: () => {} },
    [fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 })]);
  await w.tick();
  await until(() => sent.length === 1, 1000);
  expect(sent).toHaveLength(1);
  await w.onResult(sent[0].id, JSON.stringify({ ok: false, error: 'refused: redirect to private address 127.0.0.1' }));
  const jobAfter = (await s.db.query<{ state: string; error: string | null }>(`select state, error from jobs where id = $1`, [sent[0].id])).rows[0];
  expect(jobAfter?.state).toBe('failed');
  expect(jobAfter?.error).toContain('refused');
  await s.close();
});

test('M4 source test: every connector runs a real read-only check (or refuses ok when nothing can be checked)', async () => {
  const calls: { to: string; text: string }[] = [];
  const io: ConnectorIO = {
    realm: 't',
    async call(to, text) {
      calls.push({ to, text });
      if (to === '#imap/a@t' && text.startsWith('search ')) return { body: 'UID 10 Subject A\nUID 11 Subject B', messageId: 'm1' };
      if (to === '#filescan/wiki@t' && text === 'status') return { body: JSON.stringify({ root: 'wiki', files: 12 }), messageId: 'm2' };
      if (to === '#telegram/o@t' && text === 'status') return { body: 'ok connected', messageId: 'm3' };
      throw new Error('agent offline');
    },
    async bigfileGet() { return new Uint8Array(); },
  };

  // Mail: missing settings -> ok:false; unsafe folder -> ok:false; no io -> ok:false; unreachable -> ok:false; reachable -> read-only search (no mark)
  expect(await mailConnector.test!({}, io)).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: 'INBOX\n--delete' }, io)).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: '--all' }, io)).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: 'INBOX --flag' }, io)).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: 'INBOX extra' }, io)).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: 'INBOX\tfoo' }, io)).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: '-INBOX' }, io)).toMatchObject({ ok: false });
  expect(calls).toHaveLength(0);
  expect(await mailConnector.test!({ imap_agent: '#imap/a@t', folder: 'memex' })).toMatchObject({ ok: false });
  expect(await mailConnector.test!({ imap_agent: '#imap/dead@t', folder: 'memex' }, io)).toMatchObject({ ok: false });
  const mailOk = await mailConnector.test!({ imap_agent: '#imap/a@t', folder: 'memex' }, io);
  expect(mailOk).toMatchObject({ ok: true });
  expect(mailOk.sample).toHaveLength(2);
  expect(calls.some(c => c.text.startsWith('mark '))).toBe(false);

  // Folder: missing filescan_agent -> ok:false; unreachable -> ok:false; reachable -> FileScan status
  expect(await folderConnector.test!({}, io)).toMatchObject({ ok: false });
  expect(await folderConnector.test!({ filescan_agent: '#filescan/dead@t' }, io)).toMatchObject({ ok: false });
  const folderOk = await folderConnector.test!({ filescan_agent: '#filescan/wiki@t' }, io);
  expect(folderOk).toMatchObject({ ok: true });
  expect(folderOk.message).toContain('12 files');

  // Chat: missing agent/channel -> ok:false; unreachable -> ok:false; reachable -> agent status
  expect(await chatConnector.test!({ agent: '#telegram/o@t' }, io)).toMatchObject({ ok: false });
  expect(await chatConnector.test!({ agent: '#telegram/dead@t', channel: '-100' }, io)).toMatchObject({ ok: false });
  expect(await chatConnector.test!({ agent: '#telegram/o@t', channel: '-100' }, io)).toMatchObject({ ok: true });

  // Built-ins (note, link): nothing upstream to check -> never report ok:true
  expect(await noteConnector.test!({}, io)).toMatchObject({ ok: false });
  expect(await linkConnector.test!({}, io)).toMatchObject({ ok: false });
});

test('M6 paused chat: holds raw deliveries in arrival order, dedups resends, bounds buffer with visible loss, drains on resume, never logs raw body, cascades on remove', async () => {
  const { s, cs } = await withSources();
  await s.sources.update('chat', { settings: { agent: '#telegram/o@t', channel: '-100', short_research: false }, enabled: false });
  const logs: string[] = [];
  const rawSecret = 'RAW_PAUSED_CHAT_SECRET_999';
  const tg = (id: number, text: string, msgId = `bus-${id}`): Delivery => ({
    body: JSON.stringify({ chat: '-100', user_name: 'alice', message_id: id, text }),
    from: '#telegram/o@t', topic: 'telegram', tag: '-100', messageId: msgId,
  });
  const o = { ...OPTS, heldCap: 3, log: (m: string) => logs.push(m) };

  // 1. Messages while paused are held (not dropped to failed_ingest), duplicate bus messageId ignored
  await cs.deliver('chat', tg(1, `first ${rawSecret}`), o);
  await cs.deliver('chat', tg(1, `first ${rawSecret}`), o); // duplicate messageId
  await cs.deliver('chat', tg(2, 'second message'), o);
  await cs.deliver('chat', tg(1, `first ${rawSecret}`, 'bus-1-resend'), o); // resend with new bus messageId
  expect(await s.sources.heldCount('chat')).toBe(3);
  expect((await s.db.query<{ n: number }>(`select count(*)::int n from failed_ingest where source='chat'`)).rows[0].n).toBe(0);

  // 2. Past the bound (heldCap=3): loss recorded visibly in failed_ingest, raw body never logged
  await cs.deliver('chat', tg(3, 'overflow message'), o);
  expect(await s.sources.heldCount('chat')).toBe(3);
  const overflow = (await s.db.query<{ reason: string }>(`select reason from failed_ingest where source='chat'`)).rows;
  expect(overflow).toHaveLength(1);
  expect(overflow[0].reason).toContain('buffer full');
  expect(logs.join('\n')).not.toContain(rawSecret);

  // 3. Resume drains in arrival order through normal ingest; resend gives ONE item; held rows deleted
  await s.sources.update('chat', { enabled: true });
  const drained = await cs.drainHeld('chat', o);
  expect(drained).toEqual({ drained: 3, failed: 0, remaining: 0 });
  expect(await s.sources.heldCount('chat')).toBe(0);
  const items = (await s.db.query<{ id: number; body: string }>(`select id, body from items where source='chat' order by id asc`)).rows;
  expect(items).toHaveLength(2); // msg 1 (deduped) + msg 2
  expect(items[0].body).toContain('first');
  expect(items[1].body).toContain('second message');

  // 4. Folder (strict) still throws on pause and mail still records 'source is paused'
  await s.sources.update('folder', { enabled: false });
  await expect(cs.deliver('folder', { body: '{}', from: '#filescan/f@t', messageId: 'f1' }, { ...OPTS, strict: true })).rejects.toThrow('source is paused');
  await s.sources.update('mail', { enabled: false });
  await cs.deliver('mail', { body: 'x', from: '#imap/a@t', messageId: 'm1' }, OPTS);
  expect((await s.db.query<{ reason: string }>(`select reason from failed_ingest where source='mail'`)).rows[0]?.reason).toBe('source is paused');

  await s.close();
});

test('M6 drain invariants: no silent loss on failure, arrival-time join & sent_at, live ordering & serialization, backlog burst', async () => {
  const s = await db.open();
  let failOnceId: string | null = 'bus-fail';
  const flakyChat = {
    ...chatConnector,
    async parse(src: any, d: any, io: any) {
      if (failOnceId && d.messageId === failOnceId) {
        failOnceId = null;
        throw new Error('transient ingest boom');
      }
      return chatConnector.parse(src, d, io);
    },
  };
  const cs = new Connectors(s, [flakyChat]);
  await cs.ensureSource('chat', 'chat', 'owner', { agent: '#telegram/o@t', channel: '-100' }, { enabled: false, external_models: true });
  const tg = (id: number, text: string, busId: string) => ({
    body: JSON.stringify({ chat: '-100', user_name: 'alice', message_id: id, text }),
    from: '#telegram/o@t', topic: 'telegram', tag: '-100', messageId: busId,
  });

  // 1. Silent loss check: failing row stays in held_deliveries, rows behind it still drain, next pass retries & succeeds
  await cs.deliver('chat', tg(1, 'msg one', 'bus-ok-1'), OPTS);
  await cs.deliver('chat', tg(2, 'msg two flaky', 'bus-fail'), OPTS);
  await cs.deliver('chat', tg(3, 'msg three', 'bus-ok-3'), OPTS);
  await s.sources.update('chat', { enabled: true });

  const pass1 = await cs.drainHeld('chat', OPTS);
  expect(pass1).toEqual({ drained: 2, failed: 1, remaining: 1 });
  const stillHeld = await s.sources.listHeld('chat', 10);
  expect(stillHeld.map(r => r.message_id)).toEqual(['bus-fail']);

  const pass2 = await cs.drainHeld('chat', OPTS);
  expect(pass2).toEqual({ drained: 1, failed: 0, remaining: 0 });
  expect(await s.sources.heldCount('chat')).toBe(0);

  // 2. Arrival-time join & preserved sent_at for Telegram (no own ts)
  await s.sources.update('chat', { enabled: false });
  await cs.deliver('chat', tg(10, 'morning part 1', 'bus-t1'), OPTS);
  await cs.deliver('chat', tg(11, 'morning part 2', 'bus-t2'), OPTS);
  await cs.deliver('chat', tg(12, 'afternoon separate', 'bus-t3'), OPTS);
  const t1 = '2026-05-01T10:00:00.000Z';
  const t2 = '2026-05-01T10:02:00.000Z';
  const t3 = '2026-05-01T14:00:00.000Z';
  await s.db.query(`update held_deliveries set received_at=$2 where message_id=$1`, ['bus-t1', t1]);
  await s.db.query(`update held_deliveries set received_at=$2 where message_id=$1`, ['bus-t2', t2]);
  await s.db.query(`update held_deliveries set received_at=$2 where message_id=$1`, ['bus-t3', t3]);
  await s.sources.update('chat', { enabled: true });
  await cs.drainHeld('chat', { ...OPTS, mergeMinutes: 5 });

  const joined = (await s.db.query<{ body: string; sent_at: Date | string | null }>(
    `select body, sent_at from items where source='chat' and source_key in ('telegram:-100:10','telegram:-100:11','telegram:-100:12') order by id asc`,
  )).rows;
  expect(joined).toHaveLength(2);
  expect(joined[0].body).toBe('morning part 1\nmorning part 2');
  expect(new Date(joined[0].sent_at!).toISOString()).toBe(t1);
  expect(joined[1].body).toBe('afternoon separate');
  expect(new Date(joined[1].sent_at!).toISOString()).toBe(t3);

  // 3. Ordering & races: live arrival while held rows exist queues behind them (never overtakes) and concurrent drains serialize
  await s.sources.update('chat', { enabled: false });
  await cs.deliver('chat', tg(20, 'held first', 'bus-o1'), OPTS);
  await cs.deliver('chat', tg(21, 'held second', 'bus-o2'), OPTS);
  await s.sources.update('chat', { enabled: true });
  // Live message arrives BEFORE drain finishes -> must queue behind o1 & o2 and trigger drain
  await cs.deliver('chat', tg(22, 'live third', 'bus-o3'), OPTS);
  const [dA, dB] = await Promise.all([cs.drainHeld('chat', OPTS), cs.drainHeld('chat', OPTS)]);
  expect(dA).toBe(dB); // same serialized promise when concurrent, or cleanly drained
  await cs.whenDrained('chat');
  const ordered = (await s.db.query<{ body: string }>(
    `select body from items where source='chat' and source_key in ('telegram:-100:20','telegram:-100:21','telegram:-100:22') order by id asc`,
  )).rows.map(r => r.body);
  expect(ordered).toEqual(['held first', 'held second', 'live third']);

  // 4. Backlog burst (>20 held messages on external_models=true source holds paid work behind an estimate)
  await cs.ensureSource('chatburst', 'chat', 'owner', { agent: '#telegram/o@t', channel: '-200' }, { enabled: false, external_models: true });
  for (let i = 1; i <= 25; i++) {
    await cs.deliver('chatburst', {
      body: JSON.stringify({ chat: '-200', user_name: `u${i}`, message_id: i, text: `burst message number ${i} with enough text` }),
      from: '#telegram/o@t', topic: 'telegram', tag: '-200', messageId: `burst-${i}`,
    }, OPTS);
  }
  await s.sources.update('chatburst', { enabled: true });
  const br = await cs.drainHeld('chatburst', OPTS);
  expect(br).toEqual({ drained: 25, failed: 0, remaining: 0 });
  const ests = (await s.sources.estimates('waiting')).filter(e => e.source === 'chatburst');
  expect(ests.length).toBe(1);
  const heldJobs = (await s.db.query<{ n: number }>(`select count(*)::int n from jobs where estimate_id=$1 and state='held'`, [ests[0].id])).rows[0].n;
  expect(heldJobs).toBeGreaterThan(0);

  await s.close();
});

test('M6 round-2 fixes: no stranded message at drain exit, poison row set aside after max attempts, wake on live drain, stopDrains on close, live join advances last_at', async () => {
  const s = await db.open();
  let poisonIds = new Set<string>(['bus-poison']);
  let parseCalls = 0;
  let onFirstRowStarted: (() => void) | null = null;
  let releaseFirstRow: (() => void) | null = null;
  const controlledChat = {
    ...chatConnector,
    async parse(src: any, d: any, io: any) {
      parseCalls++;
      if (poisonIds.has(d.messageId)) throw new Error('permanent poison failure');
      if (d.messageId === 'bus-slow-1' && onFirstRowStarted) {
        onFirstRowStarted();
        onFirstRowStarted = null;
        await new Promise<void>(r => { releaseFirstRow = r; });
      }
      return chatConnector.parse(src, d, io);
    },
  };
  const cs = new Connectors(s, [controlledChat]);
  await cs.ensureSource('chat', 'chat', 'owner', { agent: '#telegram/o@t', channel: '-300' }, { enabled: false });
  const tg = (id: number, text: string, busId: string) => ({
    body: JSON.stringify({ chat: '-300', user_name: 'alice', message_id: id, text }),
    from: '#telegram/o@t', topic: 'telegram', tag: '-300', messageId: busId,
  });

  // 1. Poison row: fails 3 times -> marked stuck, no longer blocks live messages or retries itself;
  //    retryStuckHeld (resume/restart) gives it 1 more try
  await cs.deliver('chat', tg(1, 'poison msg', 'bus-poison'), OPTS);
  await s.sources.update('chat', { enabled: true });
  for (let i = 0; i < 3; i++) await cs.drainHeld('chat', OPTS);
  const stuckMap = await s.sources.heldStuckCounts();
  expect(stuckMap.get('chat')).toBe(1);

  // Live message now delivers directly without queueing behind or retrying the stuck row!
  const callsBeforeLive = parseCalls;
  const liveRes = await cs.deliver('chat', tg(2, 'live after poison', 'bus-live-after-poison'), OPTS);
  expect(liveRes).toHaveLength(1);
  expect(liveRes[0].status).toBe('stored');
  expect(parseCalls).toBe(callsBeforeLive + 1); // only the live msg was parsed, NOT the stuck poison row

  // Resume / restart retries stuck row once more: if cured, it drains; if still broken, goes right back to stuck
  await s.sources.retryStuckHeld('chat');
  await cs.drainHeld('chat', OPTS);
  expect((await s.sources.heldStuckCounts()).get('chat')).toBe(1); // still broken -> stuck after 1 more try
  poisonIds.clear();
  await s.sources.retryStuckHeld('chat');
  const cured = await cs.drainHeld('chat', OPTS);
  expect(cured).toEqual({ drained: 1, failed: 0, remaining: 0 });
  expect((await s.sources.heldStuckCounts()).get('chat')).toBeUndefined();

  // 2. Stranded message window + wake on live delivery through drain:
  //    Hook heldCount so a live message arrives right after listHeld returns empty, before drain exits.
  await s.sources.update('chat', { enabled: false });
  await cs.deliver('chat', tg(10, 'before window', 'bus-w1'), OPTS);
  await s.sources.update('chat', { enabled: true });
  let woke = 0;
  let injected = false;
  const origHeldCount = s.sources.heldCount.bind(s.sources);
  s.sources.heldCount = async (src: string) => {
    const n = await origHeldCount(src);
    if (!injected && src === 'chat' && n === 0) {
      injected = true;
      // Simulate a live message held right in the exit window while drain is still in the map
      await s.sources.holdDelivery('chat', tg(11, 'arrived in exit window', 'bus-w2'));
      void cs.startDrain('chat', { ...OPTS, wake: () => { woke++; } });
    }
    return n;
  };
  await cs.drainHeld('chat', { ...OPTS, wake: () => { woke++; } });
  s.sources.heldCount = origHeldCount;
  expect(await s.sources.heldCount('chat')).toBe(0); // bus-w2 was NOT stranded!
  const w2 = (await s.db.query<{ body: string }>(`select body from items where source='chat' and source_key='telegram:-300:11'`)).rows;
  expect(w2.map(r => r.body)).toEqual(['arrived in exit window']);
  expect(woke).toBeGreaterThan(0);

  // 3. Live Telegram message joining a drained item advances last_at so a follow-up still joins
  await s.sources.update('chat', { enabled: false });
  await cs.deliver('chat', tg(20, 'drained base', 'bus-j1'), OPTS);
  const fourMinAgo = new Date(Date.now() - 4 * 60 * 1000).toISOString();
  await s.db.query(`update held_deliveries set received_at=$2 where message_id=$1`, ['bus-j1', fourMinAgo]);
  await s.sources.update('chat', { enabled: true });
  await cs.drainHeld('chat', { ...OPTS, mergeMinutes: 5 });
  // Live Telegram msg (no own timestamp) joins drained base (which is 4 min old) -> must advance last_at to now()
  const [j2] = await cs.deliver('chat', tg(21, 'live join 1', 'bus-j2'), { ...OPTS, mergeMinutes: 5 });
  expect(j2.status).toBe('updated');
  const joinedRow = (await s.db.query<{ last_at: string | null }>(`select extra->'chat'->>'last_at' last_at from items where id=$1`, [j2.id])).rows[0];
  expect(joinedRow.last_at).not.toBeNull();
  expect(new Date(joinedRow.last_at!).getTime()).toBeGreaterThan(new Date(fourMinAgo).getTime() + 60_000);

  // 4. stopDrains stops after the current in-flight row instead of draining all remaining rows
  await s.sources.update('chat', { enabled: false });
  await cs.deliver('chat', tg(30, 'slow row 1', 'bus-slow-1'), OPTS);
  await cs.deliver('chat', tg(31, 'row 2 should stay held', 'bus-slow-2'), OPTS);
  await cs.deliver('chat', tg(32, 'row 3 should stay held', 'bus-slow-3'), OPTS);
  await s.sources.update('chat', { enabled: true });
  const started = new Promise<void>(r => { onFirstRowStarted = r; });
  const drainP = cs.drainHeld('chat', OPTS);
  await started;
  const stopP = cs.stopDrains();
  releaseFirstRow!();
  await Promise.all([drainP, stopP]);
  expect(await s.sources.heldCount('chat')).toBe(2); // stopped after row 1; rows 2 & 3 stay held for next start

  await s.close();
});

test('M6 pause-then-resume during drain exit window still stores all rows', async () => {
  const s = await db.open();
  const cs = new Connectors(s, [chatConnector]);
  await cs.ensureSource('chat', 'chat', 'owner', { agent: '#telegram/o@t', channel: '-400' }, { enabled: false });
  const tg = (id: number, text: string, busId: string) => ({
    body: JSON.stringify({ chat: '-400', user_name: 'alice', message_id: id, text }),
    from: '#telegram/o@t', topic: 'telegram', tag: '-400', messageId: busId,
  });

  await cs.deliver('chat', tg(1, 'row one', 'bus-pr-1'), OPTS);
  await cs.deliver('chat', tg(2, 'row two', 'bus-pr-2'), OPTS);
  await s.sources.update('chat', { enabled: true });

  // Pause right after row 1 is deleted, then resume inside the paused-exit `heldCount` window
  // while the drain is still in `this.drains`.
  let pausedOnce = false;
  let resumedInWindow = false;
  const origDelete = s.sources.deleteHeld.bind(s.sources);
  s.sources.deleteHeld = async (id: number) => {
    await origDelete(id);
    if (!pausedOnce) {
      pausedOnce = true;
      await s.sources.update('chat', { enabled: false });
    }
  };
  const origHeldCount = s.sources.heldCount.bind(s.sources);
  s.sources.heldCount = async (src: string) => {
    const n = await origHeldCount(src);
    if (pausedOnce && !resumedInWindow && src === 'chat' && n > 0) {
      resumedInWindow = true;
      await s.sources.update('chat', { enabled: true });
      void cs.startDrain('chat', OPTS);
    }
    return n;
  };

  await cs.drainHeld('chat', OPTS);
  s.sources.deleteHeld = origDelete;
  s.sources.heldCount = origHeldCount;

  expect(resumedInWindow).toBe(true);
  expect(await s.sources.heldCount('chat')).toBe(0);
  const bodies = (await s.db.query<{ body: string }>(`select body from items where source='chat' order by id asc`)).rows.map(r => r.body);
  expect(bodies).toEqual(['row one', 'row two']);

  await s.close();
});
