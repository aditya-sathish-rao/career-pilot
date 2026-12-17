// W6-R: reserveSlot serializes local-day reservations and tracks
// uncertain attempts (modules/forms/receipts).
//
// slot = reserveSlot(opening, digest, localDay, min(configuredLimit, 15))
//
// Rules (docs/waves/architecture.md, Wave 6):
// - Charge confirmed outcomes and outstanding reservations against the
//   daily budget; a released (confirmed unused) slot frees its charge.
// - Release only a confirmed unused slot.
// - Preserve unresolved opening locks across day boundaries: a
//   reserved/uncertain opening blocks new attempts (any digest, any
//   later day) until it is reconciled confirmed or confirmed unused.
// - Enforce uniqueness under the same lock as the cap check: the whole
//   load -> check -> save sequence runs inside one injected lock, so two
//   workers contesting the final slot yield exactly one reservation.
//
// Only code authorizes state transitions; opening/digest inputs are
// untrusted data validated at this boundary. Store and clock are
// injected; there is no filesystem or network access here.
//
// Principles applied: separate-before-serializing-shared-state (the
// shared daily budget is a real invariant, so access is serialized
// structurally under one lock; per-opening records stay separate),
// make-operations-idempotent (replay reserve/confirm converge to the
// same record), model-the-domain (reservation status is a small state
// machine, not scattered booleans), boundary-discipline (all
// validation at entry; locked core trusts parsed types).

export const MAX_DAILY_LIMIT = 15
export const RECEIPTS_SCHEMA_VERSION = 1

export type ReservationStatus = 'reserved' | 'uncertain' | 'confirmed' | 'released'

export type Opening =
  | string
  | {id: string}
  | {provider: string, 'employer-board': string, 'posting-id': string}

export type Reservation = {
  'opening-key': string
  digest: string
  'local-day': string
  status: ReservationStatus
  'created-at': string
  'updated-at': string
}

export type ReceiptState = {
  version: typeof RECEIPTS_SCHEMA_VERSION
  reservations: Reservation[]
}

export type ReceiptStore = {
  load: () => Promise<ReceiptState>
  save: (state: ReceiptState) => Promise<void>
}

export type ReceiptLock = {
  runExclusive: <T>(fn: () => Promise<T>) => Promise<T>
}

export type ReceiptDeps = {
  store: ReceiptStore
  lock?: ReceiptLock
  now?: () => Date | number | string
  timeZone?: string
}

export type ReserveResult =
  | {status: 'reserved', reservation: Reservation, replay: boolean}
  | {status: 'denied', code: string, reason: string}

export type ReceiptBook = {
  reserveSlot: (opening: Opening, digest: string, localDay: string, configuredLimit: number) => Promise<ReserveResult>
  reserveSlotToday: (opening: Opening, digest: string, configuredLimit: number) => Promise<ReserveResult>
  markUncertain: (opening: Opening, digest: string) => Promise<Reservation>
  confirmApplied: (opening: Opening, digest: string) => Promise<Reservation>
  confirmUnused: (opening: Opening, digest: string) => Promise<Reservation>
  releaseSlot: (opening: Opening, digest: string, confirmation?: {'confirmed-unused'?: boolean}) => Promise<Reservation>
  getReservation: (opening: Opening, digest: string) => Promise<Reservation | null>
  listReservations: () => Promise<Reservation[]>
  usedOrReserved: (localDay: string) => Promise<number>
}

export class ReceiptError extends Error {
  code: string
  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'ReceiptError'
    this.code = code
  }
}

function fail(code: string, detail?: string): never {
  throw new ReceiptError(code, detail)
}

// Stable codes: invalid-dependencies, invalid-opening, invalid-digest,
// invalid-local-day, invalid-limit, invalid-time-zone, invalid-clock,
// invalid-store-state, confirmation-required, invalid-transition,
// reservation-not-found. Denial codes returned (not thrown):
// daily-limit-reached, opening-locked, opening-already-confirmed.

