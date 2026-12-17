import test from 'node:test'
import assert from 'node:assert/strict'
import {createNotifier, notifyOwner, NotificationError} from './index.ts'

const TOPIC = 'career-pilot-owner-topic'
const SECRET_JOB = 'SECRETJOB-9182-private'
const SECRET_EVENT = 'SECREEVENT-7711-private'
const SECRET_DIGEST = 'SECRETDIGEST9182'

const fakeClock = (start = 1000000) => {
  let now = start
  return {now: () => now, advance: ms => { now += ms }, get value() { return now }}
}
const recorder = behavior => {
  const calls = []
  const transport = async packet => { calls.push(packet); return behavior(packet, calls.length) }
  return {calls, transport}
}
const SENTINELS = [SECRET_JOB, SECRET_EVENT, SECRET_DIGEST, 'Jane Private', 'jobs.example.invalid', 'http', '@example']
const assertOpaque = packet => {
  const payload = JSON.stringify(packet)
  for (const s of SENTINELS) assert.ok(!payload.includes(s), 'packet leaked: ' + payload)
  assert.deepEqual(Object.keys(packet).sort(), ['attempt', 'body', 'event-hash', 'kind', 'title', 'topic'])
  assert.match(packet['event-hash'], /^[0-9a-f]{64}$/)
  assert.equal(packet.topic, TOPIC)
  assert.equal(packet.title, 'Career Pilot update')
  assert.equal(packet.body, 'Open Career Pilot to review.')
}
const validEvent = (o = {}) => ({'event-id': SECRET_EVENT, kind: 'review-ready', 'job-id': SECRET_JOB, digest: SECRET_DIGEST, ...o})

test('notifyOwner sends one opaque notice and keeps no pending entry', async () => {
  const clock = fakeClock()
  const {calls, transport} = recorder(() => ({ok: true}))
  const notifier = createNotifier({transport, topic: TOPIC, clock})
  const result = await notifier.notifyOwner(validEvent())
  assert.equal(calls.length, 1)
  assertOpaque(calls[0])
  assert.equal(calls[0].kind, 'review-ready')
  assert.equal(calls[0].attempt, 1)
  assert.equal(result.status, 'sent')
  assert.equal(result.attempts, 1)
  assert.equal(result['event-hash'], calls[0]['event-hash'])
  assert.deepEqual(notifier.pending(), [])
})

test('denial keeps notice pending and retries with bounded deterministic backoff', async () => {
  const clock = fakeClock()
  const t0 = clock.value
  const {calls, transport} = recorder((packet, n) => n < 3 ? {ok: false, error: 'denied'} : {ok: true})
  const notifier = createNotifier({transport, topic: TOPIC, clock, baseDelayMs: 1000, maxDelayMs: 30000})
  const first = await notifier.notifyOwner(validEvent())
  assert.equal(first.status, 'pending')
  assert.equal(first.attempts, 1)
  assert.deepEqual(notifier.pending(), [{'event-hash': first['event-hash'], kind: 'review-ready', attempts: 1, 'next-attempt-at': t0 + 1000}])
  await notifier.flush()
  assert.equal(calls.length, 1, 'flush before due time must not retry')
  clock.advance(1000)
  await notifier.flush()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].attempt, 2)
  assert.deepEqual(notifier.pending(), [{'event-hash': first['event-hash'], kind: 'review-ready', attempts: 2, 'next-attempt-at': t0 + 1000 + 2000}])
  clock.advance(2000)
  const flushed = await notifier.flush()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].attempt, 3)
  assert.deepEqual(flushed, {sent: 1, pending: 0, exhausted: 0})
  assert.deepEqual(notifier.pending(), [])
  calls.forEach(assertOpaque)
})

