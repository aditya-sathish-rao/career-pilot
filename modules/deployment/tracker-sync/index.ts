// tracker-sync: guarded tracker updates keyed by a confirmed owner receipt.
//
// On ownerConfirmedReceipt, syncReceipt runs only if the tracker row still
// matches the expected revision read before the owner acted:
//   - row revision differs (concurrent edit) -> held, no write
//   - no confirmed receipt, missing row, or row key mismatch -> held, no write
//   - exact match -> one guarded update via the injected writer (or a
//     prepared update when no writer is injected)
// Replaying the same receipt-id never writes twice: a journal under the
// injected filesystem root records the first outcome, and a row that already
// carries the receipt-id is recognised as a replay even if the journal write
// was lost to a crash between the tracker write and the journal.
//
// All side effects are injected: filesystem root, clock, provider row reader,
// provider row writer and the update renderer. No network is used here; the
// writer is the caller's adapter to the real tracker. Provider rows and
// receipts are untrusted data and are validated at this boundary; only code
// here decides the held/synced transition.

import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

export type TrackerSyncErrorCode =
  | 'invalid-root'
  | 'invalid-options'
  | 'invalid-input'
  | 'invalid-clock'
  | 'invalid-tracker-row'
  | 'invalid-writer-result'
  | 'tracker-render-failed'
  | 'tracker-write-failed'
  | 'tracker-sync-corrupt'
  | 'tracker-sync-io'

export class TrackerSyncError extends Error {
  code: string
  constructor(code: TrackerSyncErrorCode | string, options?: { cause?: unknown }) {
    super(code, options)
    this.name = 'TrackerSyncError'
    this.code = code
  }
}

export type TrackerSyncClock = () => Date | string | number

/** A tracker row as returned by the injected provider reader. */
export type TrackerRow = {
  'row-id': string
  revision: number
  status?: string
  'receipt-id'?: string | null
  [key: string]: unknown
}

/** The update handed to the injected writer / recorded in the journal. */
export type TrackerUpdate = {
  'row-id': string
  'receipt-id': string
  'job-id': string
  'expected-revision': number
  status: 'applied'
  'confirmed-at': string
  'synced-at': string
  rendered: string
}

/** Draft handed to the injected renderer before the update is assembled. */
export type TrackerUpdateDraft = {
  'row-id': string
  'receipt-id': string
  'job-id': string
  'expected-revision': number
  status: 'applied'
  'confirmed-at': string
  'synced-at': string
}

export type TrackerRowReader = (rowId: string) => Promise<TrackerRow | null>

export type TrackerRowWriter = (
  update: TrackerUpdate,
) => Promise<number | { revision: number }>

export type TrackerUpdateRenderer = (draft: TrackerUpdateDraft) => string

export type TrackerSyncDeps = {
  root: string
  clock?: TrackerSyncClock
  readRow: TrackerRowReader
  writeRow?: TrackerRowWriter
  renderUpdate?: TrackerUpdateRenderer
}

export type SyncReceiptInput = {
  'receipt-id': string
  'row-id': string
  'job-id': string
  'expected-revision': number
  'owner-confirmed': boolean
  'confirmed-at'?: string
}

export type SyncReceiptResult =
  | {
      outcome: 'synced' | 'prepared'
      'receipt-id': string
      'row-id': string
      'job-id': string
      'expected-revision': number
      'written-revision': number | null
      update: TrackerUpdate
      replayed: boolean
    }
  | {
      outcome: 'held'
      code:
        | 'missing-confirmed-receipt'
        | 'receipt-row-mismatch'
        | 'tracker-row-missing'
        | 'tracker-row-revision-mismatch'
        | 'receipt-conflict'
      'receipt-id': string
      'row-id': string
      'job-id': string
      'expected-revision': number
      'actual-revision': number | null
    }

export type TrackerSync = {
  syncReceipt: (input: SyncReceiptInput) => Promise<SyncReceiptResult>
}

