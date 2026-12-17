// W6-A: Ashby form reader. Models conditional questions and required state
// from an injected synthetic page snapshot; no network, browser or live
// Ashby call is made here. All input is untrusted and validated at this
// boundary; the returned snapshot is the trusted internal shape consumed
// by the shared form planner (W6-C / W6-P).
//
// Input page (kebab-case keys; camelCase aliases accepted):
//   provider (optional, must be 'ashby' when present)
//   posting-id: string (alias postingId)
//   fields: array of {id, type, label, required?, options?, condition?}
//     condition: {field, equals} or {field, in: [...]} or null (alias visible-when)
//   values: map of field-id to string (aliases answers, selections)
//
// Output snapshot fields carry: field-id, type, label, required (effective:
// active and declared-required), declared-required, active, visible-when,
// options [{id, label}]. A field is active only when it has no condition,
// or its parent field is itself active and the parent value matches.
//
// Stable error codes (Error.code): invalid-ashby-snapshot,
// duplicate-field-id, duplicate-option-id, unknown-condition-field,
// invalid-condition.

export type AshbyFieldType = 'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'file'

export type AshbyOption = {id: string, label: string}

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

function firstString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = text(record[key])
    if (value) return value
  }
  return ''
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

function parseField(raw: unknown): ParsedField {
  if (!isRecord(raw)) fail('invalid-ashby-snapshot', 'field must be an object')
  const id = firstString(raw, ['id', 'field-id', 'fieldId'])
  if (!id) fail('invalid-ashby-snapshot', 'field id must be a non-empty string')
  const type = text(raw.type)
  if (!FIELD_TYPES.includes(type as AshbyFieldType)) {
    fail('invalid-ashby-snapshot', `unsupported field type for ${id}`)
  }
  const label = text(raw.label)
  if (!label) fail('invalid-ashby-snapshot', `field ${id} label must be a non-empty string`)
  let declaredRequired = false
  if ('required' in raw && raw.required !== undefined) {
    if (typeof raw.required !== 'boolean') fail('invalid-ashby-snapshot', `field ${id} required must be boolean`)
    declaredRequired = raw.required
  }
  const options: AshbyOption[] = []
  if (raw.options !== undefined && raw.options !== null) {
    if (!Array.isArray(raw.options)) fail('invalid-ashby-snapshot', `field ${id} options must be an array`)
    const seenOptions = new Set<string>()
    for (const option of raw.options) {
      if (!isRecord(option)) fail('invalid-ashby-snapshot', `field ${id} option must be an object`)
      const optionId = firstString(option, ['id', 'option-id', 'optionId'])
      const optionLabel = text(option.label)
      if (!optionId || !optionLabel) fail('invalid-ashby-snapshot', `field ${id} option needs id and label`)
      if (seenOptions.has(optionId)) fail('duplicate-option-id', optionId)
      seenOptions.add(optionId)
      options.push({id: optionId, label: optionLabel})
    }
  }
  if (OPTION_TYPES.has(type) && options.length === 0) {
    fail('invalid-ashby-snapshot', `field ${id} of type ${type} needs options`)
  }
  const conditionRaw = raw.condition !== undefined ? raw.condition : (raw['visible-when'] !== undefined ? raw['visible-when'] : raw.visibleWhen)
  return {
    'field-id': id,
    type: type as AshbyFieldType,
    label,
    'declared-required': declaredRequired,
    'visible-when': parseCondition(conditionRaw),
    options,
  }
}

// A snapshot previously produced by readAshby is accepted as-is (deep cloned)
// so assessAshbySnapshot can compare it against a fresh raw page.
function isSnapshot(input: Record<string, unknown>): boolean {
  return Array.isArray(input.fields)
    && Array.isArray(input['active-field-ids'])
    && input.fields.length > 0
    && input.fields.every(f => isRecord(f) && 'field-id' in f && 'visible-when' in f)
}

