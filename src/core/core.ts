// memex/core (#memex): owns the database, ingests, runs the job queue and answers the bus (Core.md, Bus.md).
import { Bus, type Message } from 'ai-agent-bus-sdk';
import type { Settings } from './config.js';
import { Store } from '../storage/db.js';
import { mailToItem } from '../ingest/mail.js';
import { contentHash } from '../ingest/hash.js';
import { callAgent } from '../models/ai.js';

const MAX_ATTEMPTS = 3;
const HELP = `memex: your knowledge base. Commands (body text):
  add <text>            keep a note; a note starting with "research:" is researched
  research <topic>      research a topic now (paid, within the daily limit)
  search <words>        full-text search; returns ids, titles and snippets
  get <id>              one item with its body and linked items
  recent [n]            the newest items
  status                counts, jobs and today's spend
Mail sent to the connected mailbox arrives by itself.`;

export async function runCore(s: Settings): Promise<void> {
  const store = await Store.open(s.dataDir);
  const bus = Bus.connect({ expectName: s.name });
  const mailBus = Bus.connect({ expectName: s.name });
  const stop = new AbortController();
  let stopping = false;
  const log = (msg: string) => console.error(`${new Date().toISOString()} memex/core ${msg}`);

  // ---- ingest from the mail connector agent's inbox ----
  const mailHandler = async (m: Message): Promise<string | null> => {
    if (m.ask) return null;
    try {
      const it = await mailToItem(m.body, s.maxOriginalBytes);
      it.extra = { ...it.extra, bus_message_id: m.message_id, imap_subscription: m.tag ?? null };
      const r = await store.addItem(it);
      log(`mail ${r.created ? 'stored' : 'seen again'} item ${r.id}`);
      wake();
    } catch (e) {
      log(`mail not stored: ${(e as Error).message}`);
    }
    return null; // a forward is a notice: no answer
  };

  // ---- the job queue ----
  let wakeUp: (() => void) | null = null;
  const wake = () => { const w = wakeUp; wakeUp = null; w?.(); };
  const sleep = (ms: number) => new Promise<void>(res => { const t = setTimeout(res, ms); wakeUp = () => { clearTimeout(t); res(); }; });

  async function runJob(job: { id: number; item_id: number; step: string; attempts: number }): Promise<void> {
    const item = await store.item(job.item_id);
    if (!item) { await store.failJob(job.id, 'item gone', true); return; }
    if (await store.spentToday() >= s.dailyUsd) { await store.waitJob(job.id, 'daily_limit'); log(`job ${job.id} waits: daily limit ${s.dailyUsd} USD reached`); return; }
    try {
      if (job.step === 'triage') {
        const r = await callAgent(bus, s.triage, JSON.stringify({ step: 'triage', item: { title: item.title, body: item.body, kind: item.kind, author: item.author } }), 120000);
        const out = JSON.parse(r.body);
        for (const u of out.usage ?? []) await store.recordUsage({ ...u, itemId: job.item_id });
        await store.setRoute(job.item_id, out.route, out.labels);
        if (out.route === 'research') await store.addJob(job.item_id, 'research');
        await store.finishJob(job.id, { route: out.route });
        log(`item ${job.item_id} routed ${out.route}`);
      } else if (job.step === 'research') {
        const r = await callAgent(bus, s.research, JSON.stringify({ step: 'research', item: { title: item.title, body: item.body } }), 300000);
        const out = JSON.parse(r.body);
        for (const u of out.usage ?? []) await store.recordUsage({ ...u, itemId: job.item_id });
        const refs = (out.citations as { url: string; title: string }[]).map((c, i) => `[${i + 1}] ${c.title ? c.title + ' — ' : ''}${c.url}`).join('\n');
        const body = `${out.report}\n\n## Sources\n${refs}`;
        const rep = await store.addItem({
          kind: 'report', source: 'research', sourceKey: `research:${job.item_id}`, contentHash: contentHash(body),
          title: `Research: ${out.subject || item.title}`, body, parentId: job.item_id,
          extra: { request_item: job.item_id, citations: out.citations },
          original: { bytes: new TextEncoder().encode(body), truncated: false },
        });
        for (const p of out.pages ?? []) {
          const bytes = new TextEncoder().encode(p.text);
          await store.addItem({
            kind: 'page', source: 'web', sourceKey: p.final_url, contentHash: contentHash(bytes),
            title: p.title || p.final_url, body: p.text.slice(0, 100000), url: p.final_url, parentId: rep.id,
            extra: { cited_by_report: rep.id },
            original: { bytes, truncated: false, meta: { fetched_at: p.fetched_at, etag: p.etag, last_modified: p.last_modified, content_type: p.content_type, status: p.status, requested_url: p.url } },
          });
        }
        await store.finishJob(job.id, { report_item: rep.id, pages: (out.pages ?? []).length });
        log(`item ${job.item_id} researched: report ${rep.id}, ${(out.pages ?? []).length} pages`);
      } else {
        await store.failJob(job.id, `unknown step ${job.step}`, true);
      }
    } catch (e) {
      const final = job.attempts >= MAX_ATTEMPTS;
      await store.failJob(job.id, (e as Error).message, final);
      log(`job ${job.id} ${job.step} ${final ? 'failed' : 'will retry'}: ${(e as Error).message.slice(0, 200)}`);
      if (!final) await new Promise(res => setTimeout(res, 2000 * job.attempts));
    }
  }

  const active = new Set<Promise<void>>();
  async function workerLoop(): Promise<void> {
    let lastRelease = 0;
    while (!stopping) {
      if (Date.now() - lastRelease > 60000) { lastRelease = Date.now(); await store.releaseWaiting('daily_limit'); }
      while (active.size < s.workers && !stopping) {
        const job = await store.leaseJob();
        if (!job) break;
        const p = runJob(job).finally(() => { active.delete(p); wake(); });
        active.add(p);
      }
      await sleep(5000);
    }
    await Promise.allSettled(active);
  }

  // ---- bus commands ----
  const handler = async (m: Message): Promise<string | null> => {
    if (m.ask === 'help') return HELP;
    if (m.ask === 'status') return JSON.stringify({ ...(await store.counts()), spent_today_usd: await store.spentToday(), daily_limit_usd: s.dailyUsd });
    if (m.ask) return null;
    const text = m.body.trim();
    const [cmd, ...rest] = text.split(/\s+/);
    const arg = text.slice(cmd.length).trim();
    switch ((cmd ?? '').toLowerCase()) {
      case '': case 'help': return HELP;
      case 'status': return JSON.stringify({ ...(await store.counts()), spent_today_usd: await store.spentToday(), daily_limit_usd: s.dailyUsd });
      case 'add': case 'research': {
        if (!arg) return 'error: nothing to add';
        const title = arg.split('\n')[0].slice(0, 200);
        const r = await store.addItem({ kind: 'note', source: 'note', sourceKey: `note:${contentHash(arg)}`, contentHash: contentHash(arg),
          title: cmd.toLowerCase() === 'research' ? `research: ${title}` : title, body: arg, extra: { added_by: m.from },
          firstJob: cmd.toLowerCase() === 'research' ? 'research' : 'triage' });
        wake();
        return JSON.stringify({ id: r.id, created: r.created });
      }
      case 'search': return arg ? JSON.stringify(await store.search(arg, 10)) : 'error: search needs words';
      case 'get': {
        const id = Number(rest[0]);
        if (!Number.isInteger(id)) return 'error: get <id>';
        const it = await store.item(id);
        return it ? JSON.stringify({ ...it, linked: await store.children(id) }) : 'error: no such item';
      }
      case 'recent': return JSON.stringify(await store.recent(Math.min(Number(rest[0]) || 10, 100)));
      default: return `error: unknown command "${cmd}"; send help`;
    }
  };

  const shutdown = async () => {
    if (stopping) return;
    stopping = true; log('stopping');
    bus.stop(); mailBus.stop(); wake();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  log(`started as ${s.name}; data ${s.dataDir}`);
  const tasks = [
    bus.serve(handler, { workers: 4 }),
    mailBus.serve(mailHandler, { inbox: s.mailIn, workers: 1 }).catch(e => log(`mail inbox not served: ${(e as Error).message}`)),
    workerLoop(),
  ];
  await Promise.allSettled(tasks);
  await bus.close(); await mailBus.close();
  await store.close();
  log('stopped');
  void stop;
}
