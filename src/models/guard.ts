// Models: the check before every call, cutting to the model-input cap, and validation of what a
// model returns (Models.md, H34, H36, H48).

export interface ModelTarget { trust: string; held: boolean; extra: Record<string, unknown> }

/** The item's source must allow external models and the item must be trusted (and not held back). */
export function mayCallModel(it: ModelTarget): { ok: true } | { ok: false; reason: string } {
  if (it.trust !== 'trusted') return { ok: false, reason: 'item is not trusted' };
  if (it.held) return { ok: false, reason: 'item is held back by the secret scan' };
  const allowed = (it.extra as any)?.ingest?.external_models;
  if (allowed === false) return { ok: false, reason: 'external models are off for its source' };
  return { ok: true };
}

export function cut(text: string, max: number): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}

export class InvalidModelOutput extends Error {}

/** A choice must be one of the configured labels. */
export function checkChoice(v: unknown, allowed: readonly string[], what: string): string {
  if (typeof v !== 'string' || !allowed.includes(v)) throw new InvalidModelOutput(`${what}: "${String(v).slice(0, 40)}" is not one of the configured labels`);
  return v;
}

/** Title, summary and tags: fixed shapes and lengths. */
export function checkSummary(raw: string): { title: string; summary: string; tags: string[] } {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new InvalidModelOutput('summary: no JSON object');
  let o: any;
  try { o = JSON.parse(m[0]); } catch { throw new InvalidModelOutput('summary: not JSON'); }
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  const summary = typeof o.summary === 'string' ? o.summary.trim() : '';
  if (!title || title.length > 140) throw new InvalidModelOutput('summary: bad title');
  if (!summary || summary.length > 800) throw new InvalidModelOutput('summary: bad summary');
  const tags = Array.isArray(o.tags) ? o.tags.filter((t: unknown) => typeof t === 'string').map((t: string) => t.trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 5) : [];
  return { title: title.slice(0, 90), summary, tags };
}

/** A vector: numbers only, the expected size. */
export function checkVector(v: unknown, dims?: number): number[] {
  if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'number' && Number.isFinite(x))) throw new InvalidModelOutput('embed: not a vector');
  if (dims && v.length !== dims) throw new InvalidModelOutput(`embed: ${v.length} dimensions, expected ${dims}`);
  return v as number[];
}
