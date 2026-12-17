// Connectors: the contract every connector meets (Connectors.md, H53), drawn from the mail and folder
// connectors, and the registry that runs sources through it. A connector never touches the
// database: it turns deliveries into candidates, and ingest answers "stored" before the upstream
// is told "received" (H29). A failing source does not stop another.
import type { Candidate, Principal, SourcePolicy, Visibility } from '../core/model.js';
import type { Store } from '../storage/db.js';
import type { SourceRow } from '../storage/sources.js';
import { ingest, ingestRemoval, type IngestResult } from '../ingest/ingest.js';
import { ESTIMATE_USD } from '../models/instructions.js';

/** One message taken from a connector agent's inbox, or one add from a surface. */
export interface Delivery { body: string; from: string; topic?: string; tag?: string; messageId: string; backlog?: boolean }

export type Arrival =
  | { kind: 'candidate'; candidate: Candidate }
  | { kind: 'removal'; key: string }
  | { kind: 'skip'; reason: string };

export interface ConnectorInfo {
  name: string;
  help: string;
  settings: Record<string, string>;   // setting name → meaning
  secrets: string[];                  // secret names it needs (never values); none in the MVP (H3)
  can: { push: boolean; catchUp: boolean; editsRemovals: boolean };
  defaults: { externalModels: boolean; acceptsResearch: boolean; visibility: Visibility };
  stateVersion: number;               // H58: saved state carries its format version
}

/** What a connector may do toward its upstream, given by the bus surface; never the database. */
export interface ConnectorIO {
  call(to: string, text: string, timeoutMs?: number): Promise<{ body: string; messageId: string }>;
  bigfileGet(record: string, name: string): Promise<Uint8Array>;
  realm: string;
}

/** What a catch-up pass found: deliveries to run through the source, and the new position. */
export interface CatchUp { deliveries: Delivery[]; state: Record<string, unknown>; after?: (stored: Set<string>) => Promise<void> }

export interface Connector {
  info: ConnectorInfo;
  /** Turn one delivery into arrivals. No database; io only for the upstream (e.g. a bigfile). */
  parse(src: SourceRow, d: Delivery, io?: ConnectorIO): Promise<Arrival[]>;
  /** Catch up from the saved position (mail: forwards are sent once and never repeated). */
  catchUp?(src: SourceRow, io: ConnectorIO): Promise<CatchUp>;
  /** Tell the upstream "received", after every arrival of the delivery is stored. */
  confirm?(src: SourceRow, d: Delivery, results: IngestResult[]): Promise<void>;
  /** "Try these settings and show the first items", without storing, marking read, or spending money. */
  test?(settings: Record<string, unknown>, io?: ConnectorIO): Promise<{ ok: boolean; message: string; sample: string[] }>;
}

export function policyOf(src: SourceRow): SourcePolicy {
  return {
    name: src.name, owner: src.owner, visibility: src.visibility as Visibility, externalModels: src.external_models,
    acceptsResearch: src.accepts_research, enrichers: src.enrichers ?? undefined, priority: src.priority,
  };
}

export interface DeliverOptions { maxOriginalBytes: number; by?: Principal | null; log?: (m: string) => void; io?: ConnectorIO;
  /** chat: messages of one author closer than this many minutes become one item (0 = never) */
  mergeMinutes?: number;
  /** chat: max raw deliveries held per paused source (defaults to HELD_DELIVERY_CAP) */
  heldCap?: number;
  /** throw after recording a failure, so a caller that confirms upstream does not confirm it (folder, H29) */
  strict?: boolean }

export class Connectors {
  private readonly byName = new Map<string, Connector>();
  constructor(private store: Store, list: Connector[]) { for (const c of list) this.byName.set(c.info.name, c); }

  connector(name: string): Connector | undefined { return this.byName.get(name); }
  all(): ConnectorInfo[] { return [...this.byName.values()].map(c => c.info); }

  /** Create a source with the connector's defaults, unless it exists or was explicitly removed. */
  async ensureSource(name: string, connector: string, owner: string, settings: Record<string, unknown> = {}, over: Partial<SourceRow> = {}): Promise<void> {
    const c = this.byName.get(connector);
    if (!c) throw new Error(`no connector ${connector}`);
    if (await this.store.sources.isRemoved(name)) return;
    await this.store.sources.ensure({
      name, connector, settings, owner, visibility: over.visibility ?? c.info.defaults.visibility,
      external_models: over.external_models ?? c.info.defaults.externalModels,
      accepts_research: over.accepts_research ?? c.info.defaults.acceptsResearch,
      enrichers: over.enrichers ?? null, priority: over.priority ?? 0, enabled: over.enabled,
    });
  }

