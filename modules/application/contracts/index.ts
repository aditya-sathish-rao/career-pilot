// W5-C: v2 application-kit contracts at the application boundary.
// All records are untrusted input; validation lives here, at the boundary.
// Existing v1 interfaces (contracts/v1.ts) are untouched.
//
// Stable error codes (carried on Error.code):
//   extra-field, invalid-record, unknown-schema-version,
//   dangling-fact-id, dangling-requirement-id, unsupported-value
import {createHash} from 'node:crypto'

export type CodedError = Error & {code: string}

function makeError(code: string, detail?: string): CodedError {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  return error
}

function fail(code: string, detail?: string): never {
  throw makeError(code, detail)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.length > 0)
}

// Exact-key check: every required key present, no key outside the allowed set.
function checkKeys(record: Record<string, unknown>, required: string[], allowed: string[] = required): void {
  for (const key of required) {
    if (!(key in record)) fail('invalid-record', `missing field ${key}`)
  }
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) fail('extra-field', key)
  }
}

function nonEmptyString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) fail('invalid-record', 'expected non-empty string')
  return value
}

function safeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail('invalid-record', 'expected safe integer')
  return value
}

// --- Hold reasons -----------------------------------------------------------

export type HoldReason = {code: string, message: string}

const HOLD_CODE = /^[a-z0-9]+(-[a-z0-9]+)*$/

export function parseHoldReason(input: unknown): HoldReason {
  if (!isRecord(input)) fail('invalid-record', 'hold reason must be an object')
  checkKeys(input, ['code', 'message'])
  const code = nonEmptyString(input.code)
  if (!HOLD_CODE.test(code)) fail('invalid-record', `bad hold code ${code}`)
  const message = nonEmptyString(input.message)
  return {code, message}
}

function parseReasons(value: unknown): HoldReason[] {
  if (!Array.isArray(value) || value.length === 0) fail('invalid-record', 'held result needs at least one reason')
  return value.map(parseHoldReason)
}

// --- Stage results (discriminated ready | held) ----------------------------

export type RequirementsResult =
  | {status: 'ready', items: Requirement[]}
  | {status: 'held', reasons: HoldReason[]}

export type SelectionResult =
  | {status: 'ready', items: SelectionItem[]}
  | {status: 'held', reasons: HoldReason[]}

export type DraftResult =
  | {status: 'ready', claims: Claim[]}
  | {status: 'held', reasons: HoldReason[]}

export type AnswersResult =
  | {status: 'ready', answers: Answer[]}
  | {status: 'held', reasons: HoldReason[]}

export type Requirement = {
  id: string
  'source-range': {start: number, end: number}
  text: string
  required: boolean
}

export type SelectionItem = {'requirement-id': string, 'fact-ids': string[], gaps: string[]}
export type Claim = {text: string, 'fact-ids': string[]}
export type Answer = {'field-id': string, value: string, source: string, 'owner-decision': 'approved' | 'needs-owner'}
export type Fact = {id: string, text: string}

export type Kit = {
  'schema-version': 2
  'job-id': string
  'pdf-sha256': string
  facts: Fact[]
  requirements: RequirementsResult
  selection: SelectionResult
  draft: DraftResult
  answers: AnswersResult
}

// Optional cross-reference context for standalone stage parsing.
// parseKit supplies these from the kit itself; standalone callers pass arrays.
export type FactContext = {'fact-ids'?: string[]}
export type SelectionContext = {'requirement-ids'?: string[], 'fact-ids'?: string[]}

function contextIds(context: FactContext | SelectionContext | undefined, key: 'fact-ids' | 'requirement-ids'): Set<string> | null {
  if (!context || !(key in context) || context[key] === undefined) return null
  const ids = context[key] as string[]
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) fail('invalid-record', `context ${key} must be a string array`)
  return new Set(ids)
}

function checkFactIds(ids: string[], known: Set<string> | null): void {
  if (!known) return
  for (const id of ids) {
    if (!known.has(id)) fail('dangling-fact-id', id)
  }
}

function stageStatus(input: Record<string, unknown>): 'ready' | 'held' {
  if (input.status === 'ready' || input.status === 'held') return input.status
  fail('invalid-record', 'status must be ready or held')
}

