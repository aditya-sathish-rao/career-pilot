# Offline runner (task I)

Coordinates the Wave 1 modules offline: compile the profile plan, scan jobs sequentially,
match, draft and persist immutable artifacts, enter manual review or opt-in judge review,
queue and deliver notifications with receipts, and release the run lock in `finally`.

## Exports

- `run(profile, ports, local, remote, store, clock)` - the coordinator. Returns a
  `RunnerResult` with `plan`, `jobs`, `notices`, `checkpoint-path`, `state-root` and
  `artifacts-root`.
- `RunnerError` - short `code` errors for boundary and infrastructure failures.
- `POLICY_VERSION_MANUAL` (`v1-manual`) and `POLICY_VERSION_JUDGE` (`v1-gpt`) - bound into
  the application digest record and artifact.
- Types `RunnerStore`, `RunnerPorts`, `RunnerClock`, `RunnerResult`, `RunnerJobSummary`,
  `RunnerNoticeSummary`, `PendingNotice`.

## Modes

`remote` selects the review mode and never falls back:

- `null` or `undefined`: manual review default. Complete drafts enter `pending-owner`,
  queue a pending notice and break with zero judge or remote calls.
- a `Model` function: explicit opt-in judge review. `ports.judge` runs up to three draft
  attempts (attempt 0, 1, 2) with review feedback forwarded to the local draft port. A clean
  `pass` enters `reviewed` and queues one notice; `revise` before attempt 2 returns to
  `selected` with feedback persisted; `hold`, invalid output or a third `revise` enters
  `held` and clears pending notices. A judge failure holds and never switches to manual.

Any model, drafting or judge error is isolated per job. Only a validated short error code is
recorded as the reason; raw messages, stack text, private details and credentials never reach
history, checkpoints, notices or results. History append, lock and checkpoint failures are
fatal and release the lock.

## Ports and store

`ports` provides `compile`, `scan`, `match`, `draft`, `notify`, `append`, `latest`, optional
`judge` (required for judge mode) and optional `pendingNotices`. When `pendingNotices` is
absent, pending notices derive from `latest` states `pending-owner` and `reviewed`.

`store` is `{root, artifactsRoot}` with absolute private paths, or an absolute string used as
the state root with `<root>/artifacts` as the default artifacts root. `artifactsRoot` must match
the drafting module root so the runner can read the exact rendered PDF bytes. The runner uses
the artifact helpers exported by `modules/history` for canonical digest recomputation and
immutable version storage.

State root layout:

- `run.lock` - exclusive (`wx`) lock with `pid`, `token` and `locked-at`, mode `0600`.
  Removed in `finally` only when the token matches. A stale lock requires manual recovery
  after confirming the worker stopped.
- `checkpoint.json` - atomic private checkpoint with per-job fingerprint, stage, digest,
  attempt, feedback, match, last safe error and notice error.
- `receipts/<sha256(job-id, digest)>.json` - durable delivery receipts, mode `0600`.

Artifact layout (shared with history owner tooling):

- `<artifactsRoot>/<sha256(job-id)>/<pdf-sha256>.pdf` - PDF persisted by drafting.
- `<artifactsRoot>/<sha256(job-id)>/<digest>/application.json` and `kit.pdf` - immutable
  application record and exact rendered bytes, persisted before the `drafted` event.

The digest is SHA-256 of canonical JSON with recursively sorted object keys and preserved
array order over `{version:1, job, kit, evidence, 'policy-version'}`, with exact PDF bytes bound
through `kit['pdf-sha256']`.

## Run behavior

1. Validate store, clock, ports, local model and remote mode. Acquire the exclusive run lock
   and load the checkpoint and pending notices for checkpoint jobs.
2. Compile the plan and scan sequentially. An empty plan (for example Rust disabled) scans
   nothing and makes no model, draft or notification calls.
3. Resume durable stages and skip finished versions (same job fingerprint and finished history
   state). A changed job listing or changed artifact on disk invalidates a pending-owner or
   reviewed version to `selected`; an approved changed version moves to `held`; `applied`
   never reopens automatically.
4. Persist `found`, match, persist `skip`/`hold`/`selected`. Finish the match before drafting.
5. Draft, read the rendered PDF, validate completeness (known cited evidence, job id, no
   unanswered required question, at least one resume claim), persist immutable artifacts, then
   record `drafted`. Incomplete kits or missing artifacts are held.
6. In judge mode review only the cited selected evidence. In manual mode enter `pending-owner`
   without any judge call.
7. Deliver pending notices through the phone port after the job loop, write receipts on
   success, retain failed deliveries for retry, and skip already acknowledged or receipted
   pairs on reruns. `approved` remains distinct from `applied`; the runner never approves,
   applies or submits.

## Error codes

`invalid-store`, `invalid-clock`, `invalid-ports`, `invalid-local`, `invalid-remote`,
`invalid-job`, `invalid-scan`, `runner-locked`, `runner-corrupt`, `runner-io`.

Safe per-job reasons include `incomplete-kit`, `revision-limit-exhausted`, `review-hold`,
`invalid-review`, `judge-unavailable`, `draft-failed`, `match-failed`, `match-hold`,
`match-skip`, `professional-experience-required`, `excluded-company`,
`manual-review-queue`, `artifact-changed` and `changed-version`, plus stable codes propagated
from the modules when they match the safe code pattern.

