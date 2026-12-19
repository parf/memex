// Rewrite lifecycle tests (M38 track B).
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import type { NewItem } from './items';
import { adminPrincipal, type Principal } from '../core/model';
import { RewriteConflict, type RewriteExtra } from './rewrites';
import { ReplacementConflict } from './replacements';

const db = sharedStore();
afterAll(() => db.close());

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const item = (key: string, body = 'alpha beta', over: Partial<NewItem> = {}): NewItem => ({
  kind: 'page', source: 'link', sourceKey: key, contentHash: 'h-' + key, title: 'T ' + key, body,
  owner: 'owner', visibility: 'private', trust: 'trusted',
  original: { bytes: enc(body), truncated: false }, ...over,
});

const rw = (origId: number, hash: string, over: Partial<RewriteExtra> = {}): RewriteExtra => ({
  of: origId, model: 'test-model', instruction: 'rewrite@1', lang: 'en',
  length: 'same', how: null, check: [], original_hash: hash, ...over,
});

test('create/undo round trip leaves the DB as before', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw1', 'messy page text'));
  await s.items.setUserState('owner', orig.id, { starred: true });
  await s.votes.set('owner', orig.id, 'up');

  const beforeItems = await s.items.total();

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean page', body: 'clean text',
    rewrite: rw(orig.id, 'h-rw1'),
  }, [{ step: 'free' }, { step: 'enrich' }]);

  expect(rwId).toBeGreaterThan(orig.id);
  const rwItem = await s.items.get(admin, rwId);
  expect(rwItem).not.toBeNull();
  expect(rwItem!.kind).toBe('page');
  expect(rwItem!.source).toBe('link');
  expect(rwItem!.owner).toBe('owner');
  expect(rwItem!.visibility).toBe('private');

  // original is archived with replaced_by + replaced_kind
  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.archived_at).not.toBeNull();
  expect(origAfter!.extra.replaced_by).toBe(rwId);
  expect(origAfter!.extra.replaced_kind).toBe('rewrite');

  // star and vote carried over
  const rwState = await s.items.userState('owner', rwId);
  expect(rwState.starred).toBe(true);
  const tally = await s.votes.tally('owner', rwId);
  expect(tally.up).toBeGreaterThanOrEqual(1);

  // undo
  const undoneId = await s.rewrites.undo(rwId);
  expect(undoneId).toBe(orig.id);

  // original unarchived, replaced_by gone
  const origBack = await s.items.internal(orig.id);
  expect(origBack!.archived_at).toBeNull();
  expect(origBack!.extra.replaced_by).toBeUndefined();
  expect(origBack!.extra.replaced_kind).toBeUndefined();

  // rewrite item is gone
  expect(await s.items.internal(rwId)).toBeNull();

  // star and vote came back to original
  const origState = await s.items.userState('owner', orig.id);
  expect(origState.starred).toBe(true);
  const origTally = await s.votes.tally('owner', orig.id);
  expect(origTally.up).toBeGreaterThanOrEqual(1);

  // counts back to baseline
  expect(await s.items.total()).toBe(beforeItems);
  await s.close();
});

test('refuse rewrite of an item that already has a live rewrite', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw2', 'some text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw2'),
  });

  await expect(s.rewrites.create(orig.id, {
    title: 'Second', body: 'second',
    rewrite: rw(orig.id, 'h-rw2'),
  })).rejects.toThrow(ReplacementConflict);
  await s.close();
});

test('refuse rewrite of an item that is itself a rewrite', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw3', 'some text'));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw3'),
  });

  await expect(s.rewrites.create(rwId, {
    title: 'Double', body: 'double',
    rewrite: rw(rwId, '0'.repeat(16)),
  })).rejects.toThrow(ReplacementConflict);
  await s.close();
});

test('connector update of a rewritten original keeps it archived and marks stale', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw4', 'old text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw4'),
  });

  await s.items.update(orig.id, {
    contentHash: 'h-rw4-new', title: 'T rw4', body: 'new text',
    original: { bytes: enc('new text'), truncated: false },
  });

  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.archived_at).not.toBeNull();

  const rwInfo = await s.rewrites.of(orig.id);
  expect(rwInfo).not.toBeNull();
  expect(rwInfo!.stale).toBe(true);
  await s.close();
});

