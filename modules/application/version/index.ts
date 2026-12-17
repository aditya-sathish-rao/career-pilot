// W5-V: canonical v2 manifest for a grounded application kit.
//
// The manifest binds everything an approval is approving into one digest:
// the validated W5-C v2 kit (draft, answers, facts, selection, requirements
// and the PDF hash), the opening identity and its content hash, the selected
// source hashes, derived selected-fact hashes, policy and template versions,
// the cover letter claims, and the form snapshot digest. The digest is
// SHA-256 over the UTF-8 canonical JSON of the manifest (recursively sorted
// object keys, preserved array order, finite safe integers only, explicit
// schema version 2). Volatile display timestamps are excluded before
// validation and hashing, exactly as in W5-C.
//
// All input is untrusted. Validation concentrates here and in W5-C's parsers
// at this boundary; the manifest is built only from validated values, so a
// built manifest is trusted internally and re-parsing it must recompute
// every derived binding or fail with manifest-mismatch.
//
// Stable error codes (carried on Error.code), shared with W5-C where the
// failure is W5-C's: extra-field, invalid-record, unknown-schema-version,
// dangling-fact-id, dangling-requirement-id, unsupported-value, plus
// pdf-hash-mismatch (supplied PDF bytes do not hash to the kit's
// pdf-sha256) and manifest-mismatch (a manifest's derived bindings do not
// recompute from its kit).
import {createHash} from 'node:crypto'
import {canonicalJson, digestKit as digestValidatedKit, parseKit} from '../contracts/index.ts'
import type {Claim, Kit} from '../contracts/index.ts'

export {canonicalJson}

export type CodedError = Error & {code: string}

function fail(code: string, detail?: string): never {
  const error = new Error(detail ? `${code}: ${detail}` : code) as CodedError
  error.code = code
  throw error
}

const HEX64 = /^[0-9a-f]{64}$/

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data, typeof data === 'string' ? 'utf8' : undefined).digest('hex')
}

// Hash of the exact PDF bytes. One changed byte changes this hash, and
// therefore every digest that binds it.
export function pdfSha256(pdfBytes: Uint8Array): string {
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.byteLength === 0) {
    fail('invalid-record', 'pdfBytes must be non-empty bytes')
  }
  return sha256Hex(pdfBytes)
}

export type SelectedSource = {'source-id': string, 'sha256': string}
export type SelectedFact = {'fact-id': string, 'sha256': string}

export type Manifest = {
  'schema-version': 2
  'opening-id': string
  'opening-sha256': string
  'selected-sources': SelectedSource[]
  'selected-facts': SelectedFact[]
  'policy-version': string
  'template-versions': {resume: string, letter: string}
  letter: Claim[]
  'form-snapshot-digest': string | null
  kit: Kit
  'kit-digest': string
  'pdf-sha256': string
}

// Builder input: the manifest fields plus the W5-C kit. pdfBytes is optional;
// when supplied it must hash to the kit's pdf-sha256, so a stale kit hash is
// rejected instead of being silently replaced. A built Manifest is also
// valid builder input (idempotent replay), with pdfBytes still optional.
export type ManifestInput = {
  kit: Kit
  'opening-id': string
  'opening-sha256': string
  'selected-sources'?: SelectedSource[]
  'policy-version': string
  'template-versions': {resume: string, letter: string}
  letter?: Claim[]
  'form-snapshot-digest'?: string | null
  pdfBytes?: Uint8Array
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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

function hex64(value: unknown): string {
  if (typeof value !== 'string' || !HEX64.test(value)) fail('invalid-record', 'expected 64 lowercase hex characters')
  return value
}

// Volatile display keys excluded from the digest (removed recursively).
// The set matches W5-C so a kit and its manifest strip identically.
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

function parseSources(value: unknown): SelectedSource[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('invalid-record', 'selected-sources must be an array')
  const seen = new Set<string>()
  return value.map(source => {
    if (!isRecord(source)) fail('invalid-record', 'selected source must be an object')
    checkKeys(source, ['source-id', 'sha256'])
    const id = nonEmptyString(source['source-id'])
    if (seen.has(id)) fail('invalid-record', `duplicate source id ${id}`)
    seen.add(id)
    return {'source-id': id, 'sha256': hex64(source['sha256'])}
  })
}

function parseSelectedFacts(value: unknown): SelectedFact[] {
  if (!Array.isArray(value)) fail('invalid-record', 'selected-facts must be an array')
  const seen = new Set<string>()
  return value.map(entry => {
    if (!isRecord(entry)) fail('invalid-record', 'selected fact must be an object')
    checkKeys(entry, ['fact-id', 'sha256'])
    const id = nonEmptyString(entry['fact-id'])
    if (seen.has(id)) fail('invalid-record', `duplicate fact id ${id}`)
    seen.add(id)
    return {'fact-id': id, 'sha256': hex64(entry['sha256'])}
  })
}

function parseTemplateVersions(value: unknown): {resume: string, letter: string} {
  if (!isRecord(value)) fail('invalid-record', 'template-versions must be an object')
  checkKeys(value, ['resume', 'letter'])
  return {resume: nonEmptyString(value.resume), letter: nonEmptyString(value.letter)}
}

function parseLetter(value: unknown, factIds: Set<string>): Claim[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('invalid-record', 'letter must be an array of claims')
  return value.map(claim => {
    if (!isRecord(claim)) fail('invalid-record', 'letter claim must be an object')
    checkKeys(claim, ['text', 'fact-ids'])
    const text = nonEmptyString(claim.text)
    const ids = claim['fact-ids']
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => typeof id === 'string' && id.length > 0)) {
      fail('invalid-record', 'letter claim needs at least one fact-id')
    }
    if (new Set(ids).size !== ids.length) fail('invalid-record', 'duplicate fact-id in letter claim')
    for (const id of ids) {
      if (!factIds.has(id)) fail('dangling-fact-id', id)
    }
    return {text, 'fact-ids': [...ids]}
  })
}

