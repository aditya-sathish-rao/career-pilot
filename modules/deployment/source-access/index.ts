import {mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, openSync, closeSync, writeSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

// querySource: optional Exa transport behind a shared persistent meter.
// Paid queries stay out of the desktop critical path: callers treat every
// non-'ok' result as keep-native-results. Operational failures return a
// typed result; only non-record arguments (programmer error) throw.
// A reservation is persisted under an exclusive on-disk lock BEFORE
// transport, so parallel callers in-process and across processes cannot
// exceed the daily allowance. Every dispatch consumes allowance,
// including failures and retries. Cache hits consume nothing.

export type SourceHit = {url: string, title: string, verified: boolean, 'observed-at': string}
export type SourcePacket = {query: string, type: 'lite', numResults: number, includeDomains?: string[], userLocation?: string}
export type SourceTransport = (packet: SourcePacket, signal: AbortSignal) => Promise<unknown>

export type SourceQuery = {
  query: string
  domains?: string[]
  location?: string
  board?: string
}

export type QuerySourceOptions = {
  root: string
  enabled?: boolean
  transport?: SourceTransport | null
  clock?: () => Date
  limit?: number
  cacheTtlMs?: number
  timeoutMs?: number
  approvedQueries: string[]
  coveredBoards?: string[]
}

export type QuerySourceResult =
  | {status: 'ok', results: SourceHit[], cached: boolean, reserved: boolean}
  | {status: 'skipped-covered', results: [], cached: false, reserved: false}
  | {status: 'unavailable', results: [], cached: false, reserved: false, code: 'disabled' | 'missing-transport' | 'invalid-query' | 'quota-exhausted' | 'in-flight'}
  | {status: 'error', results: [], cached: false, reserved: boolean, code: 'transport-error' | 'invalid-result' | 'timeout' | 'store-unavailable' | 'invalid-clock' | 'invalid-options'}

type Reservation = {key: string, at: number, state: 'pending' | 'completed' | 'failed'}
type CacheEntry = {at: number, rows: {url: string, title: string, verified: boolean}[]}
type Ledger = {version: 1, day: string, calls: number, reservations: Reservation[], cache: Record<string, CacheEntry>}

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 10
const DEFAULT_CACHE_TTL_MS = 12 * 3600000
const DEFAULT_TIMEOUT_MS = 5000
const STORE = 'source-access.json'
const LOCK = '.source-access.lock'
const RECLAIM = LOCK + '.reclaim'
const LOCK_STALE_MS = 5000
const LOCK_WAIT_MS = 10000
const QUERY_RE = /^[a-z0-9][a-z0-9 _.+#-]{0,95}$/

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)
const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function codedError(code: string): Error {
  const error = new Error(code) as Error & {code: string}
  error.code = code
  return error
}

function publicHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false
  const u = new URL(value)
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) && !/\.(local|internal|localhost|lan)$/.test(u.hostname)
}

function parseRows(raw: unknown): {url: string, title: string, verified: boolean}[] | null {
  if (!Array.isArray(raw) || raw.length > 5) return null
  const rows: {url: string, title: string, verified: boolean}[] = []
  for (const row of raw) {
    if (!isRecord(row) || !publicHttpsUrl(row.url) || typeof row.title !== 'string' || !row.title.trim()) return null
    rows.push({url: row.url, title: row.title.trim().slice(0, 400), verified: row.verified === true})
  }
  return rows
}

function emptyLedger(day: string): Ledger {
  return {version: 1, day, calls: 0, reservations: [], cache: {}}
}

function validLedger(value: unknown): value is Ledger {
  if (!isRecord(value) || value.version !== 1) return false
  if (typeof value.day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value.day)) return false
  if (!Number.isSafeInteger(value.calls) || (value.calls as number) < 0) return false
  if (!Array.isArray(value.reservations) || !isRecord(value.cache)) return false
  for (const r of value.reservations) {
    if (!isRecord(r) || typeof r.key !== 'string' || typeof r.at !== 'number' || !Number.isFinite(r.at) ||
        !['pending', 'completed', 'failed'].includes(r.state as string)) return false
  }
  for (const entry of Object.values(value.cache)) {
    if (!isRecord(entry) || typeof entry.at !== 'number' || !Array.isArray(entry.rows)) return false
    if (parseRows(entry.rows) === null) return false
  }
  return true
}

