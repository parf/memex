// M28 Groups of principals tests: visibility across every path (get, original, feed, search text +
// vector, count, facets, similar, related, duplicates, runs, M29 votes, D51 personal knowledge),
// immediate revocation, held-back guard, report share warning, admin-only ops, and audit.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { Access } from './access';
import { LocalNames } from '../bus/names';
import { Api } from '../api/api';
import { Connectors } from '../connectors/contract';
import { noteConnector } from '../connectors/note';
import { linkConnector } from '../connectors/link';
import { folderConnector } from '../connectors/folder';
import { Budget } from '../models/budget';
import { adminPrincipal } from '../core/model';
import { researchSteps } from '../research/steps';
import type { NewItem } from '../storage/items';

const enc = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const store = await db.open();
  const access = new Access(store, 'owner');
  const connectors = new Connectors(store, [noteConnector, linkConnector, folderConnector]);
  await connectors.ensureSource('note', 'note', 'owner');
  await connectors.ensureSource('link', 'link', 'owner');
  await connectors.ensureSource('wiki', 'folder', 'owner', { root: 'wiki', filescan_agent: '#filescan/w@t' });
  await connectors.ensureSource('secret-src', 'folder', 'owner', { root: 'sec', filescan_agent: '#filescan/s@t' });
  const api = new Api({
    store, owner: 'owner', access, connectors, budget: new Budget(store, () => 1), maxOriginalBytes: 1e6,
    embedQuery: async () => ({ model: 'm', vector: [1, 0, 0] }),
  });
  const admin = adminPrincipal('owner');
  return { store, access, api, admin };
}

const mkItem = (k: string, over: Partial<NewItem> = {}): NewItem => ({
  kind: 'note', source: 'note', sourceKey: k, contentHash: 'h-' + k, title: 'Title ' + k, body: 'oolong tea ' + k,
  owner: 'owner', visibility: 'private', trust: 'trusted', original: { bytes: enc('orig ' + k), truncated: false },
  ...over,
});

