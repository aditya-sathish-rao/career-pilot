import {createHash, randomUUID} from 'node:crypto'
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {isIP} from 'node:net'
import {join, resolve} from 'node:path'

// Private leads digest (Wave 4, W4-D).
//
// Uncertain leads go to this private digest only; they never become
// applications here. Dismissals are private, persistent state keyed by
// opening identity, so they survive restart without hiding a new
// requisition for the same employer.
//
// Digest output shape (stable, documented in README.md):
//   {version: 1, entries: [{key, sources, 'source-urls', 'lead-count',
//     'first-observed-at', 'last-observed-at'}],
//    counts: {'input-leads', 'valid-leads', 'invalid-leads',
//     'duplicate-leads', groups, 'visible-groups', 'visible-leads',
//     'dismissed-groups', 'dismissed-leads', 'by-source'}}
// No lead free text (excerpt, role, company) is copied into the output:
// the role contributes only a short hash to a derived opening key and
// the excerpt is never copied.

export type Lead = {
  source?: string
  'source-url'?: string
  excerpt?: string
  'observed-at'?: string
  'posted-at'?: string
  'employer-url'?: string
  role?: string
  'opening-id'?: string
  'requisition-id'?: string
  'posting-id'?: string
  company?: string
}

export type DigestEntry = {
  key: string
  sources: string[]
  'source-urls': string[]
  'lead-count': number
  'first-observed-at': string | null
  'last-observed-at': string | null
}

export type DigestCounts = {
  'input-leads': number
  'valid-leads': number
  'invalid-leads': number
  'duplicate-leads': number
  groups: number
  'visible-groups': number
  'visible-leads': number
  'dismissed-groups': number
  'dismissed-leads': number
  'by-source': Record<string, number>
}

export type Digest = {
  version: 1
  entries: DigestEntry[]
  counts: DigestCounts
}

export type DigestState = {version: 1, dismissed: string[]}

export type DigestStore = {
  read: () => unknown
  write: (state: DigestState) => unknown
}

export type DigestOptions = {root?: string, store?: DigestStore}

export type DigestPort = {
  buildDigest: (leads: unknown) => Promise<Digest>
  dismiss: (keyOrLead: unknown) => Promise<string[]>
  dismissed: () => Promise<string[]>
}

type ValidLead = {
  key: string
  source: string
  'source-url': string
  observedAt: string | null
}

function fail(code: string): never {
  const error = new Error(code) as Error & {code: string}
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const MAX_URL_LENGTH = 2048
const MAX_KEY_LENGTH = MAX_URL_LENGTH + 'source:'.length + '#r:'.length + 16

const trackingParameters = new Set([
  'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'mc-cid', 'mc-eid',
  '_hsenc', '_hsmi', 'igshid', 'yclid', 'rb-clickid', 's-cid', 'mkt-tok',
  'vero-id', 'oly-enc-id', 'oly-anon-id'
])

function isTrackingParameter(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('utm_') || trackingParameters.has(lower) ||
    trackingParameters.has(lower.replaceAll('_', '-'))
}

function canonicalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH) return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const hostname = parsed.hostname
  const bareHost = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  if (parsed.protocol !== 'https:' || !hostname.includes('.') || isIP(bareHost) ||
      parsed.username || parsed.password || parsed.port || /\.(local|internal|localhost|lan)\.?$/.test(hostname)) return null
  for (const key of [...parsed.searchParams.keys()]) {
    if (isTrackingParameter(key)) parsed.searchParams.delete(key)
  }
  parsed.hash = ''
  const canonical = parsed.toString()
  return canonical.length > MAX_URL_LENGTH ? null : canonical
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function roleSuffix(lead: Record<string, unknown>): string {
  if (typeof lead.role !== 'string') return ''
  const role = normalizeText(lead.role)
  if (!role) return ''
  const hash = createHash('sha256').update(role).digest('hex').slice(0, 16)
  return '#r:' + hash
}

function explicitId(lead: Record<string, unknown>): string | null {
  for (const field of ['opening-id', 'requisition-id', 'posting-id']) {
    const value = lead[field]
    if (typeof value === 'string') {
      const id = value.trim()
      if (id && id.length > 256) continue
      if (id && /^[A-Za-z0-9][A-Za-z0-9:._/-]*$/.test(id)) return id
    }
  }
  return null
}

