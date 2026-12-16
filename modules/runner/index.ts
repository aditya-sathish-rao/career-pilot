import { randomUUID } from 'node:crypto'
import { access, chmod, mkdir, open, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Event, Evidence, Job, Kit, Match, Model, Plan, Profile, Review, State } from '../../contracts/v1.ts'
import {
  ApplicationArtifactError,
  applicationDigest,
  applicationVersionDirectory,
  canonicalJson,
  readApplicationVersion,
  sha256Hex,
  writeApplicationVersion,
} from '../history/index.ts'
import type { ApplicationRecord, ApplicationVersion } from '../history/index.ts'
import { artifactPath } from '../drafting/index.ts'

export const POLICY_VERSION_MANUAL = 'v1-manual'
export const POLICY_VERSION_JUDGE = 'v1-gpt'

export type RunnerClock = () => Date | string | number

export type RunnerStore = {
  root: string
  artifactsRoot: string
}

export type PendingNotice = {
  digest: string
  'queued-at': string
}

export type RunnerPorts = {
  compile: (profile: Profile) => Plan
  scan: (plan: Plan) => Promise<Job[]>
  match: (profile: Profile, job: Job, local: Model) => Promise<Match>
  draft: (profile: Profile, job: Job, match: Match, local: Model, feedback: string[]) => Promise<Kit>
  judge?: (job: Job, kit: Kit, evidence: Evidence[], digest: string, remote: Model) => Promise<Review>
  notify: (jobId: string, digest: string) => Promise<void>
  append: (event: Event) => Promise<void>
  latest: (jobId: string) => Promise<Event | null>
  pendingNotices: (jobId: string) => Promise<PendingNotice[]>
}

export type RunnerErrorCode =
  | 'invalid-store'
  | 'invalid-clock'
  | 'invalid-ports'
  | 'invalid-local'
  | 'invalid-remote'
  | 'invalid-job'
  | 'invalid-scan'
  | 'invalid-checkpoint'
  | 'runner-locked'
  | 'runner-corrupt'
  | 'runner-io'

export class RunnerError extends Error {
  code: RunnerErrorCode

  constructor(code: RunnerErrorCode) {
    super(code)
    this.name = 'RunnerError'
    this.code = code
  }
}

export type RunnerJobSummary = {
  'job-id': string
  decision: 'draft' | 'hold' | 'skip' | 'finished' | 'requeued' | 'error'
  state: State | null
  digest: string | null
  reason: string | null
  'record-path': string | null
  'pdf-path': string | null
}

export type RunnerNoticeSummary = {
  'job-id': string
  digest: string
  status: 'delivered' | 'skipped' | 'failed'
  reason: string | null
}

export type RunnerResult = {
  plan: Plan
  jobs: RunnerJobSummary[]
  notices: RunnerNoticeSummary[]
  'checkpoint-path': string
  'state-root': string
  'artifacts-root': string
}

type StoredMatch = {
  decision: Match['decision']
  reason: string
  'resume-id': string | null
  'evidence-ids': string[]
}

type CheckpointJob = {
  'job-id': string
  'job-fingerprint': string
  'profile-fingerprint': string | null
  stage: State | null
  digest: string | null
  attempt: number
  feedback: string[]
  match: StoredMatch | null
  'last-error': string | null
  'notice-error': string | null
}

type Checkpoint = {
  version: 1
  jobs: CheckpointJob[]
  'updated-at': string | null
}

type Mode = 'manual' | 'judge'

const STATES = new Set<string>([
  'found',
  'selected',
  'drafted',
  'pending-owner',
  'reviewed',
  'approved',
  'rejected',
  'held',
  'skipped',
  'applied',
])

const DIGEST_RE = /^[0-9a-f]{64}$/
const SAFE_CODE_RE = /^[a-z][a-z0-9-]{0,63}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const CHECKPOINT_KEYS = ['version', 'jobs', 'updated-at']
const CHECKPOINT_JOB_KEYS = [
  'job-id',
  'job-fingerprint',
  'stage',
  'digest',
  'attempt',
  'feedback',
  'match',
  'last-error',
  'notice-error',
  'profile-fingerprint',
]
const CHECKPOINT_JOB_REQUIRED_KEYS = CHECKPOINT_JOB_KEYS.filter(key => key !== 'profile-fingerprint')
const MATCH_KEYS = ['decision', 'reason', 'resume-id', 'evidence-ids']
const KIT_KEYS = ['job-id', 'resume', 'letter', 'answers', 'pdf-sha256']
const CLAIM_KEYS = ['text', 'evidence-ids']
const ANSWER_KEYS = ['question', 'answer']

