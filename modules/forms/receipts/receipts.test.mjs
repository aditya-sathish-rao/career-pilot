// W6-R receipts: reserveSlot serializes local-day reservations.
// Principles applied: separate-before-serializing-shared-state (budget +
// uniqueness must be checked under one lock), make-operations-idempotent
// (replay of reserve/confirm), boundary-discipline (validate at entry).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  createReceiptBook,
  createMemoryReceiptStore,
  createInProcessLock,
  localDayFor,
  effectiveDailyLimit,
  reserveSlot,
} from './index.ts'

const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const DIGEST_C = 'c'.repeat(64)
const DAY1 = '2026-03-01'
const DAY2 = '2026-03-02'

const opening = (id) => ({provider: 'greenhouse', 'employer-board': 'acme', 'posting-id': id})

function fakeClock(start = '2026-03-01T12:00:00.000Z') {
  let current = new Date(start)
  return {
    now: () => new Date(current),
    set: (iso) => { current = new Date(iso) },
  }
}

// Store whose load/save yield, so a missing lock would interleave two
// load->check->save critical sections and lose the race.
function delayedStore(inner) {
  const tick = () => new Promise((r) => setTimeout(r, 5))
  return {
    load: async () => { await tick(); return inner.load() },
    save: async (state) => { await tick(); await inner.save(state) },
  }
}

function makeBook({store, lock, clock} = {}) {
  return createReceiptBook({
    store: store ?? createMemoryReceiptStore(),
    lock: lock ?? createInProcessLock(),
    now: clock?.now,
    timeZone: 'America/New_York',
  })
}

test('two workers contesting the final slot yield exactly one reservation', async () => {
  const store = delayedStore(createMemoryReceiptStore())
  const lock = createInProcessLock()
  const workerA = makeBook({store, lock})
  const workerB = makeBook({store, lock})

  const results = await Promise.all([
    workerA.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1),
    workerB.reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1),
  ])

  const reserved = results.filter((r) => r.status === 'reserved')
  const denied = results.filter((r) => r.status === 'denied')
  assert.equal(reserved.length, 1)
  assert.equal(denied.length, 1)
  assert.equal(denied[0].code, 'daily-limit-reached')
  assert.equal(await workerA.usedOrReserved(DAY1), 1)
})

test('standalone reserveSlot export works with injected deps', async () => {
  const deps = {store: createMemoryReceiptStore(), lock: createInProcessLock()}
  const first = await reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5, deps)
  assert.equal(first.status, 'reserved')
  assert.equal(first.reservation.status, 'reserved')
  assert.equal(first.reservation['local-day'], DAY1)
})

test('concurrent standalone reserveSlot calls sharing deps contest the final slot', async () => {
  const deps = {store: delayedStore(createMemoryReceiptStore())}
  const results = await Promise.all([
    reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1, deps),
    reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1, deps),
  ])
  const reserved = results.filter((r) => r.status === 'reserved')
  const denied = results.filter((r) => r.status === 'denied')
  assert.equal(reserved.length, 1)
  assert.equal(denied.length, 1)
  assert.equal(denied[0].code, 'daily-limit-reached')
  assert.equal(await createReceiptBook(deps).usedOrReserved(DAY1), 1)
})

test('books over the same store share the default lock without an explicit lock', async () => {
  const deps = {store: delayedStore(createMemoryReceiptStore())}
  const results = await Promise.all([
    createReceiptBook(deps).reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1),
    createReceiptBook(deps).reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1),
  ])
  const reserved = results.filter((r) => r.status === 'reserved')
  const denied = results.filter((r) => r.status === 'denied')
  assert.equal(reserved.length, 1)
  assert.equal(denied.length, 1)
  assert.equal(denied[0].code, 'daily-limit-reached')
})

test('cap is min(configuredLimit, 15): configured 20 allows 15, denies the 16th', async () => {
  assert.equal(effectiveDailyLimit(20), 15)
  assert.equal(effectiveDailyLimit(3), 3)
  assert.equal(effectiveDailyLimit(0), 0)
  const book = makeBook()
  for (let i = 0; i < 15; i++) {
    const r = await book.reserveSlot(opening(`job-${i}`), DIGEST_A, DAY1, 20)
    assert.equal(r.status, 'reserved', `opening ${i} should reserve`)
  }
  const sixteenth = await book.reserveSlot(opening('job-16'), DIGEST_B, DAY1, 20)
  assert.deepEqual({status: sixteenth.status, code: sixteenth.code}, {status: 'denied', code: 'daily-limit-reached'})
  assert.equal(await book.usedOrReserved(DAY1), 15)
})

