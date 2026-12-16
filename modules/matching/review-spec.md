# Bounded fleet review

Give the coordinator, worker and reviewer the same completed task card. Use this protocol alongside [the project review gates](../../docs/review.md). It applies to one task across all worker restarts and review sessions. The coordinator owns the counter and decision log. This document does not configure the external review engine.

## Coordinator prompt for any ticket

> Before dispatch, fill in the card below. Pin the scope and the expected results. Require the reviewer to return one consolidated report for the exact candidate commit. Permit at most two automatic repair batches, each followed by one verification. A verification checks the original criteria and regressions. Never restart the budget for a new finding ID, branch, worker or session. Stop early on a repeated unresolved failure, contradictory criteria, or a proposed scope change. Keep unresolved blockers open and return a decision to the owner. Do not merge, waive a failing gate or start the next wave automatically.

### Task card

- Task ID, responsible worker, permitted paths, base SHA and candidate SHA
- User outcome and named invariants that must always hold
- For each criterion, concrete input, expected output, opposite case and test command
- Allowed uncertainty and fallback behavior
- Explicit exclusions, including adjacent improvements
- Required verification commands, environment and pass conditions
- Repair batches already used, previous dispositions and remaining budget

If any required expectation is missing, return NEEDS DECISION with the smallest example that distinguishes the choices. Do not guess a new product rule. Pin behavior, leaving implementation choices to the worker.

### Findings and terminal states

1. Verify the candidate with `git rev-parse HEAD` and check the working tree. If the checkout differs, return WRONG REVISION and rerun on the intended clean commit without dispatching a fix.
2. For each blocker supply criterion, actual SHA, minimal synthetic input or test, command, expected result, observed result and current file location. For a directly observable policy violation, quote the current source location and violated rule without triggering a live side effect. An unavailable required check is UNVERIFIED and prevents PASS.
3. Group by criterion and failing behavior. Put spelling, punctuation and formatting variants of the same failure in one table-driven regression. Record a stable ID and all aliases. A historical finding that no longer reproduces is CLOSED with the passing evidence. Reopen only with fresh evidence on the current SHA.
4. Block on a demonstrated violation of the agreed behavior, a regression, or a violated project safeguard. A new example of an existing invariant still counts. Put stylistic cleanups and new capabilities in FOLLOW-UP unless required by the card. Never treat an actual loss of data, disclosure, unapproved action or fabricated claim as a stylistic issue.
5. If blockers remain and budget permits, send one batch to the worker. Increment the counter before dispatch. Require a failing test first, then rerun the opposite case and all required checks. If the same failure persists or alternates between opposing failures after repair, stop immediately with NEEDS DECISION. Do not ask the worker to try the same approach again.
6. PASS only when required checks passed on this candidate and no blockers remain. Otherwise, after the second batch, return NEEDS DECISION with the smallest remaining reproduction, risk, options and recommended next step. Stop dispatching. A tooling failure also stops dispatch until the check can run.

Record one row per distinct finding in the existing coordinator log. Include task, criterion, ID, aliases, SHA, reproduction, expected, actual, disposition, evidence and batches used. On relaunch, read that log before calling any worker. If the harness cannot enforce a cap, run one review at a time with automatic redispatch disabled.

## Completed example · Wave 2 criterion 4

**Ticket C** owns only `modules/matching/`. Review base `a239879` and proposed fix `3d8f09a` on `build/matching-coverage`. If the coordinator applies the fix to another commit, record the actual candidate SHA first. This incident already exceeded the budget. **Zero automatic repairs remain.** Run one verification and report PASS, UNVERIFIED or NEEDS DECISION.

**Outcome.** For a mandatory professional requirement, only cited professional records may establish topic coverage. A missing required topic holds the job. Fully covered supported examples must remain eligible for drafting. The model's recommendation alone never suffices. A draft still requires human review.

Use the same fake model recommending draft for both sides of each pair. Hold means `uncertain-mandatory-requirement`, no selected résumé and no evidence IDs. Draft preserves the validated citations. Include the original matching suite plus the paired cases in `requirement-coverage.test.mjs`.

| Criterion | Requirement | Must hold | Must draft |
|---|---|---|---|
| C4.1 | Professional Rust | Personal Rust plus professional design | Cited professional Rust |
| C4.2 | Rust and Kubernetes in production | Professional Rust alone | Both professional topics including production |
| C4.3 | C++ and Rust | C and Rust | C++ and Rust |
| C4.4 | Data analysis and software testing | Data analysis alone | Both topics |
| C4.5 | Rust with separate company and benefits sections | Unrelated professional record | Professional Rust without company prose |

For C4.2 verify the existing paired examples for headers, plain lines, Unicode markers and abbreviations. A new equivalent representation that demonstrably loses a mandatory topic is the same blocker. Additional speculative formats do not require a patch. A genuinely ambiguous free-text description may hold for owner review. A failed positive control cannot be reclassified as ambiguous.

**Limits.** This task checks topic relevance. It does not establish employment duration, legal eligibility, arbitrary synonym equivalence or a universal natural-language parser. Flag uncertainty for the owner. Never report a lexical match as proof of tenure. Do not prescribe a regex, stopword list or parser rewrite.

**Verify from the clean Wave 2 candidate**, without real data, external inference or live notifications.

```sh
git rev-parse HEAD
git status --short
git diff --check a239879...HEAD
node --test modules/matching/matching.test.mjs modules/matching/requirement-coverage.test.mjs
npm test
npm run demo
npm run demo
```

Require clean diff checks, no skipped required cases, passing suites and both offline demo runs reporting one notice, one hold, one skip, replay protection and stale approval rejection. If the paired file or Wave 2 runner is missing, stop and check the revision. The earlier preview on local main is a different demo.

**Return one report.** Include candidate SHA, checks and results, open blockers with current reproductions, closed IDs with evidence, optional follow-ups and the terminal decision. Repeated duplicate-year cleanup suggestions alone do not reopen criterion 4.
