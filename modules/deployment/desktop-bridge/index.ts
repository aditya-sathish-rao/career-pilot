// W3-I: buildSession combines profile mappings, board source outcomes and
// reconciled local state into one typed desktop session.
//
//   session = buildSession(mapProfiles(settings), reconcileReadOnly(), readBoards())
//   for opening in unique(session.successfulResults):
//     skip excluded, confirmed or unresolved openings
//     route to existing PDF review or enabled Wave 5 preparation
//   report errors per board; restart preserves decisions and flags partial coverage
//
// Pure and deterministic: no filesystem, network, model or renderer is used
// here. Boards, mappings, reconciled state and the decision store are all
// injected. Untrusted rows crossing this boundary (jobs, decisions) are
// validated here; malformed rows are held/dropped with stable codes instead
// of being trusted or failing the whole session.
// Principles applied: boundary-discipline (parse/validate only at entry
// points, pure planner inside), make-operations-idempotent (decisions dedupe
// by stable event-id; reopening a store converges to the same list),
// model-the-domain (one typed session shape, opening identity as a typed
// key), test-behavior-not-implementation (tests assert observable session
// and store outcomes through the public API only).

import {planMigration} from '../../history/reconcile/index.ts'
import type {OpeningKey, RunnerEvent} from '../../history/reconcile/index.ts'
import {retiresUnseenJobs} from '../board-bridge/index.ts'
import type {BoardReadResult, Job, SourceOutcome} from '../board-bridge/index.ts'
import type {MapProfilesResult, MappedSkill} from '../../profile/mapping/index.ts'

export type {OpeningKey}

export type DecisionRecord = {
  'event-id': string
  'opening-key': OpeningKey
  digest: string | null
  from: string | null
  to: string
  actor: string
  at: string
  reason: string
  'attempt-status'?: 'resolved' | 'unresolved'
}

export type ReconciledState = {
  decisions: DecisionRecord[]
  unresolved: OpeningKey[]
  holds: {code: string, 'event-id': string | null, 'opening-key': OpeningKey | null}[]
  'decision-holds': {code: string, 'event-id': string | null}[]
}

export type BuildSessionOptions = {
  clock?: () => Date
  'wave-5-enabled'?: boolean
  'excluded-companies'?: string[]
  'excluded-titles'?: string[]
}

export type DesktopSession = {
  'mapping-status': 'ready' | 'held'
  'mapping-hold': {code: string, message: string, skill: string, missing: string[]} | null
  skills: MappedSkill[]
  'source-outcomes': SourceOutcome[]
  'board-errors': {provider: string, board: string, status: string, code: string, message: string}[]
  'partial-coverage': boolean
  'successful-results': Job[]
  decisions: DecisionRecord[]
  unresolved: OpeningKey[]
  'decision-holds': {code: string, 'event-id': string | null}[]
  'dropped-openings': {code: string, id: string | null}[]
  skipped: {job: Job, 'opening-key': OpeningKey, code: string, reason: string}[]
  routed: {job: Job, 'opening-key': OpeningKey, route: 'pdf-review' | 'wave5-preparation'}[]
  'scanned-at': string | null
  'built-at': string | null
}

export type DecisionStore = {
  loadDecisions: () => Promise<unknown>
  saveDecisions: (decisions: DecisionRecord[]) => Promise<void>
}

type RawRecord = Record<string, unknown>

const STATES = new Set(['found', 'selected', 'drafted', 'pending-owner', 'reviewed', 'approved', 'rejected', 'held', 'skipped', 'applied'])
const DIGEST_RE = /^[0-9a-f]{64}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const CONFIRMED = new Set(['applied', 'submitted', 'confirmed'])
const EXCLUDED_DECISION = new Set(['dismissed', 'rejected', 'skipped', 'abandoned'])

function canonicalOutcome(outcome: string): string {
  return outcome === 'submitted' || outcome === 'confirmed' ? 'applied'
    : outcome === 'dismissed' || outcome === 'abandoned' ? 'skipped' : outcome
}
const AWAITING_OWNER = new Set(['approved', 'pending-owner'])

function codedError(code: string): Error {
  return Object.assign(new Error(code), {code})
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !CONTROL_RE.test(value)
}

function parseOpeningKey(input: unknown): OpeningKey | null {
  if (!isRecord(input)) return null
  const provider = input['provider']
  const board = input['employer-board']
  const posting = input['posting-id']
  if (!validId(provider) || !validId(board) || !validId(posting)) return null
  return {provider, 'employer-board': board, 'posting-id': posting}
}

