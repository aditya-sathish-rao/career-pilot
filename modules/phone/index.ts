import {createHash, randomUUID} from 'node:crypto'
import {access, mkdir, rename, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

export type NoticePacket = {
  destination: string
  topic: string
  message: {
    title: string
    body: string
    'view-link': string
  }
}

export type TransportResult =
  | {ok: true, receipt?: string}
  | {ok: false, error: string}

export type Transport = (packet: NoticePacket) => Promise<TransportResult>

export type ReviewLinkResolver = (input: {jobId: string, digest: string}) => string | Promise<string>

export type PhoneConfig = {
  destination: string
  topic: string
  dashboardUrl: string
}

export type NoticeAckStore = {
  has: (key: string) => boolean | Promise<boolean>
  mark: (key: string) => void | Promise<void>
}

export type PhoneOptions = {
  transport: Transport
  resolveReviewLink?: ReviewLinkResolver
  config?: PhoneConfig
  store?: NoticeAckStore
  timeoutMs?: number
}

export type PhonePort = {
  notify: (jobId: string, digest: string) => Promise<void>
}

export class PhoneError extends Error {
  code: string

  constructor(code: string) {
    super(code)
    this.name = 'PhoneError'
    this.code = code
  }
}

const TITLE = 'Application review ready'
const BODY = 'Open the private dashboard to review.'
const DEFAULT_TIMEOUT_MS = 10_000
const REFERENCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const TOPIC_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const ERROR_CODE_PATTERN = /^[a-z][a-z0-9-]{1,40}$/
const ACK_KEY_PATTERN = /^[0-9a-f]{64}$/

const fail = (code: string): never => {
  throw new PhoneError(code)
}

const parseConfiguredUrl = (value: unknown, code: string): URL => {
  if (typeof value !== 'string' || value.length === 0) fail(code)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return fail(code)
  }
  if (url.protocol !== 'https:') fail(code)
  if (url.username || url.password) fail(code)
  if (url.search || url.hash) fail(code)
  if (!url.hostname) fail(code)
  return url
}

const validateConfig = (config: unknown): {destination: string, topic: string, dashboardBase: string} => {
  if (!config || typeof config !== 'object') return fail('invalid-config')
  const raw = config as Record<string, unknown>
  const destination = parseConfiguredUrl(raw.destination, 'invalid-destination')
  const dashboard = parseConfiguredUrl(raw.dashboardUrl, 'invalid-host')
  if (typeof raw.topic !== 'string' || !TOPIC_PATTERN.test(raw.topic)) fail('invalid-topic')
  if (!dashboard.pathname.endsWith('/')) dashboard.pathname = dashboard.pathname + '/'
  return {
    destination: destination.href,
    topic: raw.topic as string,
    dashboardBase: dashboard.href
  }
}

const validateInput = (jobId: unknown, digest: unknown): {jobId: string, digest: string} => {
  for (const value of [jobId, digest]) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 256) fail('invalid-input')
    if (/[\s\u0000-\u001f\u007f]/.test(value)) fail('invalid-input')
  }
  return {jobId: jobId as string, digest: digest as string}
}

const validateReference = (reference: unknown, jobId: string, digest: string): string => {
  if (typeof reference !== 'string' || !REFERENCE_PATTERN.test(reference)) fail('invalid-link')
  const token = reference as string
  const lower = token.toLowerCase()
  if (lower === jobId.toLowerCase() || lower === digest.toLowerCase()) fail('invalid-link')
  if (lower.includes(digest.toLowerCase())) fail('invalid-link')
  if (jobId.length >= 4 && lower.includes(jobId.toLowerCase())) fail('invalid-link')
  return token
}

const validateStore = (store: unknown): NoticeAckStore => {
  if (!store || typeof store !== 'object') return fail('invalid-store')
  const candidate = store as Record<string, unknown>
  if (typeof candidate.has !== 'function' || typeof candidate.mark !== 'function') fail('invalid-store')
  return store as NoticeAckStore
}

