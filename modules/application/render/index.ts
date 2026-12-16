import type { Claim, Kit } from '../../../contracts/v1.ts'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

// renderKit produces private PDF bytes and extracted text via an injected
// renderer. Overflow, extraction mismatch or missing glyphs hold: the result
// is a discriminated held value with a stable code and never a ready kit, so
// no artifact can be published from it. The renderer is always injected;
// this module never invokes real PDF tooling and performs no network I/O.
// renderKit itself writes nothing; publishKit (ready results only) stages
// the PDF on the same volume and publishes it atomically and immutably.
// Appending the decision event under lock is owned by the pipeline (W5-I).

export type RenderDraft = {
  'job-id': string
  resume: Claim[]
  letter: Claim[]
  answers: { question: string, answer: Claim | null }[]
}

export type RenderOutput = {
  pdfBytes: Uint8Array
  extractedText: string
  overflow?: boolean
  missingGlyphs?: string[]
  // accepted layout aliases, normalized to `overflow` / `missingGlyphs`
  layoutOverflow?: boolean
  overflowPages?: string[]
  layout?: { overflow?: boolean }
}

export type Renderer = (draft: RenderDraft) => Promise<RenderOutput> | RenderOutput

export type HoldCode =
  | 'layout-overflow'
  | 'extraction-mismatch'
  | 'missing-glyphs'
  | 'invalid-draft'
  | 'renderer-failure'
  | 'invalid-renderer-output'

export type RenderReady = {
  status: 'ready'
  kit: Kit
  pdfBytes: Uint8Array
  extractedText: string
}

export type RenderHeld = {
  status: 'held'
  code: HoldCode
  message: string
}

export type RenderResult = RenderReady | RenderHeld

export type RenderOptions = {
  renderer: Renderer
}

export type PublishResult = {
  path: string
  'job-id': string
  'pdf-sha256': string
}

export class RenderError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.name = 'RenderError'
    this.code = code
  }
}

function fail(code: string): never {
  throw new RenderError(code)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function held(code: HoldCode, message: string): RenderHeld {
  return { status: 'held', code, message }
}

// Collapse every whitespace run (including PDF line breaks) so extraction
// formatting differences do not count as a text mismatch.
function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function parseClaim(raw: unknown): Claim | null {
  if (!isRecord(raw)) return null
  if (typeof raw.text !== 'string' || !raw.text.trim()) return null
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw.text)) return null
  const idsRaw = raw['evidence-ids']
  if (idsRaw === undefined) return { text: raw.text, 'evidence-ids': [] }
  if (!Array.isArray(idsRaw) || idsRaw.some(id => typeof id !== 'string' || !id)) return null
  const ids: string[] = []
  for (const id of idsRaw as string[]) {
    if (!ids.includes(id)) ids.push(id)
  }
  return { text: raw.text, 'evidence-ids': ids }
}

function parseDraft(raw: unknown): RenderDraft | null {
  if (!isRecord(raw)) return null
  const jobId = typeof raw['job-id'] === 'string' && raw['job-id']
    ? raw['job-id']
    : (typeof raw.jobId === 'string' && raw.jobId ? raw.jobId : null)
  if (jobId === null) return null
  if (!Array.isArray(raw.resume) || !Array.isArray(raw.letter)) return null
  const resume: Claim[] = []
  for (const item of raw.resume) {
    const claim = parseClaim(item)
    if (claim === null) return null
    resume.push(claim)
  }
  const letter: Claim[] = []
  for (const item of raw.letter) {
    const claim = parseClaim(item)
    if (claim === null) return null
    letter.push(claim)
  }
  const answersRaw = raw.answers === undefined ? [] : raw.answers
  if (!Array.isArray(answersRaw)) return null
  const answers: { question: string, answer: Claim | null }[] = []
  for (const entry of answersRaw) {
    if (!isRecord(entry) || typeof entry.question !== 'string' || !entry.question.trim()) return null
    if (entry.answer === null || entry.answer === undefined) {
      answers.push({ question: entry.question, answer: null })
    } else {
      const claim = parseClaim(entry.answer)
      if (claim === null) return null
      answers.push({ question: entry.question, answer: claim })
    }
  }
  if (resume.length + letter.length === 0) return null
  return { 'job-id': jobId, resume, letter, answers }
}

function cloneDraft(draft: RenderDraft): RenderDraft {
  return {
    'job-id': draft['job-id'],
    resume: draft.resume.map(claim => ({ text: claim.text, 'evidence-ids': [...claim['evidence-ids']] })),
    letter: draft.letter.map(claim => ({ text: claim.text, 'evidence-ids': [...claim['evidence-ids']] })),
    answers: draft.answers.map(item => ({
      question: item.question,
      answer: item.answer === null ? null : { text: item.answer.text, 'evidence-ids': [...item.answer['evidence-ids']] }
    }))
  }
}

function expectedTexts(draft: RenderDraft): string[] {
  const texts = [...draft.resume.map(claim => claim.text), ...draft.letter.map(claim => claim.text)]
  for (const item of draft.answers) {
    if (item.answer !== null) texts.push(item.answer.text)
  }
  return texts
}

function reportsOverflow(output: Record<string, unknown>): boolean {
  if (output.overflow === true || output.layoutOverflow === true) return true
  if (Array.isArray(output.overflowPages) && output.overflowPages.length > 0) return true
  if (isRecord(output.layout) && output.layout.overflow === true) return true
  return false
}

function reportedGlyphs(output: Record<string, unknown>): string[] {
  const glyphs: string[] = []
  for (const key of ['missingGlyphs', 'missing_glyphs'] as const) {
    const value = output[key]
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item) glyphs.push(item)
      }
    }
  }
  return glyphs
}

