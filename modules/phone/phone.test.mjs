import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {create, createFileStore, notify} from './index.ts'

const DIGEST = 'a'.repeat(64)
const config = {
  destination: 'https://ntfy.private.invalid',
  topic: 'career-pilot-owner-topic',
  dashboardUrl: 'https://reviews.private.invalid'
}

test('sends one generic ready notification with an opaque view link', async () => {
  const sent = []
  const {notify} = create({
    transport: async packet => {
      sent.push(packet)
      return {ok: true, receipt: 'fake-receipt'}
    },
    resolveReviewLink: async ({jobId, digest}) => {
      assert.equal(jobId, 'demo:1')
      assert.equal(digest, DIGEST)
      return 'opaque-review-ref-0123456789'
    },
    config
  })

  await notify('demo:1', DIGEST)

  assert.deepEqual(sent, [{
    destination: 'https://ntfy.private.invalid/',
    topic: 'career-pilot-owner-topic',
    message: {
      title: 'Application review ready',
      body: 'Open the private dashboard to review.',
      'view-link': 'https://reviews.private.invalid/review/opaque-review-ref-0123456789'
    }
  }])
  const payload = JSON.stringify(sent)
  assert.ok(!payload.includes('demo:1'))
  assert.ok(!payload.includes(DIGEST))
  assert.ok(!/resume|approve|reject|apply|token/i.test(payload))
})

const rejectsWith = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    return true
  })
}

const reference = 'opaque-review-ref-0123456789'
const resolveReviewLink = async () => reference

const make = (overrides = {}) => {
  const sent = []
  let transportCalls = 0
  const port = create({
    transport: async packet => {
      transportCalls += 1
      sent.push(packet)
      return {ok: true, receipt: 'fake-receipt'}
    },
    resolveReviewLink,
    config,
    ...overrides
  })
  return {port, notify: port.notify, sent, calls: () => transportCalls}
}

test('acknowledges per job-id and digest so duplicate calls do not send again', async () => {
  const {notify, calls} = make()
  await notify('demo:1', DIGEST)
  await notify('demo:1', DIGEST)
  assert.equal(calls(), 1)
  await notify('demo:2', DIGEST)
  assert.equal(calls(), 2)
  await notify('demo:1', 'b'.repeat(64))
  assert.equal(calls(), 3)
})

test('a concurrent duplicate call shares the one in-flight delivery', async () => {
  let release
  let calls = 0
  const {notify} = create({
    transport: () => {
      calls += 1
      return new Promise(resolve => { release = () => resolve({ok: true}) })
    },
    resolveReviewLink,
    config
  })
  const first = notify('demo:1', DIGEST)
  const second = notify('demo:1', DIGEST)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  release()
  await Promise.all([first, second])
  await notify('demo:1', DIGEST)
  assert.equal(calls, 1)
})

test('retains a failed delivery for retry and discards raw transport errors', async () => {
  let calls = 0
  const {notify} = create({
    transport: async () => {
      calls += 1
      if (calls === 1) return {ok: false, error: 'unavailable'}
      if (calls === 2) throw new Error('raw provider failure token=secret')
      return {ok: true}
    },
    resolveReviewLink,
    config
  })
  await rejectsWith(notify('demo:1', DIGEST), 'unavailable')
  await rejectsWith(notify('demo:1', DIGEST), 'unavailable')
  await notify('demo:1', DIGEST)
  await notify('demo:1', DIGEST)
  assert.equal(calls, 3)
})

test('times out a hung transport and keeps the notice pending for retry', async () => {
  let calls = 0
  const {notify} = create({
    transport: () => {
      calls += 1
      if (calls === 1) return new Promise(() => {})
      return Promise.resolve({ok: true})
    },
    resolveReviewLink,
    config,
    timeoutMs: 20
  })
  await rejectsWith(notify('demo:1', DIGEST), 'timeout')
  await notify('demo:1', DIGEST)
  await notify('demo:1', DIGEST)
  assert.equal(calls, 2)
})

test('rejects invalid configured destination, dashboard host, topic and resolver output', async () => {
  const bad = (overrides, code) => {
    assert.throws(() => create({transport: async () => ({ok: true}), resolveReviewLink, config, ...overrides}), error => {
      assert.equal(error.code, code)
      return true
    })
  }
  bad({config: {...config, destination: 'http://ntfy.private.invalid'}}, 'invalid-destination')
  bad({config: {...config, destination: 'https://user:pass@ntfy.private.invalid'}}, 'invalid-destination')
  bad({config: {...config, dashboardUrl: 'http://reviews.private.invalid'}}, 'invalid-host')
  bad({config: {...config, dashboardUrl: 'https://user:pass@reviews.private.invalid'}}, 'invalid-host')
  bad({config: {...config, topic: 'public topic'}}, 'invalid-topic')
  bad({transport: null}, 'invalid-transport')

  for (const badReference of ['short', DIGEST, 'demo:1-opaque-review-reference']) {
    const {notify, calls} = make({resolveReviewLink: async () => badReference})
    await rejectsWith(notify('demo:1', DIGEST), 'invalid-link')
    assert.equal(calls(), 0)
  }
  const {notify, calls} = make({resolveReviewLink: async () => { throw new Error('raw resolver token=secret') }})
  await rejectsWith(notify('demo:1', DIGEST), 'link-unavailable')
  assert.equal(calls(), 0)
})

test('a crash between delivery and acknowledgement may repeat a notification but never an application action', async () => {
  const acked = new Set()
  let failMark = true
  const store = {
    has: key => acked.has(key),
    mark: key => {
      if (failMark) {
        failMark = false
        throw new Error('simulated crash')
      }
      acked.add(key)
    }
  }
  const {port, notify, sent, calls} = make({store})
  assert.deepEqual(Object.keys(port), ['notify'])

  await rejectsWith(notify('demo:1', DIGEST), 'ack-failed')
  assert.equal(calls(), 1)
  await notify('demo:1', DIGEST)
  assert.equal(calls(), 2)
  await notify('demo:1', DIGEST)
  assert.equal(calls(), 2)
  assert.deepEqual(sent[0], sent[1])
  const payload = JSON.stringify(sent[0])
  assert.ok(!/approve|reject|apply|submit|decision/i.test(payload))
})

test('named notify export exists and fails closed when unconfigured', async () => {
  assert.equal(typeof notify, 'function')
  await rejectsWith(notify('demo:1', DIGEST), 'unconfigured')
  await rejectsWith(notify('demo:1', DIGEST), 'unconfigured')
})

test('file store persists acknowledgement across instances and retains failed delivery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phone-ack-'))
  try {
    let calls = 0
    const transport = async () => {
      calls += 1
      if (calls === 1) return {ok: false, error: 'unavailable'}
      return {ok: true}
    }
    const first = create({transport, resolveReviewLink, config, store: createFileStore({root})})
    await rejectsWith(first.notify('demo:1', DIGEST), 'unavailable')
    assert.equal(calls, 1)
    await first.notify('demo:1', DIGEST)
    assert.equal(calls, 2)

    const restarted = create({transport, resolveReviewLink, config, store: createFileStore({root})})
    await restarted.notify('demo:1', DIGEST)
    assert.equal(calls, 2)

    await rejectsWith(createFileStore({root}).has('../escape'), 'invalid-key')
  } finally {
    await rm(root, {recursive: true, force: true})
  }
})
