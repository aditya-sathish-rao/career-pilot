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

type QuoteState =
  | {kind: 'fence', len: number}
  | {kind: 'backtick', len: number}
  | {kind: 'quote', close: string}
  | null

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

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char)
}

function backtickRun(line: string, i: number): number {
  let run = 0
  while (i + run < line.length && line[i + run] === '`') {
    run++
  }
  return run
}

function isLineLeading(line: string, i: number): boolean {
  for (let k = 0; k < i; k++) {
    if (line[k] !== ' ' && line[k] !== '\t') return false
  }
  return true
}

function findBacktickClose(line: string, from: number, len: number): number | null {
  let i = from
  while (i < line.length) {
    if (line[i] !== '`') {
      i++
      continue
    }
    const run = backtickRun(line, i)
    if (run === len) return i
    i += run
  }
  return null
}

function findQuoteClose(line: string, from: number, close: string): number | null {
  for (let i = from; i < line.length; i++) {
    if (line[i] !== close) continue
    if (close === "'" || close === '’') {
      if (isWordChar(line[i - 1]) && isWordChar(line[i + 1])) continue
    }
    return i
  }
  return null
}

function isQuoteOpener(line: string, i: number, char: string): boolean {
  if (char === '"' || char === "'") {
    return !isWordChar(line[i - 1])
  }
  return true
}

function maskQuotedLine(line: string, incoming: QuoteState): {masked: string, state: QuoteState} {
  if (incoming?.kind === 'fence') {
    const close = /^[ \t]*(`{3,})[ \t]*\r?$/.exec(line)
    const masked = ' '.repeat(line.length)
    if (close && close[1].length >= incoming.len) {
      return {masked, state: null}
    }
    return {masked, state: incoming}
  }

  const chars = line.split('')
  const mask = (start: number, end: number): void => {
    for (let k = start; k < end; k++) chars[k] = ' '
  }
  let state = incoming
  let i = 0
  while (i < line.length) {
    if (state === null) {
      const char = line[i]
      if (char === '`') {
        const run = backtickRun(line, i)
        if (run >= 3 && isLineLeading(line, i)) {
          const close = findBacktickClose(line, i + run, run)
          if (close === null) {
            mask(i, line.length)
            return {masked: chars.join(''), state: {kind: 'fence', len: run}}
          }
          mask(i, close + run)
          i = close + run
          continue
        }
        if (run >= 3) {
          const close = findBacktickClose(line, i + run, run)
          if (close === null) {
            i += run
            continue
          }
          mask(i, close + run)
          i = close + run
          continue
        }
        const close = findBacktickClose(line, i + run, run)
        if (close !== null) {
          mask(i, close + run)
          i = close + run
          continue
        }
        mask(i, line.length)
        return {masked: chars.join(''), state: {kind: 'backtick', len: run}}
      }
      if (char === '"' || char === '“' || char === '‘' || char === "'") {
        if (!isQuoteOpener(line, i, char)) {
          i++
          continue
        }
        const close = char === '"' ? '"' : char === '“' ? '”' : char === '‘' ? '’' : "'"
        const found = findQuoteClose(line, i + 1, close)
        if (found !== null) {
          mask(i, found + 1)
          i = found + 1
          continue
        }
        mask(i, line.length)
        return {masked: chars.join(''), state: {kind: 'quote', close}}
      }
      i++
      continue
    }
    if (state.kind === 'quote') {
      const found = findQuoteClose(line, i, state.close)
      if (found === null) {
        mask(i, line.length)
        return {masked: chars.join(''), state}
      }
      mask(i, found + 1)
      i = found + 1
      state = null
      continue
    }
    const found = findBacktickClose(line, i, state.len)
    if (found === null) {
      mask(i, line.length)
      return {masked: chars.join(''), state}
    }
    mask(i, found + state.len)
    i = found + state.len
    state = null
  }
  return {masked: chars.join(''), state}
}

export function extractRequirements(input: unknown): ExtractResult {
  if (typeof input !== 'string') {
    return held('invalid-job-text', 'Job text must be a string.')
  }
  const text = input
  if (text.trim().length === 0) {
    return held('no-requirements-found', 'No requirements found in job text.')
  }

  const lines = text.split('\n')
  const maskedLines: string[] = []
  let quoteState: QuoteState = null
  for (const line of lines) {
    const masked = maskQuotedLine(line, quoteState)
    maskedLines.push(masked.masked)
    quoteState = masked.state
  }

  const requirements: Requirement[] = []
  let mode: boolean | null = null

  let charPos = 0
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]
    const lineStart = charPos
    charPos += line.length + 1

    const bullet = BULLET.exec(line)
    const bodyStartInLine = bullet ? bullet[0].length : 0
    const body = line.slice(bodyStartInLine)
    const trimmed = body.trim()
    if (trimmed.length === 0) continue

    const lead = body.length - body.trimStart().length
    const signalText = maskedLines[lineIndex].slice(bodyStartInLine + lead, bodyStartInLine + lead + trimmed.length)
    if (signalText.trim().length === 0) continue

    if (REQUIRED_HEADING.test(signalText)) {
      mode = true
      continue
    }
    if (PREFERRED_HEADING.test(signalText)) {
      mode = false
      continue
    }

    let clause = trimmed
    let clauseCharStart = lineStart + bodyStartInLine + lead
    let required: boolean | null = null

    const reqInline = REQUIRED_INLINE.exec(signalText)
    const prefInline = PREFERRED_INLINE.exec(signalText)
    const inlineClause = (): {text: string, charStart: number} => {
      const colon = trimmed.indexOf(':')
      const after = trimmed.slice(colon + 1)
      const text = after.trim()
      const leading = after.length - after.trimStart().length
      return {
        text,
        charStart: lineStart + bodyStartInLine + lead + colon + 1 + leading
      }
    }
    if (reqInline) {
      required = true
      mode = true
      const inline = inlineClause()
      clause = inline.text
      if (clause.length === 0) continue
      clauseCharStart = inline.charStart
    } else if (prefInline) {
      required = false
      mode = false
      const inline = inlineClause()
      clause = inline.text
      if (clause.length === 0) continue
      clauseCharStart = inline.charStart
    }

    const hasRequiredSignal = REQUIRED_SIGNAL.test(signalText)
    const hasPreferredSignal = PREFERRED_SIGNAL.test(signalText)

    const isClauseLine = bullet !== null || required !== null
    if (!isClauseLine) continue

    if (hasRequiredSignal && hasPreferredSignal) {
      return held('ambiguous-requirement', `Ambiguous requirement: ${clause}`)
    }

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
