// Ingest tests (Ingest.md steps; parts of M2, M3, M9.1 acceptance that need no model).
import { test, expect, afterAll } from 'bun:test';
import type { Store } from '../storage/db';
import { sharedStore } from '../test/db';
const db = sharedStore();
afterAll(() => db.close());
import { ingest, ingestRemoval, rescan } from './ingest';
import { adminPrincipal, type Candidate, type Principal, type SourcePolicy } from '../core/model';

const admin = adminPrincipal('owner');
const enc = (s: string) => new TextEncoder().encode(s);
const note: SourcePolicy = { name: 'note', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
const mail: SourcePolicy = { name: 'mail', owner: 'owner', visibility: 'private', externalModels: false, acceptsResearch: true };
const cand = (key: string, text: string, over: Partial<Candidate> = {}): Candidate =>
  ({ kind: 'note', source: 'note', sourceKey: key, title: text.split('\n')[0], text, original: enc(text), ...over });
const opts = { maxOriginalBytes: 1024 };
const steps = async (s: Store, id: number) => (await s.jobs.ofItem(id)).map(j => j.step).sort();
const CANARY = 'sk-' + 'canaryCANARY0123456789abcdefXYZ';

test('a trusted item from a source with external models gets free work and triage', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('n1', 'plain note'), note, opts);
  expect(r.status).toBe('stored');
  expect(await steps(s, r.id!)).toEqual(['free', 'triage']);
  expect((await s.items.get(admin, r.id!))?.route).toBeNull();
  await s.close();
});

test('external models off: route content at ingest, no paid job', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('m1', 'a mail', { source: 'mail', kind: 'mail' }), mail, opts);
  expect(await steps(s, r.id!)).toEqual(['free']);
  expect((await s.items.get(admin, r.id!))?.route).toBe('content');
  await s.close();
});

test('an untrusted item costs no paid job', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('u1', 'x', { trust: 'untrusted' }), note, opts);
  expect(await steps(s, r.id!)).toEqual(['free']);
  await s.close();
});

test('same key twice: one item; same content under another key: a duplicate, no jobs', async () => {
  const s = await db.open();
  const a = await ingest(s, cand('k', 'same text'), note, opts);
  expect((await ingest(s, cand('k', 'same text'), note, opts)).status).toBe('unchanged');
  const d = await ingest(s, cand('k2', 'same text'), note, opts);
  expect(d).toEqual({ status: 'duplicate', id: a.id });
  expect(await s.items.count(admin)).toBe(1);
  expect((await ingest(s, cand('k2', 'same text'), note, opts)).status).toBe('unchanged');
  await s.close();
});

test('an update adds an original; unchanged content starts nothing; a different sender is refused', async () => {
  const s = await db.open();
  const a = await ingest(s, cand('f', 'v1', { author: 'p@x' }), note, opts);
  const j = await s.jobs.lease(60); await s.jobs.finish(j!.id, {});
  const j2 = await s.jobs.lease(60); await s.jobs.finish(j2!.id, {});
  await s.items.setRoute(a.id!, 'content', {});
  const u = await ingest(s, cand('f', 'v2', { author: 'p@x' }), note, opts);
  expect(u.status).toBe('updated');
  expect((await s.items.originals(admin, a.id!)).length).toBe(2);
  expect((await s.jobs.counts()).ready).toBe(2); // free + enrich re-run
  expect((await ingest(s, cand('f', 'v3', { author: 'other@y' }), note, opts)).status).toBe('refused');
  await s.close();
});

test('size cap: a large original is kept truncated and says so', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('big', 'x'.repeat(5000)), note, opts);
  const o = await s.items.originals(admin, r.id!);
  expect(o[0]).toMatchObject({ size: 1024, truncated: true });
  await s.close();
});

