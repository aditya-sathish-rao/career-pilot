import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

export type LocalModelErrorCode =
  | 'invalid-options'
  | 'invalid-root'
  | 'invalid-request'
  | 'invalid-endpoint'
  | 'non-loopback-endpoint'
  | 'redirect-rejected'
  | 'response-too-large'
  | 'invalid-response'
  | 'local-timeout'
  | 'local-unavailable'
  | 'aborted'
  | 'ledger-unavailable'

export class LocalModelError extends Error {
  code: LocalModelErrorCode

  constructor(code: LocalModelErrorCode) {
    super(code)
    this.name = 'LocalModelError'
    this.code = code
  }
}

export type LocalRequest = {
  prompt: string
  model?: string
  endpoint?: string
}

export type LocalResult = {
  text: string
  endpoint: string
  at: string
}

export type LocalClient = (request: LocalRequest & {endpoint: string}, signal: AbortSignal) => Promise<unknown>

export type LocalOptions = {
  root: string
  clock: () => Date
  client?: LocalClient
  endpoint?: string
  timeoutMs?: number
  maxResponseBytes?: number
  maxRequestBytes?: number
}

export type LocalHandle = {
  generateLocal: (request: LocalRequest, signal?: AbortSignal) => Promise<LocalResult>
  stats: () => {calls: number, completed: number, held: number, aborted: number, active: number, queued: number}
}

const DEFAULT_ENDPOINT = 'http://127.0.0.1:11434/api/generate'
const DEFAULT_TIMEOUT_MS = 30000
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024
const DEFAULT_MAX_REQUEST_BYTES = 64 * 1024

const fail = (code: LocalModelErrorCode): never => {
  throw new LocalModelError(code)
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

function loopbackUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail('invalid-endpoint')
  }
  const u = url as URL
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) {
    fail('invalid-endpoint')
  }
  const host = u.hostname.toLowerCase()
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  if (!loopback) fail('non-loopback-endpoint')
  return u
}

function defaultClient(request: LocalRequest & {endpoint: string}, signal: AbortSignal): Promise<unknown> {
  return fetch(request.endpoint, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    signal,
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({model: request.model ?? 'qwen-local', prompt: request.prompt, stream: false}),
  }).then(async (response) => {
    const text = await response.text()
    return {status: response.status, url: response.url, text}
  })
}

function parseResponse(raw: unknown, endpoint: string, maxResponseBytes: number): string {
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > maxResponseBytes) fail('response-too-large')
    return raw
  }
  if (!isRecord(raw)) fail('invalid-response')

  // Reject any redirect: never followed, whatever the destination.
  const status = typeof raw.status === 'number' ? raw.status : undefined
  const headers = isRecord(raw.headers) ? raw.headers : {}
  const location = raw.location ?? headers.location ?? headers.Location
  if ((status !== undefined && status >= 300 && status < 400) || location !== undefined || raw.redirect !== undefined) {
    fail('redirect-rejected')
  }
  // A response URL that differs from the loopback endpoint is a redirect away.
  if (typeof raw.url === 'string' && raw.url !== endpoint) {
    let url: URL
    try { url = new URL(raw.url) } catch { fail('redirect-rejected') }
    const host = (url as URL).hostname.toLowerCase()
    if (!(host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') ||
        (url as URL).origin + (url as URL).pathname !== new URL(endpoint).origin + new URL(endpoint).pathname) {
      fail('redirect-rejected')
    }
  }
  if (status !== undefined && (status < 200 || status >= 300)) fail('local-unavailable')
  if (raw.error !== undefined) fail('local-unavailable')

  let text: unknown = raw.text ?? raw.response ?? raw.output ?? raw.body
  if (text instanceof Uint8Array) text = Buffer.from(text).toString('utf8')
  if (typeof text !== 'string') fail('invalid-response')
  if (Buffer.byteLength(text as string, 'utf8') > maxResponseBytes) fail('response-too-large')
  return text as string
}

type Job = {
  request: LocalRequest & {endpoint: string}
  signal?: AbortSignal
  resolve: (value: LocalResult) => void
  reject: (error: unknown) => void
  settled: boolean
}

