# W6-R forms receipts - reserveSlot

Serializes local-day application reservations and tracks uncertain
attempts. This is the budget/uniqueness gate from Wave 6:

```
slot = reserveSlot(opening, digest, localDay, min(configuredLimit, 15))
```

Two workers contesting the final slot yield exactly one reservation
and one denial. The uniqueness check and the cap check run under the
same injected lock, around the whole load -> check -> save sequence.

## Exports (`index.ts`)

- `reserveSlot(opening, digest, localDay, configuredLimit, deps)` -
  standalone form; `deps` is `{store, lock?, now?, timeZone?}`.
- `createReceiptBook(deps)` - a book bound to injected deps, with:
  - `reserveSlot(opening, digest, localDay, configuredLimit)`
  - `reserveSlotToday(opening, digest, configuredLimit)` - derives
    `localDay` from the injected `now()` in the configured `timeZone`.
  - `markUncertain(opening, digest)` - `reserved -> uncertain`.
  - `confirmApplied(opening, digest)` - `reserved|uncertain -> confirmed`
    (the owner-confirmed receipt; still charged to its day).
  - `confirmUnused(opening, digest)` - `reserved|uncertain -> released`
    (the single release transition; only a confirmed unused slot is
    released; frees its charge).
  - `getReservation(opening, digest)`, `listReservations()`,
    `usedOrReserved(localDay)`.
- `effectiveDailyLimit(configuredLimit)` - `min(configuredLimit, 15)`.
- `localDayFor(instant, timeZone)` - `YYYY-MM-DD` in the given IANA zone.
- `openingKey(opening)`, `createInProcessLock()`,
  `createMemoryReceiptStore()` (injected fake store for tests),
  `ReceiptError` (thrown errors carry a stable `code`).

## Inputs

- Opening: a non-empty string id, `{id}`, or
  `{provider, 'employer-board', 'posting-id'}` (all non-empty strings,
  max 512 chars, no control characters). Normalized to an opening key:
  `id:<id>` for string/`{id}` openings, or the JSON encoding of
  `[provider, employer-board, posting-id]` for the object form.
- Digest: 64 lowercase hex characters (SHA-256 of canonical kit JSON).
- Local day: a real calendar date as `YYYY-MM-DD`. Use `localDayFor`
  with the configured IANA time zone; `reserveSlotToday` does this
  from the injected clock.
- Configured limit: a non-negative safe integer; the effective daily
  cap is `min(configuredLimit, 15)`.

Invalid inputs fail closed: they throw `ReceiptError` with code
`invalid-opening`, `invalid-digest`, `invalid-local-day`,
`invalid-limit`, `invalid-time-zone`, or `invalid-clock`, and write
nothing. A corrupt store state throws `invalid-store-state` rather
than granting a slot.

## Results and state machine

`reserveSlot` returns a discriminated result (business denials are
returned, not thrown):

- `{status: 'reserved', reservation, replay}` - `replay: true` when
  the same opening+digest+localDay was already reserved (idempotent
  replay), including after confirmation (the confirmed record is
  returned unchanged).
- `{status: 'denied', code, reason}` with code
  `daily-limit-reached` (confirmed outcomes plus outstanding
  reservations already charge the day's budget),
  `opening-locked` (unresolved reservation for this opening, any
  digest), or `opening-already-confirmed`.

Reservation statuses: `reserved -> uncertain -> confirmed|released`,
`reserved -> confirmed|released`. Re-confirming the same outcome is
an idempotent no-op; a conflicting outcome throws
`invalid-transition`. Transitions for an unknown opening+digest throw
`reservation-not-found`.

## Invariants

- Unresolved locks persist across day boundaries: a `reserved` or
  `uncertain` opening blocks new attempts on later local days (same
  or different digest) until reconciled. A confirmed-unused outcome
  releases the opening for reuse; an applied outcome keeps new
  attempts denied as `opening-already-confirmed`. The daily budget
  itself resets at the local-day boundary; a confirmed outcome charges
  its original day.
- Charged statuses are `reserved`, `uncertain`, and `confirmed`;
  `released` is not charged. One record exists per opening+digest:
  a confirmed-unused record may be reused for a fresh attempt (it
  moves to the new local day) without double-charging.
- Uncertain attempts keep their charge and lock until reconciled
  with `confirmApplied` or `confirmUnused`.

## Store schema (version 1)

The injected store persists one `ReceiptState`, replaced wholesale
on every mutation under the lock:

```json
{
  "version": 1,
  "reservations": [
    {
      "opening-key": "id:job-1",
      "digest": "<64 lowercase hex>",
      "local-day": "2026-03-01",
      "status": "reserved | uncertain | confirmed | released",
      "created-at": "<ISO timestamp from injected clock>",
      "updated-at": "<ISO timestamp from injected clock>"
    }
  ]
}
```

## Concurrency

`deps.lock.runExclusive` (default: an in-process lock bound to the
injected `store` instance via a module-level `WeakMap`) serializes
load -> check -> save for every mutation. Every book and standalone
`reserveSlot` call over the same store shares that default lock, so
no explicit lock is needed within one process. A multi-process
integration must inject a cross-process lock and a store whose
`load`/`save` are atomic per call - the critical section logic is
identical.

## Tests

`node --test modules/forms/receipts/receipts.test.mjs` - synthetic
openings/digests, a delaying fake store to force interleavings, fake
clock and time zone. No filesystem, network, or live services.
