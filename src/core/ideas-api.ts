// M36 (D58): the IDEA operations, as the API, the bus and the command see them. Draft for the CTO and W3.
// One op `idea` with an action (as `agent`, `share`, `golden`), the list op `ideas`, and `idea` as a feed,
// search and facets filter. Every answer is the caller's own: an IDEA of another owner does not exist for it
// (the same `not-found` as a wrong id), in any answer, count, error or facet.
//
// Who (CTO, 2026-12-16): reads and changes only for a person: role admin and a name without '#'. A granted
// agent or a client token carries the owner's user, so it would read the owner's IDEAs. For every other role
// `ideas` and `idea` are denied, the `idea=` filter is refused, and an item's `get` has no `ideas` field at all.
// The owner is the caller's user (p.user).
//
// Audit, logs and errors carry an IDEA's id and the action, never its name, meaning or quote.
//
// Quotes: checked against the text the owner sees (the masked body), never the original. On reading, a quote is
// returned only if the item's current text still has it; otherwise quote null and `quote_changed: true`. A held
// item gives neither title nor quote.
//
// Counts, quotes and dates go through the items visibility filter of the caller, archived and held items as for
// tags (not counted unless the caller may see them). Only accepted pairs count; suggested pairs show only in
// `idea suggestions`. A wider IDEA counts its own documents and those of its children (and of IDEAs joined into
// either), each document once. A period counts by the arrival date (items.created_at), with the feed's code.
// `ideas` takes the feed's filters (category, tag, source, kind, q …): a count equals the feed's total for
// `idea=<id>` with the same arguments. With `q` the counts use words only, as the tag counts do (facets), while
// the search also uses vectors: there a count may differ from the list.
//
// Join (CTO): `from` gets merged_into = `into`; its rows stay its own and are read through it (recursively).
// - A pair written on `into` wins over the joined IDEA's pair for the same item while joined (remove = a
//   rejected row on `into`; accept likewise); the joined IDEA's own rows never change, so unjoin is exact.
// - Join between a parent and its child: refused. `into` with a parent and `from` with children: refused
//   (two levels). `nest` counts children read through a join too.
// - Names of a joined IDEA stay reserved. Archiving frees the names of the IDEA and of all joined into it;
//   `unarchive` and `unjoin` check them again and refuse naming the IDEA that has the name now. Children of an
//   archived parent stay final and show no parent.
// - Uniqueness is in the database: a partial unique index on idea_names(owner, norm) where live, the flag kept
//   in the same transaction as the IDEA's state.
// A document that a wider IDEA has only through a child cannot be removed there: refused, naming the child.

/** The feed's scopes plus 2y and 5y, accepted everywhere a period is, marked so the feed's menu leaves them out. */
export type IdeaPeriod = '1w' | '2w' | '1m' | '2m' | '3m' | '6m' | '9m' | '1y' | '2y' | '5y' | 'all';

export type IdeaState = 'seed' | 'suggested' | 'final' | 'rejected' | 'archived';
export type IdeaOrigin = 'person' | 'model';
export type PairState = 'suggested' | 'accepted' | 'rejected';
export type FoundBy = 'name' | 'vector' | 'person' | 'model';

/** One IDEA in a list or an answer. Dates are arrival dates of its visible accepted documents ("added"). */
export interface IdeaBrief {
  id: number;
  name: string;
  other_names: string[];
  meaning: string | null;
  state: IdeaState;                 // lists show final only, unless asked
  parent: { id: number; name: string } | null;
  children: { id: number; name: string }[];
  joined: { id: number; name: string }[];   // IDEAs joined into this one (undo restores them)
  merged_into: { id: number; name: string } | null;   // set on a joined IDEA: its page offers the undo, no edits
  count: number;                    // visible accepted documents in the period, own + children + joined, each once
  first_added: string | null;       // over the same documents, in the period
  last_added: string | null;
  decided_at: string | null;
}

export interface IdeaDocument {
  item: number; title: string | null; kind: string; created_at: string;   // title null for a held item
  quote: string | null;
  quote_changed?: true;             // a quote was kept, but the item's text no longer has it
  /** when the pair belongs to a child or a joined IDEA. Removing it: through a joined IDEA, remove it on the
   *  IDEA you look at (its rejected row wins while joined); through a child, remove it on the child. */
  via: { id: number; name: string; kind: 'child' | 'joined' } | null;
  how: FoundBy;
}

export interface IdeaSuggestion {
  idea: { id: number; name: string };
  item: number; title: string | null; created_at: string;
  quote: string | null;             // the matched words in context, for a name hit; null for a vector hit
  how: 'name' | 'vector' | 'model';
  score: number;                    // best first; nothing is ticked in advance
}

// ---- requests and answers ----