## Tests

`runner.test.mjs` uses actual profile, discovery, matching, drafting, review, history and phone
modules with temporary directories, fake local models, a fake renderer, fake notification
transport and a fake opt-in judge. Covered behavior: manual default with one delivered notice,
one hold and one skip; zero judge calls; artifact and digest persistence; duplicate prevention
on rerun; restart recovery after an interrupt following drafting; lock failure and release in
`finally`; runner-level digest/approval stale rejection and approved distinct from applied;
opt-in judge pass; revision feedback; revision-limit exhaustion after three attempts; persisted
attempts and feedback across restarts; judge failure holding without manual fallback;
incomplete kit hold; per-job error isolation with safe reasons; disabled Rust empty plan;
failed notice retry and receipt dedupe; invalid store/remote/local and corrupt checkpoint fail
closed. Revision-limit exhaustion belongs in these runner tests with an opt-in fake judge, not
in the manual demo.

Run from the repository root:

```sh
npm test
npm run demo
```

## Offline demo

`node modules/runner/demo.mjs` (wired to `npm run demo`) uses temporary storage under the
system temp directory, synthetic `fixtures/rust.json` inputs, a fake local model, fake
renderer, fake notification transport and actual Wave 1 modules. It makes zero external I/O
or network calls, keeps GPT disabled with `remote = null`, and retains its temporary storage
directories for inspection. It asserts one notice, one hold and one skip; a clean rerun with no
new drafts or notices; restart recovery after an interrupt following `drafted` without
redrafting; stale approval and applied rejection after artifact changes; approved remaining
distinct from applied until explicit owner confirmation; and disabled Rust producing an empty
plan with no calls.

Actual observed output of `npm run demo` (npm preamble omitted; temporary paths vary per run):

```text
=== 1. Manual review run with fixture inputs (GPT disabled, judge call count 0) ===
job demo:1 | decision=draft | state=pending-owner | reason=manual-review-queue | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/kit.pdf
job demo:2 | decision=hold | state=held | reason=professional-experience-required | digest=null
job demo:3 | decision=skip | state=skipped | reason=excluded-company | digest=null
notice demo:1 | status=delivered | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
artifacts root: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/artifacts
state root: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/state
kit: {"job-id":"demo:1","resume":[{"text":"Built a personal HTTP server using Rust and Tokio.","evidence-ids":["p1"]}],"letter":[{"text":"I built a personal HTTP server using Rust and Tokio.","evidence-ids":["p1"]}],"answers":[],"pdf-sha256":"250dde37f0b35d1fe783d1c7d2c9372d657bf3115624bd2abe71727c3af2b5a5"}
evidence: [{"id":"p1","level":"project","text":"Built a personal HTTP server using Rust and Tokio."}]
policy-version: v1-manual
pdf bytes: "%PDF-1.7\nJob: demo:1\n- Built a personal HTTP server using Rust and Tokio.\n"
pending notices: [{"digest":"a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461","queued-at":"2026-01-01T00:00:11.000Z"}]
notice packet: {"destination":"https://ntfy.private.invalid/","topic":"career-pilot-owner-topic","message":{"title":"Application review ready","body":"Open the private dashboard to review.","view-link":"https://reviews.private.invalid/review/opaque-review-ref-0123456789abcdef"}}
checkpoint: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/state/checkpoint.json
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6

=== 2. Repeat against the same state (duplicate prevention) ===
job demo:1 | decision=finished | state=pending-owner | reason=finished-version | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-V8pGP6/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/kit.pdf
job demo:2 | decision=finished | state=held | reason=finished-version | digest=null
job demo:3 | decision=finished | state=skipped | reason=finished-version | digest=null
notice demo:1 | status=skipped | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
rerun counts unchanged: {"match":2,"draft":1,"judge":0,"transport":1}

=== 3. Restart recovery after an interrupt following drafting ===
after interrupt: state=drafted | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
persisted before drafted event: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-JrKPje/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
pending notices after interrupt: []
job demo:1 | decision=draft | state=pending-owner | reason=manual-review-queue | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-JrKPje/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-JrKPje/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/kit.pdf
job demo:2 | decision=hold | state=held | reason=professional-experience-required | digest=null
job demo:3 | decision=skip | state=skipped | reason=excluded-company | digest=null
notice demo:1 | status=delivered | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
after restart: state=pending-owner | draft calls still 1
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-JrKPje

=== 4. Stale approval rejection when an artifact changes, then approved distinct from applied ===
changed artifact approval rejected: stale-digest (state remains pending-owner)
owner approval: pending-owner -> approved (not applied)
changed PDF applied confirmation rejected: stale-digest (state remains approved)
owner confirmed applied: approved -> applied

=== 5. Disabled Rust excludes its targets ===
plan: {"titles":[],"keywords":[],"queries":[]} | jobs=0 | match=0 draft=0 judge=0 notify=0
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-disabled-M2doDf

DEMO OK: manual review default, zero judge calls, one notice, one hold, one skip, duplicate prevention, restart recovery, stale rejection and disabled targets verified.
```
