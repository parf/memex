// Storage: fingerprints, chunk vectors and related items (Enrichment.md, Search.md). Vector and
// neighbour reads pass the same visibility filter as every item read (H44).
import type { PGlite } from '@electric-sql/pglite';
import type { Principal } from '../core/model.js';
import { filterSql, visibleSql, requeue, type ListOptions } from './items.js';

export interface Chunk { ord: number; text: string; vector: number[] }
/**
 * M44 (D66): an item's vector sets. `body`: chunks of title + body; `digest`: one vector of its quintessence (title,
 * summary, tags), for every viewer; `digest_owner`: the same with the owner's IDEA names, for the owner's own search.
 */
export type VSet = 'body' | 'digest' | 'digest_owner';
/** The owner person (an admin, not a bus agent, as for IDEAs) reads `digest_owner` on their own items. */
const isOwnerPerson = (p: Principal) => p.role === 'admin' && !p.name.startsWith('#');
export interface VectorHit { id: number; distance: number; chunk: string }

/** M43: related and similar items are never junk (route ignore, also before the one-time pass flags it) nor out of the index. */
const NOT_INDEXED_OUT = `i.noindex is null and coalesce(i.route, '') <> 'ignore'`;

const vec = (v: number[]) => `[${v.join(',')}]`;

export class Vectors {
  constructor(private db: PGlite) {}

  async setFingerprint(itemId: number, simhash: bigint): Promise<void> {
    await this.db.query(`insert into fingerprints(item_id,simhash) values($1,$2) on conflict(item_id) do update set simhash=excluded.simhash, at=now()`,
      [itemId, BigInt.asIntN(64, simhash).toString()]);
  }

  /** Items whose fingerprint is within maxDist bits; older ones first (the original of a near copy). */
  async nearCopies(itemId: number, simhash: bigint, maxDist: number): Promise<{ item_id: number; dist: number }[]> {
    const r = await this.db.query<{ item_id: number; dist: number }>(
      `select item_id, bit_count((simhash # $2::bigint)::bit(64))::int dist from fingerprints
       where item_id <> $1 and bit_count((simhash # $2::bigint)::bit(64)) <= $3 order by dist, item_id limit 10`,
      [itemId, BigInt.asIntN(64, simhash).toString(), maxDist]);
    return r.rows.map(x => ({ item_id: Number(x.item_id), dist: x.dist }));
  }

