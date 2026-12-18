// Tests for `mmx admin enrich-missing [--source s] [--yes]` and source external_models off -> on notice.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore } from '../test/db';
import { loadSettings } from '../core/config';
import { Core, type CoreBus } from '../bus/core';
import { handleExecutorMessage, type Doors } from '../bus/executor';
import { cliRequest, format } from '../cli/cli';
import { gateway, type Relay } from '../web/gateway';
import { WebUi } from '../web/ui';
import { ingest } from '../ingest/ingest';
import type { Principal, SourcePolicy } from '../core/model';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });
const nobus: CoreBus = {
  send: async () => 'x',
  call: async () => { throw new Error('no bus'); },
  bigfileGet: async () => new Uint8Array(),
};
const admin: Principal = { name: 'parf', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
const client: Principal = { name: 'guest', user: 'guest', role: 'client', seesPrivate: false, mayResearch: false };
const enc = (s: string) => new TextEncoder().encode(s);
const vec = (seed = 0.1) => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : seed * ((i % 7) + 1) * 0.01));

const db = sharedStore();
afterAll(() => db.close());

function makeDoors(): Doors {
  return {
    async chat() {
      return {
        text: JSON.stringify({ title: 'Enriched Title', summary: 'Clean enriched summary.', tags: ['realty', 'lease'] }),
        citations: [],
        cost: 0.001,
        model: S.textModel,
        messageId: 'm1',
      };
    },
    async embed(_model, texts) {
      return { vectors: texts.map((_, i) => vec(0.1 + i * 0.05)), cost: 0.0001, model: S.embedModel, messageId: 'e1' };
    },
    async fetch() { throw new Error('no fetch'); },
    async decide() { throw new Error('no decide'); },
  };
}