test('same hash after update does not mark stale', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw5', 'old text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw5'),
  });

  await s.items.update(orig.id, {
    contentHash: 'h-rw5', title: 'T rw5', body: 'old text again',
    original: { bytes: enc('old text again'), truncated: false },
  });

  const rwInfo = await s.rewrites.of(orig.id);
  expect(rwInfo).not.toBeNull();
  expect(rwInfo!.stale).toBe(false);
  await s.close();
});

test('visibility: rewrite copies held flag and inherits owner/visibility', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw6', 'private text', { held: true }));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw6'),
  });

  const rwItem = await s.items.get(admin, rwId);
  expect(rwItem).not.toBeNull();
  expect(rwItem!.held).toBe(true);
  expect(rwItem!.owner).toBe('owner');
  expect(rwItem!.visibility).toBe('private');

  const origInternal = await s.items.internal(orig.id);
  expect(origInternal).not.toBeNull();
  expect(origInternal!.archived_at).not.toBeNull();

  const other: Principal = { name: 'other', user: 'other-user', role: 'client', seesPrivate: true, mayResearch: false };
  expect(await s.items.get(other, rwId)).toBeNull();
  await s.close();
});

test('of() returns the rewrite, and null when there is none', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw7', 'text'));
  expect(await s.rewrites.of(orig.id)).toBeNull();

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw7'),
  });
  const info = await s.rewrites.of(orig.id);
  expect(info).not.toBeNull();
  expect(info!.id).toBe(rwId);
  expect(info!.stale).toBe(false);
  await s.close();
});

test('originalOf() reverse lookup', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-rev', 'text'));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-rev'),
  });
  expect(await s.rewrites.originalOf(rwId)).toBe(orig.id);
  expect(await s.rewrites.originalOf(orig.id)).toBeNull();
  await s.close();
});

test('IDEA memberships carry over on create and back on undo', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-idea', 'some text'));
  const ideaId = await s.ideas.create({
    owner: 'owner', name: 'Test Idea', state: 'final', origin: 'person', by: 'owner',
  });
  await s.ideas.setPair({ idea: ideaId, item: orig.id, state: 'accepted', how: 'person', origin: 'person' });

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-idea'),
  });

  const rwPair = await s.ideas.pair(ideaId, rwId);
  expect(rwPair).not.toBeNull();
  expect(rwPair!.state).toBe('accepted');

  await s.rewrites.undo(rwId);
  const origPair = await s.ideas.pair(ideaId, orig.id);
  expect(origPair).not.toBeNull();
  expect(origPair!.state).toBe('accepted');
  await s.close();
});

test('replace a stale rewrite', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-replace', 'old text'));
  const rw1Id = await s.rewrites.create(orig.id, {
    title: 'Clean v1', body: 'clean v1',
    rewrite: rw(orig.id, 'h-rw-replace'),
  });
  await s.items.setUserState('owner', rw1Id, { starred: true });

  await s.items.update(orig.id, {
    contentHash: 'h-rw-replace-new', title: 'T rw-replace', body: 'new text',
    original: { bytes: enc('new text'), truncated: false },
  });

  const rw2Id = await s.rewrites.replace(rw1Id, {
    title: 'Clean v2', body: 'clean v2',
    rewrite: rw(orig.id, 'h-rw-replace-new'),
  });

  expect(rw2Id).toBeGreaterThan(rw1Id);
  expect(await s.items.internal(rw1Id)).toBeNull();

  const rw2 = await s.items.get(admin, rw2Id);
  expect(rw2).not.toBeNull();
  expect(rw2!.title).toBe('Clean v2');

  const state = await s.items.userState('owner', rw2Id);
  expect(state.starred).toBe(true);

  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.archived_at).not.toBeNull();
  expect(origAfter!.extra.replaced_by).toBe(rw2Id);
  await s.close();
});

test('refuse replace on a non-stale rewrite', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-nonstale', 'text'));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-nonstale'),
  });

  await expect(s.rewrites.replace(rwId, {
    title: 'New', body: 'new',
    rewrite: rw(orig.id, 'h-rw-nonstale'),
  })).rejects.toThrow(ReplacementConflict);
  await s.close();
});

