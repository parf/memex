// AI Research Assistant, executor side (Research.md). Runs in #memex/triage and #memex/research,
// which hold no database: models through #ai, pages through #fetch. Never fetches an address a
// model wrote after reading content (H39): only links named in the request, or what the search
// tool (the online model's citations) returned.
import { addressAllowed } from '../connectors/fetchguard.js';
import { cut } from '../models/guard.js';

export interface FetchedPage {
  url: string; final_url: string; status: number; title: string; text: string; fetched_at: string | null;
  etag: string | null; last_modified: string | null; content_type: string | null; not_modified?: boolean;
}

export interface ResearchDoors {
  decide(model: string, state: string, questions: Record<string, unknown>): Promise<{ answers: Record<string, { choice: string; probabilities?: Record<string, number>; confidence?: number }>; cost: number; model: string; messageId: string }>;
  chat(model: string, system: string, user: string): Promise<{ text: string; citations: { url: string; title: string }[]; cost: number; model: string; messageId: string }>;
  fetch(url: string, conditional?: { etag?: string | null; last_modified?: string | null }): Promise<{ page: FetchedPage; messageId: string }>;
}

export interface UsageOut { purpose: string; model: string | null; cost: number; inputChars?: number; cut?: boolean; messageId?: string; instruction?: string }

// ---- pre-classification: one Jev call for route and category (H43) ----

export async function runTriage(d: ResearchDoors, p: { text: string; cut: boolean; model: string; instruction: { name: string; version: number; text: string }; labels: { route: Record<string, string>; category: Record<string, string> } }) {
  const questions = {
    route: { type: 'choice', instructions: p.instruction.text, criteria: p.labels.route },
    category: { type: 'choice', instructions: 'Main subject area of the item', criteria: p.labels.category },
  };
  const r = await d.decide(p.model, p.text, questions);
  return {
    result: {
      route: r.answers.route?.choice, category: r.answers.category?.choice,
      scores: { route: r.answers.route?.probabilities ?? null, category: r.answers.category?.probabilities ?? null },
      model: r.model,
    },
    usage: [{ purpose: 'triage', model: r.model, cost: r.cost, inputChars: p.text.length, cut: p.cut, messageId: r.messageId, instruction: `${p.instruction.name}@${p.instruction.version}` }] as UsageOut[],
  };
}

// ---- one fetch: the link connector's "fetch this address into an item" ----

export async function runFetch(d: ResearchDoors, p: { url: string; etag?: string | null; last_modified?: string | null }) {
  const ok = addressAllowed(p.url);
  if (!ok.ok) return { result: { refused: ok.reason, url: p.url }, usage: [] as UsageOut[] };
  const r = await d.fetch(ok.url, { etag: p.etag, last_modified: p.last_modified });
  return { result: { page: { ...r.page, text: r.page.text.slice(0, 1_500_000) } }, usage: [{ purpose: 'fetch', model: 'fetch', cost: 0, messageId: r.messageId }] as UsageOut[] };
}

// ---- a research run ----

export interface ResearchPayload {
  run: number; subject: string; body: string; mode: 'topic' | 'link';
  links: string[];                                   // named in the request, canonical
  have: { url: string; item_id: number; title: string; text: string }[]; // pages memex already holds (H45)
  known: { id: number; title: string }[];            // related items already in memex
  caps: { refs: number; chars: number };
  searchModel: string; textModel: string;
  instruction: { name: string; version: number; text: string };
  linkInstruction: { name: string; version: number; text: string };
}

/** A page that says nothing: a JS loader, a sign-in wall, or almost no text. */
export function thinPage(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length < 40) return true;
  return t.length < 1500 && /^(loading|please (enable|wait)|sign in|log in|you need to enable javascript|just a moment)/i.test(t);
}

