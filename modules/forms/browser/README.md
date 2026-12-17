# W6-B forms/browser

`prefill` drives an injected visible browser one explicit operation at a
time. There is no live browser in this module: the caller injects a browser
port, and a live provider must be reviewed separately before any real
prefill. This module never navigates, never clicks submit, and never
retries a stopped operation.

## Export

- `prefill(plan, browser)` - async; returns a discriminated result (below).
  Never throws for plan, snapshot or browser failures; every stop is data.

## Plan shape (untrusted until validated)

```json
{
  "expected-url": "https://example.test/apply",
  "expected-fields": [{"field-id": "name", "option-ids": []}],
  "operations": [
    {"kind": "fill", "field-id": "name", "value": "Ada Synthetic"},
    {"kind": "upload", "field-id": "resume", "file": {"name": "resume.pdf", "sha256": "<64 lowercase hex>"} }
  ]
}
```

Allowed operations only: `fill` (`{kind, field-id, value}` with a string
value) and `upload` (`{kind, field-id, file}` where file is
`{name, sha256}` and sha256 is 64 lowercase hex). Extra keys anywhere,
non-string values, missing field-ids, duplicate field operations and
duplicate expected fields are refused. Every operation's `field-id` must
be declared in `expected-fields`; undeclared targets are refused.
`submit`, `click`, `navigate` and any other kind are refused as
unsupported.

## Browser port (injected)

```text
inspect()            -> {url, state, fields: [{id, option-ids?}]}
fill(fieldId, value) -> void
upload(fieldId, file) -> void
readValue(fieldId)   -> string | null   (for uploads: attached file sha256)
```

Snapshot `fields` must be an array of unique-id records; when present,
`option-ids` must be a string array (absent means an empty option set).
A snapshot that violates this shape is reported as `invalid-snapshot`
rather than as form drift.

There is deliberately no submit/navigate/click method on the port.

## Behavior

1. The whole plan is validated before the browser is touched. A refused
   plan makes zero browser calls.
2. For each operation, sequentially (never concurrent, never retried):
   inspect once, apply exactly one operation, then read the field back and
   compare to the assigned value (for uploads, the file sha256). A field
   counts as applied only after its read-back matches.
3. Stops (no retry, no further operations) with a stable code when the
   snapshot shows login/challenge/attestation, the url no longer matches
   `expected-url`, the field set or any option set drifts from
   `expected-fields`, the read-back differs, the snapshot is malformed,
   or the browser throws.

## Result (discriminated union)

- Filled: `{status: 'filled', applied: [...verified ops], 'read-back': [{'field-id', value}...]}`
- Stopped: `{status: 'stopped', code, applied: [...verified ops only], 'failed-field-id': string | null}`

Stable stop codes: `invalid-plan`, `unsupported-operation`,
`invalid-browser`, `invalid-snapshot`, `login-required`,
`challenge-required`, `unexpected-browser-state`, `navigation-changed`,
`form-drift`, `read-back-mismatch`, `browser-error`.

An empty operations list returns `filled` with empty arrays and does not
touch the browser. Replay is deterministic: same plan against the same
browser double script yields the same result and call sequence.

Tests: `node --test modules/forms/browser/*.test.mjs` (synthetic fake
browser only; no live browser, network, credentials or real forms).
