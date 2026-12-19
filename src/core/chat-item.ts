// M50, D73: "work with document": a chat about one item, answered by #ai through the enrich executor (no agent
// session). Each model turn takes the item's model rules and runs at once (D74: one item, no estimate and no confirm),
// reserved on the daily limit and settled with the real cost, shown on the turn and in the item's trace and the daily
// spend. The item's text goes to the model fenced and marked as material, never instructions. "related" is memex
// search, no model and no bus call.
import type { Store } from '../storage/db.js';
import type { Principal } from './model.js';
import type { Budget } from '../models/budget.js';
import type { ModelCall } from './idea-run.js';
import { mayCallModel } from '../models/guard.js';
import { CHAT_ITEM, CHAT_TASKS, ESTIMATE_USD } from '../models/instructions.js';
import { CHAT_ACTIONS, type ChatAction, type ChatItemRef, type ChatTurn } from '../storage/chat.js';
import { searchWithReason, similar } from '../search/search.js';

export type ChatRefusal = 'external_models_off' | 'not_trusted' | 'held' | 'budget_used_up';
/** A refusal's code, and for the daily limit its words in numbers (what to show). */
export type ChatAnswer = { turn: ChatTurn; user_turn: ChatTurn } | { refused: ChatRefusal; message?: string };

export class ChatInputError extends Error { constructor(public code: 'bad-request' | 'failed', msg: string) { super(msg); } }

export interface ItemChatDeps {
  store: Store;
  budget: Budget;
  /** The model door (the enrich executor's idea_call); absent on surfaces without it. */
  call?: ModelCall;
  model: string;
  /** The largest text sent to a model (max_model_chars, H36). */
  maxChars: number;
}

/** The newest turns sent back to the model with a new question, the most of each, the longest question, and the share
 *  of the model cap the earlier turns may take (the document keeps the rest). */
export const CHAT_HISTORY_TURNS = 6, CHAT_TURN_CHARS = 1500, CHAT_QUESTION_CHARS = 4000, CHAT_HISTORY_SHARE = 0.3;
const FENCE = /<\s*\/?\s*(document|history)\b[^>]*>/gi;
/** Text inside a fence cannot close it: its own <document>/<history> tags are made harmless. */
export const unfence = (s: string) => s.replace(FENCE, m => m.replace(/</g, '‹').replace(/>/g, '›'));

export class ItemChat {
  constructor(private d: ItemChatDeps) {}

  async turn(p: Principal, itemId: number, o: { text?: string; action?: string }): Promise<ChatAnswer> {
    const text = (o.text ?? '').trim().slice(0, Math.min(CHAT_QUESTION_CHARS, Math.floor(this.d.maxChars / 4)));
    const action = o.action ? o.action as ChatAction : null;
    if (action !== null && !(CHAT_ACTIONS as readonly string[]).includes(action)) throw new ChatInputError('bad-request', `action is one of ${CHAT_ACTIONS.join(', ')}`);
    if (!action && !text) throw new ChatInputError('bad-request', 'text or action is required');
    const { store } = this.d;
    const it = await store.items.internal(itemId);
    if (!it) throw new ChatInputError('bad-request', `no item ${itemId}`);
    const question = text || defaultQuestion(action!);
    if (action === 'related') return store.chat.addPair(itemId, p.user, action, question, await this.related(p, it));

    const refused = await this.gate(it);
    if (refused) return { refused };
    const prompt = await this.prompt(p, it, action, text);
    // the reservation (the daily limit's guard) holds this ceiling until the real cost settles it
    const usd = estimateUsd(prompt.length);
    if (!this.d.call) throw new ChatInputError('failed', 'the model is not reachable from this surface');
    const rid = await this.d.budget.reserveCommand('chat-item', usd);
    if (rid === false) return { refused: 'budget_used_up', message: await this.d.budget.refusal(usd, 'this answer') };
    let reply;
    try {
      reply = await this.d.call({ purpose: 'chat-item', model: this.d.model, instruction: CHAT_ITEM, text: prompt, timeoutMs: 90_000 });
    } catch {
      await this.d.budget.settleCommand(rid, []);   // the door recorded what a failed call cost
      throw new ChatInputError('failed', 'the model call failed');
    }
    const usage = reply.usage.map(u => ({ ...u, itemId, inputChars: u.inputChars ?? prompt.length }));
    await this.d.budget.settleCommand(rid, usage);
    const cost = Math.round(usage.reduce((n, u) => n + Number(u.cost ?? 0), 0) * 1e6) / 1e6;
    const answer = reply.text.trim() || '(no answer)';
    return store.chat.addPair(itemId, p.user, action, question, { text: answer, cost_usd: cost });
  }