test('refuse create when content hash changed', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-stale-create', 'text'));

  await expect(s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'wrong-hash'),
  })).rejects.toThrow(ReplacementConflict);
  await s.close();
});

test('person picked category carries over, survives model override, and returns on undo', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-cat', 'some text'));
  await s.items.setCategory(orig.id, 'software', {}, 'owner');

  // snapshot the original's extra before create
  const origBefore = await s.items.internal(orig.id);

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean text',
    rewrite: rw(orig.id, 'h-rw-cat'),
  });

  const rwItem = await s.items.internal(rwId);
  const rwEx = rwItem!.extra as any;
  expect(rwEx?.enrich?.categorize?.by_person).toBe('owner');
  expect(rwEx?.enrich?.categorize?.category).toBe('software');

  const overwritten = await s.items.setCategorizeUnlessPerson(rwId, {
    category: 'ai', list: [{ category: 'ai', weight: 0.9 }],
  });
  expect(overwritten).toBe(false);

  const after = await s.items.internal(rwId);
  expect((after!.extra as any)?.enrich?.categorize?.category).toBe('software');

  // undo: the category comes back to the original without losing its other enrich data
  await s.rewrites.undo(rwId);
  const origAfterUndo = await s.items.internal(orig.id);
  const undoEx = origAfterUndo!.extra as any;
  expect(undoEx?.enrich?.categorize?.by_person).toBe('owner');
  expect(undoEx?.enrich?.categorize?.category).toBe('software');
  await s.close();
});

test('purge of original clears replaced_by on rewrite', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-purge-orig', 'text'));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-purge-orig'),
  });
  await s.items.purge(orig.id);
  const rw2 = await s.items.internal(rwId);
  expect((rw2!.extra as any)?.rewrite?.of).toBeUndefined();
  await s.close();
});

test('purge of rewrite clears replaced_by on original', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-purge-rw', 'text'));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-purge-rw'),
  });
  await s.items.purge(rwId);
  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.extra?.replaced_by).toBeUndefined();
  await s.close();
});

test('rewrite_request on original survives connector update', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-req', 'text'));
  await s.items.mergeExtra(orig.id, { rewrite_request: { lang: 'en', length: 'same' } });

  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-req'),
  });

  await s.items.update(orig.id, {
    contentHash: 'h-rw-req-new', title: 'T rw-req', body: 'updated text',
    original: { bytes: enc('updated text'), truncated: false },
  });

  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.extra.rewrite_request).toEqual({ lang: 'en', length: 'same' });
  expect(origAfter!.archived_at).not.toBeNull();
  await s.close();
});

test('generic takePlace works for report kind (already-archived original)', async () => {
  const s = await db.open();
  const request = await s.items.store(item('rpt-req', 'research question'));
  await s.items.archive(request.id);
  const report = await s.items.store(item('rpt-report', 'research report'));

  await s.replacements.takePlace(request.id, report.id, 'report');

  const reqAfter = await s.items.internal(request.id);
  expect(reqAfter!.extra.replaced_by).toBe(report.id);
  expect(reqAfter!.extra.replaced_kind).toBe('report');
  expect(reqAfter!.archived_at).not.toBeNull();

  // of() returns the report
  const info = await s.replacements.of(request.id);
  expect(info).not.toBeNull();
  expect(info!.id).toBe(report.id);
  expect(info!.kind).toBe('report');
  await s.close();
});

test('report kind: connector update does NOT mark stale', async () => {
  const s = await db.open();
  const request = await s.items.store(item('rpt-stale', 'research question'));
  await s.items.archive(request.id);
  const report = await s.items.store(item('rpt-stale-rpt', 'report'));
  await s.replacements.takePlace(request.id, report.id, 'report');

  await s.items.update(request.id, {
    contentHash: 'h-rpt-stale-new', title: 'T rpt-stale', body: 'changed question',
    original: { bytes: enc('changed question'), truncated: false },
  });

  // the report should NOT have rewrite.stale since it's a report, not a rewrite
  const rptAfter = await s.items.internal(report.id);
  expect((rptAfter!.extra as any)?.rewrite?.stale).toBeUndefined();
  await s.close();
});

