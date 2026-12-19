// Storage: items, originals, sightings and per-user state. Every read of items passes the one
// visibility filter below (H54): nothing reads items around it.
import { normTag, normTags } from '../core/tags.js';
import { yieldTurn, turns } from '../core/turn.js';
import { listOf, pin, categoryList, CAT_UNSCORED } from '../core/catlist.js';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { indexableSql, PURE_REQUEST_SQL, type NoindexReason, type Principal } from '../core/model.js';
import { BUILTIN_SOURCE_TITLES } from '../core/sources.js';
import { scopeDays } from '../core/scope.js';
import { demotedSql } from './votes.js';
import { ideaFilterSql } from './ideas.js';
import { purgeItem, purgeTables } from './purge.js';

type Q = PGlite | Transaction;

/** SQL (alias i): a page item whose text shows the old fetch damage: escaped Markdown, tag fragments, or one long line. */
export const BROKEN_PAGE_SQL = `(i.kind = 'page' and (i.body ~ '\\\\[*_#]' or i.body ~* '</(a|p|div|span|li|ul|h[1-6])[[:space:]<]'
  or (length(i.body) > 1500 and strpos(i.body, E'\\n') = 0) or i.body ~ '[^#\\n] #{2,6} [[:alnum:]*]'))`;

/**
 * The categories a research-made item takes from its request: category, list and scores, never the
 * person's mark (a pick on the request is the request's), noted with where they came from.
 */
export function inheritedCategorize(c: any, fromId: number): Record<string, unknown> | null {
  if (!c || typeof c !== 'object') return null;
  const list = listOf(c).map(e => ({ category: e.category, weight: e.weight }));
  return { category: list[0]?.category ?? null, list, scores: c.scores ?? null, inherited_from: fromId, at: new Date().toISOString() };
}

/**
 * M30: a category written without its weighted list gets one on the way in, read as the backfill reads
 * the old form, so every stored category has a list and the filter, facets and preview see it.
 */
function withCatList<T extends Record<string, unknown>>(extra: T): T {
  const c = (extra as any)?.enrich?.categorize;
  if (!c || typeof c !== 'object' || Array.isArray(c.list)) return extra;
  const list = listOf(c);
  return { ...extra, enrich: { ...(extra as any).enrich, categorize: { ...c, list, category: list[0]?.category ?? null } } };
}

/** An item row as storage writes it. Ingest builds it from a candidate. */
export interface NewItem {
  kind: string; source: string; sourceKey: string; contentHash: string;
  title: string; body: string; url?: string | null; author?: string | null;
  sentAt?: string | null; parentId?: number | null; extra?: Record<string, unknown>;
  owner: string; visibility: string; trust: string; surface?: string | null;
  audience?: string[]; researchMarker?: boolean; held?: boolean; patternsVersion?: number;
  route?: string | null;
  noindex?: NoindexReason | null;   // M43
  original: { bytes: Uint8Array; truncated: boolean; meta?: Record<string, unknown> };
}

export interface ItemRow {
  id: number; kind: string; source: string; source_key: string; title: string; body: string;
  url: string | null; author: string | null; sent_at: string | null; parent_id: number | null;
  route: string | null; extra: Record<string, unknown>; owner: string; visibility: string;
  trust: string; surface: string | null; held: boolean; archived_at: string | null;
  research_marker: boolean; created_at: string; updated_at: string;
  noindex: string | null;   // M43: null = indexable; request, junk or manual when not
}

export interface ListOptions {
  kind?: string; source?: string; route?: string; trust?: string;
  since?: string; until?: string; read?: boolean; starred?: boolean;
  parentId?: number; includeArchived?: boolean; limit?: number; offset?: number;
  category?: string; tags?: string[]; minImportance?: number;
  includeJunk?: boolean;   // Junk (route ignore) is left out unless asked for or a route is named
  idea?: number;           // M36: accepted documents of the caller's own IDEA (its children and joined IDEAs too)
  includeNoindex?: boolean; // M43: items with a noindex reason are left out unless asked for (the Junk view, route ignore, shows its junk)
}

const COLS = `i.id,i.kind,i.source,i.source_key,i.title,i.body,i.url,i.author,i.sent_at,i.parent_id,i.route,i.extra,
  i.owner,i.visibility,i.trust,i.surface,i.held,i.archived_at,i.research_marker,i.created_at,i.updated_at,i.noindex`;

/**
 * The visibility filter (Access.md, M28): a principal sees its user's items (private ones only with a
 * private scope), public items, and items shared with a group the principal belongs to (directly or
 * via the item's source); held-back items only the admin. Returns SQL using params from $start.
 */
/** A pure research request (M39), on the items alias i. */
const REQUEST_I = PURE_REQUEST_SQL.replace(/\b(research_marker|kind|url|extra)\b/g, 'i.$1');

export function visibleSql(p: Principal, params: unknown[], alias = 'i'): string {
  params.push(p.user);
  const u = `$${params.length}`;
  params.push(p.name);
  const pn = `$${params.length}`;
  const own = p.seesPrivate ? `${alias}.owner = ${u}` : `(${alias}.owner = ${u} and ${alias}.visibility <> 'private')`;
  const shared = `exists (select 1 from group_members gm where gm.principal = ${pn} and (` +
    `exists (select 1 from item_shares s where s.group_name = gm.group_name and s.item_id = ${alias}.id) or ` +
    `exists (select 1 from source_shares ss where ss.group_name = gm.group_name and ss.source_name = ${alias}.source)))`;
  const held = p.role === 'admin' ? '' : ` and not ${alias}.held`;
  // a granted bus agent reads through its groups only (D57); an ungranted one ('none') reads nothing
  // (every pushed parameter stays referenced: an unused one has no type for Postgres)
  if (p.role === 'none') return `(${u}::text is null and ${pn}::text is null)`;
  if (p.grant) return `(${u}::text is not null and (${shared}))${held}`;
  return `((${own}) or ${alias}.visibility = 'public' or (${shared}))${held}`;
}

/**
 * M47 (D70): the keyword half's weights, `ts_rank` weights of the title and AI title (a), the summary and tags (b)
 * and the body (d). All 0: the keyword half as before M47 (title and body as exact words, no word forms).
 */
/** M47 tune 2: a keyword hit as search reads it. */
export type KeywordRow = ItemRow & { snippet: string; score: number; share?: number; ab?: boolean; exact?: boolean };
/** M47 tune 2, the bounds of one keyword search: the OR fallback's candidates, and its and the snippets' time budgets. */
export const KW_OR_CANDIDATES = 200, KW_OR_BUDGET_MS = 400, KW_SNIPPET_BUDGET_MS = 1000;

export interface KeywordWeights {
  a: number; b: number; d: number;
  /** M47 tune: OR fallback, the least share of query words (0 or absent = off) */
  or?: number;
  /** M47 tune: the keyword list's share in the RRF (0..1; absent = 1, as before) */
  rrf?: number;
  /** M47 tune: a keyword hit counts in the RRF only when the query matches the title, AI title, summary or tags (A/B) */
  ab?: boolean;
  /** M47 tune 2: the exact-word hits first, in the old order (the old keyword list), then the others by weighted rank */
  exact?: boolean;
  /** M47 tune 2: the RRF share of the hits that only word forms, the AI title, summary or tags found (0..1; absent = 1) */
  tail?: number;
  /** M47 tune 2: the OR fallback only when no item has every word */
  strict?: boolean;
  /** M47 tune 2: equal scores go to the item in both lists, then to the vector's */
  tie?: boolean;
  /** M47 round 3: the OR fallback only when the vector's best is weak, its distance above this (0..1; 0 = always) */
  orvec?: number;
  /** M47 round 3: an OR-fallback hit never outranks the vector's best when its distance is at most this (0..1; 0 = off) */
  orcap?: number;
}
export const OLD_KEYWORD: KeywordWeights = { a: 0, b: 0, d: 0 };
export const keywordForms = (k: KeywordWeights) => k.a > 0 || k.b > 0 || k.d > 0;

/**
 * M47: the keyword match of `q` (a parameter placeholder), one fragment for search, the facet counts, the IDEA counts
 * and the research lookup, so they stay on one basis. With word forms: any stemming configuration of kw_config or
 * 'simple' matches; an item not yet indexed (kw null, before the reindex) matches on its old words.
 */
export function keywordMatchSql(k: KeywordWeights, q: string, alias = 'i'): string {
  const old = `${alias}.tsv @@ websearch_to_tsquery('simple',${q})`;
  return keywordForms(k) ? `(${alias}.kw @@ mmx_kwq(${q}) or (${alias}.kw is null and ${old}))` : old;
}

/** M47: the keyword rank of a match: `ts_rank` with the weights (the array is {D,C,B,A}; nothing is weighted C). */
export function keywordRankSql(k: KeywordWeights, q: string, alias = 'i'): string {
  const old = `ts_rank(${alias}.tsv, websearch_to_tsquery('simple',${q}))`;
  if (!keywordForms(k)) return old;
  const w = (x: number) => Number.isFinite(x) && x > 0 ? Math.min(x, 1) : 0;
  return `coalesce(ts_rank(array[${w(k.d)},${w(k.d)},${w(k.b)},${w(k.a)}]::float4[], ${alias}.kw, mmx_kwq(${q})), ${old})`;
}

/**
 * The condition the facet counts use: the feed's filters, and under `q` a keyword match (words only, an
 * approximation of the hybrid search). The IDEA counts (M36) use it too, so they count as the tags do.
 */
export function facetWhere(p: Principal, o: ListOptions & { q?: string }, params: unknown[], k: KeywordWeights = OLD_KEYWORD): string {
  const q = o.q?.trim() || '';
  const base = filterSql(p, o, params, 'i', Boolean(q));
  if (!q) return base;
  params.push(q);
  return `${keywordMatchSql(k, `$${params.length}`)} and ${base}`;
}

/** Filters shared by the feed, search and counts. */
export function filterSql(p: Principal, o: ListOptions, params: unknown[], alias = 'i', search = false): string {
  const w = [visibleSql(p, params, alias)];
  const add = (sql: string, v: unknown) => { params.push(v); w.push(sql.replaceAll('?', `$${params.length}`)); };
  if (!o.includeArchived) w.push(`${alias}.archived_at is null`);
  if (o.kind) add(`${alias}.kind = ?`, o.kind);
  if (o.source) add(`${alias}.source = ?`, o.source);
  if (o.route) add(`${alias}.route = ?`, o.route);
  else if (!o.includeJunk) w.push(`coalesce(${alias}.route, '') <> 'ignore'`);
  // M43: not indexed = not in the feed, search, counts or IDEA selection; Junk (route ignore) still lists its junk
  // M53: a fork note is out of the index (no vectors, digest or IDEAs) and of search (its text only names other items),
  // but listed in the feed where its request's report would be
  if (!o.includeNoindex && o.route !== 'ignore') w.push(search ? indexableSql(alias) : `(${indexableSql(alias)} or ${alias}.extra ? 'fork')`);
  if (o.trust) add(`${alias}.trust = ?`, o.trust);
  if (o.since && o.since !== 'all') {
    const days = scopeDays(o.since);
    if (days !== null) add(`${alias}.created_at >= now() - make_interval(days => ?::int)`, days);
    else add(`${alias}.created_at >= ?`, o.since);
  }
  if (o.until) add(`${alias}.created_at < ?`, o.until);
  if (o.parentId !== undefined) add(`${alias}.parent_id = ?`, o.parentId);
  // M30: membership in the item's category list (only entries of at least 0.30 are stored); served by items_cat_list
  if (o.category === '__uncategorized__') {
    w.push(`(jsonb_typeof(coalesce(${alias}.extra #> '{enrich,categorize,list}', 'null'::jsonb)) <> 'array' or (${alias}.extra #> '{enrich,categorize,list}') = '[]'::jsonb)`);
  } else if (o.category) {
    add(`${alias}.extra #> '{enrich,categorize,list}' @> jsonb_build_array(jsonb_build_object('category', ?::text))`, o.category);
  }
  if (o.tags?.length) {
    for (const raw of o.tags) {
      const t = normTag(raw);
      if (!t) continue;
      params.push(t);
      const idx = `$${params.length}`;
      // Match normalised JSONB array (served by M33's GIN index) plus lower/trim fallback for un-backfilled rows
      w.push(`((${alias}.extra #> '{enrich,summarize,tags}') @> jsonb_build_array(${idx}::text) or exists (select 1 from jsonb_array_elements_text(coalesce(${alias}.extra->'enrich'->'summarize'->'tags', '[]'::jsonb)) jt where trim(both '-' from regexp_replace(ltrim(lower(btrim(jt)), '#'), '[[:space:]_-]+', '-', 'g')) = ${idx}))`);
    }
  }
  if (o.idea !== undefined) w.push(ideaFilterSql(p.user, o.idea, params, alias));
  if (o.minImportance !== undefined) add(`coalesce((${alias}.extra->'enrich'->'rank'->>'importance')::int, 0) >= ?`, o.minImportance);
  if (o.read !== undefined || o.starred !== undefined) {
    params.push(p.user);
    const us = `(select read, starred from user_state s where s.user_name = $${params.length} and s.item_id = ${alias}.id)`;
    if (o.read !== undefined) w.push(`coalesce((select read from ${us} x), false) = ${o.read ? 'true' : 'false'}`);
    if (o.starred !== undefined) w.push(`coalesce((select starred from ${us} x), false) = ${o.starred ? 'true' : 'false'}`);
  }
  return w.join(' and ');
}

