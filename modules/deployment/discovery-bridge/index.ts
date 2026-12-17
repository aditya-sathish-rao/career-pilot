// W4-Z: enrichSession joins confirmed optional-discovery leads into a
// desktop session preserving source provenance. Disabled or unavailable
// optional state returns native results unchanged; on optional failure
// native results are retained and reduced coverage is reported.
// Unconfirmed leads go to the private digest only, never to openings.
// Principles: boundary-discipline, model-the-domain,
// make-operations-idempotent, test-behavior-not-implementation.
import {buildDigest, openingKey} from '../../discovery/digest/index.ts'
import type {Digest} from '../../discovery/digest/index.ts'
import {canonicalizeUrl, confirmOpening, postingIdOf, stableIdFor} from '../../discovery/official/index.ts'
import type {Job} from '../board-bridge/index.ts'
import {publicLink} from '../../discovery/exa/index.ts'
import type {Lead as OfficialLead, Transport} from '../../discovery/official/index.ts'

export type Provenance = {
  source: string, 'source-id': string | null, 'source-url': string,
  'canonical-url': string, provider: string,
}
export type DiscoveryCoverage = {
  status: 'disabled' | 'enriched' | 'reduced',
  'partial-coverage': boolean, code: string | null,
  counts: {
    'native-jobs': number, additions: number, duplicates: number, conflicts: number,
    'unresolved-leads': number, 'invalid-leads': number, 'dismissed-leads': number, failures: number,
  },
}
type RecordEntry = Record<string, unknown>
export type EnrichedSession = RecordEntry & {
  'successful-results': Job[],
  provenance: Record<string, Provenance[]>,
  'discovery-coverage': DiscoveryCoverage,
  'private-leads-digest': Digest,
}
export type ConfirmPosting = (lead: OfficialLead) => Promise<unknown>
export type EnrichSessionOptions = {
  enabled?: boolean,
  collectLeads?: () => Promise<unknown>,
  confirmPosting?: ConfirmPosting,
  transport?: Transport,
  dismissed?: Iterable<string>,
}
const PROVIDERS = new Set(['greenhouse', 'lever', 'ashby'])
const CONTROL = /[\u0000-\u001f\u007f]/
function isRecord(v: unknown): v is RecordEntry {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function coded(code: string): Error {
  return Object.assign(new Error(code), {code})
}
function text(v: unknown): string {
  return typeof v === 'string' && !CONTROL.test(v) ? v.trim() : ''
}
function normalizeName(v: string): string {
  return v.trim().toLowerCase().replace(/\s+/g, ' ')
}
function employerOf(record: RecordEntry): {value: string, conflict: boolean} {
  const values = [text(record.company), text(record.employer)].filter(Boolean)
  return {value: values[0] ?? '', conflict: new Set(values.map(normalizeName)).size > 1}
}
function postingOf(...values: unknown[]): {value: string, conflict: boolean} {
  const ids = values.map(text).filter(Boolean)
  return {value: ids[0] ?? '', conflict: new Set(ids).size > 1}
}
function canonical(v: unknown): string {
  return (typeof v === 'string' && canonicalizeUrl(v)) || (typeof v === 'string' ? v : '')
}
function stableIdOf(confirm: RecordEntry, jobUrl: string): string {
  const direct = text(confirm['stable-id'])
  if (direct) return direct
  return stableIdFor(jobUrl) ?? ''
}
// Parse one confirmation into a board Job plus provenance identity, or null
// when employer/link/posting/open checks do not all pass.
function parseConfirmed(lead: RecordEntry, raw: unknown): {job: Job, 'stable-id': string, provider: string} | null {
  if (!isRecord(raw) || raw.verified !== true || raw.open !== true || !isRecord(raw.job)) return null
  const src = raw.job
  const id = text(src.id)
  const srcEmployer = employerOf(src)
  const company = srcEmployer.value
  const title = text(src.title)
  const url = text(src.url) || text(src.canonicalUrl)
  const description = text(src.description)
  if (srcEmployer.conflict || !id || !company || !title || !description || !publicLink(url)) return null
  if (id.length > 512 || CONTROL.test(id)) return null
  const leadEmployer = employerOf(lead)
  if (leadEmployer.conflict) return null
  const leadCompany = normalizeName(leadEmployer.value)
  if (leadCompany && leadCompany !== normalizeName(company)) return null
  const canon = canonicalizeUrl(url)
  if (!canon) return null
  const stable = stableIdOf(raw, url)
  const confirmedPosting = postingOf(raw['posting-id'], src['posting-id'])
  if (confirmedPosting.conflict) return null
  const urlPosting = postingIdOf(canon) ?? ''
  if (confirmedPosting.value && urlPosting && confirmedPosting.value !== urlPosting) return null
  const posting = confirmedPosting.value || urlPosting
  if (posting && stable && !stable.endsWith(':' + posting) && stable !== posting) return null
  const leadEmployerUrl = text(lead['employer-url'])
  const leadPosting = postingOf(lead['posting-id'], leadEmployerUrl ? postingIdOf(leadEmployerUrl) : '')
  if (leadPosting.conflict) return null
  if (leadPosting.value) {
    if (posting && posting !== leadPosting.value) return null
    if (!posting && (!stable || stable.startsWith('url:') ||
        (stable !== leadPosting.value && !stable.endsWith(':' + leadPosting.value)))) return null
  }
  // Resolve provider/board: confirmed job fields, else confirmation board,
  // else the stable-id prefix (provider:board:posting).
  let provider = text(src['source-provider'])
  let board = text(src['source-board'])
  if (!PROVIDERS.has(provider) && isRecord(raw.board)) {
    provider = text(raw.board.provider)
    board = text(raw.board['board-id']) || text(raw.board.board)
  }
  if (!PROVIDERS.has(provider) && stable) {
    const parts = stable.split(':')
    if (PROVIDERS.has(parts[0]) && parts[1]) { provider = parts[0]; board = parts[1] }
  }
  if (!PROVIDERS.has(provider) || !board) return null
  return {
    job: {id, company, title, url: canon, description, 'source-provider': provider as Job['source-provider'], 'source-board': board},
    'stable-id': stable || id, provider,
  }
}
function nativeProvenance(job: Job): Provenance[] {
  if (!text(job?.id) || !text(job?.url)) return []
  return [{
    source: 'native', 'source-id': job.id, 'source-url': job.url,
    'canonical-url': canonical(job.url), provider: text(job['source-provider']) || 'native',
  }]
}
function provKey(p: Provenance): string {
  return JSON.stringify([p.source, p['source-id'], p['source-url'], p['canonical-url'], p.provider])
}
function mergeProvenance(map: Record<string, Provenance[]>, id: string, entry: Provenance) {
  const list = map[id] ??= []
  if (!list.some(p => provKey(p) === provKey(entry))) list.push(entry)
}
export async function enrichSession(session: unknown, options: EnrichSessionOptions = {}): Promise<EnrichedSession> {
  if (!isRecord(session) || !Array.isArray(session['successful-results']))
    throw coded('invalid-session-input')
  const out = structuredClone(session) as EnrichedSession
  const nativeJobs = out['successful-results'] as Job[]
  const provenance: Record<string, Provenance[]> = {}
  // Preserve provenance already present from a previous enrichment so replay
  // on an enriched session converges instead of dropping merged sources.
  if (isRecord(session.provenance)) {
    for (const [id, list] of Object.entries(session.provenance)) {
      if (Array.isArray(list)) for (const p of list) if (isRecord(p)) mergeProvenance(provenance, id, p as unknown as Provenance)
    }
  }
  const preserved = new Set(Object.keys(provenance))
  for (const job of nativeJobs) if (!preserved.has(job.id)) for (const p of nativeProvenance(job)) mergeProvenance(provenance, job.id, p)
  const basePartial = session['partial-coverage'] === true
  const counts: DiscoveryCoverage['counts'] = {
    'native-jobs': nativeJobs.length, additions: 0, duplicates: 0, conflicts: 0,
    'unresolved-leads': 0, 'invalid-leads': 0, 'dismissed-leads': 0, failures: 0,
  }
  const finish = (status: DiscoveryCoverage['status'], code: string | null, digest: Digest, failures: number) => {
    counts.failures = failures
    counts['unresolved-leads'] = digest.counts['visible-leads']
    out.provenance = provenance
    out['private-leads-digest'] = digest
    out['discovery-coverage'] = {
      status, code,
      'partial-coverage': basePartial || status === 'reduced',
      counts: {...counts},
    }
    return out
  }
  const emptyDigest = () => buildDigest([], {dismissed: options.dismissed})
  if (options.enabled !== true) return finish('disabled', null, emptyDigest(), 0)
  const confirm: ConfirmPosting | undefined = options.confirmPosting ??
    (options.transport ? (async lead => confirmOpening(lead, options.transport!)) : undefined)
  if (typeof options.collectLeads !== 'function' || !confirm)
    return finish('reduced', 'extension-unavailable', emptyDigest(), 1)
  let rawLeads: unknown
  try { rawLeads = await options.collectLeads() }
  catch { return finish('reduced', 'extension-unavailable', emptyDigest(), 1) }
  if (!Array.isArray(rawLeads)) return finish('reduced', 'extension-unavailable', emptyDigest(), 1)

  const dismissed = new Set(options.dismissed ?? [])
  const seenLeadKeys = new Set<string>()
  // Index existing openings by id and by canonical URL (first wins).
  const byId = new Map<string, Job>()
  const byUrl = new Map<string, Job>()
  for (const job of nativeJobs) {
    if (text(job?.id) && !byId.has(job.id)) byId.set(job.id, job)
    const c = canonical(job?.url)
    if (c && !byUrl.has(c)) byUrl.set(c, job)
  }
  const uncertain: unknown[] = []
  let failures = 0
  for (const raw of rawLeads) {
    if (!isRecord(raw) || !publicLink(raw['source-url'])) { counts['invalid-leads']++; continue }
    let key: string
    try { key = openingKey(raw) } catch { counts['invalid-leads']++; continue }
    if (dismissed.has(key)) { counts['dismissed-leads']++; continue }
    const source = text(raw.source) || 'unknown'
    const sourceUrl = raw['source-url'] as string
    const leadIdentity = JSON.stringify([key, source, sourceUrl])
    if (seenLeadKeys.has(leadIdentity)) { counts.duplicates++; continue }
    seenLeadKeys.add(leadIdentity)
    let parsed: ReturnType<typeof parseConfirmed> = null
    try { parsed = parseConfirmed(raw, await confirm(structuredClone(raw) as OfficialLead)) }
    catch { failures++ }
    if (!parsed) { uncertain.push(raw); continue }
    const {job} = parsed
    const entry: Provenance = {
      source,
      'source-id': parsed['stable-id'] || null,
      'source-url': sourceUrl,
      'canonical-url': canonical(job.url),
      provider: parsed.provider,
    }
    const existing = byId.get(job.id) ?? byUrl.get(canonical(job.url))
    if (existing) {
      const conflict = canonical(existing.url) !== canonical(job.url) ||
        normalizeName(existing.company) !== normalizeName(job.company) || existing.title !== job.title
      if (conflict) { counts.conflicts++; uncertain.push(raw); continue }
      counts.duplicates++
      mergeProvenance(provenance, existing.id, entry)
      continue
    }
    nativeJobs.push(job)
    byId.set(job.id, job)
    byUrl.set(canonical(job.url), job)
    counts.additions++
    mergeProvenance(provenance, job.id, entry)
  }
  const digest = buildDigest(uncertain, {dismissed: options.dismissed})
  return finish(failures ? 'reduced' : 'enriched', failures ? 'extension-unavailable' : null, digest, failures)
}
