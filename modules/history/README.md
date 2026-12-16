# Approval history (task F)

Durable owner approval metadata for Career Pilot. This module owns transition history,
application artifact digests and pending review notice markers. History files store no
documents, resumes or application content; immutable application artifacts live separately
under the configured private artifacts root.

## Ports and API

`index.ts` exports the shared port members as named exports:

- `append(event: Event): Promise<void>`
- `latest(jobId: string): Promise<Event | null>`

The named exports fail closed with `history-unconfigured`. Inject private storage with
`create(options)`:

```ts
import { create } from './index.ts'

const history = create({
  root: '/absolute/private/history-root',
  artifactsRoot: '/absolute/private/artifacts-root',
  clock: () => new Date(),
})

await history.append(event)
await history.latest('demo:1')
await history.pendingNotices('demo:1')
```

`create` returns the `append` and `latest` ports plus owner-only operations:

```ts
await history.owner.approve('demo:1', { digest: '<digest-the-owner-reviewed>', reason: 'owner checked exact artifact' })
await history.owner.reject('demo:1', { reason: 'private owner comment' })
await history.owner.requestChanges('demo:1', { reason: 'private owner comment' })
await history.owner.confirmApplied('demo:1', { reason: 'owner confirmed receipt' })
await history.owner.reopen('demo:1', { reason: 'owner reopened rejection' })
```

`append` is the runner port. It rejects `actor: 'owner'` and all owner-only transitions, so a
model or worker cannot authorize approval, rejection, reopening or application by supplying an
actor string. Owner operations build `actor: 'owner'` internally and use the `owner-cli` source.

There is no injected digest provider. Approval requires the owner to state the digest of the
version they reviewed. The digest is validated at the boundary and the `sameDigest` transition
guard then rejects an older version with `stale-digest`, leaving the history state and pending
notice unchanged; a missing or malformed digest fails closed with `invalid-digest`. Approval and
applied confirmation also always recompute the application digest from the current artifact on
disk under `artifactsRoot` for the current job id and digest. A missing `artifactsRoot`, missing
files, or unreadable or malformed artifacts fail closed with `fresh-digest-unavailable`. Changed
artifact content, or PDF bytes that no longer match `kit['pdf-sha256']`, fail with `stale-digest`
and leave the history state and pending notice unchanged. A caller-supplied digest string cannot
approve or confirm a changed artifact.

## Canonical application digest

`index.ts` re-exports the shared artifact helpers from `artifacts.ts`:

- `canonicalJson(value)` - UTF-8 JSON with recursively sorted object keys and preserved array
  order.
- `applicationDigest(record, pdfBytes)` - SHA-256 hex over canonical
  `{version:1, job, kit, evidence, 'policy-version'}`, after verifying the exact rendered PDF
  bytes hash to `kit['pdf-sha256']`.
- `writeApplicationVersion(root, record, pdfBytes)` - validates the record, recomputes the
  digest, and atomically persists an immutable version directory. Identical content is
  idempotent; an existing directory whose content no longer hashes to its directory digest is
  quarantined as `.corrupt-<digest>-<uuid>` and replaced, while different content that still
  hashes to the same digest path fails with `artifact-conflict`.
- `readApplicationVersion(root, jobId, digest)` - reads the stored record and PDF bytes and
  recomputes the digest.
- `applicationVersionDirectory(root, jobId, digest)` - deterministic private directory.
- `parseApplicationRecord(input)`, `sha256Hex(value)`, `jobKey(jobId)`,
  `ApplicationArtifactError`.

The artifact record shape is exact: `version: 1`, the `job` input, the final `kit` including
all claims, answers and `pdf-sha256`, the cited verified `evidence` array, and
`'policy-version'`. Artifacts are stored at
`<artifactsRoot>/<sha256(job-id)>/<digest>/application.json` and `kit.pdf`, with mode `0600`
files in `0700` directories. The runner writes these artifacts before recording `drafted`, and
owner tooling reads the same files.

## Storage

