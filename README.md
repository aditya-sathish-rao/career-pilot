# Career Pilot

[Seven-wave roadmap](docs/waves/README.md) · [Architecture and pseudocode](docs/waves/architecture.md) · [Parallel tickets](docs/waves/dispatch.md) · [Run desktop review](modules/deployment/desktop/README.md)

Desktop review uses an existing PDF. Per-job tailoring and assisted form filling are planned for Waves 5 and 6. The desktop workflow comes before phone integration.

A personal job search assistant for a headless M2 Pro Mac mini with 16 GB RAM. The offline
modules for profile compilation, discovery, matching, drafting, approval history, phone
notification and the Task I runner are implemented. GPT review (task E), live deployment
(task J) and live credentials remain deferred.

**First milestone** - add a Rust portfolio project, find a relevant job, draft grounded
materials, queue them for manual review without GPT, then open a private review link on a
phone. The owner submits manually. No external service is needed to develop the offline demo.

## Offline demo

```sh
npm run demo
```

This runs `node modules/runner/demo.mjs` with temporary storage, synthetic fixture inputs,
fake local model, fake renderer and fake notification transport. It performs zero external I/O
and makes no network, Ollama, Career-Ops, GPT or ntfy call. Manual review is the default, GPT
stays disabled and no credentials or benchmark dataset are required.

The demo prints inspectable artifact paths, kit content, digests, history states and notices.
It asserts one notice, one hold and one skip, duplicate prevention on a rerun, restart recovery
after an interrupted drafting stage, stale approval rejection when an artifact changes,
disabled Rust excluding its targets, approved remaining distinct from applied, opt-in fake judge
revision-limit exhaustion, and interrupted mid-revision restart persistence of attempts.
Actual observed output and storage details are in
[modules/runner/README.md](modules/runner/README.md).

## Local preview

Run `npm run preview` with Ollama running, qwen3.5:4b installed and Career-Ops in
~/Projects/career-ops. This separate preview (`scripts/local-preview.mjs`) uses local Ollama
to select one fact, quotes it in a template and runs the Career-Ops wording check. It prints
to your terminal without saving or sending an application. Review the facts yourself. No
credentials, benchmark set, Hermes session or GPT required. It is separate from the offline
runner demo and is not needed for `npm run demo`.

For one real role, keep a private JSON file outside the repo. Run
`npm run preview -- /absolute/path/to/job.json qwen3.5:9b`. Use a short posting and standalone
verified statements. Example:

```json
{"job":{"title":"Rust Developer","company":"Example Labs","description":"Build HTTP services in Rust."},"evidence":["I built a personal HTTP server with Rust and Tokio.","I designed a poster."]}
```

## Start here

[Automic Vault policy and worker boundaries](docs/automic-vault.md) apply to all integrations. Development requires no live application credentials.

From this directory with Node 24 and npm, run the following. No installation needed.

```sh
npm test
npm run demo
npm run brief
npm run --silent brief -- A
```

- [Offline runner demo and API](modules/runner/README.md)
- [Dispatch agents and merge their work](docs/fleet.md)
- [Implementation tasks and pseudocode](docs/tasks.md)
- [Architecture and failure handling](docs/architecture.md)
- [Owner checklist and deployment gates](docs/owner.md)
- [Agent instructions](AGENTS.md) · [Shared types](contracts/v1.ts) · [Synthetic example](fixtures/rust.json)
- [Hermes and fleet skills](docs/skills.md)
- [Review checklist](docs/review.md)

This is a private project. Keep real career material outside this checkout. DeepSeek agents only need the scaffold and fictional data.
