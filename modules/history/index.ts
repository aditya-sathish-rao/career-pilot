import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Event, Ports, State } from '../../contracts/v1.ts'
import { ApplicationArtifactError, jobKey, readApplicationVersion } from './artifacts.ts'

export {
  ApplicationArtifactError,
  applicationDigest,
  applicationVersionDirectory,
  canonicalJson,
  jobKey,
  parseApplicationRecord,
  readApplicationVersion,
  sha256Hex,
  writeApplicationVersion,
} from './artifacts.ts'
export type { ApplicationRecord, ApplicationVersion } from './artifacts.ts'

export type HistoryErrorCode =
  | 'history-unconfigured'
  | 'history-corrupt'
  | 'history-locked'
  | 'history-io'
  | 'invalid-root'
  | 'invalid-options'
  | 'invalid-clock'
  | 'invalid-job-id'
  | 'invalid-event'
  | 'invalid-actor'
  | 'invalid-digest'
  | 'owner-action-forbidden'
  | 'owner-session-required'
  | 'owner-confirmation-required'
  | 'invalid-command'
  | 'reason-file-unreadable'
  | 'stale-from-state'
  | 'illegal-transition'
  | 'unchanged-version'
  | 'stale-digest'
  | 'fresh-digest-unavailable'

export class HistoryError extends Error {
  code = ''
  constructor(code: HistoryErrorCode | string) {
    super(code)
    this.name = 'HistoryError'
    this.code = code
  }
}

export type HistoryClock = () => Date | string | number

export type HistoryOptions = {
  root: string
  artifactsRoot?: string
  clock?: HistoryClock
  lockTimeoutMs?: number
  lockRetryMs?: number
}

export type OwnerDecisionOptions = {
  reason?: string
}

export type ApproveOptions = OwnerDecisionOptions & { digest: string }

export type PendingNotice = {
  digest: string
  'queued-at': string
}

export type History = Pick<Ports, 'append' | 'latest'> & {
  pendingNotices: (jobId: string) => Promise<PendingNotice[]>
  owner: {
    approve: (jobId: string, options: ApproveOptions) => Promise<Event>
    reject: (jobId: string, options?: OwnerDecisionOptions) => Promise<Event>
    requestChanges: (jobId: string, options?: OwnerDecisionOptions) => Promise<Event>
    confirmApplied: (jobId: string, options?: OwnerDecisionOptions) => Promise<Event>
    reopen: (jobId: string, options?: OwnerDecisionOptions) => Promise<Event>
  }
}

type Source = 'runner' | 'owner-cli'

type StoredEvent = Event & { source: Source }

type JobRecord = {
  'job-id': string
  'job-key': string
  events: StoredEvent[]
  'pending-notices': PendingNotice[]
  'updated-at': string | null
}

type TransitionContext = {
  current: Event | null
  event: Event
  source: Source
}

type TransitionGuard = (context: TransitionContext) => HistoryErrorCode | null

type TransitionRule = {
  actor: 'runner' | 'owner' | 'any'
  guard: TransitionGuard
}

const STATES: readonly State[] = [
  'found',
  'selected',
  'drafted',
  'pending-owner',
  'reviewed',
  'approved',
  'rejected',
  'held',
  'skipped',
  'applied',
]

const STATE_SET = new Set<string>(STATES)
const DIGEST_RE = /^[0-9a-f]{64}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const EVENT_KEYS = ['job-id', 'digest', 'from', 'to', 'actor', 'at', 'reason']
const EVENT_KEYS_WITH_SOURCE = [...EVENT_KEYS, 'source']
const RECORD_KEYS = ['version', 'job-key', 'job-id', 'events', 'pending-notices', 'updated-at']
const NOTICE_KEYS = ['digest', 'queued-at']

const always: TransitionGuard = () => null

const requireNullDigest: TransitionGuard = ({ event }) => (
  event.digest === null ? null : 'invalid-digest'
)

