# Judge (W7-J)

`judgeDraft` isolates optional external (DeepSeek) review behind redaction and
explicit opt-in. Manual review remains the default: with no opt-in it makes
zero transport calls. This module never performs network I/O itself - the
caller injects a transport (a fake in tests and development; a real
Vault-backed transport is owned outside this repo, see
`docs/automic-vault.md`). No credential parameter exists here.

## API

`judgeDraft(job, kit, evidence, digest, options)` takes the v1 `Job`, `Kit`,
cited `Evidence[]` and caller digest (same order as `Ports.judge`), plus:

- `transport` - injected fake/real transport receiving one redacted packet
  (shape defined by `modules/review`). Required only when `optIn` is `true`.
- `optIn` - explicit opt-in, default `false`.
- `required` - default `false`. When `true`, a disabled judge holds instead
  of returning the manual default, so a required review is never silently
  downgraded to manual.
- `timeoutMs` - default `15000`; must be a finite positive number.

It returns a `JudgeOutcome`:

```ts
{
  status: 'pass' | 'revise' | 'hold' | 'manual',
  code: JudgeCode,
  review: Review | null,   // null only for the manual (disabled) outcome
  redactions: {field, kind}[]
}
```

## Behavior

- Disabled (default): zero transport calls. Optional review returns
  `manual` / `judge-disabled` with `review: null`. Required review returns
  `hold` / `judge-required-unavailable`.
- Enabled: at most one transport call per invocation. The packet is built by
  `modules/review` `preview`: only allowlisted, redacted final kit content
  (plus job id/company/title and cited evidence) leaves the boundary; URLs,
  emails, phone numbers and handles become `[redacted:<kind>]`. If the
  packet is not ready (local blockers, ambiguous/obfuscated contact data,
  mismatched job id, invalid input) the call holds with
  `judge-packet-held` before any transport call.
- A malformed remote result (non-object, missing/unexpected fields, bad
  enums, non-string arrays) holds with `judge-malformed-result`. Timeout
  holds with `judge-timeout`; denial with `judge-denied`; refusal with
  `judge-refused`; any other transport failure with `judge-unavailable`.
  Raw transport error text is never propagated. A failure never upgrades to
  `pass` - manual review remains the fallback the caller chooses, never a
  silent downgrade of a required review. Model-supplied issue strings that
  match the reserved local-failure markers (`malformed review output:`,
  `review refused`, `review unavailable: <code>`) are prefixed with
  `model note: ` before classification, so remote issues cannot spoof local
  failure codes.
- Valid results keep their verdict: `review-pass`, `review-revise`,
  `review-hold`. The caller-supplied digest is preserved; model-supplied
  digests are ignored.
- Stateless and deterministic: replaying the same input against the same
  fake transport yields an identical outcome, one call per invocation.

## Stable codes

`judge-disabled`, `judge-required-unavailable`, `judge-invalid-options`,
`judge-packet-held`, `judge-malformed-result`, `judge-timeout`,
`judge-denied`, `judge-refused`, `judge-unavailable`, `review-pass`,
`review-revise`, `review-hold`.

## Verify

```sh
node --test modules/operations/judge/*.test.mjs
npm test
```
