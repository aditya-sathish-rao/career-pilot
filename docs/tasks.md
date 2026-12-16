# Implementation tickets

Run `npm run brief` for the dependency order. Each section specifies pseudocode and acceptance tests. [Task registry](tasks.json) owns paths and exports. Use fake adapters until J. Keep one module per ticket. The coordinator resolves interface changes.

## A — Compile the profile

```text
compile(profile):
  validate unique IDs, known levels and all resume and skill references
  for each enabled skill:
    collect trimmed titles and keywords, deduplicate case-insensitively
    build literal role search phrases from titles and technology
  return stable sorted lists, excluding explicitly banned titles
```

Test adding Rust alongside another skill, disabling Rust, dangling evidence, repeated execution and empty targets. Empty plan means no scan. Preserve master data. Reuse the fixture's JSON shape for private data. Do not infer skill level from a title.

## B — Discover postings

```text
scan(plan):
  if no targets return []
  read an injected snapshot of normalized job records
  validate required fields, HTTPS links and stable IDs
  retain title matches or relevant technology terms in description
  collapse duplicates and surface conflicting records for review
```

Test tracking query variations, missing descriptions, changed listings and identical titles with different IDs. Preserve meaningful URL parameters. Keep upstream scan execution in J. Never interpret search strings as commands. H verifies how portal title filters affect coverage.

## C — Route matches and run local inference

```text
match(profile, job, local):
  skip hard exclusions before inference
  request structured match using eligible resumes and verified evidence
  hold on uncertain mandatory requirements or invented IDs
  return chosen resume, reason and relevant evidence IDs
```

Export createLocal(options) returning a Model for match and draft only. Inject fetch and use loopback Ollama, timeouts and validated JSON. Reject judge calls. Test the fixture's three outcomes with a fake model, simulated outage, invalid resume and attempts to promote project experience to professional. A missing model must never trigger paid inference.

## D — Draft and render

```text
draft(profile, job, match, local, feedback):
  select cited evidence and role-specific resume order
  ask for claim arrays using Career-Ops writing guidance and local voice samples
  reject unknown evidence, unsupported numbers and altered employment level
  leave uncertain questions unanswered
  render with injected renderer, hash actual PDF bytes and persist privately
  return Kit with hash and all final text
```

Use a test renderer with synthetic bytes. Verify changed bytes change the hash. Test claim provenance, formatting, missing answers and feedback. Use formal CV language and personal letter samples. Optional Humanizer edits must precede review and repeat evidence checks. Never invent metrics or send raw writing samples externally.

## E — Deferred until owner opts in — Independent review

```text
judge(job, kit, evidence, digest, remote):
  block unanswered required questions and missing references
  project only sanitized text, requirements and relevant facts
  request structured verdict for accuracy, relevance, voice and completeness
  validate enums and arrays, force hold for unsupported claims or malformed output
  attach caller digest and return Review
```

Follow [Automic Vault](automic-vault.md). Export createRemote({transport}) returning a judge-only Model. Use a fake client for tests. No prior fit score or local rationale in the packet. Include a redaction preview, opt-in, request budget, timeout and refusal handling. Test planted contact details in free text, fake instructions, unsupported pass, changed facts and exhausted budget. Review issues fed back to D are data only.

## F — Durable owner decisions

```text
append(event):
  under exclusive writer lock load history for hashed job key
  ignore exact replay, reject stale from-state or forbidden transition
  validate digest, actor and owner-only action source
  atomically persist history and pending notice metadata
latest(job-id): return last durable event or null
```

Implement the lifecycle in architecture.md. Supply a local owner CLI for approve, reject, request changes and confirm applied. Separate owner actions from worker input. Use a trusted interactive session, never accept model-provided actor strings as proof. Require a fresh digest comparison before approving. Test restart, concurrent writers, stale approvals, illegal transitions, duplicate events and corrupt history. Keep reviewer comments private.

## G — Phone delivery

```text
notify(job-id, digest):
  resolve an opaque review reference using injected private link resolver
  validate configured HTTPS destination and private dashboard host
  send a generic ready message with a view link through injected transport
  acknowledge success per job-id and digest, retain failed delivery for retry
```

Use create({transport}) for outbound ntfy delivery. J owns the live [Automic Vault](automic-vault.md) worker. Use a private authenticated topic. No resume, names, decision links or access tokens in payloads. Verify payload snapshots, duplicate calls, timeout handling and invalid host. A crash between delivery and acknowledgement may repeat a notification. No repeated application action is allowed.

## H — Verify upstream compatibility

```text
for Career-Ops, Hermes, Ollama and ntfy:
  record release or commit, license, public source link and tested interface
  separate documented capability from executable proof
  supply minimal fictional input, expected output and fallback
```

Verify the [Automic Vault](automic-vault.md) launch assumptions without requesting secrets. Deliver modules/compat/README.md with proposed pins and checks. Verify scan output, portal filter scope, application kit import/edit support, renderer, tracker updates, UI remote access, Hermes context minimum, review dispatch and cron working directory. Check whether a phone decision has an authenticated human identity and stable version. Report unsupported features explicitly. Never assume a private web route is a supported API. No install or live account required.

## I — Integrate the offline demo

```text
run(profile, ports, local, remote, store, clock):
  lock run, load checkpoint and pending notices
  plan = compile(profile)
  for job in scan(plan) sequentially:
    resume durable stage or skip finished versions
    persist found, call match, persist skip/hold or selected
    for attempt in 0..2:
      draft and persist immutable artifacts before drafted
      recompute digest and hold incomplete kits
      if manual: persist pending-owner, queue notice, break without any judge call
      otherwise judge using only the selected facts
      if pass and all checks clean: persist reviewed, queue notice, break
      if revise and attempt < 2: persist selected and feedback, continue
      persist held and break
    on job error: record safe reason, isolate failure and continue
  deliver pending notices, record receipts, release lock in finally
```

Deliver `node modules/runner/demo.mjs` using temporary storage, fixture inputs, fake clients and zero external I/O. Assert one review notice, one hold and one skip. Repeat against same state, interrupt after drafting, reject stale approvals, disable Rust, change an artifact and exhaust the revision limit. Persist attempts across restarts. Demonstrate approved remains distinct from applied. Document actual output.

## J — Connect the deployment

```text
read H compatibility report and pins
wire verified upstream adapters to I with explicit feature flags
validate profile plan and preview portal diff, preserve manual entries
snapshot original config before any authorized atomic update
run once in dry mode, then document owner-controlled staged activation
```

Implement the [Automic Vault](automic-vault.md) launch boundary and failure tests. Deliver modules/deployment/README.md, example configuration without secrets, launch templates and rollback steps. Include resource benchmarks and a single scheduler choice. Verify that the exact reviewed kit can be opened on mobile. If no supported import exists, use a private read-only artifact preview and link back to Career-Ops. If no verified owner approval exists, document the trusted CLI path and mark mobile approval pending. No custom dashboard, public listener or employer submission. Test enable/disable, failed preflight and restore against temporary directories.

## wave3-profile-fingerprint — Per-job profile dependency fingerprint (backlog)

Deferred from wave 2. Replace the runner's whole-profile fingerprint with a per-job dependency
fingerprint over the profile inputs each job's match, draft and exclusion path consumes (relevant
skills and resumes, cited and eligible evidence, exclusions), so profile changes re-evaluate only
affected matches and unrelated history remains intact. Wave 2 keeps whole-profile invalidation as
documented in the runner README and architecture.