const requireDigest: TransitionGuard = ({ event }) => (
  event.digest === null ? 'invalid-digest' : null
)

const sameDigest: TransitionGuard = ({ current, event }) => {
  if (event.digest === null) return 'invalid-digest'
  return event.digest === (current ? current.digest : null) ? null : 'stale-digest'
}

const changedDigest: TransitionGuard = ({ current, event }) => {
  if (event.digest === null) return 'invalid-digest'
  return event.digest === (current ? current.digest : null) ? 'unchanged-version' : null
}

const invalidatedReviewDigest: TransitionGuard = ({ current, event, source }) => {
  const currentDigest = current ? current.digest : null
  if (event.digest === null) return 'invalid-digest'
  if (source === 'owner-cli') {
    return event.digest === currentDigest ? null : 'stale-digest'
  }
  return event.digest === currentDigest ? 'unchanged-version' : null
}

const TRANSITIONS: Record<string, TransitionRule> = {
  'absent>found': { actor: 'runner', guard: requireNullDigest },
  'found>selected': { actor: 'runner', guard: requireNullDigest },
  'found>skipped': { actor: 'runner', guard: requireNullDigest },
  'found>held': { actor: 'runner', guard: requireNullDigest },
  'selected>drafted': { actor: 'runner', guard: requireDigest },
  'selected>held': { actor: 'runner', guard: always },
  'drafted>pending-owner': { actor: 'runner', guard: sameDigest },
  'drafted>reviewed': { actor: 'runner', guard: sameDigest },
  'drafted>held': { actor: 'runner', guard: always },
  'drafted>selected': { actor: 'runner', guard: always },
  'pending-owner>approved': { actor: 'owner', guard: sameDigest },
  'pending-owner>rejected': { actor: 'owner', guard: sameDigest },
  'pending-owner>selected': { actor: 'any', guard: invalidatedReviewDigest },
  'pending-owner>held': { actor: 'runner', guard: changedDigest },
  'reviewed>approved': { actor: 'owner', guard: sameDigest },
  'reviewed>rejected': { actor: 'owner', guard: sameDigest },
  'reviewed>selected': { actor: 'any', guard: invalidatedReviewDigest },
  'reviewed>held': { actor: 'runner', guard: changedDigest },
  'approved>applied': { actor: 'owner', guard: sameDigest },
  'approved>held': { actor: 'runner', guard: changedDigest },
  'held>found': { actor: 'any', guard: requireNullDigest },
  'skipped>found': { actor: 'any', guard: requireNullDigest },
  'rejected>found': { actor: 'owner', guard: requireNullDigest },
}

const hasExactKeys = (value: Record<string, unknown>, expected: string[]): boolean => {
  const keys = Object.keys(value)
  if (keys.length !== expected.length) return false
  return expected.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

const parseJobId = (input: unknown): string => {
  if (typeof input !== 'string' || input.length === 0 || input.length > 512) {
    throw new HistoryError('invalid-job-id')
  }
  if (CONTROL_RE.test(input)) throw new HistoryError('invalid-job-id')
  return input
}

const parseState = (input: unknown): State => {
  if (typeof input !== 'string' || !STATE_SET.has(input)) throw new HistoryError('invalid-event')
  return input as State
}

const parseDigest = (input: unknown): string | null => {
  if (input === null) return null
  if (typeof input !== 'string' || !DIGEST_RE.test(input)) throw new HistoryError('invalid-digest')
  return input
}

const parseAt = (input: unknown): string => {
  if (typeof input !== 'string' || input.length === 0 || input.length > 64 || CONTROL_RE.test(input)) {
    throw new HistoryError('invalid-event')
  }
  if (!Number.isFinite(Date.parse(input))) throw new HistoryError('invalid-event')
  return input
}

const parseReason = (input: unknown): string => {
  if (typeof input !== 'string' || input.length > 2000 || input.includes('\u0000')) {
    throw new HistoryError('invalid-event')
  }
  return input
}

const readEventObject = (input: unknown, stored: boolean): { event: Event; source?: Source } => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new HistoryError('invalid-event')
  }
  const record = input as Record<string, unknown>
  if (!hasExactKeys(record, stored ? EVENT_KEYS_WITH_SOURCE : EVENT_KEYS)) {
    throw new HistoryError('invalid-event')
  }
  const jobId = parseJobId(record['job-id'])
  const digest = parseDigest(record['digest'])
  const from = record.from === null ? null : parseState(record.from)
  const to = parseState(record.to)
  const actor = record.actor
  if (typeof actor !== 'string') throw new HistoryError('invalid-event')
  if (actor !== 'runner' && actor !== 'owner') throw new HistoryError('invalid-actor')
  const at = parseAt(record.at)
  const reason = parseReason(record.reason)
  const event: Event = {
    'job-id': jobId,
    digest,
    from,
    to,
    actor,
    at,
    reason,
  }
  if (!stored) return { event }
  const source = record.source
  if (source !== 'runner' && source !== 'owner-cli') throw new HistoryError('invalid-event')
  return { event, source }
}

