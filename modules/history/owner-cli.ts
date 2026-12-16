import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { create, HistoryError } from './index.ts'
import type { HistoryClock } from './index.ts'
import type { Event } from '../../contracts/v1.ts'

const COMMANDS = new Set(['approve', 'reject', 'request-changes', 'confirm-applied', 'reopen'])
const FLAGS = new Set(['--root', '--job-id', '--artifacts-root', '--reason-file', '--lock-timeout-ms', '--digest'])
const FRESH_COMMANDS = new Set(['approve', 'confirm-applied'])
const DIGEST_COMMANDS = new Set(['approve'])

type ParsedCommand = {
  command: string
  root: string
  jobId: string
  artifactsRoot?: string
  reasonFile?: string
  digest?: string
  lockTimeoutMs?: number
}

export type OwnerCliIo = {
  isTTY: boolean
  ask: (prompt: string) => Promise<string>
  write: (text: string) => void
}

type OwnerCliDeps = {
  clock?: HistoryClock
}

const parseArgs = (argv: string[]): ParsedCommand => {
  if (!Array.isArray(argv) || argv.length === 0) throw new HistoryError('invalid-command')
  const command = argv[0]
  if (typeof command !== 'string' || !COMMANDS.has(command)) throw new HistoryError('invalid-command')
  const flags = new Map<string, string>()
  for (let index = 1; index < argv.length; index += 2) {
    const flag = argv[index]
    if (typeof flag !== 'string' || !FLAGS.has(flag) || flags.has(flag)) {
      throw new HistoryError('invalid-command')
    }
    if (index + 1 >= argv.length) throw new HistoryError('invalid-command')
    const value = argv[index + 1]
    if (typeof value !== 'string' || value.length === 0) throw new HistoryError('invalid-command')
    flags.set(flag, value)
  }
  const root = flags.get('--root')
  const jobId = flags.get('--job-id')
  if (root === undefined || jobId === undefined) throw new HistoryError('invalid-command')
  const artifactsRoot = flags.get('--artifacts-root')
  if (FRESH_COMMANDS.has(command) && artifactsRoot === undefined) throw new HistoryError('invalid-command')
  // Approval binds to the exact version the owner reviewed; the owner
  // states its digest explicitly on this trusted boundary.
  const digest = flags.get('--digest')
  if (command === 'approve' && digest === undefined) throw new HistoryError('invalid-command')
  if (command !== 'approve' && digest !== undefined) throw new HistoryError('invalid-command')
  let lockTimeoutMs: number | undefined
  const lockRaw = flags.get('--lock-timeout-ms')
  if (lockRaw !== undefined) {
    if (!/^\d+$/.test(lockRaw)) throw new HistoryError('invalid-command')
    lockTimeoutMs = Number(lockRaw)
    if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs <= 0) throw new HistoryError('invalid-command')
  }
  return {
    command,
    root,
    jobId,
    artifactsRoot,
    reasonFile: flags.get('--reason-file'),
    digest,
    lockTimeoutMs,
  }
}

const readReason = async (path: string | undefined): Promise<string> => {
  if (path === undefined) return ''
  try {
    const text = await readFile(path, 'utf8')
    if (text.length > 2000 || text.includes('\u0000')) throw new HistoryError('invalid-event')
    return text
  } catch (error) {
    if (error instanceof HistoryError) throw error
    throw new HistoryError('reason-file-unreadable')
  }
}

export async function runOwnerCli(argv: string[], io: OwnerCliIo, deps: OwnerCliDeps = {}): Promise<Event> {
  const parsed = parseArgs(argv)
  if (!io || typeof io !== 'object' || io.isTTY !== true || typeof io.ask !== 'function' || typeof io.write !== 'function') {
    throw new HistoryError('owner-session-required')
  }
  const reason = await readReason(parsed.reasonFile)
  const history = create({
    root: parsed.root,
    artifactsRoot: parsed.artifactsRoot,
    clock: deps.clock,
    lockTimeoutMs: parsed.lockTimeoutMs,
  })
  // Show the job and its current immutable version before asking, so the
  // owner sees exactly what the decision applies to. The owner captures
  // that digest and the decision lock compares it against history.
  const current = await history.latest(parsed.jobId)
  io.write('job: ' + parsed.jobId + '\n')
  io.write('state: ' + (current === null ? 'none' : current.to) + '\n')
  io.write('version: ' + (current === null || current.digest === null ? 'none' : current.digest) + '\n')
  let answer: unknown
  try {
    answer = await io.ask('Confirm ' + parsed.command + ' (type yes): ')
  } catch {
    throw new HistoryError('owner-confirmation-required')
  }
  if (typeof answer !== 'string' || answer.trim() !== 'yes') {
    throw new HistoryError('owner-confirmation-required')
  }
  let event: Event
  if (parsed.command === 'approve') {
    event = await history.owner.approve(parsed.jobId, { reason, digest: parsed.digest as string })
  } else if (parsed.command === 'reject') {
    event = await history.owner.reject(parsed.jobId, { reason })
  } else if (parsed.command === 'request-changes') {
    event = await history.owner.requestChanges(parsed.jobId, { reason })
  } else if (parsed.command === 'confirm-applied') {
    event = await history.owner.confirmApplied(parsed.jobId, { reason })
  } else {
    event = await history.owner.reopen(parsed.jobId, { reason })
  }
  io.write('committed ' + event.to + '\n')
  return event
}

const isMain = typeof process.argv[1] === 'string' && pathToFileURL(process.argv[1]).href === import.meta.url

if (isMain) {
  let reader: ReturnType<typeof createInterface> | null = null
  const io: OwnerCliIo = {
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ask: async prompt => {
      if (reader === null) reader = createInterface({ input: process.stdin, output: process.stdout })
      return reader.question(prompt)
    },
    write: text => {
      process.stdout.write(text)
    },
  }
  runOwnerCli(process.argv.slice(2), io).then(() => {
    if (reader !== null) reader.close()
    process.exitCode = 0
  }, error => {
    if (reader !== null) reader.close()
    const code = error && typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : 'owner-cli-failed'
    process.stderr.write(code + '\n')
    process.exitCode = 1
  })
}
