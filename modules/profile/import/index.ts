import {createHash} from 'node:crypto'

export type FactCategory =
  | 'employment'
  | 'education'
  | 'project'
  | 'skill'
  | 'achievement'
  | 'other'

export type FactDates = {start: string, end: string | null}

export type ImportSource = {
  'source-id': string
  text: string
  digest?: string
}

export type Fact = {
  id: string
  'source-id': string
  'source-digest': string
  start: number
  end: number
  excerpt: string
  category: FactCategory
  organization: string | null
  dates: FactDates | null
  verification: 'proposed' | 'verified'
}

export type ReconciledSource = {facts: Fact[], invalidated: string[]}

const CATEGORIES = new Set<string>([
  'employment',
  'education',
  'project',
  'skill',
  'achievement',
  'other',
])

// Source text is untrusted input; size is bounded so a single import
// cannot exhaust memory before any fact is proposed.
const MAX_SOURCE_BYTES = 1_000_000

function fail(code: string, detail?: string): never {
  const message = detail ? `${code}: ${detail}` : code
  throw Object.assign(new Error(message), {code})
}

export function sourceDigest(text: string): string {
  if (typeof text !== 'string') fail('invalid-source', 'text must be a string')
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function validateSource(source: ImportSource): {text: string, digest: string} {
  if (!source || typeof source !== 'object') fail('invalid-source', 'source')
  if (typeof source['source-id'] !== 'string' || !source['source-id'].trim()) {
    fail('invalid-source', 'source-id must be a non-empty string')
  }
  if (typeof source.text !== 'string') fail('invalid-source', 'text must be a string')
  if (Buffer.byteLength(source.text, 'utf8') > MAX_SOURCE_BYTES) {
    fail('source-too-large', String(MAX_SOURCE_BYTES))
  }
  const text = Buffer.from(source.text, 'utf8').toString('utf8')
  const digest = sourceDigest(text)
  if (source.digest !== undefined && source.digest !== digest) {
    fail('source-digest-mismatch', source['source-id'])
  }
  return {text, digest}
}

function parseDates(value: string): FactDates | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const range = trimmed.match(/^(\d{4})\s*-\s*(\d{4}|present)$/i)
  if (range) return {start: range[1], end: range[2].toLowerCase()}
  if (/^\d{4}$/.test(trimmed)) return {start: trimmed, end: null}
  return null
}

function factId(sourceId: string, digest: string, start: number, end: number): string {
  const key = createHash('sha256')
    .update(`${sourceId}\0${digest}\0${start}\0${end}`, 'utf8')
    .digest('hex')
  return `fact-${key.slice(0, 16)}`
}

/**
 * Extract candidate facts from one untrusted source. Every fact is
 * returned as 'proposed'; only {@link verifyFact} promotes a fact, and
 * only the owner calls it. Line order is preserved so resume
 * alternatives keep their relative order. A line of the form
 * `organization | category | dates | excerpt` is parsed into
 * organization, category and dates; any other non-empty line becomes a
 * proposed 'other' fact with no organization or dates.
 */
export function proposeEvidence(source: ImportSource): Fact[] {
  const {text, digest} = validateSource(source)
  const facts: Fact[] = []

  let lineByteStart = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed) {
      // The excerpt is the trimmed line; its byte range is located
      // inside the line rather than assuming the line is unindented.
      const offsetInLine = line.indexOf(trimmed)
      const start = lineByteStart + Buffer.byteLength(line.slice(0, offsetInLine), 'utf8')
      const end = start + Buffer.byteLength(trimmed, 'utf8')
      const parts = trimmed.split('|').map(part => part.trim())

      let category: FactCategory = 'other'
      let organization: string | null = null
      let dates: FactDates | null = null
      const excerpt = trimmed
      if (parts.length >= 4) {
        organization = parts[0] || null
        category = (CATEGORIES.has(parts[1].toLowerCase())
          ? parts[1].toLowerCase()
          : 'other') as FactCategory
        dates = parseDates(parts[2])
      }

      facts.push({
        id: factId(source['source-id'], digest, start, end),
        'source-id': source['source-id'],
        'source-digest': digest,
        start,
        end,
        excerpt,
        category,
        organization,
        dates,
        verification: 'proposed',
      })
    }
    lineByteStart += Buffer.byteLength(line, 'utf8') + 1
  }
  return facts
}

/**
 * The owner verification step: promote exactly one proposed fact.
 * Returns a new array; the input is never mutated.
 */
export function verifyFact(facts: Fact[], factId: string): Fact[] {
  if (!Array.isArray(facts)) fail('invalid-facts', 'facts must be an array')
  const index = facts.findIndex(fact => fact.id === factId)
  if (index === -1) fail('unknown-fact', factId)
  return facts.map((fact, position) =>
    position === index ? {...fact, verification: 'verified' as const} : fact,
  )
}

/**
 * Re-derive facts for one source and retain prior verification only
 * where the stored excerpt still equals the source slice at the
 * fact's ID. Editing the source changes its digest, so its spans get
 * fresh IDs and verified facts are returned as proposed (listed in
 * `invalidated`). The source's facts are replaced in place; facts
 * from other sources keep their order and are carried through
 * untouched.
 */
export function reconcileSource(facts: Fact[], source: ImportSource): ReconciledSource {
  if (!Array.isArray(facts)) fail('invalid-facts', 'facts must be an array')
  const {text} = validateSource(source)
  const bytes = Buffer.from(text, 'utf8')
  const fresh = proposeEvidence(source)

  const priorById = new Map(
    facts
      .filter(fact => fact['source-id'] === source['source-id'])
      .map(fact => [fact.id, fact]),
  )
  const invalidated: string[] = []
  const retained = fresh.map(span => {
    const prior = priorById.get(span.id)
    if (!prior || prior.verification !== 'verified') return span
    const slice = bytes.subarray(span.start, span.end).toString('utf8')
    if (prior.excerpt !== slice) {
      invalidated.push(prior.id)
      return span
    }
    return {...span, verification: 'verified' as const}
  })

  for (const fact of facts) {
    if (fact['source-id'] === source['source-id'] && fact.verification === 'verified'
      && !retained.some(span => span.id === fact.id)) {
      invalidated.push(fact.id)
    }
  }

  const combined: Fact[] = []
  let inserted = false
  for (const fact of facts) {
    if (fact['source-id'] === source['source-id']) {
      if (!inserted) {
        combined.push(...retained)
        inserted = true
      }
    } else {
      combined.push(fact)
    }
  }
  if (!inserted) combined.push(...retained)

  return {facts: combined, invalidated}
}
