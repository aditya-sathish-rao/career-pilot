import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planSchedule, planTick, runTick, ScheduleError } from './index.ts'

const INTERVAL_MS = 3600000
const NOW = Date.UTC(2026, 0, 1, 9, 0, 0)
const enabledSchedule = (over = {}) => planSchedule({ enabled: true, ...over })
const state = (over = {}) => ({ 'batch-ids': [], 'lease-active': false, 'used-or-reserved': 0, paused: false, ...over })

const parsePlist = (xml) => {
  let i = 0
  const bad = (msg) => { throw new Error(`malformed plist: ${msg} at ${i}`) }
  const ws = () => { while (i < xml.length && /\s/.test(xml[i])) i++ }
  const decodeEntities = (text) => {
    let out = ''
    for (let p = 0; p < text.length; p++) {
      if (text[p] !== '&') { out += text[p]; continue }
      const semi = text.indexOf(';', p + 1)
      if (semi < 0) bad('unterminated entity')
      const ent = text.slice(p + 1, semi)
      if (ent === 'amp') out += '&'
      else if (ent === 'lt') out += '<'
      else if (ent === 'gt') out += '>'
      else if (ent === 'quot') out += '"'
      else if (ent === 'apos') out += "'"
      else if (/^#x[0-9a-fA-F]+$/.test(ent)) out += String.fromCodePoint(parseInt(ent.slice(2), 16))
      else if (/^#[0-9]+$/.test(ent)) out += String.fromCodePoint(parseInt(ent.slice(1), 10))
      else bad(`unknown entity ${ent}`)
      p = semi
    }
    return out
  }
  const readTag = () => {
    ws()
    if (xml[i] !== '<') bad('expected tag')
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4)
      if (end < 0) bad('unterminated comment')
      i = end + 3
      return readTag()
    }
    const close = xml.indexOf('>', i)
    if (close < 0) bad('unterminated tag')
    const raw = xml.slice(i + 1, close)
    i = close + 1
    if (raw.startsWith('?')) {
      if (!/^\?xml\s+version="1\.0"\s+encoding="UTF-8"\?$/.test(raw)) bad('bad declaration')
      return { kind: 'decl', name: '' }
    }
    if (raw.startsWith('/')) {
      const name = raw.slice(1)
      if (!/^[A-Za-z][\w-]*$/.test(name)) bad('bad closing tag')
      return { kind: 'close', name }
    }
    const self = raw.endsWith('/')
    const body = self ? raw.slice(0, -1) : raw
    const m = /^([A-Za-z][\w-]*)(\s[\s\S]*)?$/.exec(body)
    if (!m) bad('bad start tag')
    return { kind: self ? 'self' : 'open', name: m[1], attrs: m[2] ?? '' }
  }
  const readText = () => {
    const start = i
    while (i < xml.length && xml[i] !== '<') i++
    return decodeEntities(xml.slice(start, i))
  }
  const expectClose = (name) => {
    const tag = readTag()
    if (tag.kind !== 'close' || tag.name !== name) bad(`expected </${name}>`)
  }
  const parseElement = () => {
    const tag = readTag()
    if (tag.kind === 'self') {
      if (tag.name === 'true') return true
      if (tag.name === 'false') return false
      bad(`unexpected self-closing <${tag.name}/>`)
    }
    if (tag.kind !== 'open') bad(`expected opening tag, got ${tag.kind}`)
    if (tag.name === 'dict') {
      const out = {}
      while (true) {
        ws()
        if (xml.startsWith('</', i)) { expectClose('dict'); return out }
        const keyTag = readTag()
        if (keyTag.kind !== 'open' || keyTag.name !== 'key') bad('expected <key>')
        const key = readText()
        expectClose('key')
        if (Object.hasOwn(out, key)) bad(`duplicate key ${key}`)
        out[key] = parseElement()
      }
    }
    if (tag.name === 'array') {
      const out = []
      while (true) {
        ws()
        if (xml.startsWith('</', i)) { expectClose('array'); return out }
        out.push(parseElement())
      }
    }
    if (tag.name === 'string') {
      const text = readText()
      expectClose('string')
      return text
    }
    if (tag.name === 'integer') {
      const text = readText()
      expectClose('integer')
      if (!/^-?[0-9]+$/.test(text)) bad(`bad integer ${text}`)
      return Number(text)
    }
    bad(`unknown element <${tag.name}>`)
  }
  ws()
  const decl = readTag()
  if (decl.kind !== 'decl') bad('missing declaration')
  const root = readTag()
  if (root.kind !== 'open' || root.name !== 'plist') bad('missing plist root')
  const value = parseElement()
  expectClose('plist')
  ws()
  if (i !== xml.length) bad('trailing content')
  return value
}

