# Approval history (task F)

Durable owner approval metadata for Career Pilot. This module owns only transition history,
artifact digests and pending review notice markers. It stores no documents, resumes or
application content.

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
  clock: () => new Date(),
  freshDigest: async jobId => readCurrentKitDigest(jobId),
})

await history.append(event)
await history.latest('demo:1')
await history.pendingNotices('demo:1')
```

`create` returns the `append` and `latest` ports plus owner-only operations:

```ts
await history.owner.approve('demo:1', { reason: 'owner checked exact artifact' })
await history.owner.reject('demo:1', { reason: 'private owner comment' })
await history.owner.requestChanges('demo:1', { reason: 'private owner comment' })
await history.owner.confirmApplied('demo:1', { reason: 'owner confirmed receipt' })
await history.owner.reopen('demo:1', { reason: 'owner reopened rejection' })
```

`append` is the runner port. It rejects `actor: 'owner'` and all owner-only transitions, so a
model or worker cannot authorize approval, rejection, reopening or application by supplying an
actor string. Owner operations build `actor: 'owner'` internally and use the `owner-cli` source.

`freshDigest` is a provider that must recompute the digest from the current artifact. Approval
and applied confirmation fail closed with `fresh-digest-unavailable` when it is absent. A fresh
digest that differs from the reviewed or approved event digest is rejected with `stale-digest`.
A malformed digest is rejected with `invalid-digest`.

## Storage

- Job key: SHA-256 hex of the UTF-8 `job-id`. Raw job identifiers are not used in file names.
- History file: `<root>/jobs/<job-key>.json`, mode `0600` in a `0700` directory.
- Lock file: `<root>/locks/<job-key>.lock`, exclusive create (`wx`), mode `0600`. Locks are
  removed in `finally`; a crashed writer leaves a recognizable lock with `pid`, `token` and
  `locked-at` for manual recovery after verifying the worker stopped.
- Writes go to a unique temporary file in the same directory, are fsynced, then atomically
  renamed over the history file.
- One record holds both `events` and `pending-notices`, so the transition and pending review
  notice marker change atomically. A pending notice exists only while the current state is
  `reviewed`.

Record fields use kebab-case for multiword keys: `version`, `job-key`, `job-id`, `events`,
`pending-notices` and `updated-at`. Stored events add an internal `source` of `runner` or
`owner-cli`. Loading a record validates the schema, digest formats, actor/source pairing,
transition chain, pending notices and update timestamp. Any mismatch fails with
`history-corrupt` and never overwrites the file.

## Lifecycle guards

The transition table follows `docs/architecture.md`:

- `absent -> found` (runner, null digest).
- `found -> selected | skipped | held` (runner, null digest).
- `selected -> drafted` (runner, artifact digest required); `selected -> held` (runner).
- `drafted -> reviewed` (runner, digest must match the drafted version);
  `drafted -> held | selected` (runner).
- `reviewed -> approved | rejected` (owner only, digest must match the reviewed version).
- `reviewed -> selected` (owner request changes or runner invalidation on a changed digest);
  `reviewed -> held` (runner invalidation on a changed digest).
- `approved -> applied` (owner only, fresh digest must match the approved version);
  `approved -> held` (runner, changed version only).
- `held -> found`, `skipped -> found` (runner or owner reopen, null digest);
  `rejected -> found` (owner reopen only, null digest).
- `applied` has no allowed next state and is never auto-reapplied.

Exact replay of the latest runner event is ignored without writing. Any other event whose
`from` does not match the current state fails with `stale-from-state`.

## Owner CLI

Run the local CLI in a trusted interactive terminal:

```sh
node modules/history/owner-cli.ts approve \
  --root /absolute/private/history-root \
  --job-id demo:1 \
  --fresh-digest <sha256-hex-recomputed-from-current-kit> \
  --reason-file /absolute/private/reason.txt
```

Commands: `approve`, `reject`, `request-changes`, `confirm-applied` and `reopen`.
`approve` and `confirm-applied` require `--fresh-digest`, the digest recomputed from the actual
current kit and PDF bytes. Other commands reject that flag. The CLI never accepts an `--actor`
flag and refuses to run without a TTY. After parsing, it requires typing `yes` at the prompt.

Reviewer comments are read from an optional `--reason-file`, stored only in the private history
file, and never printed to stdout, stderr or prompts. The CLI prints only
`committed <state>` on success and a short error code on failure. Errors never include the
reason text, job id, digest or document contents.

## Tests

Tests use synthetic data only, temporary storage roots and fake digest providers. No network,
credentials, accounts or live services are used. Run from the repository root:

```sh
npm test
```

Covered behavior: configured and fail-closed ports, restart durability, exact duplicates, stale
from-state, all forbidden transitions, actor and owner-source forgery, fresh digest comparison,
edited PDF invalidation, approved version immutability, applied terminal behavior, pending
notice lifecycle, corrupt history, in-process and cross-process concurrent writers, lock
timeout, malformed boundary inputs, interactive CLI refusal, CLI decisions and private comments.
