// confirmOpening resolves a lead to a fresh official listing and a stable
// identity. The transport is injected and is the only source of the listing:
// code (never listing text or a lead excerpt) decides confirmed/closed/
// uncertain. Uncertain results carry no job and are for the private digest.
import {createHash} from 'node:crypto'
import type {Job} from '../../../contracts/v1.ts'
import {publicLink} from '../exa/index.ts'
import {boardKey} from '../portals/index.ts'

export type Lead = {
  source: string,
  'source-url': string,
  excerpt: string,
  'observed-at': string,
  'posted-at'?: string,
  'employer-url'?: string,
  role?: string,
  company?: string,
  employer?: string,
  'posting-id'?: string,
}

export type OfficialListing = {
  company: string,
  title: string,
  url: string,
  description?: string,
  status?: string,
  state?: string,
  'application-status'?: string,
  open?: boolean,
  closed?: boolean,
  'posting-id'?: string,
  postingId?: string,
  'fetched-at'?: string,
  'observed-at'?: string,
  [key: string]: unknown,
}

export type Transport = (url: string) => Promise<unknown>
export type Options = {
  clock?: () => Date,
  maxListingAgeMs?: number,
  'trusted-hosts'?: string[],
}
export type Provenance = {
  source: string,
  'source-url': string,
  'official-url': string,
  'posting-id': string | null,
}
type Base = {
  code: string,
  verified: boolean,
  open: boolean,
  'stable-id'?: string,
  'posting-id'?: string,
  provenance: Provenance,
}
export type Confirmation =
  | (Base & {status: 'confirmed', code: 'confirmed', verified: true, open: true, job: Job, 'stable-id': string, 'posting-id': string})
  | (Base & {status: 'closed', code: 'closed-job', verified: true, open: false, job: Job, 'stable-id': string | undefined, 'posting-id': string | undefined})
  | (Base & {status: 'uncertain', verified: false, open: false, 'digest-only': true})

const trackingParameters = new Set([
  'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'mc-cid', 'mc-eid',
  '_hsenc', '_hsmi', 'igshid', 'yclid', 'rb-clickid', 's-cid', 'mkt-tok',
  'vero-id', 'oly-enc-id', 'oly-anon-id', 'gh-src', 'gh-partner',
  'lever-origin', 'lever-source',
])
const officialHosts = new Set([
  'boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com',
])
const closedStatuses = new Set(['closed', 'expired', 'filled', 'archived', 'no-longer-accepting', 'not-accepting'])
const openStatuses = new Set(['open', 'accepting', 'active'])
const reservedBoardSlugs = new Set(['embed', 'jobs', 'boards', 'identify'])
const idSegmentPattern = /^\d+$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isTrackingParameter(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('utm_') || trackingParameters.has(lower) || trackingParameters.has(lower.replaceAll('_', '-'))
}
function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}
function cleanText(value: unknown): string {
  return typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : ''
}
function firstText(...values: unknown[]): string {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}
function firstId(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
    const text = cleanText(value)
    if (text) return text
  }
  return undefined
}
function employerHint(record: {company?: unknown, employer?: unknown}): {value: string, conflict: boolean} {
  const values = [record.company, record.employer].map(cleanText).filter(Boolean)
  return {value: values[0] ?? '', conflict: new Set(values.map(normalizeName)).size > 1}
}

// Canonical form: public HTTPS only, legacy Greenhouse host folded to the
// current one, tracking parameters and fragment stripped, remaining query
// parameters sorted, trailing path slash removed. `ref` and other meaningful
// parameters are preserved.
export function canonicalizeUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!publicLink(trimmed)) return undefined
  const parsed = new URL(trimmed)
  for (const key of [...parsed.searchParams.keys()]) {
    if (isTrackingParameter(key)) parsed.searchParams.delete(key)
  }
  parsed.hash = ''
  if (parsed.hostname === 'boards.greenhouse.io') parsed.hostname = 'job-boards.greenhouse.io'
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  }
  parsed.searchParams.sort()
  return parsed.toString()
}

