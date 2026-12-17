# Portal bridge

`planAppend` validates a candidate portal addition against the pinned
`portals.yml` format and returns a plan plus a rollback snapshot. It
proposes additions only: it never runs the upstream resolver, never
touches the network, and writes nothing unless the injected filesystem
helper is asked to apply a valid, changed plan.

The pinned format mirrors the existing writer in
`modules/deployment/discovery/portals.ts`: exactly one bare
`tracked_companies:` header, LF endings, simple two-space block lists
(`  - name: ...` entries with `    key: value` continuations), scalar
values in plain, single-quoted or JSON double-quoted form, and
additions rendered as name/provider/careers_url/enabled blocks.
Anything outside that subset is held for manual review, not rewritten:
that includes quoted, explicit-key or BOM-prefixed header spellings,
malformed or duplicate headers, non-mapping top-level preamble lines,
non-plain YAML scalars such as tags, anchors, aliases, block or flow
collections, and any surrogate escape in a double-quoted scalar.

## API

```ts
planAppend({original, candidate}) -> AppendPlan
appendPortalFile({path, candidate, readFile, writeFile}) -> AppendPlan
```

- `original`: current `portals.yml` text (untrusted).
- `candidate`: `{name, provider, careers_url, enabled?}` (untrusted).
  Only those fields are allowed. `provider` may be `greenhouse`, `gh`
  (canonicalized to `greenhouse`), `lever` or `ashby`; the URL host must
  belong to the same provider and is canonicalized to
  `origin + '/' + slug`, so a job URL under a board collapses onto the
  board. `enabled` defaults to `true`.
- `readFile(path)` / `writeFile(path, text)`: injected filesystem
  boundary (sync). `appendPortalFile` reads the current bytes, plans,
  and performs exactly one write only when the plan is `added`.

## Plan shape

```ts
{
  status: 'added' | 'duplicate' | 'invalid',
  changed: boolean,              // true only for 'added'
  before: string,                // original bytes, always
  after: string,                 // planned bytes; === before unless 'added'
  addition: string | null,       // rendered block, or null
  issues: string[],              // stable codes below; [] unless 'invalid'
  snapshot: {
    before: string,              // rollback content: restore these bytes
    'before-sha256': string,     // SHA-256 of before
    'after-sha256': string,      // SHA-256 of after
  },
}
```

Insertion point is the end of the `tracked_companies:` body, before the
next top-level section. The rendered addition is literally:

~~~text
  - name: "Luna Labs"
    provider: lever
    careers_url: "https://jobs.lever.co/luna"
    enabled: true
~~~

## Behavior

- **Valid addition** (`added`): `after` is the original with the block
  inserted, the snapshot carries the original bytes and both digests,
  and the file helper writes `after` exactly once. The planned bytes
  are re-validated against the pinned format before the plan returns.
- **Duplicate** (`duplicate`): same board key (`provider:slug`),
  resolved from the existing entry's `careers_url` the same way the
  desktop consumer does, so job and padded URLs collapse onto their
  board. Adds nothing, `after === before`, no write. Replaying an
  applied append therefore converges (idempotent).
- **Invalid** (`invalid`): failed validation retains the original bytes
  unchanged and writes nothing. A same-name entry for a different board
  is held as `duplicate-name`, not appended.

Stable issue codes: `invalid-options` (thrown, malformed top-level
arguments only), `invalid-original`, `missing-tracked-companies`,
`multiple-tracked-companies`, `unsupported-layout`,
`invalid-candidate`, `candidate-extra-field`, `invalid-name`,
`invalid-enabled`, `unsupported-provider`, `invalid-careers-url`,
`provider-url-mismatch`, `duplicate-name`.

Boundary rules: candidate and file text are untrusted data - names and
URLs with control characters (including C1 and Unicode line separators)
or unpaired surrogates, non-https URLs, URLs with credentials or ports,
unknown providers, provider/host mismatches and extra candidate fields
are all held. Output is deterministic for identical inputs; no clock,
network or live config is consulted.

## Tests

```sh
node --test modules/deployment/portal-bridge/*.test.mjs
```

All tests use synthetic portal files and an in-memory fake filesystem;
no live network or real config.
