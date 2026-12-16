// W1-M: mapProfiles normalizes YAML skill switches and ordered resume alternatives.
// Pure and deterministic: no I/O, no clock, no randomness. Originals (evidence
// text, resume bodies) are never copied into the output; later stages receive
// opaque IDs only. See README.md in this directory for the full contract.

type RawRecord = Record<string, unknown>

export type MappingSettings = {
  skills?: unknown
  evidence?: unknown
  resumes?: unknown
  [key: string]: unknown
}

export type MappedSkill = {
  name: string
  'resume-id': string
  'resume-ids': string[]
  'evidence-ids': string[]
  titles: string[]
  keywords: string[]
}

export type MapProfilesResult =
  | {status: 'ready'; skills: MappedSkill[]}
  | {status: 'held'; code: 'unknown-reference'; message: string; skill: string; missing: string[]}

function fail(code: string, detail?: string): never {
  const message = detail ? `${code}: ${detail}` : code
  throw Object.assign(new Error(message), {code})
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown, field: string): string[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    fail('invalid-profile', `${field} must be a string array`)
  }
  return [...value as string[]]
}

function parseSwitch(value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['true', 'on', 'yes'].includes(normalized)) return true
    if (['false', 'off', 'no'].includes(normalized)) return false
  }
  fail('invalid-profile', `${field} must be a boolean switch`)
}

// Normalize skills given as a list (Profile shape) or as a YAML map
// (name -> switch / entry) into a list of entries with a name.
function normalizeSkills(raw: unknown): RawRecord[] {
  if (Array.isArray(raw)) {
    return raw.map((entry, index) => {
      if (!isRecord(entry)) fail('invalid-profile', `skills[${index}]`)
      return entry
    })
  }
  if (isRecord(raw)) {
    return Object.entries(raw).map(([name, value]) => {
      if (typeof value === 'boolean' || typeof value === 'string') {
        return {name, enabled: value}
      }
      if (isRecord(value)) return {...value, name}
      fail('invalid-profile', `skills.${name}`)
    })
  }
  fail('invalid-profile', 'skills must be an array or object')
}

export function enabledSkills(settings: MappingSettings): RawRecord[] {
  if (!isRecord(settings)) fail('invalid-profile', 'settings')
  return normalizeSkills(settings.skills).filter(skill => {
    if (typeof skill.name !== 'string' || !skill.name.trim()) {
      fail('invalid-profile', 'skill name')
    }
    return skill.enabled == null ? true : parseSwitch(skill.enabled, `skills.${skill.name}.enabled`)
  })
}

// Ordered resume alternatives for a skill, in declared preference order.
// Prefers the plural list, then the legacy singular id. Preserves order and
// duplicates exactly as declared so replay is byte-identical.
export function approvedMappings(skill: RawRecord): string[] {
  const candidates: string[] = []
  if (skill['resume-ids'] != null) {
    candidates.push(...stringArray(skill['resume-ids'], 'resume-ids'))
  }
  if (skill['resume-id'] != null) {
    if (typeof skill['resume-id'] !== 'string') fail('invalid-profile', 'resume-id must be a string')
    candidates.push(skill['resume-id'])
  }
  return candidates
}

function knownEvidenceIds(settings: MappingSettings): Set<string> {
  const known = new Set<string>()
  const evidence = settings.evidence
  if (Array.isArray(evidence)) {
    for (const entry of evidence) {
      if (isRecord(entry)) {
        if (typeof entry.id !== 'string') fail('invalid-profile', 'evidence entry must have a string id')
        known.add(entry.id)
      } else if (typeof entry === 'string') {
        known.add(entry)
      } else {
        fail('invalid-profile', 'evidence entry must be a string or an object with id')
      }
    }
  } else if (isRecord(evidence)) {
    for (const id of Object.keys(evidence)) known.add(id)
  } else if (evidence !== undefined) {
    fail('invalid-profile', 'evidence must be an array or object')
  }
  if (settings['evidence-ids'] != null) {
    for (const id of stringArray(settings['evidence-ids'], 'evidence-ids')) known.add(id)
  }
  return known
}

function resumeEvidence(settings: MappingSettings): Map<string, string[]> {
  const resumes = new Map<string, string[]>()
  if (settings.resumes !== undefined && !isRecord(settings.resumes)) {
    fail('invalid-profile', 'resumes must be an object')
  }
  if (isRecord(settings.resumes)) {
    for (const [id, refs] of Object.entries(settings.resumes)) {
      resumes.set(id, stringArray(refs, `resumes.${id}`))
    }
  }
  return resumes
}

function held(skill: string, missing: string[]): MapProfilesResult {
  const uniqueMissing = [...new Set(missing)]
  const suffix = uniqueMissing.length ? `: ${uniqueMissing.join(', ')}` : ''
  return {
    status: 'held',
    code: 'unknown-reference',
    message: `Unknown reference for skill ${skill}${suffix}`,
    skill,
    missing: uniqueMissing,
  }
}

export function mapProfiles(settings: MappingSettings): MapProfilesResult {
  if (!isRecord(settings)) fail('invalid-profile', 'settings')
  const evidenceKnown = knownEvidenceIds(settings)
  const resumes = resumeEvidence(settings)

  const mapped: MappedSkill[] = []
  for (const skill of enabledSkills(settings)) {
    const name = skill.name as string
    const evidenceIds = stringArray(skill['evidence-ids'], `skills.${name}.evidence-ids`)

    // Unknown evidence cited directly by the skill holds for the owner.
    const missingEvidence = evidenceIds.filter(id => !evidenceKnown.has(id))
    if (missingEvidence.length) return held(name, missingEvidence)

    const candidates = approvedMappings(skill)
    // Resolve the first eligible explicit choice in preference order. A
    // candidate is eligible when it exists and every evidence id it names
    // is known. Ineligible alternatives are skipped, not silently mapped:
    // if none is eligible the skill holds with every missing reference.
    let chosen: string | null = null
    const missing: string[] = []
    for (const candidate of candidates) {
      const refs = resumes.get(candidate)
      if (refs == null) {
        missing.push(candidate)
        continue
      }
      const unknownRefs = refs.filter(id => !evidenceKnown.has(id))
      if (unknownRefs.length) {
        missing.push(...unknownRefs)
        continue
      }
      chosen = candidate
      break
    }
    if (chosen == null) return held(name, missing.length ? missing : candidates)

    mapped.push({
      name,
      'resume-id': chosen,
      'resume-ids': candidates,
      'evidence-ids': evidenceIds,
      titles: stringArray(skill.titles, `skills.${name}.titles`),
      keywords: stringArray(skill.keywords, `skills.${name}.keywords`),
    })
  }
  return {status: 'ready', skills: mapped}
}
