// Selection of verified evidence for job requirements.
// Pure, offline and deterministic: no models, filesystem or network.
// Boundary discipline: all untrusted inputs are validated here, then the
// internal ranking logic trusts the parsed types.

export type EvidenceLevel = 'learning' | 'project' | 'professional'

export type Requirement = {
  id: string
  text: string
  required: boolean
  level?: EvidenceLevel
}

export type VerifiedFact = {
  id: string
  'source-digest': string
  range: {start: number, end: number}
  excerpt: string
  category: EvidenceLevel
  organization: string
  dates: {start: string, end: string}
  verification: string
}

export type VerifiedProfile = {facts: VerifiedFact[]}

export type Selection = {'requirement-id': string, 'fact-ids': string[]}
export type SelectionGap = {'requirement-id': string, code: 'mandatory-gap' | 'optional-gap', required: boolean}
export type SelectionResult =
  | {decision: 'ready', selections: Selection[], gaps: SelectionGap[]}
  | {decision: 'hold', selections: Selection[], gaps: SelectionGap[]}

type CodedError = Error & {code: string}

const LEVEL_RANK: Record<EvidenceLevel, number> = {learning: 1, project: 2, professional: 3}
const VERIFIED = new Set(['owner-verified', 'verified'])
const KNOWN_VERIFICATION = new Set([...VERIFIED, 'proposed', 'pending', 'rejected', 'unverified'])
const LEVELS = new Set<string>(Object.keys(LEVEL_RANK))

// Grammatical scaffolding only; unknown words must be matched by a fact.
const GRAMMAR = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'have', 'in', 'is', 'of', 'on', 'or',
  'the', 'to', 'with', 'you', 'your', 'will', 'must', 'should', 'has', 'having', 'experience', 'experienced',
  'years', 'year', 'yrs', 'yr', 'skills', 'skill', 'candidates', 'candidate', 'applicants', 'applicant',
  'strong', 'excellent', 'great', 'minimum', 'least', 'full', 'time', 'professional', 'commercial', 'industry',
  'paid', 'employment', 'background', 'required', 'requires', 'requirement', 'requirements'
])