test('configured limit 0 denies every reservation', async () => {
  const book = makeBook()
  const r = await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 0)
  assert.equal(r.status, 'denied')
  assert.equal(r.code, 'daily-limit-reached')
})

test('replay of the same reserveSlot is idempotent and does not double-charge', async () => {
  const book = makeBook()
  const first = await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1)
  const replay = await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1)
  assert.equal(first.status, 'reserved')
  assert.equal(replay.status, 'reserved')
  assert.equal(replay.replay, true)
  assert.equal(replay.reservation['opening-key'], first.reservation['opening-key'])
  assert.equal(await book.usedOrReserved(DAY1), 1)
  // A different opening still sees the charge from the single reservation.
  const other = await book.reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1)
  assert.equal(other.status, 'denied')
})

test('concurrent replay for same opening+digest yields one charge', async () => {
  const store = delayedStore(createMemoryReceiptStore())
  const lock = createInProcessLock()
  const results = await Promise.all([
    makeBook({store, lock}).reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5),
    makeBook({store, lock}).reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5),
  ])
  assert.ok(results.every((r) => r.status === 'reserved'))
  assert.equal(results.filter((r) => r.replay).length, 1)
  assert.equal(await makeBook({store, lock}).usedOrReserved(DAY1), 1)
})

test('uniqueness under the same lock: same opening, different digest is denied while unresolved', async () => {
  const book = makeBook()
  assert.equal((await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)).status, 'reserved')
  const rival = await book.reserveSlot(opening('job-1'), DIGEST_B, DAY1, 5)
  assert.deepEqual({status: rival.status, code: rival.code}, {status: 'denied', code: 'opening-locked'})
})

test('uncertain attempts keep their reservation and charge until reconciled', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1)
  const uncertain = await book.markUncertain(opening('job-1'), DIGEST_A)
  assert.equal(uncertain.status, 'uncertain')
  // Still charged: another opening cannot take the slot.
  assert.equal((await book.reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1)).status, 'denied')
  assert.equal(await book.usedOrReserved(DAY1), 1)
  // Reconciled as applied: still charged to its day.
  const confirmed = await book.confirmApplied(opening('job-1'), DIGEST_A)
  assert.equal(confirmed.status, 'confirmed')
  assert.equal((await book.reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1)).status, 'denied')
  // Replaying reserve after confirmation returns the confirmed record, no new charge.
  const replay = await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1)
  assert.equal(replay.status, 'reserved')
  assert.equal(replay.replay, true)
  assert.equal(replay.reservation.status, 'confirmed')
})

test('only a confirmed unused slot is released; release frees the budget', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1)
  assert.equal(await book.usedOrReserved(DAY1), 1)
  await book.markUncertain(opening('job-1'), DIGEST_A)
  assert.equal(await book.usedOrReserved(DAY1), 1)
  const released = await book.confirmUnused(opening('job-1'), DIGEST_A)
  assert.equal(released.status, 'released')
  assert.equal(await book.usedOrReserved(DAY1), 0)
  const next = await book.reserveSlot(opening('job-2'), DIGEST_B, DAY1, 1)
  assert.equal(next.status, 'reserved')
  // Idempotent: confirming unused again is a no-op replay.
  const again = await book.confirmUnused(opening('job-1'), DIGEST_A)
  assert.equal(again.status, 'released')
})

test('conflicting reconciliation outcomes are refused', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)
  await book.confirmApplied(opening('job-1'), DIGEST_A)
  await assert.rejects(book.confirmUnused(opening('job-1'), DIGEST_A), (err) => err.code === 'invalid-transition')
  await assert.rejects(book.markUncertain(opening('job-1'), DIGEST_A), (err) => err.code === 'invalid-transition')
  // Re-confirming the same outcome is idempotent.
  assert.equal((await book.confirmApplied(opening('job-1'), DIGEST_A)).status, 'confirmed')
})

