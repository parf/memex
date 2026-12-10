// Parity tests (M12 acceptance): one request gives the same result and the same refusal through the
// bus (a command to #memex) and through the local endpoint (HTTP, relayed by #memex/web over the bus).
// No admin operation is reachable by an agent, and an error answer carries no item content.
// A real core with a recording fake bus and an in-memory database; the gateway relays through
// core.command as #memex/web, the hop the live endpoint takes.
import { test, expect } from 'bun:test';
import { openTestStore } from '../test/db';
import { loadSettings } from '../core/config';
import { OPS } from '../access/access';
import { ingest } from '../ingest/ingest';
import { gateway, type Relay } from '../web/gateway';
import { Core, type CoreBus } from './core';

const S = loadSettings({ AGENT_BUS_NAME: '#memex@t', AGENT_BUS_CONFIG: JSON.stringify({ owner: 'owner' }) });

/** Only seeded item text holds these words; no request names them, so an error that shows one leaked content. */
const PUBLIC_MARK = 'zebrafish-quasar';
const PRIVATE_MARK = 'obsidian-walrus';

type Who = 'admin' | 'client' | 'agent';
const WHO: Who[] = ['admin', 'client', 'agent'];
/** The bus senders: a person is the admin; an agent with a client grant; an agent nobody granted anything. */
const SENDER: Record<Who, string> = { admin: 'parf', client: '#cli@t', agent: '#bot@t' };   // #bot@t: a D57 grant (below)

type Outcome = 'ok' | 'denied' | 'not-found' | 'bad-request';
const STATUS: Record<Outcome, number> = { ok: 200, denied: 403, 'not-found': 404, 'bad-request': 400 };

interface Answer { bus: string; status: number; body: any }

async function world() {
  const sent: { to: string; body: string }[] = [];
  const bus: CoreBus = {
    send: async (to, body) => { sent.push({ to, body }); return 'x'; },
    call: async () => { throw new Error('no bus'); },
    bigfileGet: async () => new Uint8Array(),
  };
  const core = await Core.open(S, bus, () => {}, await openTestStore());
  let n = 0;
  const command = (from: string, body: string) => core.command({ from, body, message_id: `m${++n}` });
  const relay: Relay = async (token_hash, surface, op, args) =>
    JSON.parse((await command(S.web, JSON.stringify({ token_hash, surface, op, args })))!);
  const http = gateway({ relay, allowedHosts: ['localhost'] });

  // the same role and scope on both paths: a token for the endpoint, a bus name for the bus
  const issue = async (name: string, role: string) => JSON.parse((await command('parf', `token issue ${name} ${role}`))!).token as string;
  const token: Record<Who, string> = { admin: await issue('boss', 'admin'), client: await issue('cli-client', 'client'), agent: await issue('bot-agent', 'agent') };
  await core.store.access.upsertPrincipal({ name: SENDER.client, user_name: 'owner', role: 'client', sees_private: false, may_research: false });
  await issue('feeds', 'reader');   // a principal for the scope rows to change

  const seed = async (key: string, visibility: 'public' | 'private', text: string) => (await ingest(core.store, {
    kind: 'note', source: `${key}-src`, sourceKey: key, title: text, text, original: new TextEncoder().encode(text),
  }, { name: `${key}-src`, owner: 'owner', visibility, externalModels: false, acceptsResearch: false }, { maxOriginalBytes: 1e6 })).id!;
  const pub = await seed('pub', 'public', `${PUBLIC_MARK} tea notes`);
  const priv = await seed('priv', 'private', `${PRIVATE_MARK} tea ledger`);
  // one finished research run on the public item: a private report, one public and one private reference
  const ref = await seed('ref', 'public', `${PUBLIC_MARK} reference page`);
  const run = await core.store.runs.start(pub, 'owner', 'manual', 'tea', 'link');
  await core.store.runs.finish(run, 'done', priv, [{ item_id: ref, url: 'https://a.example.org/tea' }, { item_id: priv, url: 'https://b.example.org/ledger' }]);
  // the bus agent acts by a grant (D57): --add, and a group with the two public items, which the token agent sees as public
  await core.store.groups.create('readers', '', 'owner');
  for (const id of [pub, ref]) await core.store.groups.shareItem(id, 'readers', 'owner');
  await core.store.access.setGrant(SENDER.agent, 'owner', { groups: ['readers'], add: true, research: false }, 'owner');
  sent.length = 0;

  /** One request through both doors, the surface pinned so nothing differs but the path. */
  const ask = async (who: Who, op: string, args: Record<string, unknown>): Promise<Answer> => {
    const before = sent.length;
    const answer = await command(SENDER[who], JSON.stringify({ method: op, ...args, surface: 'cli' }));
    // the answer is the handler's return value (the runtime replies with it on the return route);
    // the core sends the requester nothing on the side
    expect(typeof answer).toBe('string');
    expect(sent.slice(before).filter(m => m.to === SENDER[who])).toEqual([]);
    const res = await viaHttp(who, op, args);
    return { bus: answer!, ...res };
  };
  const viaBus = (who: Who, op: string, args: Record<string, unknown>) => command(SENDER[who], JSON.stringify({ method: op, ...args, surface: 'cli' }));
  const viaHttp = async (who: Who, op: string, args: Record<string, unknown>) => {
    const res = await http(new Request(`http://localhost/api/${op}`, {
      method: 'POST', body: JSON.stringify(args),
      headers: { host: 'localhost', authorization: `Bearer ${token[who]}`, 'x-memex-surface': 'cli' },
    }));
    return { status: res.status, body: await res.json() as any };
  };
  return { core, sent, pub, priv, ref, run, ask, viaBus, viaHttp };
}
type World = Awaited<ReturnType<typeof world>>;