test('C1 default is disabled with no trigger and single-writer policy', () => {
  const plan = planSchedule()
  assert.equal(plan.enabled, false)
  assert.equal(plan.launchd.Disabled, true)
  assert.equal(plan.launchd.RunAtLoad, false)
  assert.equal(plan.launchd.KeepAlive, false)
  assert.equal('StartInterval' in plan.launchd, false)
  const plist = parsePlist(plan.plist)
  assert.equal(plist.Label, 'local.career-pilot.schedule')
  assert.deepEqual(plist.ProgramArguments, ['/usr/bin/true'])
  assert.equal('WorkingDirectory' in plist, false)
  assert.equal(plist.RunAtLoad, false)
  assert.equal(plist.KeepAlive, false)
  assert.equal(plist.Disabled, true)
  assert.equal('StartInterval' in plist, false)
  assert.equal(plan.policy['single-writer'], true)
  assert.equal(plan.policy['lock-kind'], 'exclusive-run-lock')
  assert.equal(plan.policy['on-overlap'], 'skip-tick')
  assert.equal(plan.policy['on-missed-ticks'], 'coalesce-to-current-slot-no-backfill')
  assert.equal(plan.policy['reconcile-before-capacity'], true)
  assert.equal(plan.policy['daily-limit'], 15)
})

test('C1 enabled schedule emits trigger and is not disabled', () => {
  const plan = enabledSchedule()
  assert.equal(plan.enabled, true)
  assert.equal(plan.launchd.Disabled, false)
  assert.equal(plan.launchd.StartInterval, 3600)
  const plist = parsePlist(plan.plist)
  assert.equal(plist.Label, 'local.career-pilot.schedule')
  assert.deepEqual(plist.ProgramArguments, ['/usr/bin/true'])
  assert.equal(plist.RunAtLoad, false)
  assert.equal(plist.KeepAlive, false)
  assert.equal(plist.Disabled, false)
  assert.equal(plist.StartInterval, 3600)
})

test('C2 overlapping tick with active lease creates no batch', () => {
  const d = planTick(enabledSchedule(), { 'now-ms': NOW }, state({ 'lease-active': true }))
  assert.equal(d.action, 'skip-overlap')
  assert.equal(d['batch-id'], null)
})

test('C2 replay of same slot is duplicate and creates no second batch', () => {
  const s = enabledSchedule()
  const first = planTick(s, { 'now-ms': NOW }, state())
  assert.equal(first.action, 'run')
  assert.equal(first['batch-id'], `batch-${NOW}`)
  const replay = planTick(s, { 'now-ms': NOW + 60_000 }, state({ 'batch-ids': [first['batch-id']] }))
  assert.equal(replay.action, 'skip-duplicate')
  assert.equal(replay['batch-id'], `batch-${NOW}`)
  assert.equal(replay['slot-ms'], NOW)
  assert.equal(replay['creates-batch'], false)
})

test('C3 stale missed tick does not backfill; current tick after gap creates exactly one batch', () => {
  const s = enabledSchedule()
  const staleSlot = NOW - 5 * INTERVAL_MS
  const stale = planTick(s, { 'now-ms': NOW, 'scheduled-slot-ms': staleSlot }, state())
  assert.equal(stale.action, 'skip-missed')
  assert.equal(stale['batch-id'], null)
  assert.equal(stale['missed-slots-coalesced'], 5)
  const current = planTick(s, { 'now-ms': NOW }, state())
  assert.equal(current.action, 'run')
  assert.equal(current['creates-batch'], true)
  const replayCurrent = planTick(s, { 'now-ms': NOW, 'scheduled-slot-ms': NOW }, state({ 'batch-ids': [current['batch-id']] }))
  assert.equal(replayCurrent.action, 'skip-duplicate')
})

