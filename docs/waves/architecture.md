# Implementation and pseudocode

This is the target design. See [current capabilities](README.md) and [directory owners](dispatch.md). Keep the existing [v1 interfaces](../../contracts/v1.ts) stable. Add v2 at the application boundary and adapt existing modules there. Model output, job descriptions and imported files are untrusted data. Only code may authorize state transitions.

~~~text
YAML + verified evidence ──> eligible profile ─────────────────┐
direct boards ──> canonical openings ──> matching ──> selection ──> local draft
optional leads ──> official check ──┘                              │
                         hold queue <── failed checks <── grounding + render
                                                                   │
history <── decision <── desktop preview <── immutable manifest + PDF
   │
   └── approved version ──> form comparison ──> prefill ──> owner ──> receipt
~~~

## Wave 1 · profile and evidence

Reuse modules/profile and the desktop YAML reader. Preserve order for resume alternatives. Store originals privately and pass opaque IDs to later stages. A fact carries an ID, source digest, half-open UTF-8 byte range, exact excerpt, category, organization, dates and verification state. Only owner verification can promote proposed facts.

~~~text
for source in selectedSources:
  for span in proposeEvidence(source):
    key = hash(source.digest, span.start, span.end)
    retain verification only if stored excerpt equals source slice at key
for skill in enabledSkills(settings):
  candidates = approvedMappings(skill) in preference order
  resolve first eligible explicit choice or hold for owner
~~~

## Wave 2 · history and recovery

Reuse modules/history for decisions. Key openings by provider, employer board and immutable posting ID. Keep cross-provider aliases only with confirmed employer evidence. Index versions separately. A legacy decision without a matching manifest remains historical. Roll out with a dry reconciliation report, private snapshot and atomic migration under one writer lock.

~~~text
with historyLock:
  actions = planMigration(desktopLedger, runnerEvents)
  hold conflicting outcomes and unresolved attempts
  append missing events once by stable event ID
  assert second reconciliation has zero writes
on input change:
  if fingerprintInputs(eligible facts, selected settings, opening) changed:
    supersede pending version and require fresh review
~~~

## Wave 3 · desktop integration

Keep [desktop commands](../../modules/deployment/desktop/README.md) separate from the synthetic native probe. Retain the pinned adapters for Greenhouse, Lever and Ashby. Report errors per board. Do not retire unseen jobs based on a failed scan. Inject the filesystem root, clock, provider readers, model client and renderer. Serialize local Qwen requests on the 16 GB Mac, bound response size and time, and hold on failure. No cloud fallback.

~~~text
session = buildSession(mapProfiles(settings), reconcileReadOnly(), readBoards())
for opening in unique(session.successfulResults):
  skip excluded, confirmed or unresolved openings
  route to existing PDF review or enabled Wave 5 preparation
on ownerConfirmedReceipt:
  syncReceipt only if tracker row still matches expected revision
~~~

## Wave 4 · optional discovery

Use the [existing discovery policy](../../modules/deployment/wave-4.md). Keep paid queries and social leads out of the desktop critical path. Preserve separate source and application counters. Budget reservations are persistent across processes.

~~~text
if disabled or optional state unavailable: return nativeResults
for query in publicQueries:
  skip direct query covered by successful scan, retain broad queries
  use valid cache else reserve shared quota before transport
  confirm employer, canonical link, posting ID and open status
  if uncertain: send to private leads digest only
  else: merge provenance and propose validated portal addition
on optional failure: retain all native results and report reduced coverage
~~~

## Wave 5 · grounded desktop application kit

W5-C publishes sample records for each boundary. Job requirements carry ID, source range, text and required flag. Selection returns requirement ID, supporting fact IDs and gaps. Draft claims carry text and fact IDs. Answers contain field ID, exact value, source and owner decision. Hold reasons have stable codes and a display message. Return a discriminated ready or held result from each stage. Test an exact match, missing tenure, changed numeric claim and an unsupported question.

~~~text
for job in rankedConfirmedOpenings:
  requirements = extractRequirements(job.text)
  evidence = selectFacts(requirements, verifiedProfile)
  if mandatory gap: hold and continue
  draft = writeDraft(requirements, evidence, resumeTemplate)
  issues = checkClaims(draft, evidence)
  repeat at most twice while repairable issues remain:
    revise failed claims only and recheck entire draft
  if any issue remains: hold and continue
  answers = proposeAnswers(snapshot, approvedResponses)
  pdf = renderKit(draft)
  verify extracted text, layout and all linked sources
  persist immutable kit and display changes, gaps, answers and PDF
  approve only if owner reviewed this digest and current inputs still match
~~~

Use SHA-256 over UTF-8 canonical JSON with recursively sorted object keys, preserved array order, finite safe integers and explicit schema version. Reject unsupported values. Include opening identity and content hash, selected source and fact hashes, policy and template versions, draft, letter, answers, form snapshot digest and hash of exact PDF bytes. Exclude volatile display timestamps. A missing form snapshot permits document review only. Bind a fresh approval to the completed form before prefill. Stage private files on the same volume, publish atomically, then append the decision event under lock. On restart verify every artifact hash before reuse.

## Wave 6 · assisted applications

W6-C defines snapshot fields with provider field ID, type, label, required flag, visible conditions and stable option IDs. Use provider-specific readers and a shared pure planner. Tests use synthetic pages and an injected browser. A live provider must be reviewed separately before any real prefill, which may itself transmit data.

~~~text
snapshot = adapter.read(opening)
if destination, snapshot, selected file or approval differs: require review
if login, challenge, attestation or unknown required answer: pause for owner
slot = reserveSlot(opening, digest, localDay, min(configuredLimit, 15))
for assignment in planFill(snapshot, approvedKit):
  recheck identity and field constraints before applying
  stop on drift and read back every assigned value
mark awaiting-owner and stop before submission
on confirmed owner receipt: finalize once and sync tracker
on ambiguous outcome: keep reservation and block further attempts until reconciled
~~~

Allow only explicit field and upload operations. Never click submit. Charge confirmed outcomes and outstanding reservations against the daily budget. Release only a confirmed unused slot. Preserve unresolved opening locks across day boundaries. Enforce uniqueness under the same lock as the cap check.

## Wave 7 · daily pilot and extensions

~~~text
on enabled tick with exclusive run lock:
  reconcile outstanding attempts before computing capacity
  remaining = max(0, min(configuredLimit, 15) - usedOrReserved(localDay))
  prepare up to remaining eligible openings in rank order
  wait for individual desktop approvals before assistance
  report discovered, held, approved, awaiting owner and confirmed separately
~~~

Use the configured local timezone for daily limits and UTC for provider quotas. Test clock changes, overlapping runs, empty supply and crash recovery. Never lower evidence requirements to reach ten. Default scheduling off. A pause stops new work while preserving history. Keep notifications opaque, phone review read-only and optional external judgment isolated. Roll back extensions individually, then scheduling, then assistance, retaining desktop review and all receipts.