function readLedger(root: string, day: string): Ledger {
  let text: string
  try {
    text = readFileSync(join(root, STORE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyLedger(day)
    throw codedError('store-unavailable')
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw codedError('store-unavailable') }
  if (!validLedger(parsed)) throw codedError('store-unavailable')
  if (parsed.day > day) throw codedError('store-unavailable')
  return parsed
}

// Completion reads without the day guard: a dispatch that crosses UTC
// midnight must still settle against the ledger as it now stands.
function readLedgerAnyDay(root: string): Ledger {
  return readLedger(root, '9999-12-31')
}

function saveLedger(root: string, ledger: Ledger): void {
  const path = join(root, STORE)
  const temp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, JSON.stringify(ledger), {mode: 0o600, flag: 'wx'})
  renameSync(temp, path)
}

type LockInfo = {token: string, pid: number}

function readLockInfo(lockPath: string): LockInfo | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (!isRecord(parsed) || typeof parsed.token !== 'string') return null
    return {token: parsed.token, pid: typeof parsed.pid === 'number' ? parsed.pid : 0}
  } catch {
    return null
  }
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function mainLockIsStale(lockPath: string): boolean {
  const info = readLockInfo(lockPath)
  if (info && processAlive(info.pid)) return false
  try {
    return Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS
  } catch {
    return false
  }
}

function gateEntryIsStale(gatePath: string, entry: string): boolean {
  const entryPath = join(gatePath, entry)
  let alive = false
  try {
    const parsed: unknown = JSON.parse(readFileSync(entryPath, 'utf8'))
    if (isRecord(parsed) && typeof parsed.pid === 'number' && processAlive(parsed.pid)) alive = true
  } catch { /* unreadable entry is judged by age */ }
  if (alive) return false
  try {
    return Date.now() - statSync(entryPath).mtimeMs > LOCK_STALE_MS
  } catch {
    return false
  }
}

function clearStaleGate(gatePath: string): void {
  let entries: string[]
  try {
    entries = readdirSync(gatePath)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!gateEntryIsStale(gatePath, entry)) continue
    try { unlinkSync(join(gatePath, entry)) } catch { /* replaced concurrently */ }
  }
}

function acquireReclaimGate(root: string, gatePath: string): string | null {
  const token = randomUUID()
  const staging = join(root, RECLAIM + '.' + token + '.new')
  try {
    mkdirSync(staging, {mode: 0o700})
    writeFileSync(join(staging, token), JSON.stringify({token, pid: process.pid} satisfies LockInfo),
      {mode: 0o600, flag: 'wx'})
    renameSync(staging, gatePath)
    return token
  } catch {
    try { unlinkSync(join(staging, token)) } catch { /* ignore */ }
    try { rmdirSync(staging) } catch { /* ignore */ }
    return null
  }
}

function releaseReclaimGate(gatePath: string, token: string): void {
  try { unlinkSync(join(gatePath, token)) } catch { /* ignore */ }
  try { rmdirSync(gatePath) } catch { /* ignore */ }
}

function reclaimStaleLock(root: string, lockPath: string): void {
  const gatePath = join(root, RECLAIM)
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = acquireReclaimGate(root, gatePath)
    if (token === null) {
      clearStaleGate(gatePath)
      continue
    }
    try {
      if (mainLockIsStale(lockPath)) {
        try { unlinkSync(lockPath) } catch { /* ignore */ }
      }
    } finally {
      releaseReclaimGate(gatePath, token)
    }
    return
  }
}

