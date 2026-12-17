// planAppend: validate a candidate portal addition against the pinned
// portals.yml format and return a plan plus a rollback snapshot.
//
// Pinned format (mirrors modules/deployment/discovery/portals.ts, the
// existing writer): exactly one `tracked_companies:` header, simple
// two-space block lists (`  - name: ...` entries with `    key: value`
// continuations), LF line endings, and additions rendered as
// name/provider/careers_url/enabled blocks. Anything else is held for
// manual review rather than rewritten.
//
// Boundary discipline: candidate additions and the existing file are
// untrusted data. They are validated here, at the boundary; a failed
// validation returns an `invalid` plan whose `after` is byte-identical
// to the original, and the filesystem helper writes nothing. A duplicate
// addition returns a `duplicate` plan and likewise writes nothing, so
// replaying the same append converges to the same end state
// (idempotent). This module never touches the network or live config:
// the only filesystem access is the injected readFile/writeFile pair.

import {createHash} from 'node:crypto'
import {identify} from '../../discovery/portals/index.ts'

export type PortalAddition = {
  name: string
  provider: string
  careers_url: string
  enabled?: boolean
}

export type AppendPlan = {
  status: 'added' | 'duplicate' | 'invalid'
  changed: boolean
  before: string
  after: string
  addition: string | null
  issues: string[]
  snapshot: {
    before: string
    'before-sha256': string
    'after-sha256': string
  }
}

export type FileSystem = {
  readFile: (path: string) => string
  writeFile: (path: string, text: string) => void
}

type Dict = Record<string, unknown>

const CANONICAL_PROVIDER = new Map([
  ['gh', 'greenhouse'],
  ['greenhouse', 'greenhouse'],
  ['lever', 'lever'],
  ['ashby', 'ashby'],
])
const CANDIDATE_FIELDS = new Set(['name', 'provider', 'careers_url', 'enabled'])
const ENTRY_LINE = /^  - ([A-Za-z_][^\s:]*):(?:[ \t](.*))?$/
const FIELD_LINE = /^    ([A-Za-z_][^\s:]*):(?:[ \t](.*))?$/

