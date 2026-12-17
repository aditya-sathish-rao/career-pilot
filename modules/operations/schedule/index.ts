// W7-S: disabled-by-default launchd configuration and a single-writer
// run policy. Pure planning (planSchedule / planTick) never installs,
// loads, or writes anything; runTick claims a batch only inside the
// injected exclusive lock, after reconciling outstanding attempts.
// Principles applied: make-operations-idempotent (a tick derives its
// batch from the current slot and store state, replay converges to no
// write) and separate-before-serializing-shared-state (the batch claim
// is a real single-writer invariant, so it is serialized structurally
// by the lock, not by instruction), boundary-discipline (validation at
// entry points, pure logic inside).
//
// This module never runs launchctl, never writes host config, and
// never touches the network. The emitted plist is data for the owner
// to review; installing it is a separate, supervised step.

export type LaunchdConfig = {
  Label: string
  ProgramArguments: string[]
  WorkingDirectory?: string
  RunAtLoad: false
  KeepAlive: false
  Disabled: boolean
  StartInterval?: number
}

export type RunPolicy = {
  'single-writer': true
  'lock-kind': 'exclusive-run-lock'
  'on-overlap': 'skip-tick'
  'on-missed-ticks': 'coalesce-to-current-slot-no-backfill'
  'reconcile-before-capacity': true
  'daily-limit': number
}

export type SchedulePlan = {
  label: string
  enabled: boolean
  'start-interval-seconds': number
  'program-arguments': string[]
  'working-directory': string | null
  'daily-limit': number
  launchd: LaunchdConfig
  policy: RunPolicy
  plist: string
}

export type TickState = {
  'batch-ids': string[]
  'lease-active': boolean
  'used-or-reserved': number
  paused: boolean
}

export type TickInput = {
  'now-ms': number
  'scheduled-slot-ms'?: number
}

export type TickDecision = {
  action:
    | 'run'
    | 'skip-disabled'
    | 'skip-paused'
    | 'skip-overlap'
    | 'skip-duplicate'
    | 'skip-missed'
    | 'skip-no-capacity'
  'batch-id': string | null
  'creates-batch': boolean
  'slot-ms': number
  capacity: number
  'missed-slots-coalesced': number
}

export type BatchStore = {
  listBatchIds: () => Promise<string[]>
  claimBatch: (batchId: string) => Promise<boolean>
}

export type WriterLock = {
  runExclusive: <T>(fn: () => Promise<T>) => Promise<T>
}

export type ReconcileResult = { 'used-or-reserved': number }

export type RunTickDeps = {
  store: BatchStore
  lock: WriterLock
  reconcile: () => Promise<ReconcileResult>
  state: TickState
}

export class ScheduleError extends Error {
  code = ''
  constructor(code: string) {
    super(code)
    this.name = 'ScheduleError'
    this.code = code
  }
}

const DEFAULT_LABEL = 'local.career-pilot.schedule'
const DEFAULT_INTERVAL_SECONDS = 3600
const HARD_DAILY_LIMIT = 15
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const ALLOWED_KEYS = new Set(['label', 'enabled', 'start-interval-seconds', 'program-arguments', 'working-directory', 'daily-limit'])

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isNonNegSafeInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

const fail = (code: string): never => { throw new ScheduleError(code) }

type ParsedOptions = {
  label: string
  enabled: boolean
  'start-interval-seconds': number
  'program-arguments': string[]
  'working-directory': string | null
  'daily-limit': number
}

const parseOptions = (input: unknown): ParsedOptions => {
  if (input === undefined) input = {}
  if (!isRecord(input)) fail('invalid-input')
  for (const key of Object.keys(input)) if (!ALLOWED_KEYS.has(key)) fail('invalid-input')
  const label = input['label'] === undefined ? DEFAULT_LABEL : input['label']
  if (typeof label !== 'string' || !LABEL_RE.test(label)) fail('invalid-label')
  const enabled = input['enabled'] === undefined ? false : input['enabled']
  if (typeof enabled !== 'boolean') fail('invalid-input')
  const interval = input['start-interval-seconds'] === undefined ? DEFAULT_INTERVAL_SECONDS : input['start-interval-seconds']
  if (typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval <= 0) fail('invalid-start-interval-seconds')
  let programArguments: string[] = ['/usr/bin/true']
  if (input['program-arguments'] !== undefined) {
    const raw = input['program-arguments']
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 64) fail('invalid-program-arguments')
    for (const arg of raw) {
      if (typeof arg !== 'string' || arg.length === 0 || arg.length > 4096 || CONTROL_RE.test(arg)) fail('invalid-program-arguments')
    }
    if (!raw[0].startsWith('/')) fail('invalid-program-arguments')
    programArguments = [...raw]
  }
  let workingDirectory: string | null = null
  if (input['working-directory'] !== undefined) {
    const wd = input['working-directory']
    if (typeof wd !== 'string' || !wd.startsWith('/') || CONTROL_RE.test(wd) || wd.length > 4096) fail('invalid-working-directory')
    workingDirectory = wd
  }
  const dailyRaw = input['daily-limit'] === undefined ? HARD_DAILY_LIMIT : input['daily-limit']
  if (typeof dailyRaw !== 'number' || !Number.isSafeInteger(dailyRaw) || dailyRaw < 0) fail('invalid-daily-limit')
  const dailyLimit = Math.min(dailyRaw, HARD_DAILY_LIMIT)
  return { label, enabled, 'start-interval-seconds': interval, 'program-arguments': programArguments, 'working-directory': workingDirectory, 'daily-limit': dailyLimit }
}