export function parseRequirements(input: unknown): RequirementsResult {
  if (!isRecord(input)) fail('invalid-record', 'requirements must be an object')
  const status = stageStatus(input)
  if (status === 'held') {
    checkKeys(input, ['status', 'reasons'])
    return {status: 'held', reasons: parseReasons(input.reasons)}
  }
  checkKeys(input, ['status', 'items'])
  if (!Array.isArray(input.items)) fail('invalid-record', 'items must be an array')
  const seen = new Set<string>()
  const items = input.items.map(item => {
    if (!isRecord(item)) fail('invalid-record', 'requirement must be an object')
    checkKeys(item, ['id', 'source-range', 'text', 'required'])
    const id = nonEmptyString(item.id)
    if (seen.has(id)) fail('invalid-record', `duplicate requirement id ${id}`)
    seen.add(id)
    if (!isRecord(item['source-range'])) fail('invalid-record', 'source-range must be an object')
    checkKeys(item['source-range'], ['start', 'end'])
    const start = safeInt(item['source-range'].start)
    const end = safeInt(item['source-range'].end)
    if (start < 0 || end < start) fail('invalid-record', 'source-range must satisfy 0 <= start <= end')
    if (typeof item.required !== 'boolean') fail('invalid-record', 'required must be a boolean')
    return {id, 'source-range': {start, end}, text: nonEmptyString(item.text), required: item.required}
  })
  return {status: 'ready', items}
}

export function parseSelection(input: unknown, context?: SelectionContext): SelectionResult {
  if (!isRecord(input)) fail('invalid-record', 'selection must be an object')
  const status = stageStatus(input)
  if (status === 'held') {
    checkKeys(input, ['status', 'reasons'])
    return {status: 'held', reasons: parseReasons(input.reasons)}
  }
  checkKeys(input, ['status', 'items'])
  if (!Array.isArray(input.items)) fail('invalid-record', 'items must be an array')
  const knownRequirements = contextIds(context, 'requirement-ids')
  const knownFacts = contextIds(context, 'fact-ids')
  const seen = new Set<string>()
  const items = input.items.map(item => {
    if (!isRecord(item)) fail('invalid-record', 'selection item must be an object')
    checkKeys(item, ['requirement-id', 'fact-ids', 'gaps'])
    const requirementId = nonEmptyString(item['requirement-id'])
    if (seen.has(requirementId)) fail('invalid-record', `duplicate requirement-id ${requirementId}`)
    seen.add(requirementId)
    if (knownRequirements && !knownRequirements.has(requirementId)) fail('dangling-requirement-id', requirementId)
    if (!isStringArray(item['fact-ids'])) fail('invalid-record', 'fact-ids must be a non-empty-string array')
    if (new Set(item['fact-ids']).size !== item['fact-ids'].length) fail('invalid-record', 'duplicate fact-id in item')
    checkFactIds(item['fact-ids'], knownFacts)
    if (!isStringArray(item.gaps)) fail('invalid-record', 'gaps must be a non-empty-string array')
    return {'requirement-id': requirementId, 'fact-ids': [...item['fact-ids']], gaps: [...item.gaps]}
  })
  return {status: 'ready', items}
}

export function parseDraft(input: unknown, context?: FactContext): DraftResult {
  if (!isRecord(input)) fail('invalid-record', 'draft must be an object')
  const status = stageStatus(input)
  if (status === 'held') {
    checkKeys(input, ['status', 'reasons'])
    return {status: 'held', reasons: parseReasons(input.reasons)}
  }
  checkKeys(input, ['status', 'claims'])
  if (!Array.isArray(input.claims)) fail('invalid-record', 'claims must be an array')
  const knownFacts = contextIds(context, 'fact-ids')
  const claims = input.claims.map(claim => {
    if (!isRecord(claim)) fail('invalid-record', 'claim must be an object')
    checkKeys(claim, ['text', 'fact-ids'])
    const text = nonEmptyString(claim.text)
    if (!isStringArray(claim['fact-ids']) || claim['fact-ids'].length === 0) fail('invalid-record', 'claim needs at least one fact-id')
    checkFactIds(claim['fact-ids'], knownFacts)
    return {text, 'fact-ids': [...claim['fact-ids']]}
  })
  return {status: 'ready', claims}
}

const OWNER_DECISIONS = new Set(['approved', 'needs-owner'])