function isRecord(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function codedError(code: string): Error {
  const error = new Error(code) as Error & {code: string}
  error.code = code
  return error
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const normalizeName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
const hasControl = (value: string) => /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)

// Canonical board identity for a careers URL, or null when the URL is not
// a pinned provider board URL. Canonical form is origin + '/' + slug, so
// job URLs under a board collapse onto the board itself.
function boardIdentity(url: unknown): {provider: string, slug: string, key: string, url: string} | null {
  if (typeof url !== 'string' || !url.isWellFormed() || hasControl(url) || url !== url.trim()) return null
  const link = identify(url)
  if (!link) return null
  const separator = link.key.indexOf(':')
  return {
    provider: link.provider,
    slug: link.key.slice(separator + 1),
    key: link.key,
    url: link.careers_url,
  }
}

// Psych rejects surrogate \uXXXX escapes in double-quoted scalars even when
// the pair would decode to a well-formed code point, so hold them with the
// rest of the unsupported scalar forms instead of planning on them.
function hasSurrogateEscape(quoted: string): boolean {
  for (let index = 0; index < quoted.length; index++) {
    if (quoted[index] !== '\\') continue
    if (quoted[index + 1] === 'u') {
      const hex = quoted.slice(index + 2, index + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        const code = Number.parseInt(hex, 16)
        if (code >= 0xd800 && code <= 0xdfff) return true
      }
      index += 5
    } else {
      index += 1
    }
  }
  return false
}

// Decode a YAML scalar in the pinned subset: plain (with optional inline
// comment), single-quoted or JSON double-quoted, or fail so callers can
// hold the original instead of planning on undecodable content.
function parseScalar(raw: string): {ok: boolean, value: string} {
  const trimmed = raw.trim()
  if (trimmed === '') return {ok: true, value: ''}
  if (trimmed.startsWith("'")) {
    let value = ''
    for (let index = 1; index < trimmed.length; index++) {
      const char = trimmed[index]
      if (char === "'") {
        if (trimmed[index + 1] === "'") {
          value += "'"
          index++
          continue
        }
        if (/^\s*(?:#.*)?$/.test(trimmed.slice(index + 1))) return {ok: true, value}
        return {ok: false, value: trimmed}
      }
      value += char
    }
    return {ok: false, value: trimmed}
  }
  if (trimmed.startsWith('"')) {
    for (let index = 1; index < trimmed.length; index++) {
      if (trimmed[index] === '\\') {
        index++
        continue
      }
      if (trimmed[index] !== '"') continue
      if (!/^\s*(?:#.*)?$/.test(trimmed.slice(index + 1))) return {ok: false, value: trimmed}
      try {
        const quoted = trimmed.slice(0, index + 1)
        const parsed: unknown = JSON.parse(quoted)
        if (typeof parsed === 'string' && parsed.isWellFormed() && !hasSurrogateEscape(quoted)) {
          return {ok: true, value: parsed}
        }
      } catch {}
      return {ok: false, value: trimmed}
    }
    return {ok: false, value: trimmed}
  }
  const comment = trimmed.search(/(^|[ \t])#/)
  const value = (comment === -1 ? trimmed : trimmed.slice(0, comment)).trimEnd()
  if (/^[!&*|>{}\[\],#%@`]/.test(value) || /^[-?:](?:[ \t]|$)/.test(value) || /:(?:[ \t]|$)/.test(value)) {
    return {ok: false, value: trimmed}
  }
  return {ok: true, value}
}

function parseEntryLine(line: string): {field: string, raw: string} | null {
  const match = ENTRY_LINE.exec(line)
  return match ? {field: match[1], raw: match[2] ?? ''} : null
}

function parseFieldLine(line: string): {field: string, raw: string} | null {
  const match = FIELD_LINE.exec(line)
  return match ? {field: match[1], raw: match[2] ?? ''} : null
}

// Top-level content before the tracked_companies header may contain comments,
// blank lines and other mapping sections, but arbitrary scalar junk or a
// top-level sequence would make the file unreadable to the YAML consumer.
function validPreamble(text: string): boolean {
  let inSection = false
  for (const line of text.split('\n')) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    if (/^[A-Za-z_][^\s:]*:(?:[ \t].*)?$/.test(line)) {
      inSection = true
      continue
    }
    if (inSection && /^ +/.test(line)) continue
    return false
  }
  return true
}

// Validate the original file against the pinned format and locate the
// tracked_companies body. Returns insertion offset, or issue codes.
function inspectOriginal(text: string): {issues: string[], offset: number, bodyStart: number} {
  const issues: string[] = []
  if (!text.isWellFormed() || text.includes('\r') || hasControl(text.replaceAll('\n', '').replaceAll('\t', ''))) {
    issues.push('invalid-original')
  }
  const headerLines = [...text.matchAll(/^\uFEFF?(?:(?:tracked_companies|"tracked_companies"|'tracked_companies')[ \t]*:.*|\?[ \t]+(?:tracked_companies|"tracked_companies"|'tracked_companies')(?=[ \t:]|$).*)$/gm)]
  const headers = headerLines.filter(match => /^tracked_companies:(?:[ \t]+(?:#.*)?)?$/.test(match[0]))
  const malformedHeader = headerLines.length > headers.length
  if (headers.length === 0) issues.push(malformedHeader ? 'unsupported-layout' : 'missing-tracked-companies')
  else if (malformedHeader) issues.push('unsupported-layout')
  if (headerLines.length > 1) issues.push('multiple-tracked-companies')
  if (issues.length) return {issues, offset: -1, bodyStart: -1}

  const header = headers[0]
  const start = header.index + header[0].length + 1 // step over the newline
  if (start > text.length || (start !== text.length && text[start - 1] !== '\n')) {
    return {issues: ['invalid-original'], offset: -1, bodyStart: -1}
  }
  const rest = text.slice(start)
  const body = rest.split(/^(?=[^\s#])/m)[0]
  const offset = start + body.length
  let inEntry = false
  let unsupported = !validPreamble(text.slice(0, header.index))
  if (offset < text.length && !/^[A-Za-z_][^\s:]*:(?:[ \t].*)?$/.test(text.slice(offset).split('\n')[0])) {
    unsupported = true
  }
  for (const line of body.split('\n')) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const entry = parseEntryLine(line)
    if (entry) {
      inEntry = true
      if (!parseScalar(entry.raw).ok) unsupported = true
      continue
    }
    const field = parseFieldLine(line)
    if (field && inEntry) {
      if (!parseScalar(field.raw).ok) unsupported = true
      continue
    }
    unsupported = true
  }
  if (unsupported) issues.push('unsupported-layout')
  if (!text.slice(0, offset).endsWith('\n')) issues.push('invalid-original')
  return {issues, offset, bodyStart: start}
}

// Parse the simple two-space entries already present, for duplicate
// detection. The line and scalar forms here are the same ones accepted by
// inspectOriginal. Unknown continuation keys are ignored.
function existingEntries(text: string): {name: string, key: string | null}[] {
  const entries: {name: string, key: string | null}[] = []
  let current: {name: string, key: string | null} | null = null
  for (const line of text.split('\n')) {
    const entry = parseEntryLine(line)
    if (entry) {
      current = {name: '', key: null}
      entries.push(current)
      applyField(current, entry.field, parseScalar(entry.raw).value)
      continue
    }
    const field = parseFieldLine(line)
    if (field && current) applyField(current, field.field, parseScalar(field.raw).value)
    if (/^[^\s#]/.test(line)) current = null
  }
  return entries
}

function applyField(entry: {name: string, key: string | null}, field: string, value: string) {
  if (field === 'name') entry.name = value
  if (field === 'careers_url') {
    const link = identify(value)
    entry.key = link ? link.key : null
  }
}

function validateCandidate(candidate: unknown): {issues: string[], addition: string | null, identity: ReturnType<typeof boardIdentity>, name: string} {
  const issues: string[] = []
  if (!isRecord(candidate)) {
    return {issues: ['invalid-candidate'], addition: null, identity: null, name: ''}
  }
  if (Object.keys(candidate).some(key => !CANDIDATE_FIELDS.has(key))) {
    issues.push('candidate-extra-field')
  }
  if (typeof candidate.name !== 'string' || typeof candidate.provider !== 'string' ||
      typeof candidate.careers_url !== 'string') {
    issues.push('invalid-candidate')
  }
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
  if (!name || name.length > 100 || !name.isWellFormed() || hasControl(name)) issues.push('invalid-name')
  if (candidate.enabled !== undefined && typeof candidate.enabled !== 'boolean') {
    issues.push('invalid-enabled')
  }
  const providerAlias = typeof candidate.provider === 'string'
    ? candidate.provider.trim().toLowerCase()
    : ''
  const provider = CANONICAL_PROVIDER.get(providerAlias)
  if (!provider) issues.push('unsupported-provider')

  const identity = boardIdentity(candidate.careers_url)
  if (!identity) {
    issues.push('invalid-careers-url')
  } else if (provider && identity.provider !== provider) {
    issues.push('provider-url-mismatch')
  }
  if (issues.length) return {issues, addition: null, identity, name}

  const enabled = candidate.enabled ?? true
  const addition =
    '  - name: ' + JSON.stringify(name) + '\n' +
    '    provider: ' + provider + '\n' +
    '    careers_url: ' + JSON.stringify(identity!.url) + '\n' +
    '    enabled: ' + enabled + '\n'
  return {issues, addition, identity, name}
}

function makePlan(status: AppendPlan['status'], before: string, after: string, addition: string | null, issues: string[]): AppendPlan {
  return {
    status,
    changed: status === 'added',
    before,
    after,
    addition,
    issues,
    snapshot: {
      before,
      'before-sha256': sha256(before),
      'after-sha256': sha256(after),
    },
  }
}

export function planAppend(options: {original: unknown, candidate: unknown}): AppendPlan {
  if (!isRecord(options) || typeof options.original !== 'string') {
    throw codedError('invalid-options')
  }
  const before = options.original
  const inspected = inspectOriginal(before)
  if (inspected.issues.length) {
    return makePlan('invalid', before, before, null, inspected.issues)
  }
  const checked = validateCandidate(options.candidate)
  if (checked.issues.length || !checked.addition || !checked.identity) {
    return makePlan('invalid', before, before, null, checked.issues)
  }
  const entries = existingEntries(before.slice(inspected.bodyStart, inspected.offset))
  const key = checked.identity.key
  if (entries.some(entry => entry.key === key)) {
    return makePlan('duplicate', before, before, null, [])
  }
  if (entries.some(entry => normalizeName(entry.name) === normalizeName(checked.name))) {
    return makePlan('invalid', before, before, null, ['duplicate-name'])
  }
  const after = before.slice(0, inspected.offset) + checked.addition + before.slice(inspected.offset)
  // Defense in depth: the planned file must itself satisfy the pinned format.
  const recheck = inspectOriginal(after)
  if (recheck.issues.length) {
    return makePlan('invalid', before, before, null, recheck.issues)
  }
  return makePlan('added', before, after, checked.addition, [])
}

export function appendPortalFile(options: {
  path: unknown
  candidate: unknown
  readFile: unknown
  writeFile: unknown
}): AppendPlan {
  if (!isRecord(options) ||
      typeof options.path !== 'string' || options.path === '' ||
      typeof options.readFile !== 'function' ||
      typeof options.writeFile !== 'function') {
    throw codedError('invalid-options')
  }
  const readFile = options.readFile as FileSystem['readFile']
  const writeFile = options.writeFile as FileSystem['writeFile']
  const original = readFile(options.path)
  if (typeof original !== 'string') throw codedError('invalid-options')
  const plan = planAppend({original, candidate: options.candidate})
  if (plan.changed) {
    // Validation already passed on both the candidate and the planned
    // bytes, so this single write is the only mutation; on any failure
    // above, the original bytes in the store are untouched.
    writeFile(options.path, plan.after)
  }
  return plan
}
