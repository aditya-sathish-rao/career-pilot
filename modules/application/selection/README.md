# Selection (W5-S)

`selectFacts(requirements, verifiedProfile)` ranks verified evidence by
requirement with deterministic tie breaks. Pure, offline, no models.

## Shapes

- Requirement: `{id, text, required, level?}` where `level` is
  `learning | project | professional` (default `professional`).
- VerifiedProfile: `{facts: VerifiedFact[]}`. A fact carries `id`,
  `source-digest`, `range` (half-open UTF-8 byte range `{start, end}`),
  `excerpt`, `category` (`learning | project | professional`),
  `organization`, `dates` (`{start, end}`) and `verification`.
- Result: discriminated `{decision: 'ready' | 'hold', selections, gaps}`.
  `selections` has one entry per requirement, in input order, as
  `{'requirement-id', 'fact-ids'}`. `gaps` entries are
  `{'requirement-id', code, required}` with code `mandatory-gap` (required)
  or `optional-gap` (preferred). `decision` is `hold` iff any gap is
  mandatory, so a caller can hold and continue to the next opening.

## Rules (ticket owner's literal choices)

- Only facts with `verification` `owner-verified` or `verified` are
  eligible. Both denote the owner-verified state: `verified` is assigned
  only by the explicit owner verification step (W1-E verifyFact),
  and `owner-verified` is the equivalent state from the desktop schema.
  `proposed`, `pending`, `rejected` and `unverified` facts never satisfy a
  requirement; only owner verification promotes a proposed fact.
- Level hierarchy `learning < project < professional`: a fact satisfies a
  requirement only at or above the requirement's level. Project work
  cannot satisfy professional tenure; professional work can satisfy a
  project-level requirement.
- Topic match is lexical term overlap between the requirement text and the
  fact excerpt, ignoring a fixed grammar/stopword set (words such as
  `experience`, `years`, `professional`). Facts may jointly cover one
  requirement. A requirement with no content terms (pure tenure, e.g.
  "5 years of professional experience") is satisfied by the eligible fact
  at or above the required level, with the smallest id as the tie break.
- Ranking of supporting facts: most matched terms first, ties broken by
  fact `id` ascending. Output is identical for any input fact order.
- Validation at the boundary throws a coded error (`invalid-requirement`,
  `invalid-profile`, `invalid-fact`, `duplicate-requirement-id`,
  `duplicate-fact-id`). A fact's excerpt byte length must equal its
  half-open `range` (`end - start`), and its digest, organization and
  dates must be non-empty.

## Tests

`node --test modules/application/selection/*.test.mjs` - synthetic inputs
only; includes the project-vs-professional-tenure regression.
