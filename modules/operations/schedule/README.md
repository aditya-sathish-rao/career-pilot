# Operations schedule (W7-S)

`planSchedule` emits a disabled-by-default launchd configuration and a
single-writer run policy. It never installs, loads, or writes host
configuration, and never touches the network. The plist is data for
owner review; installing it is a separate supervised step.

## API

```ts
import { planSchedule, planTick, runTick } from './index.ts'

const schedule = planSchedule()                    // disabled, no trigger
const enabled = planSchedule({ enabled: true })    // trigger, Disabled false
const decision = planTick(schedule, { 'now-ms': nowMs }, state)
const result = await runTick(schedule, { 'now-ms': nowMs, store, lock, reconcile, state })
```

- `planSchedule(input?)` - pure, deterministic. Defaults: label
  `local.career-pilot.schedule`, `enabled: false`,
  `'start-interval-seconds': 3600`, `'program-arguments': ['/usr/bin/true']`,
  no working directory, `'daily-limit': 15` (capped at 15).
  Optional keys: `label`, `enabled`, `start-interval-seconds`,
  `program-arguments` (first entry absolute), `working-directory`
  (absolute), `daily-limit`. Unknown keys and invalid values throw
  `ScheduleError`. When disabled, the launchd dict has `Disabled: true`,
  `RunAtLoad: false`, `KeepAlive: false`, and no `StartInterval`.
  When enabled, `Disabled: false` and `StartInterval` is the interval.
  The rendered `plist` uses a fixed key order and XML-escapes values.
- `planTick(schedule, tick, state)` - pure tick decision. `tick` is
  `{ 'now-ms': number, 'scheduled-slot-ms'?: number }` (injected clock;
  this module never reads the wall clock). `state` is
  `{ 'batch-ids': string[], 'lease-active': boolean,
  'used-or-reserved': number, paused?: boolean }`.
  Returns `{ action, 'batch-id', 'creates-batch', 'slot-ms', capacity,
  'missed-slots-coalesced' }` where `slot-ms` is the current interval
  slot and `batch-id` is `batch-<slot-ms>`.
- `runTick(schedule, deps)` - validates the schedule, tick, and state
  first. Skips that do not depend on reconciled capacity
  (`skip-disabled`, `skip-paused`, `skip-missed`, `skip-overlap`) return
  before taking the lock or calling `reconcile()`, as do malformed
  inputs. On the runnable path, inside `lock.runExclusive(...)` it calls
  `reconcile()` first, then reads claimed batch ids from `store`, plans
  the tick with the reconciled `'used-or-reserved'` count, and claims
  the batch via `store.claimBatch` only on a `run` decision.
  Skips write nothing; claimed history is preserved. If `claimBatch`
  reports the id already claimed, the result becomes `skip-duplicate`.

## Tick rules (in priority order)

1. `skip-disabled` (`enabled: false`) - default scheduling is off.
2. `skip-paused` (`paused: true`) - stops new work, preserves history.
3. `skip-missed` - a tick whose `'scheduled-slot-ms'` is before the
   current slot (a late/missed tick) creates no batch and reports how
   many slots were coalesced. Missed ticks never backfill: after a
   gap only the current slot can run, exactly once.
4. `skip-overlap` (`'lease-active': true`) - an exclusive run lock is
   held, so this tick creates no batch.
5. `skip-duplicate` - `batch-<slot-ms>` is already claimed (replay).
6. `skip-no-capacity` - `capacity = max(0, min(daily-limit, 15) -
   used-or-reserved)` is zero.
7. `run` - claim `batch-<slot-ms>` once.

Overlap and missed ticks never create duplicate batches: overlap is
rejected by the lease (and serialized by the run lock in `runTick`),
missed ticks coalesce to the current slot, and replay of a claimed
slot is a duplicate skip.

## Tests

Synthetic inputs and injected fakes only.
`node --test modules/operations/schedule/*.test.mjs`; `npm test`.
