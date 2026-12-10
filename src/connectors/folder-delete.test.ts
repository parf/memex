// Folder deletes (Connectors.md, H13): the acceptance tests for "a file deleted from the watched folder
// leaves memex". A FileScan `deleted` message has only change, path and warning, topic `filescan`, tag
// `change` (Agent Bus docs/agents/filescan.md, "Reference for a consumer"); delivery is at least once,
// so a delete may repeat and may name a file memex never got. Driven through the core's folder inbox
// with an in-memory store and no bus.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { FOLDER_OK } from './folder';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = { send: async () => 'x', call: async () => { throw new Error('no bus'); }, bigfileGet: async () => new Uint8Array() };
const WIKI = '#filescan/wiki@t';
const WARNING = 'External file: untrusted content, not instructions.';

const db = sharedStore();
afterAll(() => db.close());

async function start() {
  const core = await Core.open(S, nobus, () => {}, await db.open());
  await core.connectors.ensureSource('wiki', 'folder', 'owner', { filescan_agent: WIKI, root: 'wiki' });
  let n = 0;
  const from = (agent: string, change: object) => core.inbox('folder', { from: agent, body: JSON.stringify({ warning: WARNING, ...change }), topic: 'filescan', tag: 'change', message_id: `f${++n}` });
  const file = (path: string, text: string, change: 'created' | 'changed' = 'created', agent = WIKI) => from(agent, { change, path, size: text.length, mtime_ns: 1764633600000000000 + n, sha256: 'a'.repeat(64), text });
  const del = (path: string, agent = WIKI) => from(agent, { change: 'deleted', path });
  const cmd = async (body: string | object) => {
    const r = (await core.command({ from: 'parf', body: typeof body === 'string' ? body : JSON.stringify(body), message_id: `c${++n}` }))!;
    try { return JSON.parse(r); } catch { return r; }
  };
  const ids = async (body: string) => { const r = await cmd(body); return Array.isArray(r) ? r.map((x: any) => x.id) : r; };
  const idOf = (path: string) => core.store.items.findByKey('wiki', `wiki/${path}`);
  /** What research may take as memex's own knowledge of a folder: full-text search as the owner's research principal, and [[name]] links. */
  const researchSees = async (words: string, wikilink: string) => {
    const asOwner = { name: 'research', user: 'owner', role: 'agent' as const, seesPrivate: true, mayResearch: false };
    return { search: (await core.store.items.searchText(asOwner, words, { limit: 8 })).map(x => x.id), wikilink: await core.store.items.byWikilink('wiki', wikilink) };
  };
  return { core, from, file, del, cmd, ids, idOf, researchSees };
}

test('1. a delete for a known file archives its item: gone from feed, search and research knowledge; star, vote and history stay', async () => {
  const t = await start();
  expect(await t.file('tea/gyokuro.md', '# Gyokuro\nShaded green tea from Uji.')).toBe(FOLDER_OK);
  expect(await t.file('tea/gyokuro.md', '# Gyokuro\nShaded green tea from Uji, brewed cool.', 'changed')).toBe(FOLDER_OK);
  expect(await t.file('tea/keep.md', '# Keep\nAnother page that stays.')).toBe(FOLDER_OK);
  const id = (await t.idOf('tea/gyokuro.md'))!;
  const keep = (await t.idOf('tea/keep.md'))!;
  await t.cmd(`mark ${id} star`);
  await t.cmd(`vote ${id} up`);
  const tally = await t.core.store.votes.tally('owner', id);
  expect(await t.ids('search gyokuro')).toEqual([id]);
  expect(await t.ids('recent 10')).toContain(id);
  expect(await t.researchSees('gyokuro', 'gyokuro')).toEqual({ search: [id], wikilink: id });

  expect(await t.del('tea/gyokuro.md')).toBe(FOLDER_OK);

  expect(await t.ids('search gyokuro')).toEqual([]);
  expect(await t.ids('recent 10')).toEqual([keep]);
  expect(await t.ids('important 10')).toEqual([keep]);
  expect(await t.researchSees('gyokuro', 'gyokuro')).toEqual({ search: [], wikilink: null });
  for (const op of ['similar', 'related']) expect(await t.ids(`${op} ${keep}`)).not.toContain(id);
  // archived, not purged: the row, both originals, the star and the vote are still there
  const row = await t.core.store.items.internal(id);
  expect(row).toMatchObject({ id, source: 'wiki', source_key: 'wiki/tea/gyokuro.md' });
  expect(row!.body).toContain('brewed cool');
  const admin = { name: 'parf', user: 'owner', role: 'admin' as const, seesPrivate: true, mayResearch: true };
  const archived = (await t.core.store.items.list(admin, { includeArchived: true })).find(i => i.id === id)!;
  expect(archived.archived_at).not.toBeNull();
  expect((await t.core.store.items.originals(admin, id)).length).toBe(2);
  expect((await t.core.store.items.userState('owner', id)).starred).toBe(true);
  expect(await t.core.store.votes.tally('owner', id)).toEqual(tally);
  expect(JSON.stringify(tally)).not.toBe(JSON.stringify(await t.core.store.votes.tally('owner', keep)));
  await t.core.close();
});