test('C3 missed ticks replayed in order still yield at most one batch for the current slot', () => {
  const s = enabledSchedule()
  const claimed = []
  for (let back = 5; back >= 0; back--) {
    const d = planTick(s, { 'now-ms': NOW, 'scheduled-slot-ms': NOW - back * INTERVAL_MS }, state({ 'batch-ids': [...claimed] }))
    if (d['creates-batch']) claimed.push(d['batch-id'])
  }
  assert.equal(claimed.length, 1)
})

test('pause and disabled stop new work and create no batch', () => {
  const paused = planTick(enabledSchedule(), { 'now-ms': NOW }, state({ paused: true }))
  assert.equal(paused.action, 'skip-paused')
  assert.equal(paused['batch-id'], null)
  const disabled = planTick(planSchedule(), { 'now-ms': NOW }, state())
  assert.equal(disabled.action, 'skip-disabled')
  assert.equal(disabled['batch-id'], null)
})

test('capacity is capped at 15 and at configured limit, zero capacity creates no batch', () => {
  const capped = planTick(enabledSchedule({ 'daily-limit': 99 }), { 'now-ms': NOW }, state({ 'used-or-reserved': 14 }))
  assert.equal(capped.capacity, 1)
  assert.equal(capped.action, 'run')
  const full = planTick(enabledSchedule(), { 'now-ms': NOW }, state({ 'used-or-reserved': 15 }))
  assert.equal(full.action, 'skip-no-capacity')
  assert.equal(full.capacity, 0)
  assert.equal(full['batch-id'], null)
  const over = planTick(enabledSchedule(), { 'now-ms': NOW }, state({ 'used-or-reserved': 99 }))
  assert.equal(over.capacity, 0)
  assert.equal(over.action, 'skip-no-capacity')
})

test('C4 deterministic output and XML escaping', () => {
  const wd = '/tmp/a&b<c>"d\'e'
  const args = ['/bin/echo', '<a>&"\'']
  const a = enabledSchedule({ 'working-directory': wd, 'program-arguments': args })
  const b = enabledSchedule({ 'working-directory': wd, 'program-arguments': args })
  assert.deepEqual(a, b)
  assert.equal(a.plist, b.plist)
  const plist = parsePlist(a.plist)
  assert.equal(plist.WorkingDirectory, wd)
  assert.deepEqual(plist.ProgramArguments, args)
})

test('invalid schedule inputs throw ScheduleError', () => {
  for (const bad of [
    { 'start-interval-seconds': 0 },
    { 'start-interval-seconds': -5 },
    { 'start-interval-seconds': 1.5 },
    { 'daily-limit': -1 },
    { 'daily-limit': 1.5 },
    { label: 'bad label!' },
    { label: '' },
    { 'program-arguments': ['relative/node'] },
    { 'program-arguments': [] },
    { 'program-arguments': ['/bin/echo', 'has\u0000nul'] },
    { 'working-directory': 'relative/path' },
    { 'unknown-key': 1 },
    { enabled: 'yes' },
  ]) {
    assert.throws(() => planSchedule(bad), (e) => e instanceof ScheduleError, JSON.stringify(bad))
  }
})

test('invalid tick inputs throw ScheduleError', () => {
  const s = enabledSchedule()
  assert.throws(() => planTick(s, { 'now-ms': -1 }, state()), ScheduleError)
  assert.throws(() => planTick(s, { 'now-ms': 1.5 }, state()), ScheduleError)
  assert.throws(() => planTick(s, {}, state()), ScheduleError)
  assert.throws(() => planTick(s, { 'now-ms': NOW }, state({ 'used-or-reserved': -1 })), ScheduleError)
  assert.throws(() => planTick(null, { 'now-ms': NOW }, state()), ScheduleError)
})

const makeStore = () => {
  const claimed = []
  return { claimed, async listBatchIds() { return [...claimed] }, async claimBatch(id) { if (claimed.includes(id)) return false; claimed.push(id); return true } }
}
const makeLock = () => {
  let chain = Promise.resolve()
  let calls = 0
  return {
    get calls() { return calls },
    runExclusive(fn) { calls++; const run = chain.then(fn, fn); chain = run.then(() => {}, () => {}); return run },
  }
}

