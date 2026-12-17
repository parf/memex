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

Open `/ideas` to browse all ideas.

## Changing an idea

On the idea's page, open **Edit idea…** to:

- **Rename** it, and keep the old name as another name if you want.
- Add or remove **other names**. Find documents looks for these too.
- **Nest** it under another idea. There is one level only, and the parent also shows the documents of the ideas under it.
- **Join** it into another idea that means the same. A document in both counts once. **undo** separates them again.
- **Archive** it. An archived idea is hidden from the panel and can be restored with **Unarchive**.

**Remove** beside a document takes it out of the idea. The document itself is not deleted.