export const openingKeyString = (key: OpeningKey): string =>
  [key.provider, key['employer-board'], key['posting-id']].join('\u0000')

function parseDecision(input: unknown): DecisionRecord | null {
  if (!isRecord(input)) return null
  const eventId = input['event-id']
  const opening = parseOpeningKey(input['opening-key'])
  if (!validId(eventId) || !opening) return null
  const digest = input['digest']
  if (digest !== null && digest !== undefined && (typeof digest !== 'string' || !DIGEST_RE.test(digest))) return null
  // Desktop ledger decisions name the outcome in `to`; some carry `status`.
  const to = input['to'] ?? input['status']
  if (typeof to !== 'string') return null
  if (!STATES.has(canonicalOutcome(to))) return null
  const from = input['from'] ?? null
  if (from !== null && (typeof from !== 'string' || !STATES.has(from))) return null
  const actor = input['actor']
  if (actor !== 'runner' && actor !== 'owner') return null
  const at = input['at']
  if (typeof at !== 'string' || !at || at.length > 64 || CONTROL_RE.test(at) || Number.isNaN(Date.parse(at))) return null
  const reason = input['reason']
  if (typeof reason !== 'string' || reason.length > 2000 || reason.includes('\u0000')) return null
  const attempt = input['attempt-status']
  if (attempt !== undefined && attempt !== 'resolved' && attempt !== 'unresolved') return null
  const decision: DecisionRecord = {
    'event-id': eventId,
    'opening-key': opening,
    digest: (digest as string | null | undefined) ?? null,
    from: from as string | null,
    // Preserve the caller's outcome word verbatim (e.g. desktop `submitted`
    // stays `submitted`); classification below maps synonyms explicitly.
    to: to as string,
    actor,
    at,
    reason,
  }
  if (attempt !== undefined) decision['attempt-status'] = attempt
  return decision
}

function rawEventId(input: unknown): string | null {
  return isRecord(input) && typeof input['event-id'] === 'string' ? input['event-id'] : null
}

// Dedupe by stable event-id, first occurrence wins; order preserved.
function normalizeDecisions(raw: unknown): {decisions: DecisionRecord[], holds: ReconciledState['decision-holds']} {
  const decisions: DecisionRecord[] = []
  const holds: ReconciledState['decision-holds'] = []
  if (!Array.isArray(raw)) return {decisions, holds: [{code: 'invalid-decision', 'event-id': null}]}
  const seen = new Set<string>()
  for (const row of raw) {
    const parsed = parseDecision(row)
    if (!parsed) {
      holds.push({code: 'invalid-decision', 'event-id': rawEventId(row)})
      continue
    }
    if (seen.has(parsed['event-id'])) continue
    seen.add(parsed['event-id'])
    decisions.push(parsed)
  }
  return {decisions, holds}
}

// Accepts: a decisions array, {decisions, unresolved?, holds?, decision-holds?},
// or a reconcileReadOnly() result. Anything else is invalid input.
export function normalizeReconciled(input: unknown): ReconciledState {
  if (Array.isArray(input)) {
    const {decisions, holds} = normalizeDecisions(input)
    return {decisions, unresolved: unresolvedFrom(decisions), holds: [], 'decision-holds': holds}
  }
  if (!isRecord(input)) throw codedError('invalid-session-input')
  const rawDecisions = input['decisions']
  if (!Array.isArray(rawDecisions)) throw codedError('invalid-session-input')
  const optionalArray = (key: string): unknown[] => {
    const value = input[key]
    if (value === undefined) return []
    if (!Array.isArray(value)) throw codedError('invalid-session-input')
    return value
  }
  const unresolvedRaw = optionalArray('unresolved')
  const holdsRaw = optionalArray('holds')
  const decisionHoldsRaw = optionalArray('decision-holds')
  const {decisions, holds: decisionHolds} = normalizeDecisions(rawDecisions)
  const explicitUnresolved: OpeningKey[] = []
  for (const entry of unresolvedRaw) {
    const raw = isRecord(entry) && 'opening-key' in entry ? entry['opening-key'] : entry
    const key = parseOpeningKey(raw)
    if (!key) throw codedError('invalid-session-input')
    explicitUnresolved.push(key)
  }
  const holds: ReconciledState['holds'] = []
  for (const entry of holdsRaw) {
    if (!isRecord(entry) || typeof entry['code'] !== 'string') throw codedError('invalid-session-input')
    const eventId = entry['event-id']
    if (eventId !== null && eventId !== undefined && typeof eventId !== 'string') throw codedError('invalid-session-input')
    const rawKey = entry['opening-key']
    let key: OpeningKey | null = null
    if (rawKey !== null && rawKey !== undefined) {
      key = parseOpeningKey(rawKey)
      if (!key) throw codedError('invalid-session-input')
    }
    holds.push({code: entry['code'], 'event-id': typeof eventId === 'string' ? eventId : null, 'opening-key': key})
  }
  const extraHolds: ReconciledState['decision-holds'] = []
  for (const entry of decisionHoldsRaw) {
    if (!isRecord(entry) || typeof entry['code'] !== 'string') throw codedError('invalid-session-input')
    const eventId = entry['event-id']
    if (eventId !== null && eventId !== undefined && typeof eventId !== 'string') throw codedError('invalid-session-input')
    extraHolds.push({code: entry['code'], 'event-id': typeof eventId === 'string' ? eventId : null})
  }
  return {
    decisions,
    unresolved: unresolvedFrom(decisions, holds, explicitUnresolved),
    holds,
    'decision-holds': [...decisionHolds, ...extraHolds],
  }
}

