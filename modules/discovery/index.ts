import {createHash} from 'node:crypto'
import fixture from '../../fixtures/rust.json' with {type: 'json'}
import type {Job, Plan} from '../../contracts/v1.ts'

type RawRecord = Record<string, unknown>

type Conflict = {
  kind: 'same-id-conflict' | 'same-url-conflict' | 'shared-url-different-id'
  records: Job[]
}

type InvalidRecord = {
  code: string
  index: number
  record: unknown
}

const trackingParameters = new Set([
  'gclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'mc-cid',
  'mc-eid',
  '_hsenc',
  '_hsmi',
  'igshid',
  'yclid',
  'rb-clickid',
  's-cid',
  'mkt-tok',
  'vero-id',
  'oly-enc-id',
  'oly-anon-id'
])

function fail(code: string): never {
  const error = new Error(code) as Error & {code: string}
  error.code = code
  throw error
}

function isRecord(value: unknown): value is RawRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTrackingParameter(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('utm_') || trackingParameters.has(lower) || trackingParameters.has(lower.replaceAll('_', '-'))
}

function canonicalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) return null
  if (parsed.username || parsed.password) return null
  for (const key of [...parsed.searchParams.keys()]) {
    if (isTrackingParameter(key)) parsed.searchParams.delete(key)
  }
  if (parsed.hash === '#') parsed.hash = ''
  return parsed.toString()
}

function derivedId(url: string): string {
  return 'url:' + createHash('sha256').update(url).digest('hex')
}

function parseRecord(raw: unknown, index: number, onInvalid: (invalid: InvalidRecord) => void): {job: Job, explicitId: boolean} | null {
  if (!isRecord(raw)) {
    onInvalid({code: 'invalid-record', index, record: raw})
    return null
  }
  const company = typeof raw.company === 'string' ? raw.company.trim() : ''
  if (!company) {
    onInvalid({code: 'invalid-company', index, record: raw})
    return null
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (!title) {
    onInvalid({code: 'invalid-title', index, record: raw})
    return null
  }
  const url = canonicalUrl(raw.url)
  if (!url) {
    onInvalid({code: 'invalid-url', index, record: raw})
    return null
  }
  let description = ''
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== 'string') {
      onInvalid({code: 'invalid-description', index, record: raw})
      return null
    }
    description = raw.description.trim()
  }
  let id: string
  let explicitId = false
  if (raw.id === undefined || raw.id === null || (typeof raw.id === 'string' && raw.id.trim() === '')) {
    id = derivedId(url)
  } else if (typeof raw.id !== 'string' || /[\u0000-\u001f\u007f]/.test(raw.id)) {
    onInvalid({code: 'invalid-id', index, record: raw})
    return null
  } else {
    id = raw.id.trim()
    explicitId = true
  }
  return {
    job: {id, company, title, url, description},
    explicitId
  }
}

function readTerms(plan: Record<string, unknown>, key: string): string[] {
  const value = plan[key]
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('invalid-plan')
  const seen = new Set<string>()
  const terms: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') fail('invalid-plan')
    const term = item.trim()
    if (!term) continue
    const normal = term.toLowerCase()
    if (seen.has(normal)) continue
    seen.add(normal)
    terms.push(term)
  }
  return terms
}

function normalizePlan(plan: unknown): {titles: string[], keywords: string[]} {
  if (!isRecord(plan)) fail('invalid-plan')
  const titles = readTerms(plan, 'titles')
  const keywords = readTerms(plan, 'keywords')
  readTerms(plan, 'queries')
  return {titles, keywords}
}

function normalizedText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function containsTerm(haystack: string, term: string): boolean {
  const text = normalizedText(haystack)
  const needle = normalizedText(term)
  if (!needle) return false
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const prefix = /^[a-z0-9]/.test(needle) ? '(?<![a-z0-9])' : ''
  const suffix = /[a-z0-9]$/.test(needle) ? '(?![a-z0-9])' : ''
  return new RegExp(prefix + escaped + suffix).test(text)
}

function matchesPlan(job: Job, targets: {titles: string[], keywords: string[]}): boolean {
  if (targets.titles.some(term => containsTerm(job.title, term))) return true
  if (job.description && targets.keywords.some(term => containsTerm(job.description, term))) return true
  return false
}

async function readSnapshot(source: unknown): Promise<unknown[]> {
  let value = source
  if (typeof value === 'function') {
    value = await value()
  }
  if (!Array.isArray(value)) fail('invalid-snapshot')
  return value
}

function materialKey(job: Job): string {
  return JSON.stringify([job.company, job.title, job.url, job.description])
}

function copyJob(job: Job): Job {
  return {id: job.id, company: job.company, title: job.title, url: job.url, description: job.description}
}

