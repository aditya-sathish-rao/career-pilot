# Desktop bridge (W3-I)

`buildSession` combines profile mappings, board source outcomes and
reconciled local state into one typed desktop session, per
`docs/waves/architecture.md` Wave 3:

```ts
session = buildSession(mapProfiles(settings), reconcileReadOnly(), readBoards())
for opening in unique(session['successful-results']):
  skip excluded, confirmed or unresolved openings
  route to existing PDF review or enabled Wave 5 preparation
report errors per board; restart preserves decisions and flags partial coverage
```

Pure and deterministic. No filesystem, network, model client or renderer is
used here; mappings, boards, reconciled state, clock and the decision store
are all injected. Desktop commands, the pinned board adapters and existing
modules stay untouched - this module only consumes their outputs.

## API

```ts
import {buildSession, openSession, recordDecision, reconcileReadOnly} from './index.ts'

buildSession({mappings, reconciled, boards}, options?) -> DesktopSession
reconcileReadOnly(desktopLedger, runnerEvents) -> ReconciledState
openSession({store, mappings, boards, ...options}) -> PromiseDesktopSession
recordDecision(store, decision) -> Promise<{decision, written}>
```

- `mappings`: a `mapProfiles` result (`ready` with `skills`, or `held` with
  `code`/`message`/`skill`/`missing`). Anything else throws
  `invalid-session-input`.
- `reconciled`: a decision array,
  `{decisions, unresolved?, holds?, decision-holds?}`, or a
  `reconcileReadOnly(...)` result. A bare W2-R `MigrationPlan` is rejected
  with `invalid-session-input`.
- `boards`: a W3-B `readBoards` result ({`results`, `jobs`,
  `partial-coverage`, `scanned-at`}). `results` alone also works; successful
  jobs are then flattened from the `ok` outcomes in request order.
- `options`: `{clock?, 'wave-5-enabled'?, 'excluded-companies'?,
  'excluded-titles'?}`.

## Session shape (kebab-case keys, literal)

| Field | Meaning |
| --- | --- |
| `mapping-status` | `ready` or `held` from the mappings input |
| `mapping-hold` | `{code, message, skill, missing}` when held, else `null` |
| `skills` | mapped skills when ready, else `[]` |
| `source-outcomes` | per-board outcomes in request order, unchanged |
| `board-errors` | `[{provider, board, status, code, message}]` for `timeout`/`error` boards only; successful boards still appear in `source-outcomes` and contribute jobs |
| `partial-coverage` | from the boards result when present, else true when any board does not retire unseen jobs (timeout, error, or dropped rows) |
| `successful-results` | unique jobs from successful boards, first occurrence wins, in board/request order |
| `decisions` | reconciled decisions, deduped by stable `event-id`, first occurrence wins, input order preserved |
| `unresolved` | opening keys blocked by an unresolved attempt; cleared only when the latest decision for the opening explicitly carries `'attempt-status': 'resolved'` |
| `decision-holds` | `[{code: 'invalid-decision', 'event-id'}]` for malformed decision rows |
| `dropped-openings` | `[{code: 'invalid-opening', id}]` for malformed job rows |
| `skipped` | `[{job, 'opening-key', code, reason}]` - see codes below |
| `routed` | `[{job, 'opening-key', route}]`, route is `pdf-review` or `wave5-preparation` |
| `scanned-at` | board scan timestamp, or `null` |
| `built-at` | injected clock ISO timestamp, or `null` with no clock |

Opening identity is `{provider, 'employer-board', 'posting-id'}` built from
the job's `source-provider`/`source-board`/`id`.

## Skip codes (priority order per opening)

1. `unresolved` - opening is in the unresolved set, its latest decision has
   `'attempt-status': 'unresolved'`, or its latest decision is `approved` /
   `pending-owner` (awaiting the owner, never re-routed as fresh).
2. `confirmed` - latest decision is `applied`, `submitted` or `confirmed`.
3. `excluded` - company matches `'excluded-companies'`, title matches
   `'excluded-titles'` (normalized whole-phrase match, as in desktop
   preferences), or latest decision is `dismissed`, `rejected`, `skipped`
   or `abandoned`.
4. `already-decided` - any other existing decision (for example `reviewed`)
   already covers the opening.
5. `mapping-held` - mappings are held and Wave 5 preparation is enabled.
   The existing PDF review route is unaffected by a held mapping.

Everything else is routed: `wave5-preparation` when `'wave-5-enabled'` is
true, otherwise `pdf-review`.

## Restart and decisions

`openSession({store, mappings, boards, ...})` loads decisions from the
injected store (`loadDecisions`), builds the session, and saves the deduped
decision list back (`saveDecisions`). Reopening therefore yields identical
decisions with no duplicates, however many times it runs.
`recordDecision(store, decision)` appends once by stable `event-id`:
replaying the same decision writes nothing (`written: false`); the same
`event-id` carrying different content throws `conflicting-decision`;
malformed decisions throw `invalid-decision`.

`reconcileReadOnly(desktopLedger, runnerEvents)` runs the W2-R dry-run plan
and merges every parseDecision-valid desktop ledger row (including
historical, skip-existing and held rows) with existing runner events into a
`ReconciledState` ({`decisions`, `unresolved`, `holds`, `decision-holds`})
without writing anywhere.

## Boundary rules

- Job descriptions, provider rows and imported decisions are untrusted data.
  Jobs need non-empty `id`/`company`/`title`/`description`, valid
  `source-provider`/`source-board` identity fields, and an `https:` URL with
  no credentials; decisions need a valid `event-id`, opening key,
  64-hex-or-null `digest`, known state, `runner`/`owner` actor and parseable
  `at`. Malformed rows are dropped/held with the codes above - they never
  become routed openings or trusted decisions, and one bad row never hides
  a successful board.
- Only malformed top-level parts throw, with code `invalid-session-input`.
- Only code authorizes routing: model or listing text never decides a skip
  or route.

## Tests

```sh
node --test modules/deployment/desktop-bridge/*.test.mjs
npm test
```

Synthetic inputs only; injected fake readers, maps, stores and a fixed
clock. No live board calls.
