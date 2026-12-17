# Phone (mobile) review - W7-M

Read-only, version-specific preview for the phone. Approvals and every
other state change stay on the trusted desktop workflow; this module
exposes no decision route. It is an optional extension and is
independent of the local workflow: disabling it changes nothing on the
desktop.

## Public surface

- `create({ source, authenticate, ownerSubject?, now? })` returns a port
  with exactly `readReview`, `approve`, `reject`, `submit`, `update`
  and `write`.
- Named export `readReview(request)` is the offline fail-closed
  default: it validates the request shape and rejects `unconfigured`,
  with no network access.
- `createMemoryPreviewSource(previews)` is an in-memory
  `PreviewSource` for tests and local wiring. Later entries for the
  same job-id supersede earlier ones.
- `MobileError` carries a stable `code` (the message is the code).

## Preview and request shapes

Preview (served by the injected source):

```json
{
  "job-id": "demo:1",
  "version": "v1",
  "digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "title": "Senior Engineer - Example",
  "sections": [{"heading": "Resume summary", "body": "Synthetic summary."}]
}
```

Request to `readReview`:

```json
{
  "token": "owner-token",
  "job-id": "demo:1",
  "version": "v1",
  "digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

A successful call returns a deep-frozen copy of the exact current
preview plus `'read-only': true`. Mutating the fixture handed to the
source or a previously returned preview never changes what is served.

## Authentication (owner's choice, documented literally)

This module holds no secret and names no token format. The injected
`authenticate(token)` decides validity and returns
`{subject, 'expires-at'}` (epoch ms) or `null`. Rules applied here:

- A missing, unknown, malformed, throwing-authenticator, expired
  (`expires-at` at or before the injected `now()`), or non-owner
  identity is rejected `unauthorized`. When `ownerSubject` is given,
  the identity subject must equal it exactly.
- Authentication runs before any preview lookup, so unauthorized
  callers get no signal about which jobs or versions exist.
- `now` is injectable (default `Date.now`) for deterministic tests.

The live deployment supplies `authenticate` from its private owner
session (see the Automic Vault boundary in `docs/automic-vault.md`);
an opaque reference alone grants no authority.

## Ordering and stable error codes

`readReview` checks, in order:

1. Request shape: non-empty `job-id` and `version` with no spaces or
   controls, and a 64-char lowercase hex `digest`, else
   `invalid-request`.
2. Authentication, else `unauthorized`.
3. Existence: no current preview for the job, `not-found`.
4. Version pin: requested `version` and `digest` must both equal the
   current preview's, else `stale-review`. A replayed request for a
   superseded version therefore fails after a new version publishes.

Other codes: `invalid-options`, `invalid-source`,
`invalid-authenticator`, `invalid-preview` (a malformed preview from
the source), `unconfigured` (named export only).

## Writes

`approve`, `reject`, `submit`, `update` and `write` always reject
`read-only`, regardless of arguments or token, and mutate nothing.
There is no other mutating method on the port. Repeated reads are
idempotent replays of the pinned preview.

## Offline boundary

Tests use synthetic fixtures and injected fakes for the source,
authenticator and clock. No network, phone, live server or real
candidate data is involved.