function collapse(entries: {job: Job, explicitId: boolean}[], onConflict: (conflict: Conflict) => void): Job[] {
  const parent = entries.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root]
    while (parent[index] !== index) {
      const next = parent[index]
      parent[index] = root
      index = next
    }
    return root
  }
  const union = (a: number, b: number): void => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB)
  }
  const byId = new Map<string, number>()
  const byUrl = new Map<string, number>()
  entries.forEach((entry, index) => {
    const priorId = byId.get(entry.job.id)
    if (priorId === undefined) byId.set(entry.job.id, index)
    else union(index, priorId)
    const priorUrl = byUrl.get(entry.job.url)
    if (priorUrl === undefined) byUrl.set(entry.job.url, index)
    else union(index, priorUrl)
  })
  const groups = new Map<number, {job: Job, explicitId: boolean}[]>()
  entries.forEach((entry, index) => {
    const root = find(index)
    const group = groups.get(root)
    if (group) group.push(entry)
    else groups.set(root, [entry])
  })
  const jobs: Job[] = []
  for (const group of groups.values()) {
    const first = group[0]
    const firstMaterial = materialKey(first.job)
    const allSameMaterial = group.every(entry => materialKey(entry.job) === firstMaterial)
    if (allSameMaterial) {
      const explicitEntries = group.filter(entry => entry.explicitId)
      const distinctIds = new Set(explicitEntries.map(entry => entry.job.id))
      if (distinctIds.size > 1) {
        const chosen = explicitEntries[0]
        for (const other of explicitEntries.slice(1)) {
          if (other.job.id === chosen.job.id) continue
          onConflict({
            kind: 'shared-url-different-id',
            records: [copyJob(chosen.job), copyJob(other.job)]
          })
        }
        jobs.push(copyJob(chosen.job))
      } else if (explicitEntries.length > 0) {
        jobs.push(copyJob(explicitEntries[0].job))
      } else {
        jobs.push(copyJob(first.job))
      }
      continue
    }
    jobs.push(copyJob(first.job))
    const reported = new Set<string>([firstMaterial + '\u0000' + first.job.id])
    for (const entry of group.slice(1)) {
      const signature = materialKey(entry.job) + '\u0000' + entry.job.id
      if (reported.has(signature)) continue
      reported.add(signature)
      const kind = entry.job.id === first.job.id
        ? 'same-id-conflict'
        : entry.job.url === first.job.url
          ? 'same-url-conflict'
          : 'same-id-conflict'
      onConflict({
        kind,
        records: [copyJob(first.job), copyJob(entry.job)]
      })
    }
  }
  return jobs
}

export function create(options: unknown = {}): {
  scan: (plan: Plan) => Promise<Job[]>
  conflicts: () => Conflict[]
} {
  let source: unknown
  let onConflict: (conflict: Conflict) => void = () => {}
  let onInvalid: (invalid: InvalidRecord) => void = () => {}
  if (Array.isArray(options) || typeof options === 'function') {
    source = options
  } else if (isRecord(options)) {
    source = options.records ?? options.snapshot ?? options.jobs ?? []
    if (options.onConflict !== undefined) {
      if (typeof options.onConflict !== 'function') fail('invalid-options')
      onConflict = options.onConflict as (conflict: Conflict) => void
    }
    if (options.onInvalid !== undefined) {
      if (typeof options.onInvalid !== 'function') fail('invalid-options')
      onInvalid = options.onInvalid as (invalid: InvalidRecord) => void
    }
  } else if (options !== undefined) {
    fail('invalid-options')
  }
  let lastConflicts: Conflict[] = []
  const port = {
    async scan(plan: Plan): Promise<Job[]> {
      const targets = normalizePlan(plan)
      if (targets.titles.length === 0 && targets.keywords.length === 0) {
        lastConflicts = []
        return []
      }
      const rawRecords = await readSnapshot(source ?? [])
      const parsed: {job: Job, explicitId: boolean}[] = []
      rawRecords.forEach((raw, index) => {
        const entry = parseRecord(raw, index, onInvalid)
        if (entry && matchesPlan(entry.job, targets)) parsed.push(entry)
      })
      const conflicts: Conflict[] = []
      const jobs = collapse(parsed, conflict => {
        conflicts.push(conflict)
        onConflict(conflict)
      })
      lastConflicts = conflicts
      return jobs
    },
    conflicts(): Conflict[] {
      return lastConflicts.map(conflict => ({
        kind: conflict.kind,
        records: conflict.records.map(copyJob)
      }))
    }
  }
  return port
}

const offline = create({records: fixture.jobs})

export function scan(plan: Plan): Promise<Job[]> {
  return offline.scan(plan)
}