export async function renderKit(draftInput: unknown, renderer: Renderer): Promise<RenderResult> {
  const draft = parseDraft(draftInput)
  if (draft === null) {
    return held('invalid-draft', 'Draft is missing a job id or contains an invalid claim.')
  }
  if (typeof renderer !== 'function') {
    return held('invalid-renderer-output', 'No renderer was injected.')
  }

  let output: unknown
  try {
    output = await renderer(cloneDraft(draft))
  } catch {
    return held('renderer-failure', 'The renderer failed to produce a PDF.')
  }

  if (!isRecord(output) || !(output.pdfBytes instanceof Uint8Array) || typeof output.extractedText !== 'string') {
    return held('invalid-renderer-output', 'Renderer output must carry PDF bytes and extracted text.')
  }
  const pdfBytes = new Uint8Array(output.pdfBytes)
  if (pdfBytes.byteLength === 0 || Buffer.from(pdfBytes.subarray(0, 5)).toString('latin1') !== '%PDF-') {
    return held('invalid-renderer-output', 'Renderer output is not non-empty PDF bytes.')
  }

  if (reportsOverflow(output)) {
    return held('layout-overflow', 'Rendered layout overflows the page.')
  }

  const extractedText = output.extractedText as string
  const glyphs = reportedGlyphs(output)
  if (glyphs.length > 0 || extractedText.includes('\uFFFD') || extractedText.includes('\u25A1')) {
    return held('missing-glyphs', 'Rendered PDF is missing glyphs.')
  }

  // Verify the extracted text against every linked claim: each resume,
  // letter and answer claim must survive rendering verbatim (up to
  // whitespace normalization). Anything missing or altered holds.
  const normalizedExtracted = normalizeText(extractedText)
  if (!normalizedExtracted) {
    return held('extraction-mismatch', 'Extracted text is empty.')
  }
  for (const text of expectedTexts(draft)) {
    if (!normalizedExtracted.includes(normalizeText(text))) {
      return held('extraction-mismatch', 'Extracted text does not match a draft claim.')
    }
  }

  const pdfSha256 = createHash('sha256').update(pdfBytes).digest('hex')
  const kit: Kit = {
    'job-id': draft['job-id'],
    resume: draft.resume,
    letter: draft.letter,
    answers: draft.answers,
    'pdf-sha256': pdfSha256
  }
  return { status: 'ready', kit, pdfBytes, extractedText }
}

export function create(options: RenderOptions) {
  if (!isRecord(options) || typeof options.renderer !== 'function') fail('unconfigured')
  const renderer = options.renderer
  return {
    renderKit: (draft: unknown) => renderKit(draft, renderer)
  }
}

export function artifactPath(root: string, jobId: string, pdfSha256: string): string {
  if (typeof root !== 'string' || !isAbsolute(root)) fail('invalid-artifacts-root')
  if (typeof jobId !== 'string' || !jobId) fail('invalid-job')
  if (!/^[0-9a-f]{64}$/.test(pdfSha256)) fail('invalid-pdf-sha256')
  const jobKey = createHash('sha256').update(jobId, 'utf8').digest('hex')
  return join(root, jobKey, pdfSha256 + '.pdf')
}

// Stage the PDF in a temp file in the destination directory (same volume),
// then publish with a single rename. The destination is immutable: an
// identical replay returns the existing path untouched, and bytes that do
// not match the existing artifact are refused without mutating it.
export async function publishKit(ready: RenderResult, artifactsRoot: string): Promise<PublishResult> {
  if (!isRecord(ready) || ready.status !== 'ready') fail('not-ready')
  const { kit, pdfBytes } = ready as RenderReady
  if (!isRecord(kit) || typeof kit['job-id'] !== 'string' || !kit['job-id']) fail('invalid-kit')
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.byteLength === 0) fail('invalid-kit')
  if (Buffer.from(pdfBytes.subarray(0, 5)).toString('latin1') !== '%PDF-') fail('invalid-kit')
  const pdfSha256 = createHash('sha256').update(pdfBytes).digest('hex')
  if (kit['pdf-sha256'] !== pdfSha256) fail('hash-mismatch')

  const path = artifactPath(artifactsRoot, kit['job-id'], pdfSha256)
  const directory = join(artifactsRoot, createHash('sha256').update(kit['job-id'], 'utf8').digest('hex'))
  try {
    await mkdir(artifactsRoot, { recursive: true, mode: 0o700 })
    await chmod(artifactsRoot, 0o700)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await chmod(directory, 0o700)
    try {
      const existing = await readFile(path)
      if (existing.equals(Buffer.from(pdfBytes))) {
        return { path, 'job-id': kit['job-id'], 'pdf-sha256': pdfSha256 }
      }
      fail('artifact-conflict')
    } catch (error) {
      if (error instanceof RenderError) throw error
      if ((error as { code?: string }).code !== 'ENOENT') throw error
    }
    const temp = join(directory, '.' + pdfSha256 + '.' + randomUUID() + '.tmp')
    try {
      await writeFile(temp, pdfBytes, { mode: 0o600, flag: 'wx' })
      await chmod(temp, 0o600)
      await rename(temp, path)
    } catch (error) {
      await unlink(temp).catch(() => {})
      throw error
    }
    return { path, 'job-id': kit['job-id'], 'pdf-sha256': pdfSha256 }
  } catch (error) {
    if (error instanceof RenderError) throw error
    fail((error as { code?: string }).code === 'EEXIST' ? 'artifact-conflict' : 'artifact-persist-failed')
  }
}
