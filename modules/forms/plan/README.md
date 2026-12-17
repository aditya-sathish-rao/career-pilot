# W6-P forms/plan

Shared pure planner for assisted application forms. `planFill` emits only
approved field assignments and hashes of approved files, derived from an
approved kit against a form snapshot. It never plans a submission action,
never invents a value, and rejects unapproved values instead of planning
them. There is no browser, provider reader or pipeline code here: the
planner is a pure function of its two (or three) inputs and is
deterministic on replay.

## Export

- `planFill(snapshot, approvedKit)` - derive operations from the kit.
- `planFill(snapshot, approvedKit, proposed)` - validate proposed
  operations against the kit and emit only the identical approved subset.

Both arguments are untrusted input. Snapshots are accepted only through
the W6-C parser (`parseForm` in `../contracts/index.ts`) and kits only
through the W5-C parser (`parseKit` in `../../application/contracts/index.ts`);
their stable error codes propagate unchanged. The kit is "approved" only
insofar as its answers stage is `ready` and every answer carries
`owner-decision: approved`; the planner does not re-decide approval. The
kit `job-id` must equal the snapshot `job-id`.

## Plan record

```json
{
  "schema-version": 1,
  "job-id": "job-1",
  "provider": "greenhouse",
  "snapshot-digest": "<64 lowercase hex, W6-C digestForm of the snapshot>",
  "file-sha256": "<64 lowercase hex, the kit pdf-sha256>",
  "expected-fields": [{"field-id": "full-name", "option-ids": []}],
  "operations": [
    {"kind": "fill", "field-id": "full-name", "value": "Ada Synthetic"},
    {"kind": "upload", "field-id": "resume", "file-sha256": "<kit pdf-sha256>"}
  ]
}
```

Operations are only `fill` (`{kind, field-id, value}`) and `upload`
(`{kind, field-id, file-sha256}` - the hash of the approved file only; the
planner never invents a file name or bytes). Operations are emitted in
snapshot field order. `expected-fields` mirrors every snapshot field with
its stable option IDs, so a browser stage can detect drift. There is no
submit, click or navigate operation.

## Derivation rules (no proposed input)

- One `fill` per approved kit answer, in snapshot order. Fields with no
  approved answer (required or optional) are omitted, never invented.
- One `upload` per visible `file` field, carrying exactly the kit
  `pdf-sha256`. A text answer targeting a file field is rejected.
- Choice fields (`select`, `radio`, `multiselect`) must receive a snapshot
  option ID. For `multiselect` the single approved string value is one
  option ID. `checkbox` values must be `true` or `false`.
- A field with `visible-when` is planned only when its condition field is
  itself visible and its approved answer selects the required option
  (transitively). An approved answer for a hidden field is rejected.
- Unsupported snapshot field types are never planned; an approved answer
  targeting one is rejected. A `submit`/`button` field is a submission
  action and is rejected as such.

Any unapproved answer rejects the whole plan; no partial plan is emitted.

## Proposed mode

`proposed` is an array of operations in the same shape as the output.
Each proposed `fill` must be identical to an approved answer for that
field; each proposed `upload` must target a file field and carry exactly
the kit `pdf-sha256`. Accepted operations are emitted in snapshot order
regardless of proposed order, so replay is order-independent. Duplicate
proposed fields, malformed operations and extra keys are rejected.

## Stable error codes

Thrown as `Error` with a `code` property, in addition to every W6-C/W5-C
parser code:

- `job-id-mismatch` - kit and snapshot name different jobs.
- `kit-not-ready` - the kit answers stage is held, not ready.
- `unapproved-value` - needs-owner answer, value not approved for the
  field, choice value not a snapshot option ID, checkbox value outside
  `true`/`false`, text value for a file field, or proposed value/hash
  differing from the approved one.
- `unknown-field` - answer or proposed operation names no snapshot field.
- `unsupported-field` - approved answer targets an unsupported field type.
- `field-not-visible` - approved or proposed assignment targets a field
  hidden by its `visible-when` condition.
- `duplicate-field-assignment` - two proposed operations for one field.
- `invalid-proposed-operation` - proposed operation is malformed.
- `unsupported-operation` - proposed kind is not fill or upload;
  submission kinds are rejected as `submission-action-rejected`.
- `submission-action-rejected` - a submit operation, a kind containing
  `submit`, or any assignment targeting a submit/button field. Submission
  can never be planned.

Tests: `node --test modules/forms/plan/*.test.mjs` (synthetic snapshots
and kits only; no browser, network, credentials or real forms).
