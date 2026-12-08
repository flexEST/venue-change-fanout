# Venue Change Fanout

Audit whether the right people received the **current** venue and start time after an event moves. This offline CLI compares a revision, a channel-by-audience policy, message metadata, and exported receipts. It keeps delivery separate from an explicit acknowledgement so an email send log cannot masquerade as a volunteer sign-off.

## Run the synthetic example

Requires Node.js 20 or later. No packages to install, credentials to provide, or network calls.

```sh
node fanout.mjs examples/revised-workshop.json
npm test
```

In the example, the attendee email has an on-time delivery receipt, volunteers have a delivery receipt but are overdue for acknowledgement, facilities acknowledged late, and the event-page entry still names the old room despite claiming the new revision ID. The event-page delivery rule is pending because its deadline has not arrived; the stale publication is reported independently.

## Prepare a snapshot

| Field | Meaning |
|---|---|
| `asOf` | Evaluate evidence through this instant, inclusive. |
| `revision` | Current `id`, canonical `venue`, `startsAt` and `issuedAt`. |
| `rules[]` | Unique `audience` + `channel` pair, `deadline`, and explicit `required` stage: `delivered` or `acknowledged`. |
| `messages[]` | Unique `id`, `audience`, `channel`, `plannedAt`, and copied `revisionId`, `venue`, `startsAt`. |
| `receipts[]` | Stable `id`, `messageId`, `at`, and stage: `queued`, `sent`, `delivered`, `acknowledged`, or `failed`. |

All times use second-resolution UTC (for example `2026-05-14T10:30:00Z`); convert venue-local times before exporting. Deadlines must be between revision issuance and event start. Keys and venue names are exact and case-sensitive. Use stable team or audience aliases, not people's names, phone numbers, or addresses.

Only current-revision messages with the correct venue and start time can satisfy a rule. A rule requires its exact receipt type: ack and delivery are separate evidence, and neither is inferred. Attempts sharing a rule compete on the earliest qualifying timestamp. Exact receipt replays are counted, conflicting reuse of an ID is rejected, and future records do not count as observed evidence. Historical sends before the revision was issued are not flagged unless their stale content is transmitted or receives a delivery/acknowledgement at or after the change. Unplanned current channels are flagged separately.

The JSON report lists every rule as `met`, `late`, `overdue`, or `pending`, with the message and receipt that support a recorded status. Exit **0** means no drift, unplanned channels, late or overdue rules; review any pending rules before declaring completion. Exit **1** indicates actionable findings, **2** invalid input or I/O error.

## Boundaries

This audits only evidence exported for the stated snapshot. It does not send messages, authenticate receipts, read message bodies, infer language coverage, or verify that every individual in an audience was contacted. If per-person coverage matters, export one explicit (pseudonymous) rule per person and channel. Receipts are historical facts in the snapshot, not a reversible delivery state machine; for a retraction or correction, export it as a new revision. Always review the original sources before acting on findings.

MIT licensed.
