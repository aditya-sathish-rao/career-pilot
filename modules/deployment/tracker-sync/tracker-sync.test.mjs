import assert from 'node:assert/strict'
import { chmod, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTrackerSync, syncReceipt, TrackerSyncError } from './index.ts'

const ROW = { 'row-id': 'row-1', revision: 3, status: 'pending' }
const INPUT = {
  'receipt-id': 'receipt-1',
  'row-id': 'row-1',
  'job-id': 'job-1',
  'expected-revision': 3,
  'owner-confirmed': true,
  'confirmed-at': '2026-01-01T00:00:00.000Z',
}

const harness = async ({ row = ROW, withWriter = true, renderUpdate, clock } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'tracker-sync-'))
  const state = { row, reads: 0, writes: [] }
  const deps = {
    root,
    clock: clock ?? (() => new Date('2026-01-02T03:04:05.000Z')),
    readRow: async () => {
      state.reads += 1
      return state.row === null ? null : { ...state.row }
    },
    ...(renderUpdate ? { renderUpdate } : {}),
    ...(withWriter
      ? {
          writeRow: async (update) => {
            state.writes.push(update)
            state.row = {
              ...state.row,
              revision: update['expected-revision'] + 1,
              status: update.status,
              'receipt-id': update['receipt-id'],
            }
            return { revision: state.row.revision }
          },
        }
      : {}),
  }
  return { root, state, deps, syncer: createTrackerSync(deps) }
}

test('C1: exact expected-revision match syncs one guarded update keyed by receipt', async () => {
  const { state, syncer } = await harness()
  const result = await syncer.syncReceipt(INPUT)

  assert.equal(result.outcome, 'synced')
  assert.equal(result.replayed, false)
  assert.equal(result['receipt-id'], 'receipt-1')
  assert.equal(result['expected-revision'], 3)
  assert.equal(result['written-revision'], 4)
  assert.equal(state.writes.length, 1)
  assert.equal(state.writes[0]['receipt-id'], 'receipt-1')
  assert.equal(state.writes[0]['row-id'], 'row-1')
  assert.equal(state.writes[0]['expected-revision'], 3)
  assert.equal(state.writes[0].status, 'applied')
  assert.equal(state.writes[0]['synced-at'], '2026-01-02T03:04:05.000Z')
  assert.equal(typeof state.writes[0].rendered, 'string')
})

test('C1/C2: held cases make no write (table-driven)', async () => {
  const cases = [
    {
      name: 'without confirmed receipt',
      input: { ...INPUT, 'owner-confirmed': false },
      row: ROW,
      code: 'missing-confirmed-receipt',
    },
    {
      name: 'row-id key mismatch',
      input: INPUT,
      row: { ...ROW, 'row-id': 'other-row' },
      code: 'receipt-row-mismatch',
    },
    {
      name: 'row missing',
      input: INPUT,
      row: null,
      code: 'tracker-row-missing',
    },
    {
      name: 'concurrent row edit (revision moved)',
      input: INPUT,
      row: { ...ROW, revision: 4 },
      code: 'tracker-row-revision-mismatch',
      actual: 4,
    },
  ]

  for (const c of cases) {
    const { state, syncer } = await harness({ row: c.row })
    const result = await syncer.syncReceipt(c.input)
    assert.equal(result.outcome, 'held', c.name)
    assert.equal(result.code, c.code, c.name)
    assert.equal(result['receipt-id'], 'receipt-1', c.name)
    if (c.actual !== undefined) assert.equal(result['actual-revision'], c.actual, c.name)
    assert.equal(state.writes.length, 0, c.name)
  }
})

test('C2: hold is not sticky - retry with fresh expected revision syncs', async () => {
  const { state, syncer } = await harness({ row: { ...ROW, revision: 4 } })
  const held = await syncer.syncReceipt(INPUT)
  assert.equal(held.outcome, 'held')

  // Row is unchanged since the hold; caller re-reads and retries at revision 4.
  const synced = await syncer.syncReceipt({ ...INPUT, 'expected-revision': 4 })
  assert.equal(synced.outcome, 'synced')
  assert.equal(state.writes.length, 1)
  assert.equal(state.writes[0]['expected-revision'], 4)
})

