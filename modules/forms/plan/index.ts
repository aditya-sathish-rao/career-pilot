// W6-P: shared pure planner for assisted application forms.
// planFill(snapshot, approvedKit[, proposed]) emits only approved field
// assignments and hashes of approved files. It never plans a submission
// action and rejects unapproved values instead of planning them. All input
// is untrusted: snapshots are accepted only through the W6-C parser and
// kits only through the W5-C parser, so this module re-validates nothing
// those boundaries already proved. No browser, provider reader or pipeline
// code lives here; the planner is pure and deterministic.
//
// Stable error codes (carried on Error.code), in addition to every code
// from the W6-C and W5-C parsers:
//   job-id-mismatch, kit-not-ready, unapproved-value, unknown-field,
//   unsupported-field, field-not-visible, duplicate-field-assignment,
//   invalid-proposed-operation, unsupported-operation,
//   submission-action-rejected
import {digestForm, parseForm, SUPPORTED_FIELD_TYPES} from '../contracts/index.ts'
import type {FormField, FormSnapshot, Provider} from '../contracts/index.ts'
import {parseKit} from '../../application/contracts/index.ts'
import type {Kit} from '../../application/contracts/index.ts'

export type CodedError = Error & {code: string}

function fail(code: string, detail?: string): never {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(record: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(record).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

export type FillOperation = {kind: 'fill', 'field-id': string, value: string}
export type UploadOperation = {kind: 'upload', 'field-id': string, 'file-sha256': string}
export type PlannedOperation = FillOperation | UploadOperation

export type ExpectedField = {'field-id': string, 'option-ids': string[]}

export type FillPlan = {
  'schema-version': 1
  'job-id': string
  provider: Provider
  'snapshot-digest': string
  'file-sha256': string
  'expected-fields': ExpectedField[]
  operations: PlannedOperation[]
}

const SUPPORTED_TYPES = new Set<string>(SUPPORTED_FIELD_TYPES)
const CHOICE_TYPES = new Set(['select', 'radio', 'multiselect'])

function isSubmissionType(type: string): boolean {
  return type === 'submit' || type === 'button' || type.includes('submit')
}

function isSubmissionKind(kind: string): boolean {
  return kind === 'submit' || kind.includes('submit')
}

// A field is visible when it has no condition, or when the field it depends
// on is itself visible and its approved answer selects the required option.
function visibleFields(snapshot: FormSnapshot, approvedValues: Map<string, string>): Set<string> {
  const byId = new Map(snapshot.fields.map(field => [field.id, field]))
  const memo = new Map<string, boolean>()
  const visiting = new Set<string>()
  const isVisible = (field: FormField): boolean => {
    const cached = memo.get(field.id)
    if (cached !== undefined) return cached
    if (visiting.has(field.id)) return false
    visiting.add(field.id)
    const condition = field['visible-when']
    let visible: boolean
    if (!condition) {
      visible = true
    } else {
      const target = byId.get(condition['field-id']) as FormField
      visible = isVisible(target) && approvedValues.get(condition['field-id']) === condition['option-id']
    }
    visiting.delete(field.id)
    memo.set(field.id, visible)
    return visible
  }
  const visible = new Set<string>()
  for (const field of snapshot.fields) {
    if (isVisible(field)) visible.add(field.id)
  }
  return visible
}

// Validate every kit answer against the snapshot before anything is
// planned. Returns the approved field-id -> value map. Any unapproved
// answer rejects the whole plan; nothing is planned partially.
function approvedAssignments(snapshot: FormSnapshot, kit: Kit): Map<string, string> {
  if (kit.answers.status !== 'ready') fail('kit-not-ready', 'answers stage is held')
  const byId = new Map(snapshot.fields.map(field => [field.id, field]))
  const values = new Map<string, string>()
  for (const answer of kit.answers.answers) {
    const fieldId = answer['field-id']
    if (answer['owner-decision'] !== 'approved') fail('unapproved-value', fieldId)
    const field = byId.get(fieldId)
    if (!field) fail('unknown-field', fieldId)
    if (isSubmissionType(field.type)) fail('submission-action-rejected', `${fieldId}: ${field.type}`)
    if (!SUPPORTED_TYPES.has(field.type)) fail('unsupported-field', `${fieldId}: ${field.type}`)
    if (field.type === 'file') fail('unapproved-value', `${fieldId}: file assignments carry the kit file hash, not a text value`)
    if (CHOICE_TYPES.has(field.type) && !field.options.some(option => option.id === answer.value)) {
      fail('unapproved-value', `${fieldId}: not a snapshot option id`)
    }
    if (field.type === 'checkbox' && answer.value !== 'true' && answer.value !== 'false') {
      fail('unapproved-value', `${fieldId}: checkbox value must be true or false`)
    }
    values.set(fieldId, answer.value)
  }
  const visible = visibleFields(snapshot, values)
  for (const fieldId of values.keys()) {
    if (!visible.has(fieldId)) fail('field-not-visible', fieldId)
  }
  return values
}

function deriveOperations(
  snapshot: FormSnapshot,
  kit: Kit,
  approvedValues: Map<string, string>,
): PlannedOperation[] {
  const visible = visibleFields(snapshot, approvedValues)
  const operations: PlannedOperation[] = []
  for (const field of snapshot.fields) {
    if (!visible.has(field.id)) continue
    if (field.type === 'file') {
      operations.push({kind: 'upload', 'field-id': field.id, 'file-sha256': kit['pdf-sha256']})
    } else if (approvedValues.has(field.id)) {
      operations.push({kind: 'fill', 'field-id': field.id, value: approvedValues.get(field.id) as string})
    }
  }
  return operations
}

function parseProposed(
  snapshot: FormSnapshot,
  kit: Kit,
  approvedValues: Map<string, string>,
  proposed: unknown,
): PlannedOperation[] {
  if (!Array.isArray(proposed)) fail('invalid-proposed-operation', 'proposed operations must be an array')
  const byId = new Map(snapshot.fields.map(field => [field.id, field]))
  const visible = visibleFields(snapshot, approvedValues)
  const seen = new Set<string>()
  const accepted: PlannedOperation[] = []
  for (const raw of proposed) {
    if (!isRecord(raw)) fail('invalid-proposed-operation', 'operation must be an object')
    const kind = raw.kind
    if (typeof kind !== 'string' || kind.length === 0) fail('invalid-proposed-operation', 'operation kind must be a non-empty string')
    if (isSubmissionKind(kind)) fail('submission-action-rejected', kind)
    if (kind !== 'fill' && kind !== 'upload') fail('unsupported-operation', kind)
    if (kind === 'fill' && !exactKeys(raw, ['kind', 'field-id', 'value'])) {
      fail('invalid-proposed-operation', 'fill needs exactly kind, field-id, value')
    }
    if (kind === 'upload' && !exactKeys(raw, ['kind', 'field-id', 'file-sha256'])) {
      fail('invalid-proposed-operation', 'upload needs exactly kind, field-id, file-sha256')
    }
    const fieldId = raw['field-id']
    if (typeof fieldId !== 'string' || fieldId.length === 0) fail('invalid-proposed-operation', 'field-id must be a non-empty string')
    if (seen.has(fieldId)) fail('duplicate-field-assignment', fieldId)
    seen.add(fieldId)
    const field = byId.get(fieldId)
    if (!field) fail('unknown-field', fieldId)
    if (isSubmissionType(field.type)) fail('submission-action-rejected', `${fieldId}: ${field.type}`)
    if (kind === 'fill') {
      const value = raw.value
      if (typeof value !== 'string') fail('invalid-proposed-operation', 'fill value must be a string')
      if (field.type === 'file' || !SUPPORTED_TYPES.has(field.type)) fail('unapproved-value', fieldId)
      if (!visible.has(fieldId)) fail('field-not-visible', fieldId)
      if (approvedValues.get(fieldId) !== value) fail('unapproved-value', fieldId)
      accepted.push({kind: 'fill', 'field-id': fieldId, value})
    } else {
      const hash = raw['file-sha256']
      if (typeof hash !== 'string') fail('invalid-proposed-operation', 'file-sha256 must be a string')
      if (field.type !== 'file') fail('unapproved-value', fieldId)
      if (!visible.has(fieldId)) fail('field-not-visible', fieldId)
      if (hash !== kit['pdf-sha256']) fail('unapproved-value', fieldId)
      accepted.push({kind: 'upload', 'field-id': fieldId, 'file-sha256': hash})
    }
  }
  // Emit in snapshot field order so replay is deterministic regardless of
  // proposed order.
  const order = new Map(snapshot.fields.map((field, index) => [field.id, index]))
  accepted.sort((a, b) => (order.get(a['field-id']) as number) - (order.get(b['field-id']) as number))
  return accepted
}

export function planFill(snapshotInput: unknown, kitInput: unknown, proposedInput?: unknown): FillPlan {
  const snapshot = parseForm(snapshotInput)
  const kit = parseKit(kitInput)
  if (kit['job-id'] !== snapshot['job-id']) fail('job-id-mismatch', `${snapshot['job-id']} != ${kit['job-id']}`)
  const approvedValues = approvedAssignments(snapshot, kit)
  const operations = proposedInput === undefined
    ? deriveOperations(snapshot, kit, approvedValues)
    : parseProposed(snapshot, kit, approvedValues, proposedInput)
  return {
    'schema-version': 1,
    'job-id': snapshot['job-id'],
    provider: snapshot.provider,
    'snapshot-digest': digestForm(snapshot),
    'file-sha256': kit['pdf-sha256'],
    'expected-fields': snapshot.fields.map(field => ({
      'field-id': field.id,
      'option-ids': field.options.map(option => option.id),
    })),
    operations,
  }
}