test('source share: group member sees the rewrite', async () => {
  const s = await db.open();
  await s.access.upsertPrincipal({ name: 'reader-tok', user_name: 'reader', role: 'client', sees_private: false, may_research: false });
  await s.groups.create('readers', 'A test group', 'owner');
  await s.groups.addMember('readers', 'reader-tok', 'owner');
  await s.sources.ensure({
    name: 'link', connector: 'link', settings: {}, owner: 'owner',
    visibility: 'private', external_models: true, accepts_research: false,
    enrichers: null, priority: 0,
  });
  await s.groups.shareSource('link', 'readers', 'owner');

  const orig = await s.items.store(item('rw-share', 'shared text'));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean text',
    rewrite: rw(orig.id, 'h-rw-share'),
  });

  const member: Principal = { name: 'reader-tok', user: 'reader', role: 'client', seesPrivate: false, mayResearch: false };
  const rwItem = await s.items.get(member, rwId);
  expect(rwItem).not.toBeNull();

  const nonMember: Principal = { name: 'nobody-tok', user: 'nobody', role: 'client', seesPrivate: false, mayResearch: false };
  expect(await s.items.get(nonMember, rwId)).toBeNull();
  await s.close();
});

test('replace preserves replaced_kind and of() works after replace', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-rpl-kind', 'old text'));
  const rw1Id = await s.rewrites.create(orig.id, {
    title: 'Clean v1', body: 'clean v1',
    rewrite: rw(orig.id, 'h-rw-rpl-kind'),
  });

  await s.items.update(orig.id, {
    contentHash: 'h-rw-rpl-kind-new', title: 'T rw-rpl-kind', body: 'new text',
    original: { bytes: enc('new text'), truncated: false },
  });

  const rw2Id = await s.rewrites.replace(rw1Id, {
    title: 'Clean v2', body: 'clean v2',
    rewrite: rw(orig.id, 'h-rw-rpl-kind-new'),
  });

  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.extra.replaced_by).toBe(rw2Id);
  expect(origAfter!.extra.replaced_kind).toBe('rewrite');

  // of() returns the new rewrite, not stale
  const info = await s.rewrites.of(orig.id);
  expect(info).not.toBeNull();
  expect(info!.id).toBe(rw2Id);
  expect(info!.stale).toBe(false);

  // a second hash change marks rw2 stale
  await s.items.update(orig.id, {
    contentHash: 'h-rw-rpl-kind-new2', title: 'T rw-rpl-kind', body: 'newer text',
    original: { bytes: enc('newer text'), truncated: false },
  });
  const info2 = await s.rewrites.of(orig.id);
  expect(info2!.stale).toBe(true);
  await s.close();
});

test('report takePlace carries over star and vote', async () => {
  const s = await db.open();
  const req = await s.items.store(item('rpt-carry', 'research question'));
  await s.items.setUserState('owner', req.id, { starred: true });
  await s.votes.set('owner', req.id, 'up');
  await s.items.archive(req.id);

  const report = await s.items.store(item('rpt-carry-rpt', 'research report'));
  await s.replacements.takePlace(req.id, report.id, 'report');

  const state = await s.items.userState('owner', report.id);
  expect(state.starred).toBe(true);
  const tally = await s.votes.tally('owner', report.id);
  expect(tally.up).toBeGreaterThanOrEqual(1);
  await s.close();
});

test('removeKey of a replaced original does not unarchive it', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-rmkey', 'text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-rmkey'),
  });

  // the original has source='link', key='rw-rmkey' — removeKey on that key
  const r = await s.items.removeKey('link', 'rw-rmkey');
  expect(r).not.toBeNull();

  // the original must still be archived (replaced_by is set)
  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.archived_at).not.toBeNull();
  await s.close();
});

test('archived original is reachable by id via items.get for the owner', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-reach', 'text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-reach'),
  });

  // items.get for the admin (owner) returns the archived original
  const got = await s.items.get(admin, orig.id);
  expect(got).not.toBeNull();
  expect(got!.archived_at).not.toBeNull();
  await s.close();
});