function segmentsOf(parsed: URL): string[] {
  return parsed.pathname.split('/').filter(Boolean)
}
function firstCanonical(...values: unknown[]): string | undefined {
  for (const value of values) {
    const canonical = canonicalizeUrl(value)
    if (canonical) return canonical
  }
  return undefined
}
function boardOf(parsed: URL): string | undefined {
  const slug = segmentsOf(parsed)[0] ?? ''
  if (slug.toLowerCase() === 'embed') {
    const target = parsed.searchParams.get('for')?.trim() ?? ''
    if (!target || reservedBoardSlugs.has(target.toLowerCase())) return undefined
    return boardKey(parsed.hostname, target)
  }
  if (!slug || reservedBoardSlugs.has(slug.toLowerCase())) return undefined
  return boardKey(parsed.hostname, slug)
}

export function postingIdOf(rawUrl: string): string | undefined {
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch { return undefined }
  for (const key of ['gh_jid', 'job_id', 'jobId', 'posting_id', 'postingId']) {
    const value = parsed.searchParams.get(key)?.trim()
    if (value) return value
  }
  const segments = segmentsOf(parsed)
  if ((segments[0] ?? '').toLowerCase() === 'embed') {
    const token = parsed.searchParams.get('token')?.trim()
    return token || undefined
  }
  if (boardOf(parsed)) {
    if (segments[1] === 'jobs' && segments[2]) return segments[2]
    if (segments[1] && !reservedBoardSlugs.has(segments[1].toLowerCase())) return segments[1]
  }
  for (let i = 0; i + 1 < segments.length; i++) {
    if ((segments[i] === 'jobs' || segments[i] === 'job') && segments[i + 1] && idSegmentPattern.test(segments[i + 1])) return segments[i + 1]
  }
  const last = segments[segments.length - 1]
  if (last && idSegmentPattern.test(last)) return last
  return undefined
}

function stableFor(canonical: string, explicitId: string | undefined): string {
  const parsed = new URL(canonical)
  const board = boardOf(parsed)
  const pid = explicitId ?? postingIdOf(canonical)
  if (board && pid) return board + ':' + pid
  if (pid) return 'posting:' + parsed.hostname + ':' + pid
  return 'url:' + createHash('sha256').update(canonical).digest('hex')
}

// Stable identity for a posting URL: `provider:board:posting-id` on a known
// board, `posting:<host>:<posting-id>` elsewhere when an ID is in the path or
// query, otherwise `url:<sha256(canonical-url)>`. Identity parity with
// modules/discovery is not guaranteed; coordinator integration follow-up.
export function stableIdFor(rawUrl: string): string | undefined {
  const canonical = canonicalizeUrl(rawUrl)
  return canonical ? stableFor(canonical, undefined) : undefined
}

function uncertain(code: string, provenance: Provenance): Confirmation {
  return {status: 'uncertain', code, verified: false, open: false, 'digest-only': true, provenance}
}