test('confirmed opening cannot be reserved again; released opening can', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)
  await book.confirmApplied(opening('job-1'), DIGEST_A)
  const dupe = await book.reserveSlot(opening('job-1'), DIGEST_B, DAY2, 5)
  assert.deepEqual({status: dupe.status, code: dupe.code}, {status: 'denied', code: 'opening-already-confirmed'})

  const book2 = makeBook()
  await book2.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)
  await book2.confirmUnused(opening('job-1'), DIGEST_A)
  const retry = await book2.reserveSlot(opening('job-1'), DIGEST_B, DAY1, 5)
  assert.equal(retry.status, 'reserved')
})

test('local day uses configured timezone with injected clock', async () => {
  // 04:30 UTC on Mar 2 is still Mar 1 evening in New York (EST, UTC-5).
  assert.equal(localDayFor(new Date('2026-03-02T04:30:00.000Z'), 'America/New_York'), '2026-03-01')
  assert.equal(localDayFor(new Date('2026-03-02T04:30:00.000Z'), 'UTC'), '2026-03-02')

  const clock = fakeClock('2026-03-02T04:30:00.000Z')
  const book = makeBook({clock})
  const r = await book.reserveSlotToday(opening('job-1'), DIGEST_A, 5)
  assert.equal(r.status, 'reserved')
  assert.equal(r.reservation['local-day'], '2026-03-01')
  assert.equal(r.reservation['created-at'], '2026-03-02T04:30:00.000Z')
})

test('unresolved opening locks persist across day boundaries; daily budget resets', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 1)
  await book.markUncertain(opening('job-1'), DIGEST_A)
  // Next day: same opening (new digest) is still locked...
  const locked = await book.reserveSlot(opening('job-1'), DIGEST_B, DAY2, 5)
  assert.deepEqual({status: locked.status, code: locked.code}, {status: 'denied', code: 'opening-locked'})
  // ...as is a next-day replay of the same digest (reconciliation first).
  const sameDigestNextDay = await book.reserveSlot(opening('job-1'), DIGEST_A, DAY2, 5)
  assert.equal(sameDigestNextDay.status, 'denied')
  assert.equal(sameDigestNextDay.code, 'opening-locked')
  // But the daily budget itself resets for other openings.
  assert.equal(await book.usedOrReserved(DAY1), 1)
  assert.equal(await book.usedOrReserved(DAY2), 0)
  assert.equal((await book.reserveSlot(opening('job-2'), DIGEST_B, DAY2, 1)).status, 'reserved')
  // After reconciliation as unused, the opening lock clears.
  await book.confirmUnused(opening('job-1'), DIGEST_A)
  assert.equal((await book.reserveSlot(opening('job-1'), DIGEST_C, DAY2, 5)).status, 'reserved')
})

test('confirmed outcome charges its original day, not the next', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)
  await book.confirmApplied(opening('job-1'), DIGEST_A)
  assert.equal(await book.usedOrReserved(DAY1), 1)
  assert.equal(await book.usedOrReserved(DAY2), 0)
})

test('restart (new book, same store) preserves uncertain attempts', async () => {
  const store = createMemoryReceiptStore()
  const lock = createInProcessLock()
  const before = makeBook({store, lock})
  await before.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)
  await before.markUncertain(opening('job-1'), DIGEST_A)
  const after = makeBook({store, lock})
  const found = await after.getReservation(opening('job-1'), DIGEST_A)
  assert.equal(found.status, 'uncertain')
  assert.equal((await after.listReservations()).length, 1)
})

test('string and {id} openings normalize to the same identity', async () => {
  const book = makeBook()
  await book.reserveSlot('job-1', DIGEST_A, DAY1, 5)
  const replay = await book.reserveSlot({id: 'job-1'}, DIGEST_A, DAY1, 5)
  assert.equal(replay.status, 'reserved')
  assert.equal(replay.replay, true)
})