  /** Replace an item's vectors of one set for one model (the other set stays). */
  async putChunks(itemId: number, model: string, inputHash: string, chunks: Chunk[], vset: VSet = 'body'): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(`delete from chunks where item_id=$1 and model=$2 and vset=$3`, [itemId, model, vset]);
      for (const c of chunks) {
        await tx.query(`insert into chunks(item_id,ord,text,model,dims,emb,input_hash,vset) values($1,$2,$3,$4,$5,$6::vector,$7,$8)`,
          [itemId, c.ord, c.text, model, c.vector.length, vec(c.vector), inputHash, vset]);
      }
    });
  }

  async chunkInfo(itemId: number, vset: VSet = 'body'): Promise<{ model: string; n: number; input_hash: string }[]> {
    const r = await this.db.query<any>(`select model, count(*)::int n, min(input_hash) input_hash from chunks where item_id=$1 and vset=$2 group by model`, [itemId, vset]);
    return r.rows;
  }

  /**
   * Vector search, same model only (H41), inside the filter. Body chunks are rolled up per item (best chunk).
   * M44: with a digest weight above 0 an item's digest counts too: its rank is the better of the body distance and
   * the digest's similarity times the weight; `distance` stays the raw best of the two (for the cut-off). Weight 0 is
   * the body alone, as before. The digest's own text is never shown: a digest-only hit shows the item's summary.
   * The owner person searching their own items reads `digest_owner` (with their IDEA names); everyone else `digest`.
   */
  async search(p: Principal, model: string, v: number[], o: ListOptions = {}, k = 20, digestWeight = 0, noOwnerDigest?: boolean): Promise<VectorHit[]> {
    const params: unknown[] = [vec(v), model, v.length];
    const where = filterSql(p, o, params, 'i', true);   // search: only indexed items (M53: no fork note)
    if (!(digestWeight > 0)) {
      params.push(k);
      const r = await this.db.query<any>(
        `select id, distance, chunk from (
           select distinct on (i.id) i.id, (c.emb <=> $1::vector) distance, c.text chunk
           from chunks c join items i on i.id = c.item_id
           where c.model = $2 and c.dims = $3 and c.vset = 'body' and ${where}
           order by i.id, distance) x
         order by distance limit $${params.length}`, params);
      return r.rows.map((x: any) => ({ id: Number(x.id), distance: Number(x.distance), chunk: x.chunk }));
    }
    params.push(!noOwnerDigest && isOwnerPerson(p) ? p.user : null);
    const ui = params.length;
    params.push(digestWeight, k);
    const wi = params.length - 1;
    const r = await this.db.query<any>(
      `with b as (
         select distinct on (i.id) i.id, (c.emb <=> $1::vector) d, c.text chunk
         from chunks c join items i on i.id = c.item_id
         where c.model = $2 and c.dims = $3 and c.vset = 'body' and ${where}
         order by i.id, d),
       g as (
         select i.id, (c.emb <=> $1::vector) d, coalesce(i.extra #>> '{enrich,summarize,summary}', '') summary
         from chunks c join items i on i.id = c.item_id
         where c.model = $2 and c.dims = $3 and c.vset = case when i.owner = $${ui}::text then 'digest_owner' else 'digest' end and ${where})
       select coalesce(b.id, g.id) id, least(coalesce(b.d, 2), coalesce(g.d, 2)) distance,
              least(coalesce(b.d, 2), coalesce(1 - (1 - g.d) * $${wi}::float8, 2)) rank, coalesce(b.chunk, g.summary) chunk
       from b full join g on g.id = b.id
       order by rank, id limit $${params.length}`, params);
    return r.rows.map((x: any) => ({ id: Number(x.id), distance: Number(x.distance), chunk: x.chunk ?? '' }));
  }

  /**
   * Neighbours of one item, for "similar" and the link enricher: by its mean body vector against body chunks.
   * M44: with `digest` (the digest weight is above 0) and a digest of its own, digest against digest too; items
   * with no digest yet are still found by the body, each item once at its nearer distance.
   */
  async similar(p: Principal, itemId: number, k = 10, o: { digest?: boolean } = {}): Promise<{ id: number; distance: number }[]> {
    const near = async (set: VSet): Promise<{ id: number; distance: number }[]> => {
      const m = await this.db.query<{ model: string; dims: number; v: string }>(
        `select model, dims, avg(emb)::text v from chunks where item_id=$1 and vset=$2 group by model, dims order by count(*) desc limit 1`, [itemId, set]);
      if (!m.rows.length) return [];
      const params: unknown[] = [m.rows[0].v, m.rows[0].model, m.rows[0].dims, itemId, set];
      const where = visibleSql(p, params);
      params.push(k);
      const r = await this.db.query<any>(
        `select id, distance from (
           select distinct on (i.id) i.id, (c.emb <=> $1::vector) distance
           from chunks c join items i on i.id = c.item_id
           where c.model = $2 and c.dims = $3 and c.vset = $5 and i.id <> $4 and i.archived_at is null and ${NOT_INDEXED_OUT} and ${where}
           order by i.id, distance) x order by distance limit $${params.length}`, params);
      return r.rows.map((x: any) => ({ id: Number(x.id), distance: Number(x.distance) }));
    };
    const body = await near('body');
    if (!o.digest) return body;
    const dig = await near('digest');
    if (!dig.length) return body;
    const best = new Map<number, number>();
    for (const n of [...dig, ...body]) best.set(n.id, Math.min(best.get(n.id) ?? 2, n.distance));
    return [...best].map(([id, distance]) => ({ id, distance })).sort((a, b) => a.distance - b.distance || a.id - b.id).slice(0, k);
  }

  /**
   * M44: the digest weight changed (set live after the backfill, or back to 0): related items are built again from
   * the right set. Queues the free link step for every item with a digest; returns how many.
   */
  async relinkDigests(q: { query: PGlite['query'] } = this.db): Promise<number> {
    const r = await q.query<{ id: number }>(`select distinct c.item_id::int id from chunks c join items i on i.id = c.item_id
      where c.vset = 'digest' and i.archived_at is null and i.noindex is null`);
    for (const x of r.rows) await requeue(this.db, x.id, 'link');
    return r.rows.length;
  }

  /** M44: the input hash of an item's digest for this model, or null when it has none. */
  async digestHash(itemId: number, model: string, vset: 'digest' | 'digest_owner' = 'digest'): Promise<string | null> {
    const r = await this.db.query<{ input_hash: string }>(`select input_hash from chunks where item_id=$1 and model=$2 and vset=$3 limit 1`, [itemId, model, vset]);
    return r.rows[0]?.input_hash ?? null;
  }

  /** Related items in both directions; replaces the item's own entries of this kind. */
  async setRelated(itemId: number, how: string, others: { id: number; score: number }[]): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(`delete from related where (item_id=$1 or other_id=$1) and how=$2`, [itemId, how]);
      for (const o of others) {
        if (o.id === itemId) continue;
        for (const [a, b] of [[itemId, o.id], [o.id, itemId]]) {
          await tx.query(`insert into related(item_id,other_id,score,how) values($1,$2,$3,$4)
            on conflict(item_id,other_id) do update set score=greatest(related.score, excluded.score),
              how = case when related.how = excluded.how then related.how else related.how || '+' || excluded.how end, at=now()`,
            [a, b, o.score, how]);
        }
      }
    });
  }

  async related(p: Principal, itemId: number, k = 10): Promise<{ id: number; title: string; kind: string; score: number; how: string }[]> {
    const params: unknown[] = [itemId];
    const where = visibleSql(p, params);
    params.push(k);
    const r = await this.db.query<any>(
      `select i.id, i.title, i.kind, r.score, r.how from related r join items i on i.id = r.other_id
       where r.item_id=$1 and i.archived_at is null and ${NOT_INDEXED_OUT} and ${where} order by r.score desc limit $${params.length}`, params);
    return r.rows.map((x: any) => ({ ...x, id: Number(x.id) }));
  }

  /** Folder items of one owner whose path ends with one of these file names. */
  async byFileNames(owner: string, names: string[]): Promise<number[]> {
    if (!names.length) return [];
    const r = await this.db.query<{ id: number }>(
      `select id from items where kind='file' and owner=$1 and archived_at is null and regexp_replace(source_key, '^.*/', '') = any($2)`, [owner, names]);
    return r.rows.map(x => Number(x.id));
  }

  /** Items whose url or source key is one of these (explicit links: wikilinks, URLs). */
  async byKeysOrUrls(keys: string[]): Promise<number[]> {
    if (!keys.length) return [];
    const r = await this.db.query<{ id: number }>(`select id from items where archived_at is null and (url = any($1) or source_key = any($1))`, [keys]);
    return r.rows.map(x => Number(x.id));
  }
}