const createMemoryStore = (): NoticeAckStore => {
  const acked = new Set<string>()
  return {
    has: key => acked.has(key),
    mark: key => { acked.add(key) }
  }
}

const ackKey = (jobId: string, digest: string): string =>
  createHash('sha256').update(jobId).update('\u0000').update(digest).digest('hex')

const sendWithTimeout = (transport: Transport, packet: NoticePacket, timeoutMs: number): Promise<TransportResult> =>
  new Promise((resolve, reject) => {
    let settled = false
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      settle()
    }
    const timer = setTimeout(() => finish(() => reject(new PhoneError('timeout'))), timeoutMs)
    Promise.resolve()
      .then(() => transport(packet))
      .then(
        result => finish(() => resolve(result)),
        () => finish(() => reject(new PhoneError('unavailable')))
      )
  })

export const notify = async (jobIdInput: string, digestInput: string): Promise<void> => {
  validateInput(jobIdInput, digestInput)
  fail('unconfigured')
}

export const create = (options: PhoneOptions): PhonePort => {
  if (!options || typeof options !== 'object') return fail('invalid-options')
  if (typeof options.transport !== 'function') fail('invalid-transport')
  const settings = validateConfig(options.config)
  const resolver = options.resolveReviewLink
  const transport = options.transport
  const store = options.store === undefined ? createMemoryStore() : validateStore(options.store)
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) fail('invalid-options')
  const inFlight = new Map<string, Promise<void>>()

  const deliver = async (key: string, jobId: string, digest: string): Promise<void> => {
    let acknowledged: boolean
    try {
      acknowledged = await store.has(key)
    } catch {
      return fail('store-unavailable')
    }
    if (acknowledged) return
    if (typeof resolver !== 'function') fail('unconfigured')
    let reference: unknown
    try {
      reference = await resolver({jobId, digest})
    } catch {
      fail('link-unavailable')
    }
    const opaque = validateReference(reference, jobId, digest)
    const viewLink = new URL('review/' + encodeURIComponent(opaque), settings.dashboardBase).href
    const result = await sendWithTimeout(transport, {
      destination: settings.destination,
      topic: settings.topic,
      message: {title: TITLE, body: BODY, 'view-link': viewLink}
    }, timeoutMs)
    if (!result || typeof result !== 'object') fail('unavailable')
    if (result.ok === true) {
      try {
        await store.mark(key)
      } catch {
        fail('ack-failed')
      }
      return
    }
    const code = typeof result.error === 'string' && ERROR_CODE_PATTERN.test(result.error) ? result.error : 'unavailable'
    fail(code)
  }

  return {
    notify: async (jobIdInput: string, digestInput: string): Promise<void> => {
      const {jobId, digest} = validateInput(jobIdInput, digestInput)
      const key = ackKey(jobId, digest)
      const running = inFlight.get(key)
      if (running) return running
      const task = deliver(key, jobId, digest)
      inFlight.set(key, task)
      try {
        await task
      } finally {
        if (inFlight.get(key) === task) inFlight.delete(key)
      }
    }
  }
}

export const createFileStore = (options: {root: string}): NoticeAckStore => {
  if (!options || typeof options !== 'object' || typeof options.root !== 'string' || options.root.length === 0) {
    fail('invalid-store')
  }
  const root = options.root
  const pathFor = (key: string): string => {
    if (typeof key !== 'string' || !ACK_KEY_PATTERN.test(key)) return fail('invalid-key')
    return join(root, key + '.ack')
  }
  return {
    has: async key => {
      const path = pathFor(key)
      try {
        await access(path)
        return true
      } catch (error) {
        if ((error as {code?: string}).code === 'ENOENT') return false
        throw error
      }
    },
    mark: async key => {
      const path = pathFor(key)
      await mkdir(root, {recursive: true, mode: 0o700})
      const temp = join(root, '.' + key + '.' + randomUUID() + '.tmp')
      try {
        await writeFile(temp, 'acknowledged\n', {mode: 0o600, flag: 'wx'})
        await rename(temp, path)
      } catch (error) {
        await rm(temp, {force: true}).catch(() => {})
        throw error
      }
    }
  }
}