const parseEvent = (input: unknown): Event => readEventObject(input, false).event

const stripSource = (stored: StoredEvent): Event => ({
  'job-id': stored['job-id'],
  digest: stored.digest,
  from: stored.from,
  to: stored.to,
  actor: stored.actor,
  at: stored.at,
  reason: stored.reason,
})

const eventsEqual = (a: Event, b: Event): boolean => (
  a['job-id'] === b['job-id'] &&
  a.digest === b.digest &&
  a.from === b.from &&
  a.to === b.to &&
  a.actor === b.actor &&
  a.at === b.at &&
  a.reason === b.reason
)

const parsePendingNotice = (input: unknown): PendingNotice => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new HistoryError('invalid-event')
  }
  const record = input as Record<string, unknown>
  if (!hasExactKeys(record, NOTICE_KEYS)) throw new HistoryError('invalid-event')
  const digest = parseDigest(record.digest)
  if (digest === null) throw new HistoryError('invalid-digest')
  const queuedAt = parseAt(record['queued-at'])
  return { digest, 'queued-at': queuedAt }
}

const validateTransition = (current: Event | null, event: Event, source: Source): void => {
  const fromState = current ? current.to : null
  if (event.from !== fromState) throw new HistoryError('stale-from-state')
  if (source === 'runner' && event.actor !== 'runner') throw new HistoryError('owner-action-forbidden')
  if (source === 'owner-cli' && event.actor !== 'owner') throw new HistoryError('owner-action-forbidden')
  if (source !== 'runner' && source !== 'owner-cli') throw new HistoryError('owner-action-forbidden')
  const rule = TRANSITIONS[(fromState === null ? 'absent' : fromState) + '>' + event.to]
  if (!rule) throw new HistoryError('illegal-transition')
  if (rule.actor === 'owner' && source !== 'owner-cli') throw new HistoryError('owner-action-forbidden')
  if (rule.actor === 'runner' && source !== 'runner') throw new HistoryError('owner-action-forbidden')
  const failure = rule.guard({ current, event, source })
  if (failure) throw new HistoryError(failure)
}

const pendingFor = (event: Event): PendingNotice[] => {
  if ((event.to !== 'reviewed' && event.to !== 'pending-owner') || event.digest === null) return []
  return [{ digest: event.digest, 'queued-at': event.at }]
}


const clockIso = (clock?: HistoryClock): string => {
  const value = clock ? clock() : new Date()
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) throw new HistoryError('invalid-clock')
  return date.toISOString()
}

