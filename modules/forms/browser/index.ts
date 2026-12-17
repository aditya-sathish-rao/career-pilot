// W6-B: prefill an injected visible browser, one explicit operation at a
// time. The browser is a port supplied by the caller (a live provider must be
// reviewed separately before any real prefill); this module never navigates,
// never clicks submit, and never retries a stopped operation.

export type UploadFile = {name: string, sha256: string}
export type FillOperation = {kind: 'fill', 'field-id': string, value: string}
export type UploadOperation = {kind: 'upload', 'field-id': string, file: UploadFile}
export type Operation = FillOperation | UploadOperation
export type ExpectedField = {'field-id': string, 'option-ids': string[]}
export type PrefillPlan = {
  'expected-url': string,
  'expected-fields': ExpectedField[],
  operations: Operation[],
}
export type SnapshotField = {id: string, 'option-ids'?: string[]}
export type Snapshot = {url: string, state: string, fields: SnapshotField[]}

// Injected visible browser. Deliberately no submit/navigate/click method:
// only explicit field and upload operations exist. readValue returns the
// current field value; for an upload field it returns the sha256 of the
// attached file (null when nothing is attached).
export type BrowserPort = {
  inspect: () => Promise<Snapshot>,
  fill: (fieldId: string, value: string) => Promise<void>,
  upload: (fieldId: string, file: UploadFile) => Promise<void>,
  readValue: (fieldId: string) => Promise<string | null>,
}

export type AppliedOperation = Operation
export type PrefillResult =
  | {status: 'filled', applied: Operation[], 'read-back': {'field-id': string, value: string}[]}
  | {status: 'stopped', code: string, applied: Operation[], 'failed-field-id': string | null}

