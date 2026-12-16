# Board bridge

`readBoards` maps three desktop provider results into typed source outcomes.
It is a pure mapping over injected provider readers: no filesystem, network,
model client or renderer is used here. The desktop session builder injects
those and consumes these outcomes. Desktop commands stay separate from the
synthetic native probe, and the pinned Greenhouse, Lever and Ashby adapters
stay in `modules/deployment/desktop`; this module only consumes their
results through injected readers.

## API

```ts
readBoards({boards, readers, clock?, timeoutMs?}) -> Promise<BoardReadResult>
retiresUnseenJobs(outcome) -> boolean
successfulJobs(outcome) -> Job[]
```

- `boards`: `[{provider, board, company?}]` in request order. `provider` is
  `'greenhouse'`, `'lever'` or `'ashby'`; `board` is the board slug.
- `readers`: one reader per provider, `(request, {signal}) => unknown`. The
  reader may return a value directly or a promise. It returns a job list, or
  `{jobs: [...]}`. Rows use the desktop Opening shape (`id`, `company`,
  `title`, `url`, `description`); common provider aliases (`posting_id`,
  `hostedUrl`, `descriptionPlain`, `content`) are accepted and normalized.
- `clock`: injected clock, defaults to `new Date()`. One scan timestamp is
  taken for the whole call, so replay with the same clock is deterministic.
- `timeoutMs`: optional per-board bound. A reader that does not settle in
  time becomes a `timeout` outcome and its signal is aborted. Default `0`
  means no extra bound (desktop readers enforce their own timeout).

## Outcomes

Each board yields exactly one `SourceOutcome`, in request order:

| `status` | Meaning | `retiresUnseenJobs` |
| --- | --- | --- |
| `ok` | Successful scan with jobs in `jobs`. | true only when `dropped-rows === 0` |
| `ok-empty` | Successful scan with zero rows. Distinct from a timeout. | true |
| `timeout` | Reader timed out (or hung past `timeoutMs`). `error.code` is `timeout`. | false |
| `error` | Any other per-board failure: `missing-reader`, `unsupported-provider`, `invalid-result`, `all-rows-invalid`, or the reader error's `code` (`board-error` when absent). | false |

A failed scan never retires unseen jobs. `BoardReadResult`:

- `results`: one outcome per board, request order preserved regardless of
  completion order.
- `jobs`: flattened jobs from successful boards only, each carrying
  `'source-provider'` and `'source-board'`.
- `'partial-coverage'`: true when any board does not retire unseen jobs
  (`timeout`, `error`, or an `ok` scan with dropped rows).
- `'scanned-at'`: the injected clock's ISO timestamp for this scan.

## Boundary rules

- Provider output is untrusted. Every row is validated: non-empty `id`,
  `company`, `title` and `description`, and an `https:` URL with no
  credentials. Invalid rows and in-board duplicates are dropped and counted
  in `'dropped-rows'`; they never become jobs. A non-empty result whose rows
  are all invalid is an `error` outcome with code `all-rows-invalid`, not
  `ok-empty`. A scan that dropped any rows does not retire unseen jobs and
  marks `partial-coverage`.
- Per-board failures are outcomes, not throws, so one board cannot hide or
  corrupt the others. Only malformed top-level arguments throw (coded
  `invalid-boards`, `invalid-readers`, `invalid-clock`, `invalid-timeout`).
- Error messages are whitespace-collapsed and truncated to 200 characters.

## Tests

```sh
node --test modules/deployment/board-bridge/*.test.mjs
```

All tests use synthetic injected readers and a fixed clock; no live network.
