// Storage: fingerprints, chunk vectors and related items (Enrichment.md, Search.md). Vector and
// neighbour reads pass the same visibility filter as every item read (H44).
import type { PGlite } from '@electric-sql/pglite';
import type { Principal } from '../core/model.js';
import { filterSql, visibleSql, type ListOptions } from './items.js';

export interface Chunk { ord: number; text: string; vector: number[] }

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

  /** Replace an item's chunks for one model. */
  async putChunks(itemId: number, model: string, inputHash: string, chunks: Chunk[]): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(`delete from chunks where item_id=$1 and model=$2`, [itemId, model]);
      for (const c of chunks) {
        await tx.query(`insert into chunks(item_id,ord,text,model,dims,emb,input_hash) values($1,$2,$3,$4,$5,$6::vector,$7)`,
          [itemId, c.ord, c.text, model, c.vector.length, vec(c.vector), inputHash]);
      }
    });
  }

  async chunkInfo(itemId: number): Promise<{ model: string; n: number; input_hash: string }[]> {
    const r = await this.db.query<any>(`select model, count(*)::int n, min(input_hash) input_hash from chunks where item_id=$1 group by model`, [itemId]);
    return r.rows;
  }

  /** Vector search: chunks rolled up per item (best chunk), same model only (H41), inside the filter. */
  async search(p: Principal, model: string, v: number[], o: ListOptions = {}, k = 20): Promise<{ id: number; distance: number; chunk: string }[]> {
    const params: unknown[] = [vec(v), model, v.length];
    const where = filterSql(p, o, params);
    params.push(k);
    const r = await this.db.query<any>(
      `select id, distance, chunk from (
         select distinct on (i.id) i.id, (c.emb <=> $1::vector) distance, c.text chunk
         from chunks c join items i on i.id = c.item_id
         where c.model = $2 and c.dims = $3 and ${where}
         order by i.id, distance) x
       order by distance limit $${params.length}`, params);
    return r.rows.map((x: any) => ({ id: Number(x.id), distance: Number(x.distance), chunk: x.chunk }));
  }

  /** Neighbours of one item by its mean chunk vector, for "similar" and the link enricher. */
  async similar(p: Principal, itemId: number, k = 10): Promise<{ id: number; distance: number }[]> {
    const m = await this.db.query<{ model: string; dims: number; v: string }>(
      `select model, dims, avg(emb)::text v from chunks where item_id=$1 group by model, dims order by count(*) desc limit 1`, [itemId]);
    if (!m.rows.length) return [];
    const params: unknown[] = [m.rows[0].v, m.rows[0].model, m.rows[0].dims, itemId];
    const where = visibleSql(p, params);
    params.push(k);
    const r = await this.db.query<any>(
      `select id, distance from (
         select distinct on (i.id) i.id, (c.emb <=> $1::vector) distance
         from chunks c join items i on i.id = c.item_id
         where c.model = $2 and c.dims = $3 and i.id <> $4 and i.archived_at is null and ${NOT_INDEXED_OUT} and ${where}
         order by i.id, distance) x order by distance limit $${params.length}`, params);
    return r.rows.map((x: any) => ({ id: Number(x.id), distance: Number(x.distance) }));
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