export function createLocal(options: LocalOptions): LocalHandle {
  if (!options || typeof options !== 'object' || typeof options.clock !== 'function') {
    fail('invalid-options')
  }
  if (typeof options.root !== 'string' || !options.root.trim()) fail('invalid-root')
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0 ||
      !Number.isSafeInteger(maxRequestBytes) || maxRequestBytes <= 0) {
    fail('invalid-options')
  }
  const defaultEndpoint = options.endpoint ?? DEFAULT_ENDPOINT
  // Validate the configured endpoint eagerly; per-request endpoints are revalidated.
  loopbackUrl(defaultEndpoint)
  const client = options.client ?? defaultClient
  const root = options.root
  const clock = options.clock
  const ledgerPath = join(root, 'local-model.json')

  const counts = {calls: 0, completed: 0, held: 0, aborted: 0}
  const queue: Job[] = []
  let active = false

  function record(outcome: 'completed' | 'held', codeValue: string | null, at: string) {
    mkdirSync(root, {recursive: true, mode: 0o700})
    let entries: unknown[] = []
    try {
      const parsed: unknown = JSON.parse(readFileSync(ledgerPath, 'utf8'))
      if (!Array.isArray(parsed)) fail('ledger-unavailable')
      entries = parsed as unknown[]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        entries = []
      } else if (error instanceof LocalModelError) {
        throw error
      } else {
        throw new LocalModelError('ledger-unavailable')
      }
    }
    entries.push({at, outcome, code: codeValue})
    const temp = ledgerPath + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(entries), {mode: 0o600, flag: 'wx', flush: true})
    renameSync(temp, ledgerPath)
  }

  function settle(job: Job, error: LocalModelError | null, result?: LocalResult) {
    if (job.settled) return
    job.settled = true
    const at = clock().toISOString()
    if (error) {
      if (error.code === 'aborted') counts.aborted++
      counts.held++
      try { record('held', error.code, at) } catch { /* ledger failure must not mask the original code */ }
      job.reject(error)
    } else {
      counts.completed++
      try { record('completed', null, at) } catch (recordError) {
        counts.held++
        job.reject(recordError instanceof LocalModelError ? recordError : new LocalModelError('ledger-unavailable'))
        return
      }
      job.resolve(result as LocalResult)
    }
  }

  async function run(job: Job) {
    active = true
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const onAbort = () => controller.abort()
    job.signal?.addEventListener('abort', onAbort, {once: true})
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          reject(new LocalModelError('local-timeout'))
        }, timeoutMs)
      })
      const aborted = new Promise<never>((_resolve, reject) => {
        if (job.signal?.aborted) reject(new LocalModelError('aborted'))
        else job.signal?.addEventListener('abort', () => reject(new LocalModelError('aborted')), {once: true})
      })
      // Transport promise must never surface an unhandled rejection after abort/timeout wins.
      const transport = Promise.resolve().then(() => client(job.request, controller.signal))
      transport.catch(() => {})
      const raw = await Promise.race([transport, timeout, aborted])
      const text = parseResponse(raw, job.request.endpoint, maxResponseBytes)
      settle(job, null, {text, endpoint: job.request.endpoint, at: clock().toISOString()})
    } catch (error) {
      if (job.signal?.aborted && !timedOut) {
        settle(job, new LocalModelError('aborted'))
      } else if (error instanceof LocalModelError) {
        settle(job, error)
      } else {
        settle(job, new LocalModelError('local-unavailable'))
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      job.signal?.removeEventListener('abort', onAbort)
      active = false
      pump()
    }
  }

  function pump() {
    if (active) return
    const job = queue.shift()
    if (!job) return
    // Drop already-aborted queued jobs without occupying the single slot.
    if (job.signal?.aborted) {
      settle(job, new LocalModelError('aborted'))
      pump()
      return
    }
    void run(job)
  }

  function generateLocal(request: LocalRequest, signal?: AbortSignal): Promise<LocalResult> {
    return new Promise<LocalResult>((resolve, reject) => {
      counts.calls++
      try {
        if (!request || typeof request !== 'object' || typeof request.prompt !== 'string' ||
            !request.prompt.trim() || Buffer.byteLength(request.prompt, 'utf8') > maxRequestBytes ||
            (request.model !== undefined && (typeof request.model !== 'string' || !request.model.trim())) ||
            (request.endpoint !== undefined && typeof request.endpoint !== 'string')) {
          fail('invalid-request')
        }
        if (signal !== undefined && !(signal instanceof AbortSignal)) fail('invalid-request')
        const endpointUrl = loopbackUrl(request.endpoint ?? defaultEndpoint)
        if (signal?.aborted) fail('aborted')
        const job: Job = {
          request: {prompt: request.prompt, model: request.model, endpoint: endpointUrl.href},
          signal,
          resolve,
          reject,
          settled: false,
        }
        // Aborting while queued removes the job so the queue never deadlocks on it.
        signal?.addEventListener('abort', () => {
          const index = queue.indexOf(job)
          if (index !== -1) {
            queue.splice(index, 1)
            settle(job, new LocalModelError('aborted'))
          }
        }, {once: true})
        queue.push(job)
        pump()
      } catch (error) {
        const codeValue = error instanceof LocalModelError ? error : new LocalModelError('invalid-request')
        counts.held++
        if (codeValue.code === 'aborted') counts.aborted++
        try { record('held', codeValue.code, clock().toISOString()) } catch { /* keep original code */ }
        reject(codeValue)
      }
    })
  }

  return {
    generateLocal,
    stats: () => ({...counts, active: active ? 1 : 0, queued: queue.length}),
  }
}

// generateLocal wraps createLocal: pass a shared handle from createLocal to keep
// the one-active-call queue across concurrent callers, or pass options for a
// single-shot call.
export function generateLocal(
  handleOrOptions: LocalHandle | LocalOptions,
  request: LocalRequest,
  signal?: AbortSignal,
): Promise<LocalResult> {
  if (handleOrOptions && typeof handleOrOptions === 'object' && 'generateLocal' in handleOrOptions &&
      typeof (handleOrOptions as LocalHandle).generateLocal === 'function') {
    return (handleOrOptions as LocalHandle).generateLocal(request, signal)
  }
  return createLocal(handleOrOptions as LocalOptions).generateLocal(request, signal)
}