test('enrich-missing: off -> skipped -> on (notice, no auto-queue) -> dry-run -> --yes -> enrich+digest+link -> idempotent', async () => {
  const store = await db.open();
  const sent: { id: string; to: string; topic: string; body: string }[] = [];
  let seq = 0;
  const bus: CoreBus = {
    async send(to, body, o) {
      const id = `msg-${++seq}`;
      sent.push({ id, to, topic: o?.topic ?? '', body });
      return id;
    },
    async call() { throw new Error('no call'); },
    async bigfileGet() { return new Uint8Array(); },
  };
  const core = await Core.open(S, bus, () => {}, store);

  // 1. Source with external_models = false
  await store.sources.ensure({
    name: 'realty-doc', connector: 'folder', settings: { root: '/app/realty/doc' },
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });
  const offPol: SourcePolicy = { name: 'realty-doc', owner: 'owner', visibility: 'public', externalModels: false, acceptsResearch: false };

  // Item A: ingested while external_models=false (never queued for enrich)
  const itemA = await ingest(store, {
    kind: 'file', source: 'realty-doc', sourceKey: 'a.md', title: 'Building A',
    text: 'Commercial property details for Building A.', original: enc('Building A'),
  }, offPol, { maxOriginalBytes: 1e6, by: admin });
  // Item B: ingested while external_models=false AND had an enrich job that skipped with external-models-off
  const itemB = await ingest(store, {
    kind: 'file', source: 'realty-doc', sourceKey: 'b.md', title: 'Building B',
    text: 'Lease agreement details for Building B.', original: enc('Building B'),
  }, offPol, { maxOriginalBytes: 1e6, by: admin });
  await store.jobs.add(itemB.id!, 'enrich');
  await core.worker.tick();
  await core.worker.tick();
  const jobB = (await store.db.query<{ state: string; result: any }>(`select state, result from jobs where item_id=$1 and step='enrich'`, [itemB.id])).rows[0];
  expect(jobB.state).toBe('done');
  expect(jobB.result?.skipped).toBe('external models are off for its source');
  expect(sent).toHaveLength(0); // nothing sent to external models while off

  // While source is off, dry-run sees 0
  const dryOff: any = await core.api.call(admin, 'enrichmissing', {}, 'cli');
  expect(dryOff.ok).toBe(true);
  expect(dryOff.data.items).toBe(0);

  // 2. Flip source external_models off -> on: reports count + command, does NOT auto-queue
  const flip: any = await core.api.call(admin, 'source', { action: 'set', name: 'realty-doc', external_models: true }, 'cli');
  expect(flip.ok).toBe(true);
  expect(flip.data.skipped_items).toBe(2);
  expect(flip.data.enrich_missing_command).toBe('mmx admin enrich-missing --source realty-doc --yes');
  const fmtFlip = format('source', flip.data);
  expect(fmtFlip).toContain('2 items skipped while external models were off');
  expect(fmtFlip).toContain('mmx admin enrich-missing --source realty-doc --yes');
  // No enrich jobs queued automatically
  const readyAfterFlip = (await store.db.query<{ cnt: string }>(`select count(*)::text cnt from jobs where step='enrich' and state in ('ready','running')`)).rows[0].cnt;
  expect(Number(readyAfterFlip)).toBe(0);

  // 3. Dry-run counts both items, reports cost, by_source, and by_reason
  const dryOn: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-doc' }, 'cli');
  expect(dryOn.ok).toBe(true);
  expect(dryOn.data.items).toBe(2);
  expect(dryOn.data.queued).toBe(0);
  expect(dryOn.data.cost_usd).toBeGreaterThan(0);
  expect(dryOn.data.by_source).toEqual({ 'realty-doc': 2 });
  expect(dryOn.data.by_reason['external models are off for its source']).toBe(1);
  expect(dryOn.data.by_reason['never queued']).toBe(1);
  const dryText = format('enrichmissing', dryOn.data);
  expect(dryText).toContain('2 items eligible');
  expect(dryText).toContain('by source: 2 realty-doc');
  expect(dryText).toContain('by reason:');
  expect(dryText).toContain('to apply: mmx admin enrich-missing --source realty-doc --yes');

  // 4. --yes queues both jobs (audited)
  const run1: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-doc', yes: true }, 'cli');
  expect(run1.ok).toBe(true);
  expect(run1.data.queued_now).toBe(2);
  const audit = await store.access.auditLog(10);
  expect(audit.some(e => e.op === 'enrichmissing')).toBe(true);

  // 5. Idempotency: re-run while queued queues nothing
  const run2: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-doc', yes: true }, 'cli');
  expect(run2.ok).toBe(true);
  expect(run2.data.items).toBe(0);
  expect(run2.data.queued).toBe(2);
  expect(run2.data.queued_now).toBe(0);

  // 6. Drive worker + executor through enrich -> digest + link
  const doors = makeDoors();
  for (let round = 0; round < 12; round++) {
    await core.worker.tick();
    const batch = sent.splice(0);
    for (const m of batch) {
      const role = m.to === S.triage ? 'triage' : m.to === S.enrich ? 'enrich' : 'research';
      const reply = await handleExecutorMessage(role, S.core, doors, { from: S.core, body: m.body, topic: m.topic, message_id: m.id }, S.embedModel);
      if (reply) await core.result({ from: m.to, body: reply, topic: m.topic, message_id: 'r-' + m.id });
    }
  }

  for (const id of [itemA.id!, itemB.id!]) {
    const it = await store.items.internal(id);
    expect((it?.extra as any)?.enrich?.summarize?.summary).toBe('Clean enriched summary.');
    const bodyChunks = await store.vectors.chunkInfo(id, 'body');
    expect(bodyChunks.length).toBeGreaterThan(0);
    const digestChunks = await store.vectors.chunkInfo(id, 'digest');
    expect(digestChunks.length).toBeGreaterThan(0);
    const linkJob = (await store.db.query<{ state: string }>(`select state from jobs where item_id=$1 and step='link'`, [id])).rows[0];
    expect(linkJob?.state).toBe('done');
  }

  // 7. After enrich completes, re-run finds 0 items
  const afterDone: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-doc' }, 'cli');
  expect(afterDone.ok).toBe(true);
  expect(afterDone.data.items).toBe(0);
  expect(afterDone.data.queued).toBe(0);

  await core.close();
});

