# Career Pilot · Astra handoff

**Mission** — Finish the optional discovery adapters and polish a runnable, local-first job application assistant for one person. Deliver one complete, inspectable path from an enabled skill to an employer-confirmed opening, a grounded application and a version-specific human decision. Preserve a useful offline mode. The owner will submit applications manually.

**Snapshot** — 16 December 2026. This is a development handoff. No production deployment, provider calls or phone approval have been verified.

## Start here

Use the local **handoff/astra** branch in `/Users/m2-pro/Projects/career-pilot`. Work in a separate clone. On this Mac the following creates a fresh checkout and preserves the shared project and fleet worktrees. If already in an Astra clone, verify its ancestry and continue there.

```sh
git clone --no-hardlinks --branch handoff/astra /Users/m2-pro/Projects/career-pilot /Users/m2-pro/Projects/career-pilot-astra
cd /Users/m2-pro/Projects/career-pilot-astra
git merge-base --is-ancestor b562dae HEAD
git status -sb
node -v
node modules/deployment/brief.mjs
npm test
npm run demo
```

If ancestry fails, locate the reviewed candidate before writing code. The clone's origin points to a local repository. Do not push to it. Check whether the fleet has advanced or still owns your next work item before editing. Avoid duplicate work.

| Reference at handoff | Contents |
|---|---|
| GitHub `aditya-sathish-rao/career-pilot` main, `bdfd01b` | Merged Wave 2. The earlier HTTPS push failed authentication. |
| Local main in ~/Projects/career-pilot | Earlier scaffold and planning documents. Its preview differs from the integrated demo. |
| Local `plan/wave-4`, `8bbaec1` | Wave 2 plus the discovery plans. Superseded for this handoff. |
| First Mate `fm/wave3-review-findings`, `00602c5` | Wave 3 corrective work and plans together. |
| Review candidate `b562dae` | Above plus CLI documentation. Copied into the handoff branch. Verified in isolation with Node 24.22.1, 221 passing tests, two successful offline demos and clean diff checks against Wave 2. |

The demo uses synthetic fixtures, fake model calls, placeholder PDF bytes and a fake notification transport. It demonstrates workflow behavior. A successful demo alone cannot establish live search quality, readable PDFs, real delivery or approval from a phone.

## Decisions to preserve

- **Small, modular, mostly open source.** Reuse Career-Ops scanning, rendering, tracker and web UI where the pinned interfaces actually support them. Keep one scheduler and one local inference request at a time on the headless M2 Pro Mac mini with 16 GB unified memory. Avoid another dashboard, vector database or orchestration service.
- **Owner setup.** Career-Ops is cloned at `~/Projects/career-ops`. Ollama models `qwen3.5:4b` and `qwen3.5:9b` were installed. The owner reported Hermes working on Qwen. A previous direct Ollama preview selected a Rust fact. It did not test the complete Hermes pipeline. Keep a direct local fallback. Benchmark collection is deferred.
- **Private profile.** The master résumé stays in Documents, outside Git and agent inputs. Do not open it during development. Use [the Rust fixture](../../fixtures/rust.json). Adding an enabled skill should expand search. Evidence of learning or a personal project must never imply paid experience. Preserve multiple résumé mappings.
- **Accuracy before style.** Qwen previously invented a career gap and performance claims. Keep candidate claims tied to verified sources and reject changed metrics, unsupported technologies or inflated seniority. Use Career-Ops voice rules first. Optional Humanizer edits must repeat the checks. Employer research stays separate. Keyword overlap cannot prove tenure.
- **Human control.** Manual review is the default. DeepSeek V4.1 Flash is the chosen optional external judge. Older GPT labels in the root docs, task registry and policy constants are legacy. Verify the provider alias before activation. Bind provider, model and policy to new digests while preserving historical records. Never silently downgrade a required review to manual. Approval and submission are distinct. No automated submission or outreach.
- **Credentials.** [Automic Vault](../../docs/automic-vault.md) is the only credential source. Follow the existing host policy in `~/Projects/agentic-dev-env/docs/guides/secrets.md`. No keys in chat, repository, dotenv, shell history, notifications or prompts. Keep development model access separate from isolated reviewer, Exa and ntfy workers. Use injected fakes only for agent work.

## Work in order

### 1 · Verify the Wave 3 foundation

Read [the five original reproductions](wave-3-notes.md). Candidate fixes exist. Recheck them before redesigning anything. Confirm a replacement draft cannot inherit the open confirmation, mode changes invalidate stale reviews, invented claims cannot enter the ready queue, required blanks hold and disabled jobs stop retrying notices. Do not reapply earlier matching or evidence branches wholesale.

