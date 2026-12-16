# Parallel build

Use the [desktop wave plan](waves/README.md) for new worktree assignments. The clone workflow below covers the original lettered tasks.

One coordinator owns shared files, version pins, dependency manifests and merges. Assign a distinct clone per agent. Never let simultaneous agents switch branches in one checkout.

## Dispatch

From the main checkout, run this example once per ID A through H. Choose a fresh destination each time. The shell variable points outside the main checkout.

```sh
id=A
dest="../career-pilot-$(echo "$id" | tr A-Z a-z)"
git clone --no-hardlinks --branch main . "$dest"
git -C "$dest" switch -c "build/$id"
node scripts/brief.mjs "$id"
```

Give the printed prompt and that clone to one DeepSeek agent. For hosted agents, provide a private clean source snapshot or private Git remote and the base SHA. Never upload your home directory, real data or credentials. No shared remote is set up by this scaffold.

## Merge

First inspect each returned commit. For a local clone, from a clean main branch, substitute its ID.

```sh
id=A
git fetch "../career-pilot-$(echo "$id" | tr A-Z a-z)" "build/$id:refs/heads/incoming/$id"
git diff --stat "main...incoming/$id"
git diff "main...incoming/$id"
```

Check scope, tests and side effects before executing agent code. In an isolated checkout with no credentials, merge one branch at a time and run npm test. Promote only green commits to main. For example, use `git merge --no-ff incoming/A` after review. Record accepted head SHAs in the coordinator's task log. Do not accept a branch merely because scaffold tests pass.

- A–D and F–H start from the same baseline. H is a compatibility investigation and can run while the others use fakes.
- Dispatch I from the merged A–D and F–G baseline (E deferred). H findings can inform later adapters without blocking the demo.
- Dispatch J after H and I pass. The owner controls all live checks.
- If H disproves an assumption, pause only the affected adapter. The coordinator updates the shared contract first, then affected agents rebase and rerun tests.

For the first code review, supply the baseline SHA, integrated SHA, task handoffs and test output. See [review gates](review.md).