test('enrich-missing: excludes flagged/archived/held/pure-request/off-source/pending-triage; denies client; CLI argv', async () => {
  const store = await db.open();
  const core = await Core.open(S, nobus, () => {}, store);

  await store.sources.ensure({
    name: 'on-src', connector: 'folder', settings: {},
    owner: 'owner', visibility: 'public', external_models: true, accepts_research: false, enrichers: null, priority: 0,
  });
  await store.sources.ensure({
    name: 'off-src', connector: 'folder', settings: {},
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });

  // Eligible item
  const good = await store.items.store({
    kind: 'file', source: 'on-src', sourceKey: 'good', contentHash: 'h-good',
    title: 'Good', body: 'Eligible body.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', original: { bytes: enc('good'), truncated: false },
  });
  // Excluded: noindex='manual'
  await store.items.store({
    kind: 'file', source: 'on-src', sourceKey: 'noix', contentHash: 'h-noix',
    title: 'Flagged', body: 'Noindex body.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', noindex: 'manual', original: { bytes: enc('noix'), truncated: false },
  });
  // Excluded: route='ignore'
  await store.items.store({
    kind: 'file', source: 'on-src', sourceKey: 'ign', contentHash: 'h-ign',
    title: 'Ignored', body: 'Junk.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'ignore', original: { bytes: enc('ign'), truncated: false },
  });
  // Excluded: archived
  const arch = await store.items.store({
    kind: 'file', source: 'on-src', sourceKey: 'arch', contentHash: 'h-arch',
    title: 'Archived', body: 'Old.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', original: { bytes: enc('arch'), truncated: false },
  });
  await store.items.archive(arch.id);
  // Excluded: held
  await store.items.store({
    kind: 'file', source: 'on-src', sourceKey: 'held', contentHash: 'h-held',
    title: 'Held', body: 'Secret.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', held: true, original: { bytes: enc('held'), truncated: false },
  });
  // Excluded: pure request (research_marker=true, kind='note', url=null)
  await store.items.store({
    kind: 'note', source: 'on-src', sourceKey: 'req', contentHash: 'h-req',
    title: 'Research request', body: 'research: something', owner: 'owner', visibility: 'public', trust: 'trusted',
    researchMarker: true, original: { bytes: enc('req'), truncated: false },
  });
  // Excluded: source external_models=false
  await store.items.store({
    kind: 'file', source: 'off-src', sourceKey: 'off', contentHash: 'h-off',
    title: 'Off source', body: 'Private.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', original: { bytes: enc('off'), truncated: false },
  });
  // Excluded: pending triage job
  await store.items.store({
    kind: 'file', source: 'on-src', sourceKey: 'tri', contentHash: 'h-tri',
    title: 'Pending triage', body: 'Waiting for triage.', owner: 'owner', visibility: 'public', trust: 'trusted',
    original: { bytes: enc('tri'), truncated: false },
  }, [{ step: 'triage' }]);
  // Eligible: research report (no source row, external_models not false)
  const report = await store.items.store({
    kind: 'report', source: 'research', sourceKey: 'rep-1', contentHash: 'h-rep-1',
    title: 'Research Report', body: 'Findings.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', extra: { ingest: { external_models: true } }, original: { bytes: enc('rep'), truncated: false },
  });

  // Only `good` and `report` are eligible
  const dry: any = await core.api.call(admin, 'enrichmissing', {}, 'cli');
  expect(dry.ok).toBe(true);
  expect(dry.data.items).toBe(2);
  expect(dry.data.by_source).toEqual({ 'on-src': 1, research: 1 });
  expect(good.id).toBeGreaterThan(0);
  expect(report.id).toBeGreaterThan(0);

  // Client is denied
  expect(await core.api.call(client, 'enrichmissing', {}, 'cli')).toMatchObject({ ok: false, error: 'denied' });
  expect(await core.api.call(client, 'enrichmissing', { yes: true }, 'cli')).toMatchObject({ ok: false, error: 'denied' });

  // CLI ADMIN_PASS_YES argv parsing
  expect(cliRequest(['admin', 'enrich-missing']).cmd).toEqual({ op: 'enrichmissing', args: {} });
  expect(cliRequest(['admin', 'enrich-missing', '--yes']).cmd).toEqual({ op: 'enrichmissing', args: { yes: true } });
  expect(cliRequest(['admin', 'enrich-missing', '--source', 'on-src', '--yes']).cmd).toEqual({ op: 'enrichmissing', args: { source: 'on-src', yes: true } });

  await core.close();
});