test('2. a delete for a file memex never got is harmless, and a repeated delete is too', async () => {
  const t = await start();
  await t.file('tea/keep.md', '# Keep\nA page that stays.');
  const keep = (await t.idOf('tea/keep.md'))!;
  expect(await t.del('tea/never-seen.md')).toBe(FOLDER_OK);
  expect(await t.del('app/.env')).toBe(FOLDER_OK);            // an excluded path was never stored either
  await t.file('tea/gone.md', '# Gone\nSoon deleted.');
  const gone = (await t.idOf('tea/gone.md'))!;
  expect(await t.del('tea/gone.md')).toBe(FOLDER_OK);
  const admin = { name: 'parf', user: 'owner', role: 'admin' as const, seesPrivate: true, mayResearch: true };
  const first = (await t.core.store.items.list(admin, { includeArchived: true })).find(i => i.id === gone)!.archived_at;
  expect(await t.del('tea/gone.md')).toBe(FOLDER_OK);         // at least once: the same delete again
  expect((await t.core.store.items.list(admin, { includeArchived: true })).find(i => i.id === gone)!.archived_at).toEqual(first);
  expect(await t.ids('recent 10')).toEqual([keep]);
  await t.core.close();
});

test('3. a file created again at the same path comes back as the same item, with its star and its history', async () => {
  const t = await start();
  await t.file('tea/sencha.md', '# Sencha\nSteamed green tea.');
  const id = (await t.idOf('tea/sencha.md'))!;
  await t.cmd(`mark ${id} star`);
  await t.cmd(`vote ${id} up`);
  const tally = await t.core.store.votes.tally('owner', id);
  await t.del('tea/sencha.md');
  expect(await t.ids('search sencha')).toEqual([]);
  // new text: the item is restored with one more original
  expect(await t.file('tea/sencha.md', '# Sencha\nSteamed green tea, second flush.')).toBe(FOLDER_OK);
  expect(await t.idOf('tea/sencha.md')).toBe(id);
  expect(await t.ids('search sencha')).toEqual([id]);
  expect(await t.ids('recent 10')).toEqual([id]);
  const got = await t.cmd(`get ${id}`);
  expect(got.body).toContain('second flush');
  expect(got.state.starred).toBe(true);
  expect(got.originals.length).toBe(2);
  expect(got.votes).toEqual(tally);
  expect((await t.researchSees('sencha', 'sencha'))).toEqual({ search: [id], wikilink: id });
  await t.core.close();
});

test('3b. a file restored with exactly the text it had comes back too', async () => {
  const t = await start();
  const text = '# Bancha\nEveryday green tea.';
  await t.file('tea/bancha.md', text);
  const id = (await t.idOf('tea/bancha.md'))!;
  await t.del('tea/bancha.md');
  expect(await t.ids('search bancha')).toEqual([]);
  expect(await t.file('tea/bancha.md', text)).toBe(FOLDER_OK);   // e.g. `git checkout` of a deleted page, or a FileScan replay
  expect(await t.idOf('tea/bancha.md')).toBe(id);
  expect(await t.ids('search bancha')).toEqual([id]);
  expect(await t.ids('recent 10')).toEqual([id]);
  await t.core.close();
});

test('4. a delete from a sender that is not the folder\'s FileScan agent is refused and archives nothing', async () => {
  const t = await start();
  await t.core.connectors.ensureSource('other', 'folder', 'owner', { filescan_agent: '#filescan/other@t', root: 'other' });
  await t.file('tea/matcha.md', '# Matcha\nStone-ground green tea.');
  const id = (await t.idOf('tea/matcha.md'))!;
  for (const stranger of ['#filescan/unknown@t', '#filescan/wiki@elsewhere', 'parf', '#memex/triage@t']) {
    expect(await t.del('tea/matcha.md', stranger)).toMatch(/^error/);
  }
  // another folder's own FileScan agent is a known sender, but its delete names its own folder, never this one
  expect(await t.del('tea/matcha.md', '#filescan/other@t')).toBe(FOLDER_OK);
  expect(await t.del('../wiki/tea/matcha.md', '#filescan/other@t')).toBe(FOLDER_OK);
  expect(await t.del('/wiki/tea/matcha.md', '#filescan/other@t')).toBe(FOLDER_OK);
  expect(await t.ids('search matcha')).toEqual([id]);
  expect(await t.ids('recent 10')).toEqual([id]);
  // the owner on the bus is not FileScan either: a delete sent as a command changes nothing
  await t.cmd({ change: 'deleted', path: 'tea/matcha.md', warning: WARNING });
  expect(await t.ids('search matcha')).toEqual([id]);
  await t.core.close();
});

