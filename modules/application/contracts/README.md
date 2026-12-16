# W5-C application contracts (v2)

Boundary validation for the grounded desktop application kit. All input is
untrusted; these parsers are the only place v2 records are accepted. The v1
interfaces in `contracts/v1.ts` are unchanged.

## Exports (`index.ts`)

- `parseKit(input)` - validate a whole v2 kit record, return the parsed `Kit`.
- `parseRequirements(input)`, `parseSelection(input, context?)`,
  `parseDraft(input, context?)`, `parseAnswers(input, context?)` - validate one
  stage result. Context is `{'fact-ids': [...], 'requirement-ids': [...]}`.
- `parseHoldReason(input)` - validate one hold reason.
- `canonicalJson(value)` - canonical JSON string (sorted keys, array order
  preserved; numbers must be finite safe integers).
- `digestKit(input)` - SHA-256 hex of the canonical JSON of the validated kit.

## Records

Kit: `schema-version` (must be the integer `2`), `job-id`, `pdf-sha256`
(64 lowercase hex, hash of the exact PDF bytes), `facts`, `requirements`,
`selection`, `draft`, `answers`. Hyphenated keys are quoted in TypeScript per
repo convention.

- Fact: `{id, text}`.
- Requirement: `{id, source-range: {start, end}, text, required}` where the
  range is a half-open UTF-8 byte range with `0 <= start <= end`.
- Selection item: `{requirement-id, fact-ids, gaps}`.
- Draft claim: `{text, fact-ids}` (at least one fact-id).
- Answer: `{field-id, value, source, owner-decision}` where `source` is the
  fact-id supplying the exact value and `owner-decision` is `approved` or
  `needs-owner`.
- Hold reason: `{code, message}`; `code` is stable kebab-case, `message` is
  free display text.

Each stage result is discriminated: `{status: 'ready', ...}` or
`{status: 'held', reasons: [holdReason, ...]}`. Held requires at least one
reason; ready forbids `reasons`.

## Rules

- Extra fields are rejected anywhere (top level and nested), never dropped.
- Fact-ids referenced by selection items, draft claims and answer sources
  must exist in the kit `facts` (`dangling-fact-id`); selection
  `requirement-id`s must exist in the requirements (`dangling-requirement-id`).
- Duplicate fact ids, requirement ids, per-item requirement-ids and answer
  field-ids are rejected.
- Unknown schema versions are rejected (`unknown-schema-version`); a missing
  or non-integer version is `invalid-record`.

## Stable error codes

`extra-field`, `invalid-record`, `unknown-schema-version`,
`dangling-fact-id`, `dangling-requirement-id`, `unsupported-value`. Errors are
thrown as `Error` with a `code` property.

## Digest

`digestKit` removes volatile display keys (`display-timestamp`, `created-at`,
`updated-at`, `timestamp`, `at`) recursively, validates the remainder with
`parseKit`, then hashes its canonical JSON (UTF-8, SHA-256 hex). Object key
reordering does not change the hash; array reordering and any PDF byte change
do. Non-finite, non-integer or non-safe numbers are rejected with
`unsupported-value` instead of being coerced.

## Fixtures

`fixtures/` holds positive and negative samples per stage plus whole-kit cases
(`kit.positive.json`, `kit.negative-*.json`). Stage files are either the bare
stage record (`requirements.positive.json`, `requirements.held.json`,
`hold-reason.positive.json`) or a wrapper
`{context?, record, expected-code?}` used by the test suite. Consumers compare
their outputs against these files at integration; only this directory's owner
changes them.