test('web Sources page: turning external_models off -> on shows skipped count and enrich-missing command without auto-queuing', async () => {
  const store = await db.open();
  const core = await Core.open(S, nobus, () => {}, store);
  const relay: Relay = (token_hash, surface, op, args) => core.relay(JSON.stringify({ token_hash, surface, op, args }));
  const ui = new WebUi(relay);
  const h = gateway({ relay, allowedHosts: ['localhost', '127.0.0.1'], ui: ui.handle });
  const tok = JSON.parse((await core.command({ from: 'parf', body: 'token issue boss admin', message_id: '1' }))!).token as string;
  const req = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', 'localhost:7377');
    if (init.method === 'POST' && !headers.has('origin')) headers.set('origin', 'http://localhost:7377');
    return h(new Request(`http://localhost:7377${path}`, { ...init, headers }));
  };
  const loginRes = await req('/login', {
    method: 'POST',
    body: new URLSearchParams({ token: tok }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const cookie = { cookie: loginRes.headers.get('set-cookie')!.split(';')[0] };

  await store.sources.ensure({
    name: 'realty-web', connector: 'folder', settings: { root: '/app/realty' },
    owner: 'owner', visibility: 'public', external_models: false, accepts_research: false, enrichers: null, priority: 0,
  });
  await store.items.store({
    kind: 'file', source: 'realty-web', sourceKey: 'w1.md', contentHash: 'h-w1',
    title: 'Doc 1', body: 'Skipped doc.', owner: 'owner', visibility: 'public', trust: 'trusted',
    route: 'content', extra: { ingest: { external_models: false } }, original: { bytes: enc('w1'), truncated: false },
  });

  const editHtml = await (await req('/sources/realty-web', { headers: cookie })).text();
  const csrf = editHtml.match(/action="\/sources\/realty-web"[^>]*><input type=hidden name=_f value="([^"]+)"/)![1];
  const saveRes = await req('/sources/realty-web', {
    method: 'POST',
    headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _f: csrf, external_models: 'yes' }),
  });
  expect(saveRes.status).toBe(303);
  expect(saveRes.headers.get('location')).toBe('/sources/realty-web?ext_skipped=1');

  const noticeHtml = await (await req('/sources/realty-web?ext_skipped=1', { headers: cookie })).text();
  expect(noticeHtml).toContain('data-mmx-ext-models-skipped');
  expect(noticeHtml).toContain('mmx admin enrich-missing --source realty-web --yes');
  // Still 0 enrich jobs queued automatically
  const jobsCount = (await store.db.query<{ cnt: string }>(`select count(*)::text cnt from jobs where step='enrich'`)).rows[0].cnt;
  expect(Number(jobsCount)).toBe(0);

  await core.close();
});