const fail = (code: RunnerErrorCode): never => {
  throw new RunnerError(code)
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const isStringArray = (value: unknown): value is string[] => (
  Array.isArray(value) && value.every(item => typeof item === 'string')
)

const hasExactKeys = (value: Record<string, unknown>, keys: string[]): boolean => {
  const actual = Object.keys(value)
  if (actual.length !== keys.length) return false
  return keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

const safeCode = (value: unknown, fallback: string): string => (
  typeof value === 'string' && SAFE_CODE_RE.test(value) ? value : fallback
)

const codeOf = (error: unknown, fallback: string): string => {
  if (isRecord(error) && typeof error.code === 'string') return safeCode(error.code, fallback)
  return fallback
}

const parseStore = (input: unknown): RunnerStore => {
  if (!isRecord(input)) fail('invalid-store')
  const root = input.root
  const artifactsRoot = input.artifactsRoot
  if (typeof root !== 'string' || root.length === 0 || !isAbsolute(root)) fail('invalid-store')
  if (typeof artifactsRoot !== 'string' || artifactsRoot.length === 0 || !isAbsolute(artifactsRoot)) fail('invalid-store')
  return { root, artifactsRoot }
}

const parseClock = (clock: unknown): RunnerClock => {
  if (clock === undefined) return () => new Date()
  if (typeof clock !== 'function') fail('invalid-clock')
  return clock as RunnerClock
}

const clockIso = (clock: RunnerClock): string => {
  let value: unknown
  try {
    value = clock()
  } catch {
    fail('invalid-clock')
  }
  const date = value instanceof Date ? value : new Date(value as string | number)
  if (!Number.isFinite(date.getTime())) fail('invalid-clock')
  return date.toISOString()
}

const validatePorts = (ports: unknown, mode: Mode): RunnerPorts => {
  if (!isRecord(ports)) fail('invalid-ports')
  for (const key of ['compile', 'scan', 'match', 'draft', 'notify', 'append', 'latest', 'pendingNotices']) {
    if (typeof ports[key] !== 'function') fail('invalid-ports')
  }
  if (mode === 'judge' && typeof ports.judge !== 'function') fail('invalid-ports')
  return ports as unknown as RunnerPorts
}

const parseJob = (input: unknown): Job => {
  if (!isRecord(input)) fail('invalid-job')
  for (const key of ['id', 'company', 'title', 'url', 'description']) {
    if (typeof input[key] !== 'string') fail('invalid-job')
  }
  if (input.id.length === 0 || input.company.length === 0 || input.title.length === 0 || input.url.length === 0) {
    fail('invalid-job')
  }
  return {
    id: input.id as string,
    company: input.company as string,
    title: input.title as string,
    url: input.url as string,
    description: input.description as string,
  }
}

const jobCopy = (job: Job): Job => ({
  id: job.id,
  company: job.company,
  title: job.title,
  url: job.url,
  description: job.description,
})

const jobFingerprint = (job: Job): string =>
  sha256Hex(Buffer.from(canonicalJson(jobCopy(job)), 'utf8'))

const blankEntry = (jobId: string, fingerprint: string, profileFingerprint: string): CheckpointJob => ({
  'job-id': jobId,
  'job-fingerprint': fingerprint,
  'profile-fingerprint': profileFingerprint,
  stage: null,
  digest: null,
  attempt: 0,
  feedback: [],
  match: null,
  'last-error': null,
  'notice-error': null,
})

const parseStoredMatch = (input: unknown): StoredMatch | null => {
  if (input === null) return null
  if (!isRecord(input) || !hasExactKeys(input, MATCH_KEYS)) fail('runner-corrupt')
  if (input.decision !== 'draft' && input.decision !== 'hold' && input.decision !== 'skip') fail('runner-corrupt')
  if (typeof input.reason !== 'string') fail('runner-corrupt')
  if (input['resume-id'] !== null && typeof input['resume-id'] !== 'string') fail('runner-corrupt')
  if (!isStringArray(input['evidence-ids'])) fail('runner-corrupt')
  return {
    decision: input.decision,
    reason: input.reason,
    'resume-id': input['resume-id'],
    'evidence-ids': [...input['evidence-ids']],
  }
}

const parseCheckpoint = (input: unknown): Checkpoint => {
  if (!isRecord(input) || !hasExactKeys(input, CHECKPOINT_KEYS)) fail('runner-corrupt')
  if (input.version !== 1) fail('runner-corrupt')
  if (!Array.isArray(input.jobs)) fail('runner-corrupt')
  if (input['updated-at'] !== null && typeof input['updated-at'] !== 'string') fail('runner-corrupt')
  const jobs: CheckpointJob[] = []
  const seen = new Set<string>()
  for (const raw of input.jobs) {
    if (!isRecord(raw)) fail('runner-corrupt')
    const rawKeys = Object.keys(raw)
    if (rawKeys.some(key => !CHECKPOINT_JOB_KEYS.includes(key))) fail('runner-corrupt')
    for (const key of CHECKPOINT_JOB_REQUIRED_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) fail('runner-corrupt')
    }
    if (typeof raw['job-id'] !== 'string' || raw['job-id'].length === 0 || seen.has(raw['job-id'])) fail('runner-corrupt')
    if (typeof raw['job-fingerprint'] !== 'string' || !DIGEST_RE.test(raw['job-fingerprint'])) fail('runner-corrupt')
    const profileFingerprintRaw = raw['profile-fingerprint']
    if (
      profileFingerprintRaw !== undefined &&
      profileFingerprintRaw !== null &&
      (typeof profileFingerprintRaw !== 'string' || !DIGEST_RE.test(profileFingerprintRaw))
    ) {
      fail('runner-corrupt')
    }
    if (raw.stage !== null && (typeof raw.stage !== 'string' || !STATES.has(raw.stage))) fail('runner-corrupt')
    if (raw.digest !== null && (typeof raw.digest !== 'string' || !DIGEST_RE.test(raw.digest))) fail('runner-corrupt')
    if (typeof raw.attempt !== 'number' || !Number.isInteger(raw.attempt) || raw.attempt < 0 || raw.attempt > 2) fail('runner-corrupt')
    if (!isStringArray(raw.feedback)) fail('runner-corrupt')
    if (raw['last-error'] !== null && typeof raw['last-error'] !== 'string') fail('runner-corrupt')
    if (raw['notice-error'] !== null && typeof raw['notice-error'] !== 'string') fail('runner-corrupt')
    const match = parseStoredMatch(raw.match)
    seen.add(raw['job-id'])
    jobs.push({
      'job-id': raw['job-id'],
      'job-fingerprint': raw['job-fingerprint'],
      'profile-fingerprint': typeof profileFingerprintRaw === 'string' ? profileFingerprintRaw : null,
      stage: raw.stage as State | null,
      digest: raw.digest as string | null,
      attempt: raw.attempt,
      feedback: [...raw.feedback],
      match,
      'last-error': raw['last-error'] as string | null,
      'notice-error': raw['notice-error'] as string | null,
    })
  }
  return {
    version: 1,
    jobs,
    'updated-at': input['updated-at'] as string | null,
  }
}

const loadCheckpoint = async (root: string): Promise<Checkpoint> => {
  const path = join(root, 'checkpoint.json')
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    const code = isRecord(error) && typeof error.code === 'string' ? error.code : ''
    if (code === 'ENOENT') return { version: 1, jobs: [], 'updated-at': null }
    return fail('runner-io')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return fail('runner-corrupt')
  }
  return parseCheckpoint(raw)
}

const ensureStateDirs = async (root: string): Promise<void> => {
  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
    await chmod(root, 0o700).catch(() => {})
    const receipts = join(root, 'receipts')
    await mkdir(receipts, { recursive: true, mode: 0o700 })
    await chmod(receipts, 0o700).catch(() => {})
  } catch {
    fail('runner-io')
  }
}

const saveCheckpoint = async (root: string, checkpoint: Checkpoint, clock: RunnerClock): Promise<void> => {
  checkpoint['updated-at'] = clockIso(clock)
  const payload = JSON.stringify(checkpoint, null, 2) + '\n'
  const target = join(root, 'checkpoint.json')
  const temp = join(root, '.checkpoint-' + process.pid + '-' + randomUUID() + '.tmp')
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(temp, 'wx', 0o600)
    await handle.writeFile(payload, 'utf8')
    await handle.sync().catch(() => {})
    await handle.close()
    handle = null
    await rename(temp, target)
    await chmod(target, 0o600).catch(() => {})
  } catch {
    if (handle) await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
    fail('runner-io')
  }
}

const acquireRunLock = async (root: string, clock: RunnerClock): Promise<() => Promise<void>> => {
  const lockPath = join(root, 'run.lock')
  const token = randomUUID()
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(lockPath, 'wx', 0o600)
  } catch (error) {
    const code = isRecord(error) && typeof error.code === 'string' ? error.code : ''
    if (code === 'EEXIST') fail('runner-locked')
    fail('runner-io')
  }
  try {
    const lockedAt = clockIso(clock)
    await handle.writeFile(JSON.stringify({ pid: process.pid, token, 'locked-at': lockedAt }), 'utf8')
    await handle.sync().catch(() => {})
    await handle.close()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlink(lockPath).catch(() => {})
    if (error instanceof RunnerError) throw error
    fail('runner-io')
  }
  return async () => {
    let matching = false
    try {
      const parsed = JSON.parse(await readFile(lockPath, 'utf8')) as { token?: string }
      matching = parsed.token === token
    } catch (error) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : ''
      if (code === 'ENOENT') return
    }
    if (matching) await unlink(lockPath).catch(() => {})
  }
}

const normalizeClaim = (input: unknown): { text: string, 'evidence-ids': string[] } | null => {
  if (!isRecord(input) || !hasExactKeys(input, CLAIM_KEYS)) return null
  if (typeof input.text !== 'string' || input.text.length === 0) return null
  if (!isStringArray(input['evidence-ids']) || input['evidence-ids'].length === 0) return null
  if (input['evidence-ids'].some(id => id.length === 0)) return null
  return { text: input.text, 'evidence-ids': [...input['evidence-ids']] }
}

