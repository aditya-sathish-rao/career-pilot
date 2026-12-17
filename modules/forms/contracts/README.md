# W6-C form snapshot contracts (v1)

Boundary validation for assisted-application form snapshots. All input is
untrusted; `parseForm` is the only place a snapshot is accepted. Provider
readers (W6-G greenhouse, W6-L lever, W6-A ashby) produce records in this
shape; the shared planner (W6-P) consumes only parsed values. No browser or
provider-reader code lives here.

## Exports (`index.ts`)

- `parseForm(input)` - validate a snapshot, return a fresh parsed `FormSnapshot`.
- `digestForm(input)` - SHA-256 hex of the canonical JSON of the validated snapshot.
- `canonicalJson(value)` - canonical JSON string (sorted keys, array order
  preserved; numbers must be finite safe integers). Accepts only JSON
  primitives, dense arrays and plain records; sparse arrays and other object
  instances give `unsupported-value`.
- `PROVIDERS`, `SUPPORTED_FIELD_TYPES` - the closed provider and supported
  field-type sets.

## Record

Snapshot: `schema-version` (integer `1`), `provider`
(`greenhouse` | `lever` | `ashby`), `job-id`, `fields`. Hyphenated keys are
quoted in TypeScript per repo convention.

Field: `{id, type, label, required, visible-when, options}`

- `id` - the provider field ID, verbatim and stable. Identity is the ID, not
  the label: two fields may share a label, never an ID.
- `type` - one of `SUPPORTED_FIELD_TYPES`: `text`, `textarea`, `email`,
  `url`, `phone`, `number`, `date`, `select`, `radio`, `multiselect`,
  `checkbox`, `file`.
- `label` - non-empty display text.
- `required` - boolean.
- `visible-when` - `null`, or `{field-id, option-id}`: the field is visible
  only when the referenced field's selected option has that stable ID. The
  referenced field and option must exist; self-references and
  visible-when cycles are rejected.
- `options` - always present. Choice types (`select`, `radio`,
  `multiselect`) need at least one option and no non-choice or unsupported
  type may carry options. Option: `{id, label}` with a stable `id`; labels
  may repeat across different IDs.

## Rules

- Extra/unknown fields are rejected anywhere (snapshot, field, option,
  visible-when), never dropped: `extra-field`.
- Duplicate field IDs are rejected (`duplicate-field-id`); duplicate option
  IDs within one field are rejected (`duplicate-option-id`).
- An unsupported field `type` is never guessed or coerced. If the field is
  required, the whole snapshot stops with `unsupported-required-field`. If
  it is optional, the type string is preserved verbatim (with empty
  `options`) and a later planner must ignore it.
- Unknown `schema-version` integers give `unknown-schema-version`; a missing
  or non-integer version gives `invalid-record`. A provider string outside
  `PROVIDERS` gives `unsupported-provider`.
- A `visible-when` naming a missing field gives `dangling-field-id`; naming
  a missing option of an existing field gives `dangling-option-id`.
- Snapshot arrays are dense: sparse `fields` or `options` arrays give
  `invalid-record`.
- Parsing is deterministic and replay-safe: parsing the same input twice
  yields deep-equal fresh objects, the input is never mutated, and
  `digestForm` is object-key-order independent (array order matters).

## Stable error codes

`extra-field`, `invalid-record`, `unknown-schema-version`,
`unsupported-provider`, `unsupported-required-field`, `duplicate-field-id`,
`duplicate-option-id`, `dangling-field-id`, `dangling-option-id`,
`unsupported-value`. Errors are thrown as `Error` with a `code` property.

## Fixtures

`fixtures/` holds positive and negative samples per provider boundary:
`greenhouse.positive.json`, `lever.positive.json`, `ashby.positive.json`
(bare snapshots), `unsupported-optional.positive.json` (an unsupported
optional type preserved verbatim), and `*.negative-*.json` wrappers
`{record, expected-code}`. Consumers compare outputs against these files at
integration; only this directory's owner changes them.
