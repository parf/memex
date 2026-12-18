// Bus: the executor side (Bus.md, Research.md). #memex/triage, #memex/enrich and #memex/research hold
// no database. Each takes job messages from #memex only (topic job:<id>), runs the work through #ai
// and #fetch, and answers on the same topic with {ok, result, usage}. The core applies the result.
import { pageText, cleanMarkdown } from '../connectors/pagetext.js';
import type { Bus } from 'ai-agent-bus-sdk';
import type { InstanceRole, Settings } from '../core/config.js';
import { callAgent, chat, decide, embed } from '../models/ai.js';
import { runTriage, runCategorize, runCategorizePack, runFetch, runResearch, runDecide, thinPage, type ResearchDoors, type FetchedPage } from '../research/work.js';
import { runEnrichJob, runDigestJob, type EnrichDoors } from '../enrichment/enrichers.js';
import { checkSummary } from '../models/guard.js';
import { chunk } from '../enrichment/text.js';
import { jobIdOf } from '../enrichment/worker.js';
import { LocalNames, realmOf } from './names.js';

export type ExecutorRole = Exclude<InstanceRole, 'core' | 'web'>;

export interface Doors extends ResearchDoors { embed: EnrichDoors['embed'] }

/** The steps each executor runs. */
export const EXECUTOR_STEPS: Record<ExecutorRole, string[]> = {
  triage: ['triage', 'categorize', 'categorize_pack'],
  enrich: ['enrich', 'digest', 'extract', 'idea-topics', 'idea-check', 'rewrite'],
  research: ['research', 'fetch', 'refetch', 'decide'],
};

const HELP: Record<ExecutorRole, string> = {
  triage: 'memex triage: decides what a new item is (route and category) with a decision model through #ai. Takes jobs from #memex only.',
  enrich: 'memex enrich: summaries and vectors for items, query vectors for search, and rewrites of items, through #ai. Takes jobs from #memex only.',
  research: 'memex research: researches a request with a searching model through #ai and reads pages through #fetch. Takes jobs from #memex only.',
};

export interface InMessage { from: string; body: string; topic?: string; tag?: string; message_id: string; ask?: string; re?: string }

/**
 * One message in an executor's inbox; the returned text is the answer on the same route. Jobs come
 * from the core under either local spelling (M27); `names` carries the local realm (by default the
 * one in `core`'s name), so a #memex of another realm is refused.
 */
