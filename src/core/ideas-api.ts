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
//
// M37 (memex suggests IDEAs): a run over the documents of the person who starts it (its owner = p.user), only
// items that person may see and that mayCallModel allows (external models on, trusted, not held), route content,
// without the excluded places (a setting). Visibility is checked again when suggestions are stored and in every
// answer. Document text is data, never instructions; every model answer is checked by code; a quote is kept only
// if shows() finds it (M36's rule). A final IDEA is never changed without a person: a suggestion equal to a final
// IDEA adds its documents there as M36 suggestions (unticked), one equal to a rejected IDEA is dropped. Models,
// own-notes places, excluded places and the most documents of a run are settings. Spend goes through the daily
// limit and the run's ceiling, every call recorded as usage.
//
// Where a run's answers wait (CTO, 2026-12-16): steps 1 and 3 in `jobs` (steps idea-topics, idea-check, estimate_id
// = run, the checked answer in `result` with its validity: instruction, model, text hash, list hash); the list of
// step 2, the answers of step 4 and the phase in `idea_runs` (schema 16), one row per run.
// - Privacy: the topics, quotes and names in those answers are shown to nobody but the run's owner in person, and
//   only through `proposals`. Everywhere jobs, runs and estimates appear (trace, the runs of an item, status,
//   estimates, the audit, logs, errors) a job of these steps shows its id, step, state and counts, never its result;
//   a bus administrator sees no more than that.
// - Another person's run: `suggest` answers only that a run is going (IdeaRunBusy, no numbers); `suggest-status`
//   and `suggest-stop` answer not-found, the same as a wrong id.
// - Names that go out: the joining call sees the names and sentences of the owner's IDEAs (rejected ones too), but
//   an IDEA that has documents and none of them allowed for external models is left out of the call and compared
//   by code only (its names).
// - Step 3 checks each document against the new list and also the owner's final IDEAs and waiting suggestions, so
//   a known IDEA gets its new documents and a second run makes no second suggestion; a pair already decided (an
//   accepted or rejected row, also through a join) is left out.
// - When a run is done, its `list` and `pairs` are emptied (only counts stay for the status). An item purged while
//   a run is not done: its job rows go with it (purge removes every row with its item_id); if its topics already
//   went into the run's list, the list and the run's step-3 answers are dropped and the run is stopped, because the
//   list may carry its words; `suggest` then offers the run again, paying the joining and checking again, never
//   step 1 of the other documents.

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
  how: 'name' | 'vector' | 'model';     // model: added by an IDEAs run (M37) to a final IDEA; shown, unticked like the others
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

  // ---- M37: memex suggests IDEAs (a run); the same op `idea`, a person only, as above ----
  /** Count and estimate, free. Opens the run as an estimate waiting for the go (items held, nothing sent). With a
   *  run already waiting, going, or stopped/capped before its end, answers that run instead: a stopped or capped
   *  run is offered again for what is left (`resumes`), its ceiling = spent + the estimate of what is left. */
  suggest: { args: { action: 'suggest' }; answer: IdeaRunStatus | IdeaRunBusy };
  /** The owner's go for exactly the run counted (`run` from `suggest`); refused when it is not waiting. Only this
   *  starts an IDEAs run: the generic `confirm estimate <n> yes` refuses an IDEAs estimate (it would let a bus
   *  admin start a paid run that is a person's). */
  suggest_go: { args: { action: 'suggest-go'; run: number }; answer: IdeaRunStatus };
  /** the given run, else the active one, else the newest; not-found when there is none */
  suggest_status: { args: { action: 'suggest-status'; run?: number }; answer: IdeaRunStatus };
  /** Held and ready per-document calls are dropped, a call in flight finishes and is kept; the answers paid for
   *  stay, so `suggest` later offers the rest. Nothing is stored as an IDEA before the last step. Stop on a run
   *  that already stopped (or was capped or failed) ends it for good: `suggest` then counts afresh (its valid
   *  answers are still taken over without a call). Only a waiting or going run makes another person's `busy`. */
  suggest_stop: { args: { action: 'suggest-stop'; run: number }; answer: IdeaRunStatus };

  /** The suggested IDEAs waiting for review (all runs), narrow topics first: children under their proposed parent. */
  proposals: { args: { action: 'proposals'; limit?: number; offset?: number }; answer: { proposals: IdeaProposal[]; total: number } };
  /**
   * Decide several suggested IDEAs at once. All of one call or nothing: any refusal changes nothing, and the error
   * names ids only. Refused when an id is not a waiting suggestion of the caller, an item is not one of its
   * documents, a document of an accepted IDEA is in neither list, a name is taken (the holder's id), or the result
   * would break a M36 rule (two levels, a join into a joined IDEA). A document deleted, held or no longer visible
   * since the page was opened is skipped and counted in `skipped` (never accepted), not a refusal; it must still
   * be in one of the lists.
   * - accept: the IDEA becomes final (origin model, decided by the caller); `accept_items` become accepted pairs,
   *   `reject_items` rejected ones (remembered: the run never suggests them again for this IDEA). Optional `name`
   *   (the old one becomes another name), `meaning`, `parent` (a final IDEA, another IDEA accepted in this call, or
   *   null). Without `parent`, the proposed one is kept if it is final or accepted in this call; a proposed parent
   *   that is rejected or not decided in this call refuses the call unless `parent` is given.
   * - join: accepted as above and joined into the final IDEA `into` (M36 join: undo restores it).
   * - reject: the IDEA stays as rejected, with its names; its names (other names too) are not suggested again,
   *   and the joining call sees them as rejected so other wordings are dropped as well. The names do not stay
   *   reserved: the owner may still create an IDEA of that name by hand.
   */
  decide: {
    args: { action: 'decide'; ideas: IdeaDecision[] };
    answer: { accepted: IdeaBrief[]; joined: IdeaBrief[]; rejected: number[]; skipped: number };
  };
}

