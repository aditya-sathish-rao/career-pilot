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

The review mode is bound into the artifact `policy-version`. A stored pending-owner, reviewed
or drafted artifact whose `policy-version` differs from the current mode is requeued to
`selected` (`review-mode-changed`) and redrafted, so a mode switch never lets a version skip
the current mode's review path. Approved versions are never mutated.

Any model, drafting or judge error is isolated per job. Only a validated short error code is
recorded as the reason; raw messages, stack text, private details and credentials never reach
history, checkpoints, notices or results. History append, lock and checkpoint failures are
fatal and release the lock.

## Ports and store

`ports` provides `compile`, `scan`, `match`, `draft`, `notify`, `append`, `latest`,
`pendingNotices` and optional `judge` (required for judge mode). Pending notices come only from
the injected `pendingNotices` port; `modules/history` owns their derivation.

`store` is the explicit `{root, artifactsRoot}` object with both absolute private paths.
`artifactsRoot` must match the drafting module root so the runner can read the exact rendered
PDF bytes. The runner uses the artifact helpers exported by `modules/history` for canonical
digest recomputation and immutable version storage.

State root layout:

- `run.lock` - exclusive (`wx`) lock with `pid`, `token` and `locked-at`, mode `0600`.
  Removed in `finally` only when the token matches. A stale lock requires manual recovery
  after confirming the worker stopped.
- `checkpoint.json` - atomic private checkpoint with per-job job and profile fingerprints,
  stage, digest, attempt, feedback, match, last safe error and notice error.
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
3. Resume durable stages and skip finished versions (same job and profile fingerprints and
   finished history state). A changed job listing or changed artifact on disk invalidates a
   pending-owner or reviewed version to `selected`; an approved changed version moves to `held`;
   `applied` never reopens automatically. A missing or tampered artifact for a drafted, pending-owner or reviewed job
   requeues it to `selected` (`artifact-missing` or `artifact-changed`) so the next run redrafts it; an approved job with
   a missing artifact stays unmutated and reports `artifact-unavailable`. An owner
   request-changes transition to `selected` clears the stored match for re-matching and forwards
   the trimmed owner reason (at most 1000 characters) as draft feedback with attempts reset. Each
   checkpoint entry records one whole-profile
   fingerprint over skills, evidence, resumes and exclusions. In wave 2 any profile change is
   treated as affecting every scanned job: pending-owner, reviewed or drafted versions are
   invalidated to `selected` with a `profile-changed` transition; held and skipped jobs reopen to
   `found` with a null digest and re-evaluate (attempts and feedback reset); rejected history stays
   closed; approved versions are never mutated. Scoping invalidation to per-job affected inputs is
   deferred to wave 3 as backlog task `wave3-profile-fingerprint`; until then unrelated history does
   not stay intact across a profile edit.
4. Persist `found`, match, persist `skip`/`hold`/`selected`. Finish the match before drafting.
5. Draft, read the rendered PDF, validate completeness (known cited evidence, job id, no
   unanswered required question, at least one resume claim) and the deterministic grounding
   floor shared with drafting and review (every numeric value and the claimed employment level
   must be supported by the cited evidence, and every non-stopword token must appear in the
   cited evidence, so invented tools or changed metrics are held), persist immutable artifacts,
   then record `drafted`. Incomplete or unsupported kits are held; stored wording is
   rechecked on resume before queueing or judging. A question is
   required unless it is marked `optional` without a `not optional` marker.
6. In judge mode review only the cited selected evidence. In manual mode enter `pending-owner`
   without any judge call.
7. Deliver pending notices through the phone port after the job loop, only for jobs present in
   this run's scan, write receipts on success, retain failed deliveries for retry, and skip
   already acknowledged or receipted pairs on reruns. A retained notice for a job no longer in
   this run's scan (for example after its target skill is disabled) is reported `skipped`
   with reason `target-disabled` and is never sent. `approved` remains
   distinct from `applied`; the runner never approves, applies or submits.

## Error codes

`invalid-store`, `invalid-clock`, `invalid-ports`, `invalid-local`, `invalid-remote`,
`invalid-job`, `invalid-scan`, `runner-locked`, `runner-corrupt`, `runner-io`.

Safe per-job reasons include `incomplete-kit`, `unsupported-claim`, `revision-limit-exhausted`, `review-hold`,
`invalid-review`, `judge-unavailable`, `draft-failed`, `match-failed`, `match-hold`,
`match-skip`, `professional-experience-required`, `excluded-company`,
`manual-review-queue`, `artifact-changed`, `changed-version`, `review-mode-changed` and `profile-changed`, plus stable
codes propagated from the modules when they match the safe code pattern.

