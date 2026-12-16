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

- an unanswered question unless its text contains the word `optional` and is not marked
  `not optional` (any case, spacing or punctuation);
- a claim with no evidence reference or an unknown evidence id;
- a kit whose `job-id` differs from the job id;
- an invented numeric fact not present in cited evidence. Review uses the same
  deterministic numeric guard as drafting: digit forms (including decimals,
  comma separators, ordinals and `%`/`+` suffixes), word and hyphenated numbers,
  plural number words (`hundreds`, `thousands`, `millions`, `billions`,
  `trillions`, `dozens`, `tens`, `scores`) and common multipliers
  (`doubled`/`double`, `tripled`/`triple`, `twice`, `thrice`, `threefold`,
  `3x`, `3 times`) are normalized and must appear in the cited evidence;
- an employment or evidence level promotion using the same lexical ranking as
  drafting (`learning` < `project` < `professional`). Professional markers
  include `professional`, `paid`, `salaried`, `employed`/`employment`/`employer`,
  `full-time`, `commercial`, `production`, `senior`, `staff`, `principal`,
  `lead`, `work experience`, `years of experience`, `worked at/as/for` and role
  phrases such as `engineer at`. Project markers include `project`, `portfolio`,
  `built`, `build`, `developed`, `designed`, `implemented`, `created` and
  `deployed`.

The deterministic guards are conservative lexical and token checks, not
semantic verification. They compare normalized tokens and listed markers, so
they do not understand units, magnitude, negation, comparisons, or whether two
numbers refer to the same metric. Free-form seniority wording outside the listed
markers (for example "seasoned", "veteran", "owned the roadmap" or "architect")
remains the remote model's job. The deterministic floor is identical in
drafting, review and the runner, and any local issue still forces `hold` even when the
remote model returns a valid `pass` verdict. The runner enforces the same floor through its own
draft-output validation, so an unsupported claim is held before it can reach human review in
manual mode, where no judge call runs.

All failures, malformed output and refused or unavailable requests return a
`hold` review with the caller digest and safe issue strings.
