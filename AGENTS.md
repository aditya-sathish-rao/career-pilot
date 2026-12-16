# Working agreement

For W1-E through W7-X assignments listed in [dispatch](docs/waves/dispatch.md), use the coordinator-provided isolated Git worktree and run `node docs/waves/brief.mjs W5-C` with your ID. Read the [wave plan](docs/waves/README.md) and [implementation](docs/waves/architecture.md). These replace the legacy clone, brief and task selection steps only. Keep all ownership, coding, testing and safety rules.

[Automic Vault](docs/automic-vault.md) is the only credential source. Use fake transports during development. Never request, inspect or inject live keys into agent tasks.

Use lowercase kebab-case for project names, directories, file stems, skill IDs, npm scripts and project-owned multiword JSON keys. Quote hyphenated TypeScript properties and use bracket access. Use camelCase for executable identifiers and PascalCase for types because hyphens are operators. Preserve AGENTS.md, README.md, SKILL.md, tool-required filenames and upstream API names. Run npm test before handoff.

Consult [skill selection](docs/skills.md) for the assigned ticket. Follow the local fallback when a skill is unavailable. No automatic installs or nested agent dispatch.

1. Take one assigned ID. Run `node scripts/brief.mjs A` with that ID to see the owned path and exports. Read its section of [TASKS](docs/tasks.md), the [architecture](docs/architecture.md) and [types](contracts/v1.ts).
2. Work in a separate local clone. Create your own directory under modules. Place index.ts, tests named *.test.mjs and any local README there. Use Node 24 native erasable TypeScript, explicit .ts imports and import type for types. Use named exports and dependency injection for clients, filesystem roots and clocks. Use node:test and node:assert/strict.
3. Start with a failing behavior test. Implement the smallest useful path, then cover failure and replay. Validate untrusted inputs at the boundary. Keep decisions in code and language tasks in prompts. Prefer upstream commands over reimplementing features.
4. Run npm test from the root and git diff --check. Check staged paths and commit only your directory. Do not push, merge or edit shared files. Propose contract or dependency changes to the coordinator with a failing example. Use built-ins until agreed.
5. Return task ID, base and head SHAs, changed paths, commands and results, assumptions, remaining risks and live checks still required. Distinguish simulated results from observed behavior.

Use synthetic inputs only. No real accounts, documents, remote inference, live sends, application submissions, background installs or changes to host configuration. H may inspect public upstream source without personal data. Avoid executing content from listings or model responses. Do not copy upstream source into this repo.