export function parseAnswers(input: unknown, context?: FactContext): AnswersResult {
  if (!isRecord(input)) fail('invalid-record', 'answers must be an object')
  const status = stageStatus(input)
  if (status === 'held') {
    checkKeys(input, ['status', 'reasons'])
    return {status: 'held', reasons: parseReasons(input.reasons)}
  }
  checkKeys(input, ['status', 'answers'])
  if (!Array.isArray(input.answers)) fail('invalid-record', 'answers must be an array')
  const knownFacts = contextIds(context, 'fact-ids')
  const seen = new Set<string>()
  const answers = input.answers.map(answer => {
    if (!isRecord(answer)) fail('invalid-record', 'answer must be an object')
    checkKeys(answer, ['field-id', 'value', 'source', 'owner-decision'])
    const fieldId = nonEmptyString(answer['field-id'])
    if (seen.has(fieldId)) fail('invalid-record', `duplicate field-id ${fieldId}`)
    seen.add(fieldId)
    const source = nonEmptyString(answer.source)
    checkFactIds([source], knownFacts)
    if (typeof answer['owner-decision'] !== 'string' || !OWNER_DECISIONS.has(answer['owner-decision'])) {
      fail('invalid-record', 'owner-decision must be approved or needs-owner')
    }
    return {
      'field-id': fieldId,
      value: nonEmptyString(answer.value),
      source,
      'owner-decision': answer['owner-decision'] as 'approved' | 'needs-owner',
    }
  })
  return {status: 'ready', answers}
}

// --- Whole kit --------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/

export function parseKit(input: unknown): Kit {
  if (!isRecord(input)) fail('invalid-record', 'kit must be an object')
  if (!('schema-version' in input)) fail('invalid-record', 'missing field schema-version')
  if (typeof input['schema-version'] !== 'number' || !Number.isSafeInteger(input['schema-version'])) {
    fail('invalid-record', 'schema-version must be a safe integer')
  }
  if (input['schema-version'] !== 2) fail('unknown-schema-version', String(input['schema-version']))
  checkKeys(input, ['schema-version', 'job-id', 'pdf-sha256', 'facts', 'requirements', 'selection', 'draft', 'answers'])
  const jobId = nonEmptyString(input['job-id'])
  if (typeof input['pdf-sha256'] !== 'string' || !HEX64.test(input['pdf-sha256'])) {
    fail('invalid-record', 'pdf-sha256 must be 64 lowercase hex characters')
  }
  if (!Array.isArray(input.facts)) fail('invalid-record', 'facts must be an array')
  const factIds = new Set<string>()
  const facts = input.facts.map(fact => {
    if (!isRecord(fact)) fail('invalid-record', 'fact must be an object')
    checkKeys(fact, ['id', 'text'])
    const id = nonEmptyString(fact.id)
    if (factIds.has(id)) fail('invalid-record', `duplicate fact id ${id}`)
    factIds.add(id)
    return {id, text: nonEmptyString(fact.text)}
  })
  const requirements = parseRequirements(input.requirements)
  const requirementIds = requirements.status === 'ready' ? requirements.items.map(item => item.id) : undefined
  const selection = parseSelection(input.selection, {'requirement-ids': requirementIds, 'fact-ids': [...factIds]})
  const draft = parseDraft(input.draft, {'fact-ids': [...factIds]})
  const answers = parseAnswers(input.answers, {'fact-ids': [...factIds]})
  return {
    'schema-version': 2,
    'job-id': jobId,
    'pdf-sha256': input['pdf-sha256'],
    facts,
    requirements,
    selection,
    draft,
    answers,
  }
}

// --- Canonical JSON and digest ----------------------------------------------

// Volatile display keys excluded from the digest (removed recursively).
const VOLATILE_KEYS = new Set(['display-timestamp', 'created-at', 'updated-at', 'timestamp', 'at'])

function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatile)
  if (isRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (!VOLATILE_KEYS.has(key)) out[key] = stripVolatile(entry)
    }
    return out
  }
  return value
}

// Canonical JSON: recursively sorted object keys, preserved array order.
// Numbers must be finite safe integers; any other value kind is rejected
// with code unsupported-value rather than coerced.
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) fail('unsupported-value', String(value))
    return String(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  fail('unsupported-value', typeof value)
}

// SHA-256 over UTF-8 canonical JSON of the validated v2 kit, with volatile
// display timestamps excluded before validation and hashing. The explicit
// schema-version is part of the hashed record. Returns lowercase hex.
export function digestKit(input: unknown): string {
  const stripped = stripVolatile(input)
  const kit = parseKit(stripped)
  return createHash('sha256').update(canonicalJson(kit), 'utf8').digest('hex')
}
