# Career Pilot deployment and discovery

## Start here · Wave 3 native path

Use Node 24 in the Astra checkout. No installation, model download or account is needed.

~~~sh
node modules/deployment/run.mjs --dry-run
~~~

Open the printed review.html. Compare the saved résumé PDF with the cited evidence, letter and form answers. One example should await review, one should be held for missing professional experience and one employer should be excluded. The command reuses the same private state for a second scan, then exits. Each new launch creates fresh temporary data. The [example settings](example.json) select only injected fakes. The command accepts no profile, credential or live switch.

For optional employer and social discovery use the [Wave 4 pilot](discovery/README.md). The older npm run demo exercises recovery and synthetic judge failures. npm run preview is a separate local model exercise. It does not run this pipeline.

### Review a version

The read-only sample is a static snapshot. Only a current digest on disk and in history can be acted on. Use an owner terminal with the printed folder and digest after reading the entire kit. For a synthetic rehearsal the job is demo:1.

~~~sh
node modules/history/owner-cli.ts approve --root "$folder/history" --artifacts-root "$folder/artifacts" --job-id demo:1 --digest "$version"
~~~

A changed version needs another review. Approval never marks an application submitted. Only the owner may confirm a manual submission. Do not use a stale downloaded preview. A future authenticated host must call resolveReview(root, reference) at open time and protect the relative PDF with the same owner authentication. The opaque reference alone grants no authority. No listener or phone decision route ships here. The Career-Ops link targets the Mac loopback UI, which must be separately available. It does not expose the Mac to a phone.

### Deployment boundary

* [Native adapter](native.ts) expects the [reviewed Career-Ops interfaces](../compat/README.md). The deployment host must check the actual checkout SHA and clean source before passing the pin, and audit portal entries for HTTP-only providers. Supplying a string is not proof of the checkout. The inspected Mac checkout was 51f0708, different from 22a615d. No host command executor is activated. Only a trusted launcher may execute the fixed Node argument arrays under the private data root. The upstream dry-run switch still contacts boards.
* Provide an official posting resolver with independently checked employer identity, stable posting ID, HTTPS URL, current open status, full description and trusted questions. The receipt alone lacks these fields. Use an explicit empty array only for a verified empty form. Unknown requiredness defaults to required. A changed form participates in the job fingerprint and is kept out of matching. Only known public destinations may be fetched. No page text may issue a command. An incomplete scan is an outage, never evidence of closure.
* Choose one loopback model at a time. The existing local adapter sends structured match and draft requests with redirects rejected. Keep manual review. A request for another review policy fails preflight. DeepSeek requires separate redaction, verified model identity, grant and digest policy work before activation. Do not use the historical GPT policy for it.
* The synthetic PDF uses a bounded test renderer. For a supervised trial supply the pinned Career-Ops renderer, a verified template and an independent extractor checking ordered text, page count and clipping. The current sample layout covers selected work only. The kit stores the letter and answers separately. The private preview joins them. Tracker sync is separate and requires an existing, uniquely mapped evaluated row, its upstream identity hash and an owner-confirmed applied event. No tracker row is created automatically.
* Use the [Vault rules](../../docs/automic-vault.md). The test launch contract supplies an empty environment, a single ntfy purpose, a fixed generic packet and cancellation. A trusted host launcher must map the purpose to the owner-approved Vault entry and isolated sender, use stdin for the packet and terminate on timeout. Never wrap the runner or scheduler. No credentials in settings. Fake transport is for tests only. Missing, expired and denied grants leave notifications pending. With notify disabled no delivery receipt is created. Keep paid discovery, external review and notification workers separate.

### Start, stop and recover

1. Run the native rehearsal first. The [launchd example](launch-preview.plist) is disabled, has no trigger, and runs only the synthetic command. Do not install it as a live service. Use launchd as the sole future scheduler after supervised checks. Keep Hermes scheduling off.
2. For preflight errors check Node 24, the checkout pin, manual mode and all injected scan, model and rendering dependencies. A failed local request stays held. Fix the dependency and use the trusted owner reopen flow for a held version. Never silently switch providers.
3. Before changing portal settings, stop the writer, review the full diff and follow the [validated backup and restore procedure](discovery/README.md). Disable optional flags to pause providers. Preserve the history, artifacts, pending notices, native URL list and state directory together. Never clear them to force a retry. Recover state/run.lock only after confirming the recorded worker has stopped.
4. Check the exact PDF and authenticated private link on the physical phone, test one generic notice under the scheduled identity, and verify real local inference, tracker mapping and portal rollback before enabling a schedule. A 390-pixel local WebKit check covered layout, the digest, answer text and the relative PDF link only.

The dry run prints elapsed time and peak Node process RSS. A local two-pass synthetic run took 144 ms and 110 MiB on Node 24.22.1. This excludes Qwen, Chromium and external services. Live model and scheduler benchmarks remain deferred.

## Historical coordinator handoff

Start from the integrated Wave 2 code (`bdfd01b` or a descendant). Verify that the checkout also contains this directory, both discovery plans, the bounded review spec and the Wave 2 runner. A clone of the older local scaffold alone cannot run integration tests.

1. **Wave 3** — use the [five review findings](wave-3-notes.md) and [deployment task J](../../docs/tasks.md). Resolve the four review and evidence issues before personal use and the notification issue before scheduling. Keep the native Career-Ops scan independently runnable. Run manual review by default. The optional remote reviewer is DeepSeek through Automic Vault. This supersedes older GPT references for new work. An unavailable required reviewer holds the job. Human approval remains mandatory and submission stays manual.
2. **Wave 4** — follow the [discovery architecture and six tickets](wave-4.md). This replaces the earlier wave numbers in the two discovery proposals. Do not let a plugin or unavailable social channel delay Wave 3. The compatibility review and synthetic adapter work can proceed alongside Wave 3 in isolated clones.
3. **Activation** — after integration passes, the owner may enable one source at a time. Neither this plan nor a successful demo activates paid services.

Run these from the repository root. The first command prints ID, owned path, dependencies and title. The second prints the complete worker prompt. Use the existing root brief tool for A–J only.

```sh
node modules/deployment/brief.mjs
node modules/deployment/brief.mjs W4-X
```

Capture the base SHA when assigning each brief. Start H, X, S and P in parallel. I consumes the merged offline adapters and Wave 3 runner. J connects only reviewed providers after H and I. Keep a single coordinator and a single writer per path. No automatic nested dispatch. Use the [fleet procedure](../../docs/fleet.md) for clones and reviewed merges.
