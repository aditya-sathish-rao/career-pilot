// Local daily funnel metrics. Pure and offline: stored events are parsed at
// this boundary, aggregated in memory, and only counts plus hold-reason keys
// leave the module. No opening ids, URLs, actor names, digests or free text
// are ever copied into the summary.

export type MetricStage =
  | 'discovered'
  | 'eligible'
  | 'rejected'
  | 'held'
  | 'prepared'
  | 'approved'
  | 'awaiting-owner'
  | 'confirmed'
  | 'needs-intervention'

export type MetricEvent = {
  id: string
  stage: MetricStage
  at: string
  'opening-id'?: string
  'hold-reason'?: string | null
}

export type SummarizeDayOptions = {
  /** Target local day, YYYY-MM-DD. Derived from the clock when omitted. */
  day?: string
  /** IANA timezone name used for the local-day boundary. Default 'UTC'. */
  timezone?: string
  /** Injected clock instant: Date, epoch ms or ISO string. */
  now?: Date | number | string
  /** Injected clock function returning Date, epoch ms or ISO string. */
  clock?: () => Date | number | string
}

export type DaySummary = {
  day: string
  timezone: string
  counts: Record<MetricStage, number>
  'hold-reasons': Record<string, number>
  'unique-events': number
  'invalid-events': number
}

const STAGES: MetricStage[] = [
  'discovered', 'eligible', 'rejected', 'held', 'prepared',
  'approved', 'awaiting-owner', 'confirmed', 'needs-intervention',
]
const STAGE_SET = new Set<string>(STAGES)
const HOLD_STAGES = new Set(['held', 'needs-intervention'])
const REASON_TOKEN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
const MAX_REASON_LENGTH = 64
const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/
const TIMESTAMP_FORMAT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/

type Parsed = {
  id: string
  stage: MetricStage
  atMs: number
  subject: string
  reason: string
  key: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function stringField(r: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = r[n]
    if (typeof v === 'string' && v.length > 0) return v
  }
  return undefined
}

function holdReasonKey(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown'
  const lowered = raw.trim().toLowerCase()
  if (lowered.length === 0 || lowered.length > MAX_REASON_LENGTH) return 'unknown'
  return REASON_TOKEN.test(lowered) ? lowered : 'unknown'
}

function parseTimestamp(raw: string): number | null {
  const match = TIMESTAMP_FORMAT.exec(raw)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  const offset = match[7]
  if (hour > 23 || minute > 59 || second > 59) return null
  if (offset !== 'Z') {
    const offsetHour = Number(offset.slice(1, 3))
    const offsetMinute = Number(offset.slice(4, 6))
    if (offsetHour > 23 || offsetMinute > 59) return null
  }
  const calendar = new Date(0)
  calendar.setUTCHours(0, 0, 0, 0)
  calendar.setUTCFullYear(year, month - 1, day)
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

function parseEvent(raw: unknown): Parsed | null {
  if (!isRecord(raw)) return null
  const id = stringField(raw, 'id', 'event-id')
  const stage = stringField(raw, 'stage', 'to')
  const at = stringField(raw, 'at')
  if (!id || !stage || !STAGE_SET.has(stage) || !at) return null
  const atMs = parseTimestamp(at)
  if (atMs === null) return null
  const subject = stringField(raw, 'opening-id', 'openingId', 'job-id', 'jobId') ?? `event:${id}`
  const reasonRaw = raw['hold-reason'] ?? raw.holdReason ?? raw.reason
  const reason = HOLD_STAGES.has(stage) ? holdReasonKey(reasonRaw) : ''
  const key = [id, stage, at, subject, reason].join('\u0000')
  return {id, stage: stage as MetricStage, atMs, subject, reason, key}
}

function localDayOf(ms: number, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(new Date(ms))
  let y = '', m = '', d = ''
  for (const p of parts) {
    if (p.type === 'year') y = p.value
    else if (p.type === 'month') m = p.value
    else if (p.type === 'day') d = p.value
  }
  return `${y}-${m}-${d}`
}

function validateDay(day: string): void {
  if (!DAY_FORMAT.test(day)) throw new TypeError(`day must be YYYY-MM-DD, got: ${day}`)
  const ms = Date.parse(`${day}T00:00:00.000Z`)
  // Round-trip rejects overflow dates such as 2026-02-30.
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) {
    throw new TypeError(`day is not a real calendar date: ${day}`)
  }
}

function clockMs(opts: SummarizeDayOptions): number {
  const raw = opts.now ?? (opts.clock ? opts.clock() : Date.now())
  let ms: number
  if (raw instanceof Date) ms = raw.getTime()
  else if (typeof raw === 'number') ms = raw
  else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    ms = trimmed === '' ? NaN : (parseTimestamp(trimmed) ?? NaN)
  } else ms = NaN
  if (!Number.isFinite(ms)) throw new TypeError('clock/now must be a valid Date, epoch ms or ISO timestamp with offset')
  return ms
}

/**
 * Aggregate one local day of stored funnel events.
 *
 * Counts are distinct openings per stage (an opening with two `prepared`
 * events counts once). Events are deduplicated by stable id, choosing the
 * lexicographically smallest normalized record on a conflicting replay, so
 * replaying the same events in any order yields the identical summary.
 * `approved` never feeds `confirmed` (and there is no submitted counter).
 * Only hold-reason keys leave the module; see README for the exact shapes.
 */
export function summarizeDay(events: unknown, options: SummarizeDayOptions = {}): DaySummary {
  if (!Array.isArray(events)) throw new TypeError('events must be an array')
  const timezone = options.timezone ?? 'UTC'
  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'})
  } catch {
    throw new RangeError(`unknown timezone: ${timezone}`)
  }
  const day = options.day ?? localDayOf(clockMs(options), formatter)
  validateDay(day)

  let invalid = 0
  const byId = new Map<string, Parsed>()
  for (const raw of events) {
    const parsed = parseEvent(raw)
    if (!parsed) { invalid += 1; continue }
    const prev = byId.get(parsed.id)
    if (!prev || parsed.key < prev.key) byId.set(parsed.id, parsed)
  }

  const counts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<MetricStage, number>
  const subjects = new Map<MetricStage, Set<string>>(STAGES.map((s) => [s, new Set()]))
  const holdMap = new Map<string, number>()
  let unique = 0
  for (const e of byId.values()) {
    if (localDayOf(e.atMs, formatter) !== day) continue
    unique += 1
    subjects.get(e.stage)?.add(e.subject)
    if (HOLD_STAGES.has(e.stage)) holdMap.set(e.reason, (holdMap.get(e.reason) ?? 0) + 1)
  }
  for (const s of STAGES) counts[s] = subjects.get(s)?.size ?? 0
  // Object.fromEntries defines own properties, so prototype-adjacent reason
  // tokens ('constructor', 'to-string', ...) stay plain numeric counters.
  const sortedReasons = Object.fromEntries([...holdMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return {day, timezone, counts, 'hold-reasons': sortedReasons, 'unique-events': unique, 'invalid-events': invalid}
}
