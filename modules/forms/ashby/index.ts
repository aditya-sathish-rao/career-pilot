// W6-A: Ashby form reader. Models conditional questions and required state
// from an injected synthetic page snapshot; no network, browser or live
// Ashby call is made here. All input is untrusted and validated at this
// boundary; the returned snapshot is the trusted internal shape consumed
// by the shared form planner (W6-C / W6-P).
//
// Input page (canonical kebab-case keys):
//   provider (optional, must be 'ashby' when present)
//   posting-id: string
//   fields: array of {field-id, type, label, required?, options?, visible-when?}
//     visible-when: {field, equals} or {field, in: [...]} or null
//   answers: map of field-id to string
//
// Output snapshot fields carry: field-id, type, label, required (effective:
// active and declared-required), declared-required, active, visible-when,
// options [{option-id, label}]. A field is active only when it has no
// condition, or its parent field is itself active and the parent value
// matches.
//
// Stable error codes (Error.code): invalid-ashby-snapshot,
// duplicate-field-id, duplicate-option-id, unknown-condition-field,
// invalid-condition.

export type AshbyFieldType = 'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'file'

export type AshbyOption = {'option-id': string, label: string}

export type AshbyCondition =
  | {field: string, equals: string}
  | {field: string, in: string[]}

export type AshbyField = {
  'field-id': string
  type: AshbyFieldType
  label: string
  required: boolean
  'declared-required': boolean
  active: boolean
  'visible-when': AshbyCondition | null
  options: AshbyOption[]
}

export type AshbySnapshot = {
  provider: 'ashby'
  'posting-id': string
  fields: AshbyField[]
  'active-field-ids': string[]
  'required-field-ids': string[]
}

export type AshbyAssessment =
  | {status: 'reusable', reasons: [], 'newly-visible-field-ids': string[], 'posting-id': string}
  | {
      status: 'held'
      reasons: {code: string, message: string, 'field-id'?: string}[]
      'newly-visible-field-ids': string[]
      'posting-id': string
    }

type CodedError = Error & {code: string}

const FIELD_TYPES: AshbyFieldType[] = ['text', 'textarea', 'select', 'radio', 'checkbox', 'file']
const OPTION_TYPES = new Set(['select', 'radio'])

