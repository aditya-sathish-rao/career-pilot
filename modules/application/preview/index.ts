// W5-U: desktop preview of an immutable application kit.
// All kit text (model output, job listings, imported files) is untrusted
// data and is escaped before it reaches markup. Only a fresh digest can
// authorize an approval decision; stale previews are display-only.
type CodedError = Error & {code: string}

export type PreviewKit = {
  'job-id': string
  'digest': string
  'changes': Array<{id: string, field: string, before: string, after: string}>
  'facts': Array<{id: string, text: string}>
  'gaps': string[]
  'answers': Array<{field: string, value: string}>
  'pdf-sha256': string
  'pdf-path': string
}

export type PreviewCurrent = {
  'reviewed-digest': string
  'current-inputs-digest': string
}

export type PreviewView = {
  html: string
  'approve-enabled': boolean
  'decision-code': 'ready' | 'stale-digest'
}

const DIGEST_PATTERN = /^[0-9a-f]{64}$/

function fail(code: string): never {
  const error = new Error(code) as CodedError
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string') fail('invalid-kit')
  if (!allowEmpty && value.length === 0) fail('invalid-kit')
  return value
}

function requireDigest(value: unknown): string {
  if (typeof value !== 'string' || !DIGEST_PATTERN.test(value)) fail('invalid-kit')
  return value
}

function parseKit(input: unknown): PreviewKit {
  if (!isRecord(input)) fail('invalid-kit')
  const changes = input['changes']
  const facts = input['facts']
  const gaps = input['gaps']
  const answers = input['answers']
  if (!Array.isArray(changes) || !Array.isArray(facts) || !Array.isArray(gaps) || !Array.isArray(answers)) {
    fail('invalid-kit')
  }
  return {
    'job-id': requireString(input['job-id']),
    'digest': requireDigest(input['digest']),
    'changes': changes.map(item => {
      if (!isRecord(item)) fail('invalid-kit')
      return {
        id: requireString(item.id),
        field: requireString(item.field),
        before: requireString(item.before, true),
        after: requireString(item.after, true)
      }
    }),
    'facts': facts.map(item => {
      if (!isRecord(item)) fail('invalid-kit')
      return {id: requireString(item.id), text: requireString(item.text)}
    }),
    'gaps': gaps.map(item => requireString(item)),
    'answers': answers.map(item => {
      if (!isRecord(item)) fail('invalid-kit')
      return {field: requireString(item.field), value: requireString(item.value, true)}
    }),
    'pdf-sha256': requireDigest(input['pdf-sha256']),
    'pdf-path': requireString(input['pdf-path'])
  }
}

function parseCurrent(input: unknown): PreviewCurrent {
  if (!isRecord(input)) fail('invalid-kit')
  return {
    'reviewed-digest': requireDigest(input['reviewed-digest']),
    'current-inputs-digest': requireDigest(input['current-inputs-digest'])
  }
}

// Escape in an order that cannot double-escape: ampersand first, then the
// characters that start markup or attributes, then listing delimiters
// (pipe, newline, carriage return, backslash) so injected content cannot
// break out of a list item or split a column.
export function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('|', '&#124;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\\', '\\\\')
}

const LINKABLE_PDF_PATH = /^\/(?!\/)[^\\\u0000-\u001f\u007f]*$/

function pdfReference(pdfPath: string): string {
  const escaped = escapeText(pdfPath)
  if (LINKABLE_PDF_PATH.test(pdfPath)) {
    return `<a href="${escaped}">${escaped}</a>`
  }
  return escaped
}

export function showKit(input: unknown, currentInput: unknown): PreviewView {
  const kit = parseKit(input)
  const current = parseCurrent(currentInput)
  const fresh = current['reviewed-digest'] === kit['digest']
    && current['current-inputs-digest'] === kit['digest']
  const items = (entries: string[]): string => entries.length === 0
    ? '<li>none</li>'
    : entries.map(entry => `<li>${entry}</li>`).join('')
  const sections = [
    `<section><h2>Kit preview</h2><p>Job: ${escapeText(kit['job-id'])}</p><p>Digest: ${escapeText(kit['digest'])}</p></section>`,
    `<section><h2>Source changes</h2><ul>${items(kit['changes'].map(change => `${escapeText(change.id)}: ${escapeText(change.field)}: ${escapeText(change.before)} -&gt; ${escapeText(change.after)}`))}</ul></section>`,
    `<section><h2>Supporting facts</h2><ul>${items(kit['facts'].map(fact => `${escapeText(fact.id)}: ${escapeText(fact.text)}`))}</ul></section>`,
    `<section><h2>Gaps</h2><ul>${items(kit['gaps'].map(gap => escapeText(gap)))}</ul></section>`,
    `<section><h2>Answers</h2><ul>${items(kit['answers'].map(answer => `${escapeText(answer.field)}: ${escapeText(answer.value)}`))}</ul></section>`,
    `<section><h2>PDF</h2><p>sha256: ${escapeText(kit['pdf-sha256'])}</p><p>${pdfReference(kit['pdf-path'])}</p></section>`
  ]
  return {
    html: sections.join(''),
    'approve-enabled': fresh,
    'decision-code': fresh ? 'ready' : 'stale-digest'
  }
}

// Reject stale approvals at the decision boundary. A preview that is not
// fresh can be displayed but can never authorize a state transition.
export function assertApprovable(view: unknown): void {
  if (!isRecord(view)) fail('invalid-kit')
  if (view['approve-enabled'] !== true || view['decision-code'] !== 'ready') {
    fail('stale-digest')
  }
}
