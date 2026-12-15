import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Evidence, Job, Kit } from '../../contracts/v1.ts'

export type ApplicationRecord = {
  version: 1
  job: Job
  kit: Kit
  evidence: Evidence[]
  'policy-version': string
}

export type ApplicationVersion = {
  digest: string
  record: ApplicationRecord
  directory: string
  'record-path': string
  'pdf-path': string
}

export type ApplicationArtifactErrorCode =
  | 'invalid-artifacts-root'
  | 'invalid-artifact'
  | 'artifact-missing'
  | 'artifact-unavailable'
  | 'artifact-pdf-mismatch'
  | 'artifact-conflict'
  | 'artifact-persist-failed'

export class ApplicationArtifactError extends Error {
  code: ApplicationArtifactErrorCode

  constructor(code: ApplicationArtifactErrorCode) {
    super(code)
    this.name = 'ApplicationArtifactError'
    this.code = code
  }
}

const DIGEST_RE = /^[0-9a-f]{64}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const RECORD_KEYS = ['version', 'job', 'kit', 'evidence', 'policy-version']
const JOB_KEYS = ['id', 'company', 'title', 'url', 'description']
const KIT_KEYS = ['job-id', 'resume', 'letter', 'answers', 'pdf-sha256']
const CLAIM_KEYS = ['text', 'evidence-ids']
const ANSWER_KEYS = ['question', 'answer']
const EVIDENCE_KEYS = ['id', 'level', 'text']

const fail = (code: ApplicationArtifactErrorCode): never => {
  throw new ApplicationArtifactError(code)
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const hasExactKeys = (value: Record<string, unknown>, expected: string[]): boolean => {
  const keys = Object.keys(value)
  if (keys.length !== expected.length) return false
  return expected.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

export const sha256Hex = (value: Uint8Array | string): string =>
  createHash('sha256').update(value).digest('hex')

export const jobKey = (jobId: string): string => sha256Hex(Buffer.from(jobId, 'utf8'))

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('invalid-artifact')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return '[' + value.map(item => canonicalJson(item)).join(',') + ']'
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return fail('invalid-artifact')
}

const parseClaim = (value: unknown): void => {
  if (!isRecord(value) || !hasExactKeys(value, CLAIM_KEYS)) fail('invalid-artifact')
  if (typeof value.text !== 'string' || value.text.length === 0) fail('invalid-artifact')
  if (!Array.isArray(value['evidence-ids']) || value['evidence-ids'].some(id => typeof id !== 'string' || id.length === 0)) {
    fail('invalid-artifact')
  }
}

const parseKit = (value: unknown, jobId: string): void => {
  if (!isRecord(value) || !hasExactKeys(value, KIT_KEYS)) fail('invalid-artifact')
  if (value['job-id'] !== jobId) fail('invalid-artifact')
  if (!Array.isArray(value.resume) || !Array.isArray(value.letter) || !Array.isArray(value.answers)) {
    fail('invalid-artifact')
  }
  for (const claim of value.resume) parseClaim(claim)
  for (const claim of value.letter) parseClaim(claim)
  for (const entry of value.answers) {
    if (!isRecord(entry) || !hasExactKeys(entry, ANSWER_KEYS)) fail('invalid-artifact')
    if (typeof entry.question !== 'string' || entry.question.length === 0) fail('invalid-artifact')
    if (entry.answer !== null) parseClaim(entry.answer)
  }
  if (typeof value['pdf-sha256'] !== 'string' || !DIGEST_RE.test(value['pdf-sha256'])) {
    fail('invalid-artifact')
  }
}

const parseJob = (value: unknown): void => {
  if (!isRecord(value) || !hasExactKeys(value, JOB_KEYS)) fail('invalid-artifact')
  for (const key of JOB_KEYS) {
    if (typeof value[key] !== 'string') fail('invalid-artifact')
  }
  if (!value.id || !value.company || !value.title || !value.url) fail('invalid-artifact')
}

const parseEvidence = (value: unknown): void => {
  if (!isRecord(value) || !hasExactKeys(value, EVIDENCE_KEYS)) fail('invalid-artifact')
  if (typeof value.id !== 'string' || value.id.length === 0) fail('invalid-artifact')
  if (typeof value.text !== 'string' || value.text.trim().length === 0) fail('invalid-artifact')
  if (value.level !== 'learning' && value.level !== 'project' && value.level !== 'professional') {
    fail('invalid-artifact')
  }
}

export function parseApplicationRecord(input: unknown): ApplicationRecord {
  if (!isRecord(input) || !hasExactKeys(input, RECORD_KEYS)) fail('invalid-artifact')
  if (input.version !== 1) fail('invalid-artifact')
  parseJob(input.job)
  const job = input.job as Job
  parseKit(input.kit, job.id)
  if (!Array.isArray(input.evidence)) fail('invalid-artifact')
  for (const item of input.evidence) parseEvidence(item)
  if (typeof input['policy-version'] !== 'string' || input['policy-version'].trim().length === 0) {
    fail('invalid-artifact')
  }
  if (CONTROL_RE.test(input['policy-version'])) fail('invalid-artifact')
  return input as unknown as ApplicationRecord
}

export function applicationDigest(input: unknown, pdfBytes: unknown): string {
  const record = parseApplicationRecord(input)
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.byteLength === 0) fail('invalid-artifact')
  const pdfSha = sha256Hex(pdfBytes)
  if (pdfSha !== record.kit['pdf-sha256']) fail('artifact-pdf-mismatch')
  return sha256Hex(Buffer.from(canonicalJson(record), 'utf8'))
}