function unresolvedFrom(decisions: DecisionRecord[], holds: ReconciledState['holds'] = [], extra: OpeningKey[] = []): OpeningKey[] {
  const candidates: OpeningKey[] = []
  for (const d of decisions) {
    if (d['attempt-status'] === 'unresolved') candidates.push(d['opening-key'])
  }
  for (const h of holds) {
    if (h.code === 'unresolved-attempt' && h['opening-key']) candidates.push(h['opening-key'])
  }
  candidates.push(...extra)
  const latest = new Map<string, DecisionRecord>()
  for (const d of decisions) latest.set(openingKeyString(d['opening-key']), d)
  const out: OpeningKey[] = []
  const seen = new Set<string>()
  for (const key of candidates) {
    const id = openingKeyString(key)
    if (seen.has(id)) continue
    seen.add(id)
    if (latest.get(id)?.['attempt-status'] === 'resolved') continue
    out.push(key)
  }
  return out
}

function toPlanLedgerEntry(input: unknown): unknown {
  const decision = parseDecision(input)
  if (!decision || !isRecord(input)) return input
  const entry: RawRecord = {
    'event-id': decision['event-id'],
    'opening-key': decision['opening-key'],
    digest: decision.digest,
    from: decision.from,
    to: canonicalOutcome(decision.to),
    actor: decision.actor,
    at: decision.at,
    reason: decision.reason,
    manifest: input['manifest'] ?? null,
    'attempt-status': decision['attempt-status'] ?? 'resolved',
  }
  if (input['alias-of'] !== undefined) entry['alias-of'] = input['alias-of']
  if (input['alias-evidence'] !== undefined) entry['alias-evidence'] = input['alias-evidence']
  return entry
}

// Read-only reconciliation over W2-R planning: derives the decision list and
// unresolved openings without writing anything anywhere.
export function reconcileReadOnly(desktopLedger: unknown, runnerEvents: unknown): ReconciledState {
  const ledger = Array.isArray(desktopLedger) ? desktopLedger.map(toPlanLedgerEntry) : desktopLedger
  const plan = planMigration(ledger, runnerEvents)
  const runner = Array.isArray(runnerEvents) ? runnerEvents : []
  const ledgerDecisions: DecisionRecord[] = []
  const ledgerEventIds = new Set<string>()
  if (Array.isArray(desktopLedger)) {
    for (const row of desktopLedger) {
      const decision = parseDecision(row)
      if (!decision) continue
      ledgerDecisions.push(decision)
      ledgerEventIds.add(decision['event-id'])
    }
  }
  const planned: unknown[] = [
    ...runner.filter(event => {
      const eventId = rawEventId(event)
      return eventId === null || !ledgerEventIds.has(eventId)
    }),
    ...ledgerDecisions,
  ]
  const {decisions, holds: decisionHolds} = normalizeDecisions(planned)
  const holds: ReconciledState['holds'] = plan.actions
    .filter(a => a.type === 'hold')
    .map(a => ({code: a.code, 'event-id': a['event-id'], 'opening-key': a['opening-key']}))
  const unresolved = unresolvedFrom(decisions, holds)
  return {decisions, unresolved, holds, 'decision-holds': decisionHolds}
}

