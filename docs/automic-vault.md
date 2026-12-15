# Automic Vault handoff

Every external credential must come through the owner's Automic Vault setup. Follow the host's agentic-dev-env/docs/guides/secrets.md. No secret belongs in this checkout, shell profiles, dotenv, Hermes settings, LaunchAgent configuration, arguments, logs, artifacts, prompts, test output or agent handoffs. No fallback to ambient credentials or SDK auto-discovery.

## Ownership

| Consumer | Boundary | On failure |
|---|---|---|
| DeepSeek development fleet | Existing host launcher or model proxy. The repo never configures its credential. | Stop the affected development session |
| Git operations | Existing host workflow. Never request a GitHub token for local clones. | Keep changes local |
| E, GPT judge | J runs a single review in an isolated process with only its Vault grant | Hold the application without approval |
| G, private ntfy | J runs a separate sender with only its Vault grant | Keep the notice pending |
| Local inference, profile, renderer, scheduler and tests | No grants | Stay offline or report unavailable |

The host documents per-launch injection. A short process lifetime does not guarantee provider-side expiration. If the broker issues expiring tokens, respect expiry and require a new grant on the next authorized attempt. Never store or refresh credentials in Career Pilot.

## Integration contract

E exports createRemote({transport}) and G exports create({transport}). The transport takes a structured data packet and returns sanitized data or a stable error code. No raw API key parameter. E and G provide fake transports for all development. J owns the real provider transports and the process launch boundary. Use separate fixed destinations for each service. Additional authenticated providers require an explicit Vault mapping before activation.

    if offline: use fake transport without invoking av
    if live flag off or grant missing: return unavailable
    select a fixed worker and owner-approved Vault entry by purpose
    launch via av inject <entry-name> -- <worker> with a clean parent environment
    pass the validated packet over stdin, never model-generated command text
    worker makes one request, returns sanitized result and exits
    timeout, denial or rejection: discard raw errors and return unavailable

Use the owner's actual broker-supported launch method if it differs. Only J's isolated worker may consume its injected credential. No child processes from that worker. Do not wrap the entire scheduler, agent fleet, npm test or browser in a credential-bearing launch. Do not reuse the development model grant for GPT.

## Acceptance

H documents supported launch and unattended behavior from public docs or owner-provided non-secret instructions. J uses a fake launcher and proves zero launches offline, separate grants, denied and expired access, timeouts, no ambient fallback and no sensitive values in captured output. I checks held review and pending notification states. Owner verifies one synthetic review and one generic notification under the actual scheduled identity before enabling unattended runs. If Vault needs interaction, keep affected work pending for a supervised run. Never weaken the owner's approval policy.
