# Discovery

Port `scan(plan)` for task B. It reads an injected snapshot of normalized job records, validates each record at the boundary, filters postings by the compiled plan, and returns unique jobs.

## API

```js
import {create, scan} from './index.ts'

const port = create({
  records: [{id, company, title, url, description}],
  onConflict(conflict) {},
  onInvalid(invalid) {}
})
const jobs = await port.scan(plan)
port.conflicts()
```

- `records` may be an array or a function returning an array or Promise. It is read on every `scan`, so changed snapshots are observed. `snapshot` and `jobs` are accepted as aliases.
- `scan` is the named export. It uses the offline `fixtures/rust.json` snapshot with no live I/O.
- `plan.titles` matches job titles. `plan.keywords` matches whole-word technology terms in descriptions. Missing descriptions remain valid for title matches. Search strings are matched as literal text and never executed.
- Empty titles and keywords return `[]`.

## Validation and deduplication

- Records require non-empty `company` and `title`, an HTTPS `url`, and string `description` when present. Missing or null descriptions become `""`.
- Missing or blank IDs derive a stable `url:<sha256>` ID from the canonical URL. URLs drop known tracking parameters while preserving meaningful query parameters.
- Duplicate records collapse by stable ID and canonical URL. Conflicting content with the same ID keeps the first snapshot record and reports `same-id-conflict`. Same URL with different IDs reports `shared-url-different-id`. Same content with tracking variations collapses silently.
- Identical titles with different IDs and URLs stay distinct.
- Invalid records are skipped and reported through `onInvalid`; invalid plan shapes throw a short error code.

## Boundary

No network calls, shell commands, credentials, or upstream portal scanners run here. Connecting live scan execution belongs to task J.
