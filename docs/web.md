# Web

The memex web screens at `http://localhost:7377` (or the configured `web_url`).
Sign in with an admin token; sessions are cookie-based.

## WebMCP Tools

When the setting `webmcp` is on (default), memex-web registers its actions as
WebMCP tools so an in-browser AI agent can search, save and research items
through the page session.

### Tools

| Tool | What it does | Paid |
|------|-------------|------|
| `search` | Find items by keyword or meaning | No |
| `show_item` | Get the full details of an item by ID | No |
| `save_note` | Save a text note (no research triggered) | No |
| `save_link` | Save a URL (no research triggered) | No |
| `ask` | Answer a question from saved items | Yes |
| `research` | Start research on an item | Yes |
| `rewrite` | Rewrite an item into clean readable text | Yes |

### Paid tools

Paid tools (`ask`, `research`, `rewrite`) never spend without a human click in
the memex page:

1. The first tool call returns an estimate and `state: "confirm-in-page"` with
   a `pending` ID (and no redeemable confirm token).
2. A quiet confirmation bar appears in any open memex tab for that session
   showing the tool, target item or question, and estimate, with **Confirm**
   and **Cancel** buttons. Confirming POSTs to `/webmcp/confirm` with a
   CSRF-protected, session-bound, single-use token that expires after 5 minutes.
3. The agent checks the outcome by calling the same tool again with
   `{ pending }`: it receives `"waiting"`, `"confirmed"` (with the result),
   `"cancelled"`, or `"expired"`. Calling a tool with a `pending` ID never
   confirms the action.

### Annotations

- **readOnlyHint**: `search`, `show_item` (read-only operations)
- **consequentialHint**: all tools that change state or spend budget
- **untrustedContentHint**: tools that return user-generated or fetched content

### Origin trial

WebMCP requires a secure context. The page registers tools when
`document.modelContext.registerTool` or `window.toolManager.registerTool` is
available.

**Production**: register your domain at the
[Chrome Origin Trials console](https://developer.chrome.com/origintrials/) and
set the `webmcp_trial_token` setting to the token you receive. The token is
served as a `<meta http-equiv="origin-trial">` tag. Never commit a token to the
repository.

**localhost**: `http://localhost` is a secure context. Either:
1. Register `http://localhost:7377` as a separate origin in the Chrome Origin
   Trials console and set `webmcp_trial_token` to that token, or
2. Enable the feature flag in `chrome://flags` (the flag name depends on the
   Chrome version).

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `webmcp` | `on` | Enable WebMCP tool registration |
| `webmcp_trial_token` | *(empty)* | Origin trial token for the deployment's domain |