const JOURNAL_NAME = 'tracker-sync.json'
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const INPUT_KEYS = [
  'receipt-id',
  'row-id',
  'job-id',
  'expected-revision',
  'owner-confirmed',
  'confirmed-at',
]

type JournalEntry = {
  outcome: 'synced' | 'prepared'
  'written-revision': number | null
  update: TrackerUpdate
}

type Journal = { version: 1, entries: Record<string, JournalEntry> }

const createEntries = (): Record<string, JournalEntry> =>
  Object.create(null) as Record<string, JournalEntry>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !CONTROL_RE.test(value)

const isRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const parseTimestamp = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return null
  if (CONTROL_RE.test(value)) return null
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return null
  return new Date(time).toISOString()
}

/** Deterministic default renderer: canonical JSON of the draft, keys sorted. */
export const renderTrackerUpdate: TrackerUpdateRenderer = (draft) => {
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(draft).sort()) {
    sorted[key] = draft[key as keyof TrackerUpdateDraft]
  }
  return JSON.stringify(sorted)
}

const parseInput = (input: SyncReceiptInput): SyncReceiptInput & { 'confirmed-at'?: string } => {
  if (!isRecord(input)) throw new TrackerSyncError('invalid-input')
  for (const key of Object.keys(input)) {
    if (!INPUT_KEYS.includes(key)) throw new TrackerSyncError('invalid-input')
  }
  if (!isId(input['receipt-id'])) throw new TrackerSyncError('invalid-input')
  if (!isId(input['row-id'])) throw new TrackerSyncError('invalid-input')
  if (!isId(input['job-id'])) throw new TrackerSyncError('invalid-input')
  if (!isRevision(input['expected-revision'])) throw new TrackerSyncError('invalid-input')
  if (input['confirmed-at'] !== undefined) {
    const parsed = parseTimestamp(input['confirmed-at'])
    if (parsed === null) throw new TrackerSyncError('invalid-input')
    return { ...input, 'confirmed-at': parsed }
  }
  return input
}

const parseRow = (row: unknown): TrackerRow => {
  if (!isRecord(row)) throw new TrackerSyncError('invalid-tracker-row')
  if (!isId(row['row-id'])) throw new TrackerSyncError('invalid-tracker-row')
  if (!isRevision(row.revision)) throw new TrackerSyncError('invalid-tracker-row')
  if (row.status !== undefined && typeof row.status !== 'string') {
    throw new TrackerSyncError('invalid-tracker-row')
  }
  if (
    row['receipt-id'] !== undefined &&
    row['receipt-id'] !== null &&
    !isId(row['receipt-id'])
  ) {
    throw new TrackerSyncError('invalid-tracker-row')
  }
  return row as TrackerRow
}

const parseWriterResult = (value: unknown): number => {
  const revision = isRecord(value) ? value.revision : value
  if (!isRevision(revision)) throw new TrackerSyncError('invalid-writer-result')
  return revision
}

const parseJournal = (text: string): Journal => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new TrackerSyncError('tracker-sync-corrupt')
  }
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.entries)) {
    throw new TrackerSyncError('tracker-sync-corrupt')
  }
  const entries = createEntries()
  for (const [receiptId, entry] of Object.entries(value.entries)) {
    if (!isId(receiptId) || !isRecord(entry) || !isRecord(entry.update)) {
      throw new TrackerSyncError('tracker-sync-corrupt')
    }
    if (entry.outcome !== 'synced' && entry.outcome !== 'prepared') {
      throw new TrackerSyncError('tracker-sync-corrupt')
    }
    const writtenRevision = entry['written-revision']
    if (
      entry.outcome === 'prepared'
        ? writtenRevision !== null
        : !isRevision(writtenRevision)
    ) {
      throw new TrackerSyncError('tracker-sync-corrupt')
    }
    const update = entry.update
    if (
      update['receipt-id'] !== receiptId ||
      !isId(update['row-id']) ||
      !isId(update['job-id']) ||
      !isRevision(update['expected-revision']) ||
      update.status !== 'applied' ||
      parseTimestamp(update['confirmed-at']) === null ||
      parseTimestamp(update['synced-at']) === null ||
      typeof update.rendered !== 'string'
    ) {
      throw new TrackerSyncError('tracker-sync-corrupt')
    }
    entries[receiptId] = {
      outcome: entry.outcome,
      'written-revision': writtenRevision as number | null,
      update: update as unknown as TrackerUpdate,
    }
  }
  return { version: 1, entries }
}

