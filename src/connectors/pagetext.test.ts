// fetch-text (2026-12-10, item 317): a fetched page keeps its headings, lists and line breaks from fetch to
// store. HTML through a real parser; a fetch agent's Markdown cleaned (escapes, tag fragments, lost line
// breaks); the repair op counts the pages stored broken and fetches them again.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore, until } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from './contract';
import { noteConnector } from './note';
import { linkConnector, fetchStep, refetchStep } from './link';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import { adminPrincipal, type SourcePolicy } from '../core/model';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { htmlToMarkdown, cleanMarkdown, pageText, resplit, markdownInHtml, REPAIR_MARK } from './pagetext';
import { cliRequest } from '../cli/cli';

const db = sharedStore();
afterAll(db.close);
const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);

const HTML = `<!doctype html><html><head><title>Stalwart &amp; co</title><style>.x{}</style><script>evil()</script></head><body>
<nav><a href="/">Home</a></nav><header>Top bar</header>
<h2>Features</h2>
<p><strong>Stalwart</strong> is an   open-source
mail server &mdash; written in Rust. Use *stars* and \\*escapes\\* as text.</p>
<ul><li>JMAP:<ul><li><a href="https://jmap.io/spec-mail.html">JMAP for Mail</a></li><li>JMAP for Sieve</li></ul></li><li>IMAP4</li></ul>
<ol><li>first</li><li>second</li></ol>
<pre>let a = 1;
  let b = 2;</pre>
<p>a &lt; b and c &gt; d &#169; &#x2014;<br>next line</p><footer>© footer</footer><img src="x.png">
</body></html>`;

// item 317 as stored: the agent's Markdown with its line breaks lost, tag fragments and escapes
const LINE_317 = '</a </p> ## Features \\*\\*Stalwart\\*\\* is an open-source mail and collaboration server with JMAP, IMAP4, POP3 and SMTP support and a wide range of modern features. It is written in Rust and designed to be secure, fast, robust and scalable. - JMAP: \\* [JMAP for Mail](https://jmap.io/spec-mail.html) \\* [JMAP for Sieve Scripts](https://jmap.io/x) \\* [WebSocket](https://jmap.io/y) - IMAP4: \\* IMAP4rev2 \\* ACL \\* Quota - POP3: \\* STLS ## Security All of it, in Rust.';

test('HTML: headings, nested lists, numbered lists, code, links and line breaks survive; scripts, styles and page furniture do not', async () => {
  const r = await htmlToMarkdown(HTML);
  expect(r.title).toBe('Stalwart & co');
  expect(r.text).toBe([
    '## Features',
    '',
    'Stalwart is an open-source mail server — written in Rust. Use *stars* and \\*escapes\\* as text.',
    '',
    '- JMAP:',
    '  - [JMAP for Mail](https://jmap.io/spec-mail.html)',
    '  - JMAP for Sieve',
    '- IMAP4',
    '',
    '1. first',
    '2. second',
    '',
    '```',
    'let a = 1;',
    '  let b = 2;',
    '```',
    '',
    'a < b and c > d © —',
    'next line',
  ].join('\n'));
  for (const bad of ['evil', 'Top bar', 'footer', 'Home', '.x{}']) expect(r.text).not.toContain(bad);
  expect((await htmlToMarkdown('Just text, no tags.')).text).toBe('Just text, no tags.');
});

test('Markdown from a fetch agent: escapes and tag fragments go, line breaks come back where the structure is clear (item 317)', () => {
  const md = cleanMarkdown(LINE_317);
  expect(md).toBe([
    '## Features **Stalwart** is an open-source mail and collaboration server with JMAP, IMAP4, POP3 and SMTP support and a wide range of modern features. It is written in Rust and designed to be secure, fast, robust and scalable.',
    '- JMAP:',
    '  * [JMAP for Mail](https://jmap.io/spec-mail.html)',
    '  * [JMAP for Sieve Scripts](https://jmap.io/x)',
    '  * [WebSocket](https://jmap.io/y)',
    '- IMAP4:',
    '  * IMAP4rev2',
    '  * ACL',
    '  * Quota',
    '- POP3:',
    '  * STLS',
    '',
    '## Security All of it, in Rust.',
  ].join('\n'));
  // Markdown that kept its line breaks keeps them; code fences are left as they are; prose with < > stays
  const kept = '# Title\n\nA paragraph with a < b and c > d.\n\n- one\n- two\n\n\n\n```\n\\*raw\\*   spaces\n```';
  expect(cleanMarkdown(kept)).toBe('# Title\n\nA paragraph with a < b and c > d.\n\n- one\n- two\n\n```\n\\*raw\\*   spaces\n```');
  // a short line, or one dash in a sentence, is not split
  expect(resplit('fast - and safe')).toBe('fast - and safe');
  const prose = 'A long sentence - with one dash in it, '.padEnd(400, 'x');
  expect(resplit(prose)).toBe(prose);
});

