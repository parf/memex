// M0: reopen cost, plan, durability under kill -9 (throwaway)
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
const DIR = process.argv[2];
const mode = process.argv[3];
const mem = () => Math.round(process.memoryUsage().rss / 1e6) + "MB";
const log = (...a: any[]) => console.log(new Date().toISOString(), ...a);
log("start", mem());
const db = await PGlite.create(DIR, { extensions: { vector } });
log("open", mem());
const c = await db.query<{ c: number; j: number }>("select (select count(*)::int from items) c, (select count(*)::int from items where title like 'kill%') j");
log("rows", c.rows[0]);
if (mode === "plan") {
  const q = "[" + Array.from({ length: 1024 }, () => (Math.random() - 0.5).toFixed(4)).join(",") + "]";
  const ex = await db.query<any>(`explain select id from items order by emb <=> $1::vector limit 5`, [q]);
  log(ex.rows.map((r) => r["QUERY PLAN"]).join(" | "));
  const ok = await db.query("select count(*) from items where emb is null");
  log("check", ok.rows[0], mem());
}
if (mode === "write") {
  // keep committing single rows until killed
  let i = 0;
  for (;;) {
    await db.query(`insert into items(title,body) values($1,'kill test')`, ["kill" + i]);
    if (++i % 200 === 0) log("committed", i);
  }
}
await db.close();
log("closed");