function parseJob(input: unknown): Job | null {
  if (!isRecord(input)) return null
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const id = str(input['id'])
  const company = str(input['company'])
  const title = str(input['title'])
  const url = str(input['url'])
  const description = str(input['description'])
  const sourceProvider = str(input['source-provider'])
  const sourceBoard = str(input['source-board'])
  if (!validId(id) || !validId(sourceProvider) || !validId(sourceBoard)) return null
  if (!company || !title || !url || !description) return null
  let parsedUrl: URL
  try { parsedUrl = new URL(url) } catch { return null }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) return null
  return {id, company, title, url: parsedUrl.href, description, 'source-provider': sourceProvider as Job['source-provider'], 'source-board': sourceBoard}
}

function jobOpeningKey(job: Job): OpeningKey {
  return {provider: job['source-provider'], 'employer-board': job['source-board'], 'posting-id': job.id}
}

export function uniqueOpenings(jobs: unknown[]): {jobs: Job[], dropped: DesktopSession['dropped-openings']} {
  const out: Job[] = []
  const dropped: DesktopSession['dropped-openings'] = []
  const seen = new Set<string>()
  for (const row of jobs) {
    const job = parseJob(row)
    if (!job) {
      dropped.push({code: 'invalid-opening', id: isRecord(row) && typeof row['id'] === 'string' ? row['id'] : null})
      continue
    }
    const key = openingKeyString(jobOpeningKey(job))
    if (seen.has(key)) continue
    seen.add(key)
    out.push(job)
  }
  return {jobs: out, dropped}
}

const normPhrase = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim()
function phraseMatches(text: string, phrase: string): boolean {
  const needle = normPhrase(phrase)
  if (!needle) return false
  return ` ${normPhrase(text)} `.includes(` ${needle} `)
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(v => typeof v === 'string') as string[] : []
}

export function buildSession(parts: {mappings: unknown, reconciled: unknown, boards: unknown}, options: BuildSessionOptions = {}): DesktopSession {
  if (!isRecord(parts) || !isRecord(parts['boards'])) throw codedError('invalid-session-input')
  const boards = parts['boards'] as BoardReadResult
  const results = (boards as RawRecord)['results']
  const jobsRaw = (boards as RawRecord)['jobs']
  if (!Array.isArray(results) && !Array.isArray(jobsRaw)) throw codedError('invalid-session-input')
  const outcomes = (Array.isArray(results) ? results : []) as SourceOutcome[]

  const mappings = parts['mappings']
  if (!isRecord(mappings) || (mappings['status'] !== 'ready' && mappings['status'] !== 'held')) {
    throw codedError('invalid-session-input')
  }
  const mappingStatus = mappings['status'] as 'ready' | 'held'
  const mappingHold = mappingStatus === 'held'
    ? {
        code: typeof mappings['code'] === 'string' ? mappings['code'] : 'unknown-reference',
        message: typeof mappings['message'] === 'string' ? mappings['message'] : 'mapping-held',
        skill: typeof mappings['skill'] === 'string' ? mappings['skill'] : '',
        missing: stringList(mappings['missing']),
      }
    : null
  const skills = (mappingStatus === 'ready' && Array.isArray(mappings['skills']) ? mappings['skills'] : []) as MappedSkill[]

  const reconciled = normalizeReconciled(parts['reconciled'])

  // Unique successful results: prefer the flattened jobs, else flatten the
  // successful outcomes in request order.
  const rawJobs: unknown[] = Array.isArray(jobsRaw)
    ? jobsRaw
    : outcomes.flatMap(o => (o.status === 'ok' ? (o.jobs as unknown[]) : []))
  const {jobs: successful, dropped} = uniqueOpenings(rawJobs)

  const boardErrors = outcomes
    .filter(o => o.status === 'timeout' || o.status === 'error')
    .map(o => ({
      provider: String(o.provider), board: String(o.board), status: o.status,
      code: o.status === 'timeout' ? 'timeout' : ((o as {error?: {code?: string}}).error?.code ?? 'board-error'),
      message: ((o as {error?: {message?: string}}).error?.message ?? ''),
    }))

  const partialCoverage = typeof boards['partial-coverage'] === 'boolean'
    ? boards['partial-coverage']
    : outcomes.some(o => !retiresUnseenJobs(o))

  const wave5Enabled = options['wave-5-enabled'] ?? false
  const excludedCompanies = stringList(options['excluded-companies'])
  const excludedTitles = stringList(options['excluded-titles'])

  // Latest decision per opening wins.
  const latestByOpening = new Map<string, DecisionRecord>()
  for (const d of reconciled.decisions) latestByOpening.set(openingKeyString(d['opening-key']), d)
  const unresolvedKeys = new Set(reconciled.unresolved.map(openingKeyString))

  const skipped: DesktopSession['skipped'] = []
  const routed: DesktopSession['routed'] = []
  for (const job of successful) {
    const key = jobOpeningKey(job)
    const keyId = openingKeyString(key)
    const latest = latestByOpening.get(keyId)
    const outcome = latest?.to ?? ''
    if (unresolvedKeys.has(keyId) || latest?.['attempt-status'] === 'unresolved' || (latest !== undefined && AWAITING_OWNER.has(outcome))) {
      skipped.push({job, 'opening-key': key, code: 'unresolved', reason: 'unresolved opening attempt blocks routing'})
    } else if (CONFIRMED.has(outcome)) {
      skipped.push({job, 'opening-key': key, code: 'confirmed', reason: `opening already confirmed (${outcome})`})
    } else if (excludedCompanies.some(c => phraseMatches(job.company, c))) {
      skipped.push({job, 'opening-key': key, code: 'excluded', reason: 'excluded company'})
    } else if (excludedTitles.some(t => phraseMatches(job.title, t))) {
      skipped.push({job, 'opening-key': key, code: 'excluded', reason: 'excluded title'})
    } else if (EXCLUDED_DECISION.has(outcome)) {
      skipped.push({job, 'opening-key': key, code: 'excluded', reason: `opening ${outcome} by earlier decision`})
    } else if (latest !== undefined) {
      skipped.push({job, 'opening-key': key, code: 'already-decided', reason: `opening already has a ${outcome} decision`})
    } else if (mappingStatus === 'held' && wave5Enabled) {
      skipped.push({job, 'opening-key': key, code: 'mapping-held', reason: 'profile mapping held; wave-5 preparation blocked'})
    } else {
      routed.push({job, 'opening-key': key, route: wave5Enabled ? 'wave5-preparation' : 'pdf-review'})
    }
  }

  const clock = options['clock'] ?? (() => new Date())
  let builtAt: string | null = null
  if (typeof clock === 'function') {
    const now = clock()
    if (now instanceof Date && !Number.isNaN(now.getTime())) builtAt = now.toISOString()
  }

  return {
    'mapping-status': mappingStatus,
    'mapping-hold': mappingHold,
    skills,
    'source-outcomes': outcomes,
    'board-errors': boardErrors,
    'partial-coverage': partialCoverage,
    'successful-results': successful,
    decisions: reconciled.decisions,
    unresolved: reconciled.unresolved,
    'decision-holds': reconciled['decision-holds'],
    'dropped-openings': dropped,
    skipped,
    routed,
    'scanned-at': typeof boards['scanned-at'] === 'string' ? boards['scanned-at'] : null,
    'built-at': builtAt,
  }
}