test('the link fetch stores the page converted: headings and lists intact, the raw page kept as the original', async () => {
  const s = await db.open();
  const cs = new Connectors(s, [noteConnector, linkConnector]);
  await cs.ensureSource('link', 'link', 'owner');
  const [l] = await cs.deliver('link', { body: JSON.stringify({ url: 'https://example.org/stalwart', surface: 'cli', by: 'admin' }), from: 'cli', messageId: 'p' }, { maxOriginalBytes: 1e6 });
  const sent: { topic: string }[] = [];
  const t: JobTransport = { async send(_to, topic) { sent.push({ topic }); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 2, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 })]);
  await w.tick(); await until(() => sent.length >= 1);
  await w.onResult(jobIdOf(sent[0].topic)!, JSON.stringify({ ok: true, result: { page: { url: 'https://example.org/stalwart', final_url: 'https://example.org/stalwart', status: 200, title: '', text: HTML, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/html' } }, usage: [] }));
  const it = await s.items.get(admin, l.id!);
  expect(it!.body).toStartWith('## Features\n\nStalwart is an open-source mail server');
  expect(it!.body).toContain('- JMAP:\n  - [JMAP for Mail](https://jmap.io/spec-mail.html)\n  - JMAP for Sieve\n- IMAP4');
  expect(it!.title).toBe('Stalwart & co');
  const orig = await s.db.query<{ bytes: Uint8Array }>(`select bytes from originals where item_id=$1 order by id desc limit 1`, [l.id]);
  expect(new TextDecoder().decode(orig.rows[0].bytes)).toBe(HTML);
  // the Markdown path: a tinyfish-like answer is cleaned the same way in the core
  expect((await pageText(LINE_317, 'text/markdown')).text).toContain('- JMAP:\n  * [JMAP for Mail]');
});

test('pages repair: counts the broken pages (free), go fetches them again; new text replaces the old and is summarized again', async () => {
  const s = await db.open();
  const cs = new Connectors(s, [noteConnector]);
  await cs.ensureSource('note', 'note', 'owner');
  const pol: SourcePolicy = { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false };
  const page = async (key: string, text: string, o: { archived?: boolean; url?: string | null } = {}) => {
    const id = (await ingest(s, { kind: 'page', source: 'research', sourceKey: key, title: key, text, url: o.url === undefined ? key : o.url ?? undefined, original: enc(text) }, pol, { maxOriginalBytes: 1e6 })).id!;
    await s.db.query(`update items set route='content' where id=$1`, [id]);
    if (o.archived) await s.db.query(`update items set archived_at=now() where id=$1`, [id]);
    await s.db.query(`delete from jobs where item_id=$1`, [id]);
    return id;
  };
  const broken = await page('https://get.example.org/', LINE_317);
  const frag = await page('https://b.example.org/', 'Intro </a <p> text\nmore');
  const oneLine = await page('https://c.example.org/', 'word '.repeat(400));
  const fine = await page('https://d.example.org/', '# Fine\n\n- a\n- b\n\nA sentence with a * star and a_b.');
  await page('https://e.example.org/', LINE_317 + ' (archived copy)', { archived: true });
  await page('note-without-address', LINE_317 + ' (no address)', { url: null });
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: cs, budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20 });
  const count: any = await api.call(admin, 'repairpages', {});
  expect(count).toMatchObject({ ok: true, data: { items: 3, by_source: { research: 3 }, ids: [broken, frag, oneLine], cost_label: 'up to 0.0090 USD' } });
  expect((await s.jobs.ofItem(broken)).length).toBe(0);                                  // counting queues nothing
  const go: any = await api.call(admin, 'repairpages', { go: true });
  expect(go.data.queued_now).toBe(3);
  expect((await s.jobs.ofItem(fine)).length).toBe(0);
  expect(((await api.call(admin, 'repairpages', {})) as any).data.queued).toBe(3);      // a second go does not queue twice
  // the re-fetch: the whole page (no conditional request), stored through the converter; enrich queued
  const sent: { topic: string; body: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 1, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [refetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 })]);
  await s.db.query(`update jobs set run_after = now() + interval '1 day' where item_id <> $1`, [broken]);
  await w.tick(); await until(() => sent.length >= 1);
  expect(sent[0].body).toMatchObject({ step: 'refetch', payload: { url: 'https://get.example.org/' } });
  await w.onResult(jobIdOf(sent[0].topic)!, JSON.stringify({ ok: true, result: { page: { url: 'https://get.example.org/', final_url: 'https://get.example.org/', status: 200, title: 'S', text: HTML, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/html' } }, usage: [] }));
  const it = await s.items.internal(broken);
  expect(it!.body).toStartWith('## Features\n\nStalwart is');
  expect(it!.kind).toBe('page');
  expect((await s.jobs.ofItem(broken)).map(j => `${j.step}:${j.state}`).sort()).toEqual(['enrich:ready', 'free:ready', 'refetch:done']);
  expect(((await api.call(admin, 'repairpages', {})) as any).data.items).toBe(2);
  // admin only; the CLI
  expect(await api.call({ ...admin, role: 'client' } as any, 'repairpages', {})).toMatchObject({ ok: false, error: 'denied' });
  expect(cliRequest(['pages', 'repair']).cmd).toEqual({ op: 'repairpages', args: {} });
  expect(cliRequest(['pages', 'repair', 'go']).cmd).toEqual({ op: 'repairpages', args: { go: true } });
});

test('cleanMarkdown is linear: 5,000 unclosed fences in 200k characters; an unclosed fence runs to the end; ~~~ fences too', () => {
  const hostile = ('```\nx \\* y\n').repeat(5000).padEnd(200_000, 'z');
  const t0 = performance.now();
  cleanMarkdown(hostile);
  expect(performance.now() - t0).toBeLessThan(200);
  // the old split regex was quadratic here: ^\s* runs over every following blank line before an unclosed fence
  const blanks = '\n'.repeat(60_000) + '```x\n' + 'z'.repeat(1000);
  const t1 = performance.now();
  cleanMarkdown(blanks);
  expect(performance.now() - t1).toBeLessThan(200);
  expect(cleanMarkdown('a \\*b\\*\n```\n\\*kept\\*')).toBe('a *b*\n```\n\\*kept\\*');
  expect(cleanMarkdown('~~~\n\\*kept\\*\n~~~\nafter \\*x\\*')).toBe('~~~\n\\*kept\\*\n~~~\nafter *x*');
});

// a README served as text/html (no <html>/<head>/<body>): Markdown with a few inline HTML blocks (hand-made)
const README = `<p align="center">
  <a href="https://example.org/"><img src="logo.svg" alt="Widget" width="200" /></a>
</p>
<h3 align="center">Secure &amp; fast mail &nbsp;server</h3>
<p align="center"><a href="https://chat.example.org/"><img src="chat.svg" alt="Chat" /></a>
</p>

## Features

**Widget** is an open-source mail &amp; collaboration server.

Key features:

- **Email** server with JMAP.
- JMAP:
  - [JMAP for Mail](https://example.org/jmap)
  - Sieve
- **Files** with WebDAV.

1. first
2. second

\`\`\`
code   kept  &amp; as is
\`\`\`
`;

test('a README served as text/html keeps its Markdown: line breaks, lists, code; inline HTML becomes links and alt text; a real page keeps the HTML path', async () => {
  expect(markdownInHtml(README)).toBe(true);
  const r = await pageText(README, 'text/html; charset=utf-8');
  expect(r.content_type).toBe('text/markdown');
  expect(r.text).toBe([
    '[Widget](https://example.org/)',
    '',
    'Secure & fast mail server',
    '[Chat](https://chat.example.org/)',
    '',
    '## Features',
    '',
    '**Widget** is an open-source mail & collaboration server.',
    '',
    'Key features:',
    '',
    '- **Email** server with JMAP.',
    '- JMAP:',
    '  - [JMAP for Mail](https://example.org/jmap)',
    '  - Sieve',
    '- **Files** with WebDAV.',
    '',
    '1. first',
    '2. second',
    '',
    '```',
    'code   kept  &amp; as is',
    '```',
  ].join('\n'));
  // a real page (document tags) with Markdown-looking lines inside keeps the HTML path: whitespace is HTML's
  const real = '<!doctype html><html><body><p>- one\n- two\n## not a heading</p></body></html>';
  expect(markdownInHtml(real)).toBe(false);
  expect((await pageText(real, 'text/html')).text).toBe('- one - two ## not a heading');
  // plain HTML without document tags and without Markdown structure: the HTML path too
  expect(markdownInHtml('<p>Hello</p>\n<p>World</p>')).toBe(false);
  expect((await pageText('<p>Hello</p>\n<p>World</p>', 'text/html')).text).toBe('Hello\n\nWorld');
});

test('pages repair, round 2: a page an older repair marked (flattened README) is counted again once, through the refetch step end to end', async () => {
  const s = await db.open();
  const cs = new Connectors(s, [noteConnector]);
  await cs.ensureSource('note', 'note', 'owner');
  const pol: SourcePolicy = { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false };
  // as stored by the first repair: block breaks kept, the README text flattened into one paragraph
  const flat = 'widget\n\nSecure & fast\n\n</a </p>\n\n## Features **Widget** is an open-source mail server. Key features: - **Email** server - JMAP: - [JMAP for Mail](https://example.org/jmap)';
  const id = (await ingest(s, { kind: 'page', source: 'research', sourceKey: 'https://get.example.org/', title: 'w', text: flat, url: 'https://get.example.org/',
    original: enc(README), originalMeta: { repaired: 'fetch-text', content_type: 'text/html; charset=utf-8' } }, pol, { maxOriginalBytes: 1e6 })).id!;
  await s.db.query(`update items set route='content' where id=$1`, [id]);
  await s.db.query(`delete from jobs where item_id=$1`, [id]);
  const api = new Api({ store: s, owner: 'owner', access: new Access(s, 'owner'), connectors: cs, budget: new Budget(s, () => 1), maxOriginalBytes: 1 << 20 });
  expect(((await api.call(admin, 'repairpages', {})) as any).data).toMatchObject({ items: 1, ids: [id] });
  await api.call(admin, 'repairpages', { go: true });
  const sent: { topic: string; body: any }[] = [];
  const t: JobTransport = { async send(_to, topic, body) { sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), t, { concurrency: 1, maxAttempts: 2, baseDelaySec: 0, log: () => {} }, [refetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 })]);
  await w.tick(); await until(() => sent.length >= 1);
  // #fetch's raw answer: the README as text/html
  await w.onResult(jobIdOf(sent[0].topic)!, JSON.stringify({ ok: true, result: { page: { url: 'https://get.example.org/', final_url: 'https://get.example.org/', status: 200, title: '', text: README, fetched_at: 'now', etag: null, last_modified: null, content_type: 'text/html; charset=utf-8' } }, usage: [] }));
  const it = await s.items.internal(id);
  expect(it!.body).toContain('\n\n## Features\n\n**Widget** is an open-source mail & collaboration server.\n\nKey features:\n\n- **Email** server with JMAP.\n- JMAP:\n  - [JMAP for Mail](https://example.org/jmap)');
  const marks = (await s.db.query<{ m: string }>(`select meta->>'repaired' m from originals where item_id=$1 order by id`, [id])).rows.map(r => r.m);
  expect(marks).toEqual(['fetch-text', REPAIR_MARK]);
  expect(((await api.call(admin, 'repairpages', {})) as any).data.items).toBe(0);              // no third round
});
