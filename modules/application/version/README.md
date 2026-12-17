# W5-V application version (canonical v2 manifest)

Binds a validated W5-C v2 kit and its approval context into one immutable
manifest digest. Builds on the W5-C contract (`../contracts/`): kit parsing,
canonical JSON and the kit-level digest stay single-sourced there; this
module adds the manifest layer the approval actually binds to. The v1
interfaces in `contracts/v1.ts` are unchanged.

## Exports (`index.ts`)

- `buildManifest(input)` - validate builder input, return the `Manifest`.
  A built manifest is also valid input (idempotent replay), but manifest-shaped
  input must carry every required manifest field (only `pdfBytes` is optional)
  and its derived fields must recompute or the build fails.
- `parseManifest(input)` - validate a manifest as untrusted input.
- `digestKit(input)` - SHA-256 hex of the canonical v2 manifest built from
  builder input (or replayed from a built manifest).
- `manifestDigest(manifest)` - SHA-256 hex of a validated manifest.
- `canonicalJson(value)` - re-exported from W5-C (sorted keys, array order
  preserved, finite safe integers only).
- `sha256Hex(data)`, `pdfSha256(pdfBytes)` - SHA-256 over strings (UTF-8)
  or exact bytes; `pdfSha256` rejects empty/non-byte input.

## Manifest fields

| Documented requirement | Manifest path |
| --- | --- |
| Explicit schema version | `schema-version` (`2`) |
| Opening identity | `opening-id` |
| Opening content hash | `opening-sha256` (caller-supplied, e.g. via `sha256Hex`) |
| Selected source hashes | `selected-sources[]` (`source-id`, `sha256`; ids unique) |
| Selected fact hashes | `selected-facts[]` (`fact-id`, `sha256`), derived by hashing the canonical `{id, text}` of each kit fact, in kit order |
| Policy version | `policy-version` |
| Template versions | `template-versions` (`resume`, `letter`) |
| Draft and answers | `kit.draft`, `kit.answers` (validated W5-C stages) |
| Letter | `letter[]` claims (`text`, `fact-ids` bound to kit facts) |
| Form snapshot digest | `form-snapshot-digest` (64 hex, or `null` - document review only) |
| Hash of exact PDF bytes | `pdf-sha256` (= `kit.pdf-sha256`; if `pdfBytes` is supplied it must hash to it) |
| Whole-kit binding | `kit` (validated W5-C kit) and `kit-digest` (W5-C `digestKit`) |

Digest: SHA-256 over UTF-8 canonical JSON of the manifest. Object key
reordering preserves the hash; array reordering changes it; one changed PDF
byte changes `pdf-sha256` and therefore the digest. Volatile display keys
(`display-timestamp`, `created-at`, `updated-at`, `timestamp`, `at`) are
stripped recursively before validation - the same set W5-C strips.

## Errors (stable `code` on `Error`)

`extra-field`, `invalid-record`, `unknown-schema-version`,
`dangling-fact-id`, `dangling-requirement-id`, `unsupported-value` (from
W5-C / this module's boundary),
plus `pdf-hash-mismatch` (supplied `pdfBytes` do not hash to the kit's
`pdf-sha256` - a stale kit hash is rejected, never silently replaced) and
`manifest-mismatch` (a manifest's `selected-facts`, `kit-digest` or
`pdf-sha256` does not recompute from its kit).

## Golden vectors

`fixtures/golden.json` pins two synthetic vectors (a ready kit with a form
snapshot, and held stages without one): the builder input (`pdfBytes`
base64-encoded), the exact canonical JSON, the manifest digest and the kit
digest. The test recomputes all three from the input; the digests were also
cross-checked outside Node by re-canonicalizing with sorted keys and
hashing the UTF-8 bytes.

## Scope

No filesystem, clock, network or model access: pure functions over injected
values. Persisting the manifest, appending decision events and verifying
artifact hashes on restart belong to the pipeline (W5-I).
