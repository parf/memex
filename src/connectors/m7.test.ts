// M7 acceptance audit: the wiki folder stays in step (TODO.md#M7, Connectors.md folder row). Through the
// core's folder.in door as FileScan calls it, so every answer is what FileScan would see. Delete
// handling (a removed file archives its item, re-creates, identical files) is folder-delete.test.ts's.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { FOLDER_OK } from './folder';
import { enrichSteps } from '../enrichment/enrichers';
import { adminPrincipal } from '../core/model';

const admin = adminPrincipal('owner');
const CANARY = 'sk-' + 'canaryCANARY0123456789abcdefXYZ';

async function setup(bigfiles: Record<string, Uint8Array | Error> = {}) {
  const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
  const bus: CoreBus = {
    send: async () => 'x', call: async () => { throw new Error('no bus'); },
    bigfileGet: async (_record, name) => { const b = bigfiles[name]; if (!b || b instanceof Error) throw b ?? new Error('no such key'); return b; },
  };
  const core = await Core.open(S, bus, () => {}, await db.open());
  await core.connectors.ensureSource('wiki', 'folder', 'owner', { filescan_agent: '#filescan/memex@t', root: 'wiki', excludes: ['raw/', 'log.md'] });
  let n = 0;
  const send = (o: Record<string, unknown>) => core.inbox('folder', { from: '#filescan/memex@t', body: JSON.stringify(o), topic: 'filescan', tag: 'change', message_id: 'f' + ++n });
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await core.store.db.query<T>(sql, p)).rows;
  const live = async () => (await q<{ source_key: string }>(`select source_key from items where source='wiki' and archived_at is null order by source_key`)).map(r => r.source_key);
  const search = async (w: string) => (await core.store.items.searchText(admin, w)).map(i => i.source_key);
  return { core, send, q, live, search };
}

const WIKI: Record<string, string> = {
  'index.md': '# Wiki Index\nStart at [[tea-notes]] and [[Brewing|how to brew]].',
  'topics/tea-notes.md': '---\ntitle: Tea Notes\ntags: tea, green\n---\nOolong wordaaa lives here.',
  'topics/Brewing.md': '# Brewing\nWater at eighty degrees, wordbbb.',
  'people/ann.md': 'Ann likes wordccc.',
};
const created = (path: string, text: string, extra: Record<string, unknown> = {}) => ({ change: 'created', path, size: text.length, mtime_ns: '1764633600000000000', sha256: 'h:' + text, text, ...extra });

test('connecting the wiki: one item per Markdown file, none from secrets or the exclude list even when FileScan sends them; each found by full text', async () => {
  const { core, send, live, search, q } = await setup();
  for (const [p, t] of Object.entries(WIKI)) expect(await send(created(p, t))).toBe(FOLDER_OK);
  // FileScan let these through: memex's own exclude list still refuses them, and says ok so they are not resent
  for (const [p, t] of [['secrets/api.md', CANARY], ['.env', `KEY=${CANARY}`], ['notes/id_rsa', CANARY], ['raw/source.md', CANARY], ['log.md', CANARY], ['sub/.git/config', CANARY]]) {
    expect(await send(created(p, t))).toBe(FOLDER_OK);
  }
  expect(await live()).toEqual(['wiki/index.md', 'wiki/people/ann.md', 'wiki/topics/Brewing.md', 'wiki/topics/tea-notes.md']);
  expect(JSON.stringify(await q(`select * from items`))).not.toContain('canaryCANARY');
  expect(JSON.stringify(await q(`select encode(bytes,'escape') b from originals`))).not.toContain('canaryCANARY');
  expect(await search('wordaaa')).toEqual(['wiki/topics/tea-notes.md']);
  expect(await search('wordbbb')).toEqual(['wiki/topics/Brewing.md']);
  expect(await search('wordccc')).toEqual(['wiki/people/ann.md']);
  expect(await search('index')).toContain('wiki/index.md');
  const byKey = Object.fromEntries((await core.store.items.list(admin)).map(i => [i.source_key, i]));
  expect(byKey['wiki/topics/tea-notes.md']).toMatchObject({ title: 'Tea Notes', kind: 'file', visibility: 'private', owner: 'owner' });
  expect(byKey['wiki/topics/tea-notes.md'].body).not.toContain('title: Tea Notes');            // front matter is data, not body
  expect((byKey['wiki/topics/tea-notes.md'].extra as any).front_matter).toEqual({ title: 'Tea Notes', tags: 'tea, green' });
  expect(byKey['wiki/index.md'].title).toBe('Wiki Index');                                       // first heading
  expect(byKey['wiki/people/ann.md'].title).toBe('ann');                                         // file name
  await core.close();
});

