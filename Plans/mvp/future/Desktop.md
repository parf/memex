# memex FUTURE: Desktop

MVP page: [../Desktop.md](../Desktop.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**desktop-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the small clients. Decided by parf: the desktop app is "simple popup app - instant lookup / ingest command (not a big app)" ([№D29](../DECISIONS.md#D29)). The MVP builds only the capture command.

## parf's notes

- <a id="desktop-1"></a>**desktop-1** parf's notes on clients, verbatim: "Phone App - ~= web app"; "simple Real App - fast lookups, feed url/data to ingest (to be added on some keyboard shortcuts)"; "simple Browser App - ingest/lookup buttons". Read then as "Four clients: web app (also the phone app), a small desktop app, a browser extension, the CLI" (older task F.5). Source: functionality.md parf's notes, functionality.md what follows, the older plan's TODO.md F.5.

## Desktop popup

- <a id="desktop-2"></a>**desktop-2** ❓ №Q59 How is the desktop popup built? Options: a CLI command (`memex quick`) bound to a system shortcut that opens a small frameless window of the local web UI 🌟; a tiny tray app (Tauri) that owns the global shortcut and shows the popup ⭐; launcher integration instead of an own window (Hyprland / Omarchy launcher, Raycast, Alfred). Options of №Q55 not taken: a tiny desktop shell around the web UI with global shortcuts (Tauri or Electron); a native app per platform. Source: functionality.md №Q59, functionality.md №Q55, [../Desktop.md](../Desktop.md#not-in-mvp).

## Browser extension

- <a id="desktop-3"></a>**desktop-3** ❓ №Q56 Browser extension: which browsers and what exactly? Suggestion: "Chromium and Firefox from one WebExtension: "save this page" (URL + selected text + page text), "look up" (search the knowledge base for the selection or the current site), and a badge when the current page is already stored." Source: functionality.md №Q56.

## Phone

- <a id="desktop-4"></a>**desktop-4** ❓ №Q57 Phone: installable web app (PWA) is enough? Suggestion: "Yes: the web UI made responsive and installable, with a share target so "Share → memex" ingests a link or text. No native app." Source: functionality.md №Q57.

## Capture

- <a id="desktop-5"></a>**desktop-5** ❓ №Q36 Capture from the browser and phone? Choices: quick-add box in the web UI 🌟 (in the MVP); bookmarklet; phone share target (PWA); just mail it to `<mailbox>` / send it to the Telegram chat 🌟. Older task D.5: "Capture: quick-add box, bookmarklet or share target". Source: components.md №Q36, the older plan's TODO.md D.5.

## Front ends of the original design

- <a id="desktop-6"></a>**desktop-6** The original front-end list: "web; api; cli (REPL); cli-tools; messengers: telegram, whatsup, slack, ...; Browser extension; Mobile APP; Linux APP - wofi/rofi alike search interfaces, insta submit". Source: ai-k-db.md task notes, wiki idea page ai-k-db related projects.