/** The two answers say the same thing: the same data, or the same refusal text. */
function expectSame(label: string, bus: string, status: number, body: any, want: Outcome, norm: (v: unknown) => unknown = v => v) {
  const where = `${label}: expected ${want}; bus=${bus.slice(0, 200)} http=${status} ${JSON.stringify(body).slice(0, 200)}`;
  expect(status, where).toBe(STATUS[want]);
  if (want === 'ok') {
    expect(body.ok, where).toBe(true);
    expect(bus.startsWith('error:'), where).toBe(false);
    expect(norm(JSON.parse(bus)), where).toEqual(norm(body.data));
  } else {
    expect(body, where).toMatchObject({ ok: false, error: want });
    expect(bus, where).toBe(`error: ${body.message}`);
    for (const mark of [PUBLIC_MARK, PRIVATE_MARK]) {
      expect(bus.includes(mark), `${label}: bus error shows item text`).toBe(false);
      expect(JSON.stringify(body).includes(mark), `${label}: http error shows item text`).toBe(false);
    }
  }
}

interface Row { name: string; op: string; args: (w: World, who: Who) => Record<string, unknown>; want: Record<Who, Outcome> }
const all = (o: Outcome): Record<Who, Outcome> => ({ admin: o, client: o, agent: o });
const adminOnly: Record<Who, Outcome> = { admin: 'ok', client: 'denied', agent: 'denied' };

