import assert from 'node:assert/strict'
import {test} from 'node:test'
import {summarizeDay} from './index.ts'

// Synthetic events only. Day under test: 2026-03-02 in America/New_York
// (UTC-5 on that date; DST starts 2026-03-08). 2026-03-02T04:30Z is
// 2026-03-01 23:30 local - the previous local day.
const TZ = 'America/New_York'
const DAY = '2026-03-02'

function ev(patch) {
  return {
    id: 'e-1',
    stage: 'discovered',
    at: '2026-03-02T15:00:00.000Z',
    ...patch,
  }
}

function fullFunnel() {
  return [
    ev({id: 'e1', stage: 'discovered', 'opening-id': 'op-a'}),
    ev({id: 'e2', stage: 'discovered', 'opening-id': 'op-b'}),
    ev({id: 'e3', stage: 'eligible', 'opening-id': 'op-a'}),
    ev({id: 'e4', stage: 'rejected', 'opening-id': 'op-b'}),
    ev({id: 'e5', stage: 'held', 'opening-id': 'op-c', 'hold-reason': 'missing-evidence'}),
    ev({id: 'e6', stage: 'prepared', 'opening-id': 'op-a'}),
    ev({id: 'e7', stage: 'approved', 'opening-id': 'op-a'}),
    ev({id: 'e8', stage: 'awaiting-owner', 'opening-id': 'op-a'}),
    ev({id: 'e9', stage: 'confirmed', 'opening-id': 'op-a'}),
    ev({id: 'e10', stage: 'needs-intervention', 'opening-id': 'op-d', 'hold-reason': 'form-drift'}),
  ]
}

test('C1: aggregates every funnel stage separately; approval is not confirmation or submission', () => {
  const out = summarizeDay(fullFunnel(), {day: DAY, timezone: TZ})
  assert.equal(out.day, DAY)
  assert.equal(out.timezone, TZ)
  assert.deepEqual(out.counts, {
    discovered: 2,
    eligible: 1,
    rejected: 1,
    held: 1,
    prepared: 1,
    approved: 1,
    'awaiting-owner': 1,
    confirmed: 1,
    'needs-intervention': 1,
  })
  assert.equal('submitted' in out.counts, false)
  // Approval alone must not move confirmed or any submission-like total.
  const approvedOnly = summarizeDay(
    [ev({id: 'a1', stage: 'approved', 'opening-id': 'op-a'})],
    {day: DAY, timezone: TZ},
  )
  assert.equal(approvedOnly.counts.approved, 1)
  assert.equal(approvedOnly.counts.confirmed, 0)
})

test('C1: counts distinct openings per stage, not transitions', () => {
  const out = summarizeDay([
    ev({id: 'e1', stage: 'prepared', 'opening-id': 'op-a'}),
    ev({id: 'e2', stage: 'prepared', 'opening-id': 'op-a'}),
    ev({id: 'e3', stage: 'prepared', 'opening-id': 'op-b'}),
  ], {day: DAY, timezone: TZ})
  assert.equal(out.counts.prepared, 2)
  assert.equal(out['unique-events'], 3)
})

test('C2: replaying the same events (same ids, any order, repeated) does not inflate totals', () => {
  const once = summarizeDay(fullFunnel(), {day: DAY, timezone: TZ})
  const replayed = summarizeDay(
    [...fullFunnel(), ...[...fullFunnel()].reverse(), ...fullFunnel()],
    {day: DAY, timezone: TZ},
  )
  assert.deepEqual(replayed, once)
  assert.deepEqual(replayed['hold-reasons'], {'missing-evidence': 1, 'form-drift': 1})
})

test('C2: a conflicting duplicate id resolves deterministically regardless of order', () => {
  const a = ev({id: 'dup', stage: 'approved', 'opening-id': 'op-a'})
  const b = ev({id: 'dup', stage: 'rejected', 'opening-id': 'op-a'})
  const ab = summarizeDay([a, b], {day: DAY, timezone: TZ})
  const ba = summarizeDay([b, a], {day: DAY, timezone: TZ})
  assert.deepEqual(ab, ba)
  assert.equal(ab.counts.approved + ab.counts.rejected, 1)
})

test('C3: hold reasons are counted by reason key only; personal text and URLs never leak', () => {
  const secret = 'Ada Lovelace https://example.com/jobs/secret-123 confidential note'
  const out = summarizeDay([
    ev({id: 'h1', stage: 'held', 'opening-id': 'op-secret', 'hold-reason': 'missing-evidence', url: 'https://example.com/x', company: 'SecretCo', note: secret}),
    ev({id: 'h2', stage: 'held', 'opening-id': 'op-b', 'hold-reason': secret}),
    ev({id: 'h3', stage: 'needs-intervention', 'opening-id': 'op-c'}), // no reason -> unknown
    ev({id: 'e1', stage: 'eligible', 'opening-id': 'op-a', 'hold-reason': 'missing-evidence'}),
  ], {day: DAY, timezone: TZ})
  assert.deepEqual(out['hold-reasons'], {'missing-evidence': 1, unknown: 2})
  const text = JSON.stringify(out)
  for (const banned of ['Ada Lovelace', 'example.com', 'SecretCo', 'secret-123', 'op-secret', 'confidential']) {
    assert.equal(text.includes(banned), false, `output leaked: ${banned}`)
  }
})

