// Core: the shared model every other subsystem speaks (Core.md). Definitions only, no I/O.

/**
 * M43 (D65): an item is indexed and enriched only when it carries no noindex reason. `request`: a research
 * request (its report is the document); `junk`: the free check or triage's `ignore`; `manual`: a person's choice.
 * Every step and every read checks it when it runs, as the external-models gate is checked, so a flag set later holds.
 */
export const NOINDEX_REASONS = ['request', 'junk', 'manual'] as const;
export type NoindexReason = typeof NOINDEX_REASONS[number];
export function isIndexable(it: { noindex?: string | null }): boolean {
  return it.noindex === null || it.noindex === undefined;
}
/** The SQL twin of isIndexable for an items alias. */
export const indexableSql = (alias = 'i') => `${alias}.noindex is null`;

/**
 * M39: a pure request is an item whose content IS the request (a note, chat message or mail),
 * not a document being researched (a page, link or file). Only pure requests are archived from
 * arrival and skip enrichment.
 */
export const PURE_REQUEST_KINDS = new Set<string>(['note', 'message', 'mail']);
export function isPureRequest(c: { researchMarker: boolean; kind: string; url?: string | null; extra?: Record<string, unknown> }): boolean {
  return c.researchMarker && PURE_REQUEST_KINDS.has(c.kind) && !c.url && !(c.extra as any)?.link;
}
export const PURE_REQUEST_SQL = `research_marker and kind in ('note','message','mail') and url is null and not extra ? 'link'`;

/** Item kinds (Core.md). A research request is not a kind: it is an item with a research run attached. */
export const ITEM_KINDS = ['mail', 'message', 'file', 'page', 'note', 'report'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Routes decided by pre-classification (Research.md). */
export const ROUTES = ['content', 'research-suggested', 'unclear', 'ignore'] as const;
export type Route = (typeof ROUTES)[number];

/** Visibility levels (Access.md); in the MVP every item is private (H8). */
export const VISIBILITIES = ['private', 'people', 'group', 'link', 'public'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** What a source delivers is trusted (D49); the untrusted mark stays in the model (H12). */
export type Trust = 'trusted' | 'untrusted';

/** Surfaces an add can come from (H27). */
export const SURFACES = ['bus', 'cli', 'mcp', 'web', 'desktop', 'api'] as const;
export type Surface = (typeof SURFACES)[number];

/** Events, carried as jobs written together with the change they announce (H28). */
export const EVENTS = ['item.stored', 'item.changed', 'item.archived', 'route.decided', 'enricher.ready', 'research.finished'] as const;
export type EventKind = (typeof EVENTS)[number];

/** Roles of principals (Access.md, H30). */
export const ROLES = ['admin', 'client', 'capture', 'reader', 'agent', 'upstream', 'none'] as const;
export type Role = (typeof ROLES)[number];

/** Who is asking. Every read passes through the storage read function with one of these (H54). */
export interface Principal {
  name: string;            // bus name, token id, or 'admin'
  user: string;            // the user whose items this principal acts for
  role: Role;
  seesPrivate: boolean;    // default scope is nothing private (H30); the admin widens it
  mayResearch: boolean;    // the right to start research runs (H25)
  /**
   * A bus agent acting by an explicit grant (D57): it sees only what its groups are shared (no own or public
   * items), and adds only with mayAdd. Unset for people, tokens and memex's own internal principals.
   */
  grant?: boolean;
  mayAdd?: boolean;
}

/** A candidate, as a connector hands it to ingest (Ingest.md step 1). */
export interface Candidate {
  kind: ItemKind;
  source: string;          // the source's name, e.g. note, link, mail, research, folder:wiki
  sourceKey: string;       // stable per source
  title: string;
  text: string;            // readable text; ingest scans and stores it as the derived body
  original: Uint8Array;    // what arrived, kept unchanged (H51)
  originalMeta?: Record<string, unknown>;
  url?: string | null;
  author?: string | null;  // sender as data only (D49)
  sentAt?: string | null;
  parentId?: number | null;
  surface?: Surface | null;
  audience?: string[];     // who could see it upstream (H57)
  researchMarker?: boolean;// found by the connector without a model (H25)
  trust?: Trust;
  extra?: Record<string, unknown>;
  /** a route the connector decides without a model (e.g. a link: content until fetched) */
  route?: Route;
  /** first jobs the connector needs besides ingest's own (e.g. fetch) */
  jobs?: string[];
  /** for items made by a research run: owner, visibility, trust come from the request (H26) */
  inheritFrom?: number | null;
}

/** Every derived result records what made it (H50). */
export interface Provenance {
  model: string | null;
  instruction: string | null;   // instruction name@version
  inputHash: string;
  byPerson?: boolean;           // a person's correction is never overwritten
}

export function isItemKind(x: unknown): x is ItemKind { return typeof x === 'string' && (ITEM_KINDS as readonly string[]).includes(x); }
export function isRoute(x: unknown): x is Route { return typeof x === 'string' && (ROUTES as readonly string[]).includes(x); }

/** The admin acting in person (CLI as the bus Owner, web session). */
export function adminPrincipal(user: string): Principal {
  return { name: 'admin', user, role: 'admin', seesPrivate: true, mayResearch: true };
}

/** What ingest needs from a source (Connectors.md: per-source settings). */
export interface SourcePolicy {
  name: string;
  owner: string;
  visibility: Visibility;
  externalModels: boolean;   // H34: off by default for mail, chat and folder; on for note and link
  acceptsResearch: boolean;  // folders do not by default
  enrichers?: string[];      // which enrichers run; default all
  priority?: number;         // adds before backfills
}