export async function confirmOpening(
  leadInput: Lead,
  transport: Transport,
  options: Options = {},
): Promise<Confirmation> {
  const lead: Lead = isRecord(leadInput) ? leadInput : ({} as Lead)
  const rawEmployer = typeof lead['employer-url'] === 'string' ? lead['employer-url'].trim() : ''
  const rawSource = typeof lead['source-url'] === 'string' ? lead['source-url'].trim() : ''
  const candidate = rawEmployer || rawSource
  const provenance: Provenance = {
    source: typeof lead.source === 'string' && lead.source.trim() ? lead.source : 'unknown',
    'source-url': typeof lead['source-url'] === 'string' ? lead['source-url'] : candidate,
    'official-url': candidate,
    'posting-id': null,
  }
  if (!publicLink(candidate)) return uncertain('invalid-official-url', provenance)
  if (typeof transport !== 'function') return uncertain('listing-unavailable', provenance)

  let raw: unknown
  try {
    raw = await transport(candidate)
  } catch {
    return uncertain('listing-unavailable', provenance)
  }
  if (!isRecord(raw)) return uncertain('invalid-listing', provenance)
  const listing = raw as OfficialListing
  const listingEmployer = employerHint(listing)
  const company = listingEmployer.value
  const title = cleanText(listing.title)
  const canonical = firstCanonical(listing.url, listing.canonicalUrl, listing.canonical_url)
  if (listingEmployer.conflict || !company || !title || !canonical) return uncertain('invalid-listing', provenance)
  if (listing.description !== undefined && listing.description !== null && typeof listing.description !== 'string') {
    return uncertain('invalid-listing', provenance)
  }
  const description = typeof listing.description === 'string' ? listing.description.trim() : ''
  provenance['official-url'] = canonical

  const leadEmployer = employerHint(lead)
  if (leadEmployer.conflict) return uncertain('employer-mismatch', provenance)
  if (leadEmployer.value && normalizeName(leadEmployer.value) !== normalizeName(company)) {
    return uncertain('employer-mismatch', provenance)
  }

  const parsed = new URL(canonical)
  const trustedHosts = new Set((options['trusted-hosts'] ?? []).map(h => h.trim().toLowerCase()).filter(Boolean))
  const employerUrl = rawEmployer ? candidate : undefined
  const employerHost = employerUrl ? new URL(employerUrl).hostname : undefined
  const isOfficial = officialHosts.has(parsed.hostname) || trustedHosts.has(parsed.hostname) ||
    (employerHost !== undefined && parsed.hostname === employerHost)
  if (!isOfficial) return uncertain('unofficial-source', provenance)

  const explicitId = firstId(listing['posting-id'], listing.postingId, listing.id)
  const urlId = postingIdOf(canonical)
  const pid = explicitId ?? urlId
  provenance['posting-id'] = pid ?? null
  const leadPid = firstId(lead['posting-id']) || (employerUrl ? postingIdOf(employerUrl) : undefined)
  if (leadPid && pid !== leadPid) return uncertain('posting-id-mismatch', provenance)

  if (options.maxListingAgeMs !== undefined) {
    const stamp = firstText(listing['fetched-at'], listing['observed-at'])
    const at = Date.parse(stamp)
    const now = +((options.clock ?? (() => new Date()))())
    if (!Number.isFinite(at) || !Number.isFinite(options.maxListingAgeMs) ||
        !Number.isFinite(now) || options.maxListingAgeMs < 0 || now - at < 0 || now - at > options.maxListingAgeMs) {
      return uncertain('stale-listing', provenance)
    }
  }

  const statuses = [listing.status, listing.state, listing['application-status']]
    .map(cleanText).filter(Boolean).map(value => value.toLowerCase())
  const isClosed = statuses.some(value => closedStatuses.has(value)) || listing.open === false || listing.closed === true
  const isOpen = !isClosed && (statuses.some(value => openStatuses.has(value)) || listing.open === true || listing.closed === false)
  const stableId = stableFor(canonical, explicitId)
  const job: Job = {id: stableId, company, title, url: canonical, description}
  if (isClosed) {
    return {
      status: 'closed', code: 'closed-job', verified: true, open: false, job,
      'stable-id': stableId, 'posting-id': pid, provenance,
    }
  }
  if (!isOpen) return uncertain('unknown-status', provenance)
  if (!pid) {
    provenance['posting-id'] = stableId
    return {
      status: 'confirmed', code: 'confirmed', verified: true, open: true, job,
      'stable-id': stableId, 'posting-id': stableId, provenance,
    }
  }
  return {
    status: 'confirmed', code: 'confirmed', verified: true, open: true, job,
    'stable-id': stableId, 'posting-id': pid, provenance,
  }
}