test('swap carries over state and updates replaced_by', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-swap', 'text'));
  const rw1 = await s.items.store(item('rw-swap-rw1', 'clean'));
  await s.replacements.takePlace(orig.id, rw1.id, 'rewrite');
  await s.items.setUserState('owner', rw1.id, { starred: true });
  await s.votes.set('owner', rw1.id, 'up');

  const rw2 = await s.items.store(item('rw-swap-rw2', 'clean v2'));
  await s.replacements.swap(orig.id, rw1.id, rw2.id);

  const origAfter = await s.items.internal(orig.id);
  expect(origAfter!.extra.replaced_by).toBe(rw2.id);
  expect(origAfter!.extra.replaced_kind).toBe('rewrite');

  const state = await s.items.userState('owner', rw2.id);
  expect(state.starred).toBe(true);
  const tally = await s.votes.tally('owner', rw2.id);
  expect(tally.up).toBeGreaterThanOrEqual(1);
  await s.close();
});

test('swap refuses when replaced_by does not match oldNewId', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-swap-bad', 'text'));
  const rw1 = await s.items.store(item('rw-swap-bad-rw1', 'clean'));
  await s.replacements.takePlace(orig.id, rw1.id, 'rewrite');

  const rw2 = await s.items.store(item('rw-swap-bad-rw2', 'clean v2'));
  const wrongOld = await s.items.store(item('rw-swap-bad-wrong', 'wrong'));
  await expect(s.replacements.swap(orig.id, wrongOld.id, rw2.id)).rejects.toThrow('replaced_by does not match');
  await s.close();
});

test('replace refuses on hash mismatch', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-rpl-hash', 'text'));
  const rw1Id = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-rpl-hash'),
  });

  await s.items.update(orig.id, {
    contentHash: 'h-rw-rpl-hash-new', title: 'T rw-rpl-hash', body: 'new text',
    original: { bytes: enc('new text'), truncated: false },
  });

  // try to replace with wrong hash (stale rewrite, but bad hash)
  await expect(s.rewrites.replace(rw1Id, {
    title: 'Clean v2', body: 'clean v2',
    rewrite: rw(orig.id, 'wrong-hash'),
  })).rejects.toThrow('content changed since the rewrite was built');
  await s.close();
});

test('undo restores extra.enrich deep-equal', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-undo-deep', 'text'));
  // set summarize FIRST, then category — setCategory uses jsonb_set so it doesn't clobber summarize
  await s.items.mergeExtra(orig.id, { enrich: { summarize: { title: 'Sum', summary: 's', tags: ['money'], by_person: true } } });
  await s.items.setCategory(orig.id, 'finance', {}, 'owner');
  const origBefore = await s.items.internal(orig.id);
  const enrichBefore = (origBefore!.extra as any).enrich;

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-undo-deep'),
  });

  await s.rewrites.undo(rwId);
  const origAfter = await s.items.internal(orig.id);
  const enrichAfter = (origAfter!.extra as any).enrich;
  expect(enrichAfter.categorize.by_person).toBe(enrichBefore.categorize.by_person);
  expect(enrichAfter.categorize.category).toBe(enrichBefore.categorize.category);
  expect(enrichAfter.summarize.tags).toEqual(enrichBefore.summarize.tags);
  expect(enrichAfter.summarize.by_person).toBe(true);
  await s.close();
});

test('removeKey then same key arriving stays archived (replaced)', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-rearrive', 'text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-rearrive'),
  });

  // upstream removes the key
  await s.items.removeKey('link', 'rw-rearrive');

  // upstream sends the same key again — it's found by findKey, then update() fires
  const found = await s.items.store(item('rw-rearrive', 'text'));
  expect(found.id).toBe(orig.id);
  expect(found.created).toBe(false);

  // simulate connector update (same content hash → no change)
  await s.items.update(orig.id, {
    contentHash: 'h-rw-rearrive', title: 'T rw-rearrive', body: 'text',
    original: { bytes: enc('text'), truncated: false },
  });

  // the original must still be archived
  const after = await s.items.internal(orig.id);
  expect(after!.archived_at).not.toBeNull();
  expect(after!.extra.replaced_by).toBeDefined();
  await s.close();
});