test('a canary is masked in body and search, the original is unchanged and the item held', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('c', `my key ${CANARY} here`), note, opts);
  expect(r.held).toBe(true);
  const it = await s.items.get(admin, r.id!);
  expect(it?.body).not.toContain(CANARY);
  expect(it?.held).toBe(true);
  expect(await steps(s, r.id!)).toEqual(['free']); // held: no model
  expect((await s.items.searchText(admin, CANARY)).length).toBe(0);
  expect(new TextDecoder().decode((await s.items.originalBytes(admin, r.id!))!)).toContain(CANARY);
  const client: Principal = { name: 't', user: 'owner', role: 'client', seesPrivate: true, mayResearch: false };
  expect(await s.items.get(client, r.id!)).toBeNull();
  await s.close();
});

test('research marker: queued with the right, suggested without, refused where not accepted', async () => {
  const s = await db.open();
  const a = await ingest(s, cand('r1', 'research: widgets', { researchMarker: true }), note, { ...opts, by: admin });
  expect(a.research).toBe('queued');
  expect(await steps(s, a.id!)).toContain('research');
  const client: Principal = { name: 'mcp1', user: 'owner', role: 'client', seesPrivate: false, mayResearch: false };
  const b = await ingest(s, cand('r2', 'research: gadgets', { researchMarker: true }), note, { ...opts, by: client });
  expect(b.research).toBe('suggested');
  expect(await steps(s, b.id!)).not.toContain('research');
  const c = await ingest(s, cand('r3', 'research: x', { researchMarker: true, source: 'mail', kind: 'mail' }), mail, opts);
  expect(c.research).toBe('not-allowed');
  expect(c.reason).toMatch(/external models/);
  await s.close();
});

test('research-made items inherit owner and visibility, get no triage and no research', async () => {
  const s = await db.open();
  const req = await ingest(s, cand('q', 'research: z', { researchMarker: true }), { ...note, owner: 'u2' }, { ...opts, by: admin });
  const ref = await ingest(s, cand('https://ex.test/a', 'page text research: y', { kind: 'page', source: 'research', inheritFrom: req.id, researchMarker: true }), note, opts);
  const it = await s.items.internal(ref.id!);
  expect(it?.owner).toBe('u2');
  expect(it?.route).toBe('content');
  expect(await steps(s, ref.id!)).toEqual(['enrich', 'free']);
  await s.close();
});

test('removal archives; rescan masks with new patterns at no cost', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('del', 'bye'), note, opts);
  await ingestRemoval(s, 'note', 'del');
  expect(await s.items.count(admin)).toBe(0);
  await s.db.query(`update items set body=$1, patterns_version=0 where id=$2`, [`late ${CANARY}`, r.id]);
  expect(await rescan(s, 1)).toBe(1);
  expect((await s.items.internal(r.id!))?.body).not.toContain(CANARY);
  expect((await s.items.internal(r.id!))?.held).toBe(true);
  await s.close();
});

test('M4: ingest knows no upstream connector (static boundary)', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const src = readFileSync(join(import.meta.dir, 'ingest.ts'), 'utf8');
  expect(src).not.toMatch(/from\s+['"][^'"]*connectors\//);
});

test('M39: research request is archived from arrival with only free+research jobs', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('req-ingest', 'research: whales', { researchMarker: true }), note, opts);
  expect(r.status).toBe('stored');
  expect(r.research).toBe('queued');

  const it = await s.items.internal(r.id!);
  expect(it!.archived_at).not.toBeNull();
  expect(it!.research_marker).toBe(true);

  const j = await steps(s, r.id!);
  expect(j).toEqual(['free', 'research']);
  expect(j).not.toContain('triage');
  expect(j).not.toContain('enrich');
  await s.close();
});

test('M39: research request not-allowed: archived, only free job, no research', async () => {
  const noResearch: SourcePolicy = { ...note, acceptsResearch: false };
  const s = await db.open();
  const r = await ingest(s, cand('req-no-research', 'research: blocked', { researchMarker: true }), noResearch, opts);
  expect(r.status).toBe('stored');
  expect(r.research).toBe('not-allowed');

  const it = await s.items.internal(r.id!);
  expect(it!.archived_at).not.toBeNull();

  const j = await steps(s, r.id!);
  expect(j).toEqual(['free']);
  await s.close();
});