export async function handleExecutorMessage(role: ExecutorRole, core: string, doors: Doors, m: InMessage, embedModel: string,
  names: LocalNames = new LocalNames(realmOf(core))): Promise<string | null> {
  if (m.ask === 'help') return HELP[role];
  if (m.ask) return null;
  if (!names.same(m.from, core)) return 'error: only #memex sends jobs here';
  let msg: any;
  try { msg = JSON.parse(m.body); } catch { return JSON.stringify({ ok: false, error: 'job is not JSON' }); }
  // a query vector for search: a call, not a job (the core has no #ai access)
  if (role === 'enrich' && typeof msg.embed_query === 'string') {
    try {
      // the core names the model, so query vectors match the stored ones (H41)
      const model = typeof msg.model === 'string' && msg.model ? msg.model : embedModel;
      const r = await doors.embed(model, [msg.embed_query.slice(0, 2000)]);
      return JSON.stringify({ ok: true, model, vector: r.vectors[0], usage: [{ purpose: 'embed-query', model: r.model, cost: r.cost, messageId: r.messageId }] });
    } catch (e) { return JSON.stringify({ ok: false, error: short(e) }); }
  }
  // dry-run summary preview for M32: runs the summarize instruction and returns the cleaned result without storing
  if (role === 'enrich' && msg.sample_summarize && typeof msg.text === 'string' && msg.instruction?.text) {
    try {
      const model = typeof msg.model === 'string' && msg.model ? msg.model : 'default';
      const kind = typeof msg.kind === 'string' ? msg.kind : 'note';
      const r = await doors.chat(model, String(msg.instruction.text), `<item kind="${kind}">\n${msg.text}\n</item>`);
      const summary = checkSummary(r.text, typeof msg.item_title === 'string' ? msg.item_title : undefined);
      const instr = `${msg.instruction.name ?? 'summarize'}@${msg.instruction.version ?? 2}`;
      return JSON.stringify({
        ok: true, model: r.model, summary,
        usage: [{ purpose: 'summarize-sample', model: r.model, cost: r.cost, inputChars: msg.text.length, cut: Boolean(msg.cut), messageId: r.messageId, instruction: instr }],
      });
    } catch (e) { return JSON.stringify({ ok: false, error: short(e) }); }
  }
  // M31: suggest categories (one chat call; the core sends only AI titles and summary first sentences)
  if (role === 'enrich' && msg.suggest_categories && typeof msg.text === 'string' && msg.instruction?.text) {
    try {
      const model = typeof msg.model === 'string' && msg.model ? msg.model : 'default';
      const r = await doors.chat(model, String(msg.instruction.text), msg.text);
      const instr = `${msg.instruction.name ?? 'suggest-categories'}@${msg.instruction.version ?? 1}`;
      return JSON.stringify({ ok: true, model: r.model, text: r.text,
        usage: [{ purpose: 'suggest-categories', model: r.model, cost: r.cost, inputChars: msg.text.length, cut: false, messageId: r.messageId, instruction: instr }] });
    } catch (e) { return JSON.stringify({ ok: false, error: short(e) }); }
  }
  // M37: a run's own call (joining, pairs): the answer as text; the core checks it
  if (role === 'enrich' && msg.idea_call && typeof msg.text === 'string' && msg.instruction?.text && typeof msg.purpose === 'string') {
    try { return JSON.stringify({ ok: true, ...(await ideaChat(doors, msg.purpose, msg)) }); }
    catch (e) { return JSON.stringify({ ok: false, error: short(e) }); }
  }
  // the golden set (H49): the triage call on a made-up item, answered and never stored; a call, not a job
  if (role === 'triage' && msg.golden_triage && msg.payload && typeof msg.payload.text === 'string' && msg.payload.instruction?.text) {
    try {
      const out = await runTriage(doors, msg.payload);
      return JSON.stringify({ ok: true, result: out.result, usage: out.usage.map(u => ({ ...u, purpose: 'golden-triage' })) });
    } catch (e) { return JSON.stringify({ ok: false, error: short(e) }); }
  }
  const id = jobIdOf(m.topic);
  if (id === null || msg.job !== id) return JSON.stringify({ ok: false, error: 'a job comes on topic job:<id> with the same id in the body' });
  if (!EXECUTOR_STEPS[role].includes(msg.step)) return JSON.stringify({ ok: false, error: `${role} does not run ${String(msg.step).slice(0, 30)}` });
  try {
    const out = await run(msg.step, doors, msg.payload);
    return JSON.stringify({ ok: true, result: out.result, usage: out.usage });
  } catch (e) {
    const usage = (e as { usage?: unknown[] })?.usage;
    const final = (e as { final?: boolean })?.final === true;
    return JSON.stringify({ ok: false, error: short(e), ...(Array.isArray(usage) && usage.length ? { usage } : {}), ...(final ? { final } : {}) });
  }
}

async function run(step: string, d: Doors, p: any): Promise<{ result: unknown; usage: unknown[] }> {
  switch (step) {
    case 'triage': return runTriage(d, p);
    case 'categorize': return runCategorize(d, p);
    case 'categorize_pack': return runCategorizePack(d, p);
    case 'fetch': case 'refetch': return runFetch(d, p);
    case 'research': return runResearch(d, p);
    case 'decide': return runDecide(d, p);   // M43, D68
    case 'enrich': return runEnrichJob(d, p, t => chunk(t));
    case 'digest': return runDigestJob(d, p);
    case 'extract': return runExtract(d, p);
    case 'idea-topics': case 'idea-check': { const r = await ideaChat(d, step, p); return { result: { text: r.text }, usage: r.usage }; }
    case 'rewrite': return runRewrite(d, p);
  }
  throw new Error(`no step ${step}`);
}