export class Items {
  /** M47: the keyword weights search, the facets and the IDEA counts use (the core sets them from the settings). */
  keyword: KeywordWeights = OLD_KEYWORD;
  constructor(private db: PGlite) {}

  /**
   * Store an item, its original and its first jobs in one step (H28). A known source key (on the
   * item or a sighting) is never a second item: the existing id comes back with created=false.
   */
  async store(it: NewItem, jobs: JobSpec[] = []): Promise<{ id: number; created: boolean }> {
    return this.db.transaction(async tx => {
      const known = await findKey(tx, it.source, it.sourceKey);
      if (known) return { id: known, created: false };
      const r = await tx.query<{ id: number }>(
        `insert into items(kind,source,source_key,content_hash,title,body,url,author,sent_at,parent_id,extra,owner,visibility,
           trust,surface,audience,research_marker,held,patterns_version,route,noindex)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) returning id`,
        [it.kind, it.source, it.sourceKey, it.contentHash, it.title, it.body, it.url ?? null, it.author ?? null,
          it.sentAt ?? null, it.parentId ?? null, JSON.stringify(withCatList(it.extra ?? {})), it.owner, it.visibility, it.trust,
          it.surface ?? null, JSON.stringify(it.audience ?? []), it.researchMarker ?? false, it.held ?? false,
          it.patternsVersion ?? 0, it.route ?? null, it.noindex ?? null]);
      const id = Number(r.rows[0].id);
      await insertOriginal(tx, id, it.contentHash, it.original);
      for (const j of jobs) await tx.query(`insert into jobs(item_id,step,priority,state,estimate_id) values($1,$2,$3,$4,$5) on conflict do nothing`, [id, j.step, j.priority ?? 0, j.heldBy ? 'held' : 'ready', j.heldBy ?? null]);
      return { id, created: true };
    });
  }

  /** An update adds a new original and never alters an old one (H51). Jobs are (re)queued with it. */
  async update(id: number, u: { contentHash: string; title: string; body: string; held?: boolean; patternsVersion?: number;
    original: NewItem['original']; extra?: Record<string, unknown> }, jobs: JobSpec[] = []): Promise<void> {
    await this.db.transaction(async tx => {
      await insertOriginal(tx, id, u.contentHash, u.original);
      await tx.query(`update items set content_hash=$2, title=$3, body=$4, held=coalesce($5, held), patterns_version=coalesce($6, patterns_version),
        extra = (extra || $7::jsonb) - 'removed_upstream',
        archived_at = case when extra ? 'replaced_by' or research_marker then archived_at else null end,
        updated_at=now() where id=$1`,
        [id, u.contentHash, u.title, u.body, u.held ?? null, u.patternsVersion ?? null, JSON.stringify(u.extra ?? {})]);
      // M38: a connector update of a replaced original marks its REWRITE stale when the hash changed
      const after = (await tx.query<{ extra: any }>(`select extra from items where id=$1`, [id])).rows[0]?.extra;
      if (after?.replaced_by && after?.replaced_kind === 'rewrite') {
        const rwId = Number(after.replaced_by);
        const rwItem = (await tx.query<{ extra: any }>(`select extra from items where id=$1`, [rwId])).rows[0];
        if (rwItem?.extra?.rewrite && rwItem.extra.rewrite.original_hash !== u.contentHash) {
          await tx.query(`update items set extra = jsonb_set(extra, '{rewrite,stale}', 'true'::jsonb), updated_at=now() where id=$1`, [rwId]);
        } else if (rwItem?.extra?.rewrite?.stale && rwItem.extra.rewrite.original_hash === u.contentHash) {
          await tx.query(`update items set extra = extra #- '{rewrite,stale}', updated_at=now() where id=$1`, [rwId]);
        }
      }
      for (const j of jobs) await requeue(tx, id, j.step, j.priority ?? 0, j.heldBy ?? null);
    });
  }

  /** Item id holding an original with this hash and size: an obvious duplicate (D40). */
  async findByHash(hash: string, size: number): Promise<number | null> {
    const r = await this.db.query<{ item_id: number }>(`select item_id from originals where content_hash=$1 and size=$2 order by id limit 1`, [hash, size]);
    return r.rows.length ? Number(r.rows[0].item_id) : null;
  }

  async findByKey(source: string, key: string): Promise<number | null> { return findKey(this.db, source, key); }

  /** Facts about an item that ingest needs without a principal (internal). */
  async internal(id: number): Promise<{ id: number; content_hash: string; trust: string; owner: string; visibility: string;
    held: boolean; archived_at: string | null; source: string; kind: string; title: string; body: string; route: string | null; research_marker: boolean;
    author: string | null; url: string | null; parent_id: number | null; extra: Record<string, unknown>; created_at: string; source_key: string; noindex: string | null } | null> {
    const r = await this.db.query<any>(`select id,content_hash,trust,owner,visibility,held,archived_at,source,source_key,kind,title,body,route,research_marker,author,url,parent_id,extra,created_at,noindex from items where id=$1`, [id]);
    return r.rows[0] ? { ...r.rows[0], id: Number(r.rows[0].id), parent_id: r.rows[0].parent_id === null ? null : Number(r.rows[0].parent_id) } : null;
  }

  /** The existing item was seen again under another source or key (D40). */
  async sighting(itemId: number, source: string, key: string): Promise<void> {
    await this.db.query(`insert into sightings(item_id,source,source_key) values($1,$2,$3) on conflict(source,source_key) do nothing`, [itemId, source, key]);
  }

  // ---- the read function ----

  async get(p: Principal, id: number): Promise<ItemRow | null> {
    const params: unknown[] = [id];
    const r = await this.db.query<ItemRow>(`select ${COLS} from items i where i.id=$1 and ${visibleSql(p, params)}`, params);
    return r.rows[0] ? norm(r.rows[0]) : null;
  }

  async list(p: Principal, o: ListOptions = {}): Promise<ItemRow[]> {
    const params: unknown[] = [];
    const where = filterSql(p, o, params);
    params.push(Math.min(o.limit ?? 20, 200), o.offset ?? 0);
    // demoted items (more downs than ups, M29) come after every other item, in SQL so paging stays correct
    const r = await this.db.query<ItemRow>(`select ${COLS} from items i where ${where} order by (${demotedSql('i')}) asc, i.id desc limit $${params.length - 1} offset $${params.length}`, params);
    return r.rows.map(norm);
  }

  /** Items held back by the secret scan, for the owner to release or purge (Secrets.md). */
  async heldItems(p: Principal, limit = 50): Promise<ItemRow[]> {
    const params: unknown[] = [];
    const where = filterSql(p, {}, params);
    params.push(Math.min(limit, 200));
    const r = await this.db.query<ItemRow>(`select ${COLS} from items i where i.held and ${where} order by i.id desc limit $${params.length}`, params);
    return r.rows.map(norm);
  }

  /**
   * Research suggestions waiting for the owner (Research.md): a suggested item in the feed, or a research request,
   * which is archived and out of the index by design (M39, M43), whatever its route: To confirm lists what the feed
   * strip lists. A dismissed one is 'dismissed', not 'suggested'.
   */
  async suggestions(p: Principal, limit = 50): Promise<ItemRow[]> {
    const params: unknown[] = [];
    const where = filterSql(p, {}, params);
    const vis = visibleSql(p, params);
    params.push(Math.min(limit, 200));
    const r = await this.db.query<ItemRow>(`select ${COLS} from items i where i.extra->'research'->>'state' = 'suggested' and ((${where}) or (${REQUEST_I} and ${vis})) order by i.id desc limit $${params.length}`, params);
    return r.rows.map(norm);
  }

  /** A folder (a view, not a place): junk, unclear or proposals. */
  async folder(p: Principal, name: string, limit = 50): Promise<ItemRow[]> {
    if (name === 'proposals') return this.suggestions(p, limit);
    const route = name === 'junk' ? 'ignore' : name === 'unclear' ? 'unclear' : null;
    if (!route) throw new Error('folder is junk, unclear or proposals');
    return this.list(p, { route, limit });
  }

  /** Junk older than `days` that nobody starred and that is not held: purged by the daily schedule. */
  async oldJunk(days: number, limit = 500): Promise<number[]> {
    const r = await this.db.query<{ id: number }>(
      `select i.id from items i where i.route = 'ignore' and not i.held and ($1 <= 0 or i.updated_at < now() - make_interval(days => $1))
         and not exists (select 1 from user_state s where s.item_id = i.id and s.starred) order by i.id limit $2`, [days, limit]);
    return r.rows.map(x => Number(x.id));
  }

  /** A [[name]] link inside one folder source: the page <anything>/name.md of that source. */
  async byWikilink(source: string, name: string): Promise<number | null> {
    const n = name.split('|')[0].split('#')[0].trim().toLowerCase();
    if (!/^[\p{L}\p{N}._ -]{1,120}$/u.test(n)) return null;
    const r = await this.db.query<{ id: number }>(`select id from items where source = $1 and archived_at is null
      and (lower(source_key) like '%/' || $2 || '.md') order by id limit 1`, [source, n.replace(/[%_]/g, '\\$&')]);
    return r.rows.length ? Number(r.rows[0].id) : null;
  }