test('source removeWithCleanup preserves both items and materializes shares', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'removable', connector: 'link', settings: {}, owner: 'owner',
    visibility: 'private', external_models: false, accepts_research: false,
    enrichers: null, priority: 0,
  });
  await s.access.upsertPrincipal({ name: 'grp-tok', user_name: 'grp-user', role: 'client', sees_private: false, may_research: false });
  await s.groups.create('src-grp', 'Group for source test', 'owner');
  await s.groups.addMember('src-grp', 'grp-tok', 'owner');
  await s.groups.shareSource('removable', 'src-grp', 'owner');

  const orig = await s.items.store(item('rw-src-rm', 'text', { source: 'removable' }));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-src-rm'),
  });

  // remove the source
  const result = await s.sources.removeWithCleanup('removable', 'owner');
  expect(result.removed).toBe(true);

  // both items survive
  const origAfter = await s.items.internal(orig.id);
  expect(origAfter).not.toBeNull();
  const rwAfter = await s.items.internal(rwId);
  expect(rwAfter).not.toBeNull();

  // source_shares → item_shares materialized for both
  const origShares = await s.db.query<any>(`select group_name from item_shares where item_id=$1`, [orig.id]);
  expect(origShares.rows.length).toBeGreaterThanOrEqual(1);
  const rwShares = await s.db.query<any>(`select group_name from item_shares where item_id=$1`, [rwId]);
  expect(rwShares.rows.length).toBeGreaterThanOrEqual(1);

  // external_models=false stamped on both
  expect((origAfter!.extra as any)?.ingest?.external_models).toBe(false);
  expect((rwAfter!.extra as any)?.ingest?.external_models).toBe(false);
  await s.close();
});

test('external_models=false source: resummarize skips the rewrite', async () => {
  const s = await db.open();
  await s.sources.ensure({
    name: 'noext', connector: 'link', settings: {}, owner: 'owner',
    visibility: 'private', external_models: false, accepts_research: false,
    enrichers: null, priority: 0,
  });

  const orig = await s.items.store(item('rw-noext', 'text', { source: 'noext' }));
  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-noext'),
  });

  // set a summary so it's eligible for staleSummaries
  await s.items.mergeExtra(rwId, { enrich: { summarize: { title: 'Old', summary: 's', tags: [], instruction: 'summarize@1' } } });

  // staleSummaries checks s.external_models via join — with false it must return nothing
  const eligible = await s.items.staleSummaries('summarize@2', { source: 'noext' });
  const rwEligible = eligible.find(e => Number(e.id) === rwId);
  expect(rwEligible).toBeUndefined();
  await s.close();
});

test('rewrite carries extra.ingest from original', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-ingest', 'text'));
  await s.items.mergeExtra(orig.id, { ingest: { external_models: false, by: 'user' } });

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-ingest'),
  });

  const rwAfter = await s.items.internal(rwId);
  expect((rwAfter!.extra as any).ingest?.external_models).toBe(false);
  expect((rwAfter!.extra as any).ingest?.by).toBe('user');
  await s.close();
});

test('rewrite of junk original gets route content', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-junk', 'junk text'));
  await s.items.setRoute(orig.id, 'ignore', {});

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-junk'),
  });

  const rwAfter = await s.items.internal(rwId);
  expect(rwAfter!.route).toBe('content');
  await s.close();
});

test('rewrite of unclear original gets route content', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-unclear', 'unclear text'));
  await s.items.setRoute(orig.id, 'unclear', {});

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-unclear'),
  });

  const rwAfter = await s.items.internal(rwId);
  expect(rwAfter!.route).toBe('content');
  await s.close();
});

test('rewrite of normal-route original inherits the route', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-route', 'important text'));
  await s.items.setRoute(orig.id, 'content', { reason: 'good' });

  const rwId = await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-route'),
  });

  const rwAfter = await s.items.internal(rwId);
  expect(rwAfter!.route).toBe('content');
  await s.close();
});

test('restoreRemoved refuses when item has replaced_by', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-restore-block', 'text'));
  await s.rewrites.create(orig.id, {
    title: 'Clean', body: 'clean',
    rewrite: rw(orig.id, 'h-rw-restore-block'),
  });

  // set removed_upstream on the already-archived original (simulating the edge case)
  await s.db.query(`update items set extra = extra || '{"removed_upstream":"2026-01-01"}'::jsonb where id=$1`, [orig.id]);

  const restored = await s.items.restoreRemoved(orig.id, 'h-rw-restore-block');
  expect(restored).toBe(false);

  const after = await s.items.internal(orig.id);
  expect(after!.archived_at).not.toBeNull();
  await s.close();
});