test('C4: local-day boundary uses the configured timezone, with injected clock', () => {
  const onMar1Local = ev({id: 'before', stage: 'discovered', 'opening-id': 'op-a', at: '2026-03-02T04:30:00.000Z'})
  const onMar2Local = ev({id: 'after', stage: 'discovered', 'opening-id': 'op-b', at: '2026-03-02T05:30:00.000Z'})
  const explicit = summarizeDay([onMar1Local, onMar2Local], {day: DAY, timezone: TZ})
  assert.equal(explicit.counts.discovered, 1)

  // No explicit day: derive the local day from the injected clock.
  const clock = () => new Date('2026-03-02T15:00:00.000Z')
  const derived = summarizeDay([onMar1Local, onMar2Local], {timezone: TZ, clock})
  assert.equal(derived.day, DAY)
  assert.equal(derived.counts.discovered, 1)

  // Same instant, UTC timezone: both events fall on 2026-03-02.
  const utc = summarizeDay([onMar1Local, onMar2Local], {timezone: 'UTC', clock})
  assert.equal(utc.counts.discovered, 2)
})

test('C4: DST spring-forward day still resolves by timezone calendar day', () => {
  // 2026-03-08 in America/New_York: clocks jump 02:00 -> 03:00.
  const out = summarizeDay([
    ev({id: 'a', stage: 'discovered', 'opening-id': 'op-a', at: '2026-03-08T06:30:00.000Z'}), // 01:30 EST Mar 8
    ev({id: 'b', stage: 'discovered', 'opening-id': 'op-b', at: '2026-03-08T07:30:00.000Z'}), // 03:30 EDT Mar 8
    ev({id: 'c', stage: 'discovered', 'opening-id': 'op-c', at: '2026-03-09T03:30:00.000Z'}), // 23:30 EDT Mar 8
    ev({id: 'd', stage: 'discovered', 'opening-id': 'op-d', at: '2026-03-09T04:30:00.000Z'}), // 00:30 EDT Mar 9
  ], {day: '2026-03-08', timezone: TZ})
  assert.equal(out.counts.discovered, 3)
})

test('boundary: malformed events are skipped and tallied, never emitted; bad config throws', () => {
  const out = summarizeDay([
    ev({id: 'ok', stage: 'discovered', 'opening-id': 'op-a'}),
    {stage: 'discovered', at: '2026-03-02T15:00:00.000Z'},          // no id
    ev({id: 'x', stage: 'teleported', 'opening-id': 'op-b'}),      // unknown stage
    ev({id: 'y', stage: 'discovered', at: 'not-a-date'}),          // bad timestamp
    null,
    'junk',
  ], {day: DAY, timezone: TZ})
  assert.equal(out.counts.discovered, 1)
  assert.equal(out['unique-events'], 1)
  assert.equal(out['invalid-events'], 5)
  assert.equal(JSON.stringify(out).includes('teleported'), false)

  assert.throws(() => summarizeDay([], {day: DAY, timezone: 'Nowhere/Special'}), RangeError)
  assert.throws(() => summarizeDay([], {day: '2026-3-2', timezone: TZ}), TypeError)
  assert.throws(() => summarizeDay([], {day: '2026-02-30', timezone: TZ}), TypeError)
  assert.throws(() => summarizeDay('not-an-array', {day: DAY, timezone: TZ}), TypeError)
  assert.throws(() => summarizeDay([], {timezone: TZ, now: 'not-a-date'}), TypeError)
})

test('deterministic: identical input yields identical output, empty day is all zeros', () => {
  const empty = summarizeDay([], {day: DAY, timezone: TZ})
  assert.deepEqual(empty.counts, {
    discovered: 0, eligible: 0, rejected: 0, held: 0, prepared: 0,
    approved: 0, 'awaiting-owner': 0, confirmed: 0, 'needs-intervention': 0,
  })
  assert.deepEqual(empty['hold-reasons'], {})
  assert.deepEqual(
    summarizeDay(fullFunnel(), {day: DAY, timezone: TZ}),
    summarizeDay(fullFunnel(), {day: DAY, timezone: TZ}),
  )
})

test('C3: prototype-adjacent hold-reason tokens stay plain counters (table-driven)', () => {
  for (const reason of ['constructor', 'to-string', 'value-of', 'has-own-property', 'prototype']) {
    const out = summarizeDay([
      ev({id: 'h1', stage: 'held', 'opening-id': 'op-a', 'hold-reason': reason}),
      ev({id: 'h2', stage: 'held', 'opening-id': 'op-b', 'hold-reason': reason}),
    ], {day: DAY, timezone: TZ})
    assert.deepEqual(out['hold-reasons'], {[reason]: 2}, reason)
    assert.equal(typeof out['hold-reasons'][reason], 'number')
  }
  assert.equal({}.polluted, undefined)
})

test('accepts event-id / job-id aliases and v1-style to/reason fields without leaking them', () => {
  const out = summarizeDay([
    {'event-id': 'v1', stage: 'held', at: '2026-03-02T15:00:00.000Z', 'job-id': 'job-9', reason: 'form-drift'},
  ], {day: DAY, timezone: TZ})
  assert.equal(out.counts.held, 1)
  assert.deepEqual(out['hold-reasons'], {'form-drift': 1})
  assert.equal(JSON.stringify(out).includes('job-9'), false)
})
