import type {Evidence, Job, Kit, Review} from '../../contracts/v1.ts'
import {createRemote, judge, preview} from '../../review/index.ts'
import type {Transport} from '../../review/index.ts'

export type {Transport} from '../../review/index.ts'

export type JudgeCode =
  | 'judge-disabled'
  | 'judge-required-unavailable'
  | 'judge-invalid-options'
  | 'judge-packet-held'
  | 'judge-malformed-result'
  | 'judge-timeout'
  | 'judge-denied'
  | 'judge-refused'
  | 'judge-unavailable'
  | 'review-pass'
  | 'review-revise'
  | 'review-hold'

export type JudgeRedaction = {field: string, kind: string}

export type JudgeOptions = {
  transport?: Transport
  optIn?: boolean
  required?: boolean
  timeoutMs?: number
}

export type JudgeOutcome = {
  status: 'pass' | 'revise' | 'hold' | 'manual'
  code: JudgeCode
  review: Review | null
  redactions: JudgeRedaction[]
}

const DEFAULT_TIMEOUT_MS = 15000
const RESERVED_MALFORMED_PREFIX = 'malformed review output:'
const RESERVED_REFUSED = 'review refused'
const RESERVED_UNAVAILABLE_PATTERN = /^review unavailable: ([\w-]+)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function digestOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function holdOutcome(
  code: JudgeCode,
  digest: unknown,
  issues: string[],
  redactions: JudgeRedaction[] = [],
): JudgeOutcome {
  return {
    status: 'hold',
    code,
    review: {verdict: 'hold', issues: [...issues], unsupported: [], digest: digestOf(digest)},
    redactions,
  }
}

function isReservedFailureIssue(issue: string): boolean {
  return issue.startsWith(RESERVED_MALFORMED_PREFIX) ||
    issue === RESERVED_REFUSED ||
    RESERVED_UNAVAILABLE_PATTERN.test(issue)
}

function classify(review: Review): JudgeCode {
  const issues = review.issues
  if (issues.some(issue => issue.startsWith(RESERVED_MALFORMED_PREFIX))) {
    return 'judge-malformed-result'
  }
  if (issues.includes(RESERVED_REFUSED)) return 'judge-refused'
  for (const issue of issues) {
    const match = RESERVED_UNAVAILABLE_PATTERN.exec(issue)
    if (!match) continue
    if (match[1] === 'timeout') return 'judge-timeout'
    if (match[1] === 'denied') return 'judge-denied'
    if (match[1] === 'refused') return 'judge-refused'
    return 'judge-unavailable'
  }
  if (review.verdict === 'pass') return 'review-pass'
  if (review.verdict === 'revise') return 'review-revise'
  return 'review-hold'
}

function neutralizeModelIssue(issue: unknown): unknown {
  if (typeof issue !== 'string') return issue
  const trimmed = issue.trim()
  if (!isReservedFailureIssue(trimmed)) return issue
  return `model note: ${trimmed}`
}

function sanitizeModelResponse(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.issues)) return value
  return {...value, issues: value.issues.map(neutralizeModelIssue)}
}

function sanitizeTransportResult(result: unknown): unknown {
  if (!isRecord(result)) return result
  if (result.ok === true) return {...result, data: sanitizeModelResponse(result.data)}
  if (result.ok === false) return result
  if ('error' in result && !('verdict' in result)) return result
  return sanitizeModelResponse(result)
}

export async function judgeDraft(
  job: Job,
  kit: Kit,
  evidence: Evidence[],
  digest: string,
  options?: JudgeOptions,
): Promise<JudgeOutcome> {
  if (options !== undefined && !isRecord(options)) {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  const opts: Record<string, unknown> = options ?? {}
  const {transport, optIn, required, timeoutMs} = opts as JudgeOptions

  if (optIn !== undefined && typeof optIn !== 'boolean') {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  if (required !== undefined && typeof required !== 'boolean') {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  if (timeoutMs !== undefined &&
      (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }

  if (optIn !== true) {
    if (required === true) {
      return holdOutcome(
        'judge-required-unavailable',
        digest,
        ['external review required but not enabled'],
      )
    }
    return {
      status: 'manual',
      code: 'judge-disabled',
      review: null,
      redactions: [],
    }
  }

  if (typeof transport !== 'function') {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }

  let checked: ReturnType<typeof preview>
  try {
    checked = preview(job, kit, evidence, digest)
  } catch {
    return holdOutcome('judge-packet-held', digest, ['invalid packet'])
  }
  const redactions: JudgeRedaction[] = checked.redactions.map(r => ({field: r.field, kind: r.kind}))
  if (!checked.ready || !checked.packet) {
    const issues = checked.issues.length > 0 ? checked.issues : ['invalid packet']
    return holdOutcome('judge-packet-held', digest, issues, redactions)
  }

  let review: Review
  try {
    const remote = createRemote({
      transport: async packet => sanitizeTransportResult(await transport(packet)),
      optIn: true,
      maxRequests: 1,
      timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS,
    })
    review = await judge(job, kit, evidence, digest, remote)
  } catch {
    return holdOutcome('judge-unavailable', digest, ['review unavailable: unavailable'], redactions)
  }

  const code = classify(review)
  return {
    status: review.verdict,
    code,
    review,
    redactions,
  }
}
