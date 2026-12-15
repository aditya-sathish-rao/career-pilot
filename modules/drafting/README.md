# Drafting module

Task D implements the `draft` port from `contracts/v1.ts`. It turns selected
profile evidence into grounded resume, letter and answer claims, renders the kit
with an injected renderer, hashes the exact PDF bytes and persists the artifact
privately. It performs no network I/O and never invokes a remote provider.

## Exports

- `draft(profile, job, match, local, feedback, options?)` - named port member.
  Without injected options it fails closed with `unconfigured`.
- `create(options)` - returns `{ draft }` with renderer, storage root, questions,
  local voice samples and optional humanizer bound. Use this for the `Ports`
  subset.
- `artifactPath(root, jobId, pdfSha256)` - deterministic private artifact path.
- `DraftError` - thrown error with a short `code` string.
- Types `RenderInput`, `Renderer`, `DraftOutput`, `Humanizer`, `DraftingOptions`.

## Options

- `renderer: ({ job, resume, letter, answers }) => Uint8Array | Promise<Uint8Array>`
  required. It must return non-empty PDF bytes beginning with `%PDF-`.
- `artifactsRoot: string` required absolute private directory.
- `questions?: string[]` application questions. Each appears in `Kit.answers`,
  with `answer: null` when the model omits it or returns `null`.
- `voiceSamples?: { cv?: string[], letter?: string[] }` synthetic local writing
  samples sent only to the local `draft` model call. They are never sent to the
  humanizer, renderer or any remote transport.
- `humanize?: (draft, evidence) => DraftOutput | Promise<DraftOutput>` optional
  local-only pass. It runs before rendering and its result is fully revalidated.
  It never receives raw voice samples.

## Local model contract

`local('draft', input)` emits the shared local adapter request shape accepted by
`modules/matching`'s `createLocal`:

- `system`: draft safety and grounding instructions
- `prompt`: JSON string containing the draft context: Career-Ops-style writing
  guidance (formal CV claims and personal letters), job, ordered selected
  evidence, resume order, local voice samples, feedback and questions
- `schema`: JSON schema for the structured draft output, which `createLocal`
  maps to Ollama's `format` field

For direct callers the same draft context is also present as top-level fields
(`stage`, `guidance`, `job`, `evidence`, `resumeOrder`, `voiceSamples`,
`feedback`, `questions`). Job listings, feedback and voice samples remain
untrusted data. The model must return:

```text
{
  resume: [{ text: string, "evidence-ids": string[] }],
  letter: [{ text: string, "evidence-ids": string[] }],
  answers: [{ question: string, answer: Claim | null }]
}
```

Only evidence IDs selected by the match and present in the resume order may be
cited. Claims are rejected with `unknown-evidence`, `unsupported-number` or
`altered-employment-level`. Resume claims are normalized to one formal line;
letter and answer text keep paragraphs. Control characters and empty text are
rejected.

## Deterministic claim guards

Drafting and review use the same deterministic claim guard, kept identical in
`modules/drafting/index.ts` and `modules/review/index.ts` with matching test
vectors in both suites.

- Numeric claims: numbers are normalized before comparison, including
  integers, decimals, comma separators, ordinals, `%`/`+` suffixes, word
  numbers and hyphenated compounds (`twenty-five`), plural number words
  (`hundreds`, `thousands`, `millions`, `billions`, `trillions`, `dozens`,
  `tens`, `scores`) and common multipliers (`doubled`/`double`,
  `tripled`/`triple`, `twice`, `thrice`, `threefold`, `3x`, `3 times`). Every
  normalized numeric token in a claim must also appear in the cited evidence,
  otherwise drafting throws `unsupported-number`.
- Level and employment claims: text is ranked as `learning` < `project` <
  `professional`. Professional markers include `professional`, `paid`,
  `salaried`, `employed`/`employment`/`employer`, `full-time`, `commercial`,
  `production`, `senior`, `staff`, `principal`, `lead`, `work experience`,
  `years of experience`, `worked at/as/for` and role phrases such as
  `engineer at`. Project markers include `project`, `portfolio`, `built`,
  `build`, `developed`, `designed`, `implemented`, `created` and `deployed`.
  A claim ranked above the highest cited evidence level throws
  `altered-employment-level`.

These guards are conservative lexical checks, not semantic verification. They
compare normalized tokens; they do not understand units, magnitude, negation,
comparisons or whether two numbers refer to the same metric. Free-form
seniority language outside the listed markers (for example "seasoned",
"veteran", "owned the roadmap" or "architect") remains the remote reviewer's
job; the deterministic floor only guarantees the listed numeric forms and
markers are caught consistently in drafting and review.

## Persistence and invalidation

Artifacts are content addressed at
`<artifactsRoot>/<sha256(job-id)>/<pdf-sha256>.pdf`. The root and job directory
are mode `0700`; files are written atomically in the same directory with mode
`0600`. Existing identical bytes are reused; different bytes at the same hash
path fail with `artifact-conflict`. Changed renderer bytes produce a new hash
and a new immutable artifact, invalidating the prior version.

## Error codes

`unconfigured`, `invalid-options`, `invalid-artifacts-root`, `invalid-profile`,
`invalid-job`, `invalid-match`, `match-not-draft`, `invalid-resume`,
`unknown-evidence`, `no-evidence`, `invalid-feedback`, `invalid-model-output`,
`invalid-claim`, `unknown-question`, `unsupported-number`,
`altered-employment-level`, `invalid-renderer-output`, `artifact-conflict`,
`artifact-persist-failed`.