test('C3: replay writes once, within one instance and across restart on same root', async () => {
  const { root, state, deps, syncer } = await harness()
  const first = await syncer.syncReceipt(INPUT)
  const second = await syncer.syncReceipt(INPUT)
  assert.equal(first.replayed, false)
  assert.equal(second.outcome, 'synced')
  assert.equal(second.replayed, true)
  assert.equal(second['written-revision'], first['written-revision'])
  assert.equal(state.writes.length, 1)

  const restarted = createTrackerSync({ ...deps, root })
  const afterRestart = await restarted.syncReceipt(INPUT)
  assert.equal(afterRestart.outcome, 'synced')
  assert.equal(afterRestart.replayed, true)
  assert.equal(state.writes.length, 1)
})

test('C3: concurrent calls for the same receipt write once', async () => {
  const { state, syncer } = await harness()
  const [a, b] = await Promise.all([syncer.syncReceipt(INPUT), syncer.syncReceipt(INPUT)])
  assert.equal(state.writes.length, 1)
  assert.deepEqual([a.replayed, b.replayed].sort(), [false, true])
  assert.equal(a['written-revision'], b['written-revision'])
})

test('C3: Object.prototype receipt-id names sync, persist and replay', async () => {
  for (const receiptId of ['toString', '__proto__', 'constructor']) {
    const { state, deps, syncer } = await harness()
    const input = { ...INPUT, 'receipt-id': receiptId }
    const first = await syncer.syncReceipt(input)
    assert.equal(first.outcome, 'synced', receiptId)
    assert.equal(first.replayed, false, receiptId)
    assert.equal(first['receipt-id'], receiptId)
    assert.equal(state.writes.length, 1, receiptId)

    const restarted = createTrackerSync(deps)
    const second = await restarted.syncReceipt(input)
    assert.equal(second.outcome, 'synced', receiptId)
    assert.equal(second.replayed, true, receiptId)
    assert.equal(second['receipt-id'], receiptId)
    assert.equal(second['written-revision'], first['written-revision'], receiptId)
    assert.equal(state.reads, 1, receiptId)
    assert.equal(state.writes.length, 1, receiptId)

    const conflict = await restarted.syncReceipt({ ...input, 'expected-revision': 99 })
    assert.equal(conflict.outcome, 'held', receiptId)
    assert.equal(conflict.code, 'receipt-conflict', receiptId)
    assert.equal(state.writes.length, 1, receiptId)
  }
})

test('C3: concurrent standalone syncReceipt calls on one root write once', async () => {
  const { state, deps } = await harness()
  const [a, b] = await Promise.all([syncReceipt(deps, INPUT), syncReceipt(deps, INPUT)])
  assert.equal(state.writes.length, 1)
  assert.equal(a.outcome, 'synced')
  assert.equal(b.outcome, 'synced')
  assert.deepEqual([a.replayed, b.replayed].sort(), [false, true])
  assert.equal(a['written-revision'], b['written-revision'])
})

test('C3: separate instances on one root preserve both receipts under concurrent sync', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tracker-sync-'))
  const rows = new Map([
    ['row-a', { 'row-id': 'row-a', revision: 3, status: 'pending' }],
    ['row-b', { 'row-id': 'row-b', revision: 3, status: 'pending' }],
  ])
  const writes = []
  const deps = {
    root,
    clock: () => new Date('2026-01-02T03:04:05.000Z'),
    readRow: async (rowId) => {
      const row = rows.get(rowId)
      return row ? { ...row } : null
    },
    writeRow: async (update) => {
      writes.push(update)
      const revision = update['expected-revision'] + 1
      rows.set(update['row-id'], {
        ...rows.get(update['row-id']),
        revision,
        status: update.status,
        'receipt-id': update['receipt-id'],
      })
      return { revision }
    },
  }
  const inputA = { ...INPUT, 'receipt-id': 'receipt-a', 'row-id': 'row-a' }
  const inputB = { ...INPUT, 'receipt-id': 'receipt-b', 'row-id': 'row-b', 'job-id': 'job-2' }
  const [a, b] = await Promise.all([
    createTrackerSync(deps).syncReceipt(inputA),
    createTrackerSync(deps).syncReceipt(inputB),
  ])
  assert.equal(a.outcome, 'synced')
  assert.equal(b.outcome, 'synced')
  assert.equal(writes.length, 2)

  const replayA = await createTrackerSync(deps).syncReceipt(inputA)
  const replayB = await createTrackerSync(deps).syncReceipt(inputB)
  assert.equal(replayA.outcome, 'synced')
  assert.equal(replayB.outcome, 'synced')
  assert.equal(replayA.replayed, true)
  assert.equal(replayB.replayed, true)
  assert.equal(writes.length, 2)
})