export interface IdeaOps {
  /** list op `ideas`: the caller's final IDEAs (top level and children), like `tags` */
  ideas: {
    /** since: documents that arrived in the period (Top ideas, /ideas). made_since: IDEAs decided in the period,
     *  counted over all dates (New ideas: sort newest by decided_at); its click opens the feed over all dates.
     *  Every filter that `facets` takes, through the same code path, narrows every count as it narrows the feed:
     *  category, tag, source, kind, route, trust, until, read (unread = read false), starred, min_importance,
     *  archived (admin), q, and `idea`: with idea= active the other IDEAs count the documents both have, as tags do. */
    args: { since?: IdeaPeriod; made_since?: IdeaPeriod; sort?: 'count' | 'name' | 'newest'; state?: 'final' | 'archived'; limit?: number; offset?: number;
      category?: string; tag?: string | string[]; source?: string; kind?: string; route?: string; trust?: string; until?: string;
      read?: boolean; starred?: boolean; min_importance?: number; archived?: boolean; q?: string; idea?: number };
    /** any_ideas: the owner has a final IDEA at all, whatever the period and filters (the panel hides its
     *  sections only when false) */
    answer: { period: IdeaPeriod; ideas: IdeaBrief[]; total: number; any_ideas: boolean };
  };

  // op `idea`, by action. `id` is an IDEA id; a joined IDEA answers its own get, but changes are refused
  // ("joined into <id>: undo the join first").
  create: {
    args: { action: 'create'; name: string; meaning?: string; item?: number; quote?: string; other_names?: string[]; parent?: number };
    /** final at once; `documents_with_name` counts the visible documents that have the name as a whole phrase:
     *  0 is said, not refused. A quote must be in the item's text (whitespace and case aside), or bad-request.
     *  The new IDEA is matched at once (free) and its suggestions stored. Same name as a live IDEA: bad-request
     *  naming it ("the name is already an IDEA: <id>"; errors carry ids only, never names). */
    answer: { idea: IdeaBrief; documents_with_name: number; suggested: number };
  };
  /** idea.count is exactly the number of documents over all pages for the same `since` (held items included
   *  when the caller may see them) */
  get: { args: { action: 'get'; id: number; since?: IdeaPeriod; limit?: number; offset?: number }; answer: { idea: IdeaBrief; documents: IdeaDocument[] } };
  rename: { args: { action: 'rename'; id: number; name: string; keep_old?: boolean }; answer: IdeaBrief };  // keep_old: the old name becomes another name
  add_name: { args: { action: 'add-name'; id: number; name: string }; answer: IdeaBrief };
  remove_name: { args: { action: 'remove-name'; id: number; name: string }; answer: IdeaBrief };   // never the main name
  meaning: { args: { action: 'meaning'; id: number; meaning: string | null }; answer: IdeaBrief };
  /** one level: the parent may not have a parent, the child may not have children; parent null un-nests */
  nest: { args: { action: 'nest'; id: number; parent: number | null }; answer: IdeaBrief };
  /** `from` is joined into `into`: its rows stay its own and are read through merged_into */
  join: { args: { action: 'join'; into: number; from: number }; answer: IdeaBrief };
  unjoin: { args: { action: 'unjoin'; id: number }; answer: { restored: IdeaBrief; from: IdeaBrief } };
  /** accepted at once (a person's pick); quote as in create. A rejected pair becomes accepted. */
  add_item: { args: { action: 'add-item'; id: number; item: number; quote?: string }; answer: { idea: IdeaBrief; item: number } };
  /** the pair is kept as rejected, so it is never suggested again; a document held only through a child is
   *  refused, naming the child */
  remove_item: { args: { action: 'remove-item'; id: number; item: number }; answer: { idea: IdeaBrief; item: number } };
  archive: { args: { action: 'archive' | 'unarchive'; id: number }; answer: IdeaBrief };
  /** run the free matching again (every name as a whole phrase, then stored vectors near the accepted
   *  documents), store new suggestions; best first, capped */
  match: { args: { action: 'match'; id: number; limit?: number }; answer: { suggested: number } };
  suggestions: { args: { action: 'suggestions'; id?: number; limit?: number; offset?: number }; answer: { suggestions: IdeaSuggestion[]; total: number } };
  /** several at once; each pair is { idea, item } */
  accept: { args: { action: 'accept'; pairs: { idea: number; item: number }[] }; answer: { accepted: number; skipped: number } };
  reject: { args: { action: 'reject'; pairs: { idea: number; item: number }[] }; answer: { rejected: number; skipped: number } };
}

/** The feed, search and facets filter: `idea: <id>`, over all dates unless `since` is given; combines with
 *  category, tag and q as tags do. Another owner's id or a wrong one: not-found, the same answer; refused for
 *  anyone not a person. `get` of an item lists its accepted final IDEAs as `ideas: {id, name}[]`, apart from its
 *  tags, for a person only (no field otherwise). Feed and search hits carry `ideas: {id, name}[]` too, read with
 *  one query per page of hits; only for a person, and no field when the item has none.
 *  `status` has `idea_suggestions: number` for a person only (not a bus agent with an admin row); it is not part
 *  of confirm_count. */
export interface IdeaFilter { idea?: number }
