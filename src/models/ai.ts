// Models: every model call goes through the bus agent #ai (Models.md). memex holds no provider key.
import type { Bus } from 'ai-agent-bus-sdk';

export interface Usage { purpose: string; model: string; cost: number; inputChars: number; cut: boolean; messageId?: string }

export async function callAgent(bus: Bus, to: string, body: string, timeoutMs: number): Promise<{ body: string; messageId: string }> {
  const out = await bus.call(to, body, { timeout: timeoutMs });
  if (out.kind !== 'answer') throw new Error(`${to}: ${out.kind}`);
  const b = out.message.body;
  if (/^error:/i.test(b)) throw new Error(`${to}: ${b.slice(0, 200)}`);
  return { body: b, messageId: out.message.message_id };
}

export { cut } from './guard.js';

/** Jev typed decision: one request answers several questions (H43). */
export async function decide(bus: Bus, ai: string, model: string, state: string, questions: Record<string, unknown>, timeoutMs = 60000) {
  const req = { model, state, questions };
  const r = await callAgent(bus, ai, `decide ${JSON.stringify(req)}`, timeoutMs);
  const d = JSON.parse(r.body);
  return { answers: d.answers as Record<string, { choice: string; probabilities: Record<string, number>; confidence: number }>, cost: Number(d.usage?.cost ?? 0), model: String(d.model ?? model), messageId: r.messageId };
}

/** OpenAI-style chat request through #ai; returns text, URL citations and cost. */
export async function chat(bus: Bus, ai: string, model: string, messages: { role: string; content: string }[], timeoutMs = 180000, maxTokens?: number) {
  // max_tokens only when asked (M38): every other call keeps the provider's default
  const r = await callAgent(bus, ai, JSON.stringify({ model, messages, ...(maxTokens ? { max_tokens: maxTokens } : {}) }), timeoutMs);
  const d = JSON.parse(r.body);
  const msg = d.choices?.[0]?.message ?? {};
  const citations: { url: string; title: string }[] = [];
  for (const a of msg.annotations ?? []) if (a?.type === 'url_citation' && a.url_citation?.url) citations.push({ url: a.url_citation.url, title: a.url_citation.title ?? '' });
  for (const u of d.citations ?? []) if (typeof u === 'string' && !citations.some(c => c.url === u)) citations.push({ url: u, title: '' });
  // finish: why the answer ended, when #ai passes it on ('length' = cut at the output limit; M38 refuses such a rewrite)
  const finish = typeof d.choices?.[0]?.finish_reason === 'string' ? String(d.choices[0].finish_reason) : null;
  const outTokens = Number.isFinite(Number(d.usage?.completion_tokens)) ? Number(d.usage.completion_tokens) : null;
  return { text: String(msg.content ?? ''), citations, cost: Number(d.usage?.cost ?? 0), model: String(d.model ?? model), messageId: r.messageId, finish, outTokens };
}

/** Vectors through #ai: the model is always named (M0: no default embedding model on #ai). */
export async function embed(bus: Bus, ai: string, model: string, input: string[], timeoutMs = 120000) {
  const r = await callAgent(bus, ai, `embed ${JSON.stringify({ input, model })}`, timeoutMs);
  const d = JSON.parse(r.body);
  const vectors: number[][] = d.vectors ?? d.embeddings ?? (Array.isArray(d.data) ? d.data.map((x: { embedding: number[] }) => x.embedding) : []);
  return { vectors, model: String(d.model ?? model), cost: Number(d.usage?.cost ?? d.cost ?? 0), messageId: r.messageId };
}
