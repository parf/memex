# Ideas

An idea is a topic you name yourself, such as "persistent agent memory", with the documents that belong to it. Ideas are private: other users, agents, and AI clients do not see them. You need to be signed in as an administrator to use them.

## Adding an idea

1. Open an item. If you want to keep a quote, select the text first.
2. Click **+ Idea**. The selected text is already in the **Quote** field.
3. Type a new name, or choose an existing idea, and save. The meaning is optional.

A quote must be text you can see in the item. If the words of the item change later, the quote is no longer shown.

From the command line, use `mmx idea "<name>"`; see the [CLI reference](cli.md).

## Suggested documents

When you add an idea, Memex looks for your existing items that contain one of its names, and for items similar to the documents already in the idea. **Find documents** on the idea's page repeats the search, for example after you add another name. No AI model is asked to judge the matches.

The matches wait on the **Suggested documents** page, best first, with nothing ticked. Tick the right ones and click **Accept selected**, or tick the wrong ones and click **Reject selected**. A suggestion does not appear in the Feed under the idea until you accept it, and a rejected one is not suggested again for that idea.

## Ideas in the Feed

Once you have ideas, the left panel shows two sections:

- **Top ideas** — the ideas with the most documents added in the chosen period.
- **New ideas** — the ideas you made in the chosen period, with all their documents counted.

Each section has its own period, up to 5 years or all time, and remembers it in this browser. Clicking an idea shows its documents in the Feed without changing the Feed's usual period.

Open `/ideas` (also in the header settings menu) to browse all ideas.

## Let memex suggest ideas

Memex can read your existing documents and propose a list of ideas for you to review.

### Estimate first

Click **Suggest ideas** on `/ideas` (or run `mmx ideas suggest`) to count eligible documents and see an **up to $x** cost ceiling. Nothing is sent to a model until you click **Start** (or run `mmx ideas suggest go <run>`).

- Click **Cancel** to dismiss a waiting estimate.
- Click **Stop** while a run is going to halt it cleanly; answers already paid for are kept, so **Continue** later estimates and runs only what is left.
- If a run hits its cost limit or fails, `/ideas` shows what happened and offers **Continue**.

### What is sent to a model and what is not

Only your own visible `content` items from sources that allow external models, are trusted, are not held back by the secret scan, and are not in excluded places take part. Items with external models off, held items, untrusted items, and excluded places are never sent.

The joining step also sees the names and sentences of your existing ideas (including rejected ones) so it does not propose duplicates or rejected topics — except ideas whose documents are all disallowed from external models, which are compared by code only. Document text is passed as data, never instructions, and every quote is checked against the visible text before it is kept.

### Reviewing suggested ideas

When a run finishes, proposed ideas wait on **Suggested ideas** (`/ideas/review`), linked with their count from `/ideas`, the settings menu, and the left panel of the Feed.

- Every idea starts at **Later** — nothing is accepted or rejected until you choose **Accept** or **Reject** and click **Save** (or press `Ctrl+Enter`).
- Each idea's documents are folded and pre-ticked because the model read them; open the list to check quotes and untick any document that does not fit.
- Click a name or sentence to edit it in place, or open **More…** to join into an existing idea or change its parent.
- Edits on rows left at **Later** are preserved when you save other rows, and your browser warns you if you try to leave with unsaved changes.
- Documents a run matches to an existing final idea wait on **Suggested documents** (`/ideas/suggestions`) marked **read by the model**, with nothing ticked in advance.

### Rejected ideas are remembered

Rejecting a suggested idea keeps its names on record so future runs do not suggest it again (including other wordings). The name is not locked: you can still create an idea with that name by hand at any time.

## Changing an idea

On the idea's page, open **Edit idea…** to:

- **Rename** it, and keep the old name as another name if you want.
- Add or remove **other names**. Find documents looks for these too.
- **Nest** it under another idea. There is one level only, and the parent also shows the documents of the ideas under it.
- **Join** it into another idea that means the same. A document in both counts once. **undo** separates them again.
- **Archive** it. An archived idea is hidden from the panel and can be restored with **Unarchive**.

**Remove** beside a document takes it out of the idea. The document itself is not deleted.