test('connecting again changes nothing: a full replay is confirmed and leaves items, originals and jobs as they were', async () => {
  const { core, send, q } = await setup();
  for (const [p, t] of Object.entries(WIKI)) await send(created(p, t));
  const snap = async () => ({
    items: await q(`select id, source_key, content_hash, updated_at::text, archived_at from items order by id`),
    originals: (await q<{ n: number }>(`select count(*)::int n from originals`))[0].n,
    jobs: (await q<{ n: number }>(`select count(*)::int n from jobs`))[0].n,
  });
  const before = await snap();
  for (const [p, t] of Object.entries(WIKI)) expect(await send(created(p, t))).toBe(FOLDER_OK);        // FileScan restart / sub add replay
  for (const [p, t] of Object.entries(WIKI)) expect(await send({ ...created(p, t), change: 'changed' })).toBe(FOLDER_OK);   // a resend after a lost ok
  expect(await snap()).toEqual(before);
  await core.close();
});

test('an edited file updates its item in place and adds an original; the old words leave the index', async () => {
  const { core, send, search, q } = await setup();
  await send(created('topics/tea-notes.md', WIKI['topics/tea-notes.md']));
  const [{ id }] = await q<{ id: number }>(`select id from items`);
  expect(await send({ change: 'changed', path: 'topics/tea-notes.md', text: '---\ntitle: Tea Notes 2\n---\nSencha wordddd now.' })).toBe(FOLDER_OK);
  expect(await search('wordddd')).toEqual(['wiki/topics/tea-notes.md']);
  expect(await search('wordaaa')).toEqual([]);
  expect(await q(`select id, title from items`)).toEqual([{ id, title: 'Tea Notes 2' }]);
  expect((await core.store.items.originals(admin, Number(id))).length).toBe(2);
  await core.close();
});

test('a rename into an excluded path leaves nothing live; a rename out of one creates the item', async () => {
  const { core, send, live } = await setup();
  await send(created('people/ann.md', WIKI['people/ann.md']));
  expect(await send({ change: 'renamed', path: 'secrets/ann.md', old_path: 'people/ann.md', text: 'moved to secrets' })).toBe(FOLDER_OK);
  expect(await live()).toEqual([]);
  expect(await send({ change: 'renamed', path: 'people/back.md', old_path: 'raw/ann.md', text: 'back again' })).toBe(FOLDER_OK);
  expect(await live()).toEqual(['wiki/people/back.md']);
  await core.close();
});

// A rename that keeps the text (the usual rename): fixed in ingest by removeKey/restoreRemoved (dev 0d942eb).
test('a rename that keeps the text moves the item\'s key and it stays found', async () => {
  const { core, send, live, search } = await setup();
  await send(created('people/ann.md', WIKI['people/ann.md']));
  expect(await send({ change: 'renamed', path: 'people/ann-smith.md', old_path: 'people/ann.md', text: WIKI['people/ann.md'] })).toBe(FOLDER_OK);
  expect(await live()).toEqual(['wiki/people/ann-smith.md']);
  expect(await search('wordccc')).toEqual(['wiki/people/ann-smith.md']);
  await core.close();
});

