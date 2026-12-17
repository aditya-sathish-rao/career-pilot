# Operations notifications (W7-N)

`notifyOwner` queues opaque ntfy notices with bounded backoff. Notifications
are optional and never in the application critical path: a timeout, denial,
or thrown transport error keeps the notice pending for a later `flush()`.

## Public surface

- `createNotifier({ transport, topic, clock?, maxAttempts?, baseDelayMs?, maxDelayMs?, timeoutMs? })` returns `{ notifyOwner, flush, pending }`.
  Defaults: `maxAttempts` 3, `baseDelayMs` 1000, `maxDelayMs` 30000, `timeoutMs` 10000, system clock.
- `notifier.notifyOwner(event)` enqueues one event and attempts delivery immediately.
- Named export `notifyOwner(notifier, event)` delegates to a created notifier.
- `notifier.flush()` attempts every pending notice whose backoff has elapsed and returns `{sent, pending, exhausted}` counts for that flush.
- `notifier.pending()` returns copies of pending notices: `event-hash`, `kind`, `attempts`, `next-attempt-at`.
- `NotificationError` carries a stable `code` (message equals code).

## Event shape (boundary validated)

```json
{"event-id": "SECREEVENT-7711", "kind": "review-ready", "job-id": "job-42", "digest": "abc123"}
```

- `event-id` (required) and `job-id` (optional): opaque ids matching `[A-Za-z0-9][A-Za-z0-9:_-]{0,127}`.
- `digest` (optional): opaque id matching the same shape up to 256 characters.
- `kind` (required): stable code matching `[a-z][a-z0-9-]{1,40}`, for example `review-ready` or `run-held`.
- Any other field (free text, `title`, `body`, `company`, `url`, `view-link`, ...) is rejected with `invalid-event`. Personal text and application URLs therefore never enter the queue.

## Transport packet (what every retry exposes)

The injected `transport(packet)` receives exactly:

```json
{"topic": "career-pilot-owner-topic", "title": "Career Pilot update", "body": "Open Career Pilot to review.", "kind": "review-ready", "event-hash": "<sha256 hex>", "attempt": 1}
```

No event id, job id, digest, personal text, destination, or URL is included verbatim; `event-hash` is the SHA-256 of `event-id`, `kind`, `job-id`, and `digest` joined by NUL bytes. The transport owns the ntfy destination and credentials (composition binds them); this module never sees a key and makes no network calls itself. Raw transport errors are discarded, never copied into packets or results.

`topic` is required configuration matching `[A-Za-z0-9_-]{8,64}`.

## Queue semantics

- States: `pending` -> `sent` | `exhausted`. A notice is exhausted when its attempt count reaches `maxAttempts` (integer 1-10); exhausted notices are never sent again.
- Backoff is deterministic (no jitter): after failed attempt `n`, the next attempt is due at `now + min(maxDelayMs, baseDelayMs * 2^(n-1))` on the injected clock. `flush()` skips notices that are not yet due.
- Timeout (`timeoutMs` per attempt), denial (`{ok: false, error}`), a thrown error, or a malformed transport result all keep the notice pending until the bound is reached.
- Idempotent replay: the event hash is the deduplication key for the life of the notifier. Replaying the same stable event while pending, sent, or exhausted returns the existing `{status, attempts, event-hash, duplicate: true}` without a new transport call; concurrent duplicates share the first attempt.

## Stable error codes

`invalid-options`, `invalid-transport`, `invalid-topic`, `invalid-clock`, `invalid-notifier`, `invalid-event`, `invalid-event-id`, `invalid-kind`, `invalid-job-id`, `invalid-digest`.

## Offline boundary

Tests use synthetic ids and a fake transport/clock only. No live ntfy send, credential, network call, or real candidate data occurs here. Queue state is in memory per notifier instance; durable scheduling is the coordinator's composition concern.
