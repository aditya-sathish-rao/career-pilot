// W6-G: readGreenhouse normalizes a Greenhouse application page into the
// W6-C form snapshot shape (provider field ID, type, label, required flag,
// visible conditions and stable option IDs). The page is untrusted data:
// everything is validated here, at the boundary, before a snapshot exists.
// Tests inject synthetic pages or an async reader; nothing here touches a
// live browser or the network.
//
// Stable error codes (carried on Error.code):
//   invalid-page, duplicate-field-id, duplicate-option-id,
//   invalid-expected-snapshot, option-id-changed, option-label-changed,
//   snapshot-drift

export type GreenhouseOption = {'option-id': string, label: string}
export type GreenhouseVisibleWhen = {'field-id': string, 'option-id': string}
export type GreenhouseFieldType =
  | 'text' | 'textarea' | 'select' | 'multi-select' | 'radio' | 'checkbox' | 'file' | 'date' | 'number'
export type GreenhouseField = {
  'field-id': string
  kind: 'standard' | 'custom-question' | 'upload'
  type: GreenhouseFieldType
  label: string
  required: boolean
  options: GreenhouseOption[]
  'visible-when': GreenhouseVisibleWhen | null
  accept?: string[]
}
export type GreenhouseSnapshot = {
  provider: 'greenhouse'
  'posting-id': string
  fields: GreenhouseField[]
}
// A reader may return a page directly or a promise of one; callers await it.
export type GreenhouseReader = () => unknown
export type ReadGreenhouseOptions = {
  expected?: GreenhouseSnapshot
  reader?: GreenhouseReader
}

type Raw = {[key: string]: unknown}
type CodedError = Error & {code: string, 'field-id'?: string}

function fail(code: string, detail?: string, fieldId?: string): never {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  if (fieldId !== undefined) error['field-id'] = fieldId
  throw error
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collapse(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

function requireLabel(value: unknown, where: string): string {
  if (typeof value !== 'string' || collapse(value).length === 0) fail('invalid-page', `${where} needs a non-empty label`)
  return collapse(value as string)
}

function optionalBool(value: unknown, fallback: boolean, where: string): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') fail('invalid-page', `${where} required must be a boolean`)
  return value as boolean
}

function idString(value: unknown, where: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  return fail('invalid-page', `${where} needs an id`)
}

const TYPE_MAP: {[key: string]: GreenhouseFieldType} = {
  text: 'text', short_text: 'text', single_line: 'text', 'single-line': 'text',
  textarea: 'textarea', long_text: 'textarea', paragraph: 'textarea',
  select: 'select', dropdown: 'select', single_select: 'select', 'single-select': 'select',
  multi_select: 'multi-select', 'multi-select': 'multi-select',
  radio: 'radio', multiple_choice: 'radio', 'multiple-choice': 'radio',
  checkbox: 'checkbox', boolean: 'checkbox',
  file: 'file', attachment: 'file',
  date: 'date', number: 'number', numeric: 'number',
}

function normalizeType(value: unknown, where: string): GreenhouseFieldType {
  if (typeof value !== 'string') fail('invalid-page', `${where} needs a type`)
  const mapped = TYPE_MAP[(value as string).trim().toLowerCase()]
  if (!mapped) fail('invalid-page', `${where} has unsupported type ${String(value)}`)
  return mapped
}

function normalizeAccept(value: unknown, where: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('invalid-page', `${where} accept must be an array`)
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) fail('invalid-page', `${where} accept entries must be non-empty strings`)
    let ext = (entry as string).trim().toLowerCase()
    if (!ext.startsWith('.')) ext = `.${ext}`
    if (!/^\.[a-z0-9]+$/.test(ext)) fail('invalid-page', `${where} has bad accept entry ${entry}`)
    if (!out.includes(ext)) out.push(ext)
  }
  return out
}

const CHOICE_TYPES = ['select', 'multi-select', 'radio', 'checkbox']

function normalizeOptions(raw: unknown, type: GreenhouseFieldType, where: string): GreenhouseOption[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) fail('invalid-page', `${where} options must be an array`)
  if (!CHOICE_TYPES.includes(type) && raw.length > 0) fail('invalid-page', `${where} of type ${type} must not carry options`)
  const seen: {[key: string]: boolean} = {}
  const out: GreenhouseOption[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) fail('invalid-page', `${where} option must be an object`)
    const rawId = entry.value ?? entry.id ?? entry['option-id']
    if (rawId === undefined || rawId === null) fail('invalid-page', `${where} option needs a value`)
    const optionId = idString(rawId, `${where} option`)
    const label = requireLabel(entry.label ?? entry.text, `${where} option ${optionId}`)
    if (seen[optionId]) fail('duplicate-option-id', optionId, undefined)
    seen[optionId] = true
    out.push({'option-id': optionId, label})
  }
  return out
}

