// Storage: research runs (Research.md): request, who started it and how, subject, state, references, report.
import type { PGlite } from '@electric-sql/pglite';
import { canonicalUrl } from '../core/url.js';
import { explicitLinks } from '../enrichment/text.js';
import { researchSubject } from '../research/marker.js';

export interface RunRow {
  id: number; item_id: number; started_by: string; how: string; subject: string; mode: string; state: string;
  report_item: number | null; refs: { item_id: number; url: string }[]; note: string | null; created_at: string; finished_at: string | null;
}

export interface ResearchBackfillResult {
  runs: number;
  reports: number;
  requests: number;
  urls: number;
}

function extractRequestUrl(it: { url?: string | null; body?: string | null; title?: string | null }): string | null {
  if (it.url) return canonicalUrl(it.url) ?? it.url;
  const fromBody = explicitLinks(it.body ?? '').urls[0];
  if (fromBody) return canonicalUrl(fromBody) ?? fromBody;
  const fromTitle = explicitLinks(it.title ?? '').urls[0];
  if (fromTitle) return canonicalUrl(fromTitle) ?? fromTitle;
  return null;
}

export class Runs {
  constructor(private db: PGlite) {}

  async start(itemId: number, startedBy: string, how: string, subject: string, mode: string): Promise<number> {
    const r = await this.db.query<{ id: number }>(`insert into research_runs(item_id,started_by,how,subject,mode) values($1,$2,$3,$4,$5) returning id`,
      [itemId, startedBy, how, subject, mode]);
    return Number(r.rows[0].id);
  }

  /** The running run of an item, if any (a repeated job attempt continues the same run). */
  async running(itemId: number): Promise<RunRow | null> {
    const r = await this.db.query<any>(`select * from research_runs where item_id=$1 and state='running' order by id desc limit 1`, [itemId]);
    return r.rows[0] ? norm(r.rows[0]) : null;
  }

  async finish(id: number, state: 'done' | 'failed' | 'capped', reportItem: number | null, refs: { item_id: number; url: string }[], note?: string): Promise<void> {
    await this.db.query(`update research_runs set state=$2, report_item=$3, refs=$4, note=$5, finished_at=now() where id=$1`,
      [id, state, reportItem, JSON.stringify(refs), note ?? null]);
  }

  async ofItem(itemId: number): Promise<RunRow[]> {
    const r = await this.db.query<any>(`select * from research_runs where item_id=$1 order by id`, [itemId]);
    return r.rows.map(norm);
  }

  async get(id: number): Promise<RunRow | null> {
    const r = await this.db.query<any>(`select * from research_runs where id=$1`, [id]);
    return r.rows[0] ? norm(r.rows[0]) : null;
  }

  /** What a run cost: the sum of its usage entries (the research job's calls and its fetch jobs). */
  async cost(id: number): Promise<number> {
    const r = await this.db.query<{ s: number }>(
      `select coalesce(sum(u.cost_usd),0)::float8 s from usage u join research_runs rr on rr.id=$1
       where u.item_id = rr.item_id and u.purpose in ('research','research-link','research-pick','research-plan','research-gap','research-write','extract','fetch') and u.at >= rr.created_at
         and (rr.finished_at is null or u.at <= rr.finished_at + interval '5 seconds')`, [id]);
    return Number(r.rows[0].s);
  }