/** Requests that change nothing, or are refused: both doors of one core, compared exactly. */
const READS: Row[] = [
  { name: 'get a public item', op: 'get', args: w => ({ id: w.pub }), want: all('ok') },
  { name: 'get a private item', op: 'get', args: w => ({ id: w.priv }), want: { admin: 'ok', client: 'not-found', agent: 'not-found' } },
  { name: 'get a missing item', op: 'get', args: () => ({ id: 999999 }), want: all('not-found') },
  { name: 'get without an id', op: 'get', args: () => ({}), want: all('bad-request') },
  { name: 'search', op: 'search', args: () => ({ q: 'tea' }), want: all('ok') },
  { name: 'search without words', op: 'search', args: () => ({}), want: all('bad-request') },
  { name: 'feed', op: 'feed', args: () => ({ order: 'newest', limit: 10 }), want: all('ok') },
  { name: 'runs of a public item', op: 'runs', args: w => ({ id: w.pub }), want: all('ok') },
  { name: 'runs of a private item', op: 'runs', args: w => ({ id: w.priv }), want: { admin: 'ok', client: 'not-found', agent: 'not-found' } },
  { name: 'facets', op: 'facets', args: () => ({}), want: all('ok') },
  { name: 'an unknown operation', op: 'frobnicate', args: () => ({}), want: all('bad-request') },
  { name: 'add without text', op: 'add', args: () => ({}), want: all('bad-request') },
  // writes and admin operations that fail: the admin on its arguments, the others on the missing right
  { name: 'mark (refused)', op: 'mark', args: w => ({ id: w.pub }), want: { admin: 'bad-request', client: 'denied', agent: 'denied' } },
  { name: 'token issue (refused)', op: 'token', args: () => ({ action: 'issue', name: 'sneak', role: 'upstream' }), want: { admin: 'bad-request', client: 'denied', agent: 'denied' } },
  { name: 'scope (refused)', op: 'scope', args: () => ({ name: 'nobody-here', sees_private: true }), want: { admin: 'not-found', client: 'denied', agent: 'denied' } },
  { name: 'limit (refused)', op: 'limit', args: () => ({ usd: 5000 }), want: { admin: 'bad-request', client: 'denied', agent: 'denied' } },
  { name: 'setcategories (refused)', op: 'setcategories', args: () => ({ yaml: 'a: one\na: two\n' }), want: { admin: 'bad-request', client: 'denied', agent: 'denied' } },
];

/** Requests that change state: the same sequence on two identically seeded cores, one per door. */
const WRITES: Row[] = [
  { name: 'add', op: 'add', args: (_w, who) => ({ text: `parity note about oolong by ${who}`, add_id: `parity-${who}` }), want: all('ok') },
  { name: 'add again (same add id)', op: 'add', args: (_w, who) => ({ text: `parity note about oolong by ${who}`, add_id: `parity-${who}` }), want: all('ok') },
  { name: 'mark read', op: 'mark', args: w => ({ id: w.pub, read: true, starred: true }), want: adminOnly },
  { name: 'token issue', op: 'token', args: () => ({ action: 'issue', name: 'new-reader', role: 'reader', label: 'parity' }), want: adminOnly },
  { name: 'scope', op: 'scope', args: () => ({ name: 'feeds', sees_private: true }), want: adminOnly },
  { name: 'limit', op: 'limit', args: () => ({ usd: 3 }), want: adminOnly },
  { name: 'setcategories', op: 'setcategories', args: () => ({ yaml: 'tea: Tea and infusions\n' }), want: adminOnly },
  { name: 'get after the writes', op: 'get', args: w => ({ id: w.pub }), want: all('ok') },
  { name: 'feed after the writes', op: 'feed', args: () => ({ order: 'newest', limit: 10 }), want: all('ok') },
];

/** What differs between two cores by construction: clock stamps, the random token and its random id. Nothing else. */
const VOLATILE = new Set(['created_at', 'updated_at', 'token']);
function normalize(v: unknown, key = ''): unknown {
  if (VOLATILE.has(key)) return typeof v;
  if (Array.isArray(v)) return v.map(x => normalize(x));
  if (v && typeof v === 'object') {
    const issued = 'token' in v;   // a token answer: {token, id}, both random
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, issued && k === 'id' ? typeof x : normalize(x, k)]));
  }
  return v;
}