Inspect [task J](../../docs/tasks.md) and [the runner](../runner/README.md). Identify missing real adapters for native scan, local inference, final PDF, tracker, private review links and the scheduler. Finish the native path with external discovery disabled. Treat the whole-profile fingerprint limitation as separate backlog unless it breaks a release criterion. The latest review candidate addresses review findings, not the entire deployment.

### 2 · Execute Wave 4

Use [the Wave 4 architecture and tickets](wave-4.md) as the source of truth for order and acceptance. It supersedes older wave numbers in the [Exa](../discovery/exa-plan.md) and [Agent Reach](../discovery/agent-reach-plan.md) proposals. Generate a brief with `node modules/deployment/brief.mjs W4-X`. The root A–J generator does not include Wave 4.

| Ticket | Expected output |
|---|---|
| W4-H | Verify upstream commits, licenses, side effects, channel support and cost boundaries. H may inspect public source. No installs. |
| W4-X | Shared Exa Lite cache, persistent request reservations, sanitized query and employer-source adapters. |
| W4-S | Read-only Agent Reach leads, public link fallback, deduplication and dismissals. Keep direct X disabled unless approved and supported. |
| W4-P | Employer board identity, alias handling and safe promotion proposals. Preserve exclusions and manual entries. |
| W4-I | After X, S and P, integrate with the Wave 3 runner and prove discovery across two runs. |
| W4-J | After H and I, prepare isolated workers, individual flags, rollback and the owner activation guide. |

H, X, S and P are independent. A single Astra agent can handle tickets sequentially. Follow [AGENTS.md](../../AGENTS.md) for isolated clones, scope, commits and handoffs. No nested dispatch. Keep shared interface changes with the coordinator. Use [the skill guide](../../docs/skills.md) and Node built-ins. Preserve kebab-case project names and JSON fields.

**Spend rule.** The owner reported $70 of Exa credit. Do not assume renewal or balance. Native scans run first. When Exa finds a supported official board, reuse Career-Ops tracking and skip future employer-specific queries after a successful direct scan. Preserve broad searches and capped fallback after failures. No ranking engine. Start with the documented 10 Exa requests per UTC day across all consumers, five results per query, 12-hour search and 72-hour company caches. Social pilot is five searches daily with six-hour caching. Count any Exa-backed social call against both limits. A request limit is not a dollar guarantee.

**Lead rule.** A founder post without a verified vacancy belongs in a separate leads digest. Preserve the source, time and uncertainty. Recheck official posting identity and availability before drafting. A mirror, repost and native listing should produce one application. Dismissals survive restart. No account automation, session imports, replies or DMs.

### 3 · Polish the product

1. Give the owner one documented entry point for a synthetic dry run and separate, explicit live switches. Explain missing dependencies and recovery in plain language. Make the active mode obvious.
2. Show why each job matched, what is missing, which evidence backs each claim and why a hold occurred. Show the exact rendered document, letter and answers. Avoid duplicate notices and keep personal content out of notifications.
3. Prefer the Career-Ops UI over a new frontend. Verify the exact version opens privately on the phone. If authenticated owner decisions are unsupported, retain the trusted CLI and mark mobile approval incomplete. A notification click or Kanban move alone cannot approve.
4. Check PDF extraction, layout, clipping and reading order with synthetic content. Confirm regenerated artifacts invalidate previous decisions. Make restarting, pausing, disabling a provider and restoring portal configuration understandable.
5. Reconcile stale docs and commands through the coordinator. Clearly distinguish the demo, local preview and operational workflow. Write the shortest owner setup and recovery guide that a new user can follow.

## Completion and review

- Run scoped tests, `npm test`, `git diff --check` and the offline demo twice. Reuse the same private test state in the replay test, since independent demo launches can use fresh directories.
- Prove native-only parity, failed optional services, budget exhaustion, cached replay, employer promotion, unconfirmed leads, stale approvals, unsupported claims and restart recovery. No paid calls or real notifications in automated tests.
- Apply [bounded review](../matching/review-spec.md). Pin each ticket's base and candidate SHA. Require the current reproduction and an opposite-case test. Consolidate aliases. Stop at two automatic repair batches per ticket, sooner for repeat failures. Report unresolved blockers without waiving them. The prior matching incident already exhausted its own retries.
- Before owner activation, report what was observed versus simulated, exact commands, changed paths and commits, remaining blockers and rollback. Reserve real documents, Vault approvals, external calls, phone testing and scheduled activation for the owner-controlled pilot. Do not announce production readiness on synthetic evidence alone.

**First response to the owner** — identify your actual baseline, any newer fleet work, the first unimplemented ticket and the next demonstrable outcome. Continue the authorized offline work. Never ask for a résumé upload or an API key.
