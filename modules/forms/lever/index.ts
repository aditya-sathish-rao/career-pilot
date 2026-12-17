// W6-L: Lever form reader. Binds the Lever apply route to the canonical
// posting identity before yielding a form snapshot. Page data is untrusted;
// validation lives here, at the boundary. No network access happens in this
// module: the page comes from an injected reader (synthetic in tests, a
// reviewed browser reader in production). W6-C (forms/contracts) is not in
// this base yet, so the snapshot shape is local and documented in README.md;
// reconcile it with parseForm when W6-C lands.
//
// Stable error codes (carried on Error.code):
//   invalid-canonical-posting - expected posting is malformed
//   foreign-destination       - page (or expected url) is not the canonical
//                               Lever apply route for this posting
//   changed-posting           - page posting id or content hash differs
//   invalid-page              - page shape or field shape is malformed
//   duplicate-field-id        - two fields share a provider field id
//   unsupported-field-type    - a field type this reader cannot model
//   page-unavailable          - the injected reader failed
import {createHash} from 'node:crypto'

export type CodedError = Error & {code: string}

type Recordable = {[key: string]: unknown}

function makeError(code: string, detail?: string): CodedError {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  return error
}

function fail(code: string, detail?: string): never {
  throw makeError(code, detail)
}

function isRecord(value: unknown): value is Recordable {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

// --- Canonical posting -------------------------------------------------------

export type CanonicalPosting = {
  provider: 'lever'
  'employer-board': string
  'posting-id': string
  // SHA-256 hex of the canonical posting content (see hashPostingContent).
  // Optional: without it, binding rests on the board + posting id alone.
  'content-hash'?: string
  // Optional caller-supplied posting or apply url. When present it must
  // already be the canonical Lever route for this posting.
  url?: string
}

const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/
const HEX64 = /^[0-9a-f]{64}$/
const LEVER_HOST = 'jobs.lever.co'

export function hashPostingContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

// True only for https://jobs.lever.co/<board>/<posting-id>[/apply][/] with
// no userinfo, port, query or fragment. With allowPosting, the bare posting
// route (no /apply) also qualifies.
function isCanonicalRoute(raw: string, board: string, posting: string, allowPosting: boolean): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.hostname !== LEVER_HOST) return false
  if (url.username || url.password || url.port || url.search || url.hash) return false
  const path = url.pathname.replace(/\/$/, '')
  return (path === `/${board}/${posting}` && allowPosting) || path === `/${board}/${posting}/apply`
}

function parseCanonicalPosting(input: unknown): CanonicalPosting {
  if (!isRecord(input)) fail('invalid-canonical-posting', 'expected an object')
  if (input.provider !== 'lever') fail('invalid-canonical-posting', 'provider must be lever')
  const board = nonEmptyString(input['employer-board'])
  const posting = nonEmptyString(input['posting-id'])
  if (!board || !SLUG.test(board)) fail('invalid-canonical-posting', 'bad employer-board')
  if (!posting || !SLUG.test(posting)) fail('invalid-canonical-posting', 'bad posting-id')
  const result: CanonicalPosting = {provider: 'lever', 'employer-board': board, 'posting-id': posting}
  if (input['content-hash'] !== undefined) {
    const hash = nonEmptyString(input['content-hash'])
    if (!hash || !HEX64.test(hash)) fail('invalid-canonical-posting', 'bad content-hash')
    result['content-hash'] = hash
  }
  if (input.url !== undefined) {
    const url = nonEmptyString(input.url)
    if (!url) fail('invalid-canonical-posting', 'bad url')
    if (!isCanonicalRoute(url, board, posting, true)) fail('foreign-destination', 'expected url')
    result.url = url
  }
  return result
}

export function canonicalApplyUrl(expected: CanonicalPosting): string {
  const posting = parseCanonicalPosting(expected)
  return `https://${LEVER_HOST}/${posting['employer-board']}/${posting['posting-id']}/apply`
}

// --- Page and snapshot -------------------------------------------------------

export type FieldOption = {id: string, label: string}

export type SnapshotField = {
  id: string
  type: string
  label: string
  required: boolean
  options?: FieldOption[]
}

export type FormSnapshot = {
  provider: 'lever'
  'employer-board': string
  'posting-id': string
  'apply-url': string
  'content-hash': string
  fields: SnapshotField[]
}

// What an injected reader returns for the canonical apply url. `content` is
// the posting text the hash is taken over; a reader may instead (or also)
// supply a precomputed 'content-hash', which must then agree with `content`
// when both are present. Extra keys are ignored.
export type LeverPage = {
  url: string
  'posting-id': string
  content?: string
  'content-hash'?: string
  fields: unknown[]
}

