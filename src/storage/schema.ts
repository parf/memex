// Storage: versioned structure (Storage.md). A fresh start creates it, a later start upgrades it,
// a second start changes nothing. Migrations are append-only: never edit a released one.

export const MIGRATIONS: string[] = [
  // v1: the first live version (2026-12-02). Kept as it was released.
  `
create table if not exists meta(key text primary key, value text not null);
create table if not exists items(
  id bigserial primary key,
  kind text not null,
  source text not null,
  source_key text not null,
  content_hash text not null,
  title text not null default '',
  body text not null default '',
  url text,
  author text,
  sent_at timestamptz,
  parent_id bigint references items(id),
  route text,
  extra jsonb not null default '{}',
  owner text not null default 'owner',
  visibility text not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  tsv tsvector generated always as (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(body,''))) stored,
  unique(source, source_key)
);
create index if not exists items_tsv on items using gin(tsv);
create index if not exists items_parent on items(parent_id);
create table if not exists originals(
  id bigserial primary key,
  item_id bigint not null references items(id),
  bytes bytea not null,
  size int not null,
  truncated boolean not null default false,
  meta jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create table if not exists jobs(
  id bigserial primary key,
  item_id bigint not null references items(id),
  step text not null,
  state text not null default 'ready',
  attempts int not null default 0,
  lease_until timestamptz,
  wait_reason text,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(item_id, step)
);
create index if not exists jobs_ready on jobs(state, id);
create table if not exists usage(
  id bigserial primary key,
  at timestamptz not null default now(),
  purpose text not null,
  model text,
  cost_usd double precision not null default 0,
  input_chars int,
  cut boolean not null default false,
  item_id bigint,
  bus_message_id text
);`,
  // v2: Core and Storage slice of the MVP (M1, M2).
  `
alter table items add column if not exists trust text not null default 'trusted';
alter table items add column if not exists surface text;
alter table items add column if not exists audience jsonb not null default '[]';
alter table items add column if not exists research_marker boolean not null default false;
alter table items add column if not exists held boolean not null default false;
alter table items add column if not exists archived_at timestamptz;
alter table items add column if not exists patterns_version int not null default 0;
create index if not exists items_owner on items(owner, id desc);
alter table originals add column if not exists content_hash text;
update originals o set content_hash = i.content_hash from items i where o.item_id = i.id and o.content_hash is null;
create index if not exists originals_hash on originals(content_hash, size);
create index if not exists originals_item on originals(item_id, id desc);
create table if not exists sightings(
  id bigserial primary key,
  item_id bigint not null references items(id),
  source text not null,
  source_key text not null,
  at timestamptz not null default now(),
  unique(source, source_key)
);
create table if not exists user_state(
  user_name text not null,
  item_id bigint not null references items(id),
  read boolean not null default false,
  starred boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key(user_name, item_id)
);
alter table jobs add column if not exists run_after timestamptz not null default now();
alter table jobs add column if not exists priority int not null default 0;
create index if not exists jobs_pick on jobs(state, priority desc, run_after, id);
create table if not exists job_history(
  id bigserial primary key,
  job_id bigint not null,
  item_id bigint not null,
  step text not null,
  state text not null,
  attempt int not null,
  result jsonb,
  error text,
  at timestamptz not null default now()
);
create index if not exists job_history_item on job_history(item_id, id);
create table if not exists failed_ingest(
  id bigserial primary key,
  source text not null,
  source_key text,
  reason text not null,
  bus_message_id text,
  at timestamptz not null default now()
);`,
  // v3: Models: money is reserved before a paid call and settled after (H47).
  `
create table if not exists reservations(
  id bigserial primary key,
  job_id bigint not null,
  item_id bigint,
  purpose text not null,
  amount_usd double precision not null,
  at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists reservations_open on reservations(settled_at, at);
alter table usage add column if not exists job_id bigint;
alter table usage add column if not exists instruction text;`,
  // v4: Enrichment: near-copy fingerprints, vectors over chunks tagged with their model (H41), related items.
  `
create extension if not exists vector;
create table if not exists fingerprints(
  item_id bigint primary key references items(id),
  simhash bigint not null,
  at timestamptz not null default now()
);
create table if not exists chunks(
  id bigserial primary key,
  item_id bigint not null references items(id),
  ord int not null,
  text text not null,
  model text not null,
  dims int not null,
  emb vector not null,
  input_hash text not null,
  unique(item_id, model, ord)
);
create index if not exists chunks_item on chunks(item_id);
create table if not exists related(
  item_id bigint not null references items(id),
  other_id bigint not null references items(id),
  score double precision not null,
  how text not null,
  at timestamptz not null default now(),
  primary key(item_id, other_id)
);
create index if not exists related_other on related(other_id);`,
  // v5: AI Research Assistant: research runs (Research.md).
  `
create table if not exists research_runs(
  id bigserial primary key,
  item_id bigint not null references items(id),
  started_by text not null,
  how text not null,
  subject text not null,
  mode text not null,
  state text not null default 'running',
  report_item bigint,
  refs jsonb not null default '[]',
  note text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists research_runs_item on research_runs(item_id, id desc);`,
  // v6: Connectors: sources with their own settings and state (H9, H58).
  `
create table if not exists sources(
  name text primary key,
  connector text not null,
  settings jsonb not null default '{}',
  owner text not null,
  visibility text not null default 'private',
  external_models boolean not null,
  accepts_research boolean not null,
  enrichers jsonb,
  priority int not null default 0,
  enabled boolean not null default true,
  state jsonb not null default '{}',
  state_version int not null default 1,
  counts jsonb not null default '{}',
  last_run timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists estimates(
  id bigserial primary key,
  source text not null,
  reason text not null,
  items int not null,
  calls int not null,
  cost_usd double precision not null,
  state text not null default 'waiting',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text
);
alter table jobs add column if not exists estimate_id bigint;`,
  // v7: Access and Ops: principals, tokens (hashes only), the audit log, backup checks.
  `
create table if not exists principals(
  name text primary key,
  user_name text not null,
  role text not null,
  sees_private boolean not null default false,
  may_research boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists tokens(
  id text primary key,
  hash text not null unique,
  principal text not null references principals(name),
  label text not null default '',
  created_at timestamptz not null default now(),
  last_used timestamptz,
  revoked_at timestamptz
);
create table if not exists audit(
  id bigserial primary key,
  at timestamptz not null default now(),
  principal text not null,
  op text not null,
  target text,
  detail jsonb not null default '{}'
);
create table if not exists backups(
  id bigserial primary key,
  at timestamptz not null default now(),
  path text not null,
  size bigint not null,
  items int not null,
  checked_at timestamptz,
  check_items int,
  check_ok boolean
);`,

  // v8: Votes (M29): thumbs up or down on an item, one per person, kept on the document. A star in
  // user_state counts as that person's upvote unless they voted down; both are combined when read.
  `
create table if not exists votes(
  item_id bigint not null references items(id),
  user_name text not null,
  value text not null check (value in ('up','down')),
  at timestamptz not null default now(),
  primary key(item_id, user_name)
);
create index if not exists user_state_starred_item on user_state(item_id) where starred;`,

  // v9: Groups of principals and sharing an item or a source with a group (M28).
  `
create table if not exists groups(
  name text primary key,
  description text not null default '',
  created_by text not null,
  created_at timestamptz not null default now()
);
create table if not exists group_members(
  group_name text not null references groups(name) on delete cascade,
  principal text not null references principals(name) on delete cascade,
  added_by text not null,
  added_at timestamptz not null default now(),
  primary key (group_name, principal)
);
create index if not exists group_members_principal on group_members(principal);
create table if not exists item_shares(
  item_id bigint not null references items(id) on delete cascade,
  group_name text not null references groups(name) on delete cascade,
  shared_by text not null,
  shared_at timestamptz not null default now(),
  primary key (item_id, group_name)
);
create index if not exists item_shares_group on item_shares(group_name, item_id);
create table if not exists source_shares(
  source_name text not null references sources(name) on delete cascade,
  group_name text not null references groups(name) on delete cascade,
  shared_by text not null,
  shared_at timestamptz not null default now(),
  primary key (source_name, group_name)
);
create index if not exists source_shares_group on source_shares(group_name, source_name);`,
  // v10: an item's category is a list with weights (M30), kept in extra; the filter's membership test
  // uses this index. The lists themselves are filled in code at start (Items.backfillCategoryLists).
  `create index if not exists items_cat_list on items using gin ((extra #> '{enrich,categorize,list}') jsonb_path_ops);`,
  // v11: tag membership (M33): the tag filter `extra #> '{enrich,summarize,tags}' @> '["tag"]'` uses this
  // index. Tags are normalised in code at write and once at start (Items.normalizeTags).
  `create index if not exists items_tags on items using gin ((extra #> '{enrich,summarize,tags}') jsonb_path_ops);`,
  // v12: bus agents act only by an explicit grant (D57): the add right, when and by whom the grant was made,
  // when the agent was last seen; usage names the principal a call was made for (query vectors)
  `
alter table principals add column if not exists may_add boolean not null default false;
alter table principals add column if not exists granted_by text;
alter table principals add column if not exists granted_at timestamptz;
alter table principals add column if not exists last_seen timestamptz;
alter table usage add column if not exists principal text;
create index if not exists usage_principal on usage(principal) where principal is not null;`,
  // v13: raw deliveries held while a chat source is paused (M6), drained in arrival order on resume.
  `
create table if not exists held_deliveries(
  id bigserial primary key,
  source text not null references sources(name) on delete cascade,
  sender text not null,
  topic text,
  tag text,
  message_id text not null,
  body text not null,
  received_at timestamptz not null default now(),
  attempts int not null default 0,
  last_error text,
  stuck boolean not null default false,
  unique(source, message_id)
);
create index if not exists held_deliveries_source on held_deliveries(source, id);`,
  // v14: golden runs (H49; M9.1, M10, M18): every scoring of a golden set, with what made it and what it cost.
  // A search run keeps positions only, never a query or an expected key (they name the owner's pages).
  `
create table if not exists golden_runs(
  id bigserial primary key,
  kind text not null,
  set_name text not null,
  set_hash text not null,
  cases int not null,
  state text not null default 'running',
  scores jsonb,
  misses jsonb,
  model text,
  instruction text,
  weights jsonb,
  cost_usd numeric(12,6) not null default 0,
  started_by text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  note text
);
create index if not exists golden_runs_kind on golden_runs(kind, id);`,
  // v15: IDEAs (M36, D58), made so that M37 needs no new table. An IDEA is its owner's alone. idea_names holds
  // the main and other names; a name is unique per owner over live IDEAs (suggested, final, joined), kept by the
  // partial index on the `live` flag, which is set in the same transaction as the IDEA's state. idea_items holds
  // the documents with their quotes; a rejected pair stays so it is never suggested again; item_id lets a purge
  // remove its rows. idea_pairs: two IDEAs answered "different" (M37).
  `
create table if not exists ideas(
  id bigserial primary key,
  owner text not null,
  name text not null,
  meaning text,
  state text not null check (state in ('seed','suggested','final','rejected','archived')),
  origin text not null check (origin in ('person','model')),
  parent bigint references ideas(id) on delete set null,
  merged_into bigint references ideas(id) on delete set null,
  made_by text not null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text
);
create index if not exists ideas_owner on ideas(owner, state);
create index if not exists ideas_parent on ideas(parent) where parent is not null;
create index if not exists ideas_merged on ideas(merged_into) where merged_into is not null;
create table if not exists idea_names(
  idea_id bigint not null references ideas(id) on delete cascade,
  owner text not null,
  name text not null,
  norm text not null,
  main boolean not null default false,
  live boolean not null default true,
  primary key (idea_id, norm)
);
create unique index if not exists idea_names_live on idea_names(owner, norm) where live;
create table if not exists idea_items(
  idea_id bigint not null references ideas(id) on delete cascade,
  item_id bigint not null references items(id) on delete cascade,
  quote text,
  state text not null check (state in ('suggested','accepted','rejected')),
  origin text not null check (origin in ('person','model')),
  how text not null check (how in ('name','vector','person','model')),
  score real,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  primary key (idea_id, item_id)
);
create index if not exists idea_items_item on idea_items(item_id);
create index if not exists idea_items_state on idea_items(idea_id, state);
create table if not exists idea_pairs(
  a bigint not null references ideas(id) on delete cascade,
  b bigint not null references ideas(id) on delete cascade,
  answer text not null default 'different',
  answered_at timestamptz not null default now(),
  answered_by text,
  primary key (a, b),
  check (a < b)
);`,
  // v16: M37, memex suggests IDEAs. One row per run (the run is its estimate): what belongs to no item waits here,
  // the answers per document wait in jobs (steps idea-topics, idea-check). Suggested IDEAs keep their run.
  `
create table if not exists idea_runs(
  run bigint primary key references estimates(id) on delete cascade,
  owner text not null,
  started_by text not null,
  principal jsonb not null,
  phase text not null default 'topics' check (phase in ('topics','joining','checking','pairs','storing','done')),
  items bigint[] not null default '{}',
  own bigint[] not null default '{}',
  list jsonb,
  pairs jsonb,
  join_call jsonb,
  result jsonb,
  spent_usd double precision,
  error text,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table ideas add column if not exists run bigint references estimates(id) on delete set null;
alter table ideas add column if not exists why text check (why in ('sources','own-note'));
alter table reservations alter column job_id drop not null;
alter table reservations add column if not exists run bigint;`,

  // v17: M38, per-user language settings. Up to 3 ISO 639-1 codes, ordered, first = preferred.
  `alter table principals add column if not exists languages text[] not null default '{}';
alter table principals add constraint languages_max3 check (cardinality(languages) <= 3);`,

  // v18: M43 (D65), only documents are indexed and enriched. NULL = indexable; a reason when not: a research
  // request, junk (the free check or triage's ignore), or a person's choice. Every step and read checks it.
  `alter table items add column if not exists noindex text check (noindex in ('request','junk','manual'));
create index if not exists items_noindex on items(noindex) where noindex is not null;`,

  // v19: M45, chat command replies → item mapping. Maps posted message ids back to items for reply commands.
  `create table if not exists chat_posts(
  network text not null,
  chat text not null,
  posted_id text not null,
  item_id bigint references items(id) on delete cascade,
  kind text not null default 'saved',
  at timestamptz not null default now(),
  primary key (network, chat, posted_id)
);
create index if not exists chat_posts_at on chat_posts(at);`,

  // v20: M42 part 2, research references. Each reference is a source the research run cited.
  `create table if not exists research_references (
  run_id int not null references research_runs(id) on delete cascade,
  n int not null,
  report_id int not null,
  url text not null,
  title text not null,
  read_at timestamptz,
  passages jsonb not null default '[]',
  item_id int references items(id) on delete set null,
  primary key (run_id, n)
);
create index if not exists research_references_item on research_references(item_id) where item_id is not null;`,

  // v21 (M44, D66; after M45's v19 and M42 part 2's v20): vector sets per item. 'body' chunks of title + body as before;
  // 'digest', one vector of title, AI title, summary and tags (every viewer's search, related items); 'digest_owner', the
  // same with the owner's accepted IDEA names (the owner's own search only: a private name never moves anyone else's).
  `alter table chunks add column if not exists vset text not null default 'body' check (vset in ('body','digest','digest_owner'));
alter table chunks drop constraint if exists chunks_item_id_model_ord_key;
create unique index if not exists chunks_item_model_vset_ord on chunks(item_id, model, vset, ord);`,

  // v22 (M47, D70): the keyword index with word forms and weights. items.kw: the title and AI title weight A, the summary
  // and tags B, the body D, once per stemming configuration of kw_config plus 'simple' (exact words, names, codes);
  // kw_cfg names the configurations it was built with. The trigger keeps it on every write; the core sets kw_config
  // from search_languages at start and rebuilds the rows built with others. Filled here with 'simple' alone (today's
  // words, now weighted), so search has no gap before that. `tsv` stays: the old keyword half (search weights 0).
  `create table if not exists kw_config(id int primary key default 1 check (id = 1), configs text[] not null default '{}');
insert into kw_config(id) values (1) on conflict do nothing;
alter table items add column if not exists kw tsvector;
alter table items add column if not exists kw_cfg text;
create or replace function mmx_kw_part(cfg regconfig, a text, b text, d text) returns tsvector language sql immutable as $$
  select setweight(to_tsvector(cfg, a), 'A') || setweight(to_tsvector(cfg, b), 'B') || setweight(to_tsvector(cfg, d), 'D') $$;
create or replace function mmx_kw_doc(title text, body text, extra jsonb, cfgs regconfig[]) returns tsvector language plpgsql immutable as $$
declare
  s jsonb := extra #> '{enrich,summarize}';
  a text := coalesce(title, '') || ' ' || coalesce(case when jsonb_typeof(s->'title') = 'string' then s->>'title' end, '');
  b text := coalesce(case when jsonb_typeof(s->'summary') = 'string' then s->>'summary' end, '') || ' '
    || coalesce((select string_agg(t, ' ') from jsonb_array_elements_text(case when jsonb_typeof(s->'tags') = 'array' then s->'tags' else '[]'::jsonb end) t), '');
  d text := coalesce(body, '');
  c regconfig;
  v tsvector;
  stem int;
  plain int;
begin
  -- a body too large for one tsvector (1 MB): the stemmed blocks read less of it, then the words less, never an error
  foreach stem in array array[-1, 100000, 0] loop
    foreach plain in array case when stem = 0 then array[-1, 100000, 0] else array[-1] end loop
      begin
        v := mmx_kw_part('simple', a, b, case when plain < 0 then d else left(d, plain) end);
        foreach c in array cfgs loop v := v || mmx_kw_part(c, a, b, case when stem < 0 then d else left(d, stem) end); end loop;
        return v;
      exception when program_limit_exceeded then null;
      end;
    end loop;
  end loop;
  return null;
end $$;
create or replace function items_kw() returns trigger language plpgsql as $$
declare
  names text[] := coalesce((select configs from kw_config where id = 1), '{}');
  cfg text := array_to_string(names, ',');
begin
  if tg_op = 'UPDATE' and new.kw is not null and new.kw_cfg is not distinct from cfg
     and new.title is not distinct from old.title and new.body is not distinct from old.body
     and (new.extra #> '{enrich,summarize,title}') is not distinct from (old.extra #> '{enrich,summarize,title}')
     and (new.extra #> '{enrich,summarize,summary}') is not distinct from (old.extra #> '{enrich,summarize,summary}')
     and (new.extra #> '{enrich,summarize,tags}') is not distinct from (old.extra #> '{enrich,summarize,tags}') then
    return new;
  end if;
  new.kw := mmx_kw_doc(new.title, new.body, new.extra, names::regconfig[]);
  new.kw_cfg := cfg;
  return new;
end $$;
drop trigger if exists items_kw on items;
create trigger items_kw before insert or update of title, body, extra, kw, kw_cfg on items for each row execute function items_kw();
update items set kw_cfg = null;
create index if not exists items_kw on items using gin(kw);
create or replace function mmx_kwq(q text) returns tsquery language plpgsql stable as $$
declare
  r tsquery := websearch_to_tsquery('simple', q);
  c text;
begin
  foreach c in array coalesce((select configs from kw_config where id = 1), '{}') loop
    r := r || websearch_to_tsquery(c::regconfig, q);
  end loop;
  return r;
end $$;
create or replace function mmx_kwheadline(body text, q text) returns text language plpgsql stable as $$
declare
  tq tsquery := mmx_kwq(q);
  c text;
  h text;
begin
  -- the first configuration whose reading of the body marks a hit (a Russian form is marked by 'russian' only)
  foreach c in array coalesce((select configs from kw_config where id = 1), '{}') || array['simple'] loop
    h := ts_headline(c::regconfig, body, tq, 'MaxFragments=1,MaxWords=25,MinWords=8');
    if position('<b>' in h) > 0 then return h; end if;
  end loop;
  return h;
end $$;`,
  // v23 (M50, D73): the "work with document" chat, one thread per (item, user). Never indexed and never an item (D65);
  // item_id puts it in purgeTables, so purging the item drops its thread. extra: a related turn's item list.
  `
create table if not exists chat(
  id bigserial primary key,
  item_id bigint not null references items(id),
  user_name text not null,
  role text not null check (role in ('user','assistant')),
  action text check (action in ('summarize','related','tasks','reply','wiki')),
  text text not null,
  cost_usd double precision not null default 0,
  extra jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists chat_thread on chat(item_id, user_name, id);`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;