## Tests

`runner.test.mjs` uses actual profile, discovery, matching, drafting, review, history and phone
modules with temporary directories, fake local models, a fake renderer, fake notification
transport and a fake opt-in judge. Covered behavior: manual default with one delivered notice,
one hold and one skip; zero judge calls; artifact and digest persistence; duplicate prevention
on rerun; restart recovery after an interrupt following drafting; lock failure and release in
`finally`; runner-level digest/approval stale rejection and approved distinct from applied;
changed-artifact, tampered-PDF and missing-artifact requeue (including after an interrupt following drafting) with successful redraft; owner
request-changes reason forwarded to the redraft with a re-match; approved missing artifacts left
unmutated; whole-profile fingerprint
invalidation re-evaluating scanned jobs on any profile edit (including held and skipped reopening
to `found`, lifting holds or exclusions, and resetting held judge attempts); held jobs re-evaluating
when uncited eligible evidence level or text changes; rejected history staying closed and approved
versions staying immutable;
legacy or unscanned checkpoint entries with a null profile fingerprint remaining readable; opt-in
judge pass; revision feedback; revision-limit exhaustion after three attempts;
persisted attempts and feedback across restarts; judge failure holding without manual fallback;
incomplete kit hold; per-job error isolation with safe reasons; disabled Rust empty plan;
failed notice retry and receipt dedupe; required pending-notice port; explicit store form;
invalid store/ports/remote/local and corrupt checkpoint fail closed. Mode switches requeue
stored versions whose artifact `policy-version` differs from the current mode so a manual
draft is judged after switching to judge mode and a judge draft is redrafted manual after
switching back; interrupted drafted versions behave the same. Unsupported-claim drafts are held
before pending-owner in manual mode. Retained or retry notices for jobs that leave the current
scan (target disabled) are reported `skipped`/`target-disabled` and never sent. The offline demo also
covers revision-limit exhaustion and interrupted mid-revision restart persistence with the fake
opt-in judge, without any live GPT or network call.

Run from the repository root:

```sh
npm test
npm run demo
```

## Offline demo

`node modules/runner/demo.mjs` (wired to `npm run demo`) uses temporary storage under the
system temp directory, synthetic `fixtures/rust.json` inputs, a fake local model, fake
renderer, fake notification transport, fake opt-in judge and actual Wave 1 modules. It makes
zero external I/O or network calls, keeps manual review and GPT disabled by default with
`remote = null`, and retains its temporary storage directories for inspection. It asserts one
notice, one hold and one skip; a clean rerun with no new drafts or notices; restart recovery
after an interrupt following `drafted` without redrafting; stale approval and applied rejection
after artifact changes; approved remaining distinct from applied until explicit owner
confirmation; opt-in fake judge revision-limit exhaustion after three attempts with zero
notices; interrupted mid-revision restart persistence of attempts and feedback; and disabled
Rust producing an empty plan with no calls.

Actual observed output of `npm run demo` (npm preamble omitted; temporary paths vary per run):

