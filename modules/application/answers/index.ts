// proposeAnswers: map approved responses to exact snapshot field IDs and options.
// Pure and deterministic: no I/O, no clock, no model. Snapshot and responses
// are untrusted input; only exact field-id matches ever produce an answer.

export type AnswerValue = string | number | boolean

export type FormField = {
  id: string
  label?: string
  type?: string
  required?: boolean
  sensitive?: boolean
  legal?: boolean
  kind?: string
  options?: (string | { id: string } | { value: string })[]
}

export type FormSnapshot = { fields: FormField[] }

export type ApprovedResponse = {
  'field-id': string
  value: AnswerValue
  source?: string
  'owner-decision'?: string
}

export type ProposedAnswer = {
  'field-id': string
  value: AnswerValue
  source: string
  'owner-decision': 'approved'
}

export type HeldCode =
  | 'sensitive-field'
  | 'legal-field'
  | 'unanswered-required-field'
  | 'unsupported-field'
  | 'unsupported-field-type'
  | 'invalid-option'
  | 'invalid-value'
  | 'unapproved-response'
  | 'invalid-approved-response'

export type HeldField = { 'field-id': string, code: HeldCode, message: string }

export type AnswersResult =
  | { status: 'ready', answers: ProposedAnswer[] }
  | { status: 'held', answers: ProposedAnswer[], held: HeldField[] }

type CodedError = Error & { code: string }

function makeError(code: string): CodedError {
  const error = new Error(code) as CodedError
  error.code = code
  return error
}