const DIGEST_RE = /^[0-9a-f]{64}$/
const LOCAL_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MAX_ID_LEN = 512
const CHARGED: ReadonlySet<string> = new Set(['reserved', 'uncertain', 'confirmed'])
const ALL_STATUSES: ReadonlySet<string> = new Set(['reserved', 'uncertain', 'confirmed', 'released'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LEN && !hasControl(value)
}

export function openingKey(opening: Opening): string {
  if (typeof opening === 'string') {
    if (!validId(opening)) fail('invalid-opening', 'opening id')
    return `id:${opening}`
  }
  if (isRecord(opening)) {
    const provider = opening['provider']
    const board = opening['employer-board']
    const posting = opening['posting-id']
    if (validId(provider) && validId(board) && validId(posting)) {
      return JSON.stringify([provider, board, posting])
    }
    const id = opening['id']
    if (validId(id)) return `id:${id}`
  }
  return fail('invalid-opening', 'expected id string or provider/employer-board/posting-id')
}

function parseDigest(value: unknown): string {
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) fail('invalid-digest', 'expected 64 lowercase hex characters')
  return value
}

function parseLocalDay(value: unknown): string {
  if (typeof value !== 'string') fail('invalid-local-day', 'expected YYYY-MM-DD string')
  const match = LOCAL_DAY_RE.exec(value)
  if (!match) fail('invalid-local-day', value)
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    fail('invalid-local-day', value)
  }
  return value
}

export function effectiveDailyLimit(configuredLimit: number): number {
  if (typeof configuredLimit !== 'number' || !Number.isSafeInteger(configuredLimit) || configuredLimit < 0) {
    fail('invalid-limit', 'expected a non-negative safe integer')
  }
  return Math.min(configuredLimit, MAX_DAILY_LIMIT)
}

function parseTimeZone(value: string | undefined): string {
  const timeZone = value ?? 'UTC'
  if (typeof timeZone !== 'string' || timeZone.length === 0) fail('invalid-time-zone', 'expected IANA time zone name')
  try {
    new Intl.DateTimeFormat('en-US', {timeZone}).format(new Date(0))
  } catch {
    fail('invalid-time-zone', timeZone)
  }
  return timeZone
}

export function localDayFor(instant: Date | number | string, timeZone: string): string {
  const zone = parseTimeZone(timeZone)
  const date = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(date.getTime())) fail('invalid-clock', 'instant is not a valid date')
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(date)
  const get = (type: string): string => {
    const part = parts.find((p) => p.type === type)
    if (!part) fail('invalid-clock', `missing ${type} part for ${zone}`)
    return part.value
  }
  return `${get('year')}-${get('month')}-${get('day')}`
}

function parseClockNow(value: Date | number | string): Date {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) fail('invalid-clock', 'now() did not return a valid date')
  return date
}

function parseState(raw: unknown): ReceiptState {
  if (!isRecord(raw) || raw['version'] !== RECEIPTS_SCHEMA_VERSION || !Array.isArray(raw['reservations'])) {
    fail('invalid-store-state', 'expected {version: 1, reservations: [...]}')
  }
  const reservations: Reservation[] = []
  for (const entry of raw['reservations'] as unknown[]) {
    if (!isRecord(entry)) fail('invalid-store-state', 'reservation must be an object')
    const key = entry['opening-key']
    const digest = entry['digest']
    const localDay = entry['local-day']
    const status = entry['status']
    const createdAt = entry['created-at']
    const updatedAt = entry['updated-at']
    if (typeof key !== 'string' || key.length === 0 || key.length > 4096 || hasControl(key)) fail('invalid-store-state', 'bad opening-key')
    if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) fail('invalid-store-state', 'bad digest')
    if (typeof localDay !== 'string') fail('invalid-store-state', 'bad local-day')
    try { parseLocalDay(localDay) } catch { fail('invalid-store-state', 'bad local-day') }
    if (typeof status !== 'string' || !ALL_STATUSES.has(status)) fail('invalid-store-state', 'bad status')
    if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') fail('invalid-store-state', 'bad timestamps')
    reservations.push({'opening-key': key, digest, 'local-day': localDay as string, status: status as ReservationStatus, 'created-at': createdAt, 'updated-at': updatedAt})
  }
  const seen = new Set(reservations.map((r) => `${r['opening-key']} ${r.digest}`))
  if (seen.size !== reservations.length) fail('invalid-store-state', 'duplicate opening+digest reservation')
  return {version: RECEIPTS_SCHEMA_VERSION, reservations}
}

