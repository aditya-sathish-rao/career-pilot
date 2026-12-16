// readBoards: map three desktop provider results into typed source outcomes.
//
// Pure mapping over injected provider readers. No filesystem, network, model
// or renderer is used here; the desktop session builder injects those and
// consumes these outcomes. Untrusted provider rows are validated at this
// boundary. A failed scan never retires unseen jobs: only clean 'ok' and
// 'ok-empty' outcomes (no dropped rows) may retire unseen jobs (see
// retiresUnseenJobs).

export type ProviderId = 'greenhouse' | 'lever' | 'ashby'

export type BoardRequest = {
  provider: string
  board: string
  company?: string
}

export type Job = {
  id: string
  company: string
  title: string
  url: string
  description: string
  'source-provider': ProviderId
  'source-board': string
}

export type BoardError = {code: string, message: string}

export type SourceOutcome =
  | {provider: ProviderId, board: string, status: 'ok', jobs: Job[], 'dropped-rows': number, 'scanned-at': string}
  | {provider: ProviderId, board: string, status: 'ok-empty', jobs: [], 'dropped-rows': number, 'scanned-at': string}
  | {provider: ProviderId, board: string, status: 'timeout', jobs: [], error: BoardError, 'dropped-rows': 0, 'scanned-at': string}
  | {provider: ProviderId | string, board: string, status: 'error', jobs: [], error: BoardError, 'dropped-rows': 0, 'scanned-at': string}

export type BoardReadResult = {
  results: SourceOutcome[]
  jobs: Job[]
  'partial-coverage': boolean
  'scanned-at': string
}

export type ProviderReader = (
  request: BoardRequest,
  context: {signal: AbortSignal},
) => unknown

export type ReadBoardsOptions = {
  boards: BoardRequest[]
  readers: Partial<Record<ProviderId, ProviderReader>>
  clock?: () => Date
  timeoutMs?: number
}

const PROVIDERS: ProviderId[] = ['greenhouse', 'lever', 'ashby']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function codedError(code: string): Error {
  const error = new Error(code) as Error & {code: string}
  error.code = code
  return error
}

function boundedMessage(error: unknown): string {
  const raw = error instanceof Error
    ? error.message
    : isRecord(error) && typeof error.message === 'string'
      ? error.message
      : String(error)
  return raw.replace(/\s+/g, ' ').trim().slice(0, 200) || 'board-error'
}

function errorCode(error: unknown): string {
  if (isRecord(error) || error instanceof Error) {
    const code = (error as {code?: unknown}).code
    if (typeof code === 'string' && code.trim()) return code.trim().slice(0, 80)
  }
  return 'board-error'
}

function isTimeout(error: unknown): boolean {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
  }
  if (isRecord(error) || error instanceof Error) {
    const code = (error as {code?: unknown}).code
    if (typeof code === 'string' && ['timeout', 'ETIMEDOUT', 'ERR_TIMEOUT', 'ECONNABORTED', 'ESOCKETTIMEDOUT'].includes(code)) return true
    if ((error as {timeout?: unknown}).timeout === true) return true
  }
  return false
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function jobUrl(value: unknown): string {
  const url = text(value)
  if (!url) return ''
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return ''
  return parsed.href
}

// Normalize one untrusted provider row into a Job, or null when it cannot be
// trusted. Accepts the desktop Opening shape and common provider aliases.
function normalizeJob(row: unknown, provider: ProviderId, board: string): Job | null {
  if (!isRecord(row)) return null
  const id = text(row.id) || text(row.posting_id) || text(row.postingId)
  const company = text(row.company) || text(row.employer)
  const title = text(row.title) || text(row.name)
  const url = jobUrl(row.url) || jobUrl(row.jobUrl) || jobUrl(row.hostedUrl) || jobUrl(row.absolute_url) || jobUrl(row.link)
  const description = text(row.description) || text(row.descriptionPlain) || text(row.content) || text(row.text)
  if (!id || !company || !title || !url || !description) return null
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(id)) return null
  return {id, company, title, url, description, 'source-provider': provider, 'source-board': board}
}

