# Discovery digest (W4-D)

Private digest for uncertain discovery leads. `buildDigest` groups leads by
opening and records private dismissals. Uncertain leads appear only here -
this module never produces applications and never runs a scanner, model, or
network call.

## API

```js
import {buildDigest, create, openingKey} from './index.ts'

// Pure, synchronous grouping with an explicit dismissed set:
const digest = buildDigest(leads, {dismissed: ['opening:lever:luna:1']})

// Stateful port with persistent private dismissals (file store under root,
// or an injected store with read()/write(state) for tests and composition):
const port = create({root: '/private/state'})
await port.dismiss(openingKey(lead))   // or dismiss(lead), dismiss(key)
const next = await port.digest(leads)  // alias: port.buildDigest(leads)
const keys = await port.dismissed()    // sorted dismissed opening keys
```

`create({})` throws `invalid-options`. A store shaped other than
`{read, write}` also throws `invalid-options`.

## Lead input

Each lead is untrusted data, validated at this boundary. Recognized fields:
`source`, `source-url` (required, public HTTPS), `employer-url`, `role`,
`observed-at`, and an explicit opening identity in `opening-id`,
`requisition-id`, or `posting-id`. All other fields (including `excerpt`
and `company`) are ignored and never copied to the output. Leads without a
valid `source-url` are skipped and counted as `invalid-leads`; a non-array
argument throws `invalid-leads`.

## Opening identity

`openingKey(lead)` derives one stable key per opening, in this order:

1. `opening:<id>` from the first usable explicit id (`opening-id`, then
   `requisition-id`, then `posting-id`). Usable means trimmed, at most 256
   characters, matching `[A-Za-z0-9][A-Za-z0-9:._/-]*`.
2. `url:<canonical employer-url>` plus `#r:<16 hex>` when a role is present.
   The role contributes only a SHA-256 prefix of its normalized text, so a
   board URL with two roles is two openings while free text stays out.
3. `source:<canonical source-url>` plus the same role suffix, when there is
   no employer URL.

Canonical URLs are HTTPS-only, carry no credentials or port, have a dotted
hostname that is not a local/internal suffix, drop tracking parameters and
fragments. A dismissal hides exactly one opening key: a new requisition
(new explicit id or new posting URL) at the same employer is not hidden.

## Digest output

```
{
  version: 1,
  entries: [{key, sources, 'source-urls', 'lead-count',
             'first-observed-at', 'last-observed-at'}],
  counts: {'input-leads', 'valid-leads', 'invalid-leads', 'duplicate-leads',
           groups, 'visible-groups', 'visible-leads', 'dismissed-groups',
           'dismissed-leads', 'by-source'}
}
```

- Entries are sorted by key; `sources` and `source-urls` are sorted and
  unique; observed times are the min/max valid `observed-at` values (or
  `null`). Shuffling the input yields the identical digest (replay-safe).
- Within a group, leads with the same source and canonical source URL are
  duplicates: they count once in `lead-count` and once in `duplicate-leads`.
- `by-source` counts deduped visible leads per normalized source name
  (valid sources match `[a-z0-9][a-z0-9_-]{0,63}` after lowercasing;
  anything else becomes `unknown`). Source counters stay separate from the
  application pipeline: nothing here counts or creates applications.
- No personal text: `excerpt`, `role`, and `company` values never appear in
  the output.

## Dismissals

`dismiss(keyOrLead)` accepts an opening key string or a lead (whose
`openingKey` is derived). It is idempotent. The state
`{version: 1, dismissed: [...sorted keys]}` is persisted through the
injected store, or by default to `<root>/digest.json` (directory mode
0700, file mode 0600, written atomically via a temp file and rename in the
same directory). A new `create()` over the same root or store sees the
dismissals - they survive restart. Corrupt state throws
`invalid-digest-state` (fail closed) rather than showing dismissed leads.

## Errors

Short stable codes on `error.code` and `error.message`:
`invalid-leads`, `invalid-lead`, `invalid-dismissed`,
`invalid-dismissal-key`, `invalid-digest-state`, `invalid-options`.

## Tests

```sh
node --test modules/discovery/digest/*.test.mjs
```