type PendingField = {
  field: GreenhouseField
  questionKey?: string
  rawVisibleWhen?: unknown
}

function firstDefined(record: Raw, keys: string[]): unknown {
  for (const key of keys) if (record[key] !== undefined) return record[key]
  return undefined
}

function normalizeVisibleWhen(raw: unknown, where: string): GreenhouseVisibleWhen | null {
  if (raw === undefined || raw === null) return null
  if (!isRecord(raw)) fail('invalid-page', `${where} visible-when must be an object`)
  const refField = firstDefined(raw, ['field-id', 'fieldId', 'field_id', 'questionId', 'question-id'])
  const refOption = firstDefined(raw, ['option-id', 'optionId', 'option_id', 'value'])
  if (refField === undefined || refOption === undefined) fail('invalid-page', `${where} visible-when needs a field and an option`)
  const isQuestionRef = raw.questionId !== undefined || raw['question-id'] !== undefined
  return {
    'field-id': isQuestionRef ? `question-ref:${idString(refField, where)}` : idString(refField, where),
    'option-id': idString(refOption, where),
  }
}

function postingIdOf(page: Raw): string {
  const posting = page.posting ?? page.job
  if (isRecord(posting)) return idString(firstDefined(posting, ['id', 'posting-id', 'postingId']), 'posting')
  return idString(firstDefined(page, ['posting-id', 'postingId']), 'page')
}

function arraySection(page: Raw, key: string): Raw[] {
  const value = page[key]
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('invalid-page', `${key} must be an array`)
  return value.map((entry, index) => {
    if (!isRecord(entry)) fail('invalid-page', `${key}[${index}] must be an object`)
    return entry as Raw
  })
}