  /**
   * Idempotent start backfill (no model calls):
   * 1. Links old research jobs (recorded only in jobs.result->>'report_item') and reports with
   *    parent_id / extra.request_item to their request by creating a research_runs row if missing
   *    and ensuring both directions (report.parent_id, report.extra.request_item, request.extra.research).
   * 2. Copies the request's URL onto research reports that have url IS NULL.
   */
  async backfill(): Promise<ResearchBackfillResult> {
    let runs = 0, reports = 0, requests = 0, urls = 0;

    // Collect candidate (request_id, report_id) pairs from jobs.result->>'report_item' and existing reports.
    const pairs = new Map<string, { reqId: number; repId: number }>();
    const fromJobs = await this.db.query<{ item_id: string | number; rep_id: string | number }>(
      `select item_id, (result->>'report_item')::bigint as rep_id
       from jobs
       where step = 'research' and result->>'report_item' ~ '^[0-9]+$'`,
    );
    for (const row of fromJobs.rows) {
      const reqId = Number(row.item_id), repId = Number(row.rep_id);
      if (reqId > 0 && repId > 0 && reqId !== repId) pairs.set(`${reqId}:${repId}`, { reqId, repId });
    }
    const fromReports = await this.db.query<{ req_id: string | number; rep_id: string | number }>(
      `select coalesce(parent_id, case when extra->>'request_item' ~ '^[0-9]+$' then (extra->>'request_item')::bigint end) as req_id, id as rep_id
       from items
       where kind = 'report'
         and coalesce(parent_id, case when extra->>'request_item' ~ '^[0-9]+$' then (extra->>'request_item')::bigint end) is not null`,
    );
    for (const row of fromReports.rows) {
      const reqId = Number(row.req_id), repId = Number(row.rep_id);
      if (reqId > 0 && repId > 0 && reqId !== repId) pairs.set(`${reqId}:${repId}`, { reqId, repId });
    }

    for (const { reqId, repId } of pairs.values()) {
      const itRes = await this.db.query<any>(
        `select id, kind, title, body, url, owner, source, parent_id, extra, created_at from items where id = any($1)`,
        [[reqId, repId]],
      );
      const req = itRes.rows.find((r: any) => Number(r.id) === reqId);
      const rep = itRes.rows.find((r: any) => Number(r.id) === repId);
      if (!req || !rep) continue;

      const reqExtra = (req.extra ?? {}) as Record<string, any>;
      const repExtra = (rep.extra ?? {}) as Record<string, any>;

      // 1. Ensure research_runs row exists for (reqId, repId).
      const existing = await this.db.query<{ id: string | number }>(
        `select id from research_runs where item_id = $1 and report_item = $2 order by id limit 1`,
        [reqId, repId],
      );
      let runId: number;
      if (existing.rows.length) {
        runId = Number(existing.rows[0].id);
      } else {
        const refRows = await this.db.query<{ id: string | number; url: string }>(
          `select id, url from items
           where kind = 'page' and source = 'research' and url is not null
             and (parent_id = $1 or parent_id = $2 or (extra->>'cited_by_report' ~ '^[0-9]+$' and (extra->>'cited_by_report')::bigint = $1))
           order by id`,
          [repId, reqId],
        );
        const refs: { item_id: number; url: string }[] = refRows.rows.map(r => ({ item_id: Number(r.id), url: r.url }));
        const cites: { url?: string }[] = Array.isArray(repExtra.citations) ? repExtra.citations : [];
        for (const c of cites) {
          const m = typeof c?.url === 'string' ? /^memex:item\/(\d+)$/.exec(c.url) : null;
          if (m && !refs.some(x => x.item_id === Number(m[1]))) refs.push({ item_id: Number(m[1]), url: c.url! });
        }
        const subject = researchSubject(String(req.title ?? ''), req.kind === 'note' ? String(req.body ?? '') : '') || String(req.title ?? `#${reqId}`);
        const startedBy = String(reqExtra.research?.by ?? reqExtra.ingest?.by ?? req.owner ?? 'backfill');
        const how = String(reqExtra.research?.how ?? 'backfill');
        const mode = String(repExtra.mode ?? (extractRequestUrl(req) ? 'link' : 'topic'));
        const ins = await this.db.query<{ id: string | number }>(
          `insert into research_runs(item_id, started_by, how, subject, mode, state, report_item, refs, created_at, finished_at)
           values($1, $2, $3, $4, $5, 'done', $6, $7, $8, $8) returning id`,
          [reqId, startedBy, how, subject.slice(0, 300), mode, repId, JSON.stringify(refs), rep.created_at],
        );
        runId = Number(ins.rows[0].id);
        runs++;
      }

      // 2. Ensure report links back to request (parent_id, extra.request_item, extra.research_run).
      const needParent = rep.parent_id === null;
      const needRepExtra = Number(repExtra.request_item ?? 0) !== reqId || Number(repExtra.research_run ?? 0) !== runId;
      if (needParent || needRepExtra) {
        const patch: Record<string, unknown> = {};
        if (Number(repExtra.request_item ?? 0) !== reqId) patch.request_item = reqId;
        if (Number(repExtra.research_run ?? 0) !== runId) patch.research_run = runId;
        await this.db.query(
          `update items set parent_id = coalesce(parent_id, $2), extra = extra || $3::jsonb where id = $1`,
          [repId, reqId, JSON.stringify(patch)],
        );
        reports++;
      }

      // 3. Ensure request carries extra.research pointing to the report.
      const curResearch = reqExtra.research as Record<string, any> | undefined;
      if (!curResearch || (curResearch.state !== 'done' && curResearch.state !== 'capped') || Number(curResearch.report ?? 0) !== repId) {
        const merged = { ...(curResearch ?? {}), state: curResearch?.state === 'capped' ? 'capped' : 'done', run: runId, report: repId };
        await this.db.query(
          `update items set extra = extra || $2::jsonb where id = $1`,
          [reqId, JSON.stringify({ research: merged })],
        );
        requests++;
      }

      // 4. Copy request URL onto report if report has no URL.
      if (!rep.url) {
        const reqUrl = extractRequestUrl(req);
        if (reqUrl) {
          await this.db.query(`update items set url = $2 where id = $1 and (url is null or url = '')`, [repId, reqUrl]);
          urls++;
        }
      }
    }

    return { runs, reports, requests, urls };
  }
}

function norm(x: any): RunRow {
  return { ...x, id: Number(x.id), item_id: Number(x.item_id), report_item: x.report_item === null ? null : Number(x.report_item) };
}