test('runTick reconciles before capacity, claims once, and replay/overlap never duplicate', async () => {
  const order = []
  const store = makeStore()
  const origClaim = store.claimBatch
  store.claimBatch = async (id) => { order.push('claim'); return origClaim(id) }
  const lock = makeLock()
  const reconcile = async () => { order.push('reconcile'); return { 'used-or-reserved': 14 } }
  const s = enabledSchedule()
  const [a, b] = await Promise.all([
    runTick(s, { 'now-ms': NOW, store, lock, reconcile, state: state() }),
    runTick(s, { 'now-ms': NOW, store, lock, reconcile, state: state() }),
  ])
  const runs = [a, b].filter((d) => d.action === 'run')
  assert.equal(runs.length, 1)
  assert.equal(runs[0]['batch-id'], `batch-${NOW}`)
  assert.equal(store.claimed.length, 1)
  assert.equal(order[0], 'reconcile')
  const replay = await runTick(s, { 'now-ms': NOW + 60_000, store, lock, reconcile, state: state() })
  assert.equal(replay.action, 'skip-duplicate')
  assert.equal(replay['batch-id'], `batch-${NOW}`)
  assert.equal(replay['creates-batch'], false)
  assert.equal(store.claimed.length, 1)
})

test('runTick paused/disabled writes nothing and preserves claimed history', async () => {
  const store = makeStore()
  await store.claimBatch('batch-old')
  const lock = makeLock()
  const reconcile = async () => ({ 'used-or-reserved': 0 })
  const d = await runTick(enabledSchedule(), { 'now-ms': NOW, store, lock, reconcile, state: state({ paused: true }) })
  assert.equal(d.action, 'skip-paused')
  assert.deepEqual(store.claimed, ['batch-old'])
  const d2 = await runTick(planSchedule(), { 'now-ms': NOW, store, lock, reconcile, state: state() })
  assert.equal(d2.action, 'skip-disabled')
  assert.deepEqual(store.claimed, ['batch-old'])
})

test('runTick reconciled outstanding at limit blocks batch creation', async () => {
  const store = makeStore()
  const lock = makeLock()
  const reconcile = async () => ({ 'used-or-reserved': 15 })
  const d = await runTick(enabledSchedule(), { 'now-ms': NOW, store, lock, reconcile, state: state({ 'used-or-reserved': 0 }) })
  assert.equal(d.action, 'skip-no-capacity')
  assert.equal(store.claimed.length, 0)
})

test('runTick short-circuits skips and malformed inputs before lock or reconcile', async () => {
  const store = makeStore()
  await store.claimBatch('batch-old')
  let reconcileCalls = 0
  const reconcile = async () => { reconcileCalls++; return { 'used-or-reserved': 0 } }
  const s = enabledSchedule()
  const cases = [
    [planSchedule(), state(), 'skip-disabled'],
    [s, state({ paused: true }), 'skip-paused'],
    [s, state({ 'lease-active': true }), 'skip-overlap'],
  ]
  for (const [sched, st, action] of cases) {
    const lock = makeLock()
    const d = await runTick(sched, { 'now-ms': NOW, store, lock, reconcile, state: st })
    assert.equal(d.action, action)
    assert.equal(lock.calls, 0)
  }
  const missedLock = makeLock()
  const missed = await runTick(s, { 'now-ms': NOW, 'scheduled-slot-ms': NOW - INTERVAL_MS, store, lock: missedLock, reconcile, state: state() })
  assert.equal(missed.action, 'skip-missed')
  assert.equal(missedLock.calls, 0)
  const badLock = makeLock()
  await assert.rejects(runTick(s, { 'now-ms': -1, store, lock: badLock, reconcile, state: state() }), ScheduleError)
  await assert.rejects(runTick(s, { 'now-ms': 1.5, store, lock: badLock, reconcile, state: state() }), ScheduleError)
  await assert.rejects(runTick(s, { 'now-ms': NOW, store, lock: badLock, reconcile, state: state({ 'used-or-reserved': -1 }) }), ScheduleError)
  await assert.rejects(runTick(null, { 'now-ms': NOW, store, lock: badLock, reconcile, state: state() }), ScheduleError)
  assert.equal(badLock.calls, 0)
  assert.equal(reconcileCalls, 0)
  assert.deepEqual(store.claimed, ['batch-old'])
})