function buildFields(page: Raw): GreenhouseField[] {
  const pending: PendingField[] = []
  const questionFieldByQuestion: {[key: string]: string} = {}

  for (const [index, raw] of arraySection(page, 'fields').entries()) {
    const where = `fields[${index}]`
    const fieldId = idString(firstDefined(raw, ['id', 'name', 'field-id', 'fieldId']), where)
    const type = normalizeType(raw.type, where)
    const field: GreenhouseField = {
      'field-id': fieldId,
      kind: type === 'file' ? 'upload' : 'standard',
      type,
      label: requireLabel(raw.label ?? raw.name, where),
      required: optionalBool(raw.required, false, where),
      options: normalizeOptions(raw.values ?? raw.options, type, where),
      'visible-when': null,
    }
    if (type === 'file') field.accept = normalizeAccept(firstDefined(raw, ['accept', 'accepted-types', 'acceptedTypes']), where)
    pending.push({field, rawVisibleWhen: firstDefined(raw, ['visible-when', 'visibleWhen', 'visible_only_if'])})
  }

  for (const [index, question] of arraySection(page, 'questions').entries()) {
    const where = `questions[${index}]`
    const questionId = idString(firstDefined(question, ['id', 'question-id', 'questionId']), where)
    const questionLabel = requireLabel(question.label ?? question.text ?? question.name, where)
    const questionRequired = optionalBool(question.required, false, where)
    const subfields = question.fields
    if (!Array.isArray(subfields) || subfields.length === 0) fail('invalid-page', `${where} needs at least one field`)
    const visibleRaw = firstDefined(question, ['visible-when', 'visibleWhen', 'visible_only_if', 'visibleOnlyIf'])
    subfields.forEach((entry: unknown, subIndex: number) => {
      if (!isRecord(entry)) fail('invalid-page', `${where}.fields[${subIndex}] must be an object`)
      const subWhere = `${where}.fields[${subIndex}]`
      const type = normalizeType(entry.type, subWhere)
      const named = firstDefined(entry, ['name', 'id', 'field-id', 'fieldId'])
      const fieldId = named !== undefined
        ? idString(named, subWhere)
        : subfields.length === 1 ? `question_${questionId}` : `question_${questionId}_${subIndex}`
      const field: GreenhouseField = {
        'field-id': fieldId,
        kind: type === 'file' ? 'upload' : 'custom-question',
        type,
        label: entry.label !== undefined ? requireLabel(entry.label, subWhere) : questionLabel,
        required: optionalBool(entry.required, questionRequired, subWhere),
        options: normalizeOptions(entry.values ?? entry.options, type, subWhere),
        'visible-when': null,
      }
      if (type === 'file') field.accept = normalizeAccept(firstDefined(entry, ['accept', 'accepted-types', 'acceptedTypes']), subWhere)
      if (!(questionId in questionFieldByQuestion)) questionFieldByQuestion[questionId] = fieldId
      pending.push({
        field,
        rawVisibleWhen: firstDefined(entry, ['visible-when', 'visibleWhen', 'visible_only_if']) ?? visibleRaw,
      })
    })
  }

  for (const [index, raw] of arraySection(page, 'uploads').entries()) {
    const where = `uploads[${index}]`
    const fieldId = idString(firstDefined(raw, ['id', 'name', 'field-id', 'fieldId']), where)
    if (raw.type !== undefined && normalizeType(raw.type, where) !== 'file') fail('invalid-page', `${where} type must be file`)
    const accept = normalizeAccept(firstDefined(raw, ['accept', 'accepted-types', 'acceptedTypes']), where)
    const existing = pending.find(p => p.field['field-id'] === fieldId)
    if (existing && existing.field.type === 'file') {
      // Same upload described twice: merge accept list and required flag.
      existing.field.required = existing.field.required || optionalBool(raw.required, false, where)
      for (const ext of accept) {
        if (!existing.field.accept) existing.field.accept = []
        if (!existing.field.accept.includes(ext)) existing.field.accept.push(ext)
      }
      continue
    }
    const field: GreenhouseField = {
      'field-id': fieldId,
      kind: 'upload',
      type: 'file',
      label: requireLabel(raw.label ?? raw.name, where),
      required: optionalBool(raw.required, false, where),
      options: [],
      'visible-when': null,
      accept,
    }
    pending.push({field, rawVisibleWhen: firstDefined(raw, ['visible-when', 'visibleWhen'])})
  }

  const seen: {[key: string]: boolean} = {}
  for (const {field} of pending) {
    if (seen[field['field-id']]) fail('duplicate-field-id', field['field-id'], field['field-id'])
    seen[field['field-id']] = true
  }

  for (const item of pending) {
    const visible = normalizeVisibleWhen(item.rawVisibleWhen, item.field['field-id'])
    if (!visible) continue
    const targetId = visible['field-id'].startsWith('question-ref:')
      ? questionFieldByQuestion[visible['field-id'].slice('question-ref:'.length)]
      : visible['field-id']
    if (!targetId) fail('invalid-page', `${item.field['field-id']} visible-when references an unknown question`)
    const target = pending.find(p => p.field['field-id'] === targetId)
    if (!target) fail('invalid-page', `${item.field['field-id']} visible-when references unknown field ${targetId}`)
    if (!target.field.options.some(o => o['option-id'] === visible['option-id'])) {
      fail('invalid-page', `${item.field['field-id']} visible-when references unknown option ${visible['option-id']}`)
    }
    item.field['visible-when'] = {'field-id': targetId, 'option-id': visible['option-id']}
  }

  return pending.map(p => p.field)
}