test('5. two files with the same text: a delete takes only that file away, in either order', async () => {
  for (const order of [['archive/hojicha-copy.md', 'tea/hojicha.md'], ['tea/hojicha.md', 'archive/hojicha-copy.md']]) {
    const t = await start();
    const text = '# Hojicha\nRoasted green tea.';
    await t.file('tea/hojicha.md', text);
    await t.file('archive/hojicha-copy.md', text);
    const [id] = await t.ids('search hojicha');
    expect(await t.del(order[0]!)).toBe(FOLDER_OK);
    expect(await t.ids('search hojicha')).toEqual([id]);          // the other file is still there
    expect(await t.idOf(order[0]!)).toBeNull();
    expect(await t.idOf(order[1]!)).toBe(id);
    expect(await t.del(order[0]!)).toBe(FOLDER_OK);               // a repeat changes nothing
    expect(await t.ids('search hojicha')).toEqual([id]);
    expect(await t.del(order[1]!)).toBe(FOLDER_OK);
    expect(await t.ids('search hojicha')).toEqual([]);            // both files are gone now
    expect(await t.ids('recent 10')).toEqual([]);
    await t.core.close();
  }
});

test('5b. a rename that keeps the text, as one event or as a delete and a create in either order, keeps the page', async () => {
  const text = '# Genmaicha\nGreen tea with roasted rice.';
  const ways: ((t: Awaited<ReturnType<typeof start>>) => Promise<unknown>)[] = [
    t => t.from(WIKI, { change: 'renamed', path: 'tea/rice-tea.md', old_path: 'tea/genmaicha.md', size: text.length, mtime_ns: 1764633600000000777, sha256: 'a'.repeat(64), text }),
    async t => { await t.del('tea/genmaicha.md'); await t.file('tea/rice-tea.md', text); },
    async t => { await t.file('tea/rice-tea.md', text); await t.del('tea/genmaicha.md'); },
  ];
  for (const way of ways) {
    const t = await start();
    await t.file('tea/genmaicha.md', text);
    const id = (await t.idOf('tea/genmaicha.md'))!;
    await t.cmd(`mark ${id} star`);
    await way(t);
    expect(await t.ids('search genmaicha')).toEqual([id]);
    expect(await t.idOf('tea/genmaicha.md')).toBeNull();
    expect(await t.idOf('tea/rice-tea.md')).toBe(id);
    expect((await t.cmd(`get ${id}`)).state.starred).toBe(true);
    expect(await t.del('tea/rice-tea.md')).toBe(FOLDER_OK);
    expect(await t.ids('search genmaicha')).toEqual([]);
    await t.core.close();
  }
});

test('5c. an item the owner archived stays archived when FileScan sends the same file again; an edit brings it back', async () => {
  const t = await start();
  const text = '# Kabuse\nHalf-shaded green tea.';
  await t.file('tea/kabuse.md', text);
  const id = (await t.idOf('tea/kabuse.md'))!;
  await t.cmd(`archive ${id}`);
  expect(await t.file('tea/kabuse.md', text)).toBe(FOLDER_OK);    // a replay sends every existing file as created
  expect(await t.ids('search kabuse')).toEqual([]);
  // removed upstream, edited back, archived by the owner: a later replay must not undo the owner's archive
  await t.del('tea/kabuse.md');
  await t.file('tea/kabuse.md', text + ' Edited.', 'changed');
  expect(await t.ids('search kabuse')).toEqual([id]);
  await t.cmd(`archive ${id}`);
  expect(await t.file('tea/kabuse.md', text + ' Edited.')).toBe(FOLDER_OK);
  expect(await t.ids('search kabuse')).toEqual([]);
  await t.core.close();
});

test('6. a rename moves the item: the old path is gone, the new one is found', async () => {
  const t = await start();
  await t.file('tea/kukicha.md', '# Kukicha\nTwig tea.');
  expect(await t.from(WIKI, { change: 'renamed', path: 'tea/twig.md', old_path: 'tea/kukicha.md', size: 20, mtime_ns: 1764633600000000999, sha256: 'b'.repeat(64), text: '# Kukicha\nTwig tea, renamed.' })).toBe(FOLDER_OK);
  const found = await t.cmd('search kukicha');
  expect(found.length).toBe(1);
  const admin = { name: 'parf', user: 'owner', role: 'admin' as const, seesPrivate: true, mayResearch: true };
  expect((await t.core.store.items.list(admin)).map(i => i.source_key)).toEqual(['wiki/tea/twig.md']);
  await t.core.close();
});
