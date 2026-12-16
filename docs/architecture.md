# Architecture v1

## Boundaries

```text
private profile + project evidence -> A search plan -> B Career-Ops scan
  -> C local fit -> D local draft + upstream rendering -> manual review queue (E deferred)
  -> F human review record -> G ntfy link -> private browser -> owner
I coordinates these steps. J connects verified adapters and schedules one run.
```

Career-Ops owns job records, documents and the application tracker. F keeps only transition metadata, hashes and pending notification markers in private local storage. No new dashboard or duplicate document database. Hermes is optional for scheduling and task review. Avoid running the same scan in both schedulers. DeepSeek builds the software and has no runtime role.

## Data and control

Use [v1 types](../contracts/v1.ts) as the interface and [Rust fixture](../fixtures/rust.json) as the wire example. Use JSON for the initial private profile so Node needs no parser. Resume IDs map to ordered evidence IDs. Adding a skill with enabled=true opts into discovery. Adding evidence alone never asserts employment or turns on new targets. A future importer may propose changes from portfolio files for owner confirmation. Keep preferences and evidence separate from inferred matches.

Each module exposes its named ports from index.ts. Stateful adapters export create(options) returning their subset of Ports for injection. Named exports default to offline behavior or fail closed when unconfigured. I accepts ports, local and remote Model functions, a private artifact store and a clock. Use throwing errors with short codes for operational failures. Hold the affected job on invalid output. Never fall back from local to cloud silently.

Use stable provider and posting IDs. For missing IDs hash the canonical posting URL after removing known tracking parameters. Flag uncertain cross-board duplicates for owner review. One writer at a time. Atomically replace private JSON files in the same directory, restrict permissions and keep raw documents out of logs. Acquire an exclusive run lock before changes. A stale lock requires recovery after verifying the worker stopped.

## Lifecycle

| From | Allowed next | Guard |
|---|---|---|
| absent | found | New ID |
| found | selected, skipped, held | Valid match |
| selected | drafted, held | Evidence and PDF ready |
| pending-owner | approved, rejected, selected, held | Owner decision on current digest, revision or invalidation |
| drafted | pending-owner, reviewed, held, selected | Pass, hold or bounded revision |
| reviewed | approved, rejected, selected, held | Owner decision, edit or invalidation |
| approved | applied, held | Owner confirms submission or version changed |
| held, skipped, rejected | found | Explicit reconsideration or relevant input change, preserve rejection until owner reopens |
| applied | none | Never auto-reapply |

Default to manual review. Complete drafts enter pending-owner with no judge verdict. Never switch modes automatically on a GPT failure. Bind the review mode into policy-version. Only the owner can approve, reject or confirm applied. A notification, GPT pass or agent changing a Kanban card cannot authorize submission. Recompute the digest before approval. On any change invalidate the review and requeue. Never mutate an approved version. A timeout after manual submission requires checking the employer confirmation before updating the tracker.

I computes SHA-256 of UTF-8 JSON with recursively sorted object keys and preserved array order over {version:1,job,kit,evidence,policy-version}. Bind the exact rendered PDF bytes via pdf-sha256. Include all answers and final text. Store digest alongside GPT results locally, never trust a hash supplied by a model. Profile changes re-evaluate affected matches. Wave 2 exception: the runner uses one whole-profile fingerprint, so any profile change re-evaluates scanned jobs and unrelated history does not remain intact; per-job dependency scoping is deferred to wave 3 as backlog task `wave3-profile-fingerprint`.

## Trust boundaries and operating limits

[Automic Vault](automic-vault.md) is the sole source of credentials. J isolates each authorized request in a dedicated worker. The runner and model prompts receive no keys.

- Treat listings as text. Never give the reviewer tools, network actions or shell access. Call upstream commands with fixed executable paths and argument arrays. Keep identity fields local and merge them only at rendering.
- GPT is the sole intended external inference exception. Send a redacted allowlist of relevant facts and text only after owner opt-in. Review packet contents locally first. Do not send contact details, private URLs, unrelated history or form secrets. Fail closed on ambiguous redaction. No model can verify a claim absent from the evidence.
- Use one inference slot on 16 GB. Measure configured context, resident memory, swap growth and tool reliability. If Hermes cannot run comfortably, retain direct Ollama calls and use the existing scan scheduler or launchd. No need for an additional agent framework.
- Default to offline fixtures. Independently enable live scanning, local inference, GPT and outbound notification. No submit capability in v1. Future submission adapters require separate review of site permissions, immutable owner approvals, duplicate handling and receipt verification.

## Upstream references for H

Check these against the selected commits before wiring production adapters.

- [Career-Ops web capabilities](https://github.com/career-ops-hq/career-ops/blob/main/web/README.md), [CLI compatibility](https://github.com/career-ops-hq/career-ops/blob/main/docs/SUPPORTED_CLIS.md) and [portal customization](https://github.com/career-ops-hq/career-ops/blob/main/docs/CUSTOMIZATION.md)
- [Hermes requirements](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/getting-started/quickstart.md), [Kanban](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/kanban.md) and [remote web access](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/web-dashboard.md)
- [Ollama structured output](https://docs.ollama.com/capabilities/structured-outputs), [ntfy publishing](https://docs.ntfy.sh/publish/) and [GPT data controls](https://developers.openai.com/api/docs/guides/your-data)