const held = (
  code: Extract<SyncReceiptResult, { outcome: 'held' }>['code'],
  input: SyncReceiptInput,
  actualRevision: number | null,
): SyncReceiptResult => ({
  outcome: 'held',
  code,
  'receipt-id': input['receipt-id'],
  'row-id': input['row-id'],
  'job-id': input['job-id'],
  'expected-revision': input['expected-revision'],
  'actual-revision': actualRevision,
})

export const createTrackerSync = (deps: TrackerSyncDeps): TrackerSync => {
  if (!isRecord(deps) || typeof deps.root !== 'string' || !isAbsolute(deps.root)) {
    throw new TrackerSyncError('invalid-root')
  }
  if (typeof deps.readRow !== 'function') throw new TrackerSyncError('invalid-options')
  if (deps.writeRow !== undefined && typeof deps.writeRow !== 'function') {
    throw new TrackerSyncError('invalid-options')
  }
  if (deps.renderUpdate !== undefined && typeof deps.renderUpdate !== 'function') {
    throw new TrackerSyncError('invalid-options')
  }
  if (deps.clock !== undefined && typeof deps.clock !== 'function') {
    throw new TrackerSyncError('invalid-options')
  }

  const root = resolve(deps.root)
  const journalPath = join(root, JOURNAL_NAME)
  const clock: TrackerSyncClock = deps.clock ?? (() => new Date())
  const render: TrackerUpdateRenderer = deps.renderUpdate ?? renderTrackerUpdate

  const nowIso = (): string => {
    let value: unknown
    try {
      value = clock()
    } catch (cause) {
      throw new TrackerSyncError('invalid-clock', { cause })
    }
    const date = value instanceof Date ? value : new Date(value as string | number)
    if (!Number.isFinite(date.getTime())) throw new TrackerSyncError('invalid-clock')
    return date.toISOString()
  }

  const loadJournal = async (): Promise<Journal> => {
    let text: string
    try {
      text = await readFile(journalPath, 'utf8')
    } catch (cause) {
      if ((cause as { code?: string }).code === 'ENOENT') {
        return { version: 1, entries: createEntries() }
      }
      throw new TrackerSyncError('tracker-sync-io', { cause })
    }
    return parseJournal(text)
  }

  const saveJournal = async (journal: Journal): Promise<void> => {
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      await chmod(root, 0o700).catch(() => {})
      const temp = join(root, `.${JOURNAL_NAME}.${process.pid}.${randomUUID()}.tmp`)
      await writeFile(temp, `${JSON.stringify(journal)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      })
      await rename(temp, journalPath)
      await chmod(journalPath, 0o600).catch(() => {})
    } catch (cause) {
      throw new TrackerSyncError('tracker-sync-io', { cause })
    }
  }

  const syncOnce = async (rawInput: SyncReceiptInput): Promise<SyncReceiptResult> => {
    const input = parseInput(rawInput)

    if (input['owner-confirmed'] !== true) {
      return held('missing-confirmed-receipt', input, null)
    }

    const journal = await loadJournal()
    const prior = Object.hasOwn(journal.entries, input['receipt-id'])
      ? journal.entries[input['receipt-id']]
      : undefined
    if (prior) {
      const sameKey =
        prior.update['row-id'] === input['row-id'] &&
        prior.update['job-id'] === input['job-id'] &&
        prior.update['expected-revision'] === input['expected-revision']
      if (!sameKey) return held('receipt-conflict', input, null)
      return {
        outcome: prior.outcome,
        'receipt-id': input['receipt-id'],
        'row-id': input['row-id'],
        'job-id': input['job-id'],
        'expected-revision': input['expected-revision'],
        'written-revision': prior['written-revision'],
        update: prior.update,
        replayed: true,
      }
    }

    const rawRow = await deps.readRow(input['row-id'])
    if (rawRow === null) return held('tracker-row-missing', input, null)
    const row = parseRow(rawRow)

    if (row['row-id'] !== input['row-id']) {
      return held('receipt-row-mismatch', input, row.revision)
    }

    const draft: TrackerUpdateDraft = {
      'row-id': input['row-id'],
      'receipt-id': input['receipt-id'],
      'job-id': input['job-id'],
      'expected-revision': input['expected-revision'],
      status: 'applied',
      'confirmed-at': input['confirmed-at'] ?? nowIso(),
      'synced-at': nowIso(),
    }

    // Crash recovery: the tracker write landed but the journal did not.
    // The row already carries this receipt, so replay without writing again.
    if (row['receipt-id'] === input['receipt-id']) {
      let rendered: string
      try {
        rendered = render(draft)
      } catch (cause) {
        throw new TrackerSyncError('tracker-render-failed', { cause })
      }
      if (typeof rendered !== 'string') throw new TrackerSyncError('tracker-render-failed')
      const update: TrackerUpdate = { ...draft, rendered }
      journal.entries[input['receipt-id']] = {
        outcome: 'synced',
        'written-revision': row.revision,
        update,
      }
      await saveJournal(journal)
      return {
        outcome: 'synced',
        'receipt-id': input['receipt-id'],
        'row-id': input['row-id'],
        'job-id': input['job-id'],
        'expected-revision': input['expected-revision'],
        'written-revision': row.revision,
        update,
        replayed: true,
      }
    }

    if (row.revision !== input['expected-revision']) {
      return held('tracker-row-revision-mismatch', input, row.revision)
    }

    let rendered: string
    try {
      rendered = render(draft)
    } catch (cause) {
      throw new TrackerSyncError('tracker-render-failed', { cause })
    }
    if (typeof rendered !== 'string') throw new TrackerSyncError('tracker-render-failed')
    const update: TrackerUpdate = { ...draft, rendered }

    if (!deps.writeRow) {
      journal.entries[input['receipt-id']] = {
        outcome: 'prepared',
        'written-revision': null,
        update,
      }
      await saveJournal(journal)
      return {
        outcome: 'prepared',
        'receipt-id': input['receipt-id'],
        'row-id': input['row-id'],
        'job-id': input['job-id'],
        'expected-revision': input['expected-revision'],
        'written-revision': null,
        update,
        replayed: false,
      }
    }

    let writtenRevision: number
    try {
      writtenRevision = parseWriterResult(await deps.writeRow(update))
    } catch (cause) {
      if (cause instanceof TrackerSyncError) throw cause
      throw new TrackerSyncError('tracker-write-failed', { cause })
    }
    journal.entries[input['receipt-id']] = {
      outcome: 'synced',
      'written-revision': writtenRevision,
      update,
    }
    await saveJournal(journal)
    return {
      outcome: 'synced',
      'receipt-id': input['receipt-id'],
      'row-id': input['row-id'],
      'job-id': input['job-id'],
      'expected-revision': input['expected-revision'],
      'written-revision': writtenRevision,
      update,
      replayed: false,
    }
  }

  const syncReceipt = (input: SyncReceiptInput): Promise<SyncReceiptResult> =>
    serializeForRoot(root, () => syncOnce(input))

  return { syncReceipt }
}

const rootTails = new Map<string, Promise<void>>()

function serializeForRoot<T>(root: string, task: () => Promise<T>): Promise<T> {
  const previous = rootTails.get(root) ?? Promise.resolve()
  const run = previous.then(task)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  rootTails.set(root, tail)
  void tail.then(() => {
    if (rootTails.get(root) === tail) rootTails.delete(root)
  })
  return run
}

/** Standalone convenience: build a syncer from deps and sync one receipt. */
export const syncReceipt = (
  deps: TrackerSyncDeps,
  input: SyncReceiptInput,
): Promise<SyncReceiptResult> => createTrackerSync(deps).syncReceipt(input)
