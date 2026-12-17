# operations/metrics (W7-O)

`summarizeDay(events, options)` aggregates one local day of stored funnel
events into counts and hold-reason totals. Pure, offline and deterministic:
no filesystem, network, model or ambient clock (unless no clock is injected).

## Input events

Each stored event is an object; untrusted fields are parsed at this boundary
and anything malformed is skipped and tallied, never copied to the output.

```json
{
  "id": "e1",
  "stage": "held",
  "at": "2026-03-02T15:00:00.000Z",
  "opening-id": "op-a",
  "hold-reason": "missing-evidence"
}
```

- `id`: stable event id, required. Deduplication key.
- `stage`: one of `discovered`, `eligible`, `rejected`, `held`, `prepared`,
  `approved`, `awaiting-owner`, `confirmed`, `needs-intervention`.
- `at`: ISO timestamp with an explicit timezone offset (`Z` or `+/-HH:MM`);
  its calendar day in the configured timezone decides inclusion. Offset-less
  timestamps and nonexistent calendar dates such as `2026-02-30` are invalid
  and tallied in `invalid-events`.
- `opening-id`: opaque string subject used only to count distinct openings
  per stage. Never emitted. When absent, the event id itself is the subject,
  so the event counts once per stage.
- `hold-reason`: only read for `held` and `needs-intervention` events. Only a
  single kebab-case token (`/^[a-z0-9]+(-[a-z0-9]+)*$/`, case-normalized to
  lower case) survives; anything else - free text, URLs, missing - becomes
  `unknown`. This matches the W5-C hold-code shape without a length cap.

All other fields (`url`, `company`, `note`, digests, actor, ...) are ignored
and can never appear in the summary.

The normalized event shape is the only accepted input; raw stored records are
not directly parseable and are tallied as invalid until adapted as described
below. Present fields must match the types above, so an object reason or
object opening id is malformed rather than silently accepted.

## Integration with stored records (W7-I)

`summarizeDay` consumes only the normalized event shape above. Stored records
must be adapted by W7-I before calling it:

- A v1 `Event` (`contracts/v1.ts`) has no `id` or `stage`; it must gain a
  derived stable event id per stored event, and its `job-id` becomes
  `opening-id`.
- A reconcile `RunnerEvent` (`modules/history/reconcile`) has `event-id` and
  an `opening-key` object; `event-id` becomes `id`, and `opening-key` becomes
  a stable string `opening-id` for that opening (never emitted).
- Both stored event shapes use `State` values for their target state; map
  them to normalized stages as below.
- W5-C hold reasons (`modules/application/contracts/index.ts`) are
  `{code, message}` objects; map `code` to `hold-reason` and never copy
  `message`.

| Stored field/value | Normalized field/value |
| --- | --- |
| v1 `Event`: derived stable event id | `id` |
| v1 `Event`: `job-id` | `opening-id` |
| reconcile `RunnerEvent`: `event-id` | `id` |
| reconcile `RunnerEvent`: `opening-key` object | `opening-id` stable string |
| v1 `Event` / reconcile `RunnerEvent`: `reason` | `hold-reason` (for `held` / `needs-intervention`) |
| `to: 'found'` | `stage: 'discovered'` |
| `to: 'selected'` | `stage: 'eligible'` |
| `to: 'skipped'` | `stage: 'rejected'` |
| `to: 'drafted'` | `stage: 'prepared'` |
| `to: 'reviewed'` | `stage: 'approved'` |
| `to: 'pending-owner'` | `stage: 'awaiting-owner'` |
| `to: 'applied'` | `stage: 'confirmed'` |
| hold/error record with no state transition | `stage: 'needs-intervention'` |
| W5-C `HoldReason` `{code, message}` | `hold-reason: code` (never `message`; matches W5-C `HOLD_CODE`) |

Target states already matching a normalized stage (`held`, `rejected`,
`approved`, ...) pass through unchanged. The stored `at` timestamp is copied
unchanged and must already carry an explicit timezone offset.

## Options

```ts
{
  day?: string       // YYYY-MM-DD target local day; derived from now/clock when omitted
  timezone?: string  // IANA name for the local-day boundary; default 'UTC'
  now?: Date | number | string   // injected instant
  clock?: () => Date | number | string
}
```

A string `now`/`clock` value must be an ISO timestamp with an explicit
timezone offset and a real calendar date; offset-less or rolled-over dates are
rejected. An unknown timezone throws `RangeError`; a malformed or
non-existent `day`, an invalid clock value, or a non-array `events` throws
`TypeError`.

## Output

```json
{
  "day": "2026-03-02",
  "timezone": "America/New_York",
  "counts": {
    "discovered": 2, "eligible": 1, "rejected": 1, "held": 1,
    "prepared": 1, "approved": 1, "awaiting-owner": 1,
    "confirmed": 1, "needs-intervention": 1
  },
  "hold-reasons": {"form-drift": 1, "missing-evidence": 1},
  "unique-events": 10,
  "invalid-events": 0
}
```

- `counts[stage]`: distinct openings reaching that stage on the local day.
- There is deliberately no `submitted` counter: an `approved` event never
  feeds `confirmed`. Only an explicit `confirmed` event (owner receipt) does.
- `hold-reasons`: per unique (deduplicated) `held`/`needs-intervention`
  event, so its values sum to the number of such events that day. Keys are
  sorted; only reason keys are reported, never reason text.
- `unique-events`: deduplicated valid events on the target day.
- `invalid-events`: malformed input entries (all days), counted only.

## Replay and determinism

Replaying the same valid events - same ids, any order, any number of times -
returns the identical summary: valid events are deduplicated by stable id
before counting (operations converge regardless of partial prior runs).
Malformed entries have no stable id and are not deduplicated, so each
occurrence is tallied in `invalid-events`. If two different records share an
id, the lexicographically smallest normalized record (`id`, stage, timestamp,
subject, reason) wins, so the result does not depend on input order.
Identical input always yields identical output, including key order.

Day boundaries use the IANA timezone calendar (via `Intl.DateTimeFormat`),
so DST spring-forward/fall-back days resolve by local calendar day, and the
day can be derived from an injected clock for deterministic tests.

## Verify

```sh
node --test modules/operations/metrics/*.test.mjs
npm test
```
