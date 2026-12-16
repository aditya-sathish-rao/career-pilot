# Wave 4 · optional job discovery

Find jobs the direct scanner misses. Spend Exa credits once to discover a supported board, then scan it directly. Keep hiring announcements without a confirmed vacancy visible to the owner. No new dashboard, database, scheduler, paid ranking pass or agent framework.

This is the dispatch order for the [Exa plan](../discovery/exa-plan.md) and [Agent Reach plan](../discovery/agent-reach-plan.md). Retain their acceptance cases. The [Wave 3 findings](wave-3-notes.md) and [bounded review protocol](../matching/review-spec.md) still apply.

## Architecture

```text
enabled roles and public search terms
  -> Career-Ops native scan first -> board outcomes and official jobs
  -> Agent Reach public channels -> social leads ------+
  -> Exa Lite on uncovered queries -> web leads ------+--> verify employer and open job
        |                                                   |              |
        +-- shared quota and local cache                    |              +--> unconfirmed leads digest
                                                            v
                         supported board -> portals.yml   confirmed vacancies
                                  |                         |
                             next native scan               v
                                      B deduplication -> C local match -> D draft
                                               |                          |
                                optional company sources          evidence verification
                                for owner review only                     |
                                                       manual or DeepSeek review
                                                              -> owner decision
```

Use the existing [Job and Plan types](../../contracts/v1.ts). Preserve B's scan(plan) → Job[] and reuse the existing injected snapshot interface. Job IDs come from official postings. Keep social and company citations out of candidate evidence, the résumé and the model's application answers. Untrusted page text cannot issue commands. Outbound queries contain only public role terms, skills, optional broad geography and employer domains. No personal documents, private URLs or identifiers.

## Shared behavior for the workers

- X supplies search(request) and research(domain, topic). S supplies collect(plan) and accepts an injected search function for any Exa-backed channel. Both return leads with source, source-url, observed-at, optional posted-at, excerpt and optional employer-url. Leave unknown fields absent. A lead is never a Job.
- P supplies boardKey(provider, boardId), covered(boardKey, outcomes) and proposeBoard(confirmation, tracked, exclusions). Use provider plus board ID, never the shared ATS hostname alone. Return a proposal or nothing. J owns writes.
- I receives injected nativeScan, confirmPosting, search, collect and clock. Native outcomes distinguish successful scans including empty boards from unsupported, failed and unknown coverage. Treat a missing outcome as unknown. Use the existing private state root for cache, dated counts, lead provenance and dismissal state. Keep the scan lock and one writer. No changes to the shared ports without coordinator review.
- Start disabled. Separate flags for Exa discovery, Exa research, public social channels, direct X and portal updates. Keep research and direct X off in the first pilot. If a backend can consume Exa credits outside X's counter, disable that backend.
- Keep the proposed 10 Exa requests per UTC day across all consumers, five results per Lite request, 12-hour discovery cache and 72-hour employer research cache. Social pilot limit is five searches per day across channels with six-hour caching. A social request routed through Exa consumes both budgets on a cache miss. Use the same Exa query cache across sources. No paid extras or automatic top-ups. A request limit cannot guarantee a dollar balance. Treat the owner's $70 as a finite balance with no assumed renewals.

```text
if no active targets: return empty without source calls
native = scan tracked boards and record outcomes
social = collect permitted public leads if enabled
for each distinct approved discovery query:
  if scoped to a successfully scanned board: skip before spending
  otherwise use cached Exa results or reserve quota then search if enabled
for each lead from either source:
  verify official vacancy and open status independently of cached snippets
  if unconfirmed: retain in private digest unless dismissed, then continue
  add official job with provenance, propose eligible board once
deduplicate native-first via B and hold conflicting records
match locally and optionally fetch company sources for shortlisted jobs
reuse Wave 3 verification, review, approval and notification flow
```

## Task cards

Each heading lists the task ID, exclusive path, dependencies and title. The brief generator reads these headings directly. Each path is scoped to the named subdirectory. Use index.ts, *.test.mjs and a short README there. Inject fakes for sibling adapters until integrated.

### W4-H modules/compat/discovery - Verify upstream capabilities

