# Career Pilot deployment and discovery

## Coordinator handoff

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
