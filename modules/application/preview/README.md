# W5-U - kit preview

`showKit(kit, current)` renders an immutable application kit for desktop
review. `assertApprovable(view)` is the decision gate. Pure functions, no I/O:
the caller injects the kit and the current digests.

## Kit shape

- `job-id`: non-empty string.
- `digest`: 64 lowercase hex characters, the immutable manifest digest.
- `changes`: array of `{id, field, before, after}` source changes.
- `facts`: array of `{id, text}` supporting facts.
- `gaps`: array of strings.
- `answers`: array of `{field, value}`.
- `pdf-sha256`: 64 lowercase hex characters, hash of the exact PDF bytes.
- `pdf-path`: non-empty string, the actual PDF reference.

## Current state

`showKit` also takes `{reviewed-digest, current-inputs-digest}`, both 64
lowercase hex. The view is approvable only when both equal the kit digest:
the owner reviewed this digest and the current inputs still match it.

## View

`showKit` returns `{html, approve-enabled, decision-code}`:

- `decision-code` is `ready` when fresh, otherwise `stale-digest`.
- `assertApprovable(view)` returns normally when `ready`; otherwise it
  throws an error with `code: 'stale-digest'`. A stale preview may be
  displayed but can never authorize an approval.
- Invalid kits, current state or view objects throw `code: 'invalid-kit'`.

## Escaping

All kit text is untrusted and escaped by `escapeText` before rendering:
`&` to `&amp;`, `<` to `&lt;`, `>` to `&gt;`, `"` to `&quot;`, `'` to
`&#39;`, `|` to `&#124;`, newline to `&#10;`, carriage return to
`&#13;`, backslash to `\\`. Injected markup therefore stays inert text and
cannot split listing columns or rows.

The PDF reference is linked only for absolute local paths starting with a
single `/` and containing no backslash or ASCII control characters; any
other reference (for example a `javascript:` URL) renders as escaped text
with no `href`.

## Tests

`node --test modules/application/preview/preview.test.mjs`
