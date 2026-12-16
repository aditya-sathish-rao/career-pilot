# History reconcile (W2-R)

Dry-run migration planning from a desktop ledger to runner history, per
`docs/waves/architecture.md` Wave 2. This module owns only planning and the
locked append; it does not implement the desktop ledger, the history store,
or the writer lock - those are injected.

## API

```ts
import { planMigration, applyMigration, reconcileMigration } from './index.ts'

const plan = planMigration(desktopLedger, runnerEvents) // pure, no writes
const applied = await applyMigration(plan, store, lock) // under one lock
const result = await reconcileMigration({ desktopLedger, store, lock })
```

- `planMigration(desktopLedger, runnerEvents)` - pure function. Returns a
  `MigrationPlan` with `actions` and a `report`
  (`planned-appends`, `skipped-existing`, `holds`, `historical`). It never
  writes and never mutates its inputs. Non-array top-level input throws
  `ReconcileError('invalid-input')`.
- `applyMigration(plan, store, lock)` - runs appends inside
  `lock.runExclusive(...)`, re-reading the store inside the lock,
  skipping any event ID already present and holding conflicting outcomes,
  so a stale plan cannot duplicate. Returns `{ writes, 'appended-event-ids' }`.
- `reconcileMigration({ desktopLedger, store, lock })` - plan, apply, then
  re-plan against the updated store and throw
  `ReconcileError('reconciliation-not-idempotent')` if the second plan
  still has appends. Proves the second reconciliation has zero writes.

## Shapes (kebab-case multiword keys)

- Opening identity: `{ provider, 'employer-board', 'posting-id' }`. Openings
  are keyed by provider, employer board and immutable posting ID.
- Ledger entry: `'event-id'`, `'opening-key'`, `digest` (version, 64-hex or
  null), `from` (state or null), `to`, `actor`, `at`, `reason`, `manifest`
  (`{ digest }` or null), `'attempt-status'` (`resolved`/`unresolved`),
  optional `'alias-of'` and `'alias-evidence'`.
- Runner event: `'event-id'`, `'opening-key'`, `digest` (64-hex or null),
  `from` (state or null), `to`, `actor`, `at`, `reason`.

## Decision rules (stable codes)

Priority per ledger entry:

1. `invalid-entry` (hold) - malformed entry; valid entries still planned.
2. `unresolved-attempt` (hold) - `'attempt-status': 'unresolved'` blocks.
3. `unconfirmed-alias` (hold) - cross-provider `'alias-of'` without
   `'alias-evidence': 'confirmed-employer'`. Same-provider aliases pass.
4. `legacy-no-manifest` (historical) - no manifest, or manifest digest does
   not match the entry digest. Stays historical: never appended, never
   counted as current.
5. `conflicting-outcome` (hold) - a runner event exists for the same
   opening + version (`digest`) with a different `to` or `actor`.
6. `skip-existing` - stable `'event-id'` already in runner history (or
   already planned in this plan): idempotent, no write.
7. `append` - missing event, appended once by stable event ID.

Versions are indexed separately: the same opening at a different `digest`
is a different version and is not a conflict.

## Tests

Synthetic inputs only; injected fake store and lock. Run:

```sh
node --test modules/history/reconcile/*.test.mjs
npm test
```