const SHA256 = /^[0-9a-f]{64}$/
const SUPPORTED = new Set(['fill', 'upload'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(record: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(record).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((k, i) => k === expected[i])
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(v => typeof v === 'string')
}

type StopCode = string

// Returns a stop code, or null when the plan is valid and fully explicit.
function validatePlan(plan: unknown): StopCode | null {
  if (!isRecord(plan)) return 'invalid-plan'
  if (!exactKeys(plan, ['expected-url', 'expected-fields', 'operations'])) return 'invalid-plan'
  if (typeof plan['expected-url'] !== 'string' || plan['expected-url'] === '') return 'invalid-plan'
  if (!Array.isArray(plan['expected-fields'])) return 'invalid-plan'
  const seenFields = new Set<string>()
  for (const field of plan['expected-fields']) {
    if (!isRecord(field) || !exactKeys(field, ['field-id', 'option-ids'])) return 'invalid-plan'
    if (typeof field['field-id'] !== 'string' || field['field-id'] === '') return 'invalid-plan'
    if (!isStringArray(field['option-ids'])) return 'invalid-plan'
    if (seenFields.has(field['field-id'])) return 'invalid-plan'
    seenFields.add(field['field-id'])
  }
  if (!Array.isArray(plan.operations)) return 'invalid-plan'
  const seenOps = new Set<string>()
  for (const op of plan.operations) {
    if (!isRecord(op)) return 'invalid-plan'
    if (typeof op.kind !== 'string') return 'invalid-plan'
    if (!SUPPORTED.has(op.kind)) return 'unsupported-operation'
    if (typeof op['field-id'] !== 'string' || op['field-id'] === '') return 'invalid-plan'
    if (!seenFields.has(op['field-id'])) return 'invalid-plan'
    if (seenOps.has(op['field-id'])) return 'invalid-plan'
    seenOps.add(op['field-id'])
    if (op.kind === 'fill') {
      if (!exactKeys(op, ['kind', 'field-id', 'value'])) return 'invalid-plan'
      if (typeof op.value !== 'string') return 'invalid-plan'
    } else {
      if (!exactKeys(op, ['kind', 'field-id', 'file'])) return 'invalid-plan'
      const file = op.file
      if (!isRecord(file) || !exactKeys(file, ['name', 'sha256'])) return 'invalid-plan'
      if (typeof file.name !== 'string' || file.name === '') return 'invalid-plan'
      if (typeof file.sha256 !== 'string' || !SHA256.test(file.sha256)) return 'invalid-plan'
    }
  }
  return null
}

function validBrowser(browser: unknown): browser is BrowserPort {
  if (!isRecord(browser)) return false
  return ['inspect', 'fill', 'upload', 'readValue'].every(m => typeof browser[m] === 'function')
}

function parseSnapshot(value: unknown): Snapshot | null {
  if (!isRecord(value)) return null
  if (typeof value.url !== 'string' || typeof value.state !== 'string') return null
  if (!Array.isArray(value.fields)) return null
  const ids = new Set<string>()
  const fields: SnapshotField[] = []
  for (const field of value.fields) {
    if (!isRecord(field) || typeof field.id !== 'string') return null
    if (ids.has(field.id)) return null
    ids.add(field.id)
    if (Object.hasOwn(field, 'option-ids')) {
      if (!isStringArray(field['option-ids'])) return null
      fields.push({id: field.id, 'option-ids': [...field['option-ids']]})
    } else {
      fields.push({id: field.id})
    }
  }
  return {url: value.url, state: value.state, fields}
}

function drifted(plan: PrefillPlan, snapshot: Snapshot): boolean {
  const expected = new Map(plan['expected-fields'].map(f => [f['field-id'], f['option-ids']]))
  if (snapshot.fields.length !== expected.size) return true
  for (const field of snapshot.fields) {
    const want = expected.get(field.id)
    if (want === undefined) return true
    const got = field['option-ids'] ?? []
    if (got.length !== want.length || got.some((v, i) => v !== want[i])) return true
  }
  return false
}

function stopped(code: string, applied: Operation[], failedFieldId: string | null): PrefillResult {
  return {status: 'stopped', code, applied, 'failed-field-id': failedFieldId}
}

export async function prefill(plan: unknown, browser: unknown): Promise<PrefillResult> {
  const invalid = validatePlan(plan)
  if (invalid) return stopped(invalid, [], null)
  const typed = plan as PrefillPlan

  if (!validBrowser(browser)) return stopped('invalid-browser', [], null)
  if (typed.operations.length === 0) return {status: 'filled', applied: [], 'read-back': []}

  const applied: Operation[] = []
  const readBack: {'field-id': string, value: string}[] = []

  for (const op of typed.operations) {
    const fieldId = op['field-id']
    let rawSnapshot: unknown
    try {
      rawSnapshot = await browser.inspect()
    } catch {
      return stopped('browser-error', applied, fieldId)
    }
    const snapshot = parseSnapshot(rawSnapshot)
    if (!snapshot) return stopped('invalid-snapshot', applied, fieldId)
    if (snapshot.state === 'login') return stopped('login-required', applied, fieldId)
    if (snapshot.state === 'challenge' || snapshot.state === 'attestation') {
      return stopped('challenge-required', applied, fieldId)
    }
    if (snapshot.state !== 'ready') return stopped('unexpected-browser-state', applied, fieldId)
    if (snapshot.url !== typed['expected-url']) return stopped('navigation-changed', applied, fieldId)
    if (drifted(typed, snapshot)) return stopped('form-drift', applied, fieldId)

    const expectedValue = op.kind === 'fill' ? op.value : op.file.sha256
    try {
      if (op.kind === 'fill') await browser.fill(fieldId, op.value)
      else await browser.upload(fieldId, {name: op.file.name, sha256: op.file.sha256})
    } catch {
      return stopped('browser-error', applied, fieldId)
    }

    let actual: string | null
    try {
      actual = await browser.readValue(fieldId)
    } catch {
      return stopped('browser-error', applied, fieldId)
    }
    if (actual !== expectedValue) return stopped('read-back-mismatch', applied, fieldId)

    applied.push(op.kind === 'fill'
      ? {kind: 'fill', 'field-id': fieldId, value: op.value}
      : {kind: 'upload', 'field-id': fieldId, file: {name: op.file.name, sha256: op.file.sha256}})
    readBack.push({'field-id': fieldId, value: expectedValue})
  }

  return {status: 'filled', applied, 'read-back': readBack}
}