async function withLock<T>(root: string, fn: () => T): Promise<T> {
  mkdirSync(root, {recursive: true, mode: 0o700})
  const lockPath = join(root, LOCK)
  const deadline = Date.now() + LOCK_WAIT_MS
  const token = randomUUID()
  const payload = JSON.stringify({token, pid: process.pid} satisfies LockInfo)
  let fd: number | undefined
  for (;;) {
    try {
      fd = openSync(lockPath, 'wx', 0o600)
      writeSync(fd, payload)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw codedError('store-unavailable')
      try {
        if (mainLockIsStale(lockPath)) reclaimStaleLock(root, lockPath)
      } catch { /* lock released concurrently */ }
      if (Date.now() > deadline) throw codedError('store-unavailable')
      await sleep(10)
    }
  }
  try {
    return fn()
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch { /* ignore */ } }
    try {
      if (readLockInfo(lockPath)?.token === token) unlinkSync(lockPath)
    } catch { /* ignore */ }
  }
}

function unavailable(code: 'disabled' | 'missing-transport' | 'invalid-query' | 'quota-exhausted' | 'in-flight'): QuerySourceResult {
  return {status: 'unavailable', results: [], cached: false, reserved: false, code}
}

function failure(code: 'transport-error' | 'invalid-result' | 'timeout' | 'store-unavailable' | 'invalid-clock' | 'invalid-options', reserved: boolean): QuerySourceResult {
  return {status: 'error', results: [], cached: false, reserved, code}
}

function sanitize(request: SourceQuery, approvedQueries: string[]): SourcePacket | null {
  if (typeof request.query !== 'string') return null
  const query = normalize(request.query)
  if (!QUERY_RE.test(query)) return null
  if (!approvedQueries.map(normalize).includes(query)) return null
  const packet: SourcePacket = {query, type: 'lite', numResults: 5}
  if (request.domains !== undefined) {
    if (!Array.isArray(request.domains) || request.domains.some(d => typeof d !== 'string')) return null
    const domains = [...new Set(request.domains.map(d => d.trim().toLowerCase()))].sort()
    for (const domain of domains) {
      if (!publicHttpsUrl('https://' + domain) || new URL('https://' + domain).hostname !== domain) return null
    }
    if (domains.length) packet.includeDomains = domains
  }
  if (request.location !== undefined) {
    if (typeof request.location !== 'string' || !/^[A-Za-z]{2}$/.test(request.location)) return null
    packet.userLocation = request.location.toUpperCase()
  }
  if (request.board !== undefined && typeof request.board !== 'string') return null
  return packet
}

function isStalePending(reservation: Reservation, nowMs: number, timeoutMs: number): boolean {
  return reservation.state === 'pending' && reservation.at + timeoutMs + LOCK_STALE_MS < nowMs
}

