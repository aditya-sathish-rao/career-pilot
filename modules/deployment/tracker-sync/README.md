# tracker-sync (W3-T)

Guarded tracker updates keyed by a confirmed owner receipt. This module is the
`syncReceipt` step in the Wave 3 pseudocode: on `ownerConfirmedReceipt`, sync
only if the tracker row still matches the expected revision.

## API

```ts
import { createTrackerSync, syncReceipt } from './index.ts'

const syncer = createTrackerSync({
  root,                 // absolute private dir; journal is tracker-sync.json inside it
  clock,                // optional: () => Date | string | number (default: now)
  readRow,              // injected provider reader: (rowId) => Promise<TrackerRow | null>
  writeRow,             // optional injected provider writer; omit for prepared-only mode
  renderUpdate,         // optional renderer: (draft) => string (default: canonical JSON)
})

const result = await syncer.syncReceipt({
  'receipt-id': 'receipt-1',
  'row-id': 'row-1',
  'job-id': 'job-1',
  'expected-revision': 3,
  'owner-confirmed': true,
  'confirmed-at': '2026-01-01T00:00:00.000Z', // optional; clock supplies it otherwise
})
```

`syncReceipt(deps, input)` is a standalone convenience that builds a syncer
and syncs one receipt. Calls for the same resolved `root` are serialized
in-process across all `createTrackerSync` instances and standalone
`syncReceipt` calls, so concurrent replays and concurrent receipts on one
root share one journal without losing entries. This guarantee is per process;
the root is assumed to have a single writer process at a time.

## Behavior

- Input and provider rows are untrusted: malformed shapes, ids, revisions or
  timestamps throw `TrackerSyncError` (`invalid-input`, `invalid-tracker-row`)
  and write nothing.
- `owner-confirmed` is not literal `true` -> held `missing-confirmed-receipt`,
  no read-dependent write.
- Row missing -> held `tracker-row-missing`. Row id differs from the receipt
  row id -> held `receipt-row-mismatch`.
- Row revision differs from `expected-revision` (concurrent row edit) ->
  held `tracker-row-revision-mismatch` with `actual-revision`, no write and
  no journal entry, so a caller that re-reads the row can retry.
- Exact match -> one update `{row-id, receipt-id, job-id, expected-revision,
  status: 'applied', confirmed-at, synced-at, rendered}` is handed to
  `writeRow` (outcome `synced`, `written-revision` from the writer) or, with
  no writer injected, recorded as `prepared` (`written-revision: null`).
- Replay: the journal (`tracker-sync.json` under `root`, written atomically
  via temp file + rename) records the first outcome per receipt-id. A repeat
  call with the same row/job/expected-revision returns that outcome with
  `replayed: true` and writes nothing - in-process, concurrently, and after
  restart on the same root. Same receipt-id with a different key -> held
  `receipt-conflict`. A row that already carries the receipt-id is also a
  replay (crash between tracker write and journal write).
- Renderer or writer failure throws `TrackerSyncError`
  (`tracker-render-failed` / `tracker-write-failed`) before any journal entry,
  so the call can be retried.

Stable held codes: `missing-confirmed-receipt`, `receipt-row-mismatch`,
`tracker-row-missing`, `tracker-row-revision-mismatch`, `receipt-conflict`.
Synthetic tests only: `node --test modules/deployment/tracker-sync/*.test.mjs`.
No network, credentials or real tracker data are used here; wiring the real
provider reader/writer/renderer is the desktop composition layer's job
(shared change, owned outside this directory).