test('C3: same receipt with a different key is held as receipt-conflict, no extra write', async () => {
  const { state, syncer } = await harness()
  await syncer.syncReceipt(INPUT)
  const conflict = await syncer.syncReceipt({ ...INPUT, 'expected-revision': 99 })
  assert.equal(conflict.outcome, 'held')
  assert.equal(conflict.code, 'receipt-conflict')
  assert.equal(state.writes.length, 1)
})

test('prepared mode: without a writer, sync prepares one update and replay replays it', async () => {
  const { state, syncer } = await harness({ withWriter: false })
  const first = await syncer.syncReceipt(INPUT)
  assert.equal(first.outcome, 'prepared')
  assert.equal(first.replayed, false)
  assert.equal(first.update['expected-revision'], 3)
  const second = await syncer.syncReceipt(INPUT)
  assert.equal(second.outcome, 'prepared')
  assert.equal(second.replayed, true)
  assert.equal(state.reads, 1)
})

test('row already carrying this receipt replays with no write (crash between write and journal)', async () => {
  const row = { ...ROW, revision: 4, status: 'applied', 'receipt-id': 'receipt-1' }
  const { state, syncer } = await harness({ row })
  const result = await syncer.syncReceipt(INPUT)
  assert.equal(result.outcome, 'synced')
  assert.equal(result.replayed, true)
  assert.equal(result['written-revision'], 4)
  assert.equal(state.writes.length, 0)
})

test('injected renderer output is carried into the update; renderer failure writes nothing', async () => {
  const ok = await harness({ renderUpdate: (draft) => `rendered:${draft['receipt-id']}` })
  const synced = await ok.syncer.syncReceipt(INPUT)
  assert.equal(synced.outcome, 'synced')
  assert.equal(ok.state.writes[0].rendered, 'rendered:receipt-1')

  const failing = await harness({
    renderUpdate: () => {
      throw new Error('boom')
    },
  })
  await assert.rejects(
    () => failing.syncer.syncReceipt(INPUT),
    (err) => err instanceof TrackerSyncError && err.code === 'tracker-render-failed',
  )
  assert.equal(failing.state.writes.length, 0)
})

test('standalone syncReceipt(deps, input) uses the same guarded path', async () => {
  const { state, deps } = await harness()
  const result = await syncReceipt(deps, INPUT)
  assert.equal(result.outcome, 'synced')
  assert.equal(state.writes.length, 1)
})

test('malformed inputs throw TrackerSyncError and write nothing (table-driven)', async () => {
  const cases = [
    ['empty receipt-id', { ...INPUT, 'receipt-id': '' }],
    ['empty row-id', { ...INPUT, 'row-id': '' }],
    ['control chars in job-id', { ...INPUT, 'job-id': 'job\u0001' }],
    ['float expected-revision', { ...INPUT, 'expected-revision': 3.5 }],
    ['negative expected-revision', { ...INPUT, 'expected-revision': -1 }],
    ['string expected-revision', { ...INPUT, 'expected-revision': '3' }],
    ['unknown key', { ...INPUT, extra: 1 }],
    ['not an object', 'receipt-1'],
    ['bad confirmed-at', { ...INPUT, 'confirmed-at': 'not-a-date' }],
  ]
  for (const [name, input] of cases) {
    const { state, syncer } = await harness()
    await assert.rejects(
      () => syncer.syncReceipt(input),
      (err) => err instanceof TrackerSyncError && err.code === 'invalid-input',
      name,
    )
    assert.equal(state.writes.length, 0, name)
  }
})