const renderPlist = (launchd: LaunchdConfig): string => {
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<plist version="1.0">', '<dict>']
  lines.push(`  <key>Label</key><string>${escapeXml(launchd.Label)}</string>`)
  lines.push('  <key>ProgramArguments</key>', '  <array>')
  for (const arg of launchd.ProgramArguments) lines.push(`    <string>${escapeXml(arg)}</string>`)
  lines.push('  </array>')
  if (launchd.WorkingDirectory !== undefined) lines.push(`  <key>WorkingDirectory</key><string>${escapeXml(launchd.WorkingDirectory)}</string>`)
  lines.push('  <key>RunAtLoad</key><false/>')
  lines.push('  <key>KeepAlive</key><false/>')
  lines.push(`  <key>Disabled</key>${launchd.Disabled ? '<true/>' : '<false/>'}`)
  if (launchd.StartInterval !== undefined) lines.push(`  <key>StartInterval</key><integer>${launchd.StartInterval}</integer>`)
  lines.push('</dict>', '</plist>', '')
  return lines.join('\n')
}

export const planSchedule = (input?: unknown): SchedulePlan => {
  const opts = parseOptions(input)
  const launchd: LaunchdConfig = {
    Label: opts.label,
    ProgramArguments: [...opts['program-arguments']],
    ...(opts['working-directory'] !== null ? { WorkingDirectory: opts['working-directory'] } : {}),
    RunAtLoad: false,
    KeepAlive: false,
    Disabled: !opts.enabled,
    ...(opts.enabled ? { StartInterval: opts['start-interval-seconds'] } : {}),
  }
  const policy: RunPolicy = {
    'single-writer': true,
    'lock-kind': 'exclusive-run-lock',
    'on-overlap': 'skip-tick',
    'on-missed-ticks': 'coalesce-to-current-slot-no-backfill',
    'reconcile-before-capacity': true,
    'daily-limit': opts['daily-limit'],
  }
  const plan: SchedulePlan = {
    label: opts.label,
    enabled: opts.enabled,
    'start-interval-seconds': opts['start-interval-seconds'],
    'program-arguments': [...opts['program-arguments']],
    'working-directory': opts['working-directory'],
    'daily-limit': opts['daily-limit'],
    launchd,
    policy,
    plist: renderPlist(launchd),
  }
  return Object.freeze(plan)
}

const parseSchedule = (value: unknown): SchedulePlan => {
  if (!isRecord(value)) fail('invalid-input')
  // Re-validate a plan-shaped record at the boundary; never trust it blindly.
  const parsed = parseOptions({
    label: value['label'],
    enabled: value['enabled'],
    'start-interval-seconds': value['start-interval-seconds'],
    'program-arguments': value['program-arguments'],
    ...(value['working-directory'] === null || value['working-directory'] === undefined ? {} : { 'working-directory': value['working-directory'] }),
    'daily-limit': value['daily-limit'],
  })
  if (value['label'] === undefined || value['enabled'] === undefined) fail('invalid-input')
  return planSchedule({ ...parsed, ...(parsed['working-directory'] === null ? { 'working-directory': undefined } : {}) })
}

const parseTick = (value: unknown): TickInput => {
  if (!isRecord(value)) fail('invalid-input')
  if (!isNonNegSafeInt(value['now-ms'])) fail('invalid-now-ms')
  const out: TickInput = { 'now-ms': value['now-ms'] }
  if (value['scheduled-slot-ms'] !== undefined) {
    if (!isNonNegSafeInt(value['scheduled-slot-ms'])) fail('invalid-scheduled-slot-ms')
    out['scheduled-slot-ms'] = value['scheduled-slot-ms']
  }
  return out
}