const normalizeKit = (input: unknown): Kit | null => {
  if (!isRecord(input) || !hasExactKeys(input, KIT_KEYS)) return null
  if (typeof input['job-id'] !== 'string' || input['job-id'].length === 0) return null
  if (typeof input['pdf-sha256'] !== 'string' || !DIGEST_RE.test(input['pdf-sha256'])) return null
  if (!Array.isArray(input.resume) || !Array.isArray(input.letter) || !Array.isArray(input.answers)) return null
  const resume: { text: string, 'evidence-ids': string[] }[] = []
  for (const claim of input.resume) {
    const parsed = normalizeClaim(claim)
    if (!parsed) return null
    resume.push(parsed)
  }
  const letter: { text: string, 'evidence-ids': string[] }[] = []
  for (const claim of input.letter) {
    const parsed = normalizeClaim(claim)
    if (!parsed) return null
    letter.push(parsed)
  }
  const answers: { question: string, answer: { text: string, 'evidence-ids': string[] } | null }[] = []
  for (const entry of input.answers) {
    if (!isRecord(entry) || !hasExactKeys(entry, ANSWER_KEYS)) return null
    if (typeof entry.question !== 'string' || entry.question.length === 0) return null
    if (entry.answer === null) {
      answers.push({ question: entry.question, answer: null })
      continue
    }
    const answer = normalizeClaim(entry.answer)
    if (!answer) return null
    answers.push({ question: entry.question, answer })
  }
  return {
    'job-id': input['job-id'],
    resume,
    letter,
    answers,
    'pdf-sha256': input['pdf-sha256'],
  }
}

const parseMatch = (input: unknown): StoredMatch | null => {
  if (!isRecord(input) || !hasExactKeys(input, MATCH_KEYS)) return null
  if (input.decision !== 'draft' && input.decision !== 'hold' && input.decision !== 'skip') return null
  if (typeof input.reason !== 'string' || input.reason.trim().length === 0) return null
  if (input['resume-id'] !== null && typeof input['resume-id'] !== 'string') return null
  if (!isStringArray(input['evidence-ids'])) return null
  return {
    decision: input.decision,
    reason: input.reason,
    'resume-id': input['resume-id'],
    'evidence-ids': [...input['evidence-ids']],
  }
}

const isCleanPass = (review: unknown, digest: string): review is Review => {
  if (!isRecord(review)) return false
  if (review.verdict !== 'pass') return false
  if (review.digest !== digest) return false
  if (!isStringArray(review.issues) || review.issues.length !== 0) return false
  if (!isStringArray(review.unsupported) || review.unsupported.length !== 0) return false
  return true
}

const reviewFeedback = (review: unknown): string[] => {
  if (!isRecord(review)) return []
  const items: string[] = []
  for (const key of ['issues', 'unsupported']) {
    const value = review[key]
    if (!Array.isArray(value)) continue
    for (const item of value) {
      if (typeof item !== 'string' || item.trim().length === 0) continue
      const text = item.slice(0, 1000)
      if (!items.includes(text)) items.push(text)
      if (items.length >= 50) return items
    }
  }
  return items
}

// Shared deterministic claim guard. Keep identical to modules/drafting/index.ts and modules/review/index.ts; all suites carry the same vectors.
// The runner enforces this floor before human review in manual mode, where no judge call runs.
function isOptionalQuestion(question: string): boolean {
  // Only an explicit optional marker counts; "not optional" (any case or
  // punctuation) keeps the question mandatory. Keep identical to
  // modules/review/index.ts.
  if (/\bnot[\s-]*optional\b/i.test(question)) return false
  return /\boptional\b/i.test(question)
}

const STOPWORDS = new Set([
  'a', 'an', 'the',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'its', 'our', 'their', 'mine', 'ours', 'yours', 'hers', 'theirs',
  'this', 'that', 'these', 'those', 'who', 'whom', 'whose', 'which', 'what',
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'can', 'could', 'may', 'might', 'must', 'shall', 'should',
  'in', 'on', 'at', 'by', 'for', 'with', 'of', 'to', 'from', 'into', 'over', 'under',
  'after', 'before', 'during', 'through', 'via', 'against', 'between', 'among', 'without',
  'and', 'or', 'but', 'if', 'then', 'so', 'as', 'when', 'while', 'because', 'since',
  'each', 'every', 'any', 'all', 'both', 'few', 'several', 'many', 'more', 'most', 'less', 'other', 'another', 'own', 'same', 'such', 'only', 'also', 'very'
])
const GREETING_WORDS = new Set([
  'dear', 'hello', 'hi', 'hey', 'greetings', 'welcome', 'thank', 'thanks', 'sincerely', 'regards', 'best', 'cordial'
])

function wordsOf(text: string): Set<string> {
  const words = new Set<string>()
  for (const token of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!token || STOPWORDS.has(token) || GREETING_WORDS.has(token)) continue
    words.add(token)
  }
  return words
}

function isSupportedClaim(text: string, cited: Evidence[]): boolean {
  // Boolean form of the grounding verdict in checkGrounding: every numeric
  // value must appear in the cited evidence, the claimed employment level
  // must not exceed the cited evidence level, and every non-stopword token
  // of the claim must appear in the cited evidence (an invented tool or a
  // changed metric counts as unsupported wording).
  if (!text.trim()) return true
  if (cited.length === 0) return false
  const evidenceText = cited.map(item => item.text).join('\n')
  const evidenceNumbers = numericValues(evidenceText)
  for (const number of numericValues(text)) {
    if (!evidenceNumbers.has(number)) return false
  }
  const maxLevel = Math.max(...cited.map(item => LEVEL_RANK[item.level]))
  if (claimedLevel(text) > maxLevel) return false
  const supportedWords = wordsOf(evidenceText)
  for (const word of wordsOf(text)) {
    if (!supportedWords.has(word)) return false
  }
  return true
}
const LEVEL_RANK = { learning: 0, project: 1, professional: 2 } as const

const WORD_UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19
}
const WORD_TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
}
const WORD_SCALES: Record<string, number> = {
  hundred: 100, thousand: 1000, million: 1000000, billion: 1000000000, trillion: 1000000000000
}
const WORD_PLURALS: Record<string, number> = {
  hundreds: 100, thousands: 1000, millions: 1000000, billions: 1000000000, trillions: 1000000000000,
  tens: 10, dozen: 12, dozens: 12, score: 20, scores: 20
}
const WORD_NUMBER_NAMES = [
  ...Object.keys(WORD_UNITS),
  ...Object.keys(WORD_TENS),
  ...Object.keys(WORD_SCALES),
  ...Object.keys(WORD_PLURALS)
].sort((a, b) => b.length - a.length)
const WORD_NUMBER_PATTERN = new RegExp(
  '\\b(?:' + WORD_NUMBER_NAMES.join('|') + ')(?:(?:[\\s-]+(?:and[\\s-]+)?)(?:' + WORD_NUMBER_NAMES.join('|') + '))*\\b',
  'gi'
)
const WORD_TIMES_PATTERN = new RegExp(
  '\\b(' + WORD_NUMBER_NAMES.join('|') + '(?:(?:[\\s-]+(?:and[\\s-]+)?)(?:' + WORD_NUMBER_NAMES.join('|') + '))*)\\s+times\\b',
  'gi'
)
const DIGIT_SCALE_PATTERN = new RegExp(
  '(?<![\\w.])(\\d+(?:[.,]\\d+)*)\\s*(' + [...Object.keys(WORD_SCALES), ...Object.keys(WORD_PLURALS)].sort((a, b) => b.length - a.length).join('|') + ')\\b',
  'gi'
)
const MULTIPLIER_WORD_PATTERN = /\b(?:twice|double(?:s|d|ing)?|two[- ]?fold|thrice|triple(?:s|d|ing)?|three[- ]?fold|quadruple(?:s|d|ing)?|four[- ]?fold|quintuple(?:s|d|ing)?|five[- ]?fold|sextuple(?:s|d|ing)?|six[- ]?fold|seven[- ]?fold|eight[- ]?fold|nine[- ]?fold|ten[- ]?fold)\b/gi
const MULTIPLIER_WORDS: Record<string, number> = {
  twice: 2, double: 2, doubles: 2, doubled: 2, doubling: 2, twofold: 2,
  thrice: 3, triple: 3, triples: 3, tripled: 3, tripling: 3, threefold: 3,
  quadruple: 4, quadruples: 4, quadrupled: 4, quadrupling: 4, fourfold: 4,
  quintuple: 5, quintuples: 5, quintupled: 5, quintupling: 5, fivefold: 5,
  sextuple: 6, sextuples: 6, sextupled: 6, sextupling: 6, sixfold: 6,
  sevenfold: 7, eightfold: 8, ninefold: 9, tenfold: 10
}
const DIGIT_PATTERN = /(?<![\w.])\d+(?:[.,]\d+)*(?:st|nd|rd|th)?(?:%|\+)?(?![\w.])/gi
const NUMBER_TOKEN_PATTERN = /^(\d+(?:[.,]\d+)*)(?:(?:st|nd|rd|th))?(%|\+)?$/i