const parseRoot = (root: unknown): string => {
  if (typeof root !== 'string' || root.length === 0 || !isAbsolute(root)) fail('invalid-artifacts-root')
  return root
}

const parseJobId = (jobId: unknown): string => {
  if (typeof jobId !== 'string' || jobId.length === 0 || jobId.length > 512 || CONTROL_RE.test(jobId)) {
    fail('invalid-artifact')
  }
  return jobId
}

const parseDigest = (digest: unknown): string => {
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) fail('invalid-artifact')
  return digest
}

export function applicationVersionDirectory(rootInput: string, jobIdInput: string, digestInput: string): string {
  const root = parseRoot(rootInput)
  const jobId = parseJobId(jobIdInput)
  const digest = parseDigest(digestInput)
  return join(root, jobKey(jobId), digest)
}

const serializeRecord = (record: ApplicationRecord): string => JSON.stringify(record, null, 2) + '\n'

const readExisting = async (directory: string, record: ApplicationRecord, pdfBytes: Uint8Array): Promise<boolean> => {
  try {
    const [recordText, existingPdf] = await Promise.all([
      readFile(join(directory, 'application.json'), 'utf8'),
      readFile(join(directory, 'kit.pdf')),
    ])
    return recordText === serializeRecord(record) && existingPdf.equals(pdfBytes)
  } catch {
    return false
  }
}

const isMismatchedVersion = async (directory: string, digest: string): Promise<boolean> => {
  try {
    const recordText = await readFile(join(directory, 'application.json'), 'utf8')
    const pdfBytes = await readFile(join(directory, 'kit.pdf'))
    return applicationDigest(JSON.parse(recordText), pdfBytes) !== digest
  } catch {
    return true
  }
}

export async function writeApplicationVersion(
  rootInput: string,
  recordInput: unknown,
  pdfBytesInput: unknown,
): Promise<ApplicationVersion> {
  const root = parseRoot(rootInput)
  const record = parseApplicationRecord(recordInput)
  if (!(pdfBytesInput instanceof Uint8Array) || pdfBytesInput.byteLength === 0) fail('invalid-artifact')
  const pdfBytes = new Uint8Array(pdfBytesInput)
  const digest = applicationDigest(record, pdfBytes)
  const parent = join(root, jobKey(record.job.id))
  const directory = join(parent, digest)
  const recordPath = join(directory, 'application.json')
  const pdfPath = join(directory, 'kit.pdf')
  let temp: string | null = null
  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
    await chmod(root, 0o700).catch(() => {})
    await mkdir(parent, { recursive: true, mode: 0o700 })
    await chmod(parent, 0o700).catch(() => {})
    temp = join(parent, '.tmp-' + digest + '-' + randomUUID())
    await mkdir(temp, { mode: 0o700 })
    await writeFile(join(temp, 'application.json'), serializeRecord(record), { mode: 0o600, flag: 'wx' })
    await writeFile(join(temp, 'kit.pdf'), pdfBytes, { mode: 0o600, flag: 'wx' })
    await chmod(join(temp, 'application.json'), 0o600).catch(() => {})
    await chmod(join(temp, 'kit.pdf'), 0o600).catch(() => {})
    try {
      await rename(temp, directory)
      temp = null
      await chmod(directory, 0o700).catch(() => {})
    } catch (error) {
      const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY') fail('artifact-persist-failed')
      if (await readExisting(directory, record, pdfBytes)) {
        await rm(temp, { recursive: true, force: true }).catch(() => {})
        temp = null
      } else if (await isMismatchedVersion(directory, digest)) {
        const quarantine = join(parent, '.corrupt-' + digest + '-' + randomUUID())
        await rename(directory, quarantine).catch(() => { fail('artifact-persist-failed') })
        await rename(temp, directory).catch(() => { fail('artifact-persist-failed') })
        temp = null
        await chmod(directory, 0o700).catch(() => {})
      } else {
        await rm(temp, { recursive: true, force: true }).catch(() => {})
        temp = null
        fail('artifact-conflict')
      }
    }
    return { digest, record, directory, 'record-path': recordPath, 'pdf-path': pdfPath }
  } catch (error) {
    if (temp !== null) await rm(temp, { recursive: true, force: true }).catch(() => {})
    if (error instanceof ApplicationArtifactError) throw error
    fail('artifact-persist-failed')
  }
}

export async function readApplicationVersion(
  rootInput: string,
  jobIdInput: string,
  digestInput: string,
): Promise<ApplicationVersion> {
  const directory = applicationVersionDirectory(rootInput, jobIdInput, digestInput)
  const recordPath = join(directory, 'application.json')
  const pdfPath = join(directory, 'kit.pdf')
  let recordText: string
  let pdfBytes: Buffer
  try {
    recordText = await readFile(recordPath, 'utf8')
    pdfBytes = await readFile(pdfPath)
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined
    if (code === 'ENOENT') fail('artifact-missing')
    fail('artifact-unavailable')
  }
  let raw: unknown
  try {
    raw = JSON.parse(recordText)
  } catch {
    fail('invalid-artifact')
  }
  const record = parseApplicationRecord(raw)
  const digest = applicationDigest(record, pdfBytes)
  return {
    digest,
    record,
    directory,
    'record-path': recordPath,
    'pdf-path': pdfPath,
  }
}
