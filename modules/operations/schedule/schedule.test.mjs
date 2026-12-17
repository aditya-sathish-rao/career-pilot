import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planSchedule, planTick, runTick, ScheduleError } from './index.ts'

const INTERVAL_MS = 3600000
const NOW = Date.UTC(2026, 0, 1, 9, 0, 0)
const enabledSchedule = (over = {}) => planSchedule({ enabled: true, ...over })
const state = (over = {}) => ({ 'batch-ids': [], 'lease-active': false, 'used-or-reserved': 0, paused: false, ...over })

test('C1 default is disabled with no trigger and single-writer policy', () => {
  const plan = planSchedule()
  assert.equal(plan.enabled, false)
  assert.equal(plan.launchd.Disabled, true)
  assert.equal(plan.launchd.RunAtLoad, false)
  assert.equal(plan.launchd.KeepAlive, false)
  assert.equal('StartInterval' in plan.launchd, false)
  assert.ok(plan.plist.includes('<key>Disabled</key>'))
  assert.ok(plan.plist.includes('<true/>'))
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
  assert.ok(plan.plist.includes('<key>StartInterval</key>'))
  assert.ok(plan.plist.includes('<integer>3600</integer>'))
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
  assert.ok(first['batch-id'])
  const replay = planTick(s, { 'now-ms': NOW }, state({ 'batch-ids': [first['batch-id']] }))
  assert.equal(replay.action, 'skip-duplicate')
  assert.equal(replay['batch-id'], first['batch-id'])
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
  const a = enabledSchedule({ 'working-directory': '/tmp/a&b<c>' })
  const b = enabledSchedule({ 'working-directory': '/tmp/a&b<c>' })
  assert.deepEqual(a, b)
  assert.equal(a.plist, b.plist)
  assert.ok(a.plist.includes('/tmp/a&amp;b&lt;c&gt;'))
  assert.equal(a.plist.includes('/tmp/a&b<c>'), false)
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
  return { runExclusive(fn) { const run = chain.then(fn, fn); chain = run.then(() => {}, () => {}); return run } }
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
  assert.equal(store.claimed.length, 1)
  assert.equal(order[0], 'reconcile')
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