test('malformed persisted journal entries throw tracker-sync-corrupt and write nothing', async () => {
  const validUpdate = {
    'receipt-id': 'receipt-1',
    'row-id': 'row-1',
    'job-id': 'job-1',
    'expected-revision': 3,
    status: 'applied',
    'confirmed-at': '2026-01-01T00:00:00.000Z',
    'synced-at': '2026-01-02T03:04:05.000Z',
    rendered: '{}',
  }
  const entry = (overrides = {}) => ({
    outcome: 'synced',
    'written-revision': 4,
    update: validUpdate,
    ...overrides,
  })
  const cases = [
    ['missing update fields', entry({ update: { ...validUpdate, status: undefined, 'confirmed-at': undefined, 'synced-at': undefined, rendered: undefined } })],
    ['invalid receipt-id key', entry({ update: { ...validUpdate, 'receipt-id': '' } }), ''],
    ['receipt-id mismatch', entry({ update: { ...validUpdate, 'receipt-id': 'other-receipt' } })],
    ['non-applied status', entry({ update: { ...validUpdate, status: 'pending' } })],
    ['invalid confirmed-at', entry({ update: { ...validUpdate, 'confirmed-at': 'not-a-date' } })],
    ['invalid synced-at', entry({ update: { ...validUpdate, 'synced-at': 42 } })],
    ['non-string rendered', entry({ update: { ...validUpdate, rendered: null } })],
    ['prepared with written revision', entry({ outcome: 'prepared', 'written-revision': 4 })],
    ['synced without written revision', entry({ 'written-revision': null })],
  ]
  for (const [name, journalEntry, journalKey = 'receipt-1'] of cases) {
    const { root, state, syncer } = await harness()
    const journal = { version: 1, entries: { [journalKey]: journalEntry } }
    await writeFile(join(root, 'tracker-sync.json'), JSON.stringify(journal), 'utf8')
    await assert.rejects(
      () => syncer.syncReceipt(INPUT),
      (err) => err instanceof TrackerSyncError && err.code === 'tracker-sync-corrupt',
      name,
    )
    assert.equal(state.reads, 0, name)
    assert.equal(state.writes.length, 0, name)
  }
})

test('journal root and file are private (0700/0600), including existing roots', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX permission bits are not meaningful on Windows')
    return
  }
  for (const preexisting of [false, true]) {
    const parent = await mkdtemp(join(tmpdir(), 'tracker-sync-perm-'))
    const root = preexisting ? parent : join(parent, 'private-root')
    if (preexisting) await chmod(root, 0o755)
    let writes = 0
    const syncer = createTrackerSync({
      root,
      readRow: async () => ({ ...ROW }),
      writeRow: async (update) => {
        writes += 1
        return { revision: update['expected-revision'] + 1 }
      },
    })
    const result = await syncer.syncReceipt(INPUT)
    assert.equal(result.outcome, 'synced', String(preexisting))
    assert.equal(writes, 1, String(preexisting))
    const rootMode = (await stat(root)).mode & 0o777
    const journalMode = (await stat(join(root, 'tracker-sync.json'))).mode & 0o777
    assert.equal(rootMode, 0o700, `root preexisting=${preexisting}`)
    assert.equal(journalMode, 0o600, `journal preexisting=${preexisting}`)
  }
})

test('invalid deps are rejected at construction', async () => {
  assert.throws(
    () => createTrackerSync({ root: 'relative/path', readRow: async () => null }),
    (err) => err instanceof TrackerSyncError && err.code === 'invalid-root',
  )
  assert.throws(
    () => createTrackerSync({ root: '/tmp/x' }),
    (err) => err instanceof TrackerSyncError && err.code === 'invalid-options',
  )
})
