# W6-A - Ashby form reader

`readAshby` models conditional questions and required state from an
injected synthetic Ashby page. It makes no network, browser or live
Ashby call; all input is untrusted and validated at this boundary.

## Exports (`index.ts`)

- `readAshby(input)` - normalize a page into an Ashby snapshot.
- `assessAshbySnapshot(previous, current)` - compare a previously
  approved snapshot/page against a fresh one. Returns `reusable` when
  the active question set is unchanged, or `held` with reasons when a
  question became newly visible or the posting changed.
- `requiresFreshReview(previous, current)` - boolean form of the
  assessment (`held` means a prior approval must not be reused).

Either argument may be a raw page or a snapshot previously returned by
`readAshby` (snapshots are accepted as-is and deep-cloned).

## Input page

Kebab-case keys are canonical; camelCase aliases are accepted.

- `provider` - optional; must be `ashby` when present.
- `posting-id` (alias `postingId`) - non-empty string, required.
- `fields` - array of:
  - `id` (aliases `field-id`, `fieldId`) - provider field ID, required.
  - `type` - one of `text`, `textarea`, `select`, `radio`, `checkbox`,
    `file`.
  - `label` - non-empty string.
  - `required` - optional boolean (declared required), default false.
  - `options` - `[{id, label}]` with stable IDs; required (>= 1) for
    `select` and `radio`.
  - `condition` (aliases `visible-when`, `visibleWhen`) - optional:
    `{field, equals}` or `{field, in: [...]}` naming the parent field
    whose entered value makes this field visible.
- `values` (aliases `answers`, `selections`) - optional map from
  field ID to the entered string (option ID for option fields).

## Snapshot output

```text
{provider: 'ashby', 'posting-id': string,
 fields: [{ 'field-id', type, label, required, 'declared-required',
            active, 'visible-when', options: [{id, label}] }],
 'active-field-ids': string[], 'required-field-ids': string[]}
```

- A field is `active` only when it has no condition, or its parent is
  itself active and the parent value matches the condition. A stale
  value on an inactive parent never activates a child.
- `required` is the effective flag: active and declared-required.
  A required conditional field stays required while visible and is
  not required while hidden; `declared-required` keeps the raw flag.
- `required-field-ids` lists active, effectively required fields in
  page order; `active-field-ids` lists active fields in page order.

## Fresh review rule

`assessAshbySnapshot` holds (`status: 'held'`) when any field active
in the current snapshot was not active in the previous one - a newly
visible question was never covered by the prior approval. Each such
field yields a reason `{code: 'newly-visible-question', 'field-id',
message}` and is listed in `newly-visible-field-ids`. A changed
`posting-id` also holds with code `posting-changed`. Identical active
sets return `{status: 'reusable', reasons: [], ...}`, so deterministic
replay of the same page reuses the prior approval.

## Stable error codes

Thrown as `Error` with a `code` property:

- `invalid-ashby-snapshot` - malformed page, field, option or values.
- `duplicate-field-id`
- `duplicate-option-id`
- `unknown-condition-field` - condition names a nonexistent field.
- `invalid-condition` - self-condition, condition cycle, condition
  value not among the parent's stable option IDs, or a condition
  without exactly one of `equals` / `in`.