export type LeverReader = (applyUrl: string) => Promise<LeverPage>

const FIELD_TYPES = new Set([
  'text', 'textarea', 'email', 'tel', 'url', 'number',
  'select', 'radio', 'checkbox', 'file',
])
const OPTION_TYPES = new Set(['select', 'radio'])

function parseOptions(field: Recordable): FieldOption[] | undefined {
  if (!OPTION_TYPES.has(field.type as string)) return undefined
  if (!Array.isArray(field.options) || field.options.length === 0) {
    fail('invalid-page', `field ${String(field.id)} needs options`)
  }
  const seen = new Set<string>()
  return (field.options as unknown[]).map(option => {
    if (!isRecord(option)) fail('invalid-page', 'option must be an object')
    const id = nonEmptyString(option.id)
    const label = nonEmptyString(option.label)
    if (!id || !label) fail('invalid-page', 'option needs id and label')
    if (seen.has(id)) fail('invalid-page', `duplicate option id ${id}`)
    seen.add(id)
    return {id, label}
  })
}

function parseFields(raw: unknown): SnapshotField[] {
  if (!Array.isArray(raw)) fail('invalid-page', 'fields must be an array')
  const seen = new Set<string>()
  return raw.map((field: unknown) => {
    if (!isRecord(field)) fail('invalid-page', 'field must be an object')
    const id = nonEmptyString(field.id)
    const type = nonEmptyString(field.type)
    const label = nonEmptyString(field.label)
    if (!id || !type || !label) fail('invalid-page', 'field needs id, type and label')
    if (seen.has(id)) fail('duplicate-field-id', id)
    seen.add(id)
    if (!FIELD_TYPES.has(type)) fail('unsupported-field-type', `${id}: ${type}`)
    if (field.required !== undefined && typeof field.required !== 'boolean') {
      fail('invalid-page', `field ${id} required must be a boolean`)
    }
    const parsed: SnapshotField = {id, type, label, required: field.required === true}
    const options = parseOptions(field)
    if (options) parsed.options = options
    return parsed
  })
}

// --- readLever ---------------------------------------------------------------

function pageContentHash(page: Recordable): string {
  const declared = page['content-hash']
  if (declared !== undefined && (typeof declared !== 'string' || !HEX64.test(declared))) {
    fail('invalid-page', 'bad content-hash on page')
  }
  const content = page.content
  if (content === undefined) {
    if (typeof declared !== 'string') fail('invalid-page', 'page needs content or content-hash')
    return declared
  }
  if (typeof content !== 'string') fail('invalid-page', 'content must be a string')
  const computed = hashPostingContent(content)
  if (declared !== undefined && declared !== computed) {
    fail('changed-posting', 'page content-hash disagrees with page content')
  }
  return computed
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) deepFreeze(entry)
    Object.freeze(value)
  }
  return value
}

// Fetch the canonical Lever apply page through the injected reader and bind
// it to the expected posting. Any drift stops with a coded error and no
// snapshot is produced.
export async function readLever(expected: CanonicalPosting, reader: LeverReader): Promise<FormSnapshot> {
  const posting = parseCanonicalPosting(expected)
  if (typeof reader !== 'function') fail('page-unavailable', 'reader must be a function')
  const applyUrl = `https://${LEVER_HOST}/${posting['employer-board']}/${posting['posting-id']}/apply`
  let raw: unknown
  try {
    raw = await reader(applyUrl)
  } catch (error) {
    fail('page-unavailable', error instanceof Error ? error.message : String(error))
  }
  if (!isRecord(raw)) fail('invalid-page', 'page must be an object')
  const url = nonEmptyString(raw.url)
  if (!url) fail('invalid-page', 'page needs a url')
  if (!isCanonicalRoute(url, posting['employer-board'], posting['posting-id'], false)) {
    fail('foreign-destination', url)
  }
  const pagePosting = nonEmptyString(raw['posting-id'])
  if (!pagePosting) fail('invalid-page', 'page needs a posting-id')
  if (pagePosting !== posting['posting-id']) fail('changed-posting', 'posting-id differs')
  const contentHash = pageContentHash(raw)
  if (posting['content-hash'] && posting['content-hash'] !== contentHash) {
    fail('changed-posting', 'content-hash differs')
  }
  const snapshot: FormSnapshot = {
    provider: 'lever',
    'employer-board': posting['employer-board'],
    'posting-id': posting['posting-id'],
    'apply-url': applyUrl,
    'content-hash': contentHash,
    fields: parseFields(raw.fields),
  }
  return deepFreeze(structuredClone(snapshot))
}