export async function querySource(request: SourceQuery, options: QuerySourceOptions): Promise<QuerySourceResult> {
  if (!isRecord(request) || !isRecord(options)) throw codedError('invalid-options')
  if (options.enabled !== undefined && typeof options.enabled !== 'boolean') return failure('invalid-options', false)
  if (options.enabled === false) return unavailable('disabled')
  if (typeof options.transport !== 'function') return unavailable('missing-transport')
  const transport = options.transport
  const clock = options.clock ?? (() => new Date())
  if (typeof clock !== 'function') return failure('invalid-clock', false)
  let now: Date
  try { now = clock() } catch { return failure('invalid-clock', false) }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return failure('invalid-clock', false)
  const limit = options.limit ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1) return failure('invalid-options', false)
  const allowance = Math.min(limit, MAX_LIMIT)
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  if (!Number.isFinite(cacheTtlMs) || cacheTtlMs <= 0) return failure('invalid-options', false)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return failure('invalid-options', false)
  if (typeof options.root !== 'string' || !options.root.trim()) return failure('invalid-options', false)
  if (options.coveredBoards !== undefined &&
      (!Array.isArray(options.coveredBoards) || options.coveredBoards.some(b => typeof b !== 'string'))) {
    return failure('invalid-options', false)
  }
  const approvedQueries = options.approvedQueries
  if (!Array.isArray(approvedQueries) || approvedQueries.length === 0 ||
      approvedQueries.some(q => typeof q !== 'string')) {
    return failure('invalid-options', false)
  }
  const root = options.root
  const packet = sanitize(request, approvedQueries)
  if (packet === null) return unavailable('invalid-query')
  if (request.board && options.coveredBoards !== undefined && options.coveredBoards.includes(request.board)) {
    return {status: 'skipped-covered', results: [], cached: false, reserved: false}
  }
  const nowMs = +now
  const day = now.toISOString().slice(0, 10)
  const key = JSON.stringify(packet)
  // Critical section: cache check, quota check, reservation - all durable
  // before any transport dispatch, serialized across processes by the lock.
  let decision: QuerySourceResult | 'dispatch'
  try {
    decision = await withLock(root, (): QuerySourceResult | 'dispatch' => {
      const ledger = readLedger(root, day)
      let dirty = false
      if (day > ledger.day) {
        ledger.day = day
        ledger.calls = 0
        ledger.reservations = []
        dirty = true
      }
      for (const k of Object.keys(ledger.cache)) {
        if (nowMs - ledger.cache[k].at >= cacheTtlMs) { delete ledger.cache[k]; dirty = true }
      }
      const hitEntry = ledger.cache[key]
      if (hitEntry && nowMs >= hitEntry.at && nowMs - hitEntry.at < cacheTtlMs) {
        if (dirty) saveLedger(root, ledger)
        const rows = parseRows(hitEntry.rows) as NonNullable<ReturnType<typeof parseRows>>
        return {status: 'ok', cached: true, reserved: false,
          results: rows.map(r => ({...r, 'observed-at': new Date(hitEntry.at).toISOString()}))}
      }
      const existing = ledger.reservations.find(r => r.key === key)
      if (existing && existing.state === 'pending' && !isStalePending(existing, nowMs, timeoutMs)) {
        if (dirty) saveLedger(root, ledger)
        return unavailable('in-flight')
      }
      if (ledger.calls >= allowance) {
        if (dirty) saveLedger(root, ledger)
        return unavailable('quota-exhausted')
      }
      if (existing) {
        existing.at = nowMs
        existing.state = 'pending'
      } else {
        ledger.reservations.push({key, at: nowMs, state: 'pending'})
      }
      ledger.calls += 1
      saveLedger(root, ledger)
      return 'dispatch'
    })
  } catch {
    return failure('store-unavailable', false)
  }
  if (decision !== 'dispatch') return decision
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let rows: {url: string, title: string, verified: boolean}[] | null = null
  let timedOut = false
  let code: 'transport-error' | 'invalid-result' | 'timeout' = 'transport-error'
  try {
    const pending = Promise.resolve(transport(packet, controller.signal))
    void pending.catch(() => {}) // a late rejection after a timeout stays handled
    const raw = await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          const error = new Error('timeout') as Error & {name: string}
          error.name = 'TimeoutError'
          reject(error)
        }, timeoutMs)
      }),
    ])
    rows = parseRows(raw)
    if (rows === null) code = 'invalid-result'
  } catch (error) {
    code = timedOut || (error instanceof Error && error.name === 'TimeoutError') ? 'timeout' : 'transport-error'
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  const succeeded = rows !== null
  try {
    await withLock(root, () => {
      const ledger = readLedgerAnyDay(root)
      const reservation = ledger.reservations.find(r => r.key === key)
      // Day may have rolled over during dispatch; only settle today's entry.
      if (ledger.day === day && reservation) {
        reservation.state = succeeded ? 'completed' : 'failed'
        if (succeeded) ledger.cache[key] = {at: nowMs, rows: rows as NonNullable<typeof rows>}
        saveLedger(root, ledger)
      } else if (succeeded) {
        ledger.cache[key] = {at: nowMs, rows: rows as NonNullable<typeof rows>}
        saveLedger(root, ledger)
      }
      return undefined
    })
  } catch {
    return failure('store-unavailable', true)
  }
  if (!succeeded) return failure(code, true)
  const okRows = rows as NonNullable<typeof rows>
  return {status: 'ok', cached: false, reserved: true,
    results: okRows.map(r => ({...r, 'observed-at': now.toISOString()}))}
}
