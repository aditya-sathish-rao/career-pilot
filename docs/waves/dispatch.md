# Worktree assignments

Each row owns a new directory under modules. Export the named function from index.ts. A dash permits immediate development against local fixtures using the [architecture](architecture.md). Dependencies are accepted commits required in the base before starting. Contracts own reference fixtures. Consumers with early starts compare their fixtures to those references at integration.

| ID | Directory | Depends | Implementation | Required behavior test |
| --- | --- | --- | --- | --- |
| W1-E | profile/import | - | proposeEvidence extracts candidate facts with source hash and text offsets for owner verification | Editing source invalidates its verified facts |
| W1-M | profile/mapping | - | mapProfiles normalizes YAML skill switches and ordered resume alternatives | Disabled skills disappear and unknown references hold |
| W2-F | runner/fingerprints | - | fingerprintInputs hashes eligible facts and selected preferences | Related edits invalidate approval while unrelated edits preserve it |
| W2-R | history/reconcile | - | planMigration compares desktop ledger to runner history by opening and version in dry run | Repeating yields no duplicate and unresolved attempts block |
| W3-B | deployment/board-bridge | - | readBoards maps three desktop provider results into typed source outcomes | A timeout stays distinct from an empty successful board |
| W3-L | deployment/local-model | - | generateLocal wraps createLocal with one active loopback call and abort support | Reject redirects and release queue after cancellation |
| W3-T | deployment/tracker-sync | - | syncReceipt prepares guarded tracker updates keyed by confirmed receipt | Concurrent row edit holds and replay writes once |
| W3-I | deployment/desktop-bridge | W1-M,W2-R,W3-B | buildSession combines mappings, source outcomes and reconciled local state | Restart preserves decisions and flags partial coverage |
| W4-V | discovery/official | - | confirmOpening resolves a lead to fresh official listing and stable identity | Reject closed jobs and collapse alternate URLs |
| W4-A | deployment/source-access | - | querySource isolates optional Exa transport behind shared meter | Parallel requests cannot exceed last allowance |
| W4-D | discovery/digest | - | buildDigest groups leads by opening and records private dismissals | Dismissals survive restart without hiding a new requisition |
| W4-R | deployment/portal-bridge | - | planAppend validates candidate portal additions against pinned format with rollback snapshot | Duplicate adds nothing and failed validation retains original |
| W4-Z | deployment/discovery-bridge | W3-I,W4-V,W4-A,W4-D,W4-R | enrichSession joins confirmed leads preserving source provenance | Disabled and failing extensions match two native runs |
| W5-C | application/contracts | - | parseKit validates v2 records and publishes positive and negative fixtures for each stage | Reject extra fields, dangling fact IDs and unknown versions |
| W5-P | application/profile | W5-C,W1-M | resolveProfile selects approved source for active skill | Missing or ambiguous mapping pauses drafting |
| W5-J | application/requirements | - | extractRequirements separates required and preferred clauses with offsets | Quoted instructions in job text remain data |
| W5-S | application/selection | - | selectFacts ranks verified evidence by requirement with deterministic tie breaks | Project work cannot satisfy professional tenure |
| W5-D | application/writing | - | writeDraft requests structured resume sections and cover letter with claim IDs | Invalid output exhausts bounded repairs and holds |
| W5-Q | application/answers | - | proposeAnswers maps approved responses to exact field IDs and options | Sensitive, legal and unanswered fields require owner input |
| W5-G | application/grounding | - | checkClaims compares linked facts to claims including attribution and negation | Changed numbers, units or employers block approval |
| W5-PDF | application/render | - | renderKit produces private PDF bytes and extracted text via injected renderer | Overflow, extraction mismatch or missing glyphs hold |
| W5-U | application/preview | - | showKit displays source changes, supporting facts, answers and actual PDF | Escape listing markup and disable stale decisions |
| W5-V | application/version | W5-C | digestKit implements canonical v2 manifest and golden vectors | Key reordering preserves hash and one changed PDF byte invalidates it |
| W5-I | application/pipeline | W1-E,W2-F,W3-L,W3-I,W5-P,W5-J,W5-S,W5-D,W5-Q,W5-G,W5-PDF,W5-U,W5-V | prepareBatch composes desktop tailoring through digest-bound review | Two different jobs produce distinct grounded kits and restart creates zero duplicates |
| W6-C | forms/contracts | - | parseForm defines stable field identity, option sets and snapshot fixtures | Duplicate IDs and unsupported required fields stop |
| W6-G | forms/greenhouse | - | readGreenhouse normalizes custom questions and uploads | Reject changed option IDs despite identical labels |
| W6-L | forms/lever | - | readLever binds apply route to canonical posting | Foreign destination or changed posting stops |
| W6-A | forms/ashby | - | readAshby models conditional questions and required state | Newly visible question forces fresh review |
| W6-P | forms/plan | W6-C | planFill emits only approved field assignments and file hashes | Unapproved values and submission actions rejected |
| W6-B | forms/browser | - | prefill drives injected visible browser one operation at a time | Login, challenge or navigation stops without retry |
| W6-R | forms/receipts | - | reserveSlot serializes local-day reservations and tracks uncertain attempts | Two workers contesting final slot yield one reservation |
| W6-I | forms/pipeline | W5-I,W6-G,W6-L,W6-A,W6-P,W6-B,W6-R,W3-T | assistApplication verifies manifest, prefills and waits for owner receipt | Drift before fill blocks and crash after handoff never resubmits |
| W7-S | operations/schedule | - | planSchedule emits disabled launchd configuration and a single-writer run policy | Overlap and missed ticks never create duplicate batches |
| W7-N | operations/notifications | - | notifyOwner queues opaque ntfy notices with bounded backoff | Retries expose no personal text or application URLs |
| W7-M | operations/mobile | - | readReview serves authenticated read-only version-specific preview | Reject stale or unauthorized requests and all writes |
| W7-J | operations/judge | - | judgeDraft isolates optional DeepSeek review behind redaction and explicit opt-in | Malformed result holds when enabled and disabled makes zero calls |
| W7-O | operations/metrics | - | summarizeDay aggregates funnel counts and hold reasons locally | Replays do not inflate totals or include personal text |
| W7-I | operations/pilot | W6-I,W7-S,W7-O | runPilot coordinates local daily queue, pause and recovery | Simulate seven days including midnight, restart and limit exhaustion |
| W7-X | operations/extensions | W7-I,W7-N,W7-M,W7-J,W4-Z | enableExtension gates optional services independently | Disable each extension and demonstrate intact local review |