// Restart boundary: load persisted decisions, build the session, then save
// the deduped decision list back. Reopening converges to the same list, so a
// restart preserves decisions exactly and never duplicates them.
export async function openSession(input: {
  store: DecisionStore
  mappings: unknown
  boards: unknown
  clock?: () => Date
  'wave-5-enabled'?: boolean
  'excluded-companies'?: string[]
  'excluded-titles'?: string[]
}): Promise<DesktopSession> {
  if (!isRecord(input) || !isRecord(input['store']) || typeof input.store['loadDecisions'] !== 'function' || typeof input.store['saveDecisions'] !== 'function') {
    throw codedError('invalid-session-input')
  }
  const loaded = await input.store.loadDecisions()
  const session = buildSession(
    {mappings: input['mappings'], reconciled: {decisions: loaded}, boards: input['boards']},
    input as BuildSessionOptions,
  )
  await input.store.saveDecisions(session.decisions)
  return session
}

export async function recordDecision(
  store: DecisionStore,
  decisionInput: unknown,
): Promise<{decision: DecisionRecord, written: boolean}> {
  if (!isRecord(store) || typeof store['loadDecisions'] !== 'function' || typeof store['saveDecisions'] !== 'function') {
    throw codedError('invalid-session-input')
  }
  const parsed = parseDecision(decisionInput)
  if (!parsed) throw codedError('invalid-decision')
  const loaded = await store.loadDecisions()
  const {decisions} = normalizeDecisions(loaded)
  const existing = decisions.find(d => d['event-id'] === parsed['event-id'])
  if (existing) {
    const same = JSON.stringify(existing) === JSON.stringify(parsed)
    if (!same) throw codedError('conflicting-decision')
    return {decision: existing, written: false}
  }
  const next = [...decisions, parsed]
  await store.saveDecisions(next)
  return {decision: parsed, written: true}
}
