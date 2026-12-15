# Career Pilot

A personal job search assistant for a headless M2 Pro Mac mini with 16 GB RAM. This repository is a build plan and executable scaffold. The pipeline is still to be implemented.

## Local preview

Run `npm run demo` with Ollama running, qwen3.5:4b installed and Career-Ops in ~/Projects/career-ops. This separate preview uses local Ollama to select one fact, quotes it in a template and runs the Career-Ops wording check. It prints to your terminal without saving or sending an application. Review the facts yourself. No credentials, benchmark set, Hermes session or GPT required.

For one real role, keep a private JSON file outside the repo. Run `npm run demo -- /absolute/path/to/job.json qwen3.5:9b`. Use a short posting and standalone verified statements. Example:

```json
{"job":{"title":"Rust Developer","company":"Example Labs","description":"Build HTTP services in Rust."},"evidence":["I built a personal HTTP server with Rust and Tokio.","I designed a poster."]}
```

**First milestone** — add a Rust portfolio project, find a relevant job, draft grounded materials, queue them for manual review, then open a private review link on a phone. The owner submits manually. No external service is needed to develop the offline demo.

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
