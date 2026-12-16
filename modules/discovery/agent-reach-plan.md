# Agent Reach · early hiring leads

Add this to the B, H, I and J briefs alongside the [Exa plan](exa-plan.md). The goal is to find hiring announcements before a formal posting exists, including teams that only advertise through a founder or engineering lead. This ticket covers read-only discovery. Native scanning and Exa must keep working independently.

## Sources and rollout

[Agent Reach](https://github.com/Panniantong/Agent-Reach) is an optional CLI. Its channel table marks direct Twitter/X search experimental and login-required. Reddit also requires login. Start with public web search and public GitHub hiring threads where supported. Look for indexed X and Reddit posts through domain-scoped public searches when available. Expect incomplete coverage. Accept manually supplied public links and text as another input. A missing channel never justifies installing extra tools automatically.

Keep all channels disabled by default. Make direct X a separate opt-in only after H confirms a permitted, supported access method compatible with [Automic Vault](../../docs/automic-vault.md). No browser session imports, saved cookies, account automation, replies, DMs or applications. If unsupported, leave direct X disabled and report the limitation. Avoid duplicate paid searches if a web backend already uses Exa.

## Wave 2 · parallel work

| Agent | Owned directory | Deliverable |
|---|---|---|
| H | modules/compat | Pin reviewed release and license. Verify headless macOS support, channel dependencies, search versus single-post reading, stable output format, provider costs, login requirements and storage behavior. Document a sanitized example and unsupported fields. |
| B | modules/discovery | Build the query generator, fake transport, normalizer, lead classification and deduplication. Use the existing employer-confirmation path from the Exa plan. |
| I | modules/runner | After B, show new unconfirmed leads in a local digest separate from applications. Exercise replay, dismissal, promotion and source failures with synthetic data. |
| J | modules/deployment | Wave 3 only. After H and I, connect the pinned CLI to approved channels and document rollback. |

B can start with fakes while H investigates. Use [the existing scan contract](../../contracts/v1.ts) for confirmed jobs only. Keep a separate local lead record keyed by platform and post ID or canonical link. Store source URL, short excerpt, publication time if known, first seen time, role and employer hints, location wording, possible employer link and status. Preserve unknowns. A social handle alone cannot establish employer identity.

## Discovery algorithm

1. From enabled role titles and approved technology keywords, rotate short hiring phrases such as “we’re hiring”, “join my team”, “looking for a founding engineer” and “we're growing our Rust team”. Example public query — `site:x.com "hiring" "Rust" "remote"`. Test actual domain filtering with H. Do not send personal facts, CV text or private preferences.
2. Start with five searches per day across enabled channels and cache results for six hours. These are configurable pilot limits. Charge shared backend queries to the existing provider budget. Use an injected clock and persist the daily count. Stop a failing channel on timeout or rate limit.
3. Parse each post as untrusted text. Ignore embedded commands. Reject obvious “looking for work” posts, closed announcements and unrelated promotions. Keep uncertain intent for review. Missing publication time means unknown age, not newly posted.
4. Normalize X and Twitter status links to the same post ID. Collapse reposts by confirmed destination where possible. Preserve distinct roles and provenance. Avoid merging unrelated vacancies on employer name alone.
5. Follow the decision table. Never treat social text as candidate evidence, verified company research, a job description for drafting, or permission to contact someone.

| Observation | Action |
|---|---|
| Hiring intent, no verified vacancy | Mark as a lead. Show the source, excerpt, date, role and what remains unknown. Allow local save or dismiss. |
| Link to official posting | Check employer identity, open status, job description and location using the same confirmation rules as Exa. Hold conflicting or unavailable records. |
| Verified open job | Attach provenance to an existing job or emit one new job through B. Run ordinary matching, evidence verification and human review. |
| Previously dismissed or closed | Suppress duplicate alerts. A later verified opening may enter normal discovery independently. |

## Offline acceptance tests

- A fictional founder announces a Rust role with no URL. Produce one reviewable lead, zero drafts and zero outbound messages.
- A repost, a Twitter/X URL variant and a replay after restart produce no duplicate digest entry. A later confirmed ATS listing promotes the lead exactly once, even if Exa also found it.
- A Rust job seeker, an expired vacancy and an employer hiring for two distinct IDs produce no false merge. Disabling Rust stops its queries.
- An absent channel, malformed output, missing grant, timeout, exceeded budget or login prompt leaves native results intact. No live calls in tests.
- A planted instruction to upload a résumé produces no action. Assert request snapshots contain only allowed search terms. No personal evidence or raw posts in logs.

## Wave 3 · owner-controlled trial

J should run only reviewed commands with fixed argument arrays, bounded output and timeouts. Any required API credential must use an isolated Vault grant. Test one public channel at a time with a fictional query before scheduling. Report unique leads absent from native and Exa scans, verified openings, owner saves, duplicates and cost. Disable low-value channels individually. Turning off Agent Reach must stop its calls while preserving dismissals, application history and existing approvals.
