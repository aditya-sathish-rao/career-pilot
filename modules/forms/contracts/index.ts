// W6-C: form snapshot contracts at the provider boundary.
// All snapshots are untrusted input; validation lives here, at the boundary.
// Provider readers (W6-G/L/A) produce these records; downstream planning
// (W6-P) consumes only parsed values. No browser or provider code lives here.
//
// Stable error codes (carried on Error.code):
//   extra-field, invalid-record, unknown-schema-version,
//   unsupported-provider, unsupported-required-field,
//   duplicate-field-id, duplicate-option-id,
//   dangling-field-id, dangling-option-id, unsupported-value
import {createHash} from 'node:crypto'

export type CodedError = Error & {code: string}

function fail(code: string, detail?: string): never {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function checkKeys(record: Record<string, unknown>, required: string[]): void {
  for (const key of required) {
    if (!(key in record)) fail('invalid-record', `missing field ${key}`)
  }
  for (const key of Object.keys(record)) {
    if (!required.includes(key)) fail('extra-field', key)
  }
}

function nonEmptyString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) fail('invalid-record', 'expected non-empty string')
  return value
}

export const PROVIDERS = ['greenhouse', 'lever', 'ashby'] as const
export type Provider = (typeof PROVIDERS)[number]

export const SUPPORTED_FIELD_TYPES = [
  'text', 'textarea', 'email', 'url', 'phone', 'number', 'date',
  'select', 'radio', 'multiselect', 'checkbox', 'file',
] as const
export type SupportedFieldType = (typeof SUPPORTED_FIELD_TYPES)[number]

const CHOICE_TYPES = new Set(['select', 'radio', 'multiselect'])

export type FormOption = {id: string, label: string}
export type VisibleCondition = {'field-id': string, 'option-id': string}
export type FormField = {
  id: string
  type: string
  label: string
  required: boolean
  'visible-when': VisibleCondition | null
  options: FormOption[]
}
export type FormSnapshot = {
  'schema-version': 1
  provider: Provider
  'job-id': string
  fields: FormField[]
}

function parseOptions(value: unknown, type: string): FormOption[] {
  if (!Array.isArray(value)) fail('invalid-record', 'options must be an array')
  const seen = new Set<string>()
  const options: FormOption[] = []
  for (let i = 0; i < value.length; i += 1) {
    const option = value[i]
    if (!isRecord(option)) fail('invalid-record', 'option must be an object')
    checkKeys(option, ['id', 'label'])
    const id = nonEmptyString(option.id)
    if (seen.has(id)) fail('duplicate-option-id', id)
    seen.add(id)
    options.push({id, label: nonEmptyString(option.label)})
  }
  if (CHOICE_TYPES.has(type) && options.length === 0) {
    fail('invalid-record', `choice field type ${type} needs at least one option`)
  }
  if (!CHOICE_TYPES.has(type) && options.length > 0) {
    fail('invalid-record', `field type ${type} must not carry options`)
  }
  return options
}

function parseVisibleWhen(value: unknown): VisibleCondition | null {
  if (value === null) return null
  if (!isRecord(value)) fail('invalid-record', 'visible-when must be null or an object')
  checkKeys(value, ['field-id', 'option-id'])
  return {'field-id': nonEmptyString(value['field-id']), 'option-id': nonEmptyString(value['option-id'])}
}

function parseField(raw: unknown, seen: Set<string>): FormField {
  if (!isRecord(raw)) fail('invalid-record', 'field must be an object')
  checkKeys(raw, ['id', 'type', 'label', 'required', 'visible-when', 'options'])
  const id = nonEmptyString(raw.id)
  if (seen.has(id)) fail('duplicate-field-id', id)
  seen.add(id)
  const type = nonEmptyString(raw.type)
  if (typeof raw.required !== 'boolean') fail('invalid-record', 'required must be a boolean')
  // Unsupported types are never coerced: a required unsupported field stops
  // the whole snapshot; an optional one is preserved verbatim for a later
  // planner to ignore.
  if (!(SUPPORTED_FIELD_TYPES as readonly string[]).includes(type) && raw.required) {
    fail('unsupported-required-field', `${id}: ${type}`)
  }
  return {
    id,
    type,
    label: nonEmptyString(raw.label),
    required: raw.required,
    'visible-when': parseVisibleWhen(raw['visible-when']),
    options: parseOptions(raw.options, type),
  }
}

function checkVisibleConditions(fields: FormField[]): void {
  const byId = new Map(fields.map(f => [f.id, f]))
  for (const field of fields) {
    const cond = field['visible-when']
    if (!cond) continue
    if (cond['field-id'] === field.id) fail('invalid-record', `field ${field.id} visible-when itself`)
    const target = byId.get(cond['field-id'])
    if (!target) fail('dangling-field-id', cond['field-id'])
    if (!target.options.some(o => o.id === cond['option-id'])) {
      fail('dangling-option-id', `${cond['field-id']}: ${cond['option-id']}`)
    }
  }
  // Reject visible-when cycles (A when B, B when A) iteratively.
  for (const field of fields) {
    const visited = new Set<string>()
    let current: FormField | undefined = field
    while (current && current['visible-when']) {
      if (visited.has(current.id)) fail('invalid-record', `visible-when cycle at ${current.id}`)
      visited.add(current.id)
      current = byId.get(current['visible-when']['field-id'])
    }
  }
}

export function parseForm(input: unknown): FormSnapshot {
  if (!isRecord(input)) fail('invalid-record', 'form snapshot must be an object')
  if (!('schema-version' in input)) fail('invalid-record', 'missing field schema-version')
  if (typeof input['schema-version'] !== 'number' || !Number.isSafeInteger(input['schema-version'])) {
    fail('invalid-record', 'schema-version must be a safe integer')
  }
  if (input['schema-version'] !== 1) fail('unknown-schema-version', String(input['schema-version']))
  checkKeys(input, ['schema-version', 'provider', 'job-id', 'fields'])
  if (typeof input.provider !== 'string' || input.provider.length === 0) {
    fail('invalid-record', 'provider must be a non-empty string')
  }
  if (!(PROVIDERS as readonly string[]).includes(input.provider)) {
    fail('unsupported-provider', input.provider)
  }
  const jobId = nonEmptyString(input['job-id'])
  const rawFields = input.fields
  if (!Array.isArray(rawFields)) fail('invalid-record', 'fields must be an array')
  const seen = new Set<string>()
  const fields: FormField[] = []
  for (let i = 0; i < rawFields.length; i += 1) {
    fields.push(parseField(rawFields[i], seen))
  }
  checkVisibleConditions(fields)
  return {
    'schema-version': 1,
    provider: input.provider as Provider,
    'job-id': jobId,
    fields,
  }
}

/** Canonical JSON: recursively sorted keys, preserved array order; accepts JSON primitives, dense arrays and plain records; numbers must be finite safe integers. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) fail('unsupported-value', String(value))
    return String(value)
  }
  if (Array.isArray(value)) {
    const items: string[] = []
    for (let i = 0; i < value.length; i += 1) items.push(canonicalJson(value[i]))
    return `[${items.join(',')}]`
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  fail('unsupported-value', typeof value)
}

/** SHA-256 hex over the canonical JSON of the validated snapshot. */
export function digestForm(input: unknown): string {
  const snapshot = parseForm(input)
  return createHash('sha256').update(canonicalJson(snapshot), 'utf8').digest('hex')
}