function fail(code: string): never {
  throw makeError(code)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const SUPPORTED_TYPES = new Set(['text', 'textarea', 'number', 'select', 'radio', 'checkbox', 'boolean'])

// Sensitive/legal classifier (ticket owner's choice, documented in README).
// Explicit flags win; as defence in depth, unflagged fields whose id or
// label names a sensitive/legal topic are also held for owner input.
const SENSITIVE_PATTERNS = [
  'salary', 'compensation', 'pay expectation', 'ssn', 'social security',
  'passport', 'date of birth', 'dob', 'gender', 'race', 'ethnicity',
  'national origin', 'religion', 'disability', 'medical', 'health condition',
  'criminal', 'felony', 'bank account', 'routing number'
]
const LEGAL_PATTERNS = [
  'attest', 'declaration', 'acknowledg', 'consent', 'agree to', 'terms',
  'legal', 'certif', 'waiver', 'signature'
]

function classifier(field: NormalizedField): 'sensitive-field' | 'legal-field' | null {
  if (field.legal === true || field.kind === 'legal' || field.kind === 'attestation' || field.type === 'attestation') return 'legal-field'
  if (field.sensitive === true || field.kind === 'sensitive') return 'sensitive-field'
  const hay = `${field.id} ${field.label ?? ''}`.toLowerCase()
  if (LEGAL_PATTERNS.some(p => hay.includes(p))) return 'legal-field'
  if (SENSITIVE_PATTERNS.some(p => hay.includes(p))) return 'sensitive-field'
  return null
}

type NormalizedField = {
  id: string
  label?: string
  type: string
  required: boolean
  sensitive?: boolean
  legal?: boolean
  kind?: string
  options?: string[]
}

function parseSnapshot(input: unknown): NormalizedField[] {
  if (!isRecord(input)) fail('invalid-snapshot')
  if (!Array.isArray(input.fields)) fail('invalid-snapshot')
  const seen = new Set<string>()
  const fields: NormalizedField[] = []
  for (const raw of input.fields) {
    if (!isRecord(raw)) fail('invalid-snapshot')
    if (typeof raw.id !== 'string' || !raw.id) fail('invalid-snapshot')
    if (seen.has(raw.id)) fail('invalid-snapshot')
    seen.add(raw.id)
    if (raw.label !== undefined && typeof raw.label !== 'string') fail('invalid-snapshot')
    if (raw.type !== undefined && typeof raw.type !== 'string') fail('invalid-snapshot')
    if (raw.required !== undefined && typeof raw.required !== 'boolean') fail('invalid-snapshot')
    if (raw.sensitive !== undefined && typeof raw.sensitive !== 'boolean') fail('invalid-snapshot')
    if (raw.legal !== undefined && typeof raw.legal !== 'boolean') fail('invalid-snapshot')
    if (raw.kind !== undefined && typeof raw.kind !== 'string') fail('invalid-snapshot')
    let options: string[] | undefined
    if (raw.options !== undefined) {
      if (!Array.isArray(raw.options)) fail('invalid-snapshot')
      const optionIds = new Set<string>()
      options = []
      for (const opt of raw.options) {
        const optId = typeof opt === 'string' ? opt : isRecord(opt) && typeof opt.id === 'string' ? opt.id : isRecord(opt) && typeof opt.value === 'string' ? opt.value : null
        if (optId === null || !optId || optionIds.has(optId)) fail('invalid-snapshot')
        optionIds.add(optId)
        options.push(optId)
      }
    }
    fields.push({
      id: raw.id,
      label: raw.label as string | undefined,
      type: (raw.type as string | undefined) ?? 'text',
      required: (raw.required as boolean | undefined) ?? false,
      sensitive: raw.sensitive as boolean | undefined,
      legal: raw.legal as boolean | undefined,
      kind: raw.kind as string | undefined,
      options
    })
  }
  return fields
}

function parseResponses(input: unknown): ApprovedResponse[] {
  if (!Array.isArray(input)) fail('invalid-approved-responses')
  const seen = new Set<string>()
  const responses: ApprovedResponse[] = []
  for (const raw of input) {
    if (!isRecord(raw)) fail('invalid-approved-responses')
    if (typeof raw['field-id'] !== 'string' || !raw['field-id']) fail('invalid-approved-responses')
    if (seen.has(raw['field-id'])) fail('invalid-approved-responses')
    seen.add(raw['field-id'])
    const value = raw.value
    const okValue = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    if (!okValue) fail('invalid-approved-responses')
    if (raw.source !== undefined && typeof raw.source !== 'string') fail('invalid-approved-responses')
    if (raw['owner-decision'] !== undefined && typeof raw['owner-decision'] !== 'string') fail('invalid-approved-responses')
    responses.push(raw as unknown as ApprovedResponse)
  }
  return responses
}

function held(fieldId: string, code: HeldCode, message: string): HeldField {
  return { 'field-id': fieldId, code, message }
}

export function proposeAnswers(snapshot: unknown, approvedResponses: unknown): AnswersResult {
  const fields = parseSnapshot(snapshot)
  const responses = parseResponses(approvedResponses)
  const byId = new Map(fields.map(f => [f.id, f]))
  const responseById = new Map(responses.map(r => [r['field-id'], r]))
  const answers: ProposedAnswer[] = []
  const heldFields: HeldField[] = []

  for (const field of fields) {
    const response = responseById.get(field.id)
    const cls = classifier(field)
    if (cls !== null) {
      if (field.required || response) {
        heldFields.push(held(field.id, cls, cls === 'legal-field'
          ? `legal field ${field.id} requires owner input`
          : `sensitive field ${field.id} requires owner input`))
      }
      continue
    }
    if (!SUPPORTED_TYPES.has(field.type)) {
      if (response) heldFields.push(held(field.id, 'unsupported-field-type', `unsupported field type ${field.type} for ${field.id}`))
      else if (field.required) heldFields.push(held(field.id, 'unanswered-required-field', `required field ${field.id} has no approved response`))
      continue
    }
    if (!response) {
      if (field.required) heldFields.push(held(field.id, 'unanswered-required-field', `required field ${field.id} has no approved response`))
      continue
    }
    if (response['owner-decision'] !== undefined && response['owner-decision'] !== 'approved') {
      heldFields.push(held(field.id, 'unapproved-response', `response for ${field.id} is not owner-approved`))
      continue
    }
    if (typeof response.source !== 'string' || !response.source) {
      heldFields.push(held(field.id, 'invalid-approved-response', `response for ${field.id} has no source`))
      continue
    }
    const value = response.value
    if (field.type === 'select' || field.type === 'radio') {
      if (typeof value !== 'string' || !field.options?.includes(value)) {
        heldFields.push(held(field.id, 'invalid-option', `value for ${field.id} is not a snapshot option`))
        continue
      }
    } else if (field.type === 'checkbox') {
      if (field.options) {
        if (typeof value !== 'string' || !field.options.includes(value)) {
          heldFields.push(held(field.id, 'invalid-option', `value for ${field.id} is not a snapshot option`))
          continue
        }
      } else if (typeof value !== 'boolean') {
        heldFields.push(held(field.id, 'invalid-value', `value for ${field.id} is not a boolean`))
        continue
      }
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        heldFields.push(held(field.id, 'invalid-value', `value for ${field.id} is not a number`))
        continue
      }
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') {
        heldFields.push(held(field.id, 'invalid-value', `value for ${field.id} is not a boolean`))
        continue
      }
    } else {
      if (typeof value !== 'string') {
        heldFields.push(held(field.id, 'invalid-value', `value for ${field.id} is not a string`))
        continue
      }
      if (!value.trim() && field.required) {
        heldFields.push(held(field.id, 'unanswered-required-field', `required field ${field.id} has an empty approved response`))
        continue
      }
    }
    answers.push({ 'field-id': field.id, value, source: response.source, 'owner-decision': 'approved' })
  }

  for (const response of responses) {
    if (!byId.has(response['field-id'])) {
      heldFields.push(held(response['field-id'], 'unsupported-field', `no snapshot field with id ${response['field-id']}`))
    }
  }

  if (heldFields.length > 0) return { status: 'held', answers, held: heldFields }
  return { status: 'ready', answers }
}