function cloneSnapshot(input: Record<string, unknown>): AshbySnapshot {
  // Rebuild through the raw path would lose entered values, so copy the
  // already-normalized fields verbatim after a light shape check.
  const postingId = firstString(input, ['posting-id', 'postingId'])
  if (!postingId) fail('invalid-ashby-snapshot', 'posting-id must be a non-empty string')
  const fields = (input.fields as unknown[]).map(raw => {
    if (!isRecord(raw)) fail('invalid-ashby-snapshot', 'snapshot field must be an object')
    return {
      'field-id': firstString(raw, ['field-id', 'id']),
      type: raw.type as AshbyFieldType,
      label: text(raw.label),
      required: raw.required === true,
      'declared-required': raw['declared-required'] === true,
      active: raw.active === true,
      'visible-when': (raw['visible-when'] ?? null) as AshbyCondition | null,
      options: Array.isArray(raw.options) ? (raw.options as AshbyOption[]).map(o => ({id: o.id, label: o.label})) : [],
    } as AshbyField
  })
  if (fields.some(f => !f['field-id'] || !FIELD_TYPES.includes(f.type) || !f.label)) {
    fail('invalid-ashby-snapshot', 'snapshot field is malformed')
  }
  return {
    provider: 'ashby',
    'posting-id': postingId,
    fields: structuredClone(fields),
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

  const postingId = firstString(input, ['posting-id', 'postingId', 'posting_id'])
  if (!postingId) fail('invalid-ashby-snapshot', 'posting-id must be a non-empty string')
  if (!Array.isArray(input.fields)) fail('invalid-ashby-snapshot', 'fields must be an array')

  const parsed: ParsedField[] = []
  const byId = new Map<string, ParsedField>()
  for (const raw of input.fields) {
    const field = parseField(raw)
    if (byId.has(field['field-id'])) fail('duplicate-field-id', field['field-id'])
    byId.set(field['field-id'], field)
    parsed.push(field)
  }

  // Validate conditions after all fields are known (parent may follow child).
  for (const field of parsed) {
    const condition = field['visible-when']
    if (!condition) continue
    if (condition.field === field['field-id']) fail('invalid-condition', 'field cannot condition on itself')
    const parent = byId.get(condition.field)
    if (!parent) fail('unknown-condition-field', condition.field)
    if (parent.options.length > 0) {
      const allowed = new Set(parent.options.map(o => o.id))
      const wanted = 'equals' in condition ? [condition.equals] : condition.in
      for (const value of wanted) {
        if (!allowed.has(value)) fail('invalid-condition', `${value} is not an option of ${condition.field}`)
      }
    }
  }

  const rawValues = input.values !== undefined ? input.values : (input.answers !== undefined ? input.answers : input.selections)
  const values: Record<string, string> = {}
  if (rawValues !== undefined && rawValues !== null) {
    if (!isRecord(rawValues)) fail('invalid-ashby-snapshot', 'values must be an object')
    for (const [key, value] of Object.entries(rawValues)) {
      if (!byId.has(key)) fail('invalid-ashby-snapshot', `value for unknown field ${key}`)
      if (typeof value !== 'string') fail('invalid-ashby-snapshot', `value for ${key} must be a string`)
      values[key] = value
    }
  }

  // Active = no condition, or parent active and parent value matches.
  // Cycles in the condition graph are malformed snapshots.
  const activeMemo = new Map<string, boolean>()
  const visiting = new Set<string>()
  const isActive = (field: ParsedField): boolean => {
    const memoized = activeMemo.get(field['field-id'])
    if (memoized !== undefined) return memoized
    if (visiting.has(field['field-id'])) fail('invalid-condition', 'condition cycle')
    visiting.add(field['field-id'])
    let active = true
    const condition = field['visible-when']
    if (condition) {
      const parent = byId.get(condition.field) as ParsedField
      const parentValue = values[condition.field]
      const wanted = 'equals' in condition ? [condition.equals] : condition.in
      active = isActive(parent) && parentValue !== undefined && wanted.includes(parentValue)
    }
    visiting.delete(field['field-id'])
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
