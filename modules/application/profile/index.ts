// W5-P: resolveProfile selects the approved source for the active skill.
// Pure and deterministic: no I/O, clock or randomness. Input is untrusted
// (synthetic profiles in tests); malformed structure throws with code
// 'invalid-profile' (W1-M convention), while a missing or ambiguous
// mapping is a semantic hold for the owner, never a guessed source.
//
// Reuse over reimplementation: skill normalization and ordered resume
// alternatives come from W1-M (modules/profile/mapping). Eligibility
// mirrors mapProfiles - a candidate resume is eligible when it exists in
// resumes and every evidence id it names is known, and the skill's own
// evidence-ids must all be known - but resolution is targeted at the
// active skill only, so an unrelated broken skill cannot hold drafting
// for this one.
//
// Preference vs ambiguity: W1-M candidates carry declared preference
// order, so multiple eligible alternatives in one entry are NOT equally
// eligible - the first eligible explicit choice wins. Ambiguity is two
// or more distinct eligible sources across enabled entries naming the
// active skill: no rule ranks one mapping entry against another, so
// drafting pauses. Held reasons use
// the W5-C hold-reason shape ({code, message}, stable kebab-case code).
import {approvedMappings, enabledSkills} from '../../profile/mapping/index.ts'
import type {MappingSettings} from '../../profile/mapping/index.ts'

export type {MappingSettings}
export type HoldReason = {code: string, message: string}
export type ResolveProfileResult =
  | {status: 'ready', skill: string, source: string, 'evidence-ids': string[], titles: string[], keywords: string[]}
  | {status: 'held', code: 'missing-mapping' | 'ambiguous-mapping', message: string, skill: string, candidates: string[], reasons: HoldReason[]}

function fail(detail?: string): never {
  const message = detail ? 'invalid-profile: ' + detail : 'invalid-profile'
  throw Object.assign(new Error(message), {code: 'invalid-profile'})
}

function isRecord(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown, field: string): string[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) fail(field + ' must be a string array')
  return [...(value as string[])]
}

function knownEvidenceIds(settings: MappingSettings): Set<string> {
  const known = new Set<string>()
  const evidence = settings.evidence
  if (evidence !== undefined) {
    if (!Array.isArray(evidence)) fail('evidence must be an array of objects with id')
    for (const entry of evidence as unknown[]) {
      if (!isRecord(entry) || typeof (entry as {id: unknown}).id !== 'string') fail('evidence entry must be an object with a string id')
      known.add((entry as {id: string}).id)
    }
  }
  return known
}

function resumeEvidence(settings: MappingSettings): Map<string, string[]> {
  const resumes = new Map<string, string[]>()
  if (settings.resumes !== undefined && !isRecord(settings.resumes)) fail('resumes must be an object')
  if (isRecord(settings.resumes)) {
    for (const [id, refs] of Object.entries(settings.resumes as Record<string, unknown>)) {
      if (refs == null) fail('resumes.' + id + ' must be a string array')
      resumes.set(id, stringArray(refs, 'resumes.' + id))
    }
  }
  return resumes
}

function held(code: 'missing-mapping' | 'ambiguous-mapping', skill: string, candidates: string[]): ResolveProfileResult {
  const message = code === 'missing-mapping'
    ? 'No eligible approved source for skill ' + skill
    : 'Ambiguous approved source for skill ' + skill + ': ' + candidates.join(', ')
  return {status: 'held', code, message, skill, candidates, reasons: [{code, message}]}
}

export function resolveProfile(settings: MappingSettings, activeSkill: string): ResolveProfileResult {
  if (!isRecord(settings)) fail('settings')
  if (typeof activeSkill !== 'string' || !activeSkill.trim()) fail('active skill')
  const skill = activeSkill.trim()
  const known = knownEvidenceIds(settings)
  const resumes = resumeEvidence(settings)
  const matches = enabledSkills(settings).filter(entry => entry.name === skill)
  if (matches.length === 0) return held('missing-mapping', skill, [])
  const resolved: {source: string, entry: Record<string, unknown>}[] = []
  const seenSources = new Set<string>()
  for (const entry of matches) {
    const evidenceIds = stringArray(entry['evidence-ids'], 'skills.' + skill + '.evidence-ids')
    if (evidenceIds.some(id => !known.has(id))) continue
    for (const candidate of approvedMappings(entry)) {
      const refs = resumes.get(candidate)
      if (refs == null) continue
      if (refs.some(id => !known.has(id))) continue
      if (!seenSources.has(candidate)) {
        seenSources.add(candidate)
        resolved.push({source: candidate, entry})
      }
      break
    }
  }
  if (resolved.length === 0) return held('missing-mapping', skill, [])
  if (resolved.length > 1) return held('ambiguous-mapping', skill, resolved.map(item => item.source))
  const chosen = resolved[0]
  return {
    status: 'ready',
    skill,
    source: chosen.source,
    'evidence-ids': stringArray(chosen.entry['evidence-ids'], 'skills.' + skill + '.evidence-ids'),
    titles: stringArray(chosen.entry.titles, 'skills.' + skill + '.titles'),
    keywords: stringArray(chosen.entry.keywords, 'skills.' + skill + '.keywords'),
  }
}
