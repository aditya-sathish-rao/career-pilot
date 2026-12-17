# W6-G - Greenhouse reader

`readGreenhouse(pageOrReader, options?)` normalizes a synthetic Greenhouse
application page into the W6-C form snapshot shape. It is async because the
page may come from an injected reader function (test fake for a browser)
instead of a plain page object.

```js
const snapshot = await readGreenhouse(page)
const replay = await readGreenhouse(reader, {expected: snapshot})
```

## Input page (untrusted)

- `posting.id` (or top-level `posting-id` / `postingId`) - required posting identity.
- `fields[]` - standard fields: `id`/`name`, `label`, `type`, optional
  `required` (default false), `values`/`options` for choice fields, `accept`
  for file fields, optional `visible-when`.
- `questions[]` - custom questions: `id`, `label`, optional `required`,
  optional `visible-when`/`visibleWhen`, and `fields[]` sub-fields (`name`,
  `type`, `values`). A sub-field without a name uses `question_<question-id>` (or
  `question_<question-id>_<index>` when the question has several sub-fields).
- `uploads[]` - upload requirements: `id`, `label`, optional `required`, optional `accept`.

Visible-when spellings accepted: snapshot form with `field-id` and `option-id`, or raw form with `questionId` and `value` (normalized against the question's field id). Referenced field and option must exist on the page.

Type aliases normalized: `short_text` to `text`, `long_text`/`paragraph` to `textarea`, `dropdown`/`single_select` to `select`, `multi_select` to `multi-select`, `multiple_choice` to `radio`.

Option entries accept `value`/`id`/`option-id` plus `label`/`text`. An upload listed both as a file field and in `uploads` is merged (accept union, required OR) instead of duplicated.

## Snapshot

`{provider: 'greenhouse', 'posting-id', fields}` where each field is `{field-id, kind, type, label, required, options, visible-when}` plus `accept` on uploads. `kind` is `standard`, `custom-question` or `upload` (file fields are uploads). `options` is `[{option-id, label}]` and is empty for non-choice fields. `visible-when` is null or `{field-id, option-id}`. Labels are trimmed with whitespace collapsed. Accept entries are lowercased, dot-prefixed and de-duplicated in first-seen order. Field order follows the page: standard fields, then custom questions, then uploads. Output is deterministic - replaying the same page yields a deep-equal snapshot.

## Expected-snapshot check

Pass `{expected}` (a previous snapshot) to pin a replay. Option identity is checked first: if any field's option ID set differs from the expected snapshot, the read is rejected with `option-id-changed`, even when all labels are identical. A label change under an unchanged ID is `option-label-changed`. Posting, field-set, kind, type, label, required, visible-when or accept drift is `snapshot-drift`. Option order alone is not drift.

## Stable error codes

- `invalid-page` - malformed page (missing posting/field/question/option identity, non-boolean required, unknown type, options on a non-choice field, dangling visible-when).
- `duplicate-field-id`, `duplicate-option-id`
- `invalid-expected-snapshot`
- `option-id-changed`, `option-label-changed`, `snapshot-drift`

Errors carry `code` and, where relevant, `field-id`.

## Tests

`node --test modules/forms/greenhouse/greenhouse.test.mjs` - synthetic pages and injected readers only; no live browser or network.