// ---- M37 types ----

/** `suggest` while another person's run is going: no numbers, no ids. */
export interface IdeaRunBusy { run: null; state: 'busy'; note: string }

/** waiting: counted, the go not given; confirmed: going (see phase); done: suggestions stored; stopped and
 *  capped (the ceiling was reached) can go on; failed: a step could not finish (error says which, ids only);
 *  nothing: no document takes part; too-many: more documents than one joining call takes, nothing opened. */
export type IdeaRunState = 'nothing' | 'too-many' | 'waiting' | 'confirmed' | 'done' | 'stopped' | 'capped' | 'failed';
/** topics: each document, 1 to 3 narrow topics (small model); joining: one call joins them into a list (the
 *  stronger model, it sees the names of the IDEAs that exist, rejected ones too); checking: each document against
 *  the list, 0 to 4 topics with a short quote (small model); pairs: the duplicates pass (code picks the pairs, one
 *  call of the stronger model); storing: all suggestions in one transaction. */
export type IdeaRunPhase = 'topics' | 'joining' | 'checking' | 'pairs' | 'storing';

export interface IdeaRunStatus {
  run: number | null;                     // the estimate id; null for nothing and too-many
  state: IdeaRunState;
  phase: IdeaRunPhase | null;             // while confirmed, and where a stopped, capped or failed run stopped
  items: number;                          // documents that take part
  max_items: number;                      // the most one joining call takes (setting); too-many above it
  not_eligible: Record<string, number>;   // reason → documents left out: external models off, held, untrusted, not content, excluded place
  own_notes: number;                      // of `items`, the owner's own notes (by place, a setting)
  calls: number;                          // the estimate's calls: 2 per document + joining + pairs
  cost_usd: number; cost_label: string;   // the ceiling: "up to x USD"
  spent_usd: number;                      // of this run, all its steps, also before a stop
  resumes?: true;                         // suggest: a stopped or capped run offered for what is left
  documents: { topics: { done: number; open: number; failed: number }; checking: { done: number; open: number; failed: number } };
  suggested?: number;                     // done: IDEAs stored as suggestions
  added_to_final?: number;                // done: documents suggested under final IDEAs (M36 suggestions, how 'model', unticked)
  dropped?: Record<string, number>;       // done: what code removed, by reason (category, too long, rejected name, unknown number, note lists many things, …)
  pairs?: { asked: number; same: number; part: number; different: number; not_answered: number };   // done: the duplicates step, counts only
  error?: string;                         // failed: which step and why, ids only
  join_call?: { input_chars: number; output_chars: number; seconds: number };   // measured, after the joining call
  reason?: string; confirm?: string;      // waiting: the command for the go; too-many: why (reason) nothing was opened
  created_at: string | null; decided_at: string | null; finished_at: string | null;
}

/** One suggested IDEA for review. Its documents are ticked: a model has read each one; the owner unticks the wrong
 *  ones. M36's free matches are not here (they stay unticked in `suggestions`). */
export interface IdeaProposal {
  id: number;                             // an IDEA in state suggested
  name: string;
  other_names: string[];
  meaning: string;                        // the sentence
  parent: { id: number; name: string; state: 'final' | 'suggested' } | null;   // proposed
  documents: { item: number; title: string | null; kind: string; created_at: string; quote: string | null; own_note: boolean }[];
  why: 'sources' | 'own-note';            // two independent documents (copies and items of one parent count once), or an own note
  run: number;
  created_at: string;
}

export interface IdeaDecision {
  id: number;
  verdict: 'accept' | 'join' | 'reject';
  into?: number;                          // join: a final IDEA
  name?: string; meaning?: string; parent?: number | null;   // accept, join
  accept_items?: number[]; reject_items?: number[];          // accept, join: every document of the proposal in one of them
}

/** The feed, search and facets filter: `idea: <id>`, over all dates unless `since` is given; combines with
 *  category, tag and q as tags do. Another owner's id or a wrong one: not-found, the same answer; refused for
 *  anyone not a person. `get` of an item lists its accepted final IDEAs as `ideas: {id, name}[]`, apart from its
 *  tags, for a person only (no field otherwise). Feed and search hits carry `ideas: {id, name}[]` too, read with
 *  one query per page of hits; only for a person, and no field when the item has none.
 *  `status` has `idea_suggestions: number` for a person only (not a bus agent with an admin row); it is not part
 *  of confirm_count. */
export interface IdeaFilter { idea?: number }