test('enrich-missing: re-run finds 0 when cleanSummary stored empty summary, by_person summary, cut=true, or unchanged skip', async () => {
  const store = await db.open();
  const sent: { id: string; to: string; topic: string; body: string }[] = [];
  let seq = 0;
  const bus: CoreBus = {
    async send(to, body, o) {
      const id = `msg-${++seq}`;
      sent.push({ id, to, topic: o?.topic ?? '', body });
      return id;
    },
    async call() { throw new Error('no call'); },
    async bigfileGet() { return new Uint8Array(); },
  };
  const core = await Core.open(S, bus, () => {}, store);

  await store.sources.ensure({
    name: 'realty-short', connector: 'folder', settings: {},
    owner: 'owner', visibility: 'public', external_models: true, accepts_research: false, enrichers: null, priority: 0,
  });

  // 1. Short item whose model summary repeats the title -> cleanSummary() stores summary: ""
  const shortItem = await store.items.store({
    kind: 'file', source: 'realty-short', sourceKey: 'short.md', contentHash: 'h-short',
    title: 'Lease Addendum 2026', body: 'Lease Addendum 2026',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    original: { bytes: enc('Lease Addendum 2026'), truncated: false },
  });

  // 2. Item already enriched with by_person + empty summary + body chunks (enrich.build skips as 'unchanged since the last run')
  const personItem = await store.items.store({
    kind: 'note', source: 'realty-short', sourceKey: 'person.md', contentHash: 'h-person',
    title: 'Personal Tag Only', body: 'Short personal note.',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    extra: { enrich: { summarize: { title: 'Personal Tag Only', summary: '', tags: ['kept'], by_person: 'owner' } } },
    original: { bytes: enc('Short personal note.'), truncated: false },
  });
  await store.vectors.putChunks(personItem.id, S.embedModel, 'h-person', [{ ord: 0, text: 'Short personal note.', vector: vec(0.2) }]);

  // 3. Item enriched with cut: true and empty summary + body chunks
  const cutItem = await store.items.store({
    kind: 'file', source: 'realty-short', sourceKey: 'cut.md', contentHash: 'h-cut',
    title: 'Huge Spec', body: 'Long text...',
    owner: 'owner', visibility: 'public', trust: 'trusted', route: 'content',
    extra: { enrich: { summarize: { title: 'Huge Spec', summary: '', tags: ['spec'], model: S.textModel, instruction: 'summarize@3', input_hash: 'h-cut', cut: true } } },
    original: { bytes: enc('Long text...'), truncated: false },
  });
  await store.vectors.putChunks(cutItem.id, S.embedModel, 'h-cut', [{ ord: 0, text: 'Long text...', vector: vec(0.3) }]);

  // Only shortItem is missing enrich initially
  const dry1: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-short' }, 'cli');
  expect(dry1.ok).toBe(true);
  expect(dry1.data.items).toBe(1);

  // Queue shortItem and run enrich with a title-repeating summary so cleanSummary() strips it to ""
  const run: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-short', yes: true }, 'cli');
  expect(run.ok).toBe(true);
  expect(run.data.queued_now).toBe(1);

  const repeatingDoors: Doors = {
    async chat() {
      return {
        text: JSON.stringify({ title: 'Lease Addendum 2026', summary: 'Lease Addendum 2026.', tags: ['lease'] }),
        citations: [], cost: 0.001, model: S.textModel, messageId: 'm-rep',
      };
    },
    async embed(_model, texts) {
      return { vectors: texts.map((_, i) => vec(0.1 + i * 0.05)), cost: 0.0001, model: S.embedModel, messageId: 'e-rep' };
    },
    async fetch() { throw new Error('no fetch'); },
    async decide() { throw new Error('no decide'); },
  };
  for (let round = 0; round < 6; round++) {
    await core.worker.tick();
    const batch = sent.splice(0);
    for (const m of batch) {
      const reply = await handleExecutorMessage('enrich', S.core, repeatingDoors, { from: S.core, body: m.body, topic: m.topic, message_id: m.id }, S.embedModel);
      if (reply) await core.result({ from: m.to, body: reply, topic: m.topic, message_id: 'r-' + m.id });
    }
  }

  // Confirm cleanSummary stored summary: "" alongside body vectors
  const afterShort = await store.items.internal(shortItem.id);
  expect((afterShort?.extra as any)?.enrich?.summarize?.summary).toBe('');
  expect((afterShort?.extra as any)?.enrich?.summarize?.title).toBe('Lease Addendum 2026');
  expect((await store.vectors.chunkInfo(shortItem.id, 'body')).length).toBeGreaterThan(0);

  // Re-run dry-run finds 0 items!
  const dry2: any = await core.api.call(admin, 'enrichmissing', { source: 'realty-short' }, 'cli');
  expect(dry2.ok).toBe(true);
  expect(dry2.data.items).toBe(0);
  expect(dry2.data.queued).toBe(0);

  await core.close();
});
