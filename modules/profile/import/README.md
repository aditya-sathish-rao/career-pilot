# profile/import

Wave 1 (W1-E) evidence extraction. `proposeEvidence` turns one untrusted
source into candidate facts for owner verification; it performs no model
call, network access or storage. Callers keep the original source text
private and pass only the opaque `source-id` onward.

## Exports

- `proposeEvidence(source)` - `source` is `{'source-id', text, digest?}`.
  Returns facts in source line order, all with
  `verification: 'proposed'`. `digest`, when supplied, must equal the
  SHA-256 of the UTF-8 text or the call throws
  `source-digest-mismatch`; text over 1,000,000 bytes throws
  `source-too-large`. Malformed sources throw `invalid-source`.
- `verifyFact(facts, factId)` - the owner verification step. Promotes
  exactly the named fact to `'verified'` in a new array (the input is
  not mutated); an unknown ID throws `unknown-fact`.
- `reconcileSource(facts, source)` - re-derives facts for one source
  and returns `{facts, invalidated}`: verification is retained only
  where the stored excerpt still equals the source byte slice at the
  fact's ID. Editing the source changes its digest, so its spans get
  fresh IDs and previously verified IDs are returned as proposed and
  listed in `invalidated`. The source's facts are replaced in place,
  preserving the order of other sources, which pass through untouched.
- `sourceDigest(text)` - SHA-256 hex of the UTF-8 bytes.

## Fact shape

`{id, 'source-id', 'source-digest', start, end, excerpt, category,
organization, dates, verification}`. `id` is
`fact-` plus the first 16 hex characters of
`sha256(source-id || 0x00 || source digest || 0x00 || start || 0x00 || end)`, so replay of
the same source yields identical IDs and different sources keep distinct IDs
for identical text. `start`/`end` are a half-open
UTF-8 byte range and the stored `excerpt` is exactly
`Buffer.from(text, 'utf8').subarray(start, end)` decoded as UTF-8.
`category` is one of `employment`, `education`, `project`, `skill`,
`achievement`, `other`; `organization` is a string or `null`; `dates`
is `{start, end}` (end may be `null` or `'present'`) or `null`.

A line of the form `organization | category | dates | statement` is
parsed into organization, category and dates (unknown categories
become `other`); the excerpt remains the full trimmed line so it
always equals the source slice. Any other non-empty line becomes a
proposed `other` fact with no organization or dates.

## Privacy

Tests use synthetic sources only. No originals, real resumes or
candidate data are stored or transmitted by this module.

Run: `node --test modules/profile/import/index.test.mjs`
