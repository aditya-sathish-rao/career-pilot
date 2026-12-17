# source-access - optional Exa transport behind a shared meter

`querySource(request, options)` is the only paid-query path for Wave 4
discovery. It isolates the optional Exa transport behind a shared,
persistent meter so paid queries stay out of the desktop critical path:
callers keep native results on every non-`ok` outcome.

## Interface

```ts
querySource(
  {query, domains?, location?, board?},
  {root, enabled?, transport?, clock?, limit?, cacheTtlMs?, timeoutMs?,
   approvedQueries, coveredBoards?},
): Promise<QuerySourceResult>
```

- `root` - private state root. The store is `source-access.json` there,
  written atomically (temp file + rename, mode `0600`).
- `approvedQueries` is required and must be a non-empty list of strings;
  it is the outbound allowlist boundary for normalized queries. Missing,
  empty, or malformed values fail closed with `invalid-options`.
- `enabled: false` or a missing/non-function `transport` means the optional
  source is not configured: the call returns unavailable and spends nothing.
  Malformed `enabled` or `coveredBoards` values fail closed with
  `invalid-options`.
- `transport(packet, signal)` is injected (a fake in tests). The packet is
  exactly `{query, type: 'lite', numResults: 5, includeDomains?, userLocation?}`
  built from the sanitized request - no other request fields are forwarded.
- `clock` defaults to the real clock; `limit` defaults to 10 and is capped
  at 10 per UTC day (the Wave 4 proposal). `cacheTtlMs` defaults to 12 hours.
  `timeoutMs` defaults to 5000.

## Result codes (literal)

| status | code | meaning |
| --- | --- | --- |
| `ok` | - | `results` are validated hits; `cached`/`reserved` say whether a new reservation was spent |
| `skipped-covered` | - | request `board` is in `coveredBoards` (a successful direct scan); zero transport, zero quota |
| `unavailable` | `disabled` | `enabled === false`; zero transport |
| `unavailable` | `missing-transport` | no transport configured; zero reservation |
| `unavailable` | `invalid-query` | query failed sanitization or is absent from the required approved-queries allowlist; zero transport |
| `unavailable` | `quota-exhausted` | daily allowance already spent (including reservations) |
| `unavailable` | `in-flight` | an identical packet is already reserved and pending |
| `error` | `transport-error` | transport threw; the reservation stays spent |
| `error` | `invalid-result` | transport returned rows that fail validation; reservation stays spent |
| `error` | `timeout` | transport exceeded `timeoutMs`; reservation stays spent |
| `error` | `store-unavailable` | reservation store unreadable/corrupt or lock timed out; fails closed |
| `error` | `invalid-clock`, `invalid-options` | bad injected clock or required/malformed options |

Operational failures are returned, never thrown, so an optional-source
failure cannot block the native desktop path. Only a non-record
request/options argument throws (code `invalid-options`).

## Metering rules

1. Covered check first: a direct query scoped to a successfully scanned
   board (`coveredBoards`) is skipped before spending. Broad queries (no
   `board`, or a board not in the list) are retained.
2. Valid cache next: a cached success younger than `cacheTtlMs` returns
   `cached: true` with no new reservation. Empty successes are cached too.
3. Otherwise reserve before dispatch: under an exclusive on-disk lock
   (`.source-access.lock`, owned by a unique token, stale after 5s when its
   owner is gone; reclaiming a stale lock is serialized by a
   `.source-access.lock.reclaim` gate directory), the per-packet reservation
   `{key, at, state: 'pending'}` and the daily call count are persisted
   atomically, then the lock is released and transport runs. Parallel
   callers - in this process or separate processes sharing `root` -
   therefore cannot exceed the allowance: exactly one dispatch wins the
   last slot and the rest get `quota-exhausted` (or `in-flight` for an
   identical packet).
4. Settlement: success marks the reservation `completed` and stores the
   cache entry; failure marks it `failed` and stores nothing. Every
   dispatch consumes allowance, including failures and retries - a retry
   is a new reservation. A `pending` reservation older than
   `timeoutMs + 5s` is treated as crashed and may be re-reserved.
5. UTC rollover resets the daily count and reservations; cache entries
   survive until their TTL expires. A store whose day is ahead of the
   clock fails closed (`store-unavailable`, zero transport).

## Sanitization

Queries are lowercased, whitespace-collapsed, and must match
`^[a-z0-9][a-z0-9 _.+#-]{0,95}$`. The required non-empty `approvedQueries`
allowlist is the outbound boundary: a normalized query not in that list is
rejected as `invalid-query` with zero transport calls, so free-form
candidate identifiers or unapproved terms never reach transport. Domains
must be public HTTPS hostnames (same rule as the existing Exa adapter);
location is a two-letter code stored uppercase. Extra request fields (for
example a resume or candidate name passed by a buggy caller) are never
forwarded - the transport receives only the packet built above.

## Tests

```sh
node --test modules/deployment/source-access/*.test.mjs
```

Synthetic fakes only: injected transport and clock, temporary roots.
The suite covers the last-allowance race in-process and across real
child processes (including stale-lock reclaim), disabled/absent
configuration, cache reuse and expiry, covered-board skipping,
sanitization, failure consumption, timeout, UTC rollover, corrupt-store
fail-closed, and replay determinism.
