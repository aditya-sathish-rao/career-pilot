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

function defaultClient(
  request: LocalRequest & {endpoint: string},
  signal: AbortSignal,
  maxResponseBytes: number,
): Promise<unknown> {
  return fetch(request.endpoint, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    signal,
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({model: request.model ?? 'qwen-local', prompt: request.prompt, stream: false}),
  }).then(async (response) => {
    let text = ''
    if (response.body) {
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        while (true) {
          const {done, value} = await reader.read()
          if (done) break
          const chunk = value as Uint8Array
          chunks.push(chunk)
          bytes += chunk.length
          if (bytes > maxResponseBytes) {
            try { await reader.cancel() } catch { /* ignore cleanup errors */ }
            throw new LocalModelError('response-too-large')
          }
        }
        text = Buffer.concat(chunks).toString('utf8')
      } finally {
        reader.releaseLock()
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (isRecord(parsed)) {
      if (typeof parsed.error === 'string' && parsed.error) {
        return {status: response.status, url: response.url, error: parsed.error}
      }
      if (typeof parsed.response === 'string') {
        return {status: response.status, url: response.url, response: parsed.response}
      }
    }
    return {status: response.status, url: response.url, text}
  }).catch((error) => {
    if (error instanceof TypeError && (error.message.includes('unexpected redirect') || error.cause?.message === 'unexpected redirect')) {
      throw new LocalModelError('redirect-rejected')
    }
    throw error
  })
}

function parseResponse(raw: unknown, endpoint: string, maxResponseBytes: number): string {
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > maxResponseBytes) fail('response-too-large')
    return raw
  }
  if (!isRecord(raw)) fail('invalid-response')

  // Reject any redirect: never followed, whatever the destination.
  let status: number | undefined
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'number' || !Number.isFinite(raw.status) || !Number.isInteger(raw.status)) {
      fail('invalid-response')
    }
    status = raw.status
  }
  let headers: Record<string, unknown> = {}
  if (raw.headers !== undefined) {
    if (!isRecord(raw.headers)) fail('invalid-response')
    headers = raw.headers
  }
  if (raw.url !== undefined && typeof raw.url !== 'string') fail('invalid-response')
  if (raw.error !== undefined && raw.error !== null && typeof raw.error !== 'string') fail('invalid-response')
  const location = raw.location ?? headers.location ?? headers.Location
  if ((status !== undefined && status >= 300 && status < 400) || location !== undefined || raw.redirect !== undefined) {
    fail('redirect-rejected')
  }
  // A response URL that differs from the loopback endpoint is a redirect away.
  if (typeof raw.url === 'string' && raw.url !== endpoint) {
    let url: URL
    try { url = new URL(raw.url) } catch { fail('redirect-rejected') }
    if (url.href !== new URL(endpoint).href) fail('redirect-rejected')
  }
  if (status !== undefined && (status < 200 || status >= 300)) fail('local-unavailable')
  if (typeof raw.error === 'string' && raw.error) fail('local-unavailable')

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
  onQueuedAbort?: () => void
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
  const client = options.client ?? ((req, signal) => defaultClient(req, signal, maxResponseBytes))
  const root = options.root
  const clock = options.clock
  const ledgerPath = join(root, 'local-model.json')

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
    if (job.onQueuedAbort !== undefined) job.signal?.removeEventListener('abort', job.onQueuedAbort)
    job.settled = true
    const at = clock().toISOString()
    if (error) {
      try { record('held', error.code, at) } catch { /* ledger failure must not mask the original code */ }
      job.reject(error)
    } else {
      try { record('completed', null, at) } catch (recordError) {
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
    let onSignalAbort: (() => void) | undefined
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
        if (job.signal?.aborted) {
          reject(new LocalModelError('aborted'))
        } else {
          onSignalAbort = () => reject(new LocalModelError('aborted'))
          job.signal?.addEventListener('abort', onSignalAbort, {once: true})
        }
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
      if (onSignalAbort !== undefined) job.signal?.removeEventListener('abort', onSignalAbort)
      active = false
      pump()
    }
  }

  function pump() {
    if (active) return
    const job = queue.shift()
    if (!job) return
    if (job.onQueuedAbort !== undefined) job.signal?.removeEventListener('abort', job.onQueuedAbort)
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
        job.onQueuedAbort = () => {
          const index = queue.indexOf(job)
          if (index !== -1) {
            queue.splice(index, 1)
            settle(job, new LocalModelError('aborted'))
          }
        }
        signal?.addEventListener('abort', job.onQueuedAbort, {once: true})
        queue.push(job)
        pump()
      } catch (error) {
        const codeValue = error instanceof LocalModelError ? error : new LocalModelError('invalid-request')
        try { record('held', codeValue.code, clock().toISOString()) } catch { /* keep original code */ }
        reject(codeValue)
      }
    })
  }

  return {generateLocal}
}

// generateLocal wraps a shared handle from createLocal so all callers share the
// one-active-call queue and abort support.
export function generateLocal(
  handle: LocalHandle,
  request: LocalRequest,
  signal?: AbortSignal,
): Promise<LocalResult> {
  return handle.generateLocal(request, signal)
}
