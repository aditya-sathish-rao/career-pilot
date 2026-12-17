import {createHash} from 'node:crypto'

// Opaque owner notifications (W7-N). The boundary is deliberately narrow:
// callers may supply only a stable event id, a stable kind code, and opaque
// job/digest ids. Free text, company/title strings and URLs are rejected
// before anything is queued, so no retry can ever expose personal text or an
// application URL. The only values that leave through the transport are a
// configured topic, a fixed generic title/body, the kind code, a SHA-256
// event hash, and the attempt number.

export type NoticeEvent = {
  'event-id': string
  kind: string
  'job-id'?: string
  digest?: string
}

export type NoticePacket = {
  topic: string
  title: string
  body: string
  kind: string
  'event-hash': string
  attempt: number
}

export type TransportResult = {ok: true} | {ok: false, error: string}
export type Transport = (packet: NoticePacket) => Promise<TransportResult>
export type Clock = {now: () => number}

export type NotifierOptions = {
  transport: Transport
  topic: string
  clock?: Clock
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  timeoutMs?: number
}

export type NotifyStatus = 'pending' | 'sent' | 'exhausted'
export type NotifyResult = {
  status: NotifyStatus
  attempts: number
  'event-hash': string
  duplicate: boolean
}
export type PendingNotice = {
  'event-hash': string
  kind: string
  attempts: number
  'next-attempt-at': number
}
export type FlushResult = {sent: number, pending: number, exhausted: number}
export type Notifier = {
  notifyOwner: (event: NoticeEvent) => Promise<NotifyResult>
  flush: () => Promise<FlushResult>
  pending: () => PendingNotice[]
}

export class NotificationError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.name = 'NotificationError'
    this.code = code
  }
}

const fail = (code: string): never => { throw new NotificationError(code) }

const TITLE = 'Career Pilot update'
const BODY = 'Open Career Pilot to review.'
const TOPIC_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const KIND_PATTERN = /^[a-z][a-z0-9-]{1,40}$/
// Opaque ids only: no whitespace, URL punctuation, or address punctuation.
// A colon is allowed so existing provider-style ids can be hashed, but
// slashes and dots are not, so a URL can never validate as an id.
const OPAQUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/
const DIGEST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,255}$/
const EVENT_KEYS = new Set(['event-id', 'kind', 'job-id', 'digest'])

const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_BASE_DELAY_MS = 1000
const DEFAULT_MAX_DELAY_MS = 30000
const DEFAULT_TIMEOUT_MS = 10000
const MAX_ATTEMPTS_LIMIT = 10