- Job key: SHA-256 hex of the UTF-8 `job-id`. Raw job identifiers are not used in file names.
- History file: `<root>/jobs/<job-key>.json`, mode `0600` in a `0700` directory.
- Lock file: `<root>/locks/<job-key>.lock`, exclusive create (`wx`), mode `0600`. Locks are
  removed in `finally`; a crashed writer leaves a recognizable lock with `pid`, `token` and
  `locked-at` for manual recovery after verifying the worker stopped.
- Writes go to a unique temporary file in the same directory, are fsynced, then atomically
  renamed over the history file.
- One record holds both `events` and `pending-notices`, so the transition and pending review
  notice marker change atomically. A pending notice exists while the current state is
  `pending-owner` or `reviewed`.

Record fields use kebab-case for multiword keys: `version`, `job-key`, `job-id`, `events`,
`pending-notices` and `updated-at`. Stored events add an internal `source` of `runner` or
`owner-cli`. Loading a record validates the schema, digest formats, actor/source pairing,
transition chain, pending notices and update timestamp. Any mismatch fails with
`history-corrupt` and never overwrites the file.

## Lifecycle guards

The transition table follows the reconciled `docs/architecture.md`:

- `absent -> found` (runner, null digest).
- `found -> selected | skipped | held` (runner, null digest).
- `selected -> drafted` (runner, artifact digest required); `selected -> held` (runner).
- `drafted -> pending-owner` (runner, digest must match the drafted version, no judge verdict
  required); `drafted -> reviewed` (runner, digest must match the drafted version);
  `drafted -> held | selected` (runner).
- `pending-owner -> approved | rejected` (owner only, digest must match the queued version).
- `pending-owner -> selected` (owner request changes on the same digest, or runner
  invalidation on a changed digest); `pending-owner -> held` (runner, changed digest only).
- `reviewed -> approved | rejected` (owner only, digest must match the reviewed version).
- `reviewed -> selected` (owner request changes on the same digest, or runner invalidation on
  a changed digest); `reviewed -> held` (runner, changed digest only).
- `approved -> applied` (owner only, fresh digest must match the approved version);
  `approved -> held` (runner, changed version only).
- `held -> found`, `skipped -> found` (runner or owner reopen, null digest);
  `rejected -> found` (owner reopen only, null digest).
- `applied` has no allowed next state and is never auto-reapplied.

Manual review stops at `pending-owner` with no judge verdict. `approved` is distinct from
`applied`; only the owner's explicit confirmation records `applied`. Exact replay of the latest
runner event is ignored without writing. Any other event whose `from` does not match the
current state fails with `stale-from-state`.

## Owner CLI

Run the local CLI in a trusted interactive terminal:

```sh
node modules/history/owner-cli.ts approve \
  --root /absolute/private/history-root \
  --artifacts-root /absolute/private/artifacts-root \
  --job-id demo:1 \
  --digest <digest-the-owner-reviewed> \
  --reason-file /absolute/private/reason.txt
```

Commands: `approve`, `reject`, `request-changes`, `confirm-applied` and `reopen`.
`approve` requires both `--artifacts-root` and `--digest`; `confirm-applied` requires
`--artifacts-root`. The owner-provided digest is compared to the current history version
under the decision lock, and the artifact digest is recomputed from the current artifacts on
disk; any mismatch fails closed. The CLI does not accept `--fresh-digest` or `--actor` and
refuses to run without a TTY. After parsing, it requires typing `yes` at the prompt.

Reviewer comments are read from an optional `--reason-file`, stored only in the private history
file, and never printed to stdout, stderr or prompts. The CLI prints only
`committed <state>` on success and a short error code on failure. Errors never include the
reason text, job id, digest or document contents.

## Tests

Tests use synthetic data only, temporary storage roots, on-disk synthetic artifacts and fake
transports. No network, credentials, accounts or live services are used. Run from the
repository root:

```sh
npm test
```

Covered behavior: configured and fail-closed ports, restart durability, exact duplicates, stale
from-state, all forbidden transitions, actor and owner-source forgery, pending-owner manual
review and notices, approval digest recomputation from current artifacts, owner-stated digest
boundary validation, changed PDF and JSON invalidation, applied terminal behavior, corrupt
history, in-process and cross-process concurrent writers, lock timeout, malformed boundary
inputs, interactive CLI refusal, CLI decisions, pending-owner CLI decisions, rejection of
caller-supplied digest flags and private comments.