test('M28 group visibility across every path (get, original, feed, search text+vector, count, facets, similar, related, duplicates, M29 votes) and immediate revocation', async () => {
  const { store, access, api, admin } = await setup();
  const aliceTok = await access.issue('alice-client', 'client', 'MCP');
  const bobTok = await access.issue('bob-client', 'client', 'MCP');
  const alice = (await access.ofToken(aliceTok.token))!;
  const bob = (await access.ofToken(bobTok.token))!;
  expect(alice.seesPrivate).toBe(false);

  // Create groups and add members
  expect((await api.call(admin, 'group', { action: 'create', name: 'team', description: 'Core team' })).ok).toBe(true);
  expect((await api.call(admin, 'group', { action: 'create', name: 'other-team' })).ok).toBe(true);
  expect((await api.call(admin, 'group', { action: 'addmember', name: 'team', principal: 'alice-client' })).ok).toBe(true);
  expect((await api.call(admin, 'group', { action: 'addmember', name: 'other-team', principal: 'bob-client' })).ok).toBe(true);

  // Seed items: shared directly, shared via source (before & after share), held in shared source, other-team, unshared private, duplicate
  const dupHash = 'same-hash-42';
  const sharedItem = await store.items.store(mkItem('shared-1', { contentHash: dupHash, extra: { enrich: { categorize: { category: 'science' } } } }));
  const srcItem = await store.items.store(mkItem('wiki-1', { source: 'wiki', contentHash: dupHash, extra: { enrich: { categorize: { category: 'ai' } } } }));
  const heldInWiki = await store.items.store(mkItem('wiki-held', { source: 'wiki', held: true }));
  const dupPriv = await store.items.store(mkItem('priv-dup', { source: 'secret-src', contentHash: dupHash, extra: { enrich: { categorize: { category: 'business' } } } }));
  const otherItem = await store.items.store(mkItem('other-1', { source: 'secret-src', extra: { enrich: { categorize: { category: 'health' } } } }));

  // Share sharedItem, heldInWiki (directly via item_shares), and wiki source with `team`, otherItem with `other-team`
  expect((await api.call(admin, 'share', { action: 'add', group: 'team', item: sharedItem.id })).ok).toBe(true);
  expect((await api.call(admin, 'share', { action: 'add', group: 'team', item: heldInWiki.id })).ok).toBe(true);
  expect((await api.call(admin, 'share', { action: 'add', group: 'team', source: 'wiki' })).ok).toBe(true);
  expect((await api.call(admin, 'share', { action: 'add', group: 'other-team', item: otherItem.id })).ok).toBe(true);

  // Future item added to shared source `wiki` after sharing is automatically visible
  const srcFuture = await store.items.store(mkItem('wiki-2', { source: 'wiki', extra: { enrich: { categorize: { category: 'ai' } } } }));

  // Vectors & related edges connecting visible and hidden items
  await store.vectors.putChunks(sharedItem.id, 'm', 'h1', [{ ord: 0, text: 'oolong', vector: [1, 0, 0] }]);
  await store.vectors.putChunks(srcItem.id, 'm', 'h2', [{ ord: 0, text: 'oolong', vector: [0.9, 0.1, 0] }]);
  await store.vectors.putChunks(dupPriv.id, 'm', 'h3', [{ ord: 0, text: 'oolong', vector: [0.99, 0.01, 0] }]);
  await store.vectors.putChunks(otherItem.id, 'm', 'h4', [{ ord: 0, text: 'oolong', vector: [0.98, 0.02, 0] }]);
  await store.vectors.setRelated(sharedItem.id, 'similar', [
    { id: srcItem.id, score: 0.9 },
    { id: dupPriv.id, score: 0.99 },
    { id: otherItem.id, score: 0.98 },
  ]);

  // M29 votes: upvote sharedItem, downvote srcItem, upvote unshared dupPriv
  await store.votes.set('owner', sharedItem.id, 'up');
  await store.votes.set('owner', srcItem.id, 'down');
  await store.votes.set('owner', dupPriv.id, 'up');

  // Alice (member of `team`, seesPrivate=false) sees ONLY sharedItem, srcItem, srcFuture
  const aliceExpected = [sharedItem.id, srcItem.id, srcFuture.id].sort((a, b) => a - b);
  expect(await store.items.count(alice)).toBe(3);
  expect((await store.items.get(alice, sharedItem.id))?.id).toBe(sharedItem.id);
  expect((await store.items.get(alice, srcItem.id))?.id).toBe(srcItem.id);
  expect((await store.items.get(alice, srcFuture.id))?.id).toBe(srcFuture.id);
  expect(await store.items.get(alice, dupPriv.id)).toBeNull();
  expect(await store.items.get(alice, otherItem.id)).toBeNull();
  expect(await store.items.get(alice, heldInWiki.id)).toBeNull(); // held stays admin-only even when directly shared!
  expect((await store.items.get(admin, heldInWiki.id))?.id).toBe(heldInWiki.id);

  // `original` op (API): ok for source-shared item, not-found for other team's item
  expect(await store.items.originalBytes(alice, sharedItem.id)).not.toBeNull();
  expect(await store.items.originalBytes(alice, dupPriv.id)).toBeNull();
  expect((await api.call(alice, 'original', { id: srcItem.id })).ok).toBe(true);
  expect(await api.call(alice, 'original', { id: otherItem.id })).toMatchObject({ ok: false, error: 'not-found' });

  // Feed + M29 votes tally & demotion
  const feedRes: any = await api.call(alice, 'feed', { order: 'newest' });
  expect(feedRes.ok).toBe(true);
  expect(feedRes.data.map((x: any) => x.id).sort((a: number, b: number) => a - b)).toEqual(aliceExpected);
  expect(feedRes.data[feedRes.data.length - 1].id).toBe(srcItem.id); // demoted item last
  expect(feedRes.data.find((x: any) => x.id === sharedItem.id).votes.up).toBe(1);

  // Text search + vector search (both storage and search op with stub embedQuery)
  // M41: Alice downvoted srcItem earlier, so search without all hides it and reports hidden.downvoted: 1; all: true brings it back
  const aliceNonDownvoted = aliceExpected.filter(id => id !== srcItem.id);
  const textHits: any = await api.call(alice, 'search', { q: 'oolong', with_reason: true });
  expect(textHits.data.hits.map((x: any) => x.id).sort((a: number, b: number) => a - b)).toEqual(aliceNonDownvoted);
  expect(textHits.data.hidden).toEqual({ downvoted: 1, archived: 0 });
  const textHitsAll: any = await api.call(alice, 'search', { q: 'oolong', all: true });
  expect(textHitsAll.data.map((x: any) => x.id).sort((a: number, b: number) => a - b)).toEqual(aliceExpected);
  const vecOpHits: any = await api.call(alice, 'search', { q: 'nomatchkeyword', with_reason: true });
  expect(vecOpHits.data.hits.map((x: any) => x.id)).toEqual([sharedItem.id]);
  expect(vecOpHits.data.hidden).toEqual({ downvoted: 1, archived: 0 });
  const vecOpHitsAll: any = await api.call(alice, 'search', { q: 'nomatchkeyword', all: true });
  expect(vecOpHitsAll.data.map((x: any) => x.id).sort((a: number, b: number) => a - b)).toEqual([sharedItem.id, srcItem.id].sort((a, b) => a - b));
  const vecHits = await store.vectors.search(alice, 'm', [1, 0, 0]);
  expect(vecHits.map(x => x.id).sort((a, b) => a - b)).toEqual([sharedItem.id, srcItem.id].sort((a, b) => a - b));

  // Facets never leak hidden sources/categories
  const fac: any = await api.call(alice, 'facets');
  expect(fac.data.sources).toEqual([{ name: 'wiki', count: 2 }, { name: 'note', count: 1 }]);
  expect(fac.data.categories).toEqual([{ name: 'ai', count: 2 }, { name: 'science', count: 1 }]);

  // Similar, related, duplicates never leak hidden items; non-member gets not-found on requested id
  const sim: any = await api.call(alice, 'similar', { id: sharedItem.id });
  expect(sim.data.map((x: any) => x.id)).toEqual([srcItem.id]);
  const rel: any = await api.call(alice, 'related', { id: sharedItem.id });
  expect(rel.data.map((x: any) => x.id)).toEqual([srcItem.id]);
  const dups: any = await api.call(alice, 'duplicates', { id: sharedItem.id });
  expect(dups.data.map((x: any) => x.id)).toEqual([srcItem.id]);
  expect(await api.call(bob, 'similar', { id: sharedItem.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await api.call(bob, 'related', { id: sharedItem.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await api.call(bob, 'duplicates', { id: sharedItem.id })).toMatchObject({ ok: false, error: 'not-found' });

  // M29 vote op: allowed on shared item, refused (not-found) on hidden item
  expect((await api.call(alice, 'vote', { id: sharedItem.id, value: 'up' })).ok).toBe(true);
  expect((await api.call(alice, 'vote', { id: dupPriv.id, value: 'up' }))).toMatchObject({ ok: false, error: 'not-found' });

  // Bob (member of `other-team` only) sees ONLY otherItem
  expect(await store.items.count(bob)).toBe(1);
  expect((await store.items.get(bob, otherItem.id))?.id).toBe(otherItem.id);
  expect(await store.items.get(bob, sharedItem.id)).toBeNull();

  // Revocation: removing Alice from `team` immediately removes all access across every API op
  expect((await api.call(admin, 'group', { action: 'removemember', name: 'team', principal: 'alice-client' })).ok).toBe(true);
  expect(await store.items.count(alice)).toBe(0);
  expect(await store.items.get(alice, sharedItem.id)).toBeNull();
  expect(await store.items.get(alice, srcItem.id)).toBeNull();
  expect((await api.call(alice, 'feed') as any).data).toEqual([]);
  expect((await api.call(alice, 'search', { q: 'oolong' }) as any).data).toEqual([]);
  expect((await api.call(alice, 'search', { q: 'nomatchkeyword' }) as any).data).toEqual([]);
  expect(await api.call(alice, 'original', { id: srcItem.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await api.call(alice, 'similar', { id: sharedItem.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await api.call(alice, 'related', { id: sharedItem.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect(await api.call(alice, 'duplicates', { id: sharedItem.id })).toMatchObject({ ok: false, error: 'not-found' });
  expect((await api.call(alice, 'facets') as any).data).toEqual({ sources: [], categories: [], uncategorized: 0, kinds: [], routes: [], topTags: [], newTags: [], total: 0 });
  expect((await api.call(alice, 'tags') as any).data).toEqual({ tags: [], total: 0 });   // M33: nothing from items she may not see

  // Re-add Alice, verify unshare-item, unshare-source, and delete-group each revoke `get` -> null
  await api.call(admin, 'group', { action: 'addmember', name: 'team', principal: 'alice-client' });
  expect(await store.items.count(alice)).toBe(3);
  await api.call(admin, 'share', { action: 'remove', group: 'team', item: sharedItem.id });
  expect(await store.items.get(alice, sharedItem.id)).toBeNull();
  expect(await store.items.count(alice)).toBe(2);
  await api.call(admin, 'share', { action: 'remove', group: 'team', source: 'wiki' });
  expect(await store.items.get(alice, srcItem.id)).toBeNull();
  expect(await store.items.count(alice)).toBe(0);
  await api.call(admin, 'group', { action: 'delete', name: 'other-team' });
  expect(await store.items.get(bob, otherItem.id)).toBeNull();
  expect(await store.items.count(bob)).toBe(0);

  // Two groups: visible via second group after removing first share/membership; gone after both removed
  await api.call(admin, 'group', { action: 'create', name: 'team-b' });
  await api.call(admin, 'group', { action: 'addmember', name: 'team-b', principal: 'alice-client' });
  await api.call(admin, 'share', { action: 'add', group: 'team', item: sharedItem.id });
  await api.call(admin, 'share', { action: 'add', group: 'team-b', item: sharedItem.id });
  await api.call(admin, 'share', { action: 'remove', group: 'team', item: sharedItem.id });
  expect((await store.items.get(alice, sharedItem.id))?.id).toBe(sharedItem.id);
  await api.call(admin, 'group', { action: 'removemember', name: 'team-b', principal: 'alice-client' });
  expect(await store.items.get(alice, sharedItem.id)).toBeNull();

  await store.close();
});

test('M28 runs isolation, report share warning for unshared private citations, D51 personal knowledge isolation, and admin-only audit', async () => {
  const { store, access, api, admin } = await setup();
  const aliceTok = await access.issue('alice-client', 'client', 'MCP');
  const alice = (await access.ofToken(aliceTok.token))!;
  await api.call(admin, 'group', { action: 'create', name: 'team' });
  await api.call(admin, 'group', { action: 'addmember', name: 'team', principal: 'alice-client' });

  // Non-admin refused on all group/share ops
  expect(await api.call(alice, 'groups')).toMatchObject({ ok: false, error: 'denied' });
  expect(await api.call(alice, 'group', { action: 'create', name: 'x' })).toMatchObject({ ok: false, error: 'denied' });
  expect(await api.call(alice, 'share', { action: 'add', group: 'team', item: 1 })).toMatchObject({ ok: false, error: 'denied' });

  // Shared request with private report & mixed refs: `runs` hides private report and private ref
  const req = await store.items.store(mkItem('req-1', { title: 'research: widgets', body: 'research: widgets' }));
  const privNote = await store.items.store(mkItem('priv-cite', { title: 'Secret note', body: 'SECRET-PRIVATE' }));
  const sharedNote = await store.items.store(mkItem('shared-cite', { title: 'Shared note', body: 'SHARED-OK' }));
  const rep = await store.items.store(mkItem('rep-1', {
    kind: 'report', source: 'research', parentId: req.id, title: 'Research: widgets', body: 'Report citing [1][2]',
    extra: { citations: [{ url: `memex:item/${privNote.id}`, title: 'Secret note' }, { url: `memex:item/${sharedNote.id}`, title: 'Shared note' }] },
  }));
  const runId = await store.runs.start(req.id, 'owner', 'manual', 'widgets', 'topic');
  await store.runs.finish(runId, 'done', rep.id, [
    { item_id: privNote.id, url: `memex:item/${privNote.id}` },
    { item_id: sharedNote.id, url: `memex:item/${sharedNote.id}` },
  ]);

  await api.call(admin, 'share', { action: 'add', group: 'team', item: req.id });
  await api.call(admin, 'share', { action: 'add', group: 'team', item: sharedNote.id });
  const runsRes: any = await api.call(alice, 'runs', { id: req.id });
  expect(runsRes.ok).toBe(true);
  expect(runsRes.data[0].report_item).toBeNull();
  expect(runsRes.data[0].refs).toEqual([{ item_id: sharedNote.id, title: 'Shared note', url: `memex:item/${sharedNote.id}` }]);

  // Non-member gets not-found on runs
  const bobTok = await access.issue('bob-client', 'client', 'MCP');
  const bob = (await access.ofToken(bobTok.token))!;
  expect(await api.call(bob, 'runs', { id: req.id })).toMatchObject({ ok: false, error: 'not-found' });

  // Sharing the report warns about the 1 unshared private citation, and now `runs` exposes report_item
  const shareRep: any = await api.call(admin, 'share', { action: 'add', group: 'team', item: rep.id });
  expect(shareRep.ok).toBe(true);
  expect(shareRep.data.unshared_private_citations).toBe(1);
  expect(shareRep.data.warning).toContain('1 private item not shared with group team');
  const runsAfterShare: any = await api.call(alice, 'runs', { id: req.id });
  expect(runsAfterShare.data[0].report_item).toBe(rep.id);

  // Removed member gets not-found on runs
  await api.call(admin, 'group', { action: 'removemember', name: 'team', principal: 'alice-client' });
  expect(await api.call(alice, 'runs', { id: req.id })).toMatchObject({ ok: false, error: 'not-found' });

  // D51 personal knowledge isolation: positive control (owner's matching note IS in known) + negative (teammate's group-shared note is NOT)
  await store.items.store(mkItem('own-widgets', { owner: 'owner', title: 'Owner widgets', body: 'widgets OWNER-POSITIVE-EXCERPT' }));
  const teammateItem = await store.items.store(mkItem('tm-widgets', { owner: 'teammate', title: 'Teammate widgets', body: 'widgets TEAMMATE-SECRET' }));
  await store.groups.shareItem(teammateItem.id, 'team', 'teammate');
  const [, researchStep] = researchSteps({
    triageExecutor: '#t', researchExecutor: '#r', triageModel: 'j', searchModel: 's', textModel: 't',
    maxModelChars: 8000, maxOriginalBytes: 1e6, refsCap: 2,
  });
  const reqInternal = (await store.items.internal(req.id))!;
  const built: any = await researchStep.build!({ store, job: { id: 1, item_id: req.id, step: 'research', attempts: 1, priority: 1 } as any, item: reqInternal });
  expect(JSON.stringify(built.known)).toContain('OWNER-POSITIVE-EXCERPT');
  expect(JSON.stringify(built.known)).not.toContain('TEAMMATE-SECRET');

  // Bus agent as a member (M27 bare & qualified local spellings); unknown agent does not see it
  const busAccess = new Access(store, 'owner', new LocalNames('t'));
  await store.access.upsertPrincipal({ name: '#agent@t', user_name: 'owner', role: 'agent', sees_private: false, may_research: false });
  await api.call(admin, 'group', { action: 'addmember', name: 'team', principal: '#agent@t' });
  expect((await store.items.get(await busAccess.ofBusSender('#agent@t'), req.id))?.id).toBe(req.id);
  expect((await store.items.get(await busAccess.ofBusSender('#agent'), req.id))?.id).toBe(req.id);
  expect(await store.items.get(await busAccess.ofBusSender('#unknown@t'), req.id)).toBeNull();

  // Design §2: another user's private item is hidden from admin unless shared with a group admin belongs to
  expect(await store.items.get(admin, teammateItem.id)).toBeNull();
  await store.access.upsertPrincipal({ name: 'admin', user_name: 'owner', role: 'admin', sees_private: true, may_research: true });
  await api.call(admin, 'group', { action: 'addmember', name: 'team', principal: 'admin' });
  expect((await store.items.get(admin, teammateItem.id))?.id).toBe(teammateItem.id);
  await api.call(admin, 'group', { action: 'removemember', name: 'team', principal: 'admin' });
  expect(await store.items.get(admin, teammateItem.id)).toBeNull();

  // Audit entries written for group and share mutations
  const audit = await store.access.auditLog(20);
  expect(audit.some(a => a.op === 'group')).toBe(true);
  expect(audit.some(a => a.op === 'share')).toBe(true);

  // Purging a shared item removes its item_shares rows (cascade)
  expect(await store.groups.groupsOfItem(rep.id)).toEqual(['team']);
  expect((await api.call(admin, 'purge', { id: rep.id })).ok).toBe(true);
  expect(await store.groups.groupsOfItem(rep.id)).toEqual([]);
  const afterPurge = (await store.db.query(`select 1 from item_shares where item_id=$1`, [rep.id])).rows;
  expect(afterPurge).toHaveLength(0);
  await store.close();
});
