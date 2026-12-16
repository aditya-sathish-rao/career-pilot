# Application render module

Task W5-PDF implements `renderKit`: it produces private PDF bytes and
extracted text from a grounded draft through an injected renderer, verifies
the result, and holds on overflow, extraction mismatch or missing glyphs.
It performs no network I/O, invokes no real PDF tooling and writes nothing
on the render path. Persistence is a separate ready-only step
(`publishKit`). Appending the decision event under lock and manifest
composition belong to the pipeline (W5-I / W5-V), not this module.

## Exports

- `renderKit(draft, renderer)` - async; returns a discriminated result.
- `create({ renderer })` - returns `{ renderKit }` with the renderer bound;
  fails closed with `unconfigured` when no renderer is injected.
- `publishKit(ready, artifactsRoot)` - publishes a ready result's PDF
  privately and atomically; throws `RenderError` otherwise.
- `artifactPath(root, jobId, pdfSha256)` - deterministic private path
  `<root>/<sha256(jobId)>/<pdfSha256>.pdf`.
- `RenderError` - thrown error with a short `code` string (publish path).
- Types `RenderDraft`, `Renderer`, `RenderOutput`, `RenderReady`,
  `RenderHeld`, `RenderResult`, `RenderOptions`, `PublishResult`, `HoldCode`.

## Inputs

`draft` is untrusted data at the boundary and is validated before use:

```text
{
  "job-id": string,
  resume: [{ text, "evidence-ids": string[] }],
  letter: [{ text, "evidence-ids": string[] }],
  answers?: [{ question, answer: Claim | null }]
}
```

`"evidence-ids"` may be omitted (treated as `[]`) but when present every
entry must be a non-empty string. Repeated `"evidence-ids"` entries are
preserved as given. Claim text must be non-blank and free of control
characters except ordinary whitespace (tab, line feed and carriage return).
At least one resume or letter claim is required. `answers` may be omitted
(treated as `[]`).

`renderer(draft)` is always injected and receives a deep clone, so it
cannot mutate the kit. It returns:

```text
{
  pdfBytes: Uint8Array,           // non-empty, begins with %PDF-
  extractedText: string,
  overflow?: boolean,
  missingGlyphs?: string[]
}
```

## Results and hold codes

Ready: `{ status: 'ready', kit, pdfBytes, extractedText }` where `kit` is
the `Kit` from `contracts/v1.ts` (`job-id`, `resume`, `letter`, `answers`,
`pdf-sha256`) and `pdf-sha256` is the SHA-256 hex of the exact PDF bytes.
The kit carries no timestamps or other volatile fields, so replaying the
same draft through the same renderer output yields an identical kit.

Held: `{ status: 'held', code, message }` with one of these stable codes,
checked in this order:

- `invalid-draft` - the draft failed boundary validation.
- `invalid-renderer-output` - no renderer injected, output is not PDF
  bytes plus extracted text, or the bytes are empty / not `%PDF-`.
- `renderer-failure` - the renderer threw or rejected.
- `layout-overflow` - the renderer reported layout overflow.
- `missing-glyphs` - the renderer reported missing glyphs, or the
  extracted text contains U+FFFD (replacement character) or U+25A1 (tofu).
- `extraction-mismatch` - the extracted text is empty, or a resume, letter
  or answer claim does not appear in it verbatim after whitespace
  normalization (every whitespace run collapses to one space, so PDF line
  breaks do not count as a mismatch).

A held result carries no kit or bytes, so it can never be published.

## Publishing

`publishKit` accepts only a ready result with a non-empty `job-id`,
non-empty `%PDF-` bytes, and a kit hash equal to the SHA-256 of those bytes,
and requires an absolute `artifactsRoot`. It creates the root and job
directories with mode `0700`, stages the PDF in a temp file in the
destination directory (same volume) with mode `0600`, and publishes with an
atomic same-volume hard link. The destination is immutable: replaying
identical bytes returns the existing path without rewriting it, and
different bytes under an existing hash path throw `artifact-conflict` and
leave the existing file untouched. Rendering failures write nothing, so
they never mutate existing approved artifacts. It throws `RenderError` with
`not-ready`, `invalid-kit`, `hash-mismatch`, `invalid-artifacts-root`,
`artifact-conflict` or `artifact-persist-failed` on failure. This module
owns private PDF path and persistence for the application pipeline; the
existing v1 `artifactPath`/`persistArtifact` in `modules/drafting` stay
unchanged for compatibility.