export function openingKey(lead: unknown): string {
  if (!isRecord(lead)) fail('invalid-lead')
  const id = explicitId(lead)
  if (id) return 'opening:' + id
  const employerUrl = canonicalUrl(lead['employer-url'])
  if (employerUrl) return 'url:' + employerUrl + roleSuffix(lead)
  const sourceUrl = canonicalUrl(lead['source-url'])
  if (sourceUrl) return 'source:' + sourceUrl + roleSuffix(lead)
  return fail('invalid-lead')
}

function validSource(lead: Record<string, unknown>): string {
  const raw = lead.source
  if (typeof raw !== 'string') return 'unknown'
  const source = raw.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(source) ? source : 'unknown'
}

function observedAt(lead: Record<string, unknown>): string | null {
  const value = lead['observed-at']
  if (typeof value !== 'string') return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function parseLead(raw: unknown): ValidLead | null {
  if (!isRecord(raw)) return null
  const sourceUrl = canonicalUrl(raw['source-url'])
  if (!sourceUrl) return null
  let key: string
  try {
    key = openingKey(raw)
  } catch {
    return null
  }
  return {key, source: validSource(raw), 'source-url': sourceUrl, observedAt: observedAt(raw)}
}

function validKey(value: unknown, code: string): string {
  if (typeof value !== 'string') fail(code)
  const key = value.trim()
  if (!key || key.length > MAX_KEY_LENGTH || /[\u0000-\u001f\u007f]/.test(key)) fail(code)
  return key
}

function parseDismissed(value: unknown): Set<string> {
  if (value === undefined) return new Set()
  if (!Array.isArray(value)) fail('invalid-dismissed')
  const dismissed = new Set<string>()
  for (const item of value) dismissed.add(validKey(item, 'invalid-dismissed'))
  return dismissed
}

export function buildDigest(leads: unknown, options: {dismissed?: Iterable<string>} = {}): Digest {
  if (!Array.isArray(leads)) fail('invalid-leads')
  if (options === null || typeof options !== 'object') fail('invalid-dismissed')
  const rawDismissed = options.dismissed
  if (rawDismissed !== undefined && (rawDismissed === null ||
      typeof rawDismissed === 'string' ||
      typeof (rawDismissed as Iterable<string>)[Symbol.iterator] !== 'function')) fail('invalid-dismissed')
  const dismissed = parseDismissed(rawDismissed === undefined ? undefined : [...rawDismissed])
  const groups = new Map()
  let invalidLeads = 0
  let duplicateLeads = 0
  for (const raw of leads) {
    const lead = parseLead(raw)
    if (!lead) {
      invalidLeads++
      continue
    }
    let group = groups.get(lead.key)
    if (!group) {
      group = {key: lead.key, seen: new Set(), sources: new Set(), urls: new Set(), times: [] as string[], count: 0}
      groups.set(lead.key, group)
    }
    // Times are merged before dedup so replay order cannot change min/max.
    if (lead.observedAt) group.times.push(lead.observedAt)
    const identity = lead.source + '\u0000' + lead['source-url']
    if (group.seen.has(identity)) {
      duplicateLeads++
      continue
    }
    group.seen.add(identity)
    group.sources.add(lead.source)
    group.urls.add(lead['source-url'])
    group.count++
  }

  const allEntries = [...groups.values()].sort((a, b) => a.key.localeCompare(b.key))
  const entries: DigestEntry[] = []
  const bySource = new Map()
  let visibleLeads = 0
  let dismissedGroups = 0
  let dismissedLeads = 0
  for (const group of allEntries) {
    if (dismissed.has(group.key)) {
      dismissedGroups++
      dismissedLeads += group.count
      continue
    }
    const times = [...group.times].sort()
    entries.push({
      key: group.key,
      sources: [...group.sources].sort(),
      'source-urls': [...group.urls].sort(),
      'lead-count': group.count,
      'first-observed-at': times.length ? times[0] : null,
      'last-observed-at': times.length ? times[times.length - 1] : null
    })
    visibleLeads += group.count
  }
  // by-source counts deduped visible leads per source name.
  for (const group of allEntries) {
    if (dismissed.has(group.key)) continue
    for (const identity of group.seen) {
      const source = identity.split('\u0000')[0]
      bySource.set(source, (bySource.get(source) ?? 0) + 1)
    }
  }
  const sortedBySource: Record<string, number> = {}
  for (const source of [...bySource.keys()].sort()) sortedBySource[source] = bySource.get(source)

  return {
    version: 1,
    entries,
    counts: {
      'input-leads': leads.length,
      'valid-leads': leads.length - invalidLeads,
      'invalid-leads': invalidLeads,
      'duplicate-leads': duplicateLeads,
      groups: allEntries.length,
      'visible-groups': entries.length,
      'visible-leads': visibleLeads,
      'dismissed-groups': dismissedGroups,
      'dismissed-leads': dismissedLeads,
      'by-source': sortedBySource
    }
  }
}

function parseState(raw: unknown): DigestState {
  if (raw === undefined) return {version: 1, dismissed: []}
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.dismissed)) {
    fail('invalid-digest-state')
  }
  let dismissed: Set<string>
  try {
    dismissed = parseDismissed(raw.dismissed)
  } catch {
    fail('invalid-digest-state')
  }
  return {version: 1, dismissed: [...dismissed].sort()}
}