test('wikilinks: kept on the item and turned into related items by file name, alias and heading cut', async () => {
  const { core, send, q } = await setup();
  for (const [p, t] of Object.entries(WIKI)) await send(created(p, t));
  const id = async (k: string) => Number((await q<{ id: number }>(`select id from items where source_key=$1`, [k]))[0].id);
  const index = (await core.store.items.internal(await id('wiki/index.md')))!;
  expect((index.extra as any).wikilinks).toEqual(['tea-notes', 'Brewing']);
  const link = enrichSteps({ enrichExecutor: '#e', nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: 1e5, textModel: 't', embedModel: 'e' }).find(s => s.name === 'link')!;
  await link.run!({ store: core.store, item: index } as any);
  const rel = (await core.store.vectors.related(admin, index.id, 10)).map(r => [r.id, r.how]);
  expect(rel.sort()).toEqual([[await id('wiki/topics/Brewing.md'), 'link'], [await id('wiki/topics/tea-notes.md'), 'link']].sort());
  await core.close();
});

test('large files through FileScan\'s store: text is read, binary is noted, an expired one is stored as content unavailable', async () => {
  const big = '# Big Page\n' + 'wordeee '.repeat(6000);
  const { core, send, search, q } = await setup({ k1: new TextEncoder().encode(big), k2: new Uint8Array([0, 159, 146, 150, 0, 1]) });
  const ref = (name: string, expires = '2999-01-01T00:00:00Z') => ({ record: '#filescan/memex@t', name, size: 48000, sha256: 'h', expires });
  expect(await send({ change: 'created', path: 'big.md', size: 48000, bigfile: ref('k1') })).toBe(FOLDER_OK);
  expect(await send({ change: 'created', path: 'pic.png', size: 6, bigfile: ref('k2') })).toBe(FOLDER_OK);
  expect(await send({ change: 'created', path: 'old.md', size: 48000, bigfile: ref('k3', '2000-01-01T00:00:00Z') })).toBe(FOLDER_OK);
  expect(await search('wordeee')).toEqual(['wiki/big.md']);
  const rows = Object.fromEntries((await q<{ source_key: string; title: string; body: string }>(`select source_key, title, body from items`)).map(r => [r.source_key, r]));
  expect(rows['wiki/big.md'].title).toBe('Big Page');
  expect(rows['wiki/pic.png'].body).toContain('binary file: content not extracted');
  expect(rows['wiki/old.md'].body).toContain('content unavailable: expired in the FileScan store');
  await core.close();
});

test('a change is confirmed to FileScan only after its item is stored: a failed store or download answers no ok, the resend is stored and confirmed', async () => {
  const bigfiles: Record<string, Uint8Array | Error> = { k1: new Error('bigfile get: unreachable') };
  const { core, send, live } = await setup(bigfiles);
  const ref = { record: '#filescan/memex@t', name: 'k1', size: 48000, sha256: 'h', expires: '2999-01-01T00:00:00Z' };
  // the download fails: nothing stored, and FileScan is not told ok, so it calls again
  const a1 = await send({ change: 'created', path: 'big.md', size: 48000, bigfile: ref });
  expect(a1).not.toBe(FOLDER_OK);
  expect(a1).toMatch(/^error: not stored/);
  expect(await live()).toEqual([]);
  bigfiles.k1 = new TextEncoder().encode('# Big\nwordfff');
  expect(await send({ change: 'created', path: 'big.md', size: 48000, bigfile: ref })).toBe(FOLDER_OK);
  expect(await live()).toEqual(['wiki/big.md']);
  // the database stops between the call and the store (memex stopped): no ok; the resend after restart is stored once
  const real = core.store.items.store.bind(core.store.items);
  core.store.items.store = async () => { throw new Error('database closed'); };
  expect(await send(created('people/ann.md', WIKI['people/ann.md']))).toMatch(/^error: not stored/);
  core.store.items.store = real;
  expect(await send(created('people/ann.md', WIKI['people/ann.md']))).toBe(FOLDER_OK);
  expect(await send(created('people/ann.md', WIKI['people/ann.md']))).toBe(FOLDER_OK);   // FileScan's at-least-once resend
  expect(await live()).toEqual(['wiki/big.md', 'wiki/people/ann.md']);
  await core.close();
});