  /**
   * One delivery through its source: parse, ingest every arrival, then confirm upstream. Never throws (unless `strict`):
   * a delivery that cannot be ingested leaves a "could not be ingested" record (H42).
   */
  async deliver(sourceName: string, d: Delivery, o: DeliverOptions): Promise<IngestResult[]> {
    const src = await this.store.sources.get(sourceName);
    if (!src) { await this.store.usage.couldNotIngest(sourceName, null, 'no such source', d.messageId); return []; }
    if (!src.enabled) {
      if (src.connector === 'chat') {
        const res = await this.store.sources.holdDelivery(src.name, d, o.heldCap);
        if (res === 'full') await this.store.usage.couldNotIngest(src.name, null, 'paused chat buffer full', d.messageId);
        return [];
      }
      await this.store.usage.couldNotIngest(sourceName, null, 'source is paused', d.messageId);
      if (o.strict) throw new Error('source is paused');   // folder: FileScan keeps it and calls again after the resume
      return [];
    }
    const c = this.byName.get(src.connector);
    if (!c) { await this.store.usage.couldNotIngest(sourceName, null, `no connector ${src.connector}`, d.messageId); return []; }
    const results: IngestResult[] = [];
    const counts: Record<string, number> = {};
    let error: string | null = null;
    try {
      const arrivals = await c.parse(src, d, o.io);
      const policy = policyOf(src);
      // a backlog or first load is stored now; its paid work waits for a confirmed estimate (H24)
      const backlog = d.backlog || (c.info.can.push && await this.store.sources.burst(src.name));
      const hold = backlog && src.external_models ? await this.store.sources.openEstimate(src.name, 'backlog') : null;
      for (const a of arrivals) {
        if (a.kind === 'skip') { counts.skipped = (counts.skipped ?? 0) + 1; continue; }
        const joined = a.kind === 'candidate' ? await this.joinChat(src.name, a.candidate, o.mergeMinutes ?? 0) : null;
        const r = a.kind === 'removal'
          ? await ingestRemoval(this.store, src.name, a.key)
          : await ingest(this.store, { ...(joined?.candidate ?? a.candidate), source: src.name }, policy, { maxOriginalBytes: o.maxOriginalBytes, by: o.by, holdPaid: hold });
        if (joined && r.id !== null && r.status === 'updated') {
          await this.store.items.sighting(r.id, src.name, joined.ownKey);   // a resend of this message finds the joined item
          await this.store.jobs.add(r.id, 'triage');                         // the whole thread is judged again
        }
        results.push(r);
        counts[r.status] = (counts[r.status] ?? 0) + 1;
        if (hold && r.status === 'stored') await this.store.sources.addToEstimate(hold, 1, 2, ESTIMATE_USD.triage + ESTIMATE_USD.enrich);
      }
      if (c.confirm) await c.confirm(src, d, results);
    } catch (e) {
      error = (e as Error).message;
      counts.failed = (counts.failed ?? 0) + 1;
      await this.store.usage.couldNotIngest(src.name, null, error, d.messageId);
      o.log?.(`source ${src.name}: ${error.slice(0, 200)}`);
    }
    await this.store.sources.ran(src.name, counts, error);
    if (error !== null && o.strict) throw new Error(error);
    return results;
  }

  /** Drain deliveries held while a chat source was paused, in arrival order through normal ingest. */
  async drainHeld(sourceName: string, o: DeliverOptions): Promise<number> {
    let drained = 0;
    for (;;) {
      const src = await this.store.sources.get(sourceName);
      if (!src || !src.enabled) break;
      const batch = await this.store.sources.listHeld(sourceName, 100);
      if (!batch.length) break;
      for (const row of batch) {
        const cur = await this.store.sources.get(sourceName);
        if (!cur || !cur.enabled) return drained;
        await this.deliver(sourceName, {
          body: row.body,
          from: row.sender,
          topic: row.topic ?? undefined,
          tag: row.tag ?? undefined,
          messageId: row.message_id,
        }, o);
        await this.store.sources.deleteHeld(row.id);
        drained++;
      }
    }
    return drained;
  }

  /** One catch-up pass of a source: deliver what was missed, then save the position (H58). */
  /**
   * Short chat messages of one author in a row are one item: the new text is added to the last item of
   * that author in that chat if it changed less than `minutes` ago. A "research:" request stays its own item.
   */
  private async joinChat(source: string, c: Candidate, minutes: number): Promise<{ candidate: Candidate; ownKey: string } | null> {
    const chat = (c.extra as any)?.chat;
    // an explicit "research:" stays apart; a short message (a name, a link) is research only when it
    // does not continue what the same author just wrote
    const short = Boolean((c.extra as any)?.short_request);
    if (minutes <= 0 || c.kind !== 'message' || !chat?.id || (c.researchMarker && !short)) return null;
    if (await this.store.items.findByKey(source, c.sourceKey) !== null) return null;   // a resend: the usual path
    const last = await this.store.items.lastChatItem(source, String(chat.id), c.author ?? null, minutes);
    if (!last || last.body.length + c.text.length > 8000) return null;
    const ids = [...(((c.extra as any).chat.joined as string[]) ?? []), String(chat.message)];
    return {
      ownKey: c.sourceKey,
      candidate: { ...c, sourceKey: last.source_key, title: last.title, text: `${last.body}\n${c.text}`, researchMarker: false,
        extra: { ...(c.extra as object), short_request: undefined, chat: { ...chat, joined: ids } } },
    };
  }

  async catchUp(sourceName: string, o: DeliverOptions & { io: ConnectorIO }): Promise<{ delivered: number; stored: number } | null> {
    const src = await this.store.sources.get(sourceName);
    const c = src && this.byName.get(src.connector);
    if (!src || !c?.catchUp || !src.enabled) return null;
    try {
      const cu = await c.catchUp(src, o.io);
      const storedKeys = new Set<string>();
      let stored = 0;
      for (const d of cu.deliveries) {
        const rs = await this.deliver(sourceName, d, o);
        if (rs.length && rs.every(r => r.status !== 'refused')) storedKeys.add(d.messageId);
        stored += rs.filter(r => r.status === 'stored').length;
      }
      await this.store.sources.saveState(src.name, cu.state, c.info.stateVersion);
      // a pass with nothing new is still a run: status shows when it last looked, and an old error clears
      if (!cu.deliveries.length) await this.store.sources.ran(src.name, {}, null);
      if (cu.after) await cu.after(storedKeys);
      return { delivered: cu.deliveries.length, stored };
    } catch (e) {
      await this.store.sources.ran(src.name, { failed: 1 }, (e as Error).message);
      o.log?.(`catch-up ${src.name}: ${(e as Error).message.slice(0, 200)}`);
      return null;
    }
  }
}