test('M39: clearResearchMarker unarchives, clears marker, drops research job, sets route', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('req-clear-marker', 'research: dolphins', { researchMarker: true }), note, opts);
  expect(r.research).toBe('queued');
  expect((await s.items.internal(r.id!))!.archived_at).not.toBeNull();
  expect((await s.items.internal(r.id!))!.research_marker).toBe(true);
  // a research job should be queued
  const jobsBefore = (await s.jobs.ofItem(r.id!)).filter(j => j.step === 'research');
  expect(jobsBefore.length).toBe(1);
  expect(jobsBefore[0].state).toBe('ready');

  await s.items.clearResearchMarker(r.id!);

  const after = await s.items.internal(r.id!);
  expect(after!.archived_at).toBeNull();
  expect(after!.research_marker).toBe(false);
  expect(after!.route).toBe('content');
  expect((after!.extra as any).short_request).toBeUndefined();
  expect((after!.extra as any).research).toBeUndefined();
  // research job dropped
  const jobsAfter = (await s.jobs.ofItem(r.id!)).filter(j => j.step === 'research');
  expect(jobsAfter[0].state).toBe('dropped');
  await s.close();
});

test('M39: clearResearchMarker is a no-op on non-research item', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('req-clear-noop', 'just a normal note about dolphins and marine life'), note, opts);
  expect((await s.items.internal(r.id!))!.research_marker).toBe(false);

  await s.items.clearResearchMarker(r.id!);

  expect((await s.items.internal(r.id!))!.research_marker).toBe(false);
  await s.close();
});

test('M39: connector update of archived request does not unarchive it', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('req-update', 'research: sharks', { researchMarker: true }), note, opts);
  expect((await s.items.internal(r.id!))!.archived_at).not.toBeNull();

  // simulate connector update with changed content
  await s.items.update(r.id!, {
    contentHash: 'new-hash', title: 'research: sharks edited', body: 'edited text',
    original: { bytes: enc('edited text'), truncated: false },
  });

  expect((await s.items.internal(r.id!))!.archived_at).not.toBeNull();
  await s.close();
});

test('M39: researched page (non-pure) gets research-suggested route and enrichment, no triage', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('req-page-route', 'What is it?', {
    kind: 'page', researchMarker: true, url: 'https://example.org/page',
  }), note, opts);
  expect(r.status).toBe('stored');
  expect(r.research).toBe('queued');

  const it = await s.items.internal(r.id!);
  expect(it!.route).toBe('research-suggested');
  expect(it!.archived_at).toBeNull();

  const j = await steps(s, r.id!);
  expect(j).toContain('enrich');
  expect(j).toContain('research');
  expect(j).not.toContain('triage');
  await s.close();
});

test('M39: CLI note with marker and 0.58 score (item 474 shape) — no triage queued', async () => {
  const s = await db.open();
  const r = await ingest(s, cand('req-474', 'research: test topic for item 474', { researchMarker: true }), note, opts);
  expect(r.status).toBe('stored');
  expect(r.research).toBe('queued');

  const j = await steps(s, r.id!);
  expect(j).not.toContain('triage');
  expect(j).toEqual(['free', 'research']);

  const it = await s.items.internal(r.id!);
  expect(it!.archived_at).not.toBeNull();
  await s.close();
});

test('M39: toAsk skips items with research_marker', async () => {
  const s = await db.open();
  // create a normal unclear item
  const normal = await ingest(s, cand('ask-normal', 'unclear normal item'), note, opts);
  await s.items.setRoute(normal.id!, 'unclear', { by: 'test' });
  // create a research-marked item forced to unclear
  const marked = await ingest(s, cand('ask-marked', 'research: marked item', { researchMarker: true }), note, opts);
  await s.db.query(`update items set route='unclear', archived_at=null where id=$1`, [marked.id]);

  const ask = await s.items.toAsk(100);
  const ids = ask.map(a => a.id);
  expect(ids).toContain(normal.id!);
  expect(ids).not.toContain(marked.id!);
  await s.close();
});
