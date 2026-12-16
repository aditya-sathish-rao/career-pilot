import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planMigration, applyMigration, reconcileMigration } from './index.ts'

const opening = { provider: 'greenhouse', 'employer-board': 'acme', 'posting-id': 'p-1' }
const otherOpening = { provider: 'lever', 'employer-board': 'acme', 'posting-id': 'p-1' }
const digest = 'a'.repeat(64)
const digest2 = 'b'.repeat(64)

const ledgerEntry = (over = {}) => ({
  'event-id': 'evt-1',
  'opening-key': opening,
  digest,
  from: 'drafted',
  to: 'pending-owner',
  actor: 'runner',
  at: '2026-01-01T00:00:00.000Z',
  reason: 'ready',
  manifest: { digest },
  'attempt-status': 'resolved',
  ...over,
})

const runnerEvent = (over = {}) => ({
  'event-id': 'evt-1',
  'opening-key': opening,
  digest,
  from: 'drafted',
  to: 'pending-owner',
  actor: 'runner',
  at: '2026-01-01T00:00:00.000Z',
  reason: 'ready',
  ...over,
})

const makeStore = (initial = []) => {
  const events = [...initial]
  return {
    events,
    writes: 0,
    async listEvents() { return [...events] },
    async appendEvent(event) { this.writes += 1; events.push(event) },
  }
}
const makeLock = () => { let held = false; return { async runExclusive(fn) { assert.equal(held, false); held = true; try { return await fn() } finally { held = false } } } }

test('C1 dry run planMigration writes nothing and does not mutate inputs', () => {
  const ledger = [ledgerEntry()]
  const events = []
  const ledgerCopy = structuredClone(ledger)
  const plan = planMigration(ledger, events)
  assert.deepEqual(ledger, ledgerCopy)
  assert.deepEqual(events, [])
  assert.equal(plan.report['planned-appends'], 1)
  assert.equal(plan.actions[0].type, 'append')
  assert.equal(plan.actions[0]['event-id'], 'evt-1')
})

test('C2 idempotent append: repeating yields no duplicate, second run zero writes', async () => {
  const store = makeStore()
  const lock = makeLock()
  const ledger = [ledgerEntry()]
  const first = await reconcileMigration({ desktopLedger: ledger, store, lock })
  assert.equal(first.writes, 1)
  assert.equal(store.events.length, 1)
  assert.equal(store.events[0]['event-id'], 'evt-1')
  const second = await reconcileMigration({ desktopLedger: ledger, store, lock })
  assert.equal(second.writes, 0)
  assert.equal(store.events.length, 1)
  // plan against now-populated runner history also has zero appends
  const plan = planMigration(ledger, store.events)
  assert.equal(plan.report['planned-appends'], 0)
  assert.equal(plan.actions[0].type, 'skip-existing')
})

test('C2 versions indexed separately: different digest is not a conflict', () => {
  const events = [runnerEvent({ 'event-id': 'evt-other-version', digest: digest2, to: 'held', from: 'drafted' })]
  const plan = planMigration([ledgerEntry({ digest })], events)
  assert.equal(plan.actions[0].type, 'append')
})

test('C3 conflicting outcome for same opening+version is held and not written', async () => {
  const events = [runnerEvent({ 'event-id': 'evt-conflict', to: 'approved', actor: 'owner' })]
  const plan = planMigration([ledgerEntry()], events)
  assert.equal(plan.actions[0].type, 'hold')
  assert.equal(plan.actions[0].code, 'conflicting-outcome')
  const store = makeStore(events)
  const result = await applyMigration(plan, store, makeLock())
  assert.equal(result.writes, 0)
  assert.equal(store.events.length, 1)
})

test('C3 unresolved attempt is held and not written', async () => {
  const plan = planMigration([ledgerEntry({ 'attempt-status': 'unresolved' })], [])
  assert.equal(plan.actions[0].type, 'hold')
  assert.equal(plan.actions[0].code, 'unresolved-attempt')
  const store = makeStore()
  const result = await applyMigration(plan, store, makeLock())
  assert.equal(result.writes, 0)
})

test('C3 unconfirmed cross-provider alias is held; confirmed employer evidence passes', () => {
  const aliasLedger = ledgerEntry({ 'opening-key': otherOpening, 'alias-of': opening, 'alias-evidence': 'unconfirmed' })
  const held = planMigration([aliasLedger], [])
  assert.equal(held.actions[0].type, 'hold')
  assert.equal(held.actions[0].code, 'unconfirmed-alias')
  const ok = planMigration([ledgerEntry({ 'opening-key': otherOpening, 'alias-of': opening, 'alias-evidence': 'confirmed-employer' })], [])
  assert.equal(ok.actions[0].type, 'append')
})

