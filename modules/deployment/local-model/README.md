# Local model (W3-L)

Local Qwen generation behind one active loopback call. No cloud fallback, no
retries, no live server in tests: supply an injected fake `client`, `clock` and
temporary `root`.

## API

- `createLocal({root, clock, client?, endpoint?, timeoutMs?, maxResponseBytes?, maxRequestBytes?})`
  returns a handle `{generateLocal(request, signal?), stats()}`.
- `generateLocal(handleOrOptions, request, signal?)` wraps `createLocal`.
  Pass a shared handle from `createLocal` so concurrent callers share the single
  queue; pass options for a single-shot call.

`request` is `{prompt, model?, endpoint?}`. The `client` receives
`{prompt, model, endpoint}` and an `AbortSignal` and resolves with a string or
`{status?, text|response|output|body?, headers?, location?, url?}`.

Only loopback endpoints are accepted: `localhost`, `127.0.0.1`, `::1` over
`http:`/`https:`, without credentials. Defaults: endpoint
`http://127.0.0.1:11434/api/generate`, 30 s timeout, 256 KiB response cap,
64 KiB request cap. When no `client` is given, a loopback `fetch` transport is
used with `redirect: 'error'`; it is never exercised in tests.

## Behavior

- Calls run strictly one at a time in FIFO order per handle.
- Aborting the active caller rejects it and releases the queue so the next
  caller proceeds; aborting a queued caller removes it; an already-aborted
  signal rejects without calling the client.
- Redirects are always rejected and never followed: any 3xx status, `location`
  header/field, `redirect` field, or response `url` away from the loopback
  endpoint.
- Failures hold: they reject with a stable `LocalModelError.code`, are recorded
  in `<root>/local-model.json`, and never fall back to a cloud model. Prompt and
  response text are not written to the ledger.

## Stable error codes

`invalid-options`, `invalid-root`, `invalid-request`, `invalid-endpoint`,
`non-loopback-endpoint`, `redirect-rejected`, `response-too-large`,
`invalid-response`, `local-timeout`, `local-unavailable`, `aborted`,
`ledger-unavailable`.

## Verify

```sh
node --test modules/deployment/local-model/*.test.mjs
npm test
```
