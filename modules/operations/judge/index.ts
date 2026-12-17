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
  enabled?: boolean
  required?: boolean
  timeoutMs?: number
}

export type JudgeOutcome = {
  status: 'pass' | 'revise' | 'hold' | 'manual'
  code: JudgeCode
  review: Review | null
  redactions: JudgeRedaction[]
  issues: string[]
}

const DEFAULT_TIMEOUT_MS = 15000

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
    issues: [...issues],
  }
}

function classify(review: Review): JudgeCode {
  const issues = review.issues
  if (issues.some(issue => issue.startsWith('malformed review output:'))) {
    return 'judge-malformed-result'
  }
  if (issues.includes('review refused')) return 'judge-refused'
  for (const issue of issues) {
    const match = /^review unavailable: ([\w-]+)$/.exec(issue)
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
  const {transport, optIn, enabled, required, timeoutMs} = opts as JudgeOptions

  if (optIn !== undefined && typeof optIn !== 'boolean') {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  if (optIn !== undefined && enabled !== undefined && optIn !== enabled) {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  if (required !== undefined && typeof required !== 'boolean') {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }
  if (timeoutMs !== undefined &&
      (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    return holdOutcome('judge-invalid-options', digest, ['invalid judge options'])
  }

  const isEnabled = optIn ?? enabled ?? false

  if (!isEnabled) {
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
      issues: [],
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
      transport,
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
    issues: [...review.issues],
  }
}