test('C4 legacy decision without matching manifest stays historical, not current', async () => {
  const legacy = ledgerEntry({ manifest: null })
  const plan = planMigration([legacy], [])
  assert.equal(plan.actions[0].type, 'historical')
  assert.equal(plan.actions[0].code, 'legacy-no-manifest')
  const store = makeStore()
  const result = await applyMigration(plan, store, makeLock())
  assert.equal(result.writes, 0)
  assert.equal(store.events.length, 0)
  // mismatched manifest digest is also historical
  const mismatched = planMigration([ledgerEntry({ manifest: { digest: digest2 } })], [])
  assert.equal(mismatched.actions[0].type, 'historical')
})

test('C4 append under lock rechecks store so concurrent duplicate writes once', async () => {
  const ledger = [ledgerEntry()]
  const store = makeStore([runnerEvent()])
  // plan was computed against empty history, but store now already has it
  const stalePlan = planMigration(ledger, [])
  const result = await applyMigration(stalePlan, store, makeLock())
  assert.equal(result.writes, 0)
  assert.equal(store.events.length, 1)
})

test('invalid entry is held with stable code, valid entries still planned', () => {
  const bad = ledgerEntry({ 'event-id': '' })
  const plan = planMigration([bad, ledgerEntry({ 'event-id': 'evt-2' })], [])
  assert.equal(plan.actions[0].type, 'hold')
  assert.equal(plan.actions[0].code, 'invalid-entry')
  assert.equal(plan.actions[1].type, 'append')
  assert.throws(() => planMigration('nope', []), (e) => e.code === 'invalid-input')
})

test('applyMigration runs under the provided lock', async () => {
  let lockCalls = 0
  const lock = { async runExclusive(fn) { lockCalls += 1; return fn() } }
  const store = makeStore()
  await applyMigration(planMigration([ledgerEntry()], []), store, lock)
  assert.equal(lockCalls, 1)
  assert.equal(store.writes, 1)
})

test('applyMigration holds conflicting outcome that lands after planning', async () => {
  const ledger = [ledgerEntry()]
  const stalePlan = planMigration(ledger, [])
  // A concurrent writer appends a different outcome for the same opening+version.
  const concurrent = runnerEvent({ 'event-id': 'evt-conflict', to: 'approved', actor: 'owner' })
  const store = makeStore([concurrent])
  const result = await applyMigration(stalePlan, store, makeLock())
  assert.equal(result.writes, 0)
  assert.equal(store.events.length, 1)
  assert.equal(store.events[0]['event-id'], 'evt-conflict')
})

test('embedded control characters in identifiers make entry invalid', () => {
  const withNulProvider = ledgerEntry({ 'opening-key': { ...opening, provider: 'green\u0000house' } })
  assert.equal(planMigration([withNulProvider], []).actions[0].code, 'invalid-entry')
  const withTabBoard = ledgerEntry({ 'opening-key': { ...opening, 'employer-board': 'ac\tme' } })
  assert.equal(planMigration([withTabBoard], []).actions[0].code, 'invalid-entry')
  const withDelPosting = ledgerEntry({ 'opening-key': { ...opening, 'posting-id': 'p-1\u007f' } })
  assert.equal(planMigration([withDelPosting], []).actions[0].code, 'invalid-entry')
  const withControlEventId = ledgerEntry({ 'event-id': 'evt-\u0001' })
  assert.equal(planMigration([withControlEventId], []).actions[0].code, 'invalid-entry')
})

test('embedded nulls in at or reason make entry invalid', () => {
  const withNulAt = ledgerEntry({ at: '2026-01-01T00:00:00\u0000.000Z' })
  assert.equal(planMigration([withNulAt], []).actions[0].code, 'invalid-entry')
  const withNulReason = ledgerEntry({ reason: 'ready\u0000oops' })
  assert.equal(planMigration([withNulReason], []).actions[0].code, 'invalid-entry')
})

test('oversized identifier, at, or reason fields make entry invalid', () => {
  const longId = 'x'.repeat(513)
  assert.equal(planMigration([ledgerEntry({ 'event-id': longId })], []).actions[0].code, 'invalid-entry')
  assert.equal(planMigration([ledgerEntry({ 'opening-key': { ...opening, provider: longId } })], []).actions[0].code, 'invalid-entry')
  const longAt = '2026-01-01T00:00:00.000Z' + 'x'.repeat(64)
  assert.equal(planMigration([ledgerEntry({ at: longAt })], []).actions[0].code, 'invalid-entry')
  const longReason = 'x'.repeat(2001)
  assert.equal(planMigration([ledgerEntry({ reason: longReason })], []).actions[0].code, 'invalid-entry')
})

test('runner history with invalid fields is ignored rather than corrupting conflict checks', () => {
  const badRunner = runnerEvent({ 'event-id': 'bad\u0001' })
  const goodRunner = runnerEvent({ 'event-id': 'evt-conflict', to: 'approved', actor: 'owner' })
  const plan = planMigration([ledgerEntry()], [badRunner, goodRunner])
  assert.equal(plan.actions[0].type, 'hold')
  assert.equal(plan.actions[0].code, 'conflicting-outcome')
})
