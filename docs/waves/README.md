# Desktop delivery plan

Start with the [implementation and pseudocode](architecture.md) and the [39 worktree assignments](dispatch.md). This plan supersedes the original fleet order. Existing work through 83650e8 is the baseline. The tickets below are **remaining work**, including follow-ups to earlier waves.

| Wave | Baseline | Release gate |
| --- | --- | --- |
| 1 | Offline profile compiler | Verified evidence survives import and follows YAML skill choices |
| 2 | Offline runner, approval history and demo | Migrate decisions without duplicate opportunities or stale approvals |
| 3 | Native dry run and [desktop review](../../modules/deployment/desktop/README.md) with a user-selected PDF | One desktop session with reconciled history, board health and local model support |
| 4 | [Optional discovery](../../modules/deployment/wave-4.md) simulated | Confirm openings against employers and prove native fallback |
| 5 | Planned desktop tailoring using existing draft and match modules | Inspect and approve a different grounded kit for each job |
| 6 | Planned assisted application | Prefill supported forms, owner submits, record confirmation |
| 7 | Planned daily operations and optional extensions | Sustain 10–15 suitable applications on days with enough approved openings, without duplicates |

The first useful release is W5-I. W6-I adds form assistance. W7-I adds the daily routine. W4-Z, phone, notifications and external review can ship separately after the desktop path works. Automated final submission remains outside these releases. It requires a separate owner decision and provider-specific review. Never count an approval as a submitted application.

## Coordinator runbook

Use Node 24. Fetch once per integration round and record the SHA. Keep the same base for concurrent workers. Start W5-C, W1-M, W2-R and W3-B if limited to four workers. Then start W3-I when ready, prioritize W5 dependencies and backfill open slots with any unassigned ready ticket. W6 and W7 adapters can start with synthetic examples today.

~~~sh
git fetch git@github.com:aditya-sathish-rao/career-pilot.git refs/heads/main
base=$(git rev-parse FETCH_HEAD)
id=W5-C
slug=$(printf '%s' "$id" | tr '[:upper:]' '[:lower:]')
tree="$HOME/.codex/worktrees/$slug/career-pilot"
git worktree add -b "codex/$slug" "$tree" "$base"
(cd "$tree" && node docs/waves/brief.mjs "$id")
~~~

Give one agent that directory and the printed brief. Keep a coordinator ledger of assigned ID, base, head, checks and accepted integration SHA. Readiness assumes all supplied IDs are accepted in this base. It does not inspect Git or track work in progress. Subtract active assignments before allocating.

~~~sh
node docs/waves/brief.mjs --ready
node docs/waves/brief.mjs --ready W1-M W2-R W3-B W5-C
~~~

1. Workers follow [AGENTS.md](../../AGENTS.md). Use local fakes and independent temporary state. Pin input and output examples before coding. Raise incompatible contracts with a failing example. Only contract owners revise reference fixtures.
2. Review changed paths against the recorded base. Accept contract fixtures first, then producers and consumers, then composition tickets. Compare adapter outputs to the accepted reference fixtures. Resolve mismatches in the owning directory before integration.
3. The coordinator alone integrates one head at a time on a clean integration branch, wires the new entry points into existing desktop commands behind disabled switches and owns shared types, manifests and documentation. Keep the existing PDF review path available. Run the checks below after each integration. Revert a failing integration before accepting the next one.
4. Require a tested rollback to the preceding mode and replay of the same private synthetic state before release. Report live checks separately. A synthetic pass authorizes no live action.

~~~sh
npm test
git diff --check "$base" HEAD
npm run demo
npm run demo
node modules/deployment/run.mjs --dry-run
node modules/deployment/discovery/run.mjs --pilot
~~~
