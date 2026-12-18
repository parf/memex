# Web

The memex web screens at `http://localhost:7377` (or the configured `web_url`).
Sign in with an admin token; sessions are cookie-based.

## WebMCP Tools

When the setting `webmcp` is on (default), memex-web registers its actions as
[WebMCP](https://nicolo-ribaudo.github.io/tc39-proposal-webmcp/) tools so an
in-browser AI agent can search, save and research items through the page session.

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

Paid tools never spend without confirmation. The first call returns an estimate
(or a confirm-required state for research) and a single-use confirm token. The
agent calls the tool again with the token to proceed. The token is session-bound
and expires after 5 minutes.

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
