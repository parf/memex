# Categories

Memex organizes items using a short list of predefined categories (editable as YAML by admins on **Settings → Categories**, `/config/categories`).

## Categories with weights

An item can belong to more than one category:

- Each model-assigned category carries a **weight** (confidence share). Categories below **30%** are not kept.
- On cards and item pages, each category chip shows a small fill ball representing its weight, and hovering shows the exact confidence percentage.
- **A person's pick** is pinned first at **100%** (a solid full ball, tooltip `"chosen by a person"`). Model runs never overwrite a category chosen by a person.
- Items with no category reaching 30% appear under **Uncategorized**.

## Re-categorize and the cost rule ("up to $x")

From **Settings → Categories** (or via the CLI), an admin can re-categorize:

- **Uncategorized** items
- **Low confidence** items
- **All items**

Before spending money, Memex estimates the run's cost from recent actual call costs plus a 20% safety margin and displays it as a ceiling: **`up to $x`** (minimum ceiling **$0.01**).

- Runs estimated up to the one-click limit (**$1 by default**) and within today's remaining daily budget start immediately.
- Larger runs — or runs that exceed today's remaining budget — wait in **To confirm** (`/confirm`) until you approve them.
- Every run enforces its confirmed estimate as a hard spend ceiling; you can also stop an active run at any time from the progress card.
- Items from sources with external models disabled, items with a person's pick, archived items, held items, and research reports (which inherit from their request) are automatically excluded.

## Suggesting new categories

On **Settings → Categories**, click **Suggest categories** to have a model inspect summarized uncategorized or low-confidence items and propose new categories, renames, or merges. Review the proposals at `/config/categories/suggest`, accept or reject each one, and apply the accepted changes to your category list.

## Reviewing N filtered items

You can also re-categorize or suggest categories over a specific slice of the Feed — the first **N** matching items under any feed query — from the CLI:

```sh
memex categories recategorize --filter 'source=mail&since=1m' --limit 50
memex categories suggest go --filter 'category=__uncategorized__' --limit 100
```

Only eligible items in that slice are sent (the rest are counted and skipped), person picks are never changed, and the same `"up to $x"` cost ceiling applies.