const parseRecord = (text: string, jobId: string, key: string): JobRecord => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new HistoryError('history-corrupt')
  }
  try {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HistoryError('invalid-event')
    const record = raw as Record<string, unknown>
    if (!hasExactKeys(record, RECORD_KEYS)) throw new HistoryError('invalid-event')
    if (record.version !== 1) throw new HistoryError('invalid-event')
    if (record['job-id'] !== jobId) throw new HistoryError('invalid-event')
    if (record['job-key'] !== key) throw new HistoryError('invalid-event')
    if (!Array.isArray(record.events) || record.events.length === 0) throw new HistoryError('invalid-event')
    if (!Array.isArray(record['pending-notices'])) throw new HistoryError('invalid-event')
    if (typeof record['updated-at'] !== 'string') throw new HistoryError('invalid-event')

    const storedEvents: StoredEvent[] = []
    let current: Event | null = null
    let derivedPending: PendingNotice[] = []
    for (const item of record.events) {
      const parsed = readEventObject(item, true)
      const event = parsed.event
      const source = parsed.source as Source
      if (event['job-id'] !== jobId) throw new HistoryError('invalid-event')
      validateTransition(current, event, source)
      derivedPending = pendingFor(event)
      storedEvents.push({ ...event, source })
      current = event
    }
    if (current === null) throw new HistoryError('invalid-event')
    if (record['updated-at'] !== current.at) throw new HistoryError('invalid-event')

    const storedPending = record['pending-notices'].map(parsePendingNotice)
    if (storedPending.length !== derivedPending.length) throw new HistoryError('invalid-event')
    for (let index = 0; index < storedPending.length; index += 1) {
      if (storedPending[index].digest !== derivedPending[index].digest) throw new HistoryError('invalid-event')
      if (storedPending[index]['queued-at'] !== derivedPending[index]['queued-at']) throw new HistoryError('invalid-event')
    }

    return {
      'job-id': jobId,
      'job-key': key,
      events: storedEvents,
      'pending-notices': derivedPending,
      'updated-at': current.at,
    }
  } catch (error) {
    if (error instanceof HistoryError && error.code === 'history-corrupt') throw error
    throw new HistoryError('history-corrupt')
  }
}

const emptyRecord = (jobId: string, key: string): JobRecord => ({
  'job-id': jobId,
  'job-key': key,
  events: [],
  'pending-notices': [],
  'updated-at': null,
})

const loadRecord = async (root: string, jobId: string, key: string): Promise<JobRecord> => {
  const target = join(root, 'jobs', key + '.json')
  let text: string
  try {
    text = await readFile(target, 'utf8')
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined
    if (code === 'ENOENT') return emptyRecord(jobId, key)
    throw new HistoryError('history-io')
  }
  return parseRecord(text, jobId, key)
}

const ensureDirs = async (root: string): Promise<void> => {
  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const name of ['jobs', 'locks']) {
      const dir = join(root, name)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await chmod(dir, 0o700).catch(() => {})
    }
  } catch (error) {
    if (error instanceof HistoryError) throw error
    throw new HistoryError('history-io')
  }
}

const writeRecord = async (root: string, key: string, record: JobRecord): Promise<void> => {
  const jobsDir = join(root, 'jobs')
  const target = join(jobsDir, key + '.json')
  const temp = join(jobsDir, '.tmp-' + process.pid + '-' + randomUUID())
  const payload = JSON.stringify({
    version: 1,
    'job-key': record['job-key'],
    'job-id': record['job-id'],
    events: record.events,
    'pending-notices': record['pending-notices'],
    'updated-at': record['updated-at'],
  }, null, 2) + '\n'
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(temp, 'wx', 0o600)
    await handle.writeFile(payload, 'utf8')
    await handle.sync().catch(() => {})
    await handle.close()
    handle = null
    await rename(temp, target)
    await chmod(target, 0o600).catch(() => {})
    try {
      const dirHandle = await open(jobsDir, 'r')
      await dirHandle.sync().catch(() => {})
      await dirHandle.close().catch(() => {})
    } catch {
      // Directory fsync is best effort on filesystems that do not support it.
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
    if (error instanceof HistoryError) throw error
    throw new HistoryError('history-io')
  }
}