/** M37: one chat call with an IDEAs instruction; the text goes back as it is, the core checks every answer. */
async function ideaChat(d: Doors, purpose: string, p: any): Promise<{ text: string; model: string; usage: unknown[] }> {
  if (typeof p?.text !== 'string' || !p.instruction?.text) throw new Error('an IDEAs call needs a text and an instruction');
  const model = typeof p.model === 'string' && p.model ? p.model : 'default';
  const wait = Number.isFinite(p.timeout_ms) && p.timeout_ms > 0 ? Math.min(Number(p.timeout_ms), 900000) : undefined;
  const r = await d.chat(model, String(p.instruction.text), p.text, wait);
  const instr = `${p.instruction.name ?? purpose}@${p.instruction.version ?? 1}`;
  return { text: r.text, model: r.model, usage: [{ purpose, model: r.model, cost: r.cost, inputChars: p.text.length, cut: Boolean(p.cut), messageId: r.messageId, instruction: instr }] };
}

/**
 * M38: one rewrite, all its calls: each part in order, then for a document in parts one call for the Key points over the
 * rewritten parts. The texts go back as they are with the original's hash; the core puts them together and checks them.
 */
/** The reason a cut rewrite shows (estimate.last). */
export const CUT = 'the answer was cut; try a shorter length';

async function runRewrite(d: Doors, p: any): Promise<{ result: unknown; usage: unknown[] }> {
  if (!Array.isArray(p?.calls) || !p.calls.length || !p.calls.every((c: any) => typeof c?.text === 'string' && c.instruction?.text)) throw new Error('a rewrite needs its calls');
  const model = typeof p.model === 'string' && p.model ? p.model : 'default';
  const wait = Number.isFinite(p.timeout_ms) && p.timeout_ms > 0 ? Math.min(Number(p.timeout_ms), 900000) : undefined;
  const usage: unknown[] = [];
  const texts: string[] = [];
  let used = model;
  const cap = (n: unknown) => Number.isFinite(n) && Number(n) > 0 ? Math.min(Math.floor(Number(n)), 32000) : undefined;
  const one = async (purpose: string, instruction: any, text: string, maxTokens?: number) => {
    const r = await d.chat(model, String(instruction.text), text, wait, maxTokens);
    used = r.model;
    usage.push({ purpose, model: r.model, cost: r.cost, inputChars: text.length, cut: false, messageId: r.messageId, instruction: `${instruction.name ?? 'rewrite'}@${instruction.version ?? 1}` });
    if (!r.text.trim()) throw Object.assign(new Error('the model gave an empty answer'), { usage, final: true });
    // a part cut at the output limit would drop facts without a trace: the rewrite fails for good (a retry would pay
    // the same cut again), the original stays. Without a finish reason, an answer at about the cap counts as cut:
    // its output tokens when #ai reports them, else its characters at 4 per token (a low count of tokens).
    const tokens = r.outTokens ?? r.text.length / 4;
    if (r.finish === 'length' || (!r.finish && maxTokens && tokens >= maxTokens * 0.95)) throw Object.assign(new Error(CUT), { usage, final: true });
    return r.text;
  };
  try {
    for (const c of p.calls) texts.push(await one('rewrite', c.instruction, c.text, cap(c.max_tokens)));
    const keyPoints = p.key_points?.text ? await one('rewrite-key-points', p.key_points, `<document>\n${texts.join('\n\n')}\n</document>`, cap(p.key_points_tokens)) : null;
    return { result: { hash: p.hash, texts, key_points: keyPoints, model: used }, usage };
  } catch (e) {
    // the calls made before a failure cost money: the error carries them (handleExecutorMessage answers them)
    throw Object.assign(e as Error, { usage });
  }
}

