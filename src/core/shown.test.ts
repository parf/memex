// M36 quotes: the owner selects on the formatted page; the quote counts against the text the web shows.
import { test, expect, afterAll } from 'bun:test';
import { shows, plainOfMarkdown } from './shown';
import { sharedStore } from '../test/db';
import { Budget } from '../models/budget';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { ingest } from '../ingest/ingest';
import type { Principal } from './model';

const BODY = [
  'Agents need **durable memory** that [survives restarts](https://example.org/secret-path) and `stays small`.',
  '',
  '- first point',
  '- second *point*',
  '',
  '# Heading _here_',
  '',
  '> quoted ~~old~~ words',
  '',
  '| col a | col b |',
  '| --- | --- |',
  '| cell one | cell two |',
  '',
  'escaped \\*star\\* and &amp; entity &#169; <b>raw</b>',
  '',
  '```',
  'code block line',
  '```',
].join('\n');
const page = { kind: 'page', title: 'A page', body: BODY };

test('a selection on the formatted page counts: each mark, over two paragraphs, over list items', () => {
  for (const q of [
    'Agents need durable memory',                   // emphasis
    'memory that survives restarts and',            // a link: its text
    'stays small.',                                 // code
    'first point second point',                     // list items
    'first point\nsecond point',
    'small.\n\nfirst point',                        // over two blocks
    'Heading here',                                 // heading with emphasis
    'quoted old words',                             // quote with strike
    'col a col b cell one cell two',                // table
    'escaped *star* and & entity ©',                // escapes and entities
    '<b>raw</b>',                                   // HTML is shown as text
    'code block line',
    'AGENTS  need durable\tmemory',                 // case and whitespace aside
    'Agents need **durable memory**',               // copied from the Markdown
  ]) expect([q, shows(page, q)]).toEqual([q, true]);
});

test('text only in a link\'s address, or not there at all, does not count; a kind shown as stored keeps its marks', () => {
  for (const q of ['secret-path', 'https://example.org/secret-path', 'example.org', 'durable memory forever', '**durable'])
    expect([q, shows(page, q)]).toEqual([q, false]);
  const mail = { kind: 'mail', title: 'M', body: 'see **this** [x](https://h.example/y)' };
  expect(shows(mail, 'see **this**')).toBe(true);
  expect(shows(mail, 'h.example/y')).toBe(true);                  // a mail is shown as stored: the address is there
  expect(plainOfMarkdown('a [b](https://c.example/d) e')).not.toContain('c.example');
});

test('cheap enough: 50 documents of about 20 KB each are checked at once', () => {
  const big = { kind: 'page', title: 't', body: Array.from({ length: 200 }, (_, i) => `Paragraph ${i} with **bold**, a [link](https://x.example/${i}) and \`code\`.`).join('\n\n').repeat(2) };
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) expect(shows(big, 'with bold, a link and code. Paragraph')).toBe(true);
  expect(performance.now() - t0).toBeLessThan(1500);
});

const db = sharedStore();
afterAll(() => db.close());
const owner: Principal = { name: 'owner', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };

test('through the API: a quote selected on the page is saved as selected and read back as it is; a real change of the text gives quote_changed', async () => {
  const store = await db.open();
  const connectors = new Connectors(store, [noteConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  const api = new Api({ store, owner: 'owner', access: new Access(store, 'owner'), connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1 << 20 });
  const call = async (op: string, a: Record<string, unknown>) => { const r: any = await api.call(owner, op, a); if (!r.ok) throw new Error(r.message); return r.data; };
  const id = (await ingest(store, { kind: 'note', source: 'note', sourceKey: 'md', title: 'Notes', text: BODY, original: new TextEncoder().encode('x') },
    { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true }, { maxOriginalBytes: 1e6 })).id!;
  const quote = 'Agents need durable memory that survives restarts and';
  const r = await call('idea', { action: 'create', name: 'durable memory', item: id, quote });
  const g = await call('idea', { action: 'get', id: r.idea.id });
  expect(g.documents[0]).toMatchObject({ item: id, quote });
  expect(g.documents[0].quote_changed).toBeUndefined();
  // formatting changed only: still shown
  await store.db.query(`update items set body = replace(body, '**durable memory**', '_durable memory_') where id=$1`, [id]);
  expect((await call('idea', { action: 'get', id: r.idea.id })).documents[0].quote).toBe(quote);
  // the words changed: quote_changed
  await store.db.query(`update items set body = replace(body, 'survives restarts', 'is rebuilt') where id=$1`, [id]);
  expect((await call('idea', { action: 'get', id: r.idea.id })).documents[0]).toMatchObject({ quote: null, quote_changed: true });
  // a quote only in a link's address is refused
  const r2: any = await api.call(owner, 'idea', { action: 'add-item', id: r.idea.id, item: id, quote: 'secret-path' });
  expect(r2).toMatchObject({ ok: false, error: 'bad-request' });
});
