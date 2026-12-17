# Discovery bridge (W4-Z)

`enrichSession` joins confirmed optional-discovery leads into a desktop
session (`buildSession` output from W3-I) preserving source provenance, per
`docs/waves/architecture.md` Wave 4:

```text
if disabled or optional state unavailable: return nativeResults
confirm employer, canonical link, posting ID and open status
merge provenance; unconfirmed leads go to the private digest only
on optional failure: retain all native results and report reduced coverage
```

Pure composition over injected fakes. No filesystem, network, model, clock,
live provider or credential is used here. The input session is never
mutated; the result is a deep copy with four fields added or replaced.

## API

```ts
import {enrichSession} from './index.ts'

await enrichSession(session, {
  enabled,          // must be exactly true; anything else is disabled
  collectLeads,     // () => Promise<unknown[]> - optional extension; may throw
  confirmPosting,      // (lead) => Promise<confirmation>; may throw
  transport,           // used via official confirmOpening when no confirmPosting
  dismissed,           // iterable of digest opening keys to skip entirely
})
```

A confirmation joins only when code accepts it: `verified === true`,
`open === true`, a valid job (non-empty id/company/title/description, public
HTTPS URL), the lead's company hint (when present) matches the job company,
conflicting `company`/`employer` hints on either side are rejected, and any
posting ID on the lead, its `employer-url`, the confirmation or the confirmed
URL/stable identity agrees. The job is normalized to a board-bridge `Job`
(`source-provider`/`source-board` from the job, else the confirmation board,
else the `provider:board:posting` stable-id; other boards are held in the
digest). Closed, mismatched, unsupported and throwing confirmations never
join.

## Output fields (kebab-case, literal)

| Field | Meaning |
| --- | --- |
| `successful-results` | native jobs unchanged, then confirmed additions in lead order |
| `provenance` | `{jobId: [{source, 'source-id', 'source-url', 'canonical-url', provider}]}`; native entries use `source: 'native'`, confirmed entries keep the lead source, its URL, the confirmation stable-id and the board provider |
| `private-leads-digest` | W4-D `buildDigest` of unconfirmed leads only; no lead text is copied |
| `discovery-coverage` | `{status, 'partial-coverage', code, counts}` |

Coverage `status` is `disabled` (not enabled; zero extension calls),
`enriched` (extension ran) or `reduced` (extension unavailable, threw, or a
confirmation threw; `code: 'extension-unavailable'`, native results
retained, `'partial-coverage': true`). Counts: `native-jobs`, `additions`,
`duplicates` (merged mirror/repeated openings), `conflicts` (same id or
canonical URL, different company/title/canonical URL - held in the digest),
`unresolved-leads`, `invalid-leads`, `dismissed-leads`, `failures`.

## Fallback, duplicates and replay

- Disabled or unavailable optional state returns the native results
  exactly: `successful-results` deep-equals the input session's, across two
  runs. A failing `collectLeads` behaves the same in `successful-results`
  and reports `reduced` coverage.
- A confirmed lead whose job id or canonical URL already exists merges its
  provenance onto the existing opening instead of duplicating it, unless
  the company or title (or canonical URL for a same-id match) conflicts;
  such conflicts are held in the digest and counted.
- Distinct-source leads for the same opening are each confirmed and retain
  their provenance, whether the opening is confirmed or held in the digest;
  only repeated identity (same opening key, source and source URL) is
  deduplicated before confirmation.
- Replaying the same inputs from the same native session is deeply equal;
  enriching an already enriched session adds no openings and no duplicate
  provenance (`additions: 0`).
- Session input that is not an object with a `successful-results` array
  throws `invalid-session-input`. All other fields of the session pass
  through unchanged.

## Tests

```sh
node --test modules/deployment/discovery-bridge/*.test.mjs
npm test
```

Synthetic inputs and injected fakes only.
