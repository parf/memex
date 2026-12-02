// M0 spike: PGlite — vectors, full text, job queue, concurrency (throwaway)
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const DIR = process.argv[2] ?? "./data1";
const N = Number(process.argv[3] ?? 20000);
const DIM = 1024;
const t = () => performance.now();
const mem = () => Math.round(process.memoryUsage().rss / 1e6) + "MB";
const log = (...a: any[]) => console.log(new Date().toISOString(), ...a);

const t0 = t();
const db = await PGlite.create(DIR, { extensions: { vector, pg_trgm } });
log("open", Math.round(t() - t0), "ms", mem());
const v = await db.query("select version()");
log(v.rows[0]);
await db.exec(`
create extension if not exists vector;
create extension if not exists pg_trgm;
create table if not exists items(id bigserial primary key, title text, body text,
  extra jsonb default '{}', tsv tsvector generated always as (to_tsvector('english', coalesce(title,'')||' '||coalesce(body,''))) stored,
  emb vector(${DIM}));
create index if not exists items_tsv on items using gin(tsv);
${process.env.IDX_FIRST ? 'create index if not exists items_emb on items using hnsw (emb vector_cosine_ops);' : ''}
${process.env.MWM ? `set maintenance_work_mem='${process.env.MWM}';` : ''}
create table if not exists jobs(id bigserial primary key, item_id bigint, step text, state text default 'ready',
  lease_until timestamptz, attempts int default 0, worker text);
create index if not exists jobs_ready on jobs(state) where state='ready';
`);
const have = (await db.query<{ c: number }>("select count(*)::int c from items")).rows[0].c;
log("items present", have);

const words = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango".split(" ");
const rnd = (n: number) => Math.floor(Math.random() * n);
if (have < N) {
  const t1 = t();
  const B = Number(process.env.B ?? 500);
  for (let i = have; i < N; i += B) {
    const vals: string[] = [];
    const params: any[] = [];
    for (let j = 0; j < B && i + j < N; j++) {
      const body = Array.from({ length: 60 }, () => words[rnd(words.length)]).join(" ");
      const emb = "[" + Array.from({ length: DIM }, () => (Math.random() - 0.5).toFixed(4)).join(",") + "]";
      params.push(`note ${i + j}`, body, emb);
      const k = params.length;
      vals.push(`($${k - 2},$${k - 1},$${k}::vector)`);
    }
    await db.query(`insert into items(title,body,emb) values ${vals.join(",")}`, params);
  }
  log("inserted", N - have, "rows in", Math.round(t() - t1), "ms", mem());
  const t2 = t();
  if (!process.env.NOHNSW) await db.exec(`create index if not exists items_emb on items using hnsw (emb vector_cosine_ops)`);
  log("hnsw build", Math.round(t() - t2), "ms", mem());
  await db.query(`insert into jobs(item_id,step) select id,'summarize' from items`);
}

// full text
let t3 = t();
const ft = await db.query(`select id,title from items where tsv @@ plainto_tsquery('english','kilo romeo') order by ts_rank(tsv, plainto_tsquery('english','kilo romeo')) desc limit 5`);
log("fts", ft.rows.length, "hits", Math.round(t() - t3), "ms");
// vector
const q = "[" + Array.from({ length: DIM }, () => (Math.random() - 0.5).toFixed(4)).join(",") + "]";
t3 = t();
const vs = await db.query(`select id, emb <=> $1::vector d from items order by emb <=> $1::vector limit 5`, [q]);
log("knn", vs.rows.length, "hits", Math.round(t() - t3), "ms");
const ex = await db.query(`explain select id from items order by emb <=> $1::vector limit 5`, [q]);
log("plan", JSON.stringify(ex.rows[0]));

// job queue: 8 concurrent async workers on one connection
const claimed = new Map<number, string>();
let dup = 0;
async function worker(name: string, max: number) {
  for (let k = 0; k < max; k++) {
    const r = await db.query<{ id: number }>(`update jobs set state='running', worker=$1, attempts=attempts+1, lease_until=now()+interval '5 min'
      where id = (select id from jobs where state='ready' order by id for update skip locked limit 1) returning id`, [name]);
    if (!r.rows.length) return;
    const id = r.rows[0].id;
    if (claimed.has(id)) dup++;
    claimed.set(id, name);
    await new Promise((res) => setTimeout(res, rnd(3))); // pretend work (e.g. awaiting #ai)
    await db.query(`update jobs set state='done' where id=$1`, [id]);
  }
}
t3 = t();
await Promise.all(Array.from({ length: 8 }, (_, i) => worker("w" + i, 250)));
log("queue: claimed", claimed.size, "dups", dup, Math.round(t() - t3), "ms");
// transactional item+job in one step
await db.transaction(async (tx) => {
  const r = await tx.query<{ id: number }>(`insert into items(title,body) values('tx','tx body') returning id`);
  await tx.query(`insert into jobs(item_id,step) values($1,'summarize')`, [r.rows[0].id]);
});
log("tx ok", mem());
const sz = await db.query(`select pg_size_pretty(pg_database_size(current_database())) s`);
log("db size", sz.rows[0]);
if (process.argv[4] === "hold") { log("holding open"); await new Promise(() => {}); }
await db.close();
log("closed");