function fileStore(root: string): DigestStore {
  const path = join(root, 'digest.json')
  return {
    read(): DigestState {
      try {
        return parseState(JSON.parse(readFileSync(path, 'utf8')))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return {version: 1, dismissed: []}
        }
        if (error instanceof Error && (error as Error & {code?: string}).code === 'invalid-digest-state') throw error
        if (error instanceof Error && (error as Error & {code?: string}).code === 'invalid-dismissed') fail('invalid-digest-state')
        return fail('invalid-digest-state')
      }
    },
    write(state: DigestState): void {
      mkdirSync(root, {recursive: true, mode: 0o700})
      const temp = path + '.' + randomUUID()
      writeFileSync(temp, JSON.stringify(state), {mode: 0o600, flag: 'wx'})
      renameSync(temp, path)
    }
  }
}

function dismissalKey(keyOrLead: unknown): string {
  if (typeof keyOrLead === 'string') return validKey(keyOrLead, 'invalid-dismissal-key')
  return validKey(openingKey(keyOrLead), 'invalid-dismissal-key')
}

const storeQueues = new WeakMap<object, Promise<void>>()
const rootQueues = new Map<string, Promise<void>>()

function serialize<T>(resource: object | string, task: () => Promise<T>): Promise<T> {
  if (typeof resource === 'string') {
    const previous = rootQueues.get(resource) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.then(() => undefined, () => undefined)
    rootQueues.set(resource, settled)
    settled.then(() => {
      if (rootQueues.get(resource) === settled) rootQueues.delete(resource)
    })
    return run
  }
  const previous = storeQueues.get(resource) ?? Promise.resolve()
  const run = previous.then(task, task)
  storeQueues.set(resource, run.then(() => undefined, () => undefined))
  return run
}

export function create(options: DigestOptions = {}): DigestPort {
  if (!isRecord(options)) fail('invalid-options')
  let store: DigestStore
  let resource: object | string
  if (options.store !== undefined) {
    if (!isRecord(options.store) || typeof options.store.read !== 'function' ||
        typeof options.store.write !== 'function') fail('invalid-options')
    store = options.store
    resource = store
  } else if (typeof options.root === 'string' && options.root) {
    store = fileStore(options.root)
    resource = resolve(options.root, 'digest.json')
  } else {
    fail('invalid-options')
  }
  async function readState(): Promise<DigestState> {
    return parseState(await store.read())
  }
  async function writeState(state: DigestState): Promise<void> {
    await store.write({version: 1, dismissed: [...state.dismissed].sort()})
  }
  const port: DigestPort = {
    buildDigest: (leads: unknown): Promise<Digest> => serialize(resource, async () => {
      const state = await readState()
      return buildDigest(leads, {dismissed: state.dismissed})
    }),
    dismiss: (keyOrLead: unknown): Promise<string[]> => serialize(resource, async () => {
      const key = dismissalKey(keyOrLead)
      const state = await readState()
      if (!state.dismissed.includes(key)) {
        state.dismissed.push(key)
        await writeState(state)
      }
      return [...state.dismissed].sort()
    }),
    dismissed: (): Promise<string[]> => serialize(resource, async () => {
      const state = await readState()
      return [...state.dismissed]
    })
  }
  return port
}