test('reads and refusals: the bus and the local endpoint answer alike for admin, client and agent', async () => {
  const w = await world();
  for (const row of READS) for (const who of WHO) {
    const a = await w.ask(who, row.op, row.args(w, who));
    expectSame(`${row.name} as ${who}`, a.bus, a.status, a.body, row.want[who]);
  }
  // the reads were not empty on both sides: each role found what it may see, and only that
  for (const who of WHO) {
    const hits = JSON.stringify((await w.ask(who, 'search', { q: 'tea' })).body.data);
    expect(hits.includes(PUBLIC_MARK), `${who} finds the public item`).toBe(true);
    expect(hits.includes(PRIVATE_MARK), `${who} and the private item`).toBe(who === 'admin');
  }
  // the runs answers were not empty either: everyone gets the run, a narrower scope gets less of it
  for (const who of WHO) {
    const a = await w.ask(who, 'runs', { id: w.pub });
    expect(JSON.parse(a.bus)).toEqual(a.body.data);
    const full = who === 'admin';
    expect(a.body.data).toMatchObject([{ id: w.run, item_id: w.pub, state: 'done', report_item: full ? w.priv : null }]);
    expect(a.body.data[0].refs.map((r: { item_id: number }) => r.item_id), `${who}'s references`).toEqual(full ? [w.ref, w.priv] : [w.ref]);
    expect(JSON.stringify(a.body.data).includes('b.example.org'), `${who} and the private reference's address`).toBe(full);
  }
  // the refused changes changed nothing
  expect(await w.core.store.getMeta('categories')).toBeNull();
  expect(await w.core.store.access.principal('sneak')).toBeNull();
  await w.core.close();
});

test('writes: the same sequence through each door leaves the same answers', async () => {
  const viaBus = await world(); const viaHttp = await world();
  expect([viaBus.pub, viaBus.priv, viaBus.ref, viaBus.run]).toEqual([viaHttp.pub, viaHttp.priv, viaHttp.ref, viaHttp.run]);
  for (const who of WHO) for (const row of WRITES) {
    const bus = await viaBus.viaBus(who, row.op, row.args(viaBus, who));
    const res = await viaHttp.viaHttp(who, row.op, row.args(viaHttp, who));
    expect(typeof bus).toBe('string');
    expectSame(`${row.name} as ${who}`, bus!, res.status, res.body, row.want[who], normalize);
  }
  // each role's add stored a note of its own, and the admin sees the same notes through both doors
  const bus = await viaBus.viaBus('admin', 'feed', { order: 'newest', limit: 20 });
  const res = await viaHttp.viaHttp('admin', 'feed', { order: 'newest', limit: 20 });
  expectSame('the admin feed after every role wrote', bus!, res.status, res.body, 'ok', normalize);
  for (const who of WHO) expect(bus!.includes(`oolong by ${who}`), `${who}'s note is stored`).toBe(true);
  // both cores ended in the same state
  for (const w of [viaBus, viaHttp]) {
    expect(await w.core.store.getMeta('categories')).toBe(JSON.stringify({ tea: 'Tea and infusions' }));
    expect(await w.core.store.getMeta('daily_usd')).toBe('3');
    expect(await w.core.store.access.principal('feeds')).toMatchObject({ sees_private: true });
  }
  await viaBus.core.close(); await viaHttp.core.close();
});

test('no admin operation is reachable by an agent or a client, through either door', async () => {
  const w = await world();
  const admin = Object.keys(OPS).filter(op => OPS[op].length === 1 && OPS[op][0] === 'admin');
  for (const op of ['mark', 'token', 'scope', 'limit', 'setcategories', 'purge', 'route', 'source', 'backup', 'audit']) expect(admin).toContain(op);
  for (const op of admin) for (const who of ['agent', 'client'] as Who[]) {
    const a = await w.ask(who, op, { id: w.priv });
    expectSame(`${op} as ${who}`, a.bus, a.status, a.body, 'denied');
    expect(a.body.message).toBe(`${op} is not allowed for ${who}`);
  }
  // nothing happened to the item the refused requests named
  const left = await w.core.store.db.query<{ archived_at: unknown; route: string }>(`select archived_at, route from items where id=$1`, [w.priv]);
  expect(left.rows).toEqual([{ archived_at: null, route: 'content' }]);
  await w.core.close();
});
