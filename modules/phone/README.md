# Phone notifications

Task G owns outbound phone delivery for the `notify` member of `Ports`.

## Public surface

- `create({ transport, resolveReviewLink, config, store, timeoutMs })` returns `{ notify }`.
- Named export `notify(jobId, digest)` is the offline fail-closed default: it validates inputs and rejects with `unconfigured`, with no network access.
- `notify(jobId, digest)` resolves an opaque review reference, validates it, sends one generic ready message and records an acknowledgement per job id and digest.
- `createFileStore({ root })` is an optional durable acknowledgement store. The default store is in memory per instance.
- `PhoneError` carries a short stable `code`.

## Configuration

`config` has three fields, all validated at `create`:

- `destination`: HTTPS ntfy base URL, no userinfo, query or fragment.
- `topic`: private authenticated ntfy topic token, `[A-Za-z0-9_-]{8,64}`. The transport authenticates it through its own Vault grant; this module never sees a key.
- `dashboardUrl`: HTTPS private dashboard base URL, no userinfo, query or fragment. Review links are built as `<dashboardUrl>/review/<reference>`, so a resolver cannot redirect the link to another host.

`resolveReviewLink({ jobId, digest })` returns the opaque review reference. It must match `[A-Za-z0-9_-]{16,128}` and must not repeat the job id or digest.

## Transport contract

`transport(packet)` takes one structured data packet and returns sanitized data or a stable error code:

```json
{
  "destination": "https://ntfy.private.invalid/",
  "topic": "career-pilot-owner-topic",
  "message": {
    "title": "Application review ready",
    "body": "Open the private dashboard to review.",
    "view-link": "https://reviews.private.invalid/review/opaque-review-ref-0123456789"
  }
}
```

Return `{ ok: true, receipt }` on accepted delivery, or `{ ok: false, error: '<stable-code>' }`. Raw thrown errors are discarded and reported as `unavailable`. The packet never contains a resume, name, decision link, access token, job id or digest.

## Delivery and acknowledgement

- The acknowledgement key is the SHA-256 of the job id and digest. A duplicate call for an acknowledged pair returns without resolving or sending.
- Concurrent duplicate calls for the same pair share one in-flight delivery.
- A failed delivery, resolver failure, invalid link or timeout leaves the pair unacknowledged so the next call retries it.
- A transport hang is cut off at `timeoutMs` (default 10000) with code `timeout`.
- If delivery succeeds but acknowledgement is not recorded, the next call may send the notification again. This module exposes no application, approval or submit action, so a repeated notice never triggers an application action.
- `createFileStore` writes an acknowledgement file per key with mode `0600` in a private directory using a temporary file and rename.

## Stable error codes

`invalid-options`, `invalid-transport`, `invalid-config`, `invalid-destination`, `invalid-host`, `invalid-topic`, `invalid-input`, `invalid-link`, `invalid-store`, `invalid-key`, `unconfigured`, `link-unavailable`, `store-unavailable`, `timeout`, `ack-failed`, `unavailable`, or a validated stable transport code.

## Offline boundary

Tests use only synthetic values and fake transports. J owns the live ntfy transport and the Automic Vault grant. No live send, credential or network call happens here.
