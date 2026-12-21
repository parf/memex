# UI/UX Principles

Mandatory for every new or changed element of memex's interfaces: the web UI, chat replies, CLI
output meant for people, and pages served to agents. Apply them when designing, building and
reviewing. They follow the mdhouse UI/UX principles (owner decision, 2026-12-18), adapted to memex.

**Every new UI element must earn its place.**

## What stays visible

1. **Content first.** The document, search result or task gets the space. Controls stay compact and
   readable.
2. **Reuse first.** Start from the closest existing component and reuse its behavior, labels,
   spacing, colors and shortcuts. In memex the reference patterns are:
   - toggle buttons: Upvote, Downvote, Star (see [Toggle buttons](#toggle-buttons));
   - item toolbar action: the **+ Idea** control (`src/web/ideas.ts`, `addIdeaControl`): a small
     `btn-outline-secondary btn-sm memex-icon-btn` with an icon and one short word, opening a
     `<details>` popover (`mmx-more-dropdown`) with its form; Escape or an outside click closes it;
   - row and card actions: the feed card head (`mmx-card-head-acts`);
   - the item menu: the **⋯** more menu.

   Explain the gap in the task or review before introducing a new pattern.
3. **Keep it clean.** Keep an element only if it helps the user understand the current state, take
   the next action or avoid a mistake. No empty boxes: an empty history, list or counter is hidden
   or replaced by one muted hint line.
4. **Say it once.** Omit repeated titles, obvious destinations and empty counters. Show a count
   only when it is positive.
5. **Reveal details on demand.** One short word on a button; the details go in its tooltip,
   explanations behind ⓘ, rare options under More (⋯). Errors, required input and consequences stay
   visible at the point of action.
6. **Reveal extra actions in context.** Row actions show on hover and keyboard focus and stay
   reachable while focus moves into them. On touch they are visible or in a visible menu.

## What each signal means

7. **Consistent colors.** Use the shared theme colors by meaning. Pair color with a glyph, label
   or position. Keep the meaning and readable contrast in light and dark themes.
8. **Consistent glyphs.** One glyph, one meaning, everywhere; memex uses the mdhouse
   [glyph dictionary](https://github.com/parf/mdhouse/blob/main/agents/skills/glyphs.md) (severity 🔴 🟠 ⚪ 🔵;
   open ❓ ⁉️ ⏳; status ✅ 🚫 ⏸️ 📌 🎫 ⛔ ❌ ⚠️; green always means OK). Icon-only controls get an accessible
   name and a tooltip on hover and focus. A bare icon whose meaning could be misread (a bin next to
   a document reads as "delete the document") gets a word instead.
9. **Visual hierarchy.** The strongest signal goes to urgent problems; settled items are dimmed.
   Every item waiting for the user's action gets one colored left edge; mark a whole question or
   confirmation once, independent tasks each. An explicit severity keeps its color, otherwise amber
   until the user acts.

   | Item | Left edge |
   | --- | --- |
   | 🔴 Critical, open; errors | Red |
   | 🟠 Important | Orange |
   | User action needed, no severity (To confirm, Unclear, a proposal) | Amber |
   | ⚪ Minor | Light grey |
   | ✅ Verified fix | Light green |
   | 🔵 Information only, safe to skip | Blue |

   🟢 means OK and gets no edge; an optional action alone gets no edge. Chat bubbles and the
   AI popover stay plain (no edge). Open questions and disagreements show as amber
   `?` and `!?`. Waiting for AI (research, enrich, a chat turn) is grey. Errors are bright red with
   an alert triangle ⚠ and a recovery action.
10. **Clear authorship.** In conversations the user's messages sit on the right on a light blue
    background with a person icon; memex's and agents' replies on the left on a light purple
    background with a robot icon. System notices stay neutral. The robot marks only AI replies or
    actions the AI took by itself, never the user's own buttons. No redundant "You"/"AI" labels;
    author names stay accessible.

## How actions work

11. **One primary action per form.** The default is obvious. Clicking it and its shortcut do the
    same on the same selection.
12. **Keyboard first.** Frequent actions get shortcuts (see [shortcuts.md](shortcuts.md)); the main
    shortcut shows on the button, variants in its tooltip (Ctrl+Enter sends). Focus stays visible
    and tab order predictable.
13. **Short pointer travel.** Related actions sit near their input: the primary first on the left,
    Cancel/Esc at the far right.
14. **Stable layout.** Hover, focus, loading and live updates keep the reading position, caret and
    click targets. Reserve space before revealing controls; nothing overlaps content (a vote button
    never covers a title).
15. **Safe interaction.** Prevent double submits. Keep drafts and selections on failure; offer
    retry. Confirm irreversible actions with the target and consequence in plain words. Single-item
    AI actions run on the click without a cost screen; only mass work shows a count and cost and
    asks.
16. **Responsive by design.** Long labels and action rows wrap. Touch targets stay easy to tap (at least 44 px).
    The main action stays reachable at phone width. A single global media query in `memex.css` enforces
    44 px min-block-size on all interactive controls at ≤ 575 px or coarse pointer; per-screen overrides are unnecessary.
    Inline links in running text (sentences, paragraphs, alerts) are exempt per WCAG 2.5.8 and keep
    their native `display: inline`. For a standalone link that needs 44 px outside the structural
    selectors already covered (`.card-sm`, `.footer`, `.mmx-card-meta`, `.table td`), add
    `class="mmx-tap-link"` to the `<a>`.

## Toggle buttons

Binary state controls (Upvote, Downvote, Star) share the `mmx-toggle` class and follow
one pattern:

| State | Style |
| --- | --- |
| Off | `btn-outline-secondary`, grey outline icon |
| On: Upvote | Light green background, filled green icon (`mmx-toggle-up`) |
| On: Downvote | Dark grey background, filled icon (`mmx-toggle-down`) |
| On: Star | Light gold background, filled gold icon (`mmx-toggle-star`) |

Each button carries `aria-pressed`, a one-word tooltip ("Upvote (+)", "Downvote: hide
from search (-)", "Star (s)") and an accessible label with the count. Voted/starred
buttons on feed cards use `mmx-act-pressed` to stay always visible; idle unvoted buttons
use `mmx-vote-idle` for opacity-on-hover.

The item page shows Upvote, Downvote and Star as toggles; "Mark unread" is a plain
action (the item is already read on open).

## Shared component helpers

Helpers in `src/web/ui.ts` for recurring UI patterns. Each returns an HTML
fragment. Use them instead of hand-writing the same markup.

### `tip(text, pos?)`

Appends the tooltip class, `data-tip` and `aria-label` to an open `class`
attribute. Use only when `data-tip` and `aria-label` carry the same value.

```ts
`<button class="btn${tip('Save')}">…</button>`
// → <button class="btn mmx-tip" data-tip="Save" aria-label="Save">…</button>
```

`pos` can be `'below'` or `'right'` for `mmx-tip-below` / `mmx-tip-right`.

### `edge(kind)`

Returns ` mmx-edge-{kind}` (with leading space) for left-edge accent markers.

```ts
`<div class="card${edge('amber')}">…</div>`
// → <div class="card mmx-edge-amber">…</div>
```

`kind` is `'red'` (error/danger), `'amber'` (warning/suggestion) or `'grey'`
(muted/in-progress).

### `errorLine(text)`

Error banner: ⚠ icon + red left edge + escaped text in an `alert-danger` box.

```ts
errorLine('Enter a link, topic, or note.')
```

`text` is escaped internally. For banners with extra classes (e.g. `mb-3`) or
field-level errors, build the HTML directly using `edge('red')`.

### `emptyHint(msg, actions?)`

Muted centered empty-state card. `actions` is optional pre-built button HTML.

```ts
emptyHint('No items match your filters.')
emptyHint('Nothing here yet.', '<a class="btn btn-primary btn-sm" href="/add">Add</a>')
```

### `morePopover(summary, body, opts?)`

Details-based popover (⋯ menu, dropdown). `summary` is everything after
`<summary ` up to `</summary>`. `body` is the dropdown content.

```ts
morePopover(
  `class="btn btn-sm btn-icon btn-ghost-secondary">${icon('dots-vertical')}`,
  '<a class="dropdown-item">Edit</a><a class="dropdown-item text-danger">Delete</a>'
)
```

Options: `cls` (class after `mmx-more-menu`, default `'d-inline-block'`),
`attrs` (extra attributes on `<details>`), `menuCls` (class after
`dropdown-menu`, default `'dropdown-menu-end'`).

## Before approval (build and review checklist)

- Name the reused pattern, or explain why it falls short.
- Try the main and secondary actions with keyboard, pointer and touch.
- Check desktop and phone layouts, light and dark themes, with long content.
- Check the empty, loading, error and success states that apply; recovery keeps the draft.
- A review that finds a rule broken reports it as a finding with the rule's number.