export async function runResearch(d: ResearchDoors, p: ResearchPayload) {
  const usage: UsageOut[] = [];
  const pages: FetchedPage[] = [];
  const notes: string[] = [];
  const failed: { url: string; reason: string }[] = [];  // named pages we could not open (parf: these are failed)
  const tryFetch = async (url: string) => {
    const ok = addressAllowed(url);
    if (!ok.ok) { notes.push(`not fetched (${ok.reason}): ${url}`); return null; }
    try {
      const r = await d.fetch(ok.url);
      usage.push({ purpose: 'fetch', model: 'fetch', cost: 0, messageId: r.messageId });
      if (r.page.status >= 200 && r.page.status < 300 && r.page.text) return r.page;
      failed.push({ url, reason: `HTTP ${r.page.status}` });
    } catch (e) { failed.push({ url, reason: String((e as Error).message ?? e).slice(0, 120) || 'fetch error' }); }
    return null;
  };
  const knownBlock = p.known.length ? `\n\nAlready in the knowledge base (mention if related): ${p.known.map(k => `#${k.id} ${k.title}`).join('; ')}` : '';

  const topic = async (extraNotes: string[] = []) => {
    const c = cut(`Request: ${p.subject}\n\n${p.body}`.trim() + knownBlock, p.caps.chars);
    const r = await d.chat(p.searchModel, p.instruction.text, c.text);
    usage.push({ purpose: 'research', model: r.model, cost: r.cost, inputChars: c.text.length, cut: c.cut, messageId: r.messageId, instruction: `${p.instruction.name}@${p.instruction.version}` });
    const cites = r.citations.slice(0, 20);
    let fetched = 0;
    for (const cit of cites) {
      if (fetched >= p.caps.refs) { notes.push(`reference cap ${p.caps.refs} reached`); break; }
      if (p.have.some(h => h.url === cit.url)) continue;
      const pg = await tryFetch(cit.url);
      if (pg) { pages.push({ ...pg, title: pg.title || cit.title }); fetched++; }
    }
    notes.push(...extraNotes);
    return { result: { mode: 'topic' as const, report: r.text, citations: cites, pages, notes, failed, capped: notes.some(n => n.includes('cap')) }, usage };
  };

  if (p.mode === 'topic') return topic();

  // link mode: study the named pages, write a report whose claims cite them (H46)
  const refs: { url: string; title: string; text: string }[] = [];
  for (const h of p.have) if (!thinPage(h.text)) refs.push({ url: h.url, title: h.title, text: h.text });
  for (const url of p.links) {
    if (refs.some(r => r.url === url)) continue;
    if (refs.length >= p.caps.refs) { notes.push(`reference cap ${p.caps.refs} reached`); break; }
    const pg = await tryFetch(url);
    if (pg && thinPage(pg.text)) { failed.push({ url, reason: 'no readable content (a loader or sign-in page)' }); continue; }
    if (pg) { pages.push(pg); refs.push({ url: pg.final_url || url, title: pg.title, text: pg.text }); }
  }
  // nothing readable behind the links: the request's own words are enough to research (parf: "even the title alone")
  if (!refs.length) return topic(['the named pages could not be read; researched the subject instead']);
  const per = Math.floor(p.caps.chars / refs.length);
  const material = refs.map((r, i) => `[${i + 1}] ${r.title || r.url}\n${r.url}\n<page>\n${r.text.slice(0, per)}\n</page>`).join('\n\n');
  const c = cut(`Request: ${p.subject}\n${p.body ? `\n${p.body}\n` : ''}\nReferences:\n\n${material}${knownBlock}`, p.caps.chars + 2000);
  const r = await d.chat(p.textModel, p.linkInstruction.text, c.text);
  usage.push({ purpose: 'research-link', model: r.model, cost: r.cost, inputChars: c.text.length, cut: c.cut, messageId: r.messageId, instruction: `${p.linkInstruction.name}@${p.linkInstruction.version}` });
  return { result: { mode: 'link', report: r.text, citations: refs.map(r => ({ url: r.url, title: r.title })), pages, notes, failed, capped: notes.some(n => n.includes('cap')) }, usage };
}