function validateExpected(expected: unknown): GreenhouseSnapshot {
  if (!isRecord(expected) || expected.provider !== 'greenhouse' || typeof expected['posting-id'] !== 'string' || !Array.isArray(expected.fields)) {
    fail('invalid-expected-snapshot', 'expected must be a greenhouse snapshot')
  }
  const fields: GreenhouseField[] = []
  for (const entry of expected.fields as unknown[]) {
    if (!isRecord(entry) || typeof entry['field-id'] !== 'string' || typeof entry.type !== 'string' ||
        typeof entry.label !== 'string' || typeof entry.required !== 'boolean' || !Array.isArray(entry.options)) {
      fail('invalid-expected-snapshot', 'expected field is malformed')
    }
    const options: GreenhouseOption[] = []
    for (const option of entry.options as unknown[]) {
      if (!isRecord(option) || typeof option['option-id'] !== 'string' || typeof option.label !== 'string') {
        fail('invalid-expected-snapshot', 'expected option is malformed')
      }
      options.push({'option-id': option['option-id'] as string, label: option.label as string})
    }
    const visible = entry['visible-when']
    if (visible !== null && visible !== undefined && !(isRecord(visible) && typeof visible['field-id'] === 'string' && typeof visible['option-id'] === 'string')) {
      fail('invalid-expected-snapshot', 'expected visible-when is malformed')
    }
    const field: GreenhouseField = {
      'field-id': entry['field-id'] as string,
      kind: (entry.kind === 'custom-question' || entry.kind === 'upload' ? entry.kind : 'standard') as GreenhouseField['kind'],
      type: entry.type as GreenhouseFieldType,
      label: entry.label as string,
      required: entry.required as boolean,
      options,
      'visible-when': isRecord(visible) ? {'field-id': visible['field-id'] as string, 'option-id': visible['option-id'] as string} : null,
    }
    if (entry.accept !== undefined) {
      if (!Array.isArray(entry.accept) || (entry.accept as unknown[]).some(a => typeof a !== 'string')) fail('invalid-expected-snapshot', 'expected accept is malformed')
      field.accept = [...(entry.accept as string[])]
    }
    fields.push(field)
  }
  return {provider: 'greenhouse', 'posting-id': expected['posting-id'] as string, fields}
}

function assertMatchesExpected(snapshot: GreenhouseSnapshot, expected: GreenhouseSnapshot): void {
  if (snapshot['posting-id'] !== expected['posting-id']) fail('snapshot-drift', 'posting changed')
  const expectedById: {[key: string]: GreenhouseField} = {}
  for (const field of expected.fields) expectedById[field['field-id']] = field
  const currentIds = snapshot.fields.map(f => f['field-id'])
  if (currentIds.length !== expected.fields.length || currentIds.some(id => !(id in expectedById))) {
    fail('snapshot-drift', 'field set changed')
  }
  // Option identity is checked before any other drift: a changed option ID
  // is rejected even when every label still looks identical.
  for (const field of snapshot.fields) {
    const want = expectedById[field['field-id']]
    const currentById: {[key: string]: string} = {}
    for (const option of field.options) currentById[option['option-id']] = option.label
    const wantById: {[key: string]: string} = {}
    for (const option of want.options) wantById[option['option-id']] = option.label
    const currentKeys = Object.keys(currentById)
    const wantKeys = Object.keys(wantById)
    if (currentKeys.length !== wantKeys.length || currentKeys.some(id => !(id in wantById))) {
      fail('option-id-changed', field['field-id'], field['field-id'])
    }
    for (const id of currentKeys) {
      if (currentById[id] !== wantById[id]) fail('option-label-changed', `${field['field-id']}:${id}`, field['field-id'])
    }
  }
  for (const field of snapshot.fields) {
    const want = expectedById[field['field-id']]
    const acceptNow = field.accept ?? []
    const acceptWant = want.accept ?? []
    const visibleNow = field['visible-when']
    const visibleWant = want['visible-when']
    const visibleSame = (visibleNow === null && visibleWant === null) ||
      (visibleNow !== null && visibleWant !== null && visibleNow['field-id'] === visibleWant['field-id'] && visibleNow['option-id'] === visibleWant['option-id'])
    if (field.type !== want.type || field.label !== want.label || field.required !== want.required || !visibleSame ||
        acceptNow.length !== acceptWant.length || acceptNow.some(a => !acceptWant.includes(a))) {
      fail('snapshot-drift', field['field-id'], field['field-id'])
    }
  }
}

export async function readGreenhouse(
  pageOrReader: unknown,
  options?: ReadGreenhouseOptions | GreenhouseSnapshot,
) {
  const opts: ReadGreenhouseOptions = isRecord(options) && ('provider' in options || 'fields' in options) && !('expected' in options || 'reader' in options)
    ? {expected: options as GreenhouseSnapshot}
    : (options as ReadGreenhouseOptions | undefined) ?? {}
  let page: unknown = pageOrReader
  if (typeof pageOrReader === 'function') page = await (pageOrReader as GreenhouseReader)()
  else if (typeof opts.reader === 'function') page = await opts.reader()
  if (!isRecord(page)) fail('invalid-page', 'page must be an object')
  const snapshot: GreenhouseSnapshot = {
    provider: 'greenhouse',
    'posting-id': postingIdOf(page),
    fields: buildFields(page),
  }
  if (opts.expected !== undefined) assertMatchesExpected(snapshot, validateExpected(opts.expected))
  return snapshot
}
