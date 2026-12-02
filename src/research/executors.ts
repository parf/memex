// AI Research Assistant executors (Research.md). They hold no database and no network grant:
// models through #ai, web pages through #fetch, results back to #memex as the answer.
import type { Bus, Message } from 'ai-agent-bus-sdk';
import type { Settings } from '../core/config.js';
import { chat, callAgent, cut, decide } from '../models/ai.js';

export interface TriageJob { step: 'triage'; item: { title: string; body: string; kind: string; author?: string | null } }
export interface ResearchJob { step: 'research'; item: { title: string; body: string } }

const ROUTE_Q = {
  route: { type: 'choice', instructions: 'What should a personal knowledge base do with this item?', criteria: {
    research: 'It asks to research or look into something (a topic, product, link or question)',
    note: 'It is information to keep as it is',
    task: 'It asks someone to do something other than research',
    junk: 'Spam, an automatic notice or nothing worth keeping' } },
  category: { type: 'choice', instructions: 'Main subject area', criteria: {
    ai: 'AI, models and agents', software: 'Software and programming', business: 'Business, money and finance',
    health: 'Health', home: 'Home, family and personal life', other: 'Anything else' } },
};

export async function triage(bus: Bus, s: Settings, job: TriageJob) {
  const c = cut(`Kind: ${job.item.kind}\nFrom: ${job.item.author ?? ''}\nSubject: ${job.item.title}\n\n${job.item.body}`, Math.min(s.maxModelChars, 6000));
  const d = await decide(bus, s.ai, s.triageModel, c.text, ROUTE_Q);
  return {
    route: d.answers.route?.choice ?? 'note',
    labels: { route: d.answers.route, category: d.answers.category, model: d.model, instruction: 'route-v1' },
    usage: [{ purpose: 'triage', model: d.model, cost: d.cost, inputChars: c.text.length, cut: c.cut, messageId: d.messageId }],
  };
}

const RESEARCH_PROMPT = `You are a research assistant for a personal knowledge base.
Research the request below using current web sources. Write a concise, factual report in Markdown:
- start with a 2-3 sentence summary;
- then the key facts as short sections or bullets;
- say what is uncertain or contradictory;
- cite sources inline as [n] matching the citations you used.
Write in the language of the request.`;

export async function research(bus: Bus, s: Settings, job: ResearchJob) {
  const subject = job.item.title.replace(/^\s*(research|ресерч|исследуй)\s*[:\-—]\s*/i, '').trim();
  const c = cut(`Request: ${subject}\n\n${job.item.body}`.trim(), s.maxModelChars);
  const r = await chat(bus, s.ai, s.researchModel, [{ role: 'system', content: RESEARCH_PROMPT }, { role: 'user', content: c.text }]);
  const usage = [{ purpose: 'research', model: r.model, cost: r.cost, inputChars: c.text.length, cut: c.cut, messageId: r.messageId }];
  const pages: { url: string; final_url: string; title: string; text: string; status: number; fetched_at: string; etag: string | null; last_modified: string | null; content_type: string | null }[] = [];
  for (const cit of r.citations.slice(0, s.fetchSources)) {
    try {
      const f = await callAgent(bus, s.fetch, JSON.stringify({ method: 'get', url: cit.url, meta: true }), 60000);
      const d = JSON.parse(f.body);
      if (d.status >= 200 && d.status < 300 && d.text) {
        pages.push({ url: cit.url, final_url: d.url ?? cit.url, title: cit.title, text: String(d.text).slice(0, 200000), status: d.status,
          fetched_at: d.fetched_at, etag: d.etag ?? null, last_modified: d.last_modified ?? null, content_type: d.content_type ?? null });
      }
      usage.push({ purpose: 'fetch', model: 'fetch', cost: 0, inputChars: 0, cut: false, messageId: f.messageId });
    } catch { /* a page that cannot be read is skipped; the citation stays in the report */ }
  }
  return { subject, report: r.text, citations: r.citations, pages, usage };
}

/** The serve handler of #memex/triage and #memex/research: one job in, one JSON answer out. */
export function executorHandler(bus: Bus, s: Settings) {
  return async (m: Message): Promise<string | null> => {
    if (m.ask === 'help') return s.role === 'triage'
      ? 'memex triage: decides what to do with a new item (research, note, task, junk) and its category, using Jev through #ai. Called by #memex only.'
      : 'memex research: researches a request with a searching model through #ai and reads the cited pages through #fetch. Called by #memex only.';
    if (m.ask) return null;
    if (m.from !== s.core) return 'error: only #memex sends jobs here';
    let job: TriageJob | ResearchJob;
    try { job = JSON.parse(m.body); } catch { return 'error: body must be a JSON job'; }
    try {
      if (s.role === 'triage' && job.step === 'triage') return JSON.stringify(await triage(bus, s, job));
      if (s.role === 'research' && job.step === 'research') return JSON.stringify(await research(bus, s, job));
      return `error: ${s.role} does not run ${(job as { step?: string }).step}`;
    } catch (e) {
      return `error: ${(e as Error).message.slice(0, 300)}`;
    }
  };
}