function parseWordNumber(sequence: string): number | null {
  const tokens = sequence.toLowerCase().split(/[\s-]+/).filter(token => token && token !== 'and')
  if (tokens.length === 0) return null
  let total = 0
  let current = 0
  let saw = false
  for (const token of tokens) {
    if (Object.hasOwn(WORD_UNITS, token)) {
      current += WORD_UNITS[token]
      saw = true
    } else if (Object.hasOwn(WORD_TENS, token)) {
      current += WORD_TENS[token]
      saw = true
    } else if (Object.hasOwn(WORD_SCALES, token)) {
      const scale = WORD_SCALES[token]
      if (scale === 100) current = (current || 1) * 100
      else {
        total += (current || 1) * scale
        current = 0
      }
      saw = true
    } else if (Object.hasOwn(WORD_PLURALS, token)) {
      total += (current || 1) * WORD_PLURALS[token]
      current = 0
      saw = true
    }
  }
  if (!saw) return null
  return total + current
}

function multiplierWordValue(word: string): number | null {
  const key = word.toLowerCase().replace(/[- ]/g, '')
  return Object.hasOwn(MULTIPLIER_WORDS, key) ? MULTIPLIER_WORDS[key] : null
}

function numericValues(text: string): Set<string> {
  const values = new Set<string>()
  let working = text
  working = working.replace(MULTIPLIER_WORD_PATTERN, match => {
    const value = multiplierWordValue(match)
    if (value !== null) values.add(`multiplier:${value}`)
    return ' '
  })
  working = working.replace(/(?<![\w.])(\d+(?:\.\d+)?)\s*(?:x|times)\b/gi, (_match, raw: string) => {
    const value = Number(raw)
    if (Number.isFinite(value)) values.add(`multiplier:${value}`)
    return ' '
  })
  working = working.replace(/(?<![\w.])x\s*(\d+(?:\.\d+)?)\b/gi, (_match, raw: string) => {
    const value = Number(raw)
    if (Number.isFinite(value)) values.add(`multiplier:${value}`)
    return ' '
  })
  working = working.replace(/(?<![\w.])(\d+(?:[.,]\d+)?)\s*-?\s*fold\b/gi, (_match, raw: string) => {
    const value = Number(raw.replace(/,/g, ''))
    if (Number.isFinite(value)) values.add(`multiplier:${value}`)
    return ' '
  })
  working = working.replace(WORD_TIMES_PATTERN, (_match, sequence: string) => {
    const value = parseWordNumber(sequence)
    if (value !== null) values.add(`multiplier:${value}`)
    return ' '
  })
  working = working.replace(DIGIT_SCALE_PATTERN, (_match, raw: string, scaleWord: string) => {
    const base = Number(raw.replace(/,/g, ''))
    const lower = scaleWord.toLowerCase()
    const scale = Object.hasOwn(WORD_SCALES, lower) ? WORD_SCALES[lower] : WORD_PLURALS[lower]
    if (Number.isFinite(base) && typeof scale === 'number') values.add(String(base * scale))
    return ' '
  })
  for (const match of working.matchAll(DIGIT_PATTERN)) {
    const token = NUMBER_TOKEN_PATTERN.exec(match[0])
    if (!token) continue
    const value = Number(token[1].replace(/,/g, ''))
    if (Number.isFinite(value)) values.add(String(value) + (token[2] ?? ''))
  }
  working.replace(WORD_NUMBER_PATTERN, (match, offset: number, source: string) => {
    if (match.toLowerCase() === 'one') {
      const after = source.slice(offset + match.length)
      if (/^\s+of\b/i.test(after)) return match
    }
    const value = parseWordNumber(match)
    if (value !== null) values.add(String(value))
    return match
  })
  return values
}

function claimedLevel(text: string): number {
  if (/\b(?:professionally|professional|paid|salaried|employed|employment|employer|full[- ]time|commercial|production|senior|staff|principal|lead(?:ership)?|work experience|years? of (?:professional |paid )?experience|worked (?:at|as|for)|position at|engineer at|developer at|role at)\b/i.test(text)) {
    return LEVEL_RANK.professional
  }
  if (/\b(?:projects?|personal project|side project|portfolio|built|build(?:s|ing)?|develop(?:ed|ing|s)?|design(?:ed|ing|s)?|implement(?:ed|ing|s)?|creat(?:e|es|ed|ing)|deploy(?:ed|ing|s)?)\b/i.test(text)) {
    return LEVEL_RANK.project
  }
  return LEVEL_RANK.learning
}


const receiptKey = (jobId: string, digest: string): string =>
  sha256Hex(Buffer.from(jobId + '\u0000' + digest, 'utf8'))

const runWith = async <T>(store: RunnerStore, clock: RunnerClock, work: () => Promise<T>): Promise<T> => {
  await ensureStateDirs(store.root)
  const release = await acquireRunLock(store.root, clock)
  try {
    return await work()
  } finally {
    await release()
  }
}

