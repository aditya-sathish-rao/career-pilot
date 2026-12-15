import type {Plan, Profile} from '../../contracts/v1.ts'

const EVIDENCE_LEVELS = new Set(['learning', 'project', 'professional'])

function fail(code: string, detail?: string): never {
  const message = detail ? `${code}: ${detail}` : code
  throw Object.assign(new Error(message), {code})
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    fail('invalid-profile', `${field} must be a string array`)
  }
  return value
}

function normalizePhrase(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function bannedPhrasePattern(phrase: string): RegExp | null {
  const needle = normalizePhrase(phrase)
  if (!needle) return null
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`)
}

function compareText(a: string, b: string): number {
  const al = a.toLowerCase()
  const bl = b.toLowerCase()
  if (al < bl) return -1
  if (al > bl) return 1
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function addUnique(target: Map<string, string>, value: string): void {
  const trimmed = value.trim()
  if (!trimmed) return
  const key = trimmed.toLowerCase()
  if (!target.has(key)) target.set(key, trimmed)
}

export function compile(profile: Profile): Plan {
  if (!profile || typeof profile !== 'object') fail('invalid-profile', 'profile')
  if (!Array.isArray(profile.evidence)) fail('invalid-profile', 'evidence must be an array')
  if (!Array.isArray(profile.skills)) fail('invalid-profile', 'skills must be an array')
  if (!profile.resumes || typeof profile.resumes !== 'object' || Array.isArray(profile.resumes)) {
    fail('invalid-profile', 'resumes must be an object')
  }

  const evidenceIds = new Set<string>()
  for (const entry of profile.evidence) {
    if (!entry || typeof entry !== 'object') fail('invalid-profile', 'evidence entry')
    if (typeof entry.id !== 'string' || !entry.id) fail('invalid-profile', 'evidence id')
    if (typeof entry.text !== 'string') fail('invalid-profile', 'evidence text')
    if (!EVIDENCE_LEVELS.has(entry.level)) fail('unknown-evidence-level', entry.id)
    if (evidenceIds.has(entry.id)) fail('duplicate-evidence-id', entry.id)
    evidenceIds.add(entry.id)
  }

  const resumeIds = new Set<string>()
  for (const [resumeId, evidenceRefs] of Object.entries(profile.resumes)) {
    if (!resumeId) fail('invalid-profile', 'resume id')
    if (resumeIds.has(resumeId)) fail('duplicate-resume-id', resumeId)
    resumeIds.add(resumeId)
    const refs = requireStringArray(evidenceRefs, `resumes.${resumeId}`)
    for (const ref of refs) {
      if (!evidenceIds.has(ref)) fail('unknown-evidence', `${resumeId}:${ref}`)
    }
  }

  for (const skill of profile.skills) {
    if (!skill || typeof skill !== 'object') fail('invalid-profile', 'skill entry')
    if (typeof skill.name !== 'string' || !skill.name.trim()) fail('invalid-profile', 'skill name')
    if (typeof skill.enabled !== 'boolean') fail('invalid-profile', `skills.${skill.name}.enabled`)
    requireStringArray(skill.titles, `skills.${skill.name}.titles`)
    requireStringArray(skill.keywords, `skills.${skill.name}.keywords`)
    const skillEvidence = requireStringArray(skill['evidence-ids'], `skills.${skill.name}.evidence-ids`)
    if (typeof skill['resume-id'] !== 'string' || !resumeIds.has(skill['resume-id'])) {
      fail('unknown-resume', `${skill.name}:${String(skill['resume-id'])}`)
    }
    for (const ref of skillEvidence) {
      if (!evidenceIds.has(ref)) fail('unknown-evidence', `${skill.name}:${ref}`)
    }
  }

  const excludedTitlePatterns = requireStringArray(profile['excluded-titles'], 'excluded-titles')
    .map(bannedPhrasePattern)
    .filter((pattern): pattern is RegExp => pattern !== null)
  const isExcludedTitle = (value: string): boolean => {
    const haystack = normalizePhrase(value)
    return excludedTitlePatterns.some(pattern => pattern.test(haystack))
  }
  requireStringArray(profile['excluded-companies'], 'excluded-companies')

  const titleMap = new Map<string, string>()
  const keywordMap = new Map<string, string>()

  for (const skill of profile.skills) {
    if (!skill.enabled) continue
    for (const title of skill.titles) addUnique(titleMap, title)
    for (const keyword of skill.keywords) addUnique(keywordMap, keyword)
  }

  const titles = [...titleMap.values()]
    .filter(value => !isExcludedTitle(value))
    .sort(compareText)
  const keywords = [...keywordMap.values()]
    .filter(value => !isExcludedTitle(value))
    .sort(compareText)

  const queryMap = new Map<string, string>()
  for (const value of [...titles, ...keywords]) addUnique(queryMap, value)
  const queries = [...queryMap.values()]
    .filter(value => !isExcludedTitle(value))
    .sort(compareText)

  return {titles, keywords, queries}
}