test('timeout and thrown transport errors keep the notice pending', async () => {
  const clock = fakeClock()
  let mode = 'throw'
  const {calls, transport} = recorder(async () => {
    if (mode === 'throw') throw new Error('SECRETJOB-9182-private https://jobs.example.invalid/apply Jane Private')
    if (mode === 'hang') return new Promise(() => {})
    return {ok: true}
  })
  const notifier = createNotifier({transport, topic: TOPIC, clock, timeoutMs: 5, baseDelayMs: 100})
  const first = await notifier.notifyOwner(validEvent())
  assert.equal(first.status, 'pending')
  assert.equal(notifier.pending().length, 1)
  mode = 'hang'
  clock.advance(100)
  await notifier.flush()
  assert.equal(calls.length, 2)
  assert.equal(notifier.pending().length, 1, 'timeout must keep notice pending')
  assert.equal(notifier.pending()[0].attempts, 2)
  mode = 'ok'
  clock.advance(200)
  await notifier.flush()
  assert.equal(calls.length, 3)
  assert.deepEqual(notifier.pending(), [])
  calls.forEach(assertOpaque)
})

test('retries are bounded: exhausted notices are not sent again', async () => {
  const clock = fakeClock()
  const {calls, transport} = recorder(() => ({ok: false, error: 'denied'}))
  const notifier = createNotifier({transport, topic: TOPIC, clock, maxAttempts: 2, baseDelayMs: 100})
  const first = await notifier.notifyOwner(validEvent())
  assert.equal(first.status, 'pending')
  clock.advance(100)
  const flushed = await notifier.flush()
  assert.deepEqual(flushed, {sent: 0, pending: 0, exhausted: 1})
  assert.deepEqual(notifier.pending(), [])
  clock.advance(100000)
  await notifier.flush()
  assert.equal(calls.length, 2, 'exhausted notice must never be retried')
  const replay = await notifier.notifyOwner(validEvent())
  assert.equal(replay.status, 'exhausted')
  assert.equal(calls.length, 2)
})

test('replay of the same stable event does not duplicate a notice', async () => {
  const clock = fakeClock()
  const {calls, transport} = recorder(() => ({ok: false, error: 'denied'}))
  const notifier = createNotifier({transport, topic: TOPIC, clock})
  const [a, b] = await Promise.all([notifier.notifyOwner(validEvent()), notifier.notifyOwner(validEvent())])
  assert.equal(a['event-hash'], b['event-hash'])
  assert.equal(calls.length, 1, 'concurrent replay must share one attempt')
  const c = await notifier.notifyOwner(validEvent())
  assert.equal(c.status, 'pending')
  assert.equal(calls.length, 1, 'replay while pending must not duplicate')
  assert.equal(notifier.pending().length, 1)
})

test('distinct stable events produce distinct notices', async () => {
  const clock = fakeClock()
  const {calls, transport} = recorder(() => ({ok: true}))
  const notifier = createNotifier({transport, topic: TOPIC, clock})
  await notifier.notifyOwner(validEvent())
  await notifier.notifyOwner(validEvent({'event-id': 'SECREEVENT-8822-private', 'job-id': 'SECRETJOB-5555-private'}))
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0]['event-hash'], calls[1]['event-hash'])
  calls.forEach(assertOpaque)
  const payload = JSON.stringify(calls)
  assert.ok(!payload.includes('SECRETJOB-5555-private'))
})

test('top-level notifyOwner delegates to a created notifier', async () => {
  const {calls, transport} = recorder(() => ({ok: true}))
  const notifier = createNotifier({transport, topic: TOPIC, clock: fakeClock()})
  const result = await notifyOwner(notifier, validEvent())
  assert.equal(result.status, 'sent')
  assert.equal(calls.length, 1)
  await assert.rejects(notifyOwner({}, validEvent()), e => e.code === 'invalid-notifier')
  await assert.rejects(notifyOwner(null, validEvent()), e => e.code === 'invalid-notifier')
})