  /** Items memex has asked the owner about, by the bus id of the question. */
  /** M53: the request whose "which one?" question this chat message answers (only while it still asks). */
  async byChoiceAsk(busMessageId: string): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(`select id from items where extra->'research'->>'ask_bus_id' = $1 and extra->'research'->>'state' = 'choose' limit 1`, [busMessageId]);
    return r.rows.length ? Number(r.rows[0].id) : null;
  }

  async byAsk(busMessageId: string): Promise<number | null> {
    const r = await this.db.query<{ id: number }>(`select id from items where extra->'ask'->>'bus_message_id' = $1 limit 1`, [busMessageId]);
    return r.rows.length ? Number(r.rows[0].id) : null;
  }

  /** Unclear items not asked about yet, oldest first; and how many were asked today. */
  async toAsk(limit: number): Promise<{ id: number; title: string; source: string; author: string | null }[]> {
    const r = await this.db.query<any>(`select id, title, source, author from items where route = 'unclear' and archived_at is null and not held
      and not research_marker and not extra ? 'replaced_by'
      and not exists (select 1 from research_runs rr where rr.item_id = items.id)
      and extra->'ask' is null order by id limit $1`, [limit]);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id) }));
  }
  async askedToday(): Promise<number> {
    const r = await this.db.query<{ n: number }>(`select count(*)::int n from items where (extra->'ask'->>'at')::timestamptz > now() - interval '1 day'`);
    return Number(r.rows[0].n);
  }

  /** The last item of one chat author, for joining short messages into one (merge window in minutes relative to arrival time). */
  async lastChatItem(source: string, chatId: string, author: string | null, minutes: number, at?: string | null): Promise<{ id: number; source_key: string; title: string; body: string; was_archived?: boolean } | null> {
    const r = await this.db.query<any>(`select id, source_key, title, body, archived_at is not null as was_archived from items where source = $1 and extra->'chat'->>'id' = $2
      and author is not distinct from $3 and not held
      and (archived_at is null or (coalesce((extra->>'short_request')::boolean, false) and not extra ? 'replaced_by'))
      and not (research_marker and coalesce((extra->>'short_request')::boolean, false) = false)
      and coalesce((extra->'chat'->>'last_at')::timestamptz, sent_at, updated_at) >= coalesce($5::timestamptz, now()) - make_interval(mins => $4)
      and coalesce((extra->'chat'->>'last_at')::timestamptz, sent_at, updated_at) <= coalesce($5::timestamptz, now()) + interval '5 seconds'
      order by coalesce((extra->'chat'->>'last_at')::timestamptz, sent_at, updated_at) desc, id desc limit 1`, [source, chatId, author, minutes, at ?? null]);
    return r.rows.length ? { ...r.rows[0], id: Number(r.rows[0].id) } : null;
  }

  /** Record the arrival time of the latest message joined onto a chat item (M6). */
  async setChatLastAt(id: number, at: string | null): Promise<void> {
    if (at !== null) {
      await this.db.query(`update items set extra = jsonb_set(extra, '{chat,last_at}', to_jsonb($2::text), true) where id=$1`, [id, at]);
    } else {
      // Live message with no own timestamp joining an item that already carries sent_at/last_at: advance last_at to now()
      await this.db.query(
        `update items set extra = jsonb_set(extra, '{chat,last_at}', to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), true)
         where id=$1 and (sent_at is not null or extra->'chat'->>'last_at' is not null)`,
        [id],
      );
    }
  }

  async count(p: Principal, o: ListOptions = {}): Promise<number> {
    const params: unknown[] = [];
    const r = await this.db.query<{ n: number }>(`select count(*)::int n from items i where ${filterSql(p, o, params)}`, params);
    return r.rows[0].n;
  }

  async countToday(p: Principal): Promise<number> {
    const params: unknown[] = [];
    const r = await this.db.query<{ n: number }>(`select count(*)::int n from items i where ${filterSql(p, {}, params)} and i.created_at >= current_date`, params);
    return r.rows[0].n;
  }

  /**
   * Visibility-filtered item counts per source, category (+ uncategorized), kind, route, and total.
   * Each facet dimension applies all OTHER active filters plus optional keyword query `q`.
   * Note: under `q`, counts use keyword match (keywordMatchSql, the same as search's) as an approximation
   * of hybrid search (keyword + vector), keeping facet counts and result-range `total` on the same basis.
   */
  async facets(
    p: Principal,
    o: ListOptions & { q?: string } = {},
  ): Promise<{
    sources: { name: string; title?: string; count: number }[];
    categories: { name: string; count: number }[];
    uncategorized: number;
    kinds: { name: string; count: number }[];
    routes: { name: string; count: number }[];
    topTags: { name: string; count: number }[];
    newTags: { name: string; count: number; first_seen: string }[];
    total: number;
  }> {
    const q = o.q?.trim() || '';
    const buildWhere = (opts: ListOptions, params: unknown[]) => facetWhere(p, { ...opts, q }, params, this.keyword);

    // Total matching ALL active filters
    const tp: unknown[] = [];
    const tWhere = buildWhere(o, tp);
    const totalRes = await this.db.query<{ n: number }>(`select count(*)::int as n from items i where ${tWhere}`, tp);

    // Sources (excluding source filter, joined with sources table for optional display title)
    const sp: unknown[] = [];
    const sWhere = buildWhere({ ...o, source: undefined }, sp);
    const sourcesRes = await this.db.query<{ name: string; title: string | null; count: number }>(
      `select i.source as name, nullif(s.settings->>'title', '') as title, count(*)::int as count
       from items i left join sources s on s.name = i.source
       where ${sWhere} group by i.source, s.settings->>'title' order by count desc, name asc`, sp);
    const sources = sourcesRes.rows.map(r => {
      const title = r.title || BUILTIN_SOURCE_TITLES[r.name];
      return title ? { name: r.name, title, count: r.count } : { name: r.name, count: r.count };
    });

    // Categories + uncategorized (excluding category filter)
    const cp: unknown[] = [];
    const cWhere = buildWhere({ ...o, category: undefined }, cp);
    const categories = await this.db.query<{ name: string; count: number }>(
      `select c->>'category' as name, count(*)::int as count
       from items i, jsonb_array_elements(case when jsonb_typeof(i.extra #> '{enrich,categorize,list}') = 'array' then i.extra #> '{enrich,categorize,list}' else '[]'::jsonb end) c
       where ${cWhere} and coalesce(c->>'category', '') <> ''
       group by name order by count desc, name asc`, cp);
    const up: unknown[] = [];
    const uWhere = buildWhere({ ...o, category: undefined }, up);
    const uncatRes = await this.db.query<{ n: number }>(
      `select count(*)::int as n from items i where ${uWhere} and (jsonb_typeof(coalesce(i.extra #> '{enrich,categorize,list}', 'null'::jsonb)) <> 'array' or (i.extra #> '{enrich,categorize,list}') = '[]'::jsonb)`, up);

    // Kinds (excluding kind filter)
    const kp: unknown[] = [];
    const kWhere = buildWhere({ ...o, kind: undefined }, kp);
    const kinds = await this.db.query<{ name: string; count: number }>(
      `select i.kind as name, count(*)::int as count from items i where ${kWhere} group by i.kind order by count desc, name asc`, kp);

    // Routes (excluding route filter)
    const rp: unknown[] = [];
    const rWhere = buildWhere({ ...o, route: undefined }, rp);
    const routes = await this.db.query<{ name: string; count: number }>(
      `select i.route as name, count(*)::int as count from items i where ${rWhere} and coalesce(i.route, '') <> '' group by i.route order by count desc, name asc`, rp);

    // M33 tags, under every active filter (a tag filter included: the counts narrow as tags are chosen).
    // Top: the most used among items of the last 3 months. New: first seen in the last 2 weeks (the
    // earliest visible item carrying it), not among the top 10, sorted by count desc then name.
    const gp: unknown[] = [];
    // Top tags (3 months) and New tags (2 weeks) keep their own fixed windows independent of `since`
    const gWhere = buildWhere({ ...o, since: undefined }, gp);
    const tagRows = (await this.db.query<{ name: string; count: number; recent: number; first_seen: string; fresh: boolean }>(
      `select t as name, count(*)::int as count,
              count(*) filter (where i.created_at > now() - interval '3 months')::int as recent,
              min(i.created_at) as first_seen, min(i.created_at) > now() - interval '14 days' as fresh
       from items i, jsonb_array_elements_text(case when jsonb_typeof(i.extra #> '{enrich,summarize,tags}') = 'array' then i.extra #> '{enrich,summarize,tags}' else '[]'::jsonb end) t
       where ${gWhere} group by t`, gp)).rows;
    const top = tagRows.filter(t => t.recent > 0).sort((a, b) => b.recent - a.recent || a.name.localeCompare(b.name));
    const top10 = new Set(top.slice(0, 10).map(t => t.name));
    // M52: Top tags shows only tags on >= 2 items, but always keeps an active (selected) tag so it can be untoggled
    const activeTags = new Set((o.tags ?? []).map(t => typeof t === 'string' ? t : ''));
    const topTags = top.filter(t => t.recent >= 2 || activeTags.has(t.name)).slice(0, 50).map(t => ({ name: t.name, count: Number(t.recent) }));
    const newTags = tagRows.filter(t => t.fresh && !top10.has(t.name))
      .sort((a, b) => Number(b.count) - Number(a.count) || a.name.localeCompare(b.name))
      .slice(0, 50).map(t => ({ name: t.name, count: Number(t.count), first_seen: new Date(t.first_seen).toISOString() }));

    return {
      sources,
      categories: categories.rows,
      uncategorized: uncatRes.rows[0]?.n ?? 0,
      kinds: kinds.rows,
      routes: routes.rows,
      topTags,
      newTags,
      total: totalRes.rows[0]?.n ?? 0,
    };
  }

  /**
   * M33 /tags: every tag on items the principal may see (archived left out), with its count and the date
   * it was first seen; sorted by count, name or newest; a prefix search (normalised like a tag); paged.
   */
  async tags(p: Principal, o: { sort?: 'count' | 'name' | 'newest'; prefix?: string; limit?: number; offset?: number } = {}):
    Promise<{ tags: { name: string; count: number; first_seen: string }[]; total: number }> {
    const params: unknown[] = [];
    const vis = visibleSql(p, params, 'i');
    let pre = '';
    const prefix = o.prefix ? normTag(o.prefix) : '';
    if (prefix) { params.push(prefix.replace(/[\\%_]/g, m => '\\' + m) + '%'); pre = `and t like $${params.length}`; }
    const order = o.sort === 'name' ? 'name asc' : o.sort === 'newest' ? 'first_seen desc, name asc' : 'count desc, name asc';
    const limit = Math.max(1, Math.min(Math.trunc(o.limit ?? 100), 500)), offset = Math.max(0, Math.trunc(o.offset ?? 0));
    params.push(limit, offset);
    const r = await this.db.query<{ name: string; count: number; first_seen: string; total: number }>(
      `select t as name, count(*)::int as count, min(i.created_at) as first_seen, count(*) over ()::int as total
       from items i, jsonb_array_elements_text(case when jsonb_typeof(i.extra #> '{enrich,summarize,tags}') = 'array' then i.extra #> '{enrich,summarize,tags}' else '[]'::jsonb end) t
       where i.archived_at is null and ${indexableSql('i')} and coalesce(i.route, '') <> 'ignore' and ${vis} ${pre}
       group by t order by ${order} limit $${params.length - 1} offset $${params.length}`, params);
    const total = r.rows[0]?.total ?? (offset ? (await this.tags(p, { ...o, limit: 1, offset: 0 })).total : 0);
    return { tags: r.rows.map(x => ({ name: x.name, count: Number(x.count), first_seen: new Date(x.first_seen).toISOString() })), total: Number(total) };
  }

  /**
   * M33 backfill, at start: every stored tag list in one spelling (no model calls). Idempotent: a list
   * already normalised is not written; done once per version (meta tags_normalized).
   */
  async normalizeTags(batch = 500): Promise<number> {
    let changed = 0, after = 0;
    for (;;) {
      const rows = (await this.db.query<{ id: number; tags: unknown }>(
        `select id, extra #> '{enrich,summarize,tags}' tags from items
         where id > $1 and jsonb_typeof(extra #> '{enrich,summarize,tags}') = 'array' order by id limit $2`, [after, batch])).rows;
      if (!rows.length) break;
      for (const row of rows) {
        const next = normTags(row.tags);
        if (JSON.stringify(next) !== JSON.stringify(row.tags)) {
          await this.db.query(`update items set extra = jsonb_set(extra, '{enrich,summarize,tags}', $2::jsonb) where id=$1`, [row.id, JSON.stringify(next)]);
          changed++;
        }
      }
      after = Number(rows[rows.length - 1].id);
    }
    return changed;
  }

  /**
   * Stored importance written by rank@1 (it gave +1 for "younger than 2 days", which never aged out) is
   * written again by `score`, marked with `instruction`. Once, at start: the rank@1 mark is the guard.
   * updated_at is not touched (the item did not change).
   */
  async rerankStale(score: (sig: { trusted: boolean; nearCopy: boolean; ignored: boolean; kind: string }) => number, instruction: string, batch = 500): Promise<number> {
    let n = 0;
    for (;;) {
      const rows = (await this.db.query<{ id: number; kind: string; trust: string; route: string | null; near: unknown }>(
        `select id, kind, trust, route, extra #> '{enrich,dedup,near_copy_of}' near from items
         where extra #>> '{enrich,rank,instruction}' = 'rank@1' order by id limit $1`, [batch])).rows;
      if (!rows.length) break;
      for (const r of rows) {
        const imp = score({ trusted: r.trust === 'trusted', nearCopy: Boolean(r.near), ignored: r.route === 'ignore', kind: r.kind });
        await this.db.query(`update items set extra = jsonb_set(extra, '{enrich,rank}', (extra #> '{enrich,rank}') || jsonb_build_object('importance', $2::int, 'instruction', $3::text)) where id=$1`,
          [r.id, imp, instruction]);
        n++;
      }
    }
    return n;
  }

  /** Visible non-archived items that share an original content_hash (D40) or near-copy link with id. */
  async duplicates(p: Principal, id: number, limit = 20): Promise<{ id: number; title: string; kind: string; source: string; created_at: string; how: 'exact' | 'near-copy' }[]> {
    const it = await this.get(p, id);
    if (!it) return [];
    const params: unknown[] = [id];
    const vis = visibleSql(p, params, 'i');
    params.push(Math.max(1, Math.min(limit, 100)));
    const r = await this.db.query<any>(
      `select i.id, i.title, i.kind, i.source, i.created_at,
         case when exists (
           select 1 from originals o1 join originals o2 on o2.content_hash = o1.content_hash
           where o1.item_id = $1 and o2.item_id = i.id
         ) then 'exact' else 'near-copy' end as how
       from items i
       where i.id <> $1 and i.archived_at is null and ${vis}
         and (
           exists (
             select 1 from originals o1 join originals o2 on o2.content_hash = o1.content_hash
             where o1.item_id = $1 and o2.item_id = i.id
           )
           or i.extra->'enrich'->'dedup'->>'near_copy_of' = $1::text
           or i.id::text = (select x.extra->'enrich'->'dedup'->>'near_copy_of' from items x where x.id = $1)
         )
       order by i.id desc limit $${params.length}`, params);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id) }));
  }

  /**
   * Full-text search inside the visibility filter (Search.md: full text first). M47: with keyword weights, word forms
   * in every configuration and the weighted fields; the snippet is the summary when the body itself has no match.
   * M47 tune 2, bounded (the database runs in this process: one long query stops every surface): the query's tsquery
   * is made once, not per row; the snippets are made only for the rows returned, within KW_SNIPPET_BUDGET_MS; the OR
   * fallback reads at most KW_OR_CANDIDATES items, and is skipped when the main query already took KW_OR_BUDGET_MS.
   */
  async searchText(p: Principal, q: string, o: ListOptions = {}, k: KeywordWeights = this.keyword, opt: { snippets?: boolean } = {}): Promise<KeywordRow[]> {
    const limit = Math.min(o.limit ?? 20, 200);
    if (!keywordForms(k)) {
      // the keyword half as before M47, exactly
      const params: unknown[] = [q];
      const where = filterSql(p, o, params, 'i', true);
      params.push(limit);
      const r = await this.db.query<any>(
        `select ${COLS}, ts_rank(i.tsv, websearch_to_tsquery('simple',$1)) score,
           ${opt.snippets === false ? `''` : `ts_headline('simple', i.body, websearch_to_tsquery('simple',$1), 'MaxFragments=1,MaxWords=25,MinWords=8')`} snippet
         from items i where i.tsv @@ websearch_to_tsquery('simple',$1) and ${where}
         order by score desc, i.id desc limit $${params.length}`, params);
      return r.rows.map(norm);
    }
    const t0 = performance.now();
    const kq = (await this.db.query<{ q: string }>(`select mmx_kwq($1)::text q`, [q])).rows[0]?.q ?? '';
    const params: unknown[] = [q, kq];
    const where = filterSql(p, o, params, 'i', true);
    params.push(limit);
    const K = `$2::tsquery`, old = `websearch_to_tsquery('simple',$1)`;
    const w = (x: number) => Number.isFinite(x) && x > 0 ? Math.min(x, 1) : 0;
    const rank = `coalesce(ts_rank(array[${w(k.d)},${w(k.d)},${w(k.b)},${w(k.a)}]::float4[], i.kw, ${K}), ts_rank(i.tsv, ${old}))`;
    const match = `(i.kw @@ ${K} or (i.kw is null and i.tsv @@ ${old}))`;
    const ab = k.ab ? `, coalesce(ts_filter(i.kw, '{a,b}') @@ ${K}, false) ab` : '';
    // M47 tune 2, exact first: the old keyword list (its items, its order) heads the list; word forms add the rest after
    const r = await this.db.query<any>(k.exact === true
      ? `select ${COLS}, coalesce(i.tsv @@ ${old}, false) exact,
           case when i.tsv @@ ${old} then ts_rank(i.tsv, ${old}) else ${rank} end score${ab}
         from items i where (${match} or i.tsv @@ ${old}) and ${where}
         order by exact desc, score desc, i.id desc limit $${params.length}`
      : `select ${COLS}, ${rank} score${ab}
         from items i where ${match} and ${where}
         order by score desc, i.id desc limit $${params.length}`, params);
    const all: KeywordRow[] = r.rows.map((x: any) => ({ ...norm(x), snippet: '' }));
    if ((k.or ?? 0) > 0 && all.length < limit && (!k.strict || !all.length) && performance.now() - t0 < KW_OR_BUDGET_MS) {
      all.push(...await this.searchSome(p, q, kq, o, k, limit - all.length));
    }
    if (opt.snippets !== false) await this.keywordSnippets(all, q, t0);
    return all;
  }

  /** M47 tune 2: the snippets of the rows returned only, a few at a time, while the time budget lasts. */
  private async keywordSnippets(rows: KeywordRow[], q: string, t0: number): Promise<void> {
    const made = new Map<number, string>();
    const groups = [
      { ids: rows.filter(r => r.exact).map(r => r.id), sql: `ts_headline('simple', body, websearch_to_tsquery('simple',$1), 'MaxFragments=1,MaxWords=25,MinWords=8')` },
      { ids: rows.filter(r => !r.exact).map(r => r.id), sql: `mmx_kwheadline(body, $1)` },
    ];
    for (const g of groups) for (let i = 0; i < g.ids.length; i += 10) {
      if (performance.now() - t0 >= KW_SNIPPET_BUDGET_MS) break;
      const r = await this.db.query<{ id: number; s: string }>(`select id, ${g.sql} s from items where id = any($2::bigint[])`, [q, g.ids.slice(i, i + 10)]);
      for (const x of r.rows) made.set(Number(x.id), x.s);
    }
    for (const x of rows) {
      const s = made.get(x.id);
      if (s !== undefined && (x.exact || s.includes('<b>'))) { x.snippet = s; continue; }
      const sum = (x.extra as any)?.enrich?.summarize?.summary;
      x.snippet = typeof sum === 'string' && sum.trim() ? sum.trim().slice(0, 240) : (s ?? String(x.body ?? '').slice(0, 240));
    }
  }

  /**
   * M47 tune, the OR fallback (behind `or`): items that have some of the query's words but not all, at least the share
   * `or` of them, by that share and then by weighted rank (in the RRF at that share). They come after every item that
   * has all the words, so they only fill the list a long query leaves short. Bounded: each word's tsquery made once,
   * the share read on at most KW_OR_CANDIDATES items (those of the best rank under the OR of the words, by the index).
   */
  private async searchSome(p: Principal, q: string, kq: string, o: ListOptions, k: KeywordWeights, limit: number): Promise<KeywordRow[]> {
    const words = [...new Set((q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_.-]*/gu) ?? []))].slice(0, 8);
    if (words.length < 2) return [];
    const wqs = (await this.db.query<{ q: string }>(`select mmx_kwq(w)::text q from unnest($1::text[]) with ordinality u(w, n) order by n`, [words])).rows.map(r => r.q).filter(x => x.trim());
    if (wqs.length < 2) return [];
    const orq = wqs.map(x => `(${x})`).join(' | ');
    const params: unknown[] = [q, kq, orq, ...wqs];
    const where = filterSql(p, o, params, 'i', true);
    params.push(limit);
    const need = k.or ?? 0;   // the share alone (0.25 of five words is two of them; 0.1 lets one word do)
    const w = (x: number) => Number.isFinite(x) && x > 0 ? Math.min(x, 1) : 0;
    const share = `(${wqs.map((_, j) => `(i.kw @@ $${j + 4}::tsquery)::int`).join(' + ')})::float / ${words.length}`;
    const r = await this.db.query<any>(
      `with c as (
         select i.id, ts_rank(array[${w(k.d)},${w(k.d)},${w(k.b)},${w(k.a)}]::float4[], i.kw, $3::tsquery) score from items i
         where i.kw @@ $3::tsquery and not (i.kw @@ $2::tsquery) and not coalesce(i.tsv @@ websearch_to_tsquery('simple',$1), false) and ${where}
         order by score desc, i.id desc limit ${KW_OR_CANDIDATES})
       select * from (
         select ${COLS}, c.score, ${share} share${k.ab ? `, coalesce(ts_filter(i.kw, '{a,b}') @@ $3::tsquery, false) ab` : ''}
         from c join items i on i.id = c.id) x
       where share >= ${need} - 1e-9 order by share desc, score desc, id desc limit $${params.length}`, params);
    return r.rows.map((x: any) => ({ ...norm(x), snippet: '', share: Math.round(Number(x.share) * 1000) / 1000 }));
  }

  /** M47: the stemming configurations the keyword index is built with (kw_config). */
  async keywordConfigs(): Promise<string[]> {
    return (await this.db.query<{ configs: string[] }>(`select configs from kw_config where id = 1`)).rows[0]?.configs ?? [];
  }

  /** M47: set them (names checked against pg_ts_config; 'simple' is always there). True when they changed. */
  async setKeywordConfigs(names: string[]): Promise<boolean> {
    const known = new Set((await this.db.query<{ n: string }>(`select cfgname n from pg_ts_config`)).rows.map(r => r.n));
    const list = [...new Set(names)].filter(n => n !== 'simple' && known.has(n));
    if (list.join(',') === (await this.keywordConfigs()).join(',')) return false;
    await this.db.query(`insert into kw_config(id, configs) values (1, $1) on conflict (id) do update set configs = excluded.configs`, [list]);
    return true;
  }

  /** M47: items whose keyword index is missing or was built with other configurations, and all items. */
  async keywordStale(): Promise<{ items: number; stale: number; configs: string[] }> {
    const configs = await this.keywordConfigs();
    const r = await this.db.query<{ items: number; stale: number }>(
      `select count(*)::int items, count(*) filter (where kw is null or kw_cfg is distinct from $1)::int stale from items`, [configs.join(',')]);
    return { ...r.rows[0], configs };
  }

  /**
   * M47: rebuild the keyword index of up to `limit` items after id `after` (the trigger builds it): the stale ones,
   * or with `all` every one. Returns the last id done, or null when there is nothing left.
   */
  async keywordRebuild(after: number, limit: number, all = false): Promise<{ last: number | null; done: number }> {
    const cfg = (await this.keywordConfigs()).join(',');
    const r = await this.db.query<{ id: number }>(
      `update items set kw_cfg = null where id in (
         select id from items where id > $1 ${all ? '' : 'and (kw is null or kw_cfg is distinct from $3)'} order by id limit $2)
       returning id`, all ? [after, limit] : [after, limit, cfg]);
    if (!r.rows.length) return { last: null, done: 0 };
    return { last: Math.max(...r.rows.map(x => Number(x.id))), done: r.rows.length };
  }

  async originals(p: Principal, id: number): Promise<{ id: number; size: number; truncated: boolean; meta: unknown; content_hash: string; created_at: string }[]> {
    if (!(await this.get(p, id))) return [];
    const r = await this.db.query<any>(`select id,size,truncated,meta,content_hash,created_at from originals where item_id=$1 order by id`, [id]);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id) }));
  }

  async originalBytes(p: Principal, id: number): Promise<Uint8Array | null> {
    if (!(await this.get(p, id))) return null;
    const r = await this.db.query<{ bytes: Uint8Array }>(`select bytes from originals where item_id=$1 order by id desc limit 1`, [id]);
    return r.rows[0]?.bytes ?? null;
  }

  /** The newest original (bytes and meta) of an item, for internal worker steps (M46 extract). */
  async latestOriginal(itemId: number): Promise<{ bytes: Uint8Array; meta: any } | null> {
    const r = await this.db.query<{ bytes: Uint8Array; meta: any }>(`select bytes, meta from originals where item_id=$1 order by id desc limit 1`, [itemId]);
    if (!r.rows.length) return null;
    return { bytes: r.rows[0].bytes, meta: r.rows[0].meta ?? {} };
  }

  /** M46: store the extracted Markdown body and extract metadata without touching originals. */
  async setExtractedBody(id: number, body: string, contentHash: string, extractMeta: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `update items set body=$2, content_hash=$3, extra = coalesce(extra, '{}'::jsonb) || jsonb_build_object('extract', $4::jsonb), updated_at=now() where id=$1`,
      [id, body, contentHash, JSON.stringify(extractMeta)],
    );
  }

  /**
   * M46: stored page documents eligible for the one-time extract pass (not archived, not held,
   * skips M42 research references, skips M43 flagged/replaced items, skips items already extracted
   * with the model, and skips sources with external_models off).
   */
  /**
   * M44: summarized, indexed items with no digest for this embedding model (the backfill's list), and how many of
   * them already have a digest job waiting. Items whose source keeps external models off are left out.
   */
  async digestsMissing(model: string): Promise<{ ids: number[]; queued: number; sets: number }> {
    const r = await this.db.query<{ id: number; queued: boolean; sets: number }>(
      `select i.id::int id, exists (select 1 from jobs j where j.item_id = i.id and j.step = 'digest' and j.state in ('ready','running','held')) queued,
         (select 2 - count(distinct c.vset)::int from chunks c where c.item_id = i.id and c.model = $1 and c.vset in ('digest','digest_owner')) sets
       from items i left join sources s on s.name = i.source
       where i.archived_at is null and not i.held and ${indexableSql('i')}
         and coalesce(i.route, 'content') not in ('ignore','unclear')
         and coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> ''
         and coalesce((i.extra->'ingest'->>'external_models')::boolean, true) and coalesce(s.external_models, true)
         and (select count(distinct c.vset) from chunks c where c.item_id = i.id and c.model = $1 and c.vset in ('digest','digest_owner')) < 2
       order by i.id`, [model]);
    return { ids: r.rows.filter(x => !x.queued).map(x => x.id), queued: r.rows.filter(x => x.queued).length, sets: r.rows.reduce((n, x) => n + x.sets, 0) };
  }

  /**
   * Items eligible for AI enrichment now (source allows external models, not flagged/ignored/held/archived,
   * not a pure request, not awaiting triage) that lack a summary or body vectors. Reports unqueued ids,
   * already-queued count, and breakdowns by source and by last enrich skip/status reason.
   */
  async enrichMissing(source?: string): Promise<{ ids: number[]; queued: number; by_source: Record<string, number>; by_reason: Record<string, number> }> {
    const params: unknown[] = [];
    const srcFilter = source ? (params.push(source), `and i.source = $${params.length}`) : '';
    const r = await this.db.query<{ id: number; source: string; queued: boolean; reason: string }>(
      `select i.id::int id, i.source,
         (je.state in ('ready','running','waiting','held')) is true queued,
         coalesce(
           nullif(je.result->>'skipped', ''),
           case when je.state = 'failed' then 'failed'
                when je.state = 'done' then 'done (incomplete)'
                when je.id is null then 'never queued'
                else je.state end
         ) reason
       from items i
       left join sources s on s.name = i.source
       left join jobs je on je.item_id = i.id and je.step = 'enrich'
       where i.archived_at is null
         and not i.held
         and i.trust = 'trusted'
         and ${indexableSql('i')}
         and coalesce(i.route, 'content') not in ('ignore','unclear')
         and not (i.research_marker and i.kind in ('note','message','mail') and i.url is null and not i.extra ? 'link')
         and not exists (select 1 from jobs jt where jt.item_id = i.id and jt.step = 'triage' and jt.state in ('ready','running','waiting','held'))
         and ((s.name is not null and s.external_models = true)
           or (s.name is null and coalesce((i.extra->'ingest'->>'external_models')::boolean, true) = true))
         and (
           jsonb_typeof(i.extra #> '{enrich,summarize}') is distinct from 'object'
           or (
             not exists (select 1 from chunks c where c.item_id = i.id and c.vset = 'body')
             and btrim(coalesce(i.title, '') || coalesce(i.body, '')) <> ''
           )
         )
         ${srcFilter}
       order by i.id`,
      params,
    );
    const by_source: Record<string, number> = {};
    const by_reason: Record<string, number> = {};
    const ids: number[] = [];
    let queued = 0;
    for (const row of r.rows) {
      if (row.queued) { queued++; continue; }
      ids.push(row.id);
      by_source[row.source] = (by_source[row.source] ?? 0) + 1;
      by_reason[row.reason] = (by_reason[row.reason] ?? 0) + 1;
    }
    return { ids, queued, by_source, by_reason };
  }

  /**
   * Queue enrich jobs for a batch of eligible item ids (idempotent: skips items already ready/running/waiting/held).
   * For items whose live source now allows external models, clears the old ingest.external_models=false stamp
   * so mayCallModel() lets enrich and its chained digest/link steps run.
   */
  async queueEnrichMissingBatch(ids: number[]): Promise<number> {
    if (!ids.length) return 0;
    return this.db.transaction(async tx => {
      await tx.query(
        `update items i
         set extra = jsonb_set(coalesce(i.extra, '{}'::jsonb), '{ingest,external_models}', 'true'::jsonb, true)
         from sources s
         where i.id = any($1::bigint[])
           and s.name = i.source
           and s.external_models = true
           and coalesce((i.extra->'ingest'->>'external_models')::boolean, true) = false`,
        [ids],
      );
      const pending = await tx.query<{ id: number }>(
        `select i.id::int id from items i
         where i.id = any($1::bigint[])
           and not exists (select 1 from jobs j where j.item_id = i.id and j.step = 'enrich' and j.state in ('ready','running','waiting','held'))
         order by i.id`,
        [ids],
      );
      for (const row of pending.rows) await requeue(tx, row.id, 'enrich');
      return pending.rows.length;
    });
  }

  async pagesToExtract(): Promise<{ id: number; source: string; queued: boolean }[]> {
    const r = await this.db.query<{ id: number | string; source: string; queued: boolean }>(
      `select i.id, i.source,
         exists (select 1 from jobs j where j.item_id = i.id and j.step = 'extract' and j.state in ('ready','running','waiting')) queued
       from items i
       left join sources s on s.name = i.source
       where i.kind = 'page'
         and i.archived_at is null
         and not i.held
         and i.trust = 'trusted'
         and i.source <> 'research'
         and coalesce(i.route, 'content') <> 'ignore'
         and coalesce(i.extra->>'replaced_kind', '') = ''
         and coalesce(i.extra->'research'->>'state', '') <> 'deciding'
         and ${indexableSql('i')}
         and coalesce(i.extra->'extract'->>'how', '') <> 'model'
         and coalesce((i.extra->'ingest'->>'external_models')::boolean, true) = true
         and coalesce(s.external_models, true) = true
       order by i.id`,
    );
    return r.rows.map(x => ({ id: Number(x.id), source: x.source, queued: Boolean(x.queued) }));
  }

  /** The meta of the item's newest original (an empty object when none). */
  async latestOriginalMeta(itemId: number): Promise<any> {
    const r = await this.db.query<{ meta: any }>(`select meta from originals where item_id=$1 order by id desc limit 1`, [itemId]);
    return r.rows[0]?.meta ?? {};
  }

  /** Mark the item's newest original as seen by the page repair `mark` (meta only). */
  async markLatestOriginalRepaired(itemId: number, mark: string): Promise<void> {
    await this.db.query(`update originals set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('repaired', $2::text)
      where id = (select id from originals where item_id = $1 order by id desc limit 1)`, [itemId, mark]);
  }

  /**
   * Pages the repair fetches again (not archived, an http(s) address): one page by id, or every page that shows
   * the old fetch damage and was not fetched again by `mark` already; with whether a refetch is already queued.
   */
  async pagesToRepair(mark: string, one?: number): Promise<{ id: number; source: string; queued: boolean }[]> {
    return (await this.db.query<{ id: number; source: string; queued: boolean }>(
      `select i.id, i.source, exists (select 1 from jobs j where j.item_id = i.id and j.step = 'refetch' and j.state in ('ready','running')) queued
       from items i where i.archived_at is null and coalesce(i.url, '') ~ '^https?://' and ${one === undefined ? `${BROKEN_PAGE_SQL}
         -- fetched again once already by this converter: a page may hold a literal \\* of its own; no second round
         and not exists (select 1 from originals o where o.item_id = i.id and o.meta->>'repaired' = $1)` : `i.kind = 'page' and i.id = $1`}
       order by i.id`, [one === undefined ? mark : one])).rows;
  }

  // ---- counts for status (Ops.md); no visibility filter: admin and backup checks only ----

  /** Every item row, archived and hidden included. */
  async total(): Promise<number> {
    return (await this.db.query<{ n: number }>(`select count(*)::int n from items`)).rows[0].n;
  }

  /** Not-archived items of one source. */
  async liveCountOfSource(source: string): Promise<number> {
    return (await this.db.query<{ n: number }>(`select count(*)::int n from items where source = $1 and archived_at is null`, [source])).rows[0].n;
  }

  /** Not-archived items held by the secret scan. */
  async heldCount(): Promise<number> {
    return (await this.db.query<{ n: number }>(`select count(*)::int n from items where held and archived_at is null`)).rows[0].n;
  }

  /** Research suggestions, counted as To confirm lists them (suggestions()): in the feed, or a research request. */
  async suggestedResearchCount(): Promise<number> {
    return (await this.db.query<{ n: number }>(`select count(*)::int n from items i where i.extra->'research'->>'state' = 'suggested'
      and ((i.archived_at is null and coalesce(i.route, '') <> 'ignore' and ${indexableSql('i')}) or ${REQUEST_I})`)).rows[0].n;
  }

  /** M53: research requests that ask which of several things to research (To confirm's select-matches card). */
  async chooseCount(): Promise<number> {
    return (await this.db.query<{ n: number }>(`select count(*)::int n from items i where ${REQUEST_I} and i.extra->'research'->>'state' = 'choose'`)).rows[0].n;
  }

  /** Items that arrived in the last 7 days, by day and source, newest day first. */
  async arrivalsLastWeek(): Promise<{ day: string; source: string; items: number }[]> {
    return (await this.db.query<{ day: string; source: string; items: number }>(`select created_at::date::text as day, source, count(*)::int as items
      from items where created_at > now() - interval '7 days' group by 1,2 order by 1 desc, 2`)).rows;
  }

  // ---- changes ----

  async setRoute(id: number, route: string, detail: unknown, byPerson = false): Promise<boolean> {
    // a person's correction sticks (H50): a model never overwrites it. M43: `ignore` is junk (noindex junk, its
    // vectors gone); leaving `ignore` clears a junk flag only, never a request's or a person's.
    return this.db.transaction(async tx => {
      const r = await tx.query<{ noindex: string | null }>(
        `update items set route=$2, extra = extra || jsonb_build_object('route', $3::jsonb), updated_at=now(),
           noindex = case when $2 = 'ignore' then coalesce(noindex, 'junk') when noindex = 'junk' then null else noindex end
         where id=$1 and ($4 or coalesce((extra->'route'->>'by_person')::boolean, false) = false) returning noindex`,
        [id, route, JSON.stringify({ ...(detail as object), by_person: byPerson }), byPerson]);
      if (!r.rows.length) return false;
      if (r.rows[0].noindex) await dropIndex(tx, id);
      return true;
    });
  }

  /**
   * M45: undo a saved item within 10 minutes — archive it and drop queued paid jobs (enrich, extract, decide)
   * that have not been sent. A job already running is left alone.
   */
  async undoSaved(id: number): Promise<{ dropped: number }> {
    return this.db.transaction(async tx => {
      await tx.query(`update items set archived_at=coalesce(archived_at, now()), updated_at=now() where id=$1`, [id]);
      const j = await tx.query(`update jobs set state='dropped', updated_at=now() where item_id=$1 and step in ('enrich','extract','decide') and state in ('ready','waiting','held') returning id`, [id]);
      return { dropped: j.affectedRows ?? 0 };
    });
  }

  /**
   * M45: undo a research request within 10 minutes — drop its research job only in a pre-send state
   * (ready, waiting, held). If dropped, mark research state dismissed and archive.
   * Returns whether the job was stopped.
   */
  async undoRequest(id: number): Promise<{ stopped: boolean }> {
    return this.db.transaction(async tx => {
      const j = await tx.query(`update jobs set state='dropped', updated_at=now() where item_id=$1 and step='research' and state in ('ready','waiting','held') returning id`, [id]);
      const stopped = (j.affectedRows ?? 0) > 0;
      if (stopped) {
        await tx.query(`update items set archived_at=coalesce(archived_at, now()), updated_at=now(),
            extra = extra || jsonb_build_object('research', coalesce(extra->'research', '{}'::jsonb) || '{"state":"dismissed"}'::jsonb)
          where id=$1`, [id]);
      }
      return { stopped };
    });
  }

  /**
   * M43, D68: a request the planner decided (not typed) back to a document: no marker, live, indexed, route
   * content (a person's). Its run stops when no paid call was made yet (its job not running or done); otherwise
   * the report stays, as a normal report. Returns whether the run was stopped.
   */
  async undoDecidedRequest(id: number, by: string): Promise<{ stopped: boolean }> {
    return this.db.transaction(async tx => {
      const j = await tx.query(`update jobs set state='dropped', updated_at=now() where item_id=$1 and step='research' and state in ('ready','waiting','held') returning id`, [id]);
      const stopped = (j.affectedRows ?? 0) > 0;
      await tx.query(`update items set research_marker=false, archived_at=null, noindex=null, route='content', updated_at=now(),
          extra = (extra - 'noindex') || jsonb_build_object('route', jsonb_build_object('by', $2::text, 'by_person', true, 'reason', 'not a request'),
            'decided', coalesce(extra->'decided', '{}'::jsonb) || jsonb_build_object('undone_by', $2::text, 'undone_at', now()))
            || case when $3 then jsonb_build_object('research', coalesce(extra->'research', '{}'::jsonb) || '{"state": "stopped"}'::jsonb) else '{}'::jsonb end
        where id=$1`, [id, by, stopped]);
      return { stopped };
    });
  }

  /**
   * M43, D68: the research planner read an item as a research request: it becomes one as M39 keeps them (the
   * marker, archived from now, out of the index, no vectors), so research-runs, dismiss and retry see it.
   */
  async markRequest(id: number, by: string): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(`update items set research_marker=true, archived_at=coalesce(archived_at, now()), noindex='request', updated_at=now(),
          extra = extra || jsonb_build_object('noindex', jsonb_build_object('reason', 'request', 'by', $2::text, 'at', now()))
        where id=$1`, [id, by]);
      await dropIndex(tx, id);
    });
  }

  /**
   * M43: a chat message joined onto one the free check called junk ("ok", then what was meant): when the joined
   * text is no longer junk, the flag and the route go, so triage decides it. Only the free check's own flag.
   */
  async clearFreeJunk(id: number): Promise<boolean> {
    const r = await this.db.query(`update items set noindex=null, route=null, extra = extra - 'noindex' - 'route', updated_at=now()
      where id=$1 and noindex='junk' and extra #>> '{route,by}' = 'free check'`, [id]);
    return (r.affectedRows ?? 0) > 0;
  }

  /**
   * M43: set or clear an item's noindex reason. A reason deletes its vectors at once (chunks and the related
   * items made from them); clearing it does not enrich: the caller queues the enrich (D74).
   * Returns the reason before, or undefined when there is no such item.
   */
  async setNoindex(id: number, reason: NoindexReason | null, by: string | null = null): Promise<{ before: string | null; chunks: number } | undefined> {
    return this.db.transaction(async tx => {
      const before = await tx.query<{ noindex: string | null }>(`select noindex from items where id=$1 for update`, [id]);
      if (!before.rows.length) return undefined;
      await tx.query(`update items set noindex=$2, updated_at=now(),
          extra = case when $2::text is null then extra - 'noindex' else extra || jsonb_build_object('noindex', jsonb_build_object('reason', $2::text, 'by', $3::text, 'at', now())) end
        where id=$1`, [id, reason, by]);
      const chunks = reason ? await dropIndex(tx, id) : 0;
      return { before: before.rows[0].noindex, chunks };
    });
  }

  /**
   * M43, once: stored requests and items routed to ignore are flagged out of the index; their vectors, the
   * model's summary and tags and the model's categories go (a person's own picks stay; the original and the
   * text stay). Nothing is paid. Without apply: the counts only. Idempotent; in batches.
   */
  async noindexPass(o: { apply: boolean; batch?: number }): Promise<NoindexPassCounts> {
    const batch = Math.max(1, Math.min(o.batch ?? 500, 5000));
    const target = NOINDEX_PASS.map(t => `(${t.where})`).join(' or ');
    // a person's mark is true or their name; anything but absent, null or false keeps it
    const AI_SUM = `(i.extra #> '{enrich,summarize}') is not null and coalesce(i.extra #>> '{enrich,summarize,by_person}', 'false') = 'false'`;
    const AI_CAT = `(i.extra #> '{enrich,categorize}') is not null and (i.extra #> '{enrich,categorize,by_person}') is null`;
    const reasonCase = `case ${NOINDEX_PASS.map(t => `when ${t.where} then '${t.reason}'`).join(' ')} end`;
    const count = async (): Promise<NoindexPassCounts> => {
      const r = (await this.db.query<any>(
        `select ${NOINDEX_PASS.map(t => `count(*) filter (where (${t.where}) and i.noindex is null)::int "${t.key}"`).join(', ')},
           count(*) filter (where (${AI_SUM}) and nullif(i.extra #>> '{enrich,summarize,summary}', '') is not null)::int summaries,
           count(*) filter (where (${AI_SUM}) and jsonb_array_length(case when jsonb_typeof(i.extra #> '{enrich,summarize,tags}') = 'array' then i.extra #> '{enrich,summarize,tags}' else '[]'::jsonb end) > 0)::int tags,
           count(*) filter (where ${AI_CAT})::int categories,
           coalesce(sum((select count(*) from chunks c where c.item_id = i.id)), 0)::int chunks
         from items i where ${target}`)).rows[0];
      const u = (await this.db.query<{ n: number; chunks: number }>(
        `select count(*)::int n, coalesce(sum((select count(*) from chunks c where c.item_id = i.id)), 0)::int chunks from items i where ${UNCLEAR_PASS}`)).rows[0];
      return { requests: r.requests ?? 0, ignore: r.ignore ?? 0, unclear: u.n, chunks: r.chunks + u.chunks, summaries: r.summaries, tags: r.tags, categories: r.categories };
    };
    const before = await count();
    if (!o.apply) return before;
    const turn = turns();
    // stored Unclear (triage's, from before D68): no vectors, and the research planner decides it now
    for (;;) {
      const ids = (await this.db.query<{ id: number }>(`select i.id from items i where ${UNCLEAR_PASS} order by i.id limit $1`, [batch])).rows.map(x => Number(x.id));
      if (!ids.length) break;
      await this.db.transaction(async tx => {
        await tx.query(`update items i set route = null, updated_at = now(),
            extra = jsonb_set(i.extra, '{route}', coalesce(i.extra->'route', '{}'::jsonb) || '{"unsure": true, "by_pass": "noindex-pass"}'::jsonb)
          where i.id = any($1::bigint[])`, [ids]);
        await tx.query(`delete from chunks where item_id = any($1::bigint[])`, [ids]);
        await tx.query(`delete from related where (item_id = any($1::bigint[]) or other_id = any($1::bigint[])) and how = 'vector'`, [ids]);
        for (const id of ids) { await requeue(tx, id, 'decide'); await turn(); }
      });
      if (ids.length < batch) break;
    }
    // one item at a time inside a batch, so a failure part way leaves every finished item whole
    for (;;) {
      const ids = (await this.db.query<{ id: number }>(
        `select i.id from items i where (${target}) and (i.noindex is null or (${AI_SUM}) or (${AI_CAT})
           or exists (select 1 from chunks c where c.item_id = i.id)) order by i.id limit $1`, [batch])).rows.map(x => Number(x.id));
      if (!ids.length) break;
      await this.db.transaction(async tx => {
        await tx.query(`update items i set noindex = coalesce(i.noindex, ${reasonCase}), updated_at = now(),
            extra = case when ${AI_SUM} then i.extra #- '{enrich,summarize}' else i.extra end
          where i.id = any($1::bigint[])`, [ids]);
        await tx.query(`update items i set extra = i.extra #- '{enrich,categorize}' where i.id = any($1::bigint[]) and ${AI_CAT}`, [ids]);
        await tx.query(`delete from chunks where item_id = any($1::bigint[])`, [ids]);
        await tx.query(`delete from related where (item_id = any($1::bigint[]) or other_id = any($1::bigint[])) and how = 'vector'`, [ids]);
      });
      await yieldTurn();
      if (ids.length < batch) break;
    }
    return before;
  }

  /**
   * A category set by a person (or, without `byPerson`, by a program): first in the list at 1.0, the
   * model's other entries and its probabilities kept behind it (M30). A person's choice sticks (H50):
   * a non-person write never replaces it.
   */
  async setCategory(id: number, category: string, detail: Record<string, unknown> = {}, byPerson: string | false = false, known?: readonly string[]): Promise<boolean> {
    const isPerson = typeof byPerson === 'string' && byPerson.length > 0;
    return this.db.transaction(async tx => {
      const cur = (await tx.query<{ c: any }>(`select extra #> '{enrich,categorize}' c from items where id=$1 for update`, [id])).rows[0];
      if (!cur) return false;
      const c = cur.c && typeof cur.c === 'object' ? cur.c : {};
      const personNow = typeof c.by_person === 'string' && c.by_person && c.by_person !== 'false';
      if (!isPerson && personNow) return false;
      // the model's entries come from its kept probabilities, so changing one's pick brings back the one
      // picked before; an item with none (an old person's pick) keeps the entries its list has
      const model = c.scores && typeof c.scores === 'object' && known ? categoryList(c.scores, known) : listOf(c);
      const list = isPerson ? pin(model, { category, by: byPerson as string }) : [{ category, weight: CAT_UNSCORED }];
      const { by_person: _drop, ...keep } = c;
      const val = { ...keep, ...detail, category, list, ...(isPerson ? { by_person: byPerson } : {}), at: new Date().toISOString() };
      const r = await tx.query(
        `update items set extra = jsonb_set(jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true), '{enrich,categorize}', $2::jsonb, true),
           updated_at=now() where id=$1`, [id, JSON.stringify(val)]);
      return (r.affectedRows ?? 0) > 0;
    });
  }

  /** Store a model's categorize record unless a person's pick is there (the write is guarded); whether it was stored. */
  async setCategorizeUnlessPerson(id: number, val: unknown): Promise<boolean> {
    const w = await this.db.query(
      `update items set extra = jsonb_set(jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true), '{enrich,categorize}', $2::jsonb, true), updated_at=now()
       where id=$1 and (extra #> '{enrich,categorize,by_person}') is null`, [id, JSON.stringify(val)]);
    return Boolean(w.affectedRows);
  }

  /** M48: count items of a source that are eligible for source-category application (not archived, no person's pick). */
  async countSourceCatEligible(source: string): Promise<number> {
    const r = await this.db.query<{ n: number }>(
      `select count(*)::int n from items where source=$1 and archived_at is null
       and coalesce((extra #>> '{enrich,categorize,by_person}'), '') = ''`, [source]);
    return Number(r.rows[0]?.n ?? 0);
  }

  /** M48: count items with by:'source' in their categorize (for removal dry-run). */
  async countSourceCatMarked(source: string): Promise<number> {
    const r = await this.db.query<{ n: number }>(
      `select count(*)::int n from items where source=$1 and archived_at is null
       and (extra #>> '{enrich,categorize,by}') = 'source'
       and coalesce((extra #>> '{enrich,categorize,by_person}'), '') = ''`, [source]);
    return Number(r.rows[0]?.n ?? 0);
  }

  /** M48: fetch a batch of source-marked items (by:'source', no person's pick) for removal, keyset-paged. */
  async sourceCatMarkedBatch(source: string, afterId: number, limit: number): Promise<{ id: number; extra: any }[]> {
    const r = await this.db.query<{ id: number; extra: any }>(
      `select id, extra from items where source=$1 and archived_at is null
       and (extra #>> '{enrich,categorize,by}') = 'source'
       and coalesce((extra #>> '{enrich,categorize,by_person}'), '') = ''
       and id > $3
       order by id limit $2`, [source, limit, afterId]);
    return r.rows;
  }

  /** M48: fetch a batch of source-category-eligible items (not archived, no person's pick), keyset-paged by id. */
  async sourceCatBatch(source: string, afterId: number, limit: number): Promise<{ id: number; extra: any }[]> {
    const r = await this.db.query<{ id: number; extra: any }>(
      `select id, extra from items where source=$1 and archived_at is null
       and coalesce((extra #>> '{enrich,categorize,by_person}'), '') = ''
       and id > $3
       order by id limit $2`, [source, limit, afterId]);
    return r.rows;
  }

  /**
   * Only categories that exist stay in any item's list (archived items too); `category` becomes the new
   * first entry. A person's pick of a removed category is no longer pinned, so triage may set one. Every
   * name not in `known` goes, so a save always leaves what the preview counted removed, gone.
   */
  async keepOnlyCategories(known: readonly string[], q: Q = this.db): Promise<number> {
    const ok = new Set(known);
    const rows = (await q.query<{ id: number; c: any }>(
      `select id, extra #> '{enrich,categorize}' c from items
       where jsonb_typeof(extra #> '{enrich,categorize}') = 'object'
         and (not (coalesce(extra #>> '{enrich,categorize,category}', '') = any($1) or extra #>> '{enrich,categorize,category}' is null) or exists (
           select 1 from jsonb_array_elements(case when jsonb_typeof(extra #> '{enrich,categorize,list}') = 'array' then extra #> '{enrich,categorize,list}' else '[]'::jsonb end) e
           where not (e->>'category' = any($1))))`, [[...known]])).rows;
    for (const row of rows) {
      const list = listOf(row.c).filter(e => ok.has(e.category));
      const { by_person, ...keep } = row.c;
      const stillPinned = typeof by_person === 'string' && list[0]?.by_person === by_person;
      const val = { ...keep, list, category: list[0]?.category ?? null, ...(stillPinned ? { by_person } : {}) };
      await q.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb, true), updated_at=now() where id=$1`, [row.id, JSON.stringify(val)]);
    }
    return rows.length;
  }

  /**
   * Research-made items (reports, fetched pages) have no triage of their own (H26): they take their
   * request item's categories. Only items with no category yet are filled, so a person's later pick on
   * the request does not cascade and a person's pick on a report stays. With `requestId`, only that
   * request's items (after its triage); without, every such item (the backfill at start). Idempotent.
   */
  async inheritCategories(requestId?: number, o: { refresh?: boolean } = {}): Promise<number> {
    const params: unknown[] = [];
    const only = requestId === undefined ? '' : (params.push(requestId), `and q.id = $1`);
    // refresh (M31: the request was categorized again): children that took the request's categories follow, unless a person set theirs
    const empty = `jsonb_typeof(extra #> '{enrich,categorize}') is null`;
    const refresh = o.refresh && requestId !== undefined
      ? ` or ((extra #>> '{enrich,categorize,inherited_from}') = '${Number(requestId)}' and (extra #> '{enrich,categorize,by_person}') is null)` : '';
    const rows = (await this.db.query<{ id: number; req: number; c: any }>(
      `with kids as (
         select i.id, coalesce((i.extra->>'request_item')::bigint,
           (select (r.extra->>'request_item')::bigint from items r where r.id = (i.extra->>'cited_by_report')::bigint)) req
         from items i
         where i.source = 'research' and (${empty.replaceAll('extra', 'i.extra')}${refresh.replaceAll('extra', 'i.extra')})
           and (i.extra ? 'request_item' or i.extra ? 'cited_by_report'))
       select k.id, q.id req, q.extra #> '{enrich,categorize}' c
       from kids k join items q on q.id = k.req
       where jsonb_typeof(q.extra #> '{enrich,categorize}') = 'object' ${only}`, params)).rows;
    for (const row of rows) {
      const val = inheritedCategorize(row.c, Number(row.req));
      if (!val) continue;
      await this.db.query(
        `update items set extra = jsonb_set(jsonb_set(coalesce(extra, '{}'::jsonb), '{enrich}', coalesce(extra->'enrich', '{}'::jsonb), true), '{enrich,categorize}', $2::jsonb, true)
         where id=$1 and (${empty}${refresh})`, [row.id, JSON.stringify(val)]);
    }
    return rows.length;
  }

  /**
   * M30 backfill, at start: every stored category without a list gets one (no model call). Idempotent and
   * resumable: only rows without a list are read, in batches, each written whole.
   */
  async backfillCategoryLists(known: readonly string[], batch = 200): Promise<{ done: number; empty: number }> {
    let n = 0, empty = 0;
    for (;;) {
      const rows = (await this.db.query<{ id: number; c: any }>(
        `select id, extra #> '{enrich,categorize}' c from items
         where jsonb_typeof(extra #> '{enrich,categorize}') = 'object' and jsonb_typeof(extra #> '{enrich,categorize,list}') is distinct from 'array'
         order by id limit $1`, [batch])).rows;
      if (!rows.length) return { done: n, empty };
      for (const row of rows) {
        const list = listOf(row.c, known);
        if (!list.length) empty++;
        const val = { ...row.c, list, category: list[0]?.category ?? null };
        await this.db.query(`update items set extra = jsonb_set(extra, '{enrich,categorize}', $2::jsonb, true) where id=$1`, [row.id, JSON.stringify(val)]);
        n++;
      }
    }
  }

  async mergeExtra(id: number, patch: Record<string, unknown>): Promise<void> {
    await this.db.query(`update items set extra = extra || $2::jsonb, updated_at=now() where id=$1`, [id, JSON.stringify(withCatList(patch))]);
  }

  async setResearch(id: number, patch: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `update items set extra = jsonb_set(extra, '{research}', coalesce(extra->'research', '{}'::jsonb) || $2::jsonb, true), updated_at=now() where id=$1`,
      [id, JSON.stringify(patch)]);
  }

  async claimReplySaved(id: number, messageKey: string): Promise<boolean> {
    const r = await this.db.query<{ id: number }>(
      `update items set extra = jsonb_set(
         jsonb_set(extra, array['replies', $2, 'saved'], 'true'),
         array['replies', $2, 'pending'], 'false'),
       updated_at = now()
       where id = $1
         and extra->'replies'->$2->>'pending' = 'true'
         and (extra->'replies'->$2->>'saved') is distinct from 'true'
       returning id`,
      [id, messageKey]
    );
    return r.rows.length > 0;
  }

  /**
   * A key went away upstream (H13). Only that key goes: a sighting is forgotten; an item whose own key
   * went moves to another sighting of it in the same source; an item with no key left is archived and
   * marked `removed_upstream`, so the same content arriving again can bring it back (restoreRemoved).
   * While only another source still holds the content the item stays, under its old key.
   */
  async removeKey(source: string, key: string): Promise<{ id: number; archived: boolean } | null> {
    return this.db.transaction(async tx => {
      const gone = await tx.query<{ item_id: number }>(`delete from sightings where source=$1 and source_key=$2 returning item_id`, [source, key]);
      if (gone.rows.length) return { id: Number(gone.rows[0].item_id), archived: false };
      const own = await tx.query<{ id: number; archived_at: string | null }>(`select id, archived_at from items where source=$1 and source_key=$2`, [source, key]);
      if (!own.rows.length) return null;
      const id = Number(own.rows[0].id);
      const next = await tx.query<{ id: number; source: string; source_key: string }>(
        `select id, source, source_key from sightings where item_id=$1 order by (source=$2) desc, id limit 1`, [id, source]);
      if (next.rows.length) {
        if (next.rows[0].source === source) {
          await tx.query(`delete from sightings where id=$1`, [next.rows[0].id]);
          await tx.query(`update items set source_key=$2, updated_at=now() where id=$1`, [id, next.rows[0].source_key]);
        }
        return { id, archived: false };
      }
      if (own.rows[0].archived_at === null) {
        await tx.query(`update items set archived_at=now(), updated_at=now(), extra = extra || jsonb_build_object('removed_upstream', now()) where id=$1`, [id]);
      }
      return { id, archived: true };
    });
  }

  /**
   * Bring back an item archived by removeKey when the content it holds now arrives again; with `key`,
   * under that key of its own source (the file moved). False when there is nothing to bring back: an
   * item the owner archived stays archived.
   */
  async restoreRemoved(id: number, hash: string, key?: { source: string; key: string }): Promise<boolean> {
    const r = await this.db.query<{ id: number }>(
      `update items set archived_at=null, updated_at=now(), source_key=coalesce($4, source_key),
         extra = (extra - 'removed_upstream') || jsonb_build_object('restored_upstream', now())
       where id=$1 and content_hash=$2 and archived_at is not null and extra->>'removed_upstream' is not null
         and not (extra ? 'replaced_by') and not research_marker
         and ($3::text is null or source=$3) returning id`, [id, hash, key?.source ?? null, key?.key ?? null]);
    return r.rows.length > 0;
  }

  async archive(id: number): Promise<void> {
    await this.db.query(`update items set archived_at=coalesce(archived_at, now()), updated_at=now() where id=$1`, [id]);
  }

  /** M39: a short-request item joined by a follow-up becomes a conversation — unarchive, clear the marker, cancel queued research. */
  async clearResearchMarker(id: number): Promise<void> {
    // M43: a conversation is a document again: the request flag goes with the marker
    const r = await this.db.query(`update items set research_marker=false, archived_at=null, route=coalesce(route, 'content'),
      noindex = case when noindex = 'request' then null else noindex end,
      extra = extra - 'short_request' - 'research', updated_at=now() where id=$1 and research_marker returning id`, [id]);
    if (r.rows.length) await this.db.query(`update jobs set state='dropped', updated_at=now() where item_id=$1 and step='research' and state in ('ready','waiting')`, [id]);
  }

  /** Restore an archived item; also clears any upstream-removal mark on manual unarchive. */
  async unarchive(id: number): Promise<void> {
    await this.db.query(`update items set archived_at=null, extra = extra - 'removed_upstream', updated_at=now() where id=$1`, [id]);
  }

  async setHeld(id: number, held: boolean): Promise<void> {
    await this.db.query(`update items set held=$2, updated_at=now() where id=$1`, [id, held]);
  }

  async setUserState(user: string, id: number, s: { read?: boolean; starred?: boolean }): Promise<void> {
    await this.db.query(
      `insert into user_state(user_name,item_id,read,starred) values($1,$2,coalesce($3,false),coalesce($4,false))
       on conflict(user_name,item_id) do update set read=coalesce($3,user_state.read), starred=coalesce($4,user_state.starred), updated_at=now()`,
      [user, id, s.read ?? null, s.starred ?? null]);
  }

  async userState(user: string, id: number): Promise<{ read: boolean; starred: boolean }> {
    const r = await this.db.query<{ read: boolean; starred: boolean }>(`select read, starred from user_state where user_name=$1 and item_id=$2`, [user, id]);
    return r.rows[0] ?? { read: false, starred: false };
  }

  async userStates(user: string, itemIds: number[]): Promise<Map<number, { read: boolean; starred: boolean }>> {
    const out = new Map<number, { read: boolean; starred: boolean }>();
    if (!itemIds.length) return out;
    const r = await this.db.query<{ item_id: number; read: boolean; starred: boolean }>(
      `select item_id, read, starred from user_state where user_name=$1 and item_id = any($2::bigint[])`, [user, itemIds]);
    for (const row of r.rows) out.set(Number(row.item_id), { read: Boolean(row.read), starred: Boolean(row.starred) });
    return out;
  }

  /** Items needing a re-scan after the secret patterns changed. */
  async staleScan(version: number, limit = 100): Promise<number[]> {
    const r = await this.db.query<{ id: number }>(`select id from items where patterns_version < $1 order by id limit $2`, [version, limit]);
    return r.rows.map(x => Number(x.id));
  }

  /**
   * Trusted, non-archived, non-held items whose existing AI summary was made by an older instruction
   * (not currentInstruction) and was not written by a person (M32). Respects external_models.
   */
  async staleSummaries(currentInstruction: string, opts: { source?: string; limit?: number } = {}): Promise<ItemRow[]> {
    const params: unknown[] = [currentInstruction];
    let srcFilter = '';
    if (opts.source) {
      params.push(opts.source);
      srcFilter = `and i.source = $${params.length}`;
    }
    const lim = Math.max(1, Math.min(opts.limit ?? 500, 2000));
    params.push(lim);
    const r = await this.db.query<ItemRow>(
      `select i.* from items i
       left join sources s on s.name = i.source
       where i.archived_at is null
         and i.noindex is null and coalesce(i.route, '') not in ('ignore', 'unclear')
         and i.held = false
         and i.trust = 'trusted'
         and coalesce(s.external_models, true) = true
         and coalesce((i.extra->'ingest'->>'external_models')::boolean, true) = true
         and i.extra->'enrich'->'summarize' is not null
         and coalesce((i.extra->'enrich'->'summarize'->>'by_person')::boolean, false) = false
         and coalesce(i.extra->'enrich'->'summarize'->>'instruction', '') <> $1
         ${srcFilter}
       order by i.id desc limit $${params.length}`,
      params,
    );
    return r.rows.map(norm);
  }

  /** Queue jobs held by an estimate until the admin confirms (H24). */
  async holdJobs(itemIds: number[], step: string, estimateId: number, priority = -1): Promise<number> {
    if (!itemIds.length) return 0;
    // one transaction (the run's items are held together); turns inside it keep the other surfaces' non-database work going
    const turn = turns();
    return this.db.transaction(async tx => {
      for (const id of itemIds) { await requeue(tx, id, step, priority, estimateId); await turn(); }
      return itemIds.length;
    });
  }

  async setScan(id: number, body: string, held: boolean, version: number): Promise<void> {
    await this.db.query(`update items set body=$2, held = held or $3, patterns_version=$4, updated_at=now() where id=$1`, [id, body, held, version]);
  }

  /** Remove one item everywhere memex keeps it (Secrets.md: purge). Children lose their parent link. */
  async purge(id: number): Promise<boolean> {
    return this.db.transaction(async tx => purgeItem(tx, id));
  }

  /** Purge also reaches into the tables later subsystems add; they name the item column item_id. */
  async tablesWithItemId(): Promise<string[]> { return purgeTables(this.db); }

  /** M52: distinct tag names with counts, for the tag-cleanup dry run. */
  async tagCounts(source?: string): Promise<{ tag: string; count: number }[]> {
    const srcFilter = source ? ` and i.source = $1` : '';
    const params = source ? [source] : [];
    const r = await this.db.query<{ tag: string; count: number }>(
      `select t as tag, count(*)::int as count
       from items i, jsonb_array_elements_text(
         case when jsonb_typeof(i.extra #> '{enrich,summarize,tags}') = 'array'
              then i.extra #> '{enrich,summarize,tags}' else '[]'::jsonb end) t
       where coalesce(i.extra #>> '{enrich,summarize,by_person}', 'false') = 'false'
         ${srcFilter}
       group by t order by count desc`, params);
    return r.rows;
  }

  /** M52: keyset-paged batch of items with AI tags, for tag-cleanup apply. */
  async tagCleanupBatch(source: string | undefined, afterId: number, limit: number): Promise<{ id: number; kind: string; source: string; category?: string; tags: string[] }[]> {
    const srcFilter = source ? ` and i.source = $3` : '';
    const params: unknown[] = [afterId, limit, ...(source ? [source] : [])];
    const r = await this.db.query<{ id: number; kind: string; source: string; category: string | null; tags: unknown }>(
      `select i.id, i.kind, i.source, i.extra #>> '{enrich,categorize,category}' as category, i.extra #> '{enrich,summarize,tags}' as tags
       from items i
       where i.id > $1
         and jsonb_typeof(i.extra #> '{enrich,summarize,tags}') = 'array'
         and jsonb_array_length(i.extra #> '{enrich,summarize,tags}') > 0
         and coalesce(i.extra #>> '{enrich,summarize,by_person}', 'false') = 'false'
         ${srcFilter}
       order by i.id limit $2`, params);
    return r.rows.map(r => ({ id: r.id, kind: r.kind, source: r.source, category: r.category ?? undefined, tags: Array.isArray(r.tags) ? r.tags as string[] : [] }));
  }

  /** M52 Art. 7: person-tagged items whose tags include paths — shown in dry run as "not changed". */
  async personPathTags(source: string | undefined): Promise<{ tag: string; count: number }[]> {
    const srcFilter = source ? ` and i.source = $1` : '';
    const params: unknown[] = source ? [source] : [];
    const r = await this.db.query<{ tag: string; count: number }>(
      `select t.tag, count(*)::int as count from items i,
       jsonb_array_elements_text(i.extra #> '{enrich,summarize,tags}') as t(tag)
       where coalesce(i.extra #>> '{enrich,summarize,by_person}', 'false') <> 'false'
         and t.tag ~ '/'
         ${srcFilter}
       group by t.tag order by count desc`, params);
    return r.rows;
  }

  /** M52: write cleaned tags to an item's summarize record, keeping the old tags for undo (Art. 4). */
  async setTagsOnly(id: number, tags: string[], passId: string): Promise<void> {
    await this.db.query(
      `update items set extra = jsonb_set(
        jsonb_set(extra, '{enrich,summarize,tags}', $2::jsonb),
        '{enrich,summarize,tags_before}',
          case when (extra #> '{enrich,summarize,tags_before}') is not null
               then extra #> '{enrich,summarize,tags_before}'
               else jsonb_build_object('tags', extra #> '{enrich,summarize,tags}', 'pass', $3::text, 'at', $4::text)
          end
      ) where id = $1`,
      [id, JSON.stringify(tags), passId, new Date().toISOString()]);
  }

  /** M52: undo a tag-cleanup pass by restoring tags_before. Returns count of items restored. */
  async undoTagCleanup(source: string | undefined, afterId: number, limit: number): Promise<{ id: number; oldTags: string[] }[]> {
    const srcFilter = source ? ` and i.source = $3` : '';
    const params: unknown[] = [afterId, limit, ...(source ? [source] : [])];
    const r = await this.db.query<{ id: number; old_tags: unknown }>(
      `select i.id, i.extra #> '{enrich,summarize,tags_before,tags}' as old_tags
       from items i
       where i.id > $1
         and jsonb_typeof(i.extra #> '{enrich,summarize,tags_before,tags}') = 'array'
         ${srcFilter}
       order by i.id limit $2`, params);
    return r.rows.map(r => ({ id: r.id, oldTags: Array.isArray(r.old_tags) ? r.old_tags as string[] : [] }));
  }

  /** M52: restore original tags and remove the tags_before record. */
  async restoreTags(id: number, tags: string[]): Promise<void> {
    await this.db.query(
      `update items set extra = jsonb_set(extra #- '{enrich,summarize,tags_before}', '{enrich,summarize,tags}', $2::jsonb) where id = $1`,
      [id, JSON.stringify(tags)]);
  }
}