function parseFormSnapshotDigest(value: unknown): string | null {
  if (value === undefined || value === null) return null
  return hex64(value)
}

// Selected-fact hashes are derived, never caller-supplied: SHA-256 over the
// canonical JSON of the exact fact record, in kit order. Array order is
// data, so reordering kit facts changes the derived list and the digest.
function deriveSelectedFacts(kit: Kit): SelectedFact[] {
  return kit.facts.map(fact => ({
    'fact-id': fact.id,
    'sha256': sha256Hex(canonicalJson({id: fact.id, text: fact.text})),
  }))
}

// Fields a builder input may carry. The derived manifest fields
// (selected-facts, kit-digest, pdf-sha256) are accepted on input only so a
// built manifest can be replayed through buildManifest; they are checked
// against the kit and rejected when they disagree (see parseManifest).
const INPUT_KEYS = [
  'kit', 'opening-id', 'opening-sha256', 'selected-sources', 'policy-version',
  'template-versions', 'letter', 'form-snapshot-digest', 'pdfBytes',
]
const MANIFEST_KEYS = [
  'schema-version', 'opening-id', 'opening-sha256', 'selected-sources',
  'selected-facts', 'policy-version', 'template-versions', 'letter',
  'form-snapshot-digest', 'kit', 'kit-digest', 'pdf-sha256',
]

export function buildManifest(input: unknown): Manifest {
  if (!isRecord(input)) fail('invalid-record', 'manifest input must be an object')
  const pdfBytes = input.pdfBytes
  const stripped = stripVolatile(input) as Record<string, unknown>
  const isManifest = 'schema-version' in stripped || 'kit-digest' in stripped || 'selected-facts' in stripped
  if (isManifest) {
    checkKeys(stripped, MANIFEST_KEYS.filter(key => key !== 'selected-facts' && key !== 'kit-digest' && key !== 'pdf-sha256'), [...MANIFEST_KEYS, 'pdfBytes'])
    if ('schema-version' in stripped) {
      if (typeof stripped['schema-version'] !== 'number' || !Number.isSafeInteger(stripped['schema-version'])) {
        fail('invalid-record', 'schema-version must be a safe integer')
      }
      if (stripped['schema-version'] !== 2) fail('unknown-schema-version', String(stripped['schema-version']))
    }
  } else {
    checkKeys(stripped, ['kit', 'opening-id', 'opening-sha256', 'policy-version', 'template-versions'], INPUT_KEYS)
  }

  const kit = parseKit(stripped.kit)
  const factIds = new Set(kit.facts.map(fact => fact.id))

  if (pdfBytes !== undefined && pdfSha256(pdfBytes as Uint8Array) !== kit['pdf-sha256']) {
    fail('pdf-hash-mismatch', 'pdfBytes do not hash to the kit pdf-sha256')
  }

  const manifest: Manifest = {
    'schema-version': 2,
    'opening-id': nonEmptyString(stripped['opening-id']),
    'opening-sha256': hex64(stripped['opening-sha256']),
    'selected-sources': parseSources(stripped['selected-sources']),
    'selected-facts': deriveSelectedFacts(kit),
    'policy-version': nonEmptyString(stripped['policy-version']),
    'template-versions': parseTemplateVersions(stripped['template-versions']),
    letter: parseLetter(stripped.letter, factIds),
    'form-snapshot-digest': parseFormSnapshotDigest(stripped['form-snapshot-digest']),
    kit,
    'kit-digest': digestValidatedKit(kit),
    'pdf-sha256': kit['pdf-sha256'],
  }

  // Replay of a built manifest: any derived binding carried on the input
  // must recompute exactly, or the input is a tampered manifest.
  if (isManifest) {
    if ('selected-facts' in stripped && canonicalJson(parseSelectedFacts(stripped['selected-facts'])) !== canonicalJson(manifest['selected-facts'])) {
      fail('manifest-mismatch', 'selected-facts do not recompute from the kit')
    }
    if ('kit-digest' in stripped && stripped['kit-digest'] !== manifest['kit-digest']) {
      fail('manifest-mismatch', 'kit-digest does not recompute from the kit')
    }
    if ('pdf-sha256' in stripped && stripped['pdf-sha256'] !== manifest['pdf-sha256']) {
      fail('manifest-mismatch', 'pdf-sha256 does not match the kit')
    }
  }
  return manifest
}

// Validate a built manifest as untrusted input. Equivalent to buildManifest
// on manifest-shaped input: every derived binding must recompute.
export function parseManifest(input: unknown): Manifest {
  if (!isRecord(input)) fail('invalid-record', 'manifest must be an object')
  if (!('schema-version' in input)) fail('invalid-record', 'missing field schema-version')
  return buildManifest(input)
}

// SHA-256 over the UTF-8 canonical JSON of the validated manifest.
// Returns lowercase hex.
export function manifestDigest(manifest: unknown): string {
  return sha256Hex(canonicalJson(parseManifest(manifest)))
}

// The W5-V digest: build the canonical v2 manifest from builder input (or
// replay a built manifest) and hash it. Key reordering preserves the hash;
// array reordering and any change to the kit, letter, opening, sources,
// versions, form snapshot or PDF bytes invalidates it. Volatile display
// timestamps are excluded before validation and hashing.
export function digestKit(input: unknown): string {
  return manifestDigest(buildManifest(input))
}