test('invalid events are rejected at the boundary and never queued or sent', async () => {
  const cases = [
    [{}, 'invalid-event-id'],
    [validEvent({'event-id': undefined}), 'invalid-event-id'],
    [validEvent({'event-id': ''}), 'invalid-event-id'],
    [validEvent({'event-id': 'https://jobs.example.invalid/apply'}), 'invalid-event-id'],
    [validEvent({'event-id': 'Jane Private'}), 'invalid-event-id'],
    [validEvent({'event-id': 'jane@example.invalid'}), 'invalid-event-id'],
    [validEvent({kind: 'Review Ready For Jane'}), 'invalid-kind'],
    [validEvent({kind: ''}), 'invalid-kind'],
    [validEvent({kind: 42}), 'invalid-kind'],
    [validEvent({'job-id': 'https://jobs.example.invalid/apply'}), 'invalid-job-id'],
    [validEvent({'job-id': 'Jane Private'}), 'invalid-job-id'],
    [validEvent({digest: 'has spaces in digest'}), 'invalid-digest'],
    [validEvent({digest: 123}), 'invalid-digest'],
    [validEvent({title: 'Jane Private'}), 'invalid-event'],
    [validEvent({body: 'Open https://jobs.example.invalid/apply'}), 'invalid-event'],
    [validEvent({url: 'https://jobs.example.invalid/apply'}), 'invalid-event'],
    [validEvent({company: 'Acme Private'}), 'invalid-event'],
    [validEvent({'view-link': 'https://jobs.example.invalid/apply'}), 'invalid-event'],
    [null, 'invalid-event'],
    ['review-ready', 'invalid-event'],
    [[], 'invalid-event']
  ]
  for (const [event, code] of cases) {
    const {calls, transport} = recorder(() => ({ok: true}))
    const notifier = createNotifier({transport, topic: TOPIC, clock: fakeClock()})
    await assert.rejects(notifier.notifyOwner(event), e => {
      assert.equal(e.code, code, 'event=' + JSON.stringify(event))
      assert.ok(e instanceof NotificationError)
      return true
    })
    assert.equal(calls.length, 0, 'invalid event must not reach transport: ' + JSON.stringify(event))
    assert.deepEqual(notifier.pending(), [])
  }
})

test('invalid configuration fails at create time', () => {
  const okTransport = async () => ({ok: true})
  const bad = [
    [null, 'invalid-options'],
    [{topic: TOPIC}, 'invalid-transport'],
    [{transport: 'x', topic: TOPIC}, 'invalid-transport'],
    [{transport: okTransport}, 'invalid-topic'],
    [{transport: okTransport, topic: 'short'}, 'invalid-topic'],
    [{transport: okTransport, topic: 'has spaces in topic'}, 'invalid-topic'],
    [{transport: okTransport, topic: TOPIC, clock: {}}, 'invalid-clock'],
    [{transport: okTransport, topic: TOPIC, clock: {now: () => NaN}}, 'invalid-clock'],
    [{transport: okTransport, topic: TOPIC, maxAttempts: 0}, 'invalid-options'],
    [{transport: okTransport, topic: TOPIC, maxAttempts: 2.5}, 'invalid-options'],
    [{transport: okTransport, topic: TOPIC, maxAttempts: 11}, 'invalid-options'],
    [{transport: okTransport, topic: TOPIC, baseDelayMs: -1}, 'invalid-options'],
    [{transport: okTransport, topic: TOPIC, baseDelayMs: 5000, maxDelayMs: 100}, 'invalid-options'],
    [{transport: okTransport, topic: TOPIC, timeoutMs: 0}, 'invalid-options']
  ]
  for (const [options, code] of bad) {
    assert.throws(() => createNotifier(options), e => e.code === code, JSON.stringify(options))
  }
})

test('flush on an empty queue is a no-op and pending returns copies', async () => {
  const {calls, transport} = recorder(() => ({ok: false, error: 'denied'}))
  const notifier = createNotifier({transport, topic: TOPIC, clock: fakeClock()})
  assert.deepEqual(await notifier.flush(), {sent: 0, pending: 0, exhausted: 0})
  await notifier.notifyOwner(validEvent())
  const snapshot = notifier.pending()
  snapshot[0].attempts = 999
  snapshot[0].kind = 'tampered'
  assert.equal(notifier.pending()[0].attempts, 1)
  assert.equal(notifier.pending()[0].kind, 'review-ready')
  assert.equal(calls.length, 1)
})

test('optional job-id and digest may be omitted; event-id alone dedupes', async () => {
  const {calls, transport} = recorder(() => ({ok: true}))
  const notifier = createNotifier({transport, topic: TOPIC, clock: fakeClock()})
  const a = await notifier.notifyOwner({'event-id': SECRET_EVENT, kind: 'run-held'})
  const b = await notifier.notifyOwner({'event-id': SECRET_EVENT, kind: 'run-held'})
  assert.equal(a.status, 'sent')
  assert.equal(b.status, 'sent')
  assert.equal(b.duplicate, true)
  assert.equal(calls.length, 1)
  assertOpaque(calls[0])
})