/** M43: what the one-time pass flags, first match wins (a request routed to ignore is a request). */
const NOINDEX_PASS: { key: 'requests' | 'ignore'; reason: NoindexReason; where: string }[] = [
  { key: 'requests', reason: 'request', where: PURE_REQUEST_SQL.replace(/\b(research_marker|kind|url|extra)\b/g, 'i.$1') },
  { key: 'ignore', reason: 'junk', where: `i.route = 'ignore'` },
];

export interface NoindexPassCounts { requests: number; ignore: number; unclear: number; chunks: number; summaries: number; tags: number; categories: number }

/** M43, D68: stored Unclear items triage left (a person's own Unclear stays): the pass sends them to decide. */
const UNCLEAR_PASS = `i.route = 'unclear' and i.noindex is null and i.archived_at is null and coalesce(i.extra #>> '{route,by_person}', 'false') = 'false'`;

/** M43: an item out of the index keeps no vectors: its chunks and the related items made from them. */
export async function dropIndex(q: Q, id: number): Promise<number> {
  const r = await q.query(`delete from chunks where item_id=$1`, [id]);
  await q.query(`delete from related where (item_id=$1 or other_id=$1) and how = 'vector'`, [id]);
  return r.affectedRows ?? 0;
}

async function findKey(q: Q, source: string, key: string): Promise<number | null> {
  const r = await q.query<{ id: number }>(
    `select id from items where source=$1 and source_key=$2 union all select item_id from sightings where source=$1 and source_key=$2 limit 1`, [source, key]);
  return r.rows.length ? Number(r.rows[0].id) : null;
}

