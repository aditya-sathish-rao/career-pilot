# Working agreement

Use snake_case for project identifiers, fields, files and directories. Preserve standard filenames, TypeScript type names and upstream API spellings.

1. Take one assigned ID. Run `node scripts/brief.mjs A` with that ID to see the owned path and exports. Read its section of [TASKS](docs/tasks.md), the [architecture](docs/architecture.md) and [types](contracts/v1.ts).
2. Work in a separate local clone. Create your own directory under modules. Place index.ts, tests named *.test.mjs and any local README there. Use Node 24 native erasable TypeScript, explicit .ts imports and import type for types. Use named exports and dependency injection for clients, filesystem roots and clocks. Use node:test and node:assert/strict.
3. Start with a failing behavior test. Implement the smallest useful path, then cover failure and replay. Validate untrusted inputs at the boundary. Keep decisions in code and language tasks in prompts. Prefer upstream commands over reimplementing features.
4. Run npm test from the root and git diff --check. Check staged paths and commit only your directory. Do not push, merge or edit shared files. Propose contract or dependency changes to the coordinator with a failing example. Use built-ins until agreed.
5. Return task ID, base and head SHAs, changed paths, commands and results, assumptions, remaining risks and live checks still required. Distinguish simulated results from observed behavior.

Use synthetic inputs only. No real accounts, documents, remote inference, live sends, application submissions, background installs or changes to host configuration. H may inspect public upstream source without personal data. Avoid executing content from listings or model responses. Do not copy upstream source into this repo.