  /** The item's model rules at this moment: its own stamp and its source's switch now (as enrich checks at send). */
  private async gate(it: { trust: string; held: boolean; extra: Record<string, unknown>; source: string }): Promise<ChatRefusal | null> {
    const g = mayCallModel(it);
    if (!g.ok) return it.trust !== 'trusted' ? 'not_trusted' : it.held ? 'held' : 'external_models_off';
    const src = await this.d.store.sources.get(it.source);
    return src && !src.external_models ? 'external_models_off' : null;
  }

  /** The text sent: the item (title, summary, tags, IDEAs, body cut to fit) and the last turns fenced, then the task. */
  private async prompt(p: Principal, it: { id: number; title: string; body: string | null; extra: Record<string, unknown> }, action: ChatAction | null, text: string): Promise<string> {
    const sum = (it.extra as any)?.enrich?.summarize ?? {};
    const ideas = (await this.d.store.ideas.ofItems(p.user, [it.id])).get(it.id) ?? [];
    const head = [
      `Title: ${sum.title && sum.title !== it.title ? `${it.title} (${sum.title})` : it.title}`,
      sum.summary ? `Summary: ${sum.summary}` : '',
      Array.isArray(sum.tags) && sum.tags.length ? `Tags: ${sum.tags.join(', ')}` : '',
      ideas.length ? `IDEAs: ${ideas.map(x => x.name).join(', ')}` : '',
    ].filter(Boolean).join('\n');
    // the earlier turns, newest kept first, within their share of the cap; a related list never goes back to the model
    // (its titles may be items the model rules keep from it)
    const turns = (await this.d.store.chat.thread(it.id, p.user, CHAT_HISTORY_TURNS * 2)).filter(t => t.action !== 'related').slice(-CHAT_HISTORY_TURNS);
    const tail = `Task: ${CHAT_TASKS[action ?? 'question']}${text ? `\n${action ? 'User\'s note' : 'Question'}: ${text}` : ''}`;
    const fixed = head.length + tail.length + 120;   // the fences, the labels and the line breaks
    const kept: string[] = [];
    let histRoom = Math.floor(this.d.maxChars * CHAT_HISTORY_SHARE);
    for (const t of turns.reverse()) {
      const line = `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.text.slice(0, CHAT_TURN_CHARS)}`;
      if (line.length + 2 > histRoom) break;
      kept.unshift(line); histRoom -= line.length + 2;
    }
    const history = kept.join('\n\n');
    const body = (it.body ?? '').slice(0, Math.max(0, this.d.maxChars - fixed - (history ? history.length + 24 : 0)));
    return (`<document>\n${unfence(head)}\n\nBody:\n${unfence(body)}\n</document>\n`
      + (history ? `<history>\n${unfence(history)}\n</history>\n` : '')
      + `\n${tail}`);
  }

  /** memex search seeded from the item (M41: no viewer-downvoted or archived item): its stored-vector neighbours, then
   *  keyword hits on its title and tags. No model and no bus call. */
  private async related(p: Principal, it: { id: number; title: string; extra: Record<string, unknown> }): Promise<{ text: string; cost_usd: number; items: ChatItemRef[] }> {
    const { store } = this.d;
    const sum = (it.extra as any)?.enrich?.summarize ?? {};
    const near = await similar(store, p, it.id, 12);
    const seeds = [sum.title || it.title, ...(Array.isArray(sum.tags) ? sum.tags.slice(0, 4) : [])].filter(Boolean);
    const words = [];
    for (const q of seeds) words.push(...(await searchWithReason(store, p, String(q), { limit: 8 }, null)).hits);
    const seen = new Set<number>([it.id]);
    const cand = [...near, ...words].filter(h => !seen.has(h.id) && seen.add(h.id) && !h.archived);
    const tallies = await store.votes.tallies(p.user, cand.map(h => h.id));
    const items = cand.filter(h => tallies.get(h.id)?.mine !== 'down').slice(0, 8)
      .map(h => ({ id: h.id, title: h.ai_title || h.title, source: h.source, kind: h.kind, score: Math.round(h.score * 1e4) / 1e4 }));
    return { text: items.length ? `Related items: ${items.map(x => `[${x.id}] ${x.title}`).join('; ')}` : 'No related items found.', cost_usd: 0, items };
  }
}

/** The reservation of one model turn: a floor plus its text per 1000 characters (a ceiling; never shown before the turn). */
export function estimateUsd(chars: number): number {
  return Math.round(((ESTIMATE_USD['chat-item'] ?? 0.003) + (chars / 1000) * (ESTIMATE_USD['chat-item-per-1k-chars'] ?? 0.0015)) * 1e4) / 1e4;
}

const defaultQuestion = (a: ChatAction) => ({ summarize: 'Summarize', related: 'Find related', tasks: 'Extract tasks', reply: 'Draft a reply', wiki: 'Draft a wiki page' })[a];
