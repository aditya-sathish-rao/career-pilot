# Dependency fingerprints (task W2-F)

Pure, offline fingerprint over the inputs one job actually consumes, so a
related edit invalidates a pending approval while an unrelated edit preserves
it. This module does not wire into `modules/runner/index.ts`; that runner
still uses its whole-profile fingerprint until the coordinator integrates this
module (follow-up note for firstmate, out of scope for W2-F).

## Exports

- `fingerprintInputs(input)` - SHA-256 hex digest over the canonical JSON of
  `{version, facts, settings, opening}` (`FINGERPRINT_VERSION` is `1`).
  Canonical JSON recursively sorts object keys and preserves array order, so
  the digest is stable on replay and under object key reorder. Facts are
  sorted by `id` before hashing: the consumed facts are a set, not a list.
  Array order inside `settings` is preserved (preference order matters).
- `approvalInvalidated(previousFingerprint, nextFingerprint)` - `true` iff
  the fingerprints differ. On `true` the caller must supersede the pending
  version and require fresh review; on `false` the approval stays valid.
- `FingerprintError` - thrown with code `invalid-fingerprint-inputs` when
  input crosses the boundary in an unsupported shape.
- Types `FingerprintInputs`, `FingerprintFact`, `FingerprintOpening`,
  `FingerprintErrorCode`.

## Input contract

The caller selects exactly what the job consumes; this module hashes exactly
what it is given and nothing else:

- `facts` - the eligible facts consumed by this job (for example the
  `Evidence` records cited for the opening). Each fact must be a plain JSON
  record with a non-empty string `id`; the whole record is hashed, so any
  field edit (text, level, ...) invalidates. Facts not passed here - for
  example evidence for other skills or jobs - cannot affect the digest.
- `settings` - the selected preferences for this job (for example resume id,
  target titles). Preferences not selected here cannot affect the digest.
- `opening` - the opening record (for example a `Job`), with a non-empty
  string `id`; identity and content changes invalidate.

Only plain JSON values are accepted: `null`, booleans, strings, finite
numbers, dense arrays with only enumerable own data-property indices, and
plain records with only enumerable own string-keyed data properties, without
cycles. Anything else (undefined, functions, symbols, bigints, non-finite
numbers, cycles, duplicate fact ids, missing or empty ids, extra top-level
keys) fails closed. Accessor properties, non-enumerable or symbol-keyed
properties, sparse arrays, arrays with extra or non-index properties, and
non-plain objects such as `Date`, `Map`, `Set`, typed arrays or boxed
primitives are also rejected so canonical JSON cannot hash them ambiguously.
Extra top-level keys are rejected so a caller cannot accidentally fold
unselected profile data into the fingerprint. Both arguments of
`approvalInvalidated` must be 64-character lowercase hex digests.

## Behavior

- Related edit (a consumed fact, a selected setting, or the opening
  changes): the fingerprint changes, `approvalInvalidated` is `true`, and
  the pending version is superseded pending fresh review.
- Unrelated edit (a fact or preference not selected for this job changes):
  the inputs handed to `fingerprintInputs` are unchanged, so the fingerprint
  is identical, `approvalInvalidated` is `false`, and the approval is
  preserved.

## Tests

```sh
node --test modules/runner/fingerprints/*.test.mjs
```

Synthetic inputs only; no filesystem, clock, model, renderer or transport
ports are needed because the module is pure.