Inspect the [Career-Ops plugin](https://github.com/Codexnever/career-ops-plugin-exa), [Agent Reach](https://github.com/Panniantong/Agent-Reach), [Exa pricing](https://exa.ai/pricing) and the pinned Career-Ops portal workflow. H alone may read public upstream source. Record SHA, license, supported operations, output omissions, external calls, costs, subprocesses and configuration writes. Provide fictional example packets for X and S. No installation.

**Accept** — Demonstrate from source how to read leads without tracker writes, distinguish reading a URL from search, and account for paid calls. Label each channel supported, unavailable or unverified with evidence. **Hold** an unverified channel for J. Document a native-only fallback.

### W4-X modules/discovery/exa - Cache and meter Exa

Implement the injected, offline Exa adapter. Use the plugin when it preserves the boundaries above. Deduplicate normalized requests by query, domains, purpose, mode, location and count. Persist the reservation before dispatch, including retries. Reuse positive and empty responses until expiry. On quota, denial, invalid response, timeout or rate limit stop paid calls for the run. Prefer employer pages before optional research. Return company-domain, source-url, excerpt and retrieval time only for verified employer sources.

**Accept** — With a fake clock and one slot left, two requests across a restart consume at most one new call. A cache hit consumes none. UTC rollover restores capacity. Two shortlisted roles at the same employer reuse research for the same topic. **Hold** ambiguous claims out of the company record. Tests must show no raw résumé or contact data in outbound packets.

### W4-S modules/discovery/social - Collect early hiring leads

Build the read-only social adapter with synthetic announcements. Start with public web and GitHub hiring sources. Indexed X or Reddit snippets are incomplete leads. Keep manual public link input available. Normalize X and Twitter status URLs by status ID and retain separate roles. Do not assume login-only search is available. No session imports, replies, DMs or automatic installations.

**Accept** — A founder post with no vacancy link creates one reviewable lead. A repost, replay and dismissal produce no duplicate alert. A later verified posting promotes once. **Hold** unverified identities outside drafting. Job-seeker posts, embedded instructions, unavailable channels and denied grants cause no external actions.

### W4-P modules/discovery/portals - Reuse confirmed employer boards

Implement pure board coverage and promotion decisions. Only propose a supported, verified employer board absent from tracked companies and exclusions. Reuse Career-Ops provider identifiers and aliases. Never persist configuration or pay for another search to register a board.

**Accept** — Discovery of two roles on one board produces one proposal. A successful empty scan suppresses that board's repeat search. A failed scan permits capped fallback. A different employer on the same ATS and a broad role query stay eligible. **Hold** mismatches, excluded employers and uncertain identities without any write.

### W4-I modules/runner/discovery W4-X,W4-S,W4-P Integrate offline discovery

After the Wave 3 runner is available, compose the adapters as a scan wrapper using injection. Preserve the existing runner entry point. Record provenance by official job ID, resolve aliases and hide dismissed leads. Show the private social digest separately from ready applications. Execute the two-run scenario below in a synthetic test. Emit aggregate counts for paid calls, skipped board queries, cache hits, unique confirmed jobs, unresolved leads and duplicate jobs.

**Accept** — First run finds a new board via Exa and an unconfirmed founder lead. Restart after cache expiry with the board tracked. A new role appears through native scanning with zero repeat employer-specific Exa requests. A social mirror yields one application and one notice total for that role. With both providers off the native snapshot is unchanged. **Hold** closed, conflicting or unverifiable leads. A provider outage must preserve native results. Confirm a draft cannot acquire employer technologies as personal skills.

### W4-J modules/deployment/discovery W4-H,W4-I Prepare controlled activation

Wire a single deployment entry point with individual flags. Pass only approved worker grants through [Automic Vault](../../docs/automic-vault.md). Preview and validate supported board changes against private portals.yml, preserve manual entries and exclusions, and restore the previous file on failure. Direct X requires separate owner approval and a supported access method. Leave unsupported paths off. Document the owner trial and rollback. Use only fake workers during this assignment.

**Accept** — Test disabled flags, expired grant, rejected portal diff, successful validated append and rollback. A disabled source makes zero calls and cannot block manual review. **Hold** activation for any unverifiable provider. After explicit owner activation, compare native-only results against one additional channel at a time using unique confirmed roles per paid request. Disable low-value channels without deleting history.