function extractRows(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw
  if (isRecord(raw) && Array.isArray(raw.jobs)) return raw.jobs
  return null
}

export function retiresUnseenJobs(outcome: SourceOutcome): boolean {
  // Only a completed clean successful scan (even an empty one) may retire
  // unseen jobs. Timeouts, errors and scans that dropped rows never do.
  return (outcome.status === 'ok' || outcome.status === 'ok-empty') && outcome['dropped-rows'] === 0
}

export function successfulJobs(outcome: SourceOutcome): Job[] {
  return outcome.status === 'ok' ? outcome.jobs : []
}

async function readOne(
  request: BoardRequest,
  readers: Partial<Record<ProviderId, ProviderReader>>,
  scannedAt: string,
  timeoutMs: number,
): Promise<SourceOutcome> {
  const board = request.board
  const fail = (provider: ProviderId | string, status: 'timeout' | 'error', code: string, message: string): SourceOutcome =>
    ({provider, board, status, jobs: [], error: {code, message}, 'dropped-rows': 0, 'scanned-at': scannedAt})
  if (!PROVIDERS.includes(request.provider as ProviderId)) {
    return fail(request.provider, 'error', 'unsupported-provider', `unsupported provider: ${request.provider}`)
  }
  const provider = request.provider as ProviderId
  const reader = readers[provider]
  if (typeof reader !== 'function') return fail(provider, 'error', 'missing-reader', `no reader for ${provider}`)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = Promise.resolve(reader(request, {signal: controller.signal}))
    void pending.catch(() => {}) // a late rejection after a timeout stays handled
    const raw = timeoutMs > 0
      ? await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              controller.abort()
              const error = new Error('read timed out') as Error & {name: string}
              error.name = 'TimeoutError'
              reject(error)
            }, timeoutMs)
          }),
        ])
      : await pending
    const rows = extractRows(raw)
    if (rows === null) return fail(provider, 'error', 'invalid-result', 'provider result was not a job list')
    const jobs: Job[] = []
    const seen = new Set<string>()
    let dropped = 0
    for (const row of rows) {
      const normalized = normalizeJob(row, provider, board)
      if (!normalized || seen.has(normalized.id)) {
        dropped++
        continue
      }
      seen.add(normalized.id)
      jobs.push(normalized)
    }
    if (jobs.length === 0) {
      if (rows.length > 0) {
        return fail(provider, 'error', 'all-rows-invalid', `all ${rows.length} provider rows were invalid`)
      }
      return {provider, board, status: 'ok-empty', jobs: [], 'dropped-rows': 0, 'scanned-at': scannedAt}
    }
    return {provider, board, status: 'ok', jobs, 'dropped-rows': dropped, 'scanned-at': scannedAt}
  } catch (error) {
    if (isTimeout(error)) return fail(provider, 'timeout', 'timeout', boundedMessage(error))
    return fail(provider, 'error', errorCode(error), boundedMessage(error))
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function readBoards(options: ReadBoardsOptions): Promise<BoardReadResult> {
  if (!isRecord(options) || !Array.isArray(options.boards)) throw codedError('invalid-boards')
  if (!isRecord(options.readers)) throw codedError('invalid-readers')
  for (const request of options.boards) {
    if (!isRecord(request) || !text(request.board) || !text(request.provider)) throw codedError('invalid-boards')
  }
  const clock = options.clock ?? (() => new Date())
  if (typeof clock !== 'function') throw codedError('invalid-clock')
  const now = clock()
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw codedError('invalid-clock')
  const scannedAt = now.toISOString()
  const timeoutMs = options.timeoutMs ?? 0
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) throw codedError('invalid-timeout')
  // Boards are read concurrently for per-board isolation; Promise.all keeps
  // request order, so replay is deterministic regardless of completion order.
  const results = await Promise.all(
    options.boards.map(request => readOne(request, options.readers, scannedAt, timeoutMs)),
  )
  const jobs = results.flatMap(successfulJobs)
  return {
    results,
    jobs,
    'partial-coverage': results.some(outcome => !retiresUnseenJobs(outcome)),
    'scanned-at': scannedAt,
  }
}
