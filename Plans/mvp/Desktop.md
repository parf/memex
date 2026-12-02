# Desktop

Subsystem 14 of [the MVP plan](README.md); called Apps before [№D34](DECISIONS.md#D34). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Small helpers outside the browser tab: a desktop popup for instant lookup and add ([№D29](DECISIONS.md#D29), "not a big app"; the popup itself is deferred, [№H23](DECISIONS.md#H23)), and a browser extension with add and lookup buttons. They do nothing but call the API.

## MVP slice

- **Desktop capture**: one command, meant to be bound to a keyboard shortcut, that adds a link or the clipboard text to memex, with an option "research this". It is the add half of the popup, without a window.
- Nothing else is built. The API operations the popup and the extension will need (add, search, "is this page already stored") exist from the MVP on.

## Already have

- Nothing built.

## Data

- **Needs:** the local endpoint and a token.
- **Defines:** nothing stored.
- **Settings:** none beyond the CLI's.
- **Secret names:** an add-only token of its own, not the admin token. Its "research this" starts a run only if the admin gave this token that right; otherwise it leaves a research suggestion ([Access.md](Access.md)).

## Interfaces

Outside: a command for a system shortcut. Inside: [Api.md](Api.md) only.

## Depends on

[Cli.md](Cli.md), [Api.md](Api.md).

## Not in MVP

Kept for later in [future/Desktop.md](future/Desktop.md).

- The popup window with lookup (№Q59).
- The browser extension (№Q56).
- The phone app as an installable web app (№Q57).
