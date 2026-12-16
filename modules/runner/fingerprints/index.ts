import { canonicalJson, sha256Hex } from '../../history/artifacts.ts'

export const FINGERPRINT_VERSION = 1

export type FingerprintErrorCode = 'invalid-fingerprint-inputs'

export class FingerprintError extends Error {
  code: FingerprintErrorCode

  constructor(code: FingerprintErrorCode) {
    super(code)
    this.name = 'FingerprintError'
    this.code = code
  }
}

export type FingerprintFact = {
  id: string
  [key: string]: unknown
}

export type FingerprintOpening = {
  id: string
  [key: string]: unknown
}

export type FingerprintInputs = {
  facts: FingerprintFact[]
  settings: Record<string, unknown>
  opening: FingerprintOpening
}

const DIGEST_RE = /^[0-9a-f]{64}$/
const INPUT_KEYS = ['facts', 'settings', 'opening']

const fail = (): never => {
  throw new FingerprintError('invalid-fingerprint-inputs')
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if (Object.prototype.toString.call(value) !== '[object Object]') return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const descriptors = Object.getOwnPropertyDescriptors(value)
  for (const key of Reflect.ownKeys(descriptors)) {
    const descriptor = descriptors[key]
    if (typeof key === 'symbol') return false
    if (descriptor.get !== undefined || descriptor.set !== undefined) return false
    if (!descriptor.enumerable) return false
  }
  return true
}

const hasExactKeys = (value: Record<string, unknown>, keys: string[]): boolean => {
  const actual = Object.keys(value)
  if (actual.length !== keys.length) return false
  return keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

// Only plain JSON values are fingerprintable: a value that cannot be
// serialized canonically must fail closed instead of hashing ambiguously.
const assertJsonValue = (value: unknown, seen: Set<object>): void => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail()
    return
  }
  if (Array.isArray(value)) {
    if (Object.getOwnPropertySymbols(value).length !== 0) fail()
    if (Object.getOwnPropertyNames(value).length !== value.length + 1) fail()
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      if (descriptor === undefined || descriptor.enumerable !== true) fail()
      if (descriptor.get !== undefined || descriptor.set !== undefined) fail()
    }
    if (seen.has(value)) fail()
    seen.add(value)
    for (const item of value) assertJsonValue(item, seen)
    seen.delete(value)
    return
  }
  if (isRecord(value)) {
    if (seen.has(value)) fail()
    seen.add(value)
    for (const item of Object.values(value)) assertJsonValue(item, seen)
    seen.delete(value)
    return
  }
  fail()
}

const parseFact = (input: unknown): FingerprintFact => {
  if (!isRecord(input) || typeof input.id !== 'string' || input.id.length === 0) fail()
  assertJsonValue(input, new Set())
  return input as FingerprintFact
}

const parseOpening = (input: unknown): FingerprintOpening => {
  if (!isRecord(input) || typeof input.id !== 'string' || input.id.length === 0) fail()
  assertJsonValue(input, new Set())
  return input as FingerprintOpening
}

const parseInputs = (input: unknown): FingerprintInputs => {
  if (!isRecord(input) || !hasExactKeys(input, INPUT_KEYS)) fail()
  if (!Array.isArray(input.facts)) fail()
  assertJsonValue(input.facts, new Set())
  const facts = input.facts.map(parseFact)
  const ids = new Set<string>()
  for (const fact of facts) {
    if (ids.has(fact.id)) fail()
    ids.add(fact.id)
  }
  if (!isRecord(input.settings)) fail()
  assertJsonValue(input.settings, new Set())
  return { facts, settings: input.settings, opening: parseOpening(input.opening) }
}

export const fingerprintInputs = (input: unknown): string => {
  const { facts, settings, opening } = parseInputs(input)
  const consumedFacts = [...facts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return sha256Hex(Buffer.from(canonicalJson({
    version: FINGERPRINT_VERSION,
    facts: consumedFacts,
    settings,
    opening,
  }), 'utf8'))
}

export const approvalInvalidated = (previousFingerprint: unknown, nextFingerprint: unknown): boolean => {
  if (typeof previousFingerprint !== 'string' || !DIGEST_RE.test(previousFingerprint)) fail()
  if (typeof nextFingerprint !== 'string' || !DIGEST_RE.test(nextFingerprint)) fail()
  return previousFingerprint !== nextFingerprint
}