async function insertOriginal(q: Q, itemId: number, hash: string, o: NewItem['original']): Promise<void> {
  await q.query(`insert into originals(item_id,bytes,size,truncated,meta,content_hash) values($1,$2,$3,$4,$5,$6)`,
    [itemId, o.bytes, o.bytes.length, o.truncated, JSON.stringify(o.meta ?? {}), hash]);
}

/**
 * A newer version of the item replaces the pending job: one job per item and step (Enrichment.md).
 * H24: a job held by a still-waiting estimate stays held when requeued without heldBy (an ingest
 * update or a plain jobs.add must never release paid work); a running job is marked to rerun, and
 * Jobs.finish sends that rerun back to held while its estimate is waiting.
 */
/**
 * M44: queue the digest of these items, only where one can be made (a summary, indexed, not junk or unclear): an
 * IDEA or tag change on any other item queues nothing, and leaves no trace in the job counts.
 */
export async function queueDigest(q: Q, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const r = await q.query<{ id: number }>(
    `select id::int id from items i where i.id = any($1::bigint[]) and ${indexableSql('i')} and coalesce(i.route, 'content') not in ('ignore','unclear')
       and coalesce(i.extra #>> '{enrich,summarize,summary}', '') <> ''`, [ids]);
  for (const x of r.rows) await requeue(q, x.id, 'digest');
  return r.rows.length;
}