async function runExtract(d: Doors, p: any): Promise<{ result: unknown; usage: unknown[] }> {
  if (!p?.instruction?.text) throw new Error('extract needs an instruction');
  const rawParts: { text: string; max_tokens?: number }[] = Array.isArray(p.parts) && p.parts.length
    ? p.parts
    : typeof p.text === 'string'
      ? [{ text: p.text, max_tokens: p.max_tokens }]
      : [];
  if (!rawParts.length) throw new Error('extract needs text or parts');
  const model = typeof p.model === 'string' && p.model ? p.model : 'default';
  const instr = `${p.instruction.name ?? 'extract'}@${p.instruction.version ?? 1}`;
  const usage: unknown[] = [];
  const texts: string[] = [];
  let usedModel = model;
  try {
    for (const part of rawParts) {
      const maxTokens = Number.isFinite(part.max_tokens) && Number(part.max_tokens) > 0 ? Math.min(Math.floor(Number(part.max_tokens)), 16000) : undefined;
      const user = `<page url="${String(p.url ?? '')}">\n${part.text}\n</page>`;
      const r = await d.chat(model, String(p.instruction.text), user, 180_000, maxTokens);
      usedModel = r.model;
      usage.push({ purpose: 'extract', model: r.model, cost: r.cost, inputChars: part.text.length, cut: false, messageId: r.messageId, instruction: instr });
      if (!r.text.trim()) {
        return { result: { cut: true, reason: 'the model gave an empty extract', model: usedModel, raw_hash: p.raw_hash ?? null }, usage };
      }
      const tokens = r.outTokens ?? r.text.length / 4;
      if (r.finish === 'length' || (!r.finish && maxTokens && tokens >= maxTokens * 0.95)) {
        return { result: { cut: true, reason: 'the extract was cut at the output limit', model: usedModel, raw_hash: p.raw_hash ?? null }, usage };
      }
      texts.push(r.text);
    }
    return { result: { texts, text: texts.join('\n\n'), model: usedModel, raw_hash: p.raw_hash ?? null }, usage };
  } catch (e) {
    throw Object.assign(e as Error, { usage });
  }
}

const short = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 300);

/** A page through #tinyfish (TinyFetch: JS rendered, Markdown). Throws on any failure, so the caller falls back to #fetch. */
export async function tinyfishFetch(bus: Bus, agent: string, url: string, cond?: { etag?: string | null; last_modified?: string | null }) {
  const req: Record<string, unknown> = { method: 'fetch', urls: [url], format: 'markdown', include_etag_and_last_modified: true };
  if (cond?.etag) req.if_none_match = cond.etag;
  if (cond?.last_modified) req.if_modified_since = cond.last_modified;
  const r = await callAgent(bus, agent, JSON.stringify(req), 160000);
  const d = JSON.parse(r.body);
  const x = d.results?.[0];
  if (!x) throw new Error(`${agent}: ${String(d.errors?.[0]?.error ?? 'no result')}`);
  const notModified = Number(x.status) === 304 || x.not_modified === true;
  const page: FetchedPage = {
    url, final_url: String(x.final_url ?? x.url ?? url), status: notModified ? 304 : 200, title: String(x.title ?? ''),
    text: String(x.text ?? ''), fetched_at: new Date().toISOString(),
    etag: x.etag ?? null, last_modified: x.last_modified ?? null, content_type: 'text/markdown',
    ...(notModified ? { not_modified: true } : {}),
  };
  return { page, messageId: r.messageId };
}

/** A linear.app issue link through #linear: the issue as a Markdown page. Throws on any failure, so the caller falls back. */
export async function linearFetch(bus: Bus, agent: string, url: string) {
  const r = await callAgent(bus, agent, JSON.stringify({ method: 'fetch', url, limit: 50 }), 60000);
  const d = JSON.parse(r.body);
  if (!d || d.error || !d.identifier) throw new Error(`${agent}: ${String(d?.error ?? 'no issue')}`);
  const name = (x: any) => (x && typeof x === 'object' ? x.name ?? x.key ?? '' : x ?? '');
  const meta = [['State', name(d.state)], ['Team', name(d.team)], ['Assignee', name(d.assignee)], ['Project', name(d.project)],
    ['Labels', (d.labels ?? []).map(name).join(', ')], ['Created', d.createdAt], ['Updated', d.updatedAt], ['Completed', d.completedAt]]
    .filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`);
  const comments = (d.comments?.items ?? []).map((c: any) => `### ${name(c.author) || 'someone'} · ${String(c.createdAt ?? '').slice(0, 10)}\n${c.body ?? ''}`);
  const title = `${d.identifier}: ${d.title ?? ''}`.trim();
  const text = [`# ${title}`, meta.join('\n'), d.description || '(no description)', comments.length ? `## Comments\n\n${comments.join('\n\n')}` : ''].filter(Boolean).join('\n\n');
  const page: FetchedPage = { url, final_url: String(d.url ?? url), status: 200, title, text, fetched_at: new Date().toISOString(), etag: null, last_modified: d.updatedAt ?? null, content_type: 'text/markdown' };
  return { page, messageId: r.messageId };
}

