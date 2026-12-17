import test from 'node:test'
import assert from 'node:assert/strict'
import {create, createMemoryPreviewSource, readReview} from './index.ts'

const DIGEST_V1 = 'a'.repeat(64)
const DIGEST_V2 = 'b'.repeat(64)

const previewV1 = () => ({
  'job-id': 'demo:1',
  version: 'v1',
  digest: DIGEST_V1,
  title: 'Senior Engineer - Example',
  sections: [
    {heading: 'Resume summary', body: 'Synthetic summary.'},
    {heading: 'Cover note', body: 'Synthetic note.'}
  ]
})

const previewV2 = () => ({
  'job-id': 'demo:1',
  version: 'v2',
  digest: DIGEST_V2,
  title: 'Senior Engineer - Example (revised)',
  sections: [
    {heading: 'Resume summary', body: 'Revised synthetic summary.'}
  ]
})

const authenticate = async token => {
  if (token === 'owner-token') return {subject: 'owner', 'expires-at': 2000}
  if (token === 'expired-token') return {subject: 'owner', 'expires-at': 500}
  if (token === 'other-token') return {subject: 'intruder', 'expires-at': 2000}
  return null
}

const make = (overrides = {}) => create({
  source: createMemoryPreviewSource([previewV1()]),
  authenticate,
  now: () => 1000,
  ownerSubject: 'owner',
  ...overrides
})

const rejectsWith = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    return true
  })
}

const request = (overrides = {}) => ({
  token: 'owner-token',
  'job-id': 'demo:1',
  version: 'v1',
  digest: DIGEST_V1,
  ...overrides
})

test('C1: authenticated owner gets the exact current version-specific preview, read-only', async () => {
  const port = make()
  const result = await port.readReview(request())
  assert.deepEqual(result, {...previewV1(), 'read-only': true})
  // Replay of the same read is idempotent and returns an equal copy.
  const replay = await port.readReview(request())
  assert.deepEqual(replay, {...previewV1(), 'read-only': true})
  assert.notEqual(replay, result)
})

test('C1/C4: returned and source objects cannot mutate the served preview', async () => {
  const fixture = previewV1()
  const port = make({source: createMemoryPreviewSource([fixture])})
  fixture.sections[0].body = 'tampered after registration'
  fixture.title = 'Tampered title'
  const first = await port.readReview(request())
  assert.equal(first.title, 'Senior Engineer - Example')
  assert.equal(first.sections[0].body, 'Synthetic summary.')
  assert.equal(Reflect.set(first.sections[0], 'body', 'tampered by caller'), false)
  const second = await port.readReview(request())
  assert.equal(second.sections[0].body, 'Synthetic summary.')
})

test('C2: stale version or digest requests are rejected with stale-review', async () => {
  const port = make({source: createMemoryPreviewSource([previewV1(), previewV2()])})
  // Latest registered version for demo:1 is v2, so v1 is stale now.
  await rejectsWith(port.readReview(request()), 'stale-review')
  await rejectsWith(port.readReview(request({version: 'v2', digest: DIGEST_V1})), 'stale-review')
  await rejectsWith(port.readReview(request({version: 'v2', digest: 'c'.repeat(64)})), 'stale-review')
  await rejectsWith(port.readReview(request({version: 'v9', digest: DIGEST_V2})), 'stale-review')
  const current = await port.readReview(request({version: 'v2', digest: DIGEST_V2}))
  assert.deepEqual(current, {...previewV2(), 'read-only': true})
})

test('C2/replay: a preview read before a new version is published becomes stale on replay', async () => {
  let latest = previewV1()
  const port = make({source: {latest: () => latest}})
  assert.deepEqual(await port.readReview(request()), {...previewV1(), 'read-only': true})
  latest = previewV2()
  await rejectsWith(port.readReview(request()), 'stale-review')
  assert.deepEqual(
    await port.readReview(request({version: 'v2', digest: DIGEST_V2})),
    {...previewV2(), 'read-only': true}
  )
})

test('C2: missing, unknown, non-owner and expired tokens are unauthorized', async () => {
  const port = make()
  for (const bad of [
    request({token: undefined}),
    request({token: ''}),
    request({token: 'wrong-token'}),
    request({token: 'other-token'}),
    request({token: 'expired-token'}),
    request({token: 42})
  ]) {
    await rejectsWith(port.readReview(bad), 'unauthorized')
  }
  const throwing = make({authenticate: async () => { throw new Error('raw auth failure token=secret') }})
  await rejectsWith(throwing.readReview(request()), 'unauthorized')
  // Unauthorized masks existence/staleness: no preview or version signal leaks.
  await rejectsWith(port.readReview(request({token: 'wrong-token', 'job-id': 'demo:missing', version: 'v1'})), 'unauthorized')
})

test('C2: malformed requests and unknown jobs reject without serving a preview', async () => {
  const port = make()
  for (const bad of [
    null,
    {},
    request({'job-id': ''}),
    request({'job-id': 'demo:1 '}),
    request({'job-id': 7}),
    request({version: ''}),
    request({version: 'v1\n'}),
    request({digest: 'not-a-digest'}),
    request({digest: DIGEST_V1.toUpperCase()}),
    request({digest: 'a'.repeat(63)})
  ]) {
    await rejectsWith(port.readReview(bad), 'invalid-request')
  }
  await rejectsWith(port.readReview(request({'job-id': 'demo:missing'})), 'not-found')
})

test('C3: every write method rejects read-only and mutates nothing', async () => {
  const port = make()
  assert.deepEqual(Object.keys(port).sort(), [
    'approve', 'readReview', 'reject', 'submit', 'update', 'write'
  ])
  for (const method of ['approve', 'reject', 'submit', 'update', 'write']) {
    await rejectsWith(port[method](request()), 'read-only')
    await rejectsWith(port[method](request({token: 'wrong-token'})), 'read-only')
    await rejectsWith(port[method](), 'read-only')
  }
  // State is untouched: the same authenticated read still serves v1 exactly.
  assert.deepEqual(await port.readReview(request()), {...previewV1(), 'read-only': true})
})

test('fail-closed configuration and the named readReview export', async () => {
  const badCreate = (options, code) => {
    assert.throws(() => create(options), error => {
      assert.equal(error.code, code)
      return true
    })
  }
  badCreate(null, 'invalid-options')
  badCreate({authenticate}, 'invalid-source')
  badCreate({source: createMemoryPreviewSource([previewV1()])}, 'invalid-authenticator')
  badCreate({source: createMemoryPreviewSource([previewV1()]), authenticate, ownerSubject: ''}, 'invalid-options')
  badCreate({source: createMemoryPreviewSource([previewV1()]), authenticate, now: 'now'}, 'invalid-options')
  badCreate({source: {latest: 'nope'}, authenticate}, 'invalid-source')
  assert.throws(() => createMemoryPreviewSource([{bogus: true}]), error => error.code === 'invalid-preview')
  await rejectsWith(readReview(request()), 'unconfigured')
})