test('replace with again: the current rewrite rewritten from its own text; its chat thread and notes move, then back on undo', async () => {
  const s = await db.open();
  const orig = await s.items.store(item('rw-again', 'original text'));
  const rw1 = await s.rewrites.create(orig.id, { title: 'Clean', body: 'clean v1', rewrite: rw(orig.id, 'h-rw-again') });
  await s.items.setUserState('owner', rw1, { starred: true });
  const pair = await s.chat.addPair(rw1, 'owner', 'summarize', 'Summarize', { text: 'A summary.', cost_usd: 0.001 });
  const note = await s.items.store(item('rw-again-note', 'A summary.', { kind: 'note', source: 'note', parentId: rw1, extra: { chat_of: { item: rw1, turn: pair.turn.id } } }));
  const other = await s.items.store(item('rw-again-child', 'a child', { kind: 'note', source: 'note', parentId: rw1 }));
  const h1 = (await s.items.internal(rw1))!.content_hash;

  // not stale: the old path still refuses; again needs the text the job read
  await expect(s.rewrites.replace(rw1, { title: 'Clean', body: 'v2', rewrite: rw(orig.id, 'h-rw-again') })).rejects.toThrow('rewrite is not stale');
  await expect(s.rewrites.replace(rw1, { title: 'Clean', body: 'v2', rewrite: rw(orig.id, 'h-rw-again') }, [], { again: { fromHash: 'other' } })).rejects.toThrow('the rewrite changed');

  const rw2 = await s.rewrites.replace(rw1, { title: 'Clean', body: 'clean v2, much smaller', rewrite: rw(orig.id, 'h-rw-again', { length: 'very-short' }) }, [], { again: { fromHash: h1 } });
  expect(await s.items.internal(rw1)).toBeNull();
  const o2 = (await s.items.internal(orig.id))!;
  expect(o2.archived_at).not.toBeNull();
  expect(o2.extra.replaced_by).toBe(rw2);
  expect((await s.items.internal(rw2))!.source_key).toBe(`rewrite:${orig.id}`);
  expect((await s.items.userState('owner', rw2)).starred).toBe(true);
  expect((await s.chat.thread(rw2, 'owner')).map(t => t.id)).toEqual([pair.user_turn.id, pair.turn.id]);
  const n2 = (await s.items.internal(note.id))!;
  expect(n2.parent_id).toBe(rw2);
  expect(n2.extra.chat_of).toEqual({ item: rw2, turn: pair.turn.id });
  expect((await s.items.internal(other.id))!.parent_id).toBe(rw2);
  // an id that is no longer the current rewrite is refused (a race lost)
  await expect(s.rewrites.replace(rw1, { title: 'Clean', body: 'v3', rewrite: rw(orig.id, 'h-rw-again') }, [], { again: { fromHash: h1 } })).rejects.toThrow('rewrite not found');

  // the original no longer names it as its rewrite: refused under the lock, nothing changes
  await s.db.query(`update items set extra = jsonb_set(extra, '{replaced_by}', '0'::jsonb) where id=$1`, [orig.id]);
  const h2 = (await s.items.internal(rw2))!.content_hash;
  await expect(s.rewrites.replace(rw2, { title: 'Clean', body: 'v4', rewrite: rw(orig.id, 'h-rw-again') }, [], { again: { fromHash: h2 } })).rejects.toThrow('it is not the current rewrite');
  expect((await s.items.internal(rw2))!.body).toBe('clean v2, much smaller');
  await s.db.query(`update items set extra = jsonb_set(extra, '{replaced_by}', to_jsonb($2::bigint)) where id=$1`, [orig.id, rw2]);

  // undo: the original is back with the thread and the notes
  expect(await s.rewrites.undo(rw2)).toBe(orig.id);
  expect(await s.items.internal(rw2)).toBeNull();
  expect((await s.items.internal(orig.id))!.archived_at).toBeNull();
  expect((await s.chat.thread(orig.id, 'owner')).length).toBe(2);
  const n3 = (await s.items.internal(note.id))!;
  expect(n3.parent_id).toBe(orig.id);
  expect(n3.extra.chat_of).toEqual({ item: orig.id, turn: pair.turn.id });
  expect((await s.items.internal(other.id))!.parent_id).toBe(orig.id);
  await s.close();
});