const acquireLock = async (
  lockPath: string,
  options: { timeoutMs: number; retryMs: number },
  lockedAt: string,
): Promise<() => Promise<void>> => {
  const token = randomUUID()
  const deadline = Date.now() + options.timeoutMs
  let handle: Awaited<ReturnType<typeof open>> | null = null
  while (handle === null) {
    try {
      handle = await open(lockPath, 'wx', 0o600)
    } catch (error) {
      const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined
      if (code !== 'EEXIST') throw new HistoryError('history-io')
      if (Date.now() >= deadline) throw new HistoryError('history-locked')
      await sleep(options.retryMs)
    }
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, token, 'locked-at': lockedAt }), 'utf8')
    await handle.sync().catch(() => {})
    await handle.close()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlink(lockPath).catch(() => {})
    if (error instanceof HistoryError) throw error
    throw new HistoryError('history-io')
  }
  return async () => {
    let matching = false
    try {
      const parsed = JSON.parse(await readFile(lockPath, 'utf8')) as { token?: string }
      matching = parsed.token === token
    } catch (error) {
      const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined
      if (code === 'ENOENT') return
    }
    if (matching) await unlink(lockPath).catch(() => {})
  }
}

const commitEvent = async (
  root: string,
  key: string,
  record: JobRecord,
  event: Event,
  source: Source,
): Promise<void> => {
  const stored: StoredEvent = { ...event, source }
  const next: JobRecord = {
    ...record,
    events: [...record.events, stored],
    'pending-notices': pendingFor(event),
    'updated-at': event.at,
  }
  await writeRecord(root, key, next)
}

