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
  expect(rwItem!.source).toBe('rewrite');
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