export function createInProcessLock(): ReceiptLock {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    runExclusive<T>(fn: () => Promise<T>): Promise<T> {
      const run = tail.then(fn, fn)
      tail = run.then(() => undefined, () => undefined)
      return run
    },
  }
}

export function createMemoryReceiptStore(initial?: ReceiptState): ReceiptStore {
  let state: ReceiptState = initial ? parseState(structuredClone(initial)) : {version: RECEIPTS_SCHEMA_VERSION, reservations: []}
  return {
    load: async () => parseState(structuredClone(state)),
    save: async (next: ReceiptState) => { state = parseState(structuredClone(next)) },
  }
}

function countCharged(state: ReceiptState, localDay: string): number {
  return state.reservations.filter((r) => r['local-day'] === localDay && CHARGED.has(r.status)).length
}

function findReservation(state: ReceiptState, key: string, digest: string): Reservation | undefined {
  return state.reservations.find((r) => r['opening-key'] === key && r.digest === digest)
}

export function createReceiptBook(deps: ReceiptDeps): ReceiptBook {
  if (!isRecord(deps) || !isRecord(deps.store) || typeof deps.store.load !== 'function' || typeof deps.store.save !== 'function') {
    fail('invalid-dependencies', 'expected {store: {load, save}, lock?, now?, timeZone?}')
  }
  if (deps.lock !== undefined && (!isRecord(deps.lock) || typeof deps.lock.runExclusive !== 'function')) {
    fail('invalid-dependencies', 'lock.runExclusive must be a function')
  }
  if (deps.now !== undefined && typeof deps.now !== 'function') fail('invalid-dependencies', 'now must be a function')
  const store = deps.store
  const lock: ReceiptLock = deps.lock ?? createInProcessLock()
  const timeZone = parseTimeZone(deps.timeZone)
  const now = (): Date => parseClockNow(deps.now ? deps.now() : new Date())
  const stamp = (): string => now().toISOString()

  async function reserveSlot(opening: Opening, digestRaw: string, localDayRaw: string, configuredLimit: number): Promise<ReserveResult> {
    const key = openingKey(opening)
    const digest = parseDigest(digestRaw)
    const localDay = parseLocalDay(localDayRaw)
    const limit = effectiveDailyLimit(configuredLimit)
    return lock.runExclusive(async () => {
      const state = parseState(await store.load())
      const existing = findReservation(state, key, digest)
      if (existing && existing.status !== 'released' && existing['local-day'] === localDay) {
        return {status: 'reserved' as const, reservation: {...existing}, replay: true}
      }
      if (existing && existing.status === 'confirmed') {
        return {status: 'denied' as const, code: 'opening-already-confirmed', reason: 'opening already has a confirmed application'}
      }
      if (existing && existing.status !== 'released') {
        // Same opening+digest unresolved on an earlier day: the lock
        // persists across the boundary until reconciled.
        return {status: 'denied' as const, code: 'opening-locked', reason: 'unresolved reservation from an earlier local day must be reconciled first'}
      }
      const sameOpening = state.reservations.filter((r) => r['opening-key'] === key && !(existing && r === existing))
      if (sameOpening.some((r) => r.status === 'confirmed')) {
        return {status: 'denied' as const, code: 'opening-already-confirmed', reason: 'opening already has a confirmed application'}
      }
      if (sameOpening.some((r) => r.status === 'reserved' || r.status === 'uncertain')) {
        return {status: 'denied' as const, code: 'opening-locked', reason: 'opening has an unresolved reservation'}
      }
      if (countCharged(state, localDay) >= limit) {
        return {status: 'denied' as const, code: 'daily-limit-reached', reason: `daily limit ${limit} reached for ${localDay}`}
      }
      const at = stamp()
      let reservation: Reservation
      if (existing && existing.status === 'released') {
        // Confirmed-unused record reused for a fresh attempt: one record
        // per opening+digest, charged only while not released.
        existing.status = 'reserved'
        existing['local-day'] = localDay
        existing['updated-at'] = at
        reservation = existing
      } else {
        reservation = {'opening-key': key, digest, 'local-day': localDay, status: 'reserved', 'created-at': at, 'updated-at': at}
        state.reservations.push(reservation)
      }
      await store.save(state)
      return {status: 'reserved' as const, reservation: {...reservation}, replay: false}
    })
  }

  async function transition(opening: Opening, digestRaw: string, target: ReservationStatus | 'uncertain'): Promise<Reservation> {
    const key = openingKey(opening)
    const digest = parseDigest(digestRaw)
    return lock.runExclusive(async () => {
      const state = parseState(await store.load())
      const reservation = findReservation(state, key, digest)
      if (!reservation) fail('reservation-not-found', 'no reservation for opening+digest')
      if (reservation.status === target) return {...reservation}
      if (target === 'uncertain') {
        if (reservation.status !== 'reserved') fail('invalid-transition', `cannot mark ${reservation.status} uncertain`)
      } else if (target === 'confirmed') {
        if (reservation.status !== 'reserved' && reservation.status !== 'uncertain') fail('invalid-transition', `cannot confirm applied from ${reservation.status}`)
      } else if (target === 'released') {
        if (reservation.status !== 'reserved' && reservation.status !== 'uncertain') fail('invalid-transition', `cannot confirm unused from ${reservation.status}`)
      }
      reservation.status = target as ReservationStatus
      reservation['updated-at'] = stamp()
      await store.save(state)
      return {...reservation}
    })
  }

  const book: ReceiptBook = {
    reserveSlot,
    async reserveSlotToday(opening, digestRaw, configuredLimit) {
      const instant = now()
      return reserveSlot(opening, digestRaw, localDayFor(instant, timeZone), configuredLimit)
    },
    markUncertain: (opening, digest) => transition(opening, digest, 'uncertain'),
    confirmApplied: (opening, digest) => transition(opening, digest, 'confirmed'),
    confirmUnused: (opening, digest) => transition(opening, digest, 'released'),
    async releaseSlot(opening, digest, confirmation) {
      if (!isRecord(confirmation) && confirmation !== undefined) fail('confirmation-required', 'expected {confirmed-unused: true}')
      if (!confirmation || confirmation['confirmed-unused'] !== true) {
        fail('confirmation-required', 'release requires explicit confirmed-unused confirmation')
      }
      return transition(opening, digest, 'released')
    },
    async getReservation(opening, digestRaw) {
      const key = openingKey(opening)
      const digest = parseDigest(digestRaw)
      const state = parseState(await store.load())
      const found = findReservation(state, key, digest)
      return found ? {...found} : null
    },
    async listReservations() {
      const state = parseState(await store.load())
      return state.reservations.map((r) => ({...r}))
    },
    async usedOrReserved(localDayRaw) {
      const localDay = parseLocalDay(localDayRaw)
      const state = parseState(await store.load())
      return countCharged(state, localDay)
    },
  }
  return book
}

export async function reserveSlot(
  opening: Opening,
  digest: string,
  localDay: string,
  configuredLimit: number,
  deps: ReceiptDeps,
): Promise<ReserveResult> {
  return createReceiptBook(deps).reserveSlot(opening, digest, localDay, configuredLimit)
}
