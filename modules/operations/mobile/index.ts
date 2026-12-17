export type PreviewSection = {heading: string, body: string}

export type Preview = {
  'job-id': string
  version: string
  digest: string
  title: string
  sections: PreviewSection[]
}

export type ServedPreview = Preview & {'read-only': true}

export type AuthIdentity = {subject: string, 'expires-at': number}

export type Authenticator = (token: unknown) => AuthIdentity | null | Promise<AuthIdentity | null>

export type PreviewSource = {
  latest: (jobId: string) => Preview | null | Promise<Preview | null>
}

export type ReadReviewRequest = {
  token: unknown
  'job-id': string
  version: string
  digest: string
}

export type MobileOptions = {
  source: PreviewSource
  authenticate: Authenticator
  ownerSubject?: string
  now?: () => number
}

export type MobilePort = {
  readReview: (request: ReadReviewRequest) => Promise<ServedPreview>
  approve: (...args: unknown[]) => Promise<never>
  reject: (...args: unknown[]) => Promise<never>
  submit: (...args: unknown[]) => Promise<never>
  update: (...args: unknown[]) => Promise<never>
  write: (...args: unknown[]) => Promise<never>
}

export class MobileError extends Error {
  code: string

  constructor(code: string) {
    super(code)
    this.name = 'MobileError'
    this.code = code
  }
}

const DIGEST_PATTERN = /^[0-9a-f]{64}$/
const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/

const fail = (code: string): never => {
  throw new MobileError(code)
}

const isReference = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  !CONTROL_OR_SPACE.test(value)

const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && DIGEST_PATTERN.test(value)

const validatePreview = (value: unknown): Preview => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('invalid-preview')
  const raw = value as Record<string, unknown>
  if (!isReference(raw['job-id'])) return fail('invalid-preview')
  if (!isReference(raw.version)) return fail('invalid-preview')
  if (!isDigest(raw.digest)) return fail('invalid-preview')
  if (typeof raw.title !== 'string' || raw.title.length === 0 || raw.title.length > 512) {
    return fail('invalid-preview')
  }
  if (!Array.isArray(raw.sections) || raw.sections.length === 0 || raw.sections.length > 64) {
    return fail('invalid-preview')
  }
  const sections: PreviewSection[] = []
  for (const section of raw.sections) {
    if (!section || typeof section !== 'object' || Array.isArray(section)) return fail('invalid-preview')
    const entry = section as Record<string, unknown>
    if (typeof entry.heading !== 'string' || entry.heading.length === 0 || entry.heading.length > 256) {
      return fail('invalid-preview')
    }
    if (typeof entry.body !== 'string' || entry.body.length > 8192) return fail('invalid-preview')
    sections.push({heading: entry.heading, body: entry.body})
  }
  return {
    'job-id': raw['job-id'] as string,
    version: raw.version as string,
    digest: raw.digest as string,
    title: raw.title as string,
    sections
  }
}

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export const createMemoryPreviewSource = (previews: Preview[]): PreviewSource => {
  if (!Array.isArray(previews)) return fail('invalid-preview')
  const byJob = new Map<string, Preview>()
  for (const preview of previews) {
    const copy = validatePreview(preview)
    // Later registrations supersede earlier ones for the same job.
    byJob.set(copy['job-id'], copy)
  }
  return {
    latest: jobId => {
      const found = byJob.get(jobId)
      return found ? validatePreview(structuredClone(found)) : null
    }
  }
}

const validateRequest = (request: unknown): ReadReviewRequest => {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return fail('invalid-request')
  const raw = request as Record<string, unknown>
  if (!isReference(raw['job-id'])) return fail('invalid-request')
  if (!isReference(raw.version)) return fail('invalid-request')
  if (!isDigest(raw.digest)) return fail('invalid-request')
  return {
    token: raw.token,
    'job-id': raw['job-id'] as string,
    version: raw.version as string,
    digest: raw.digest as string
  }
}

const validateIdentity = (value: unknown): AuthIdentity | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.subject !== 'string' || raw.subject.length === 0) return null
  if (typeof raw['expires-at'] !== 'number' || !Number.isFinite(raw['expires-at'])) return null
  return {subject: raw.subject, 'expires-at': raw['expires-at']}
}

export const create = (options: MobileOptions): MobilePort => {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return fail('invalid-options')
  const source = options.source as PreviewSource | undefined
  if (!source || typeof source !== 'object' || typeof source.latest !== 'function') {
    return fail('invalid-source')
  }
  if (typeof options.authenticate !== 'function') return fail('invalid-authenticator')
  if (options.ownerSubject !== undefined && !isReference(options.ownerSubject)) {
    return fail('invalid-options')
  }
  if (options.now !== undefined && typeof options.now !== 'function') return fail('invalid-options')

  const authenticate = options.authenticate
  const ownerSubject = options.ownerSubject
  const now = options.now ?? Date.now

  const readOnly = async (): Promise<never> => fail('read-only')

  return {
    readReview: async (input: ReadReviewRequest): Promise<ServedPreview> => {
      const request = validateRequest(input)

      // Authenticate before any lookup so unauthorized callers learn
      // nothing about which jobs or versions exist.
      let identity: AuthIdentity | null
      try {
        identity = validateIdentity(await authenticate(request.token))
      } catch {
        return fail('unauthorized')
      }
      if (!identity) return fail('unauthorized')
      if (ownerSubject !== undefined && identity.subject !== ownerSubject) return fail('unauthorized')
      let currentTime: number
      try {
        currentTime = now()
      } catch {
        return fail('unauthorized')
      }
      if (typeof currentTime !== 'number' || !Number.isFinite(currentTime)) return fail('unauthorized')
      if (identity['expires-at'] <= currentTime) return fail('unauthorized')

      let latestRaw: Preview | null
      try {
        latestRaw = await source.latest(request['job-id'])
      } catch {
        return fail('invalid-preview')
      }
      if (latestRaw === null) return fail('not-found')
      const latest = validatePreview(latestRaw)
      if (latest['job-id'] !== request['job-id']) return fail('not-found')
      if (latest.version !== request.version || latest.digest !== request.digest) {
        return fail('stale-review')
      }
      const served: ServedPreview = {...structuredClone(latest), 'read-only': true}
      return deepFreeze(served)
    },
    approve: readOnly,
    reject: readOnly,
    submit: readOnly,
    update: readOnly,
    write: readOnly
  }
}

export const readReview = async (input: ReadReviewRequest): Promise<ServedPreview> => {
  validateRequest(input)
  return fail('unconfigured')
}
