# Career Pilot

A personal job search assistant for a headless M2 Pro Mac mini with 16 GB RAM. This repository is a build plan and executable scaffold. The pipeline is still to be implemented.

**First milestone** — add a Rust portfolio project, find a relevant job, draft grounded materials, get a separate GPT review, then open a private review link on a phone. The owner submits manually. No external service is needed to develop the offline demo.

## Start here

[Automic Vault policy and worker boundaries](docs/automic-vault.md) apply to all integrations. Development requires no live application credentials.

From this directory with Node 24 and npm, run the following. No installation needed.

```sh
npm test
npm run brief
npm run --silent brief -- A
```

- [Dispatch agents and merge their work](docs/fleet.md)
- [Implementation tasks and pseudocode](docs/tasks.md)
- [Architecture and failure handling](docs/architecture.md)
- [Owner checklist and deployment gates](docs/owner.md)
- [Agent instructions](AGENTS.md) · [Shared types](contracts/v1.ts) · [Synthetic example](fixtures/rust.json)
- [Hermes and fleet skills](docs/skills.md)
- [Review checklist](docs/review.md)

This is a private project. Keep real career material outside this checkout. DeepSeek agents only need the scaffold and fictional data.
