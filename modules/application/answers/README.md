# application/answers

`proposeAnswers(snapshot, approvedResponses)` maps owner-approved responses to
exact field IDs and options from a synthetic form snapshot. Pure and
deterministic: no I/O, clock, model, network or credentials. Snapshot and
responses are untrusted input.

## Inputs

- Snapshot: `{ fields: [...] }`. Each field has `id` (unique, non-empty),
  optional `label`, `type` (default `text`; supported: `text`, `textarea`,
  `number`, `select`, `radio`, `checkbox`, `boolean`), `required` (default
  `false`), optional `sensitive` / `legal` flags, optional `kind`, and
  optional `options` (string IDs or `{id}` / `{value}` objects, unique).
  Duplicate field or option IDs, and wrong-typed snapshot fields, throw a
  coded `invalid-snapshot` error.
- Approved responses: array of `{ 'field-id', value, source?, 'owner-decision'? }`.
  `value` must be a string, finite number or boolean. Duplicate field IDs
  throw `invalid-approved-responses`. Matching is by exact `field-id` only:
  label text never fuzzy-matches a field.

## Output

A discriminated result:

- `{ status: 'ready', answers }` when every required field is proposed.
- `{ status: 'held', answers, held }` otherwise. `answers` are the exact
  subset that passed (`field-id`, exact `value`, `source`, `owner-decision:
  'approved'`); `held` entries carry `field-id`, a stable `code` and a
  `message`, in snapshot order followed by unsupported responses in input
  order.

Stable held codes: `sensitive-field`, `legal-field`,
`unanswered-required-field`, `unsupported-field`, `unsupported-field-type`,
`invalid-option`, `invalid-value`, `unapproved-response`,
`invalid-approved-response`.

## Rules

- A value is emitted only when the field exists, its type matches the
  value's JS type (numbers are never coerced from strings), select/radio
  values are in the snapshot option set (a select/radio field with no
  options accepts no value), checkbox values are in the option set when
  options are declared and must be boolean `true`/`false` when no options
  are declared, `owner-decision` is absent or `'approved'`, and a
  non-empty `source` is present.
- Sensitive and legal fields are never auto-filled, even with an approved
  response. A classifier match on a required field, or on any field with a
  response, is held; an optional classified field with no response is
  omitted. Classifier (ticket owner's choice): explicit `legal` /
  `sensitive` flags, `kind: 'legal' | 'attestation' | 'sensitive'`,
  `type: 'attestation'`, then a keyword fallback on the lowercased
  `id + label` - legal: attest, declaration, acknowledg, consent, agree to,
  terms, legal, certif, waiver, signature; sensitive: salary, compensation,
  pay expectation, ssn, social security, passport, date of birth, dob,
  gender, race, ethnicity, national origin, religion, disability, medical,
  health condition, criminal, felony, bank account, routing number.
- Required fields with no approved response are held as
  `unanswered-required-field`; optional unanswered fields are omitted.
  For text and textarea fields an explicitly approved empty or
  whitespace-only string is emitted when the field is optional, and held
  as `unanswered-required-field` when the field is required. Empty
  approved responses therefore yield `held` whenever a required field
  exists - a snapshot without answers permits at most document review,
  never form approval.
- Responses for unknown field IDs are held as `unsupported-field`, never
  silently filled. Unsupported field types are held as
  `unsupported-field-type` when a response is present, as
  `unanswered-required-field` when required without a response, and
  omitted when optional without a response.

Replay is deterministic: identical inputs produce identical output.

## Tests

`node --test modules/application/answers/*.test.mjs` covers an exact match,
missing tenure, a changed numeric claim (string for a number field), an
unsupported question, invalid options, sensitive/legal/unanswered holds,
unapproved and source-less responses, malformed inputs, and replay.
