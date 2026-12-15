# Owner checklist

## Now

No accounts, credentials or resumes are required for A–I. Give agents the repository and their [individual briefs](fleet.md). Keep actual personal data away from hosted coding agents. Reserve the Mac for one local inference worker even if many coding agents run remotely.

## Before personal use

1. Create a private data directory outside the checkout, readable only by your account. Keep a backup. Start with a copy of [the synthetic example](../fixtures/rust.json) there. Replace the profile with your own evidence, resume mappings, roles, location constraints and exclusions. Location policy is an extension requiring a coordinator contract update before automatic filtering.
2. Supply a master CV, a few genuine writing samples and verified project descriptions. Label learning, project and employment evidence separately. Decide which skills should trigger searches. Never give a coding agent your real documents.
3. Review H's proposed pins and installation steps. Test Qwen3.5 4B first, then 9B, one at a time. Run three representative synthetic tasks repeatedly with the browser open. Record time, correct tool calls, memory pressure and swap growth. Check Hermes' actual minimum context for the pinned release. Prefer the larger model only if stable. Use direct Ollama if Hermes cannot fit.
4. Choose a private VPN, pair the phone, and configure authenticated access. Install ntfy and subscribe to a private topic. Test over cellular with VPN on, then confirm the review page is unavailable with VPN off. For iOS, verify locked-screen delivery. Keep notifications generic.
5. Manual review is the default. Skip benchmarks and GPT setup for now. Later, choose a GPT model and spending cap, inspect the sanitized example request and opt in only if acceptable. Confirm separate GPT and ntfy grants in [Automic Vault](automic-vault.md) through your existing host setup. Test scheduled access with fictional data. Keep credentials out of the scheduler. No secrets in Git, shell history or chat. If GPT is explicitly required and fails, hold that review.
6. Review a dry run, approve one fictional kit and verify the tracker still shows no submission. Reject another, edit a third and check that its old review cannot authorize the changed documents. Verify phone access to the exact PDF and answers. If approval requires CLI, use a trusted private terminal session until browser approval is verified.
7. Enable one manual scan, compare with real listings, then activate a single schedule. Check restart after login and recovery after power loss. Verify sleep and disk unlock behavior on the headless Mac. Keep a way to disable scheduling from the main device.

## Stop and recover

Disable the selected schedule first. Preserve history and pending receipts. Restore the last validated portal configuration, verify upstream pins and rerun the offline demo. Reconcile any uncertain employer submission manually. Never reset the tracker to replay a failed notification.
