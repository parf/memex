# Core

Subsystem 1 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The shared model everything else speaks: what an item is, which kinds exist, how items are identified, the installation's settings, and the events other subsystems react to. It does no input or output of its own.

## MVP slice

- One item model for every connector: common fields that mean the same thing everywhere, plus one flexible field for what only one connector has.
- Item kinds: mail, message, file, page, note, report. A research request is not a kind: it is an item with a research run attached.
- Every item carries its source, its source key, its owner and visibility, its trust, the surface it was added from (for adds), and, as plain data, who could see it upstream ([№H57](DECISIONS.md#H57)).
- Every derived result carries what made it: model, instruction version, input hash ([№H50](DECISIONS.md#H50)).
- A small set of events: item stored, item changed, item archived, route decided, enricher result ready, research run finished. They are carried as jobs, written together with the change they announce ([№H28](DECISIONS.md#H28)).
- Two size caps ([№H36](DECISIONS.md#H36)): the largest original that is stored, and the largest text sent to a model.
- One settings model for the installation, read once at start.

## Already have

- memex's original design (AI-K-DB, wiki page `ai-k-db`) as the source of the common fields (№Q20).
- parf's approval of the split of responsibilities ([№D23](DECISIONS.md#D23)). Nothing built.

## Data

- **Needs:** nothing from outside; it is definitions.
- **Defines:** the meaning of every item field and every event; the list of item kinds; the installation settings model.
- **Settings:** data directory; the bus names of the agents memex talks to (the model agent, the fetch agent, the connector agents); the two size caps. Every other setting is defined by its own subsystem ([Data.md](Data.md#settings-one-owner-each)).
- **Secret names:** none.

## Interfaces

Used by every other subsystem as a library. Nothing outside memex talks to it.

## Depends on

Nothing.

## Not in MVP

Kept for later in [future/Core.md](future/Core.md).

- Item kinds for trackers, database rows, feed entries and code.
- Change history of an item's fields (who changed what, when).
- Collections and saved searches as first-class objects.