```text

=== 1. Manual review run with fixture inputs (GPT disabled, judge call count 0) ===
job demo:1 | decision=draft | state=pending-owner | reason=manual-review-queue | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/kit.pdf
job demo:2 | decision=hold | state=held | reason=professional-experience-required | digest=null
job demo:3 | decision=skip | state=skipped | reason=excluded-company | digest=null
notice demo:1 | status=delivered | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
artifacts root: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/artifacts
state root: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/state
kit: {"job-id":"demo:1","resume":[{"text":"Built a personal HTTP server using Rust and Tokio.","evidence-ids":["p1"]}],"letter":[{"text":"I built a personal HTTP server using Rust and Tokio.","evidence-ids":["p1"]}],"answers":[],"pdf-sha256":"250dde37f0b35d1fe783d1c7d2c9372d657bf3115624bd2abe71727c3af2b5a5"}
evidence: [{"id":"p1","level":"project","text":"Built a personal HTTP server using Rust and Tokio."}]
policy-version: v1-manual
pdf bytes: "%PDF-1.7\nJob: demo:1\n- Built a personal HTTP server using Rust and Tokio.\n"
pending notices: [{"digest":"a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461","queued-at":"2026-01-01T00:00:11.000Z"}]
notice packet: {"destination":"https://ntfy.private.invalid/","topic":"career-pilot-owner-topic","message":{"title":"Application review ready","body":"Open the private dashboard to review.","view-link":"https://reviews.private.invalid/review/opaque-review-ref-0123456789abcdef"}}
checkpoint: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/state/checkpoint.json
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox

=== 2. Repeat against the same state (duplicate prevention) ===
job demo:1 | decision=finished | state=pending-owner | reason=finished-version | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-main-i7omox/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/kit.pdf
job demo:2 | decision=finished | state=held | reason=finished-version | digest=null
job demo:3 | decision=finished | state=skipped | reason=finished-version | digest=null
notice demo:1 | status=skipped | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
rerun counts unchanged: {"match":2,"draft":1,"judge":0,"transport":1}

=== 3. Restart recovery after an interrupt following drafting ===
after interrupt: state=drafted | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
persisted before drafted event: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-ZtegJS/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
pending notices after interrupt: []
job demo:1 | decision=draft | state=pending-owner | reason=manual-review-queue | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-ZtegJS/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-ZtegJS/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461/kit.pdf
job demo:2 | decision=hold | state=held | reason=professional-experience-required | digest=null
job demo:3 | decision=skip | state=skipped | reason=excluded-company | digest=null
notice demo:1 | status=delivered | digest=a85a8375ea186528fd67198b99cdaf6e2831e948fdb5e4549f4e60a9f19ec461
after restart: state=pending-owner | draft calls still 1
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-recovery-ZtegJS

=== 4. Stale approval rejection when an artifact changes, then approved distinct from applied ===
changed artifact approval rejected: stale-digest (state remains pending-owner)
owner approval: pending-owner -> approved (not applied)
changed PDF applied confirmation rejected: stale-digest (state remains approved)
owner confirmed applied: approved -> applied

=== 5. Opt-in judge revision limit exhaustion (fake judge, zero network) ===
job demo:1 | decision=hold | state=held | reason=revision-limit-exhausted | digest=614b823ec423f49ada63eacfa695a5d40ae338c8fe959480e5c09955be71c23c
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-revision-limit-svGX9D/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/614b823ec423f49ada63eacfa695a5d40ae338c8fe959480e5c09955be71c23c/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-revision-limit-svGX9D/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/614b823ec423f49ada63eacfa695a5d40ae338c8fe959480e5c09955be71c23c/kit.pdf
job demo:2 | decision=hold | state=held | reason=professional-experience-required | digest=null
job demo:3 | decision=skip | state=skipped | reason=excluded-company | digest=null
revision attempts exhausted: revision-limit-exhausted | draft calls=3 | judge calls=3 | transport calls=0
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-revision-limit-svGX9D

=== 6. Restart mid-revision persists attempts and feedback ===
after revision interrupt: state=selected | attempt=1 | feedback=["Tie the letter to the role."]
job demo:1 | decision=hold | state=held | reason=revision-limit-exhausted | digest=614b823ec423f49ada63eacfa695a5d40ae338c8fe959480e5c09955be71c23c
  record: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-restart-revision-B9ZDgQ/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/614b823ec423f49ada63eacfa695a5d40ae338c8fe959480e5c09955be71c23c/application.json
  pdf:    /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-restart-revision-B9ZDgQ/artifacts/2913c693cc5ec9518ea1e50cc034b0b806091f9e971d80766df0503b8569e870/614b823ec423f49ada63eacfa695a5d40ae338c8fe959480e5c09955be71c23c/kit.pdf
job demo:2 | decision=hold | state=held | reason=professional-experience-required | digest=null
job demo:3 | decision=skip | state=skipped | reason=excluded-company | digest=null
after revision restart: state=held | reason=revision-limit-exhausted | draft calls=3 | judge calls=3
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-restart-revision-B9ZDgQ

=== 7. Disabled Rust excludes its targets ===
plan: {"titles":[],"keywords":[],"queries":[]} | jobs=0 | match=0 draft=0 judge=0 notify=0
temporary storage kept for inspection: /var/folders/y2/3v6_l4yn2rg48r37b72xy6p80000gn/T/career-pilot-demo-disabled-IXlyWo

DEMO OK: manual review default, zero judge calls in manual mode, one notice, one hold, one skip, duplicate prevention, restart recovery, stale rejection, revision-limit exhaustion, persisted revision attempts and disabled targets verified.
```
