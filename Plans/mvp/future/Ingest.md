# memex FUTURE: Ingest

MVP page: [../Ingest.md](../Ingest.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**ingest-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the one intake path. Channels themselves are [Connectors.md](Connectors.md).

## Trust

- <a id="ingest-1"></a>**ingest-1** Mail sender trust, a record: №Q10 and №Q11 are answered by parf, and checking senders is not memex's job. №Q11 (require DKIM / SPF?) is answered no ([№D48](../DECISIONS.md#D48)): "mail server is RESPONSIBLE for spam & SPF - not us". №Q10 (which senders are trusted?) is answered by [№D49](../DECISIONS.md#D49): "all incoming sources are responsible. not us, we are end guys"; memex keeps no sender list, and the accept-from filter (`*@domain` patterns and exact addresses) runs in the Agent Bus mail agent. Kept as the options not taken: №Q11 "yes, read the server's `Authentication-Results` header; no pass → `skipped`" 🌟 (agent's suggestion), with its reason "A forged From would otherwise pass the allowlist"; №Q10's background "`<mailbox>` is a public address and From is unverified" and its suggestion "An allowlist per source in Configuration. Email: `<owner address>` to start; add addresses as needed. Slack / Telegram: parf's own user id only." Older task A.3 had the same "allowlist and authentication check". Source: agent-setup.md №Q11, agent-setup.md №Q10, the older plan's TODO.md A.3.

## Duplicates and attachments at intake

- <a id="ingest-2"></a>**ingest-2** Duplicates at intake, a record. The older shared pipeline: "Dedupe on the source key (channel + source + `source_uk`), then on a content hash". Both checks are in the MVP: the source key, and exact copies by the XXH3-64 content hash of the source data together with its size ([№D40](../DECISIONS.md#D40), [../Ingest.md](../Ingest.md) step 5). Near copies are left to the dedup enricher (text fingerprints, [../Enrichment.md](../Enrichment.md)); merging them is [Enrichment.md#enrich-4](Enrichment.md#enrich-4). Nothing of this item is left open. Source: the older plan's README.md ingest system.
- <a id="ingest-3"></a>**ingest-3** Extracting attachments into items of their own; for Obsidian, "embedded files and images → attachments" (№Q76 residue, [Connectors.md#conn-8](Connectors.md#conn-8)). Storage side: [Storage.md#storage-8](Storage.md#storage-8). Source: [../Ingest.md](../Ingest.md#not-in-mvp).

## Held-back items

- <a id="ingest-5"></a>**ingest-5** A review screen for held-back items beyond a plain list. In the MVP an item with a real secret-scan hit is held back for the admin and listed under "To confirm" ([../Web.md](../Web.md)), who releases or purges it. Source: [../Ingest.md](../Ingest.md#not-in-mvp) (no older source; an MVP-page item).

## Hand-off after intake

- <a id="ingest-4"></a>**ingest-4** The older last step of intake: "Hand-off: the item waits in state `new` until the wiki side ingests it and records the page", and the trust check that decided "whether the item may become wiki content". Not in the MVP ([№H7](../DECISIONS.md#H7)); the wiki hand-off is [Research.md#research-1](Research.md#research-1). Source: the older plan's README.md ingest system.