function fail(code: string): never {
  const error = new Error(code) as CodedError
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function terms(text: string): Set<string> {
  const found = new Set<string>()
  const normalized = text.normalize('NFC').toLowerCase().replace(/['\u2019]s\b/gu, '')
  for (const token of normalized.match(/\p{L}[\p{L}\p{M}\d]*(?:\.[\p{L}\d]+)*(?:\+\+|#)?/gu) ?? []) {
    if (!GRAMMAR.has(token)) found.add(token)
  }
  return found
}

function parseRequirements(input: unknown): Requirement[] {
  if (!Array.isArray(input)) fail('invalid-requirement')
  const seen = new Set<string>()
  const out: Requirement[] = []
  for (const item of input) {
    if (!isRecord(item)) fail('invalid-requirement')
    if (typeof item.id !== 'string' || !item.id.trim()) fail('invalid-requirement')
    if (seen.has(item.id)) fail('duplicate-requirement-id')
    if (typeof item.text !== 'string' || !item.text.trim()) fail('invalid-requirement')
    if (typeof item.required !== 'boolean') fail('invalid-requirement')
    let level: EvidenceLevel | undefined
    if (item.level !== undefined) {
      if (typeof item.level !== 'string' || !LEVELS.has(item.level)) fail('invalid-requirement')
      level = item.level as EvidenceLevel
    }
    seen.add(item.id)
    out.push({id: item.id, text: item.text, required: item.required, level})
  }
  return out
}

function parseFacts(input: unknown): VerifiedFact[] {
  if (!isRecord(input) || !Array.isArray(input.facts)) fail('invalid-profile')
  const seen = new Set<string>()
  const out: VerifiedFact[] = []
  for (const item of input.facts) {
    if (!isRecord(item)) fail('invalid-fact')
    if (typeof item.id !== 'string' || !item.id.trim()) fail('invalid-fact')
    if (seen.has(item.id)) fail('duplicate-fact-id')
    if (typeof item['source-digest'] !== 'string' || !item['source-digest'].trim()) fail('invalid-fact')
    if (typeof item.excerpt !== 'string' || !item.excerpt.trim()) fail('invalid-fact')
    if (typeof item.organization !== 'string' || !item.organization.trim()) fail('invalid-fact')
    if (typeof item.category !== 'string' || !LEVELS.has(item.category)) fail('invalid-fact')
    if (typeof item.verification !== 'string' || !KNOWN_VERIFICATION.has(item.verification)) fail('invalid-fact')
    const range = item.range
    if (!isRecord(range) || !Number.isInteger(range.start) || !Number.isInteger(range.end) ||
        (range.start as number) < 0 || (range.end as number) <= (range.start as number)) fail('invalid-fact')
    // Half-open UTF-8 byte range must exactly bound the excerpt.
    if (Buffer.byteLength(item.excerpt, 'utf8') !== (range.end as number) - (range.start as number)) fail('invalid-fact')
    const dates = item.dates
    if (!isRecord(dates) || typeof dates.start !== 'string' || !dates.start.trim() ||
        typeof dates.end !== 'string' || !dates.end.trim()) fail('invalid-fact')
    seen.add(item.id)
    out.push({
      id: item.id,
      'source-digest': item['source-digest'],
      range: {start: range.start as number, end: range.end as number},
      excerpt: item.excerpt,
      category: item.category as EvidenceLevel,
      organization: item.organization,
      dates: {start: dates.start, end: dates.end},
      verification: item.verification
    })
  }
  return out
}

export function selectFacts(requirements: Requirement[], verifiedProfile: VerifiedProfile): SelectionResult {
  const reqs = parseRequirements(requirements)
  const facts = parseFacts(verifiedProfile)
  const eligible = facts.filter(fact => VERIFIED.has(fact.verification))
  const factTerms = new Map(eligible.map(fact => [fact.id, terms(fact.excerpt)]))

  const selections: Selection[] = []
  const gaps: SelectionGap[] = []

  for (const requirement of reqs) {
    const needed = terms(requirement.text)
    const minimumRank = LEVEL_RANK[requirement.level ?? 'professional']
    // A fact can satisfy a requirement only at or above the required level:
    // professional work may satisfy a project requirement, but project or
    // learning work can never satisfy professional tenure.
    const candidates = eligible.filter(fact => LEVEL_RANK[fact.category] >= minimumRank)
    const scored = candidates
      .map(fact => {
        const matched = [...needed].filter(term => factTerms.get(fact.id)?.has(term))
        return {id: fact.id, matched}
      })
      .filter(entry => needed.size === 0 || entry.matched.length > 0)
    const covered = new Set(scored.flatMap(entry => entry.matched))
    const supported = needed.size === 0 ? scored.length > 0 : covered.size === needed.size
    // Deterministic ranking: most matched terms first, then fact id ascending.
    // Supporting facts are only those contributing at least one needed term
    // (or, for term-free tenure requirements, the highest-ranked candidate).
    let supporting: string[]
    if (!supported) {
      supporting = []
    } else if (needed.size === 0) {
      supporting = [...scored].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).slice(0, 1).map(entry => entry.id)
    } else {
      supporting = [...scored]
        .sort((a, b) => b.matched.length - a.matched.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(entry => entry.id)
    }
    selections.push({'requirement-id': requirement.id, 'fact-ids': supporting})
    if (!supported) {
      gaps.push({
        'requirement-id': requirement.id,
        code: requirement.required ? 'mandatory-gap' : 'optional-gap',
        required: requirement.required
      })
    }
  }

  const decision = gaps.some(gap => gap.required) ? 'hold' : 'ready'
  return {decision, selections, gaps} as SelectionResult
}