test('invalid inputs fail closed with stable codes and write nothing', async () => {
  const cases = [
    ['bad digest', (b) => b.reserveSlot(opening('j'), 'not-a-digest', DAY1, 5), 'invalid-digest'],
    ['uppercase digest', (b) => b.reserveSlot(opening('j'), 'A'.repeat(64), DAY1, 5), 'invalid-digest'],
    ['nonexistent day', (b) => b.reserveSlot(opening('j'), DIGEST_A, '2026-02-30', 5), 'invalid-local-day'],
    ['malformed day', (b) => b.reserveSlot(opening('j'), DIGEST_A, '03/01/2026', 5), 'invalid-local-day'],
    ['negative limit', (b) => b.reserveSlot(opening('j'), DIGEST_A, DAY1, -1), 'invalid-limit'],
    ['fractional limit', (b) => b.reserveSlot(opening('j'), DIGEST_A, DAY1, 1.5), 'invalid-limit'],
    ['NaN limit', (b) => b.reserveSlot(opening('j'), DIGEST_A, DAY1, NaN), 'invalid-limit'],
    ['empty opening', (b) => b.reserveSlot('', DIGEST_A, DAY1, 5), 'invalid-opening'],
    ['opening with control char', (b) => b.reserveSlot('a\nb', DIGEST_A, DAY1, 5), 'invalid-opening'],
    ['opening missing board', (b) => b.reserveSlot({provider: 'g', 'posting-id': '1'}, DIGEST_A, DAY1, 5), 'invalid-opening'],
    ['null opening', (b) => b.reserveSlot(null, DIGEST_A, DAY1, 5), 'invalid-opening'],
  ]
  for (const [name, run, code] of cases) {
    const store = createMemoryReceiptStore()
    const book = makeBook({store})
    await assert.rejects(run(book), (err) => err.code === code, name)
    assert.deepEqual(await store.load(), {version: 1, reservations: []}, `${name}: nothing written`)
  }
})

test('corrupt store state fails closed instead of granting a slot', async () => {
  const store = {load: async () => ({version: 99, reservations: []}), save: async () => {}}
  const book = makeBook({store})
  await assert.rejects(
    book.reserveSlot(opening('j'), DIGEST_A, DAY1, 5),
    (err) => err.code === 'invalid-store-state',
  )
})

test('transitions on unknown reservations throw reservation-not-found', async () => {
  const book = makeBook()
  await assert.rejects(book.markUncertain(opening('nope'), DIGEST_A), (err) => err.code === 'reservation-not-found')
  await assert.rejects(book.confirmApplied(opening('nope'), DIGEST_A), (err) => err.code === 'reservation-not-found')
  await assert.rejects(book.confirmUnused(opening('nope'), DIGEST_A), (err) => err.code === 'reservation-not-found')
})

test('invalid timezone and invalid clock are rejected at the boundary', async () => {
  assert.throws(() => localDayFor(new Date(), 'Not/AZone'), (err) => err.code === 'invalid-time-zone')
  assert.throws(() => createReceiptBook({store: createMemoryReceiptStore(), timeZone: 'Not/AZone'}), (err) => err.code === 'invalid-time-zone')
  const badClockBook = createReceiptBook({store: createMemoryReceiptStore(), now: () => 'garbage'})
  await assert.rejects(
    badClockBook.reserveSlot(opening('j'), DIGEST_A, DAY1, 5),
    (err) => err.code === 'invalid-clock',
  )
})

test('missing store dependency is rejected at construction', () => {
  assert.throws(() => createReceiptBook({}), (err) => err.code === 'invalid-dependencies')
  assert.throws(() => createReceiptBook(), (err) => err.code === 'invalid-dependencies')
})

test('confirmed same-digest replay on a later day is already-confirmed', async () => {
  const book = makeBook()
  await book.reserveSlot(opening('job-1'), DIGEST_A, DAY1, 5)
  await book.confirmApplied(opening('job-1'), DIGEST_A)
  const nextDay = await book.reserveSlot(opening('job-1'), DIGEST_A, DAY2, 5)
  assert.deepEqual({status: nextDay.status, code: nextDay.code}, {status: 'denied', code: 'opening-already-confirmed'})
})

test('duplicate opening+digest records in store fail closed', async () => {
  const rec = {'opening-key': 'id:job-1', digest: DIGEST_A, 'local-day': DAY1, status: 'reserved', 'created-at': '2026-03-01T00:00:00.000Z', 'updated-at': '2026-03-01T00:00:00.000Z'}
  const store = {load: async () => ({version: 1, reservations: [rec, {...rec}]}), save: async () => {}}
  const book = makeBook({store})
  await assert.rejects(book.reserveSlot(opening('job-2'), DIGEST_B, DAY1, 5), (err) => err.code === 'invalid-store-state')
})