type Entry = {
  hash: string
  kind: string
  status: NotifyStatus
  attempts: number
  'next-attempt-at': number | null
  inFlight: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const validateOpaque = (value: unknown, pattern: RegExp, code: string): string => {
  if (typeof value !== 'string' || !pattern.test(value)) fail(code)
  return value as string
}

const parseEvent = (input: unknown): {eventId: string, kind: string, jobId: string, digest: string} => {
  if (!isRecord(input)) fail('invalid-event')
  for (const key of Object.keys(input)) if (!EVENT_KEYS.has(key)) fail('invalid-event')
  const eventId = validateOpaque(input['event-id'], OPAQUE_PATTERN, 'invalid-event-id')
  const kind = input.kind
  if (typeof kind !== 'string' || !KIND_PATTERN.test(kind)) fail('invalid-kind')
  const jobId = input['job-id'] === undefined ? '' : validateOpaque(input['job-id'], OPAQUE_PATTERN, 'invalid-job-id')
  const digest = input.digest === undefined ? '' : validateOpaque(input.digest, DIGEST_PATTERN, 'invalid-digest')
  return {eventId, kind: kind as string, jobId, digest}
}

const eventHash = (event: {eventId: string, kind: string, jobId: string, digest: string}): string =>
  createHash('sha256')
    .update(event.eventId).update('\u0000')
    .update(event.kind).update('\u0000')
    .update(event.jobId).update('\u0000')
    .update(event.digest)
    .digest('hex')

const finiteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export const createNotifier = (optionsInput: NotifierOptions): Notifier => {
  if (!isRecord(optionsInput)) fail('invalid-options')
  const options = optionsInput as Record<string, unknown>
  if (typeof options.transport !== 'function') fail('invalid-transport')
  const transport = options.transport as Transport
  if (typeof options.topic !== 'string' || !TOPIC_PATTERN.test(options.topic)) fail('invalid-topic')
  const topic = options.topic

  let clock: Clock = {now: () => Date.now()}
  if (options.clock !== undefined) {
    if (!isRecord(options.clock) || typeof options.clock.now !== 'function') fail('invalid-clock')
    const candidate = options.clock as Clock
    let first: unknown
    try { first = candidate.now() } catch { return fail('invalid-clock') }
    if (!finiteNumber(first)) fail('invalid-clock')
    clock = candidate
  }

  const maxAttempts = options.maxAttempts === undefined ? DEFAULT_MAX_ATTEMPTS : options.maxAttempts
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS_LIMIT) fail('invalid-options')
  const baseDelayMs = options.baseDelayMs === undefined ? DEFAULT_BASE_DELAY_MS : options.baseDelayMs
  if (!finiteNumber(baseDelayMs) || baseDelayMs < 0) fail('invalid-options')
  const maxDelayMs = options.maxDelayMs === undefined ? DEFAULT_MAX_DELAY_MS : options.maxDelayMs
  if (!finiteNumber(maxDelayMs) || maxDelayMs < (baseDelayMs as number)) fail('invalid-options')
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (!finiteNumber(timeoutMs) || timeoutMs <= 0) fail('invalid-options')

  const entries = new Map<string, Entry>()
  let flushing: Promise<FlushResult> | null = null

  const snapshot = (entry: Entry, duplicate: boolean): NotifyResult => ({
    status: entry.status,
    attempts: entry.attempts,
    'event-hash': entry.hash,
    duplicate
  })

  const backoffDelay = (attempts: number): number =>
    Math.min(maxDelayMs as number, (baseDelayMs as number) * 2 ** (attempts - 1))

  const sendWithTimeout = async (packet: NoticePacket): Promise<TransportResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<TransportResult>((resolve, reject) => {
        timer = setTimeout(() => reject(new NotificationError('timeout')), timeoutMs as number)
        Promise.resolve()
          .then(() => transport(packet))
          .then(resolve, () => reject(new NotificationError('unavailable')))
      })
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  const attempt = async (entry: Entry): Promise<void> => {
    entry.inFlight = true
    entry.attempts += 1
    const packet: NoticePacket = {
      topic,
      title: TITLE,
      body: BODY,
      kind: entry.kind,
      'event-hash': entry.hash,
      attempt: entry.attempts
    }
    let delivered = false
    try {
      const result = await sendWithTimeout(packet)
      delivered = isRecord(result) && result.ok === true
    } catch {
      delivered = false
    } finally {
      entry.inFlight = false
    }
    if (delivered) {
      entry.status = 'sent'
      entry['next-attempt-at'] = null
    } else if (entry.attempts >= (maxAttempts as number)) {
      entry.status = 'exhausted'
      entry['next-attempt-at'] = null
    } else {
      entry.status = 'pending'
      entry['next-attempt-at'] = clock.now() + backoffDelay(entry.attempts)
    }
  }

  const notifyOwnerFor = async (eventInput: NoticeEvent): Promise<NotifyResult> => {
    const event = parseEvent(eventInput)
    const hash = eventHash(event)
    const existing = entries.get(hash)
    if (existing) return snapshot(existing, true)
    const entry: Entry = {
      hash,
      kind: event.kind,
      status: 'pending',
      attempts: 0,
      'next-attempt-at': clock.now(),
      inFlight: false
    }
    entries.set(hash, entry)
    await attempt(entry)
    return snapshot(entry, false)
  }

  const flush = (): Promise<FlushResult> => {
    if (flushing) return flushing
    const run = (async (): Promise<FlushResult> => {
      const counts: FlushResult = {sent: 0, pending: 0, exhausted: 0}
      for (const entry of [...entries.values()]) {
        if (entry.status !== 'pending' || entry.inFlight) continue
        if (entry['next-attempt-at'] === null || entry['next-attempt-at'] > clock.now()) continue
        await attempt(entry)
        if (entry.status === 'sent') counts.sent += 1
        else if (entry.status === 'exhausted') counts.exhausted += 1
        else counts.pending += 1
      }
      return counts
    })()
    flushing = run
    void run.finally(() => { if (flushing === run) flushing = null })
    return run
  }

  const pending = (): PendingNotice[] => {
    const result: PendingNotice[] = []
    for (const entry of entries.values()) {
      if (entry.status !== 'pending' || entry['next-attempt-at'] === null) continue
      result.push({
        'event-hash': entry.hash,
        kind: entry.kind,
        attempts: entry.attempts,
        'next-attempt-at': entry['next-attempt-at']
      })
    }
    return result
  }

  return {notifyOwner: notifyOwnerFor, flush, pending}
}

export const notifyOwner = async (notifierInput: Notifier, event: NoticeEvent): Promise<NotifyResult> => {
  if (!isRecord(notifierInput) || typeof (notifierInput as Record<string, unknown>).notifyOwner !== 'function') {
    return fail('invalid-notifier')
  }
  return (notifierInput as Notifier).notifyOwner(event)
}