function fail(code: string, detail?: string): never {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseCondition(raw: unknown): AshbyCondition | null {
  if (raw === undefined || raw === null) return null
  if (!isRecord(raw)) fail('invalid-condition', 'condition must be an object')
  const field = text(raw.field)
  if (!field) fail('invalid-condition', 'condition.field must be a non-empty string')
  const hasEquals = 'equals' in raw && raw.equals !== undefined
  const hasIn = 'in' in raw && raw.in !== undefined
  if (hasEquals === hasIn) fail('invalid-condition', 'condition needs exactly one of equals/in')
  if (hasEquals) {
    if (typeof raw.equals !== 'string') fail('invalid-condition', 'condition.equals must be a string')
    return {field, equals: raw.equals}
  }
  if (!Array.isArray(raw.in) || raw.in.length === 0 || !raw.in.every(v => typeof v === 'string')) {
    fail('invalid-condition', 'condition.in must be a non-empty string array')
  }
  return {field, in: [...(raw.in as string[])]}
}

type ParsedField = {
  'field-id': string
  type: AshbyFieldType
  label: string
  'declared-required': boolean
  'visible-when': AshbyCondition | null
  options: AshbyOption[]
}

function parseFieldType(raw: unknown, id: string): AshbyFieldType {
  const type = text(raw)
  if (!FIELD_TYPES.includes(type as AshbyFieldType)) {
    fail('invalid-ashby-snapshot', `unsupported field type for ${id}`)
  }
  return type as AshbyFieldType
}

function parseFieldLabel(raw: unknown, id: string): string {
  const label = text(raw)
  if (!label) fail('invalid-ashby-snapshot', `field ${id} label must be a non-empty string`)
  return label
}

function parseOptions(rawOptions: unknown, id: string, type: AshbyFieldType, requireArray: boolean): AshbyOption[] {
  let rawList: unknown[]
  if (rawOptions === undefined || rawOptions === null) {
    if (requireArray) fail('invalid-ashby-snapshot', `field ${id} options must be an array`)
    rawList = []
  } else if (!Array.isArray(rawOptions)) {
    fail('invalid-ashby-snapshot', `field ${id} options must be an array`)
  } else {
    rawList = rawOptions
  }
  const options: AshbyOption[] = []
  const seen = new Set<string>()
  for (const option of rawList) {
    if (!isRecord(option)) fail('invalid-ashby-snapshot', `field ${id} option must be an object`)
    const optionId = text(option['option-id'])
    const optionLabel = text(option.label)
    if (!optionId || !optionLabel) fail('invalid-ashby-snapshot', `field ${id} option needs option-id and label`)
    if (seen.has(optionId)) fail('duplicate-option-id', optionId)
    seen.add(optionId)
    options.push({'option-id': optionId, label: optionLabel})
  }
  if (OPTION_TYPES.has(type) && options.length === 0) {
    fail('invalid-ashby-snapshot', `field ${id} of type ${type} needs options`)
  }
  return options
}

function parseField(raw: unknown): ParsedField {
  if (!isRecord(raw)) fail('invalid-ashby-snapshot', 'field must be an object')
  const id = text(raw['field-id'])
  if (!id) fail('invalid-ashby-snapshot', 'field-id must be a non-empty string')
  const type = parseFieldType(raw.type, id)
  const label = parseFieldLabel(raw.label, id)
  let declaredRequired = false
  if ('required' in raw && raw.required !== undefined) {
    if (typeof raw.required !== 'boolean') fail('invalid-ashby-snapshot', `field ${id} required must be boolean`)
    declaredRequired = raw.required
  }
  const options = parseOptions(raw.options, id, type, false)
  return {
    'field-id': id,
    type,
    label,
    'declared-required': declaredRequired,
    'visible-when': parseCondition(raw['visible-when']),
    options,
  }
}

function parseSnapshotField(raw: unknown): ParsedField & {active: boolean} {
  if (!isRecord(raw)) fail('invalid-ashby-snapshot', 'snapshot field must be an object')
  const id = text(raw['field-id'])
  if (!id) fail('invalid-ashby-snapshot', 'snapshot field-id must be a non-empty string')
  const type = parseFieldType(raw.type, id)
  const label = parseFieldLabel(raw.label, id)
  for (const key of ['required', 'declared-required', 'active'] as const) {
    if (typeof raw[key] !== 'boolean') {
      fail('invalid-ashby-snapshot', `snapshot field ${id} ${key} must be boolean`)
    }
  }
  if (!('visible-when' in raw) || raw['visible-when'] === undefined) {
    fail('invalid-ashby-snapshot', `snapshot field ${id} visible-when must be present`)
  }
  const options = parseOptions(raw.options, id, type, true)
  return {
    'field-id': id,
    type,
    label,
    'declared-required': raw['declared-required'] as boolean,
    'visible-when': parseCondition(raw['visible-when']),
    options,
    active: raw.active as boolean,
  }
}

function validateConditions<T extends ParsedField>(fields: T[]): Map<string, T> {
  const byId = new Map<string, T>()
  for (const field of fields) {
    if (byId.has(field['field-id'])) fail('duplicate-field-id', field['field-id'])
    byId.set(field['field-id'], field)
  }
  for (const field of fields) {
    const condition = field['visible-when']
    if (!condition) continue
    if (condition.field === field['field-id']) fail('invalid-condition', 'field cannot condition on itself')
    const parent = byId.get(condition.field)
    if (!parent) fail('unknown-condition-field', condition.field)
    if (parent.options.length > 0) {
      const allowed = new Set(parent.options.map(o => o['option-id']))
      const wanted = 'equals' in condition ? [condition.equals] : condition.in
      for (const value of wanted) {
        if (!allowed.has(value)) fail('invalid-condition', `${value} is not an option of ${condition.field}`)
      }
    }
  }
  const state = new Map<string, boolean>()
  const visit = (field: ParsedField): void => {
    const done = state.get(field['field-id'])
    if (done === true) return
    if (done === false) fail('invalid-condition', 'condition cycle')
    state.set(field['field-id'], false)
    const condition = field['visible-when']
    if (condition) visit(byId.get(condition.field) as ParsedField)
    state.set(field['field-id'], true)
  }
  for (const field of fields) visit(field)
  return byId
}

// A snapshot previously produced by readAshby is accepted so
// assessAshbySnapshot can compare it against a fresh raw page.
function isSnapshot(input: Record<string, unknown>): boolean {
  if ('active-field-ids' in input || 'required-field-ids' in input) return true
  return Array.isArray(input.fields)
    && input.fields.some(f => isRecord(f) && ('active' in f || 'declared-required' in f))
}

function cloneSnapshot(input: Record<string, unknown>): AshbySnapshot {
  const postingId = text(input['posting-id'])
  if (!postingId) fail('invalid-ashby-snapshot', 'posting-id must be a non-empty string')
  if (!Array.isArray(input.fields)) fail('invalid-ashby-snapshot', 'fields must be an array')
  if (!Array.isArray(input['active-field-ids'])) {
    fail('invalid-ashby-snapshot', 'active-field-ids must be an array')
  }
  if (!input['active-field-ids'].every(id => typeof id === 'string')) {
    fail('invalid-ashby-snapshot', 'active-field-ids must contain strings')
  }
  const parsed = input.fields.map(raw => parseSnapshotField(raw))
  const byId = validateConditions(parsed)
  for (const field of parsed) {
    const condition = field['visible-when']
    if (!condition) {
      if (!field.active) fail('invalid-ashby-snapshot', `unconditional field ${field['field-id']} must be active`)
    } else if (field.active && !(byId.get(condition.field) as ParsedField & {active: boolean}).active) {
      fail('invalid-ashby-snapshot', `field ${field['field-id']} cannot be active while its parent is inactive`)
    }
  }
  const fields: AshbyField[] = parsed.map(field => ({
    'field-id': field['field-id'],
    type: field.type,
    label: field.label,
    required: field.active && field['declared-required'],
    'declared-required': field['declared-required'],
    active: field.active,
    'visible-when': field['visible-when'] ? structuredClone(field['visible-when']) : null,
    options: field.options.map(o => ({...o})),
  }))
  return {
    provider: 'ashby',
    'posting-id': postingId,
    fields,
    'active-field-ids': fields.filter(f => f.active).map(f => f['field-id']),
    'required-field-ids': fields.filter(f => f.required).map(f => f['field-id']),
  }
}

export function readAshby(input: unknown): AshbySnapshot {
  if (!isRecord(input)) fail('invalid-ashby-snapshot', 'page must be an object')
  if (input.provider !== undefined && text(input.provider) !== 'ashby') {
    fail('invalid-ashby-snapshot', 'provider must be ashby')
  }
  if (isSnapshot(input)) return cloneSnapshot(input)

  const postingId = text(input['posting-id'])
  if (!postingId) fail('invalid-ashby-snapshot', 'posting-id must be a non-empty string')
  if (!Array.isArray(input.fields)) fail('invalid-ashby-snapshot', 'fields must be an array')

  const parsed = input.fields.map(raw => parseField(raw))
  const byId = validateConditions(parsed)

  const rawAnswers = input.answers
  const answers: Record<string, string> = {}
  if (rawAnswers !== undefined && rawAnswers !== null) {
    if (!isRecord(rawAnswers)) fail('invalid-ashby-snapshot', 'answers must be an object')
    for (const [key, value] of Object.entries(rawAnswers)) {
      if (!byId.has(key)) fail('invalid-ashby-snapshot', `answer for unknown field ${key}`)
      if (typeof value !== 'string') fail('invalid-ashby-snapshot', `answer for ${key} must be a string`)
      answers[key] = value
    }
  }

  // Active = no condition, or parent active and parent value matches.
  const activeMemo = new Map<string, boolean>()
  const isActive = (field: ParsedField): boolean => {
    const memoized = activeMemo.get(field['field-id'])
    if (memoized !== undefined) return memoized
    let active = true
    const condition = field['visible-when']
    if (condition) {
      const parent = byId.get(condition.field) as ParsedField
      const parentValue = answers[condition.field]
      const wanted = 'equals' in condition ? [condition.equals] : condition.in
      active = isActive(parent) && parentValue !== undefined && wanted.includes(parentValue)
    }
    activeMemo.set(field['field-id'], active)
    return active
  }

  const fields: AshbyField[] = parsed.map(field => {
    const active = isActive(field)
    return {
      'field-id': field['field-id'],
      type: field.type,
      label: field.label,
      required: active && field['declared-required'],
      'declared-required': field['declared-required'],
      active,
      'visible-when': field['visible-when'] ? structuredClone(field['visible-when']) : null,
      options: field.options.map(o => ({...o})),
    }
  })

  return {
    provider: 'ashby',
    'posting-id': postingId,
    fields,
    'active-field-ids': fields.filter(f => f.active).map(f => f['field-id']),
    'required-field-ids': fields.filter(f => f.required).map(f => f['field-id']),
  }
}

// Compare a previously approved snapshot/page with a current one. A field
// that was inactive (or absent) and is now active is a newly visible
// question: a prior approval never covered it, so the result is held with
// code newly-visible-question and fresh review is required. A posting
// change likewise holds with posting-changed. Identical active sets are
// reusable (deterministic replay).
export function assessAshbySnapshot(previous: unknown, current: unknown): AshbyAssessment {
  const before = readAshby(previous)
  const after = readAshby(current)
  const reasons: {code: string, message: string, 'field-id'?: string}[] = []
  if (before['posting-id'] !== after['posting-id']) {
    reasons.push({
      code: 'posting-changed',
      message: `posting changed from ${before['posting-id']} to ${after['posting-id']}`,
    })
  }
  const beforeActive = new Set(before['active-field-ids'])
  const newlyVisible = after['active-field-ids'].filter(id => !beforeActive.has(id))
  for (const id of newlyVisible) {
    reasons.push({
      code: 'newly-visible-question',
      message: `question ${id} became visible and was not covered by the prior approval`,
      'field-id': id,
    })
  }
  if (reasons.length > 0) {
    return {status: 'held', reasons, 'newly-visible-field-ids': newlyVisible, 'posting-id': after['posting-id']}
  }
  return {status: 'reusable', reasons: [], 'newly-visible-field-ids': [], 'posting-id': after['posting-id']}
}

export function requiresFreshReview(previous: unknown, current: unknown): boolean {
  return assessAshbySnapshot(previous, current).status === 'held'
}