test('the canary check, folder part: a secret inside an allowed wiki page is masked in body and index, the item held, the original kept', async () => {
  const { core, send, search, q } = await setup();
  expect(await send(created('topics/keys.md', `# Keys\nThe key is ${CANARY} wordggg`))).toBe(FOLDER_OK);
  const [it] = await q<{ id: number; body: string; held: boolean }>(`select id, body, held from items where source_key='wiki/topics/keys.md'`);
  expect(it.held).toBe(true);
  expect(it.body).toContain('wordggg');
  expect(it.body).not.toContain('canaryCANARY');
  expect(await search('canaryCANARY0123456789abcdefXYZ')).toEqual([]);
  expect(JSON.stringify(await q(`select tsv::text from items`))).not.toContain('canarycanary');
  const orig = await q<{ b: string }>(`select encode(bytes,'escape') b from originals where item_id=$1`, [it.id]);
  expect(orig[0].b).toContain(CANARY);                                              // the original is unchanged
  // an error answer to FileScan never carries a secret either
  const real = core.store.items.store.bind(core.store.items);
  core.store.items.store = async () => { throw new Error(`failed near ${CANARY}`); };
  const a = await send(created('topics/other.md', 'x'));
  core.store.items.store = real;
  expect(a).toMatch(/^error: not stored/);
  expect(a).not.toContain('canaryCANARY');
  await core.close();
});

test('a paused folder source answers "error: source is paused", so FileScan keeps the change and delivers it after the resume', async () => {
  const { core, send, live } = await setup();
  await send(created('people/ann.md', WIKI['people/ann.md']));
  await core.store.sources.update('wiki', { enabled: false });
  expect(await send({ change: 'deleted', path: 'people/ann.md' })).toBe('error: source is paused');
  expect(await send(created('topics/new.md', 'new page'))).toBe('error: source is paused');
  expect(await live()).toEqual(['wiki/people/ann.md']);
  await core.store.sources.update('wiki', { enabled: true });
  expect(await send({ change: 'deleted', path: 'people/ann.md' })).toBe(FOLDER_OK);              // FileScan's resend
  expect(await send(created('topics/new.md', 'new page'))).toBe(FOLDER_OK);
  expect(await live()).toEqual(['wiki/topics/new.md']);
  await core.close();
});

test('M22 & M18: ten changes to one wiki file coalesce into one enrichment job; two mutually linked wiki pages show each other in related', async () => {
  const { core, send } = await setup();
  await core.store.sources.update('wiki', { external_models: true });
  for (let i = 1; i <= 10; i++) {
    expect(await send(created('topics/fast.md', `# Fast\nversion ${i}`))).toBe(FOLDER_OK);
  }
  const fastRow = (await core.store.db.query<{ id: number }>(`select id from items where source_key='wiki/topics/fast.md'`)).rows[0];
  const jobs = await core.store.jobs.ofItem(fastRow.id);
  expect(jobs.filter(j => j.step === 'triage').length).toBeLessThanOrEqual(1);
  expect(jobs.filter(j => j.step === 'enrich').length).toBeLessThanOrEqual(1);

  // Two wiki pages linking each other show each other in related (both directions)
  expect(await send(created('topics/alpha.md', '# Alpha\nSee [[beta]] for details.'))).toBe(FOLDER_OK);
  expect(await send(created('topics/beta.md', '# Beta\nBack to [[alpha]].'))).toBe(FOLDER_OK);
  const alphaId = Number((await core.store.db.query<{ id: number }>(`select id from items where source_key='wiki/topics/alpha.md'`)).rows[0].id);
  const betaId = Number((await core.store.db.query<{ id: number }>(`select id from items where source_key='wiki/topics/beta.md'`)).rows[0].id);
  const linkStep = enrichSteps({ enrichExecutor: '#e', nearCopyBits: 6, relatedDistance: 0.45, maxModelChars: 1e5, textModel: 't', embedModel: 'e' }).find(s => s.name === 'link')!;
  await linkStep.run!({ store: core.store, item: (await core.store.items.internal(alphaId))! } as any);
  await linkStep.run!({ store: core.store, item: (await core.store.items.internal(betaId))! } as any);
  const relA = (await core.store.vectors.related(admin, alphaId)).map(r => r.id);
  const relB = (await core.store.vectors.related(admin, betaId)).map(r => r.id);
  expect(relA).toContain(betaId);
  expect(relB).toContain(alphaId);
  await core.close();
});

