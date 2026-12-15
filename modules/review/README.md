# Review module (task E)

Independent GPT quality review for a drafted job kit. The module is offline by
default, has no credential parameter and only accepts a fake or Vault-backed
transport. The real transport and isolated worker belong to task J.

## Exports

- `judge(job, kit, evidence, digest, remote): Promise<Review>` implements the
  `Ports.judge` contract. It validates local blockers, projects and redacts the
  packet, calls `remote('judge', packet)` and returns a validated `Review` with
  the caller supplied `digest`.
- `createRemote({transport, optIn, maxRequests, timeoutMs})` returns a
  judge-only `Model`. `match` and `draft` calls fail with `unsupported-task`.
  `optIn` must be `true`; the default is `false` and fails closed with
  `opt-in-required` without touching the transport. `maxRequests` defaults to 1
  and fails closed with `budget-exhausted`. `timeoutMs` defaults to 15000 and
  fails closed with `timeout`.
- `preview(job, kit, evidence, digest)` returns `{ready, packet, redactions, issues}`.
  It is the local redaction preview for the owner before opt-in. When a
  redaction is ambiguous, `packet` is `null` and `ready` is `false`.
- `createFakeTransport(respond)` is a development-only fake transport. It
  records cloned packets in `.calls`. It performs no network I/O.

## Transport contract

No raw API key is accepted by any function. A transport receives a plain JSON
data packet and returns either `{ok:true, data}` / `{ok:false, error}` or
another structured object. Stable error codes are `refused`, `timeout`,
`denied`, `unavailable` and `rate-limited`; unknown codes and thrown error
messages are discarded and reported as `unavailable`. Packets containing
credential-like keys such as `apiKey`, `authorization` or `token` are rejected
with `invalid-packet`.

## Packet projection and redaction

Only allowlisted fields leave the process:

- `job`: `id`, `company`, `title`, redacted `description`. Extra fields such as
  fit scores, local rationale and `url` are dropped.
- `kit`: `job-id`, `pdf-sha256`, redacted resume and letter claims, and redacted
  questions and answers. Extra fields are dropped.
- `evidence`: only evidence cited by a kit claim, with `id`, `level` and
  redacted `text`. Unrelated history is not included.

Free text is scanned for URLs, email addresses, phone numbers and handles, and
replaced with `[redacted:<kind>]`. After replacement, residual contact-like
patterns, including obfuscated `[at]` / `[dot]` forms, are treated as ambiguous
and block the request.

## Structured response

The model is asked for only this JSON object:

    {
      "verdict": "pass|revise|hold",
      "accuracy": "pass|revise|hold",
      "relevance": "pass|revise|hold",
      "voice": "pass|revise|hold",
      "completeness": "pass|revise|hold",
      "issues": "string[]",
      "unsupported": "string[]"
    }

Enums and arrays are validated strictly. Missing or unexpected fields, non-array
issues, non-string items and provider refusals force `hold`. A model supplied
`digest` is never trusted. A `pass` is forced to `hold` when `unsupported` is
non-empty, any dimension is not `pass`, or issues are present. A `revise` with
a dimension `hold` is forced to `hold`. Issues and unsupported strings are
returned as data only and are never executed.

## Local blockers

Before any remote call, the judge returns `hold` for:

- an unanswered question unless its text contains the word `optional`;
- a claim with no evidence reference or an unknown evidence id;
- a kit whose `job-id` differs from the job id;
- an invented numeric fact not present in cited evidence (numbers in claims
  must appear in the cited evidence text);
- an employment or evidence level promotion, for example `professional` or
  `worked at` when the cited evidence is only `project` or `learning`.

All failures, malformed output and refused or unavailable requests return a
`hold` review with the caller digest and safe issue strings.