export async function run(
  profile: Profile,
  portsInput: RunnerPorts,
  local: Model,
  remote: Model | null | undefined,
  storeInput: unknown,
  clockInput?: RunnerClock,
): Promise<RunnerResult> {
  const store = parseStore(storeInput)
  const clock = parseClock(clockInput)
  if (typeof local !== 'function') fail('invalid-local')
  let mode: Mode
  if (remote === null || remote === undefined) mode = 'manual'
  else if (typeof remote === 'function') mode = 'judge'
  else return fail('invalid-remote')
  const ports = validatePorts(portsInput, mode)

  return runWith(store, clock, async () => {
    const checkpoint = await loadCheckpoint(store.root)
    const checkpointPath = join(store.root, 'checkpoint.json')
    const receiptsRoot = join(store.root, 'receipts')
    const knownIds: string[] = []
    const seenIds = new Set<string>()
    const addKnown = (jobId: string): void => {
      if (seenIds.has(jobId)) return
      seenIds.add(jobId)
      knownIds.push(jobId)
    }
    for (const entry of checkpoint.jobs) addKnown(entry['job-id'])

    const findEntry = (jobId: string): CheckpointJob | null =>
      checkpoint.jobs.find(entry => entry['job-id'] === jobId) ?? null

    const addEntry = (entry: CheckpointJob): void => {
      checkpoint.jobs.push(entry)
    }

    const now = (): string => clockIso(clock)

    const appendEvent = async (
      jobId: string,
      from: State | null,
      to: State,
      digest: string | null,
      reason: string,
    ): Promise<Event> => {
      const event: Event = {
        'job-id': jobId,
        digest,
        from,
        to,
        actor: 'runner',
        at: now(),
        reason: safeCode(reason, 'runner-stage'),
      }
      await ports.append(event)
      return event
    }

    const pendingNoticeFor = async (jobId: string): Promise<PendingNotice | null> => {
      const notices = await ports.pendingNotices(jobId)
      if (!Array.isArray(notices)) return null
      for (let index = notices.length - 1; index >= 0; index -= 1) {
        const notice = notices[index]
        if (!isRecord(notice)) continue
        const digest = notice.digest
        const queuedAt = notice['queued-at']
        if (typeof digest === 'string' && DIGEST_RE.test(digest) && typeof queuedAt === 'string') {
          return { digest, 'queued-at': queuedAt }
        }
      }
      return null
    }

    const policyVersion = mode === 'manual' ? POLICY_VERSION_MANUAL : POLICY_VERSION_JUDGE

    const artifactStatus = async (
      jobId: string,
      digest: string | null,
    ): Promise<{ status: 'ok' | 'changed' | 'unavailable', digest: string | null }> => {
      if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) return { status: 'unavailable', digest: null }
      try {
        const version = await readApplicationVersion(store.artifactsRoot, jobId, digest)
        if (version.digest === digest) return { status: 'ok', digest }
        return { status: 'changed', digest: version.digest }
      } catch (error) {
        if (error instanceof ApplicationArtifactError) {
          if (error.code === 'artifact-pdf-mismatch' || error.code === 'invalid-artifact') {
            const changed = sha256Hex(Buffer.from('artifact-changed\u0000' + jobId + '\u0000' + digest, 'utf8'))
            return { status: 'changed', digest: changed === digest ? sha256Hex(Buffer.from(changed + '\u0000', 'utf8')) : changed }
          }
          return { status: 'unavailable', digest: null }
        }
        return { status: 'unavailable', digest: null }
      }
    }

    const invalidationDigest = (jobId: string, currentDigest: string | null, basis: string): string => {
      const seed = basis + '\u0000' + jobId + '\u0000' + (typeof currentDigest === 'string' ? currentDigest : '')
      const marker = sha256Hex(Buffer.from(seed, 'utf8'))
      if (typeof currentDigest === 'string' && marker === currentDigest) {
        return sha256Hex(Buffer.from(marker + '\u0000', 'utf8'))
      }
      return marker
    }

    const changedDigestForJob = async (job: Job, currentDigest: string | null): Promise<string> => {
      if (typeof currentDigest === 'string' && DIGEST_RE.test(currentDigest)) {
        try {
          const version = await readApplicationVersion(store.artifactsRoot, job.id, currentDigest)
          const pdfBytes = await readFile(version['pdf-path'])
          const changed = applicationDigest({ ...version.record, job: jobCopy(job) }, pdfBytes)
          if (changed !== currentDigest) return changed
        } catch {
          // Fall through to the deterministic invalidation marker.
        }
        const fallback = sha256Hex(Buffer.from('job-changed\u0000' + job.id + '\u0000' + currentDigest, 'utf8'))
        return fallback === currentDigest ? sha256Hex(Buffer.from(fallback + '\u0000', 'utf8')) : fallback
      }
      return sha256Hex(Buffer.from('job-changed\u0000' + job.id + '\u0000' + jobFingerprint(job), 'utf8'))
    }

    const profileFingerprint = sha256Hex(Buffer.from(canonicalJson({
      skills: profile.skills,
      evidence: profile.evidence,
      resumes: profile.resumes,
      'excluded-companies': profile['excluded-companies'],
      'excluded-titles': profile['excluded-titles'],
    }), 'utf8'))
    let jobSummaries: RunnerJobSummary[] = []

    const summaryFor = (
      job: Job,
      decision: RunnerJobSummary['decision'],
      state: State | null,
      digest: string | null,
      reason: string | null,
      version?: ApplicationVersion,
    ): RunnerJobSummary => {
      const paths = version
        ? { 'record-path': version['record-path'], 'pdf-path': version['pdf-path'] }
        : digest && DIGEST_RE.test(digest) ? {
            'record-path': join(applicationVersionDirectory(store.artifactsRoot, job.id, digest), 'application.json'),
            'pdf-path': join(applicationVersionDirectory(store.artifactsRoot, job.id, digest), 'kit.pdf'),
          } : { 'record-path': null, 'pdf-path': null }
      return {
        'job-id': job.id,
        decision,
        state,
        digest,
        reason,
        ...paths,
      }
    }

    const saveEntry = async (job?: Job): Promise<void> => {
      if (job) {
        const entry = findEntry(job.id)
        if (entry) entry['profile-fingerprint'] = profileFingerprint
      }
      await saveCheckpoint(store.root, checkpoint, clock)
    }

    const failJob = async (
      job: Job,
      entry: CheckpointJob,
      fromState: State,
      fromDigest: string | null,
      decision: RunnerJobSummary['decision'],
      reasonInput: string,
    ): Promise<RunnerJobSummary> => {
      const reason = safeCode(reasonInput, 'job-failed')
      await appendEvent(job.id, fromState, 'held', fromDigest, reason)
      entry.stage = 'held'
      entry.digest = fromDigest
      entry['last-error'] = reason
      await saveEntry(job)
      return summaryFor(job, decision, 'held', fromDigest, reason)
    }

    const storedClaimsSupported = (version: ApplicationVersion): boolean => {
      const evidenceById = new Map<string, Evidence>()
      for (const item of version.record.evidence) evidenceById.set(item.id, item)
      const check = (claim: { text: string, 'evidence-ids': string[] }): boolean => {
        const citedEvidence = claim['evidence-ids'].map(id => evidenceById.get(id)).filter(Boolean) as Evidence[]
        if (citedEvidence.length !== claim['evidence-ids'].length) return false
        return isSupportedClaim(claim.text, citedEvidence)
      }
      for (const claim of version.record.kit.resume) if (!check(claim)) return false
      for (const claim of version.record.kit.letter) if (!check(claim)) return false
      for (const entry of version.record.kit.answers) {
        if (entry.answer === null) continue
        if (!check(entry.answer)) return false
      }
      return true
    }

    const prepareArtifact = async (
      job: Job,
      kitInput: unknown,
    ): Promise<{ ok: true, version: ApplicationVersion, evidence: Evidence[], kit: Kit } | { ok: false, reason: string }> => {
      const kit = normalizeKit(kitInput)
      if (!kit) return { ok: false, reason: 'incomplete-kit' }
      if (kit['job-id'] !== job.id) return { ok: false, reason: 'incomplete-kit' }
      if (kit.resume.length === 0) return { ok: false, reason: 'incomplete-kit' }
      const evidenceById = new Map<string, Evidence>()
      for (const item of profile.evidence) {
        if (isRecord(item) && typeof item.id === 'string') {
          evidenceById.set(item.id, { id: item.id, level: item.level as Evidence['level'], text: item.text })
        }
      }
      const cited = new Set<string>()
      const collectClaim = (claim: { text: string, 'evidence-ids': string[] }): boolean => {
        for (const id of claim['evidence-ids']) {
          if (!evidenceById.has(id)) return false
          cited.add(id)
        }
        return claim['evidence-ids'].length > 0
      }
      for (const claim of kit.resume) {
        if (!collectClaim(claim)) return { ok: false, reason: 'incomplete-kit' }
      }
      for (const claim of kit.letter) {
        if (!collectClaim(claim)) return { ok: false, reason: 'incomplete-kit' }
      }
      for (const entry of kit.answers) {
        if (entry.answer === null) {
          if (!isOptionalQuestion(entry.question)) return { ok: false, reason: 'incomplete-kit' }
          continue
        }
        if (!collectClaim(entry.answer)) return { ok: false, reason: 'incomplete-kit' }
      }
      for (const claim of [...kit.resume, ...kit.letter, ...kit.answers.map(entry => entry.answer).filter(answer => answer !== null) as { text: string, 'evidence-ids': string[] }[]]) {
        const citedEvidence = claim['evidence-ids'].map(id => evidenceById.get(id) as Evidence)
        if (!isSupportedClaim(claim.text, citedEvidence)) return { ok: false, reason: 'unsupported-claim' }
      }
      if (cited.size === 0) return { ok: false, reason: 'incomplete-kit' }
      const evidence = profile.evidence
        .filter(item => cited.has(item.id))
        .map(item => ({ id: item.id, level: item.level, text: item.text }))
      let pdfBytes: Buffer
      try {
        pdfBytes = await readFile(artifactPath(store.artifactsRoot, job.id, kit['pdf-sha256']))
      } catch {
        return { ok: false, reason: 'incomplete-kit' }
      }
      const record: ApplicationRecord = {
        version: 1,
        job: jobCopy(job),
        kit: {
          'job-id': kit['job-id'],
          resume: kit.resume.map(claim => ({ text: claim.text, 'evidence-ids': [...claim['evidence-ids']] })),
          letter: kit.letter.map(claim => ({ text: claim.text, 'evidence-ids': [...claim['evidence-ids']] })),
          answers: kit.answers.map(entry => ({
            question: entry.question,
            answer: entry.answer === null
              ? null
              : { text: entry.answer.text, 'evidence-ids': [...entry.answer['evidence-ids']] },
          })),
          'pdf-sha256': kit['pdf-sha256'],
        },
        evidence,
        'policy-version': policyVersion,
      }
      try {
        const written = await writeApplicationVersion(store.artifactsRoot, record, pdfBytes)
        const readBack = await readApplicationVersion(store.artifactsRoot, job.id, written.digest)
        if (readBack.digest !== written.digest) return { ok: false, reason: 'incomplete-kit' }
        return { ok: true, version: written, evidence, kit: record.kit }
      } catch (error) {
        return { ok: false, reason: codeOf(error, 'artifact-persist-failed') }
      }
    }

    const holdFromSelected = async (
      job: Job,
      entry: CheckpointJob,
      digest: string | null,
      reason: string,
      decision: RunnerJobSummary['decision'] = 'error',
    ): Promise<RunnerJobSummary> => {
      return failJob(job, entry, 'selected', digest, decision, reason)
    }

    const ensureMatch = async (
      job: Job,
      entry: CheckpointJob,
      retryFromState: State,
      retryDigest: string | null,
    ): Promise<{ ok: true, match: StoredMatch } | { ok: false, summary: RunnerJobSummary }> => {
      if (entry.match) return { ok: true, match: entry.match }
      let raw: unknown
      try {
        raw = await ports.match(profile, job, local)
      } catch (error) {
        return { ok: false, summary: await failJob(job, entry, retryFromState, retryDigest, 'error', codeOf(error, 'match-failed')) }
      }
      const match = parseMatch(raw)
      if (!match) {
        return { ok: false, summary: await failJob(job, entry, retryFromState, retryDigest, 'error', 'invalid-match') }
      }
      if (match.decision === 'skip') {
        if (retryFromState !== 'found') {
          return { ok: false, summary: await failJob(job, entry, retryFromState, retryDigest, 'hold', 'match-skip') }
        }
        await appendEvent(job.id, retryFromState, 'skipped', null, safeCode(match.reason, 'skip'))
        entry.stage = 'skipped'
        entry.digest = null
        entry.match = match
        await saveEntry(job)
        return { ok: false, summary: summaryFor(job, 'skip', 'skipped', null, safeCode(match.reason, 'skip')) }
      }
      if (match.decision === 'hold') {
        const reason = safeCode(match.reason, 'hold')
        return { ok: false, summary: await failJob(job, entry, retryFromState, retryDigest, 'hold', reason) }
      }
      return { ok: true, match }
    }

    const judgeDrafted = async (
      job: Job,
      entry: CheckpointJob,
      version: ApplicationVersion,
      evidence: Evidence[],
      kit: Kit,
      attempt: number,
      match: StoredMatch,
    ): Promise<RunnerJobSummary> => {
      const digest = version.digest
      let review: unknown
      try {
        if (typeof ports.judge !== 'function' || typeof remote !== 'function') return fail('invalid-ports')
        review = await ports.judge(job, kit, evidence, digest, remote)
      } catch (error) {
        const reason = codeOf(error, 'judge-unavailable')
        await appendEvent(job.id, 'drafted', 'held', digest, reason)
        entry.stage = 'held'
        entry.digest = digest
        entry['last-error'] = reason
        await saveEntry(job)
        return summaryFor(job, 'error', 'held', digest, reason, version)
      }
      if (isCleanPass(review, digest)) {
        await appendEvent(job.id, 'drafted', 'reviewed', digest, 'review-passed')
        entry.stage = 'reviewed'
        entry.digest = digest
        entry['last-error'] = null
        await saveEntry(job)
        return summaryFor(job, 'draft', 'reviewed', digest, 'review-passed', version)
      }
      const verdict = isRecord(review) ? review.verdict : null
      if (verdict === 'revise' && attempt < 2) {
        const feedback = reviewFeedback(review)
        entry.stage = 'selected'
        entry.digest = digest
        entry.attempt = attempt + 1
        entry.feedback = feedback
        entry.match = match
        entry['last-error'] = null
        await saveEntry(job)
        await appendEvent(job.id, 'drafted', 'selected', digest, 'revision-requested')
        entry.stage = 'selected'
        await saveEntry(job)
        return draftAttempts(job, entry, match, attempt + 1)
      }
      const reason = verdict === 'revise'
        ? 'revision-limit-exhausted'
        : verdict === 'hold'
          ? 'review-hold'
          : 'invalid-review'
      await appendEvent(job.id, 'drafted', 'held', digest, reason)
      entry.stage = 'held'
      entry.digest = digest
      entry['last-error'] = reason
      await saveEntry(job)
      return summaryFor(job, verdict === 'hold' || verdict === 'revise' ? 'hold' : 'error', 'held', digest, reason, version)
    }

    const draftAttempts = async (
      job: Job,
      entry: CheckpointJob,
      match: StoredMatch,
      startAttempt: number,
    ): Promise<RunnerJobSummary> => {
      let attempt = startAttempt
      while (attempt <= 2) {
        let draftedKit: unknown
        const feedback = [...entry.feedback]
        try {
          draftedKit = await ports.draft(profile, job, { ...match }, local, feedback)
        } catch (error) {
          return holdFromSelected(job, entry, null, codeOf(error, 'draft-failed'), 'error')
        }
        const prepared = await prepareArtifact(job, draftedKit)
        if (!prepared.ok) {
          return holdFromSelected(job, entry, null, prepared.reason, 'error')
        }
        const version = prepared.version
        const digest = version.digest
        entry.stage = 'drafted'
        entry.digest = digest
        entry.attempt = attempt
        entry.match = match
        entry['last-error'] = null
        await saveEntry(job)
        await appendEvent(job.id, 'selected', 'drafted', digest, 'drafted')
        if (mode === 'manual') {
          await appendEvent(job.id, 'drafted', 'pending-owner', digest, 'manual-review-queue')
          entry.stage = 'pending-owner'
          entry.digest = digest
          await saveEntry(job)
          return summaryFor(job, 'draft', 'pending-owner', digest, 'manual-review-queue', version)
        }
        return judgeDrafted(job, entry, version, prepared.evidence, prepared.kit, attempt, match)
      }
      return holdFromSelected(job, entry, null, 'revision-limit-exhausted', 'error')
    }

    const resumeDrafted = async (
      job: Job,
      entry: CheckpointJob,
      latest: Event,
    ): Promise<RunnerJobSummary> => {
      const digest = latest.digest
      if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) {
        return failJob(job, entry, 'drafted', digest, 'error', 'incomplete-kit')
      }
      let version: ApplicationVersion
      try {
        version = await readApplicationVersion(store.artifactsRoot, job.id, digest)
      } catch (error) {
        const reason = error instanceof ApplicationArtifactError && error.code === 'artifact-missing'
          ? 'artifact-missing'
          : 'artifact-changed'
        await appendEvent(job.id, 'drafted', 'selected', digest, reason)
        entry.stage = 'selected'
        entry.digest = null
        entry.match = null
        entry.attempt = 0
        entry.feedback = []
        entry['last-error'] = null
        await saveEntry(job)
        return summaryFor(job, 'requeued', 'selected', digest, reason)
      }
      if (version.digest !== digest) {
        await appendEvent(job.id, 'drafted', 'selected', digest, 'artifact-changed')
        entry.stage = 'selected'
        entry.digest = null
        entry.match = null
        entry.attempt = 0
        entry.feedback = []
        await saveEntry(job)
        return summaryFor(job, 'requeued', 'selected', digest, 'artifact-changed')
      }
      // Recheck stored wording on resume before queueing or judging.
      if (!storedClaimsSupported(version)) {
        await appendEvent(job.id, 'drafted', 'held', digest, 'unsupported-claim')
        entry.stage = 'held'
        entry.digest = digest
        entry['last-error'] = 'unsupported-claim'
        await saveEntry(job)
        return summaryFor(job, 'hold', 'held', digest, 'unsupported-claim', version)
      }
      // The review mode is bound into the artifact policy version. A mode
      // switch must not let a stored version skip its review path, so a
      // version drafted under another mode is requeued and redrafted.
      if (version.record['policy-version'] !== policyVersion) {
        await appendEvent(job.id, 'drafted', 'selected', digest, 'review-mode-changed')
        entry.stage = 'selected'
        entry.digest = null
        entry.match = null
        entry.attempt = 0
        entry.feedback = []
        entry['last-error'] = null
        await saveEntry(job)
        return summaryFor(job, 'requeued', 'selected', digest, 'review-mode-changed', version)
      }
      if (mode === 'manual') {
        await appendEvent(job.id, 'drafted', 'pending-owner', digest, 'manual-review-queue')
        entry.stage = 'pending-owner'
        entry.digest = digest
        await saveEntry(job)
        return summaryFor(job, 'draft', 'pending-owner', digest, 'manual-review-queue', version)
      }
      const match = entry.match
      if (!match) {
        const ensured = await ensureMatch(job, entry, 'drafted', digest)
        if (!ensured.ok) return ensured.summary
        entry.match = ensured.match
        await saveEntry(job)
        return judgeDrafted(
          job,
          entry,
          version,
          version.record.evidence,
          version.record.kit,
          entry.attempt,
          ensured.match,
        )
      }
      return judgeDrafted(job, entry, version, version.record.evidence, version.record.kit, entry.attempt, match)
    }

    const processJob = async (job: Job): Promise<RunnerJobSummary> => {
      const fingerprint = jobFingerprint(job)
      let entry = findEntry(job.id)
      if (!entry) {
        entry = blankEntry(job.id, fingerprint, profileFingerprint)
        addEntry(entry)
      }
      const previousFingerprint = entry['job-fingerprint']
      const jobChanged = previousFingerprint !== fingerprint
      if (jobChanged) {
        entry['job-fingerprint'] = fingerprint
        entry.match = null
        entry.attempt = 0
        entry.feedback = []
        entry.digest = null
        entry.stage = null
        entry['last-error'] = null
      }
      const profileChanged = !jobChanged && entry['profile-fingerprint'] !== profileFingerprint
      if (jobChanged) entry['profile-fingerprint'] = profileFingerprint
      let latest = await ports.latest(job.id)

      if (latest && latest.to === 'applied') {
        entry.stage = 'applied'
        entry.digest = latest.digest
        await saveEntry(job)
        return summaryFor(job, 'finished', 'applied', latest.digest, 'finished-version')
      }
      if (latest && latest.to === 'rejected') {
        entry.stage = 'rejected'
        entry.digest = latest.digest
        await saveEntry(job)
        return summaryFor(job, 'finished', 'rejected', latest.digest, 'finished-version')
      }

      if (latest && jobChanged) {
        if (latest.to === 'pending-owner' || latest.to === 'reviewed') {
          const changed = await changedDigestForJob(job, latest.digest)
          await appendEvent(job.id, latest.to, 'selected', changed, 'changed-version')
          entry.stage = 'selected'
          entry.digest = null
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          await saveEntry(job)
          return summaryFor(job, 'requeued', 'selected', changed, 'changed-version')
        }
        if (latest.to === 'approved') {
          const changed = await changedDigestForJob(job, latest.digest)
          await appendEvent(job.id, 'approved', 'held', changed, 'changed-version')
          entry.stage = 'held'
          entry.digest = changed
          entry['last-error'] = 'changed-version'
          await saveEntry(job)
          return summaryFor(job, 'finished', 'held', changed, 'changed-version')
        }
        if (latest.to === 'held' || latest.to === 'skipped') {
          await appendEvent(job.id, latest.to, 'found', null, 'changed-version')
          latest = { ...latest, to: 'found', digest: null, from: latest.to }
          entry.stage = 'found'
          entry.digest = null
        } else if (latest.to === 'drafted') {
          await appendEvent(job.id, 'drafted', 'selected', latest.digest, 'changed-version')
          entry.stage = 'selected'
          entry.digest = null
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          await saveEntry(job)
          return summaryFor(job, 'requeued', 'selected', latest.digest, 'changed-version')
        }
      }

      if (profileChanged) {
        if (latest && (latest.to === 'pending-owner' || latest.to === 'reviewed')) {
          const changed = invalidationDigest(job.id, latest.digest, 'profile-changed:' + profileFingerprint)
          const event = await appendEvent(job.id, latest.to, 'selected', changed, 'profile-changed')
          entry.stage = 'selected'
          entry.digest = null
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          entry['last-error'] = null
          await saveEntry(job)
          latest = event
        } else if (latest && latest.to === 'drafted') {
          const event = await appendEvent(job.id, 'drafted', 'selected', latest.digest, 'profile-changed')
          entry.stage = 'selected'
          entry.digest = null
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          entry['last-error'] = null
          await saveEntry(job)
          latest = event
        } else if (latest && (latest.to === 'selected' || latest.to === 'found')) {
          entry.stage = latest.to
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          entry['last-error'] = null
          await saveEntry(job)
        } else if (latest && (latest.to === 'held' || latest.to === 'skipped')) {
          const event = await appendEvent(job.id, latest.to, 'found', null, 'profile-changed')
          entry.stage = 'found'
          entry.digest = null
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          entry['last-error'] = null
          await saveEntry(job)
          latest = event
        } else {
          if (!latest) {
            entry.stage = null
            entry.digest = null
            entry.match = null
            entry.attempt = 0
            entry.feedback = []
            entry['last-error'] = null
          }
          await saveEntry(job)
        }
      }

      if (latest && (latest.to === 'pending-owner' || latest.to === 'reviewed' || latest.to === 'approved')) {
        const status = await artifactStatus(job.id, latest.digest)
        if (status.status === 'changed') {
          if (latest.to === 'approved') {
            const changed = status.digest ?? sha256Hex(Buffer.from('artifact-changed\u0000' + job.id, 'utf8'))
            await appendEvent(job.id, 'approved', 'held', changed, 'artifact-changed')
            entry.stage = 'held'
            entry.digest = changed
            entry['last-error'] = 'artifact-changed'
            await saveEntry(job)
            return summaryFor(job, 'finished', 'held', changed, 'artifact-changed')
          }
          const changed = status.digest ?? sha256Hex(Buffer.from('artifact-changed\u0000' + job.id, 'utf8'))
          await appendEvent(job.id, latest.to, 'selected', changed, 'artifact-changed')
          entry.stage = 'selected'
          entry.digest = null
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
          await saveEntry(job)
          return summaryFor(job, 'requeued', 'selected', changed, 'artifact-changed')
        }
        if (status.status === 'unavailable') {
          if (latest.to === 'pending-owner' || latest.to === 'reviewed') {
            const changed = invalidationDigest(job.id, latest.digest, 'artifact-missing')
            await appendEvent(job.id, latest.to, 'selected', changed, 'artifact-missing')
            entry.stage = 'selected'
            entry.digest = null
            entry.match = null
            entry.attempt = 0
            entry.feedback = []
            await saveEntry(job)
            return summaryFor(job, 'requeued', 'selected', changed, 'artifact-missing')
          }
          entry.stage = latest.to
          entry.digest = latest.digest
          entry['last-error'] = 'artifact-unavailable'
          await saveEntry(job)
          return summaryFor(job, 'error', latest.to, latest.digest, 'artifact-unavailable')
        }
        if (latest.to === 'pending-owner' || latest.to === 'reviewed') {
          // Mode and wording are rechecked on resume: versions drafted
          // under another review mode are requeued, versions with
          // unsupported wording are held. Approved versions are never
          // mutated and skip this check.
          let versionPolicy: string | null = null
          let stored: ApplicationVersion | null = null
          try {
            stored = await readApplicationVersion(store.artifactsRoot, job.id, latest.digest)
            versionPolicy = stored.record['policy-version']
          } catch {
            versionPolicy = null
            stored = null
          }
          if (versionPolicy !== policyVersion) {
            const changed = invalidationDigest(job.id, latest.digest, 'review-mode-changed:' + policyVersion)
            const event = await appendEvent(job.id, latest.to, 'selected', changed, 'review-mode-changed')
            entry.stage = 'selected'
            entry.digest = null
            entry.match = null
            entry.attempt = 0
            entry.feedback = []
            entry['last-error'] = null
            await saveEntry(job)
            latest = event
          } else if (stored !== null && !storedClaimsSupported(stored)) {
            const changed = invalidationDigest(job.id, latest.digest, 'unsupported-claim:' + job.id)
            await appendEvent(job.id, latest.to, 'held', changed, 'unsupported-claim')
            entry.stage = 'held'
            entry.digest = changed
            entry['last-error'] = 'unsupported-claim'
            await saveEntry(job)
            return summaryFor(job, 'hold', 'held', changed, 'unsupported-claim', stored)
          }
        }
        if (latest.to === 'pending-owner' || latest.to === 'reviewed' || latest.to === 'approved') {
          entry.stage = latest.to
          entry.digest = latest.digest
          await saveEntry(job)
          return summaryFor(job, 'finished', latest.to, latest.digest, 'finished-version')
        }
      }

      if (!latest) {
        const found = await appendEvent(job.id, null, 'found', null, 'found')
        latest = found
        entry.stage = 'found'
        entry.digest = null
        await saveEntry(job)
      }

      if (latest.to === 'found') {
        if (entry.stage !== 'found') {
          entry.stage = 'found'
          entry.match = null
          entry.attempt = 0
          entry.feedback = []
        }
        const ensured = await ensureMatch(job, entry, 'found', null)
        if (!ensured.ok) return ensured.summary
        const match = ensured.match
        entry.match = match
        await saveEntry(job)
        await appendEvent(job.id, 'found', 'selected', null, safeCode(match.reason, 'selected'))
        entry.stage = 'selected'
        entry.digest = null
        entry.match = match
        entry.attempt = 0
        entry.feedback = []
        await saveEntry(job)
        return draftAttempts(job, entry, match, 0)
      }

      if (latest.to === 'selected') {
        entry.stage = 'selected'
        if (latest.actor === 'owner') {
          entry.attempt = 0
          entry.match = null
          const ownerReason = latest.reason.trim().slice(0, 1000)
          entry.feedback = ownerReason.length > 0 ? [ownerReason] : []
          await saveEntry(job)
        }
        const ensured = await ensureMatch(job, entry, 'selected', latest.digest)
        if (!ensured.ok) return ensured.summary
        entry.match = ensured.match
        await saveEntry(job)
        return draftAttempts(job, entry, ensured.match, entry.attempt)
      }

      if (latest.to === 'drafted') {
        if (entry.stage === 'selected') {
          await appendEvent(job.id, 'drafted', 'selected', latest.digest, 'revision-requested')
          entry.stage = 'selected'
          entry.digest = latest.digest
          await saveEntry(job)
          const match = entry.match
          if (!match) {
            const ensured = await ensureMatch(job, entry, 'selected', latest.digest)
            if (!ensured.ok) return ensured.summary
            entry.match = ensured.match
          }
          return draftAttempts(job, entry, entry.match as StoredMatch, entry.attempt)
        }
        return resumeDrafted(job, entry, latest)
      }

      entry.stage = latest.to
      entry.digest = latest.digest
      await saveEntry(job)
      return summaryFor(job, 'finished', latest.to, latest.digest, 'finished-version')
    }

    const plan: Plan = ports.compile(profile)
    const scanned = await ports.scan(plan)
    if (!Array.isArray(scanned)) fail('invalid-scan')
    const jobs = scanned.map(parseJob)
    for (const job of jobs) addKnown(job.id)

    jobSummaries = []
    for (const job of jobs) {
      const summary = await processJob(job)
      jobSummaries.push(summary)
    }

    const noticeSummaries: RunnerNoticeSummary[] = []
    const scannedIds = new Set(jobs.map(job => job.id))
    for (const jobId of knownIds) {
      const notice = await pendingNoticeFor(jobId)
      if (!notice) continue
      if (!scannedIds.has(jobId)) {
        noticeSummaries.push({ 'job-id': jobId, digest: notice.digest, status: 'skipped', reason: 'target-disabled' })
        continue
      }
      const key = receiptKey(jobId, notice.digest)
      const receiptPath = join(receiptsRoot, key + '.json')
      let alreadyDelivered = false
      try {
        await access(receiptPath)
        alreadyDelivered = true
      } catch (error) {
        const code = isRecord(error) && typeof error.code === 'string' ? error.code : ''
        if (code !== 'ENOENT') fail('runner-io')
      }
      if (alreadyDelivered) {
        noticeSummaries.push({ 'job-id': jobId, digest: notice.digest, status: 'skipped', reason: null })
        continue
      }
      try {
        await ports.notify(jobId, notice.digest)
      } catch (error) {
        const reason = codeOf(error, 'notify-failed')
        const entry = findEntry(jobId)
        if (entry) {
          entry['notice-error'] = reason
          await saveEntry()
        }
        noticeSummaries.push({ 'job-id': jobId, digest: notice.digest, status: 'failed', reason })
        continue
      }
      const deliveredAt = now()
      const receipt = {
        version: 1,
        'job-id': jobId,
        digest: notice.digest,
        'delivered-at': deliveredAt,
      }
      const temp = join(receiptsRoot, '.' + key + '.' + randomUUID() + '.tmp')
      try {
        await writeFile(temp, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await chmod(temp, 0o600).catch(() => {})
        await rename(temp, receiptPath)
      } catch {
        await rm(temp, { force: true }).catch(() => {})
        fail('runner-io')
      }
      const entry = findEntry(jobId)
      if (entry) {
        entry['notice-error'] = null
        await saveEntry()
      }
      noticeSummaries.push({ 'job-id': jobId, digest: notice.digest, status: 'delivered', reason: null })
    }
    await saveEntry()

    return {
      plan,
      jobs: jobSummaries,
      notices: noticeSummaries,
      'checkpoint-path': checkpointPath,
      'state-root': store.root,
      'artifacts-root': store.artifactsRoot,
    }
  })
}
