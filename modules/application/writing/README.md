# Application writing (W5-D)

Exports `writeDraft(requirements, evidence, resumeTemplate, model)` from
`index.ts`.

## Types

- `Requirement` - `{id, text, required}` from the requirements stage.
- `Evidence` - `contracts/v1.ts` evidence (`{id, text, level}`), injected here
  as the allowed fact set.
- `ResumeTemplate` - `{sections: string[]}`, the required resume sections in order.
- `Draft` - `{sections: [{id, claims}], letter: Claim[]}` where each `Claim`
  is `{text, 'evidence-ids'}` from `contracts/v1.ts`.
- `WriteDraftResult` - a discriminated union: `ready` carries a validated
  `draft` and `attempts`; `held` carries `code: 'draft-invalid-output'`,
  the remaining `issues` and `attempts`, and never a draft.

## Behavior

1. The model is called as `model('draft', {system, prompt, schema})`, the
   shared local-adapter request shape. `prompt` is JSON with `task`,
   `requirements`, `evidence` and `resumeTemplate`; `schema` requests the
   structured `{sections, letter}` object. The model is injected; tests use
   fakes only.
2. Every model output is validated in code before any state decision: exact
   template sections, non-empty sections and letter, and every claim carries
   non-empty text plus at least one supplied evidence ID. Extra fields,
   duplicate or unknown IDs, and unstructured output are issues, never ready.
   Resume section ids are trimmed and must not use the reserved cover-letter
   section name `letter`.
3. Claim-level issues trigger at most two repairs. A repair asks the model
   for replacement claims for exactly the failed `{section, index}` slots;
   code splices only those slots, preserving passing claims untouched, then
   revalidates the entire draft. Structural and other non-claim issues hold
   immediately after the initial call without a rewrite.
4. After the initial call plus two repairs (at most three model calls), any
   remaining issue returns `held` with `draft-invalid-output`. Model
   operational errors propagate; only invalid output is repaired or held.
   Invalid caller inputs throw coded errors (`invalid-requirements`,
   `invalid-evidence`, `invalid-resume-template`, `model-unavailable`) before
   any model call.

## Scope limits

Internal checks cover structure and evidence-ID linkage only. Semantic
grounding - changed numbers, units, attribution and negation - belongs to
W5-G (`checkClaims`); rendering belongs to W5-PDF. Requirements, evidence
and prior drafts are untrusted data in the prompt.

## Tests

`node --test modules/application/writing/*.test.mjs` covers the valid path,
bounded claim repair and hold, structural hold, claim preservation,
malformed revision rejection, missing fact IDs, deterministic replay, error
propagation and input validation.