export async function requeue(q: Q, itemId: number, step: string, priority = 0, heldBy: number | null = null): Promise<void> {
  const fresh = heldBy ? 'held' : 'ready';
  await q.query(
    `insert into jobs(item_id,step,priority,state,estimate_id) values($1,$2,$3,$4,$5)
     on conflict(item_id,step) do update set state = case
         when jobs.state='running' then jobs.state
         when $5::bigint is null and jobs.state='held' and ${WAITING_ESTIMATE} then 'held'
         else $4 end,
       estimate_id = coalesce($5, jobs.estimate_id),
       attempts = case when jobs.state='running' then jobs.attempts else 0 end, run_after=now(), error=null, wait_reason=null, updated_at=now(),
       result = case when jobs.state='running' then jsonb_build_object('rerun', true) else jobs.result end`,
    [itemId, step, priority, fresh, heldBy]);
}

/** SQL: the job row's estimate is still waiting for a confirm (H24). */
export const WAITING_ESTIMATE = `exists (select 1 from estimates e where e.id = jobs.estimate_id and e.state = 'waiting')`;

/** A job to write with an item: heldBy = the estimate that holds this paid job until confirmed (H24). */
export interface JobSpec { step: string; priority?: number; heldBy?: number | null }

function norm<T extends { id: unknown; parent_id?: unknown }>(r: T): T {
  return { ...r, id: Number(r.id), parent_id: r.parent_id === null || r.parent_id === undefined ? null : Number(r.parent_id) } as T;
}
