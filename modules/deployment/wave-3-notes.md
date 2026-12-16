# Wave 3 handoff · review of merged Wave 2

Reviewed GitHub main `bdfd01bbc69676d809a3f63048db23466bd7ee8e` against Wave 1 `bdb7709`. Node 24.22.1 in a clean clone. All 203 tests passed, `git diff --check bdb7709...HEAD` was clean and `npm run demo` passed twice. Six extra synthetic scenarios reproduced the five issues below. No live inference, external delivery, actual owner approval or submission was tested.

Start Wave 3 offline. Resolve W3-01 through W3-04 before using real applications. Resolve W3-05 before enabling scheduled notifications. Each line reference below is relative to the reviewed SHA. Reuse `makeHarness(t, options)` from `modules/runner/runner.test.mjs:59` with its fake clock, model, renderer and transport. Each scenario starts in a fresh root. A rerun means reuse that same harness and state. Use demo:1 unless indicated.

## W3-01 · High · F · Owner can approve a version never shown

**Trace** — `modules/history/owner-cli.ts:85–103` asks for confirmation before loading the version. `modules/history/index.ts:580–602` reads the latest event under lock and verifies those bytes. Valid bytes for a newer version do not establish which version the owner saw.

**Reproduce** — Run manually and record pending digest A. Call runOwnerCli with approve, the harness roots and demo:1. In the synthetic TTY ask callback append “ Updated posting.” to the job description, run twice to requeue and draft B, then return yes. Observed approved with a digest different from A.

**Accept** — Show the job and immutable version before asking. Capture the reviewed digest and state, compare them to current history under the decision lock, then recompute from disk as today. If changed, require a new review. Do not treat a caller-provided digest as proof of file freshness. Apply the same check to phone actions. Test unchanged A succeeds, A replaced by B stays pending, and changed bytes still fail.

## W3-02 · High · I and E · Review mode can change without a new version

**Trace** — `modules/runner/index.ts:523–526, 909–952, 1096–1139`. Mode comes from the current remote argument. Resuming validates the stored digest but does not check that the stored policy matches the requested policy.

**Reproduce** — Start with a fake judge enabled. Wrap append to persist the first drafted event and then throw, as in runner.test.mjs:240. Resume with null remote. Observed pending-owner with policy v1-gpt and zero judge calls. Conversely, run manual to pending-owner, then run with a fake passing judge. Observed pending-owner again, zero judge calls.

**Accept** — Make policy explicit and bind it to the actual reviewer configuration. A missing required reviewer holds. An intentional policy change must invalidate pending work and create a new version before review. Keep approved history immutable. Test both directions and an unchanged-policy restart. A manual run must remain possible with zero model-review calls. The merged registry still names GPT. The chosen future reviewer is DeepSeek, with fake transport until authorized Vault activation.

## W3-03 · High · D and I · Unsupported claims reach owner review

**Trace** — `modules/drafting/index.ts:398–410` checks numbers and level. `modules/runner/index.ts:700–727, 897–904` checks citation existence. Neither proves the cited fact supports the new wording.

**Reproduce** — Set draftOutput to return a résumé claim “Built a personal HTTP server using Rust, Tokio and Kubernetes.” citing p1. Return empty letter and answers arrays. The fixture says Rust and Tokio only. Observed pending-owner.

**Accept** — Before queueing or invoking a judge, verify claims against the selected trusted evidence. Recheck after rewriting and on resume. Unsupported wording must hold, with no ready notification. The unchanged fixture fact must pass. Add changed-metric and invented-tool tests. Review local commit `1007e1b` for reusable verification logic. It is absent from this main and its runner entry point conflicts with the merged runner. Port the check selectively. Keep greetings and fixed template text outside factual claims. Include the existing letter wording in the positive control.

## W3-04 · Medium · I and E · Required answers mistaken for optional

**Trace** — `modules/runner/index.ts:720–725` and `modules/review/index.ts:509–517` search for the word optional anywhere.

**Reproduce** — Pass questions containing “Work authorization (not optional)” and let the default fake draft omit its answer. The drafter supplies null. Observed pending-owner.

**Accept** — Use trusted requiredness from the form. When unknown, hold unanswered questions. Share the decision between manual and judge flows. Test required, explicitly optional, unknown and omitted questions against the original form. Required blanks must trigger no ready notice.

## W3-05 · Medium · I and G · Failed notices survive disabled targets

**Trace** — `modules/runner/index.ts:540, 1211–1242` collects all prior job IDs and retries notices even when the current plan is empty.

**Reproduce** — Use failNotify true and run once. Restore the fake transport, disable the only skill and rerun. Observed zero scanned jobs but one delivered notice for demo:1. History still says pending-owner.

**Accept** — Recheck eligibility and the current version before retry. Suppress notices for disabled targets. Preserve retry state on temporary scan failures. Test disable after failure, unchanged eligible retry exactly once, and a transient scan outage. Do not discard history or infer closure merely from an empty scan.

## Dispatch and stop

F can fix W3-01 in parallel with D's claim checks and E's review checks. Assign one I owner to coordinate runner changes and integration tests. Keep the existing per-job profile fingerprint backlog separate. The synthetic issues above do not require a new round of matching regex edits.

Run the targeted regressions, full suite, diff check and offline demo twice at the final SHA. Record actual results against each ID. Consolidate failures into at most two repair batches. Escalate repeated or unresolved failures with the smallest reproduction, never silently waive a gate. No live services during review.
