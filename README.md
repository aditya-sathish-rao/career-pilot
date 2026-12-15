# Career Pilot

A personal job search assistant for a headless M2 Pro Mac mini with 16 GB RAM. This repository is a build plan and executable scaffold. The pipeline is still to be implemented.

**First milestone** — add a Rust portfolio project, find a relevant job, draft grounded materials, get a separate GPT review, then open a private review link on a phone. The owner submits manually. No external service is needed to develop the offline demo.

## Start here

From this directory with Node 24 and npm, run the following. No installation needed.

```sh
npm test
npm run brief
npm run --silent brief -- A
```

- [Dispatch agents and merge their work](docs/FLEET.md)
- [Implementation tasks and pseudocode](docs/TASKS.md)
- [Architecture and failure handling](docs/ARCHITECTURE.md)
- [Owner checklist and deployment gates](docs/OWNER.md)
- [Agent instructions](AGENTS.md) · [Shared types](contracts/v1.ts) · [Synthetic example](fixtures/rust.json)
- [Review checklist](docs/REVIEW.md)

This is a private project. Keep real career material outside this checkout. DeepSeek agents only need the scaffold and fictional data.
