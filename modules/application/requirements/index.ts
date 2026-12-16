import {createHash} from 'node:crypto'

export type Requirement = {
  id: string
  'source-range': {start: number, end: number}
  text: string
  required: boolean
}

export type ExtractResult =
  | {status: 'ready', requirements: Requirement[]}
  | {status: 'held', code: string, message: string}

const REQUIRED_HEADING = /^(?:required|must[\s-]?have|mandatory|minimum)\s*:?$/i
const PREFERRED_HEADING = /^(?:preferred|nice[\s-]?to[\s-]?have|bonus|desired)\s*:?$/i
const REQUIRED_INLINE = /^(?:required|must[\s-]?have|mandatory|minimum)\s*:\s*(.+)$/i
const PREFERRED_INLINE = /^(?:preferred|nice[\s-]?to[\s-]?have|bonus|desired)\s*:\s*(.+)$/i
const REQUIRED_SIGNAL = /\b(?:must|required|requires?|mandatory|minimum|at\s+least|essential)\b/i
const PREFERRED_SIGNAL = /\b(?:preferred|nice[\s-]?to[\s-]?have|bonus|strongly\s+desired|a\s+plus)\b/i
const BULLET = /^\s*(?:[-*•]|\d+\.)\s+/

function unquoted(text: string): string {
  return text.replace(/"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|`[^`]*`/g, ' ')
}

function requirementId(text: string, start: number, end: number, clause: string): string {
  const digest = createHash('sha256').update(`${start}:${end}:${clause}`).digest('hex')
  return `req-${digest.slice(0, 16)}`
}

function byteOffset(text: string, charIndex: number): number {
  return Buffer.byteLength(text.slice(0, charIndex), 'utf8')
}

function held(code: string, message: string): ExtractResult {
  return {status: 'held', code, message}
}

function backtickRun(line: string, i: number): number {
  let run = 0
  while (i + run < line.length && line[i + run] === '`') {
    run++
  }
  return run
}

function findBacktickOpener(line: string): number | null {
  let i = 0
  while (i < line.length) {
    if (line[i] !== '`') {
      i++
      continue
    }
    const run = backtickRun(line, i)
    if (run >= 3) {
      return run
    }
    let j = i + run
    let paired = false
    while (j < line.length) {
      if (line[j] === '`') {
        const later = backtickRun(line, j)
        if (later === run) {
          paired = true
          break
        }
        j += later
      } else {
        j++
      }
    }
    if (!paired) {
      return run
    }
    i = j + run
  }
  return null
}

function hasBacktickRun(line: string, delim: number): boolean {
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      const run = backtickRun(line, i)
      if (run === delim) {
        return true
      }
      i += run
    } else {
      i++
    }
  }
  return false
}

export function extractRequirements(input: unknown): ExtractResult {
  if (typeof input !== 'string') {
    return held('invalid-job-text', 'Job text must be a string.')
  }
  const text = input
  if (text.trim().length === 0) {
    return held('no-requirements-found', 'No requirements found in job text.')
  }

  const requirements: Requirement[] = []
  let mode: boolean | null = null

  let inBacktick = false
  let backtickDelim = 0

  let charPos = 0
  for (const line of text.split('\n')) {
    const lineStart = charPos
    charPos += line.length + 1

    const bullet = BULLET.exec(line)
    const bodyStartInLine = bullet ? bullet[0].length : 0
    const body = line.slice(bodyStartInLine)
    const trimmed = body.trim()
    if (trimmed.length === 0) continue

    // Skip lines inside a backtick span or fenced code block; quoted
    // instructions must remain data and cannot affect classification.
    if (inBacktick) {
      if (hasBacktickRun(line, backtickDelim)) {
        inBacktick = false
      }
      continue
    }
    const opener = findBacktickOpener(line)
    if (opener !== null) {
      inBacktick = true
      backtickDelim = opener
      continue
    }

    // Only unquoted text may carry classification signals: quoted job text
    // stays data and can never change the required flag or extraction mode.
    const signalText = unquoted(trimmed)

    // A line whose content is entirely quoted is data, never a clause.
    if (unquoted(trimmed).trim().length === 0) continue

    if (REQUIRED_HEADING.test(signalText)) {
      mode = true
      continue
    }
    if (PREFERRED_HEADING.test(signalText)) {
      mode = false
      continue
    }

    let clause = trimmed
    let clauseCharStart = lineStart + bodyStartInLine + (body.length - body.trimStart().length)
    let required: boolean | null = null

    const reqInline = REQUIRED_INLINE.exec(signalText)
    const prefInline = PREFERRED_INLINE.exec(signalText)
    if (reqInline) {
      required = true
      mode = true
      clause = trimmed.slice(trimmed.indexOf(':') + 1).trim()
      if (clause.length === 0) continue
      clauseCharStart = lineStart + bodyStartInLine + line.slice(bodyStartInLine).indexOf(clause)
    } else if (prefInline) {
      required = false
      mode = false
      clause = trimmed.slice(trimmed.indexOf(':') + 1).trim()
      if (clause.length === 0) continue
      clauseCharStart = lineStart + bodyStartInLine + line.slice(bodyStartInLine).indexOf(clause)
    }

    const hasRequiredSignal = REQUIRED_SIGNAL.test(signalText)
    const hasPreferredSignal = PREFERRED_SIGNAL.test(signalText)
    if (hasRequiredSignal && hasPreferredSignal) {
      return held('ambiguous-requirement', `Ambiguous requirement: ${clause}`)
    }

    const isClauseLine = bullet !== null || required !== null || (hasRequiredSignal && hasPreferredSignal)
    if (!isClauseLine) continue

    if (required === null) {
      if (hasRequiredSignal) required = true
      else if (hasPreferredSignal) required = false
      else if (mode !== null) required = mode
      else {
        return held('ambiguous-requirement', `Ambiguous requirement: ${clause}`)
      }
    }

    const start = byteOffset(text, clauseCharStart)
    const end = byteOffset(text, clauseCharStart + clause.length)
    requirements.push({
      id: requirementId(text, start, end, clause),
      'source-range': {start, end},
      text: clause,
      required
    })
  }

  if (requirements.length === 0) {
    return held('no-requirements-found', 'No requirements found in job text.')
  }
  return {status: 'ready', requirements}
}