const parseState = (value: unknown): TickState => {
  if (!isRecord(value)) fail('invalid-state')
  const batchIds = value['batch-ids']
  if (!Array.isArray(batchIds) || batchIds.some((b) => typeof b !== 'string' || b === '' || CONTROL_RE.test(b))) fail('invalid-state')
  if (typeof value['lease-active'] !== 'boolean') fail('invalid-state')
  if (!isNonNegSafeInt(value['used-or-reserved'])) fail('invalid-state')
  if (value['paused'] !== undefined && typeof value['paused'] !== 'boolean') fail('invalid-state')
  return { 'batch-ids': [...batchIds], 'lease-active': value['lease-active'], 'used-or-reserved': value['used-or-reserved'], paused: value['paused'] === true }
}

export const planTick = (schedule: unknown, tick: unknown, stateInput: unknown): TickDecision => {
  const plan = parseSchedule(schedule)
  const t = parseTick(tick)
  const st = parseState(stateInput)
  const intervalMs = plan['start-interval-seconds'] * 1000
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) fail('invalid-start-interval-seconds')
  const slotMs = Math.floor(t['now-ms'] / intervalMs) * intervalMs
  const capacity = Math.max(0, Math.min(plan['daily-limit'], HARD_DAILY_LIMIT) - st['used-or-reserved'])
  const batchId = `batch-${slotMs}`
  const base = { 'batch-id': null as string | null, 'creates-batch': false, 'slot-ms': slotMs, capacity, 'missed-slots-coalesced': 0 }
  if (!plan.enabled) return { ...base, action: 'skip-disabled' }
  if (st.paused) return { ...base, action: 'skip-paused' }
  if (t['scheduled-slot-ms'] !== undefined) {
    const scheduledSlot = Math.floor(t['scheduled-slot-ms'] / intervalMs) * intervalMs
    if (scheduledSlot < slotMs) {
      return { ...base, action: 'skip-missed', 'missed-slots-coalesced': Math.floor((slotMs - scheduledSlot) / intervalMs) }
    }
    if (scheduledSlot > slotMs) return { ...base, action: 'skip-missed', 'missed-slots-coalesced': 0 }
  }
  if (st['lease-active']) return { ...base, action: 'skip-overlap' }
  if (st['batch-ids'].includes(batchId)) return { ...base, action: 'skip-duplicate', 'batch-id': batchId }
  if (capacity === 0) return { ...base, action: 'skip-no-capacity' }
  return { ...base, action: 'run', 'batch-id': batchId, 'creates-batch': true }
}

export const runTick = async (
  schedule: unknown,
  deps: { 'now-ms': number; 'scheduled-slot-ms'?: number; store: BatchStore; lock: WriterLock; reconcile: () => Promise<ReconcileResult>; state: TickState },
): Promise<TickDecision> => {
  if (!isRecord(deps)) fail('invalid-input')
  const { store, lock, reconcile } = deps
  if (!store || typeof store.listBatchIds !== 'function' || typeof store.claimBatch !== 'function') fail('invalid-input')
  if (!lock || typeof lock.runExclusive !== 'function') fail('invalid-input')
  if (typeof reconcile !== 'function') fail('invalid-input')
  const plan = parseSchedule(schedule)
  const tickInput: Record<string, unknown> = { 'now-ms': deps['now-ms'] }
  if (deps['scheduled-slot-ms'] !== undefined) tickInput['scheduled-slot-ms'] = deps['scheduled-slot-ms']
  const tick = parseTick(tickInput)
  const st = parseState(deps.state)
  const precheck = planTick(plan, tick, st)
  if (
    precheck.action === 'skip-disabled' ||
    precheck.action === 'skip-paused' ||
    precheck.action === 'skip-missed' ||
    precheck.action === 'skip-overlap'
  ) return precheck
  return lock.runExclusive(async () => {
    const reconciled = await reconcile()
    if (!isRecord(reconciled) || !isNonNegSafeInt(reconciled['used-or-reserved'])) fail('invalid-reconcile-result')
    const claimed = await store.listBatchIds()
    if (!Array.isArray(claimed)) fail('invalid-input')
    const decision = planTick(plan, tick, { ...st, 'batch-ids': [...st['batch-ids'], ...claimed], 'used-or-reserved': reconciled['used-or-reserved'] })
    if (decision.action !== 'run' || decision['batch-id'] === null) return decision
    const claimedNow = await store.claimBatch(decision['batch-id'])
    if (!claimedNow) return { ...decision, action: 'skip-duplicate', 'creates-batch': false }
    return decision
  })
}