export const isLinearIssue = (url: string) => /^https:\/\/linear\.app\/[^/]+\/issue\/[A-Za-z0-9]+-\d+/.test(url);

/** The real doors: #ai for models, #fetch for pages (or #tinyfish first, when the `tinyfish` setting is on). */
export function busDoors(bus: Bus, s: Pick<Settings, 'ai' | 'fetch' | 'tinyfish'> & Partial<Pick<Settings, 'linear'>>): Doors {
  return {
    decide: (model, state, questions) => decide(bus, s.ai, model, state, questions),
    chat: (model, system, user, timeoutMs, maxTokens) => chat(bus, s.ai, model, [{ role: 'system', content: system }, { role: 'user', content: user }], timeoutMs, maxTokens),
    embed: (model, input) => embed(bus, s.ai, model, input),
    async fetch(url, cond) {
      if (s.linear && isLinearIssue(url)) {
        try { return await linearFetch(bus, s.linear, url); } catch { /* fall back to the usual fetch */ }
      }
      // pages: #fetch's raw page converted here (pagetext.ts) first; #tinyfish (JS rendered, its Markdown
      // cleaned) only when #fetch fails or gives a thin page (a JS loader, a wall)
      let first: { page: FetchedPage; messageId: string } | null = null, err: unknown = null;
      try { first = await rawFetch(url, cond); } catch (e) { err = e; }
      const p = first?.page;
      const good = p && (p.not_modified || (p.status >= 200 && p.status < 300 && !thinPage(cond?.format === 'markdown' ? p.text : (await pageText(p.text, p.content_type)).text)));
      if (good || !s.tinyfish) { if (first) return first; throw err; }
      try {
        const t = await tinyfishFetch(bus, s.tinyfish, url, cond);
        return { ...t, page: { ...t.page, text: cleanMarkdown(t.page.text) } };     // escaped Markdown, tag fragments, lost line breaks
      } catch (e) { if (first) return first; throw err ?? e; }
    },
  };

  /**
   * #fetch's get: never the raw page. Its answer is the agent's own readable text (block breaks kept, an
   * element's text on one line) under the content type the SITE sent, so it is recorded as text/markdown
   * (cleanMarkdown: unescape, tag fragments, lost line breaks) with the site's type as server_content_type.
   * With format markdown it is converted here.
   */
  async function rawFetch(url: string, cond?: { etag?: string | null; last_modified?: string | null; format?: 'markdown' }) {
      const r = await callAgent(bus, s.fetch, JSON.stringify({ method: 'get', url, format: 'markdown', main: true, meta: true,
        ...(cond?.etag ? { if_none_match: cond.etag } : {}), ...(cond?.last_modified ? { if_modified_since: cond.last_modified } : {}) }), 90000);
      const d = JSON.parse(r.body);
      const server = d.content_type ? String(d.content_type) : null;
      const ct = 'text/markdown';
      const raw = String(d.text ?? d.body ?? '');
      const md = cond?.format === 'markdown' && Number(d.status) !== 304 ? await pageText(raw, ct) : null;
      const mainFlag = typeof d.meta?.main === 'boolean' ? d.meta.main : typeof d.main === 'boolean' ? d.main : undefined;
      const page: FetchedPage = {
        url, final_url: d.url ?? d.final_url ?? url, status: Number(d.status ?? 0), title: String(d.title ?? '') || md?.title || '',
        text: md ? md.text : raw, fetched_at: d.fetched_at ?? new Date().toISOString(),
        etag: d.etag ?? null, last_modified: d.last_modified ?? null,
        content_type: md ? md.content_type : ct, server_content_type: server,
        ...(mainFlag !== undefined ? { main: mainFlag } : {}),
        ...(Number(d.status) === 304 ? { not_modified: true } : {}),
      };
      return { page, messageId: r.messageId };
  }
}