export function create(options: HistoryOptions): History {
  if (typeof options !== 'object' || options === null) throw new HistoryError('invalid-root')
  const root = options.root
  if (typeof root !== 'string' || root.length === 0 || !isAbsolute(root)) {
    throw new HistoryError('invalid-root')
  }
  const artifactsRoot = options.artifactsRoot
  if (artifactsRoot !== undefined && (typeof artifactsRoot !== 'string' || artifactsRoot.length === 0 || !isAbsolute(artifactsRoot))) {
    throw new HistoryError('invalid-root')
  }
  const clock = options.clock
  if (clock !== undefined && typeof clock !== 'function') throw new HistoryError('invalid-options')
  const lockTimeoutMs = options.lockTimeoutMs === undefined ? 5000 : options.lockTimeoutMs
  if (typeof lockTimeoutMs !== 'number' || !Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0) {
    throw new HistoryError('invalid-options')
  }
  const lockRetryMs = options.lockRetryMs === undefined ? 10 : options.lockRetryMs
  if (typeof lockRetryMs !== 'number' || !Number.isFinite(lockRetryMs) || lockRetryMs <= 0) {
    throw new HistoryError('invalid-options')
  }
  const lockOptions = { timeoutMs: lockTimeoutMs, retryMs: lockRetryMs }

  const withLock = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
    await ensureDirs(root)
    const lockPath = join(root, 'locks', key + '.lock')
    const release = await acquireLock(lockPath, lockOptions, clockIso(clock))
    try {
      return await run()
    } finally {
      await release()
    }
  }

  const append = async (eventInput: Event): Promise<void> => {
    const event = parseEvent(eventInput)
    if (event.actor !== 'runner') throw new HistoryError('owner-action-forbidden')
    const jobId = event['job-id']
    const key = jobKey(jobId)
    await withLock(key, async () => {
      const record = await loadRecord(root, jobId, key)
      const latestStored = record.events.length > 0 ? record.events[record.events.length - 1] : null
      if (latestStored !== null) {
        const latestEvent = stripSource(latestStored)
        if (latestStored.source === 'runner' && eventsEqual(latestEvent, event)) return
      }
      const current = latestStored ? stripSource(latestStored) : null
      validateTransition(current, event, 'runner')
      await commitEvent(root, key, record, event, 'runner')
    })
  }

  const latest = async (jobIdInput: string): Promise<Event | null> => {
    const jobId = parseJobId(jobIdInput)
    const key = jobKey(jobId)
    const record = await loadRecord(root, jobId, key)
    if (record.events.length === 0) return null
    return stripSource(record.events[record.events.length - 1])
  }

  const pendingNotices = async (jobIdInput: string): Promise<PendingNotice[]> => {
    const jobId = parseJobId(jobIdInput)
    const key = jobKey(jobId)
    const record = await loadRecord(root, jobId, key)
    return record['pending-notices'].map(notice => ({
      digest: notice.digest,
      'queued-at': notice['queued-at'],
    }))
  }

  const ownerAction = async (
    target: State,
    jobIdInput: string,
    actionOptions: OwnerDecisionOptions & { digest?: string } = {},
  ): Promise<Event> => {
    const jobId = parseJobId(jobIdInput)
    if (typeof actionOptions !== 'object' || actionOptions === null || Array.isArray(actionOptions)) {
      throw new HistoryError('invalid-event')
    }
    const reason = parseReason(actionOptions.reason === undefined ? '' : actionOptions.reason)
    const key = jobKey(jobId)
    return withLock(key, async () => {
      const record = await loadRecord(root, jobId, key)
      const latestStored = record.events.length > 0 ? record.events[record.events.length - 1] : null
      const current = latestStored ? stripSource(latestStored) : null
      const from = current ? current.to : null
      let digest: string | null
      if (target === 'approved') {
        // Approval binds to the exact version the owner reviewed. The owner
        // states that digest at the boundary; the sameDigest transition
        // guard then rejects an older digest as stale.
        const expectedDigest = actionOptions.digest
        if (typeof expectedDigest !== 'string') throw new HistoryError('invalid-digest')
        digest = parseDigest(expectedDigest)
      } else {
        digest = target === 'found' ? null : (current ? current.digest : null)
      }
      const event: Event = {
        'job-id': jobId,
        digest,
        from,
        to: target,
        actor: 'owner',
        at: clockIso(clock),
        reason,
      }
      validateTransition(current, event, 'owner-cli')
      if (target === 'approved' || target === 'applied') {
        if (artifactsRoot === undefined || typeof event.digest !== 'string') {
          throw new HistoryError('fresh-digest-unavailable')
        }
        let version
        try {
          version = await readApplicationVersion(artifactsRoot, jobId, event.digest)
        } catch (error) {
          if (error instanceof ApplicationArtifactError && error.code === 'artifact-pdf-mismatch') {
            throw new HistoryError('stale-digest')
          }
          throw new HistoryError('fresh-digest-unavailable')
        }
        if (version.digest !== event.digest) throw new HistoryError('stale-digest')
      }
      await commitEvent(root, key, record, event, 'owner-cli')
      return { ...event }
    })
  }

  return {
    append,
    latest,
    pendingNotices,
    owner: {
      approve: (jobId, actionOptions) => ownerAction('approved', jobId, actionOptions),
      reject: (jobId, actionOptions) => ownerAction('rejected', jobId, actionOptions),
      requestChanges: (jobId, actionOptions) => ownerAction('selected', jobId, actionOptions),
      confirmApplied: (jobId, actionOptions) => ownerAction('applied', jobId, actionOptions),
      reopen: (jobId, actionOptions) => ownerAction('found', jobId, actionOptions),
    },
  }
}

const unconfigured = (): never => {
  throw new HistoryError('history-unconfigured')
}

export async function append(event: Event): Promise<void> {
  void event
  unconfigured()
}

export async function latest(jobId: string): Promise<Event | null> {
  void jobId
  return unconfigured()
}
