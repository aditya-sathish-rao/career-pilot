# Task H - Compatibility probe

Inspection date: 2026-12-15 (UTC). Base commit: `09382d6`.

This directory is an investigation report only. It has no runtime exports and adds no
dependencies. No upstream project was installed, cloned into this repository, or executed,
and no live account, model, notification, or application submission was used. All upstream
findings below come from public documentation and public source at the pinned commits.
Local observations are limited to `node --version` (`v24.22.1`), `npm --version` (`11.19.1`),
and `av --version` / `av --help` / `av inject --help` (`av 4.23.0`). Treat every other item
as documented capability, not executable proof.

## Proposed pins

| Project | Proposed pin | License | Public source and tested interface |
|---|---|---|---|
| Career-Ops | `career-ops-v1.41.0`, commit `22a615dd3907d924bbb2995dbe76f64056a73f2e` | MIT | https://github.com/career-ops-hq/career-ops . CLI entry points: `node scan.mjs --json`, `node generate-pdf.mjs`, `node set-status.mjs`, `node merge-tracker.mjs`, `node application-artifacts.mjs`, `node import-tracker.mjs`. Node engine in `package.json`: `^22.13.0 || >=23.4.0`. Web package: `web/`. |
| Hermes Agent | `v1.0.4`, annotated tag `1afa1d5329a971289fd52f00210d4b4b98e85da6`, commit `3158e0779add50282a6fa69e16e4eb2a26a9a623` | MIT with a third-party OAuth client notice in `LICENSE` (do not reuse Nous Research's Google OAuth client) | https://github.com/NousResearch/hermes-agent . Interfaces: `hermes cron create ... --workdir`, `hermes kanban ...`, `hermes webapp ...`, `hermes dashboard ...`, and project skills under `.agents/skills/`. |
| Ollama | `v0.40.22`, commit `e6d2dbc2842c67bbb5d5c3fa84139e7c226fe694` | MIT | https://github.com/ollama/ollama . Loopback HTTP API: `POST http://127.0.0.1:11434/api/chat` with `stream: false` and `format` set to a JSON schema; OpenAI-compatible mode also supports `response_format`. Docs: https://docs.ollama.com/capabilities/structured-outputs . |
| ntfy | Server and clients `v2.38.4`, commit `69eb1dca47729c30849bb688e521f7c95dd2aba9` | Apache-2.0 | https://github.com/binwiederhier/ntfy . Publishing interface: HTTPS `POST`/`PUT` to `/<topic>` with headers such as `Title`, `Priority`, `Click`, `Actions`, and `Authorization`. Docs: https://docs.ntfy.sh/publish/ . |

The Ollama documentation site is rolling and is not versioned to the same commit as the
binary. Before J wires it, recheck the page against the pinned release and record the model
tag plus digest separately. Ollama models are not pinned by this task.

### Dependency and pinning risks

- Career-Ops `package.json` pins `playwright` exactly at `1.65.1`, but several other
  dependencies use caret ranges and the repository does not commit a root lockfile at the
  pinned commit (only `web/package-lock.json` exists). A fresh `npm install` is therefore not
  fully reproducible. J should pin the checkout commit and capture the resolved dependency
  tree or add a reviewed lockfile outside the upstream checkout before activation.
- Career-Ops `postinstall` attempts to download Playwright Chromium. H did not run it.
  J must install with explicit owner approval and an offline-friendly plan, not as part of
  tests or ordinary worker launch.
- Hermes ships an installer script and many mutable runtime surfaces. Pin the tag and commit,
  verify the installed version, and do not let `hermes update` run unattended.
- ntfy's hosted `ntfy.sh` service version is not under this pin. For a reproducible pin,
  self-host v2.38.4 or record the hosted server version at check time. Pin the mobile client
  release separately; the protocol, not the app build, is what this repository depends on.

## Upstream capability findings

### Career-Ops

Observed in public source at `22a615d`:

- **Scan output.** `scan.mjs` writes new offers to `{DATA_ROOT}/data/pipeline.md` as
  `- [ ] {url} | {company} | {title}`, records all seen URLs in
  `{DATA_ROOT}/data/scan-history.tsv`, and appends run counters to `data/scan-runs.tsv`.
  `--json` emits one `careerops.scan.receipt@1` object on stdout with fields such as
  `scanned`, `skipped`, `found`, `filtered`, `duplicates`, `added`, `added_urls`, `errors`,
  `unverified_zero`, `partial`, `dry_run`. It does not include job descriptions in the
  receipt or pipeline row. B currently expects normalized job records with a description;
  J must either supply a snapshot from its own adapter or fetch/archive a description after
  discovery. Do not parse private web routes as a scan API.
- **Portal filter scope.** `title_filter.positive` and `title_filter.negative` judge the
  posting title only. Optional `field_filters` plus a target's `filter_on` can gate on
  another provider-supplied field (for example an occupation code); `filter_on: [title, noc]`
  requires both. A target without `filter_on` stays title-only. A posting missing the declared
  field passes and is counted, and a target that never supplies it gets a warning. Other
  filters such as location, content, language, employment type, salary, workplace, posting
  age, and history recheck are opt-in and separate. A scan is bounded by `portals.yml`; it
  is not a general search.
- **Application kit import/edit support.** There is no documented supported import or edit
  format for a Career Pilot `Kit` (resume claims, letter claims, answers, digest). What
  exists is different: `application-artifacts.mjs` manages paths for a JD and versioned
  tailored CVs plus a reuse decision; `generate-pdf.mjs` renders HTML to PDF; the web CV page
  edits `cv.md` or CV Studio edits its own report-scoped files; `import-tracker.mjs` imports
  a tracker CSV export from other tools; `prepare-application.mjs` prints ATS prefill data
  from `config/profile.yml` and an output PDF. None imports an external JSON kit or exposes a
  stable kit edit API. J should keep the kit private and either pass HTML to the pinned
  renderer or use a private read-only preview with a link back to Career-Ops, as the ticket
  permits.
- **Renderer.** `generate-pdf.mjs` converts one HTML file to one PDF through Playwright and
  headless Chromium, or renders a batch manifest through one shared browser. It supports
  `--format=letter|a4`, `--report=N`, `--kind=cv|cover`, `--max-pages=N`, `--strict-pages`,
  `--strict-fact-check`, `--skip-fact-check`, section-order checks, fact checks against
  `cv.md`, and a PDF manifest at `data/pdf-index.tsv`. It requires the Playwright Chromium
  browser download. H did not install or run it. The ticket's injected test renderer remains
  the offline fallback.
- **Tracker updates.** `set-status.mjs` is the canonical writer: it validates the target
  state against `templates/states.yml`, uses the shared tracker lock, atomically replaces
  `data/applications.md`, updates only the matched row's Status and Notes cells, and appends
  to `status-log.tsv`. `merge-tracker.mjs` merges pending tracker TSV rows; `dedup-tracker.mjs`
  and `normalize-statuses.mjs` maintain consistency. A private F history store can keep only
  transition metadata and hashes, but the user-visible tracker state lives in Career-Ops.
- **UI remote access.** `web/` is explicitly alpha. It binds IPv4 loopback by default and has
  no login; widening with `CAREER_OPS_WEB_ALLOWED_HOSTS` or `-H` exposes CV, pipeline, and
  reports to the network, with only a Host header filter that is not authentication. The
  source recommends an SSH tunnel. Do not treat its private routes as a supported API, and
  do not expose it directly to a phone.
- **Application answers and writing guidance.** `modes/_writing.md` provides the native
  voice/style rules, and `reports/` embeds evaluation and draft answers, but these are files
  and agent prompts, not an importable review API. Listing content must stay data.

### Hermes Agent

Observed in public source at `3158e07`:

- **Context minimum.** The v1.0.4 quickstart requires a model with at least 64,000 tokens of
  context and says smaller windows are rejected at startup. For local models it recommends
  setting the context explicitly (for example `-c 65536` for Ollama). On the 16 GB target this
  is a real memory constraint; owner.md's instruction to test Qwen3.5 4B then 9B, one
  inference slot at a time, and record memory and swap remains required.
- **Cron working directory.** Cron jobs default to detached execution: no project
  `AGENTS.md`/`CLAUDE.md` is loaded and tools use the gateway's launch directory. Passing
  `--workdir <absolute-existing-dir>` or `workdir=` injects project rules from that directory
  and sets terminal/file/code tools there. Relative paths and missing directories are
  rejected. Non-interactive cron runs never prompt to trust a project and never auto-trust
  one; a project skill under `.agents/skills/` loads only if that repo was already trusted.
  Script-only (`--no-agent`) scripts must live inside `$HERMES_HOME/scripts/`, and their
  environment is sanitized so Hermes-managed provider credentials do not flow to them.
- **Review dispatch.** Kanban has `kanban.review_dispatch` default `true`: a worker ending
  with `kanban_request_review` enters `review`, and the dispatcher claims it with the bundled
  `sdlc-review` skill. The reviewer approves with `kanban_complete`, requests changes with
  `kanban_request_changes`, or blocks. Setting `review_dispatch: false` gives a human-only
  review board. This is a code/task review queue, not an application approval gate, and it
  has no per-user owner identity. Also, the Kanban dashboard plugin's `/api/plugins/` routes
  bypass dashboard HTTP auth by design, so it must not be exposed on a shared or public bind.
- **UI remote access.** `hermes dashboard` is deprecated for hosting chats and is slated for
  removal. The supported browser surface is the gateway Webapp (`hermes webapp`), with
  remote sign-in via Nous Portal OAuth, self-hosted OIDC, username/password on a trusted LAN
  or VPN, or a deployment session token. Any non-loopback bind or non-loopback
  `webapp.public_url` engages a fail-closed sign-in gate. However, Hermes is explicitly
  "one owner per Hermes": every signed-in user acts as the same owner and shares chats,
  memory, tools, and terminal. There are no per-user permissions inside a profile. Do not
  expose the deprecated dashboard or widen a bind without an auth provider.
- **Phone decision identity and stable version.** Hermes v1.0.4 is a tagged release, but it
  does not provide an application decision or approval endpoint with a per-decision human
  identity. Its sign-in establishes access to the owner's agent, not a durable approval
  record. The dashboard is deprecated and the Webapp/desktop/mobile surfaces are changing;
  no private web route should be assumed to be a supported API. Therefore H does not find a
  phone path that satisfies both "authenticated human identity" and "stable version" for
  owner approval. The fallback is F's trusted local CLI action, with phone access limited to
  a generic ntfy link or a version-pinned private read-only preview, marked pending until
  verified on a physical phone.

### Ollama

Observed from the public structured-outputs page and the Ollama repository metadata:

- Structured outputs are a documented local capability: POST to the loopback chat endpoint
  with `stream: false`; set `format` to a JSON schema (or use the OpenAI-compatible
  `response_format`); the response content is a JSON string that the caller must still parse
  and validate. Temperature 0 is recommended for determinism.
- The documentation states Ollama Cloud does not currently support structured outputs. Career
  Pilot must use loopback only, inject fetch, enforce timeouts, validate output against the
  schema and evidence IDs, and never silently fall back to a paid or cloud provider.
- v0.40.22 is MIT licensed. The docs page is not pinned to that exact commit, so verify the
  endpoint behavior and the chosen model's structured-output support against the installed
  release before activation. No model was run in H.

### ntfy

Observed from the public publish documentation at inspection date:

- Publishing is an HTTPS `POST`/`PUT` to a topic, with `Title`, `Priority`, `Tags`, `Click`,
  `Actions`, and `Authorization` headers. Topic names are effectively passwords when
  authentication is not configured, and ntfy advises an unguessable topic. For protected
  topics, Basic auth or a bearer access token is supported; the docs warn that Basic auth is
  only base64, so HTTPS is required. Avoid the `?auth=` query parameter because URLs leak to
  logs and history.
- Action buttons support up to three actions, including `view` and `http`; an HTTP action
  can call a URL, but the notification itself does not authenticate the human. A private
  topic token is a shared secret, not proof of who tapped a button.
- Limits include 4,096 bytes per text message (larger bodies become attachments on the
  server), default request/rate limits, and on ntfy.sh a daily message cap. Bodies must stay
  short and generic; never put candidate names, resume text, decision links containing
  tokens, or application details in the payload.
- Proposed use: publish a generic ready message with a view link to a private review host,
  authenticated as a separate Vault grant. The notification is not the approval mechanism,
  and phone approval remains pending until an authenticated stable path is verified.

### OpenAI data controls boundary

Observed from the public OpenAI data-controls page at inspection date:

- API data is not used to train or improve OpenAI models since 2023-03-01 unless the customer
  explicitly opts in to share data.
- By default, abuse-monitoring logs may contain prompts and responses and are retained for up
  to 30 days, unless longer retention is legally required or necessary for harm protection.
  Modified Abuse Monitoring or Zero Data Retention is available only to eligible customers
  with prior approval and additional requirements. Under ZDR, `store` is treated as false
  for `/v1/responses` and `/v1/chat/completions`, and some endpoints still retain application
  state or are ineligible.
- Therefore E must keep the redaction preview, explicit owner opt-in, request budget, and
  fail-closed behavior even with a no-training default. H did not configure or call OpenAI.
  Only a redacted allowlist packet may leave the machine, and the key must come from the
  separate Vault grant in J.

## Automic Vault launch assumptions

`docs/automic-vault.md` assumes an `av inject <entry-name> -- <worker>` launch that gives a
named secret to one isolated process with a clean environment. Observed local CLI help for
`av 4.23.0` shows a different invocation shape:

- `av inject [--replace-existing-env] [--allow-missing-keys] +KEY [+KEY...] [--] COMMAND ...`
- `av inject [--replace-existing-env] [--allow-missing-keys] -- COMMAND ...` runs an approved
  script.
- `av inject --mode=fd +KEY:FD [+KEY:FD...] -- COMMAND ...` delivers each secret through an
  anonymous pipe at file descriptor 3 or higher, requires Approval, and removes the named
  variables from the command's environment.

The host secrets guide uses `av inject +MODEL_API_KEY -- ...`, consistent with the `+KEY`
form. The career-pilot document's pseudocode uses `<entry-name>` without `+`. J should use
the verified `+KEY` form (or an approved script / fd mode) and record which form passed the
owner's live launch check. `--replace-existing-env` exists but H did not test whether it
provides the full clean-parent-environment guarantee; J must pass a minimal explicit
environment and prove no ambient fallback. FD mode requires Approval, so an unattended
scheduled run must not assume it is non-interactive. If Vault requires approval or
interaction, the affected review or notification stays pending for a supervised run, per the
existing policy.

H verified the CLI help and host guide only. H did not run `av list`, `av scan`, `av save`,
or any command that retrieves a secret. Live checks still required for J and the owner:
separate GPT and ntfy entries, zero launches while offline or live flag off, missing/denied
grant, expired grant handling, timeout, no raw error or secret in captured output, no child
processes from the credential-bearing worker, and no secret in scheduler config, Hermes
settings, logs, artifacts, or prompts.

## Minimal fictional probes, expected results, and fallbacks

These are proposed probes for H's compatibility checks. None were executed against a live
service in H. Use synthetic values only and fake transports where possible.

| Upstream | Minimal fictional input | Expected output | Fallback |
|---|---|---|---|
| Career-Ops scan | Pinned checkout plus a temporary data root; one local-parser target returning `[{"title":"Rust Developer","url":"https://example.invalid/jobs/1","location":"Remote"}]`; `title_filter.positive: ["Rust"]`. Run `node scan.mjs --dry-run --json`. | JSON receipt with `version: "careerops.scan.receipt@1"`, `dry_run: true`, one matching URL in `added_urls` (or dry-run equivalent), no error; rerun produces no duplicate. | Use the B injected snapshot and fake adapter. On error or outage, no live scan and no private route parsing; hold or keep manual entry. |
| Career-Ops portal filter | Synthetic title `Rust Developer` and a job with description `Rust` but title `Office Manager`, with only `title_filter.positive: ["Rust"]`. | Title match passes; description-only post does not pass unless `content_filter` or a declared field is explicitly configured. | Keep filtering in B/plan and surface coverage reasons; do not infer description matches from title filters. |
| Career-Ops renderer | Synthetic HTML containing `<h1>Sample Candidate</h1><p>Rust and Tokio project.</p>`; run `node generate-pdf.mjs sample.html sample.pdf --format=a4 --report=1` after owner-approved install. | Non-empty PDF bytes written inside the workspace and a manifest row linking report and PDF; extracting text finds the heading and paragraph. | Use the injected test renderer with synthetic bytes; if browser is missing, hold and report renderer unavailable. |
| Career-Ops tracker update | Synthetic `data/applications.md` with one row; `node set-status.mjs --row 1 Responded --note "synthetic check" --json`; rerun the same command. | First run updates only Status/Notes under lock and appends one `status-log.tsv` row; second run is an idempotent no-op. | F keeps durable transition metadata; Career-Ops tracker remains unavailable offline. |
| Hermes cron | Synthetic workspace `/tmp/synthetic-career-pilot` as an absolute existing trusted repo with `AGENTS.md`; create a no-agent or prompt cron with `--workdir /tmp/synthetic-career-pilot`. | Job stores the absolute workdir; a run uses that directory for tools, loads its project rules/skills only if trusted, and never prompts. | Use launchd with explicit `WorkingDirectory`, or direct Ollama plus the existing scan scheduler. Do not rely on gateway cwd. |
| Hermes context | Configure a local model through Ollama with `-c 65536`; start one Hermes chat; also test a smaller context. | 64K context is accepted; smaller context is rejected at startup. Measure RSS, swap growth, and tool reliability on the 16 GB host. | If Hermes cannot fit comfortably, keep direct Ollama calls and drop Hermes from the runtime path. |
| Hermes review dispatch | Trusted Kanban board with `review_dispatch: true`; one synthetic card; worker calls `kanban_request_review`. | Card moves to `review`; dispatcher claims a reviewer with the bundled review skill; reviewer ends with `kanban_complete`, `kanban_request_changes`, or `kanban_block`. With `review_dispatch: false`, the card waits for a human. | Use human-only review or F CLI decisions. Never use Kanban as application approval or expose the plugin API on a public bind. |
| Ollama structured match | Loopback `POST /api/chat` with `stream:false`, a pinned model, and a JSON schema for `{decision, reason, resume-id, evidence-ids}`; prompt contains only synthetic fixture facts and asks for `decision: "draft"`. | `message.content` parses as JSON and validates with an allowed decision and only known evidence IDs. Invalid JSON, unknown IDs, or timeout holds the job. | Return unavailable or hold; use fake model offline; never fall back to paid/cloud inference. |
| ntfy publish | Fake transport or, with owner approval, `POST https://<ntfy-host>/<private-topic>` with `Authorization: Bearer <from Vault>`, `Title: Career review ready`, `Click: https://<private-review-host>/r/<opaque-ref>`, body `Application review ready`. | 2xx success; payload under 4 KB; no candidate name, resume, answer text, decision token, or credential; delivery retained only when send fails. | Keep notice pending for retry by job-id and digest; deliver a generic message only. No repeated application action. |
| Phone decision | Open a review on the phone over the owner's VPN with the chosen host. | Only pass if the exact pinned version has an authenticated owner identity and a documented, stable approval route; otherwise show read-only preview and leave approval to the trusted CLI. | Keep phone approval pending; use F trusted CLI approval. |

## Unsupported or unproven items

- No supported Career-Ops API to import or edit Career Pilot's application kit.
- No supported Career-Ops authenticated remote UI; the web app is alpha, loopback-first,
  unauthenticated, and has only a Host allow-list. Private routes are not an API.
- No supported Hermes application approval API, and no per-user identity inside one Hermes
  profile. The standalone dashboard is deprecated; its Kanban plugin routes bypass HTTP auth.
- No supported phone decision path with both an authenticated human identity and a stable
  version. ntfy provides delivery and topic-level auth, not human approval identity.
- No executable proof in this task for scan output, renderer, tracker writes, Hermes
  context/CPU/memory fit, review dispatch, cron workdir, Ollama schema output, ntfy delivery,
  OpenAI data controls, or Automic Vault injection. Those require J's fake-launcher tests and
  the owner's supervised live checks.
- No install, live account, live scan, live model call, live notification, secret read, or
  application submission was performed in H. Public source inspection only; no upstream
  source was copied into this repository.

## Proposed pre-activation checks for J and the owner

1. Confirm each pinned commit resolves to the recorded SHA/tag, recheck licenses, and record
   the resolved dependency tree before any install.
2. Run Career-Ops offline probes against temporary synthetic data: scan receipt and dedup,
   title-only filter scope, renderer with a browser installed or fake renderer, tracker
   update and idempotent retry, CSV tracker import boundary, and no kit-import assumption.
3. Verify Hermes 64K context and 16 GB memory/swap behavior with Qwen3.5 4B then 9B, one
   inference slot at a time. Confirm cron `workdir` injects rules and that project skills
   stay untrusted until explicitly trusted. Verify review dispatch with `review_dispatch`
   both true and false. Do not activate live schedules in development.
4. Verify Ollama loopback-only structured output on the pinned release and model, including
   invalid JSON, schema failure, timeout, outage, and no cloud fallback.
5. Verify ntfy separate grant through Vault, HTTPS private topic, generic payload snapshot,
   failure retention, duplicate handling, and phone access with VPN on and off. Verify
   locked-screen delivery on iOS and the mobile client version.
6. Verify Automic Vault `av inject +KEY -- <worker>` with a fake launcher first: zero launches
   offline, separate grants, denied/expired/timeout behavior, clean parent environment, no
   ambient credential discovery, and no sensitive values in output. Confirm whether the
   selected mode requires interactive approval; if so, keep work pending for a supervised run.
7. Verify OpenAI redaction preview, explicit opt-in, spending cap, request budget, separate
   grant, and default retention understanding before any real review. With GPT disabled,
   reviews must stay held.
8. Confirm phone approval remains pending until an authenticated, stable, documented owner
   identity path is verified. Until then use the trusted local CLI path in F and never treat
   a notification, chat message, Kanban card, or private web route as approval.
