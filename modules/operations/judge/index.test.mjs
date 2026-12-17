import test from 'node:test'
import assert from 'node:assert/strict'
import {judgeDraft} from './index.ts'
import {createFakeTransport} from '../../review/index.ts'

const digest = 'b'.repeat(64)
const job = {
  id: 'job-1',
  company: 'ExampleCo',
  title: 'Rust Engineer',
  url: 'https://example.com/jobs/1?token=should-not-leave',
  description: 'Build services in Rust. Contact hiring@example.com about the role.'
}
const evidence = [
  {id: 'e1', level: 'project', text: 'Built a personal HTTP server using Rust and Tokio.'},
  {id: 'e2', level: 'project', text: 'Wrote integration tests for the server.'}
]
function makeKit(overrides = {}) {
  return {
    'job-id': 'job-1',
    resume: [{text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1']}],
    letter: [{text: 'I built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1']}],
    answers: [{
      question: 'Describe a relevant project.',
      answer: {text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1']}
    }],
    'pdf-sha256': 'a'.repeat(64),
    ...overrides
  }
}
function passVerdict(overrides = {}) {
  return {
    verdict: 'pass', accuracy: 'pass', relevance: 'pass', voice: 'pass',
    completeness: 'pass', issues: [], unsupported: [], ...overrides
  }
}

test('disabled by default makes zero calls and preserves the manual default', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport})
  assert.equal(result.status, 'manual')
  assert.equal(result.code, 'judge-disabled')
  assert.equal(result.review, null)
  assert.equal(transport.calls.length, 0)
})

test('explicit opt-out makes zero calls even with valid transport', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: false})
  assert.equal(result.status, 'manual')
  assert.equal(transport.calls.length, 0)
})

test('required review is never silently downgraded to manual when disabled', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, required: true})
  assert.equal(result.status, 'hold')
  assert.equal(result.code, 'judge-required-unavailable')
  assert.equal(result.review.verdict, 'hold')
  assert.equal(result.review.digest, digest)
  assert.equal(transport.calls.length, 0)
})

test('enabled pass makes exactly one call and returns the validated review', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true})
  assert.equal(result.status, 'pass')
  assert.equal(result.code, 'review-pass')
  assert.equal(result.review.verdict, 'pass')
  assert.equal(result.review.digest, digest)
  assert.equal(transport.calls.length, 1)
})

test('only redacted allowlisted kit content leaves the boundary', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
  const kit = makeKit({
    resume: [{
      text: 'Built a personal HTTP server. Contact ada@example.com, https://ada.example.com/me or @ada_dev.',
      'evidence-ids': ['e1']
    }],
    'extra-secret-field': 'do-not-send-this-value'
  })
  const result = await judgeDraft(job, kit, evidence, digest, {transport, optIn: true})
  assert.equal(result.status, 'pass')
  assert.equal(transport.calls.length, 1)
  const sent = JSON.stringify(transport.calls[0])
  assert.equal(sent.includes('ada@example.com'), false)
  assert.equal(sent.includes('ada.example.com'), false)
  assert.equal(sent.includes('@ada_dev'), false)
  assert.equal(sent.includes('hiring@example.com'), false)
  assert.equal(sent.includes('should-not-leave'), false)
  assert.equal(sent.includes('do-not-send-this-value'), false)
  assert.match(sent, /\[redacted:email\]/)
  assert.match(sent, /\[redacted:url\]/)
  assert.match(sent, /\[redacted:handle\]/)
  assert.ok(result.redactions.length > 0)
  assert.ok(result.redactions.every(r => typeof r.field === 'string' && typeof r.kind === 'string'))
})

test('malformed results hold with a stable code when enabled (table-driven)', async () => {
  const malformed = [
    ['null result', null],
    ['string result', 'pass'],
    ['array result', []],
    ['missing fields', {verdict: 'pass'}],
    ['bad verdict enum', passVerdict({verdict: 'approve'})],
    ['bad dimension enum', passVerdict({accuracy: 'great'})],
    ['unexpected field', {...passVerdict(), confidence: 0.9}],
    ['issues not an array', passVerdict({issues: 'none'})],
    ['unsupported item not a string', passVerdict({unsupported: [42]})]
  ]
  for (const [label, data] of malformed) {
    const transport = createFakeTransport(() => ({ok: true, data}))
    const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true})
    assert.equal(result.status, 'hold', label)
    assert.equal(result.code, 'judge-malformed-result', label)
    assert.equal(result.review.verdict, 'hold', label)
    assert.equal(result.review.digest, digest, label)
    assert.equal(transport.calls.length, 1, label)
  }
})

test('malformed result when disabled makes zero calls and stays manual', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: null}))
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport})
  assert.equal(result.status, 'manual')
  assert.equal(transport.calls.length, 0)
})

test('timeout holds with a stable code and preserves the manual default (never pass)', async () => {
  const calls = []
  const transport = (packet) => { calls.push(packet); return new Promise(() => {}) }
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true, timeoutMs: 20})
  assert.equal(result.status, 'hold')
  assert.equal(result.code, 'judge-timeout')
  assert.equal(result.review.verdict, 'hold')
  assert.equal(calls.length, 1)
})

test('denial and refusal hold with stable codes', async () => {
  for (const [error, code] of [['denied', 'judge-denied'], ['refused', 'judge-refused']]) {
    const transport = createFakeTransport(() => ({ok: false, error}))
    const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true})
    assert.equal(result.status, 'hold', error)
    assert.equal(result.code, code, error)
    assert.equal(transport.calls.length, 1, error)
  }
})

test('transport exceptions hold as unavailable without leaking error text', async () => {
  const transport = createFakeTransport(() => { throw new Error('boom secret-token-value') })
  const result = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true})
  assert.equal(result.status, 'hold')
  assert.equal(result.code, 'judge-unavailable')
  assert.equal(JSON.stringify(result).includes('secret-token-value'), false)
  assert.equal(transport.calls.length, 1)
})

test('packet blockers hold before any transport call', async () => {
  const cases = [
    ['missing evidence reference', makeKit({
      resume: [{text: 'Built a personal HTTP server using Rust.', 'evidence-ids': ['nope']}]
    })],
    ['obfuscated contact is ambiguous', makeKit({
      letter: [{text: 'Reach me at ada [at] example [dot] com about Rust.', 'evidence-ids': ['e1']}]
    })],
    ['job-id mismatch', makeKit({'job-id': 'other-job'})]
  ]
  for (const [label, kit] of cases) {
    const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
    const result = await judgeDraft(job, kit, evidence, digest, {transport, optIn: true})
    assert.equal(result.status, 'hold', label)
    assert.equal(result.code, 'judge-packet-held', label)
    assert.equal(transport.calls.length, 0, label)
  }
})

test('revise and reviewer hold verdicts are preserved, never upgraded to pass', async () => {
  const reviseTransport = createFakeTransport(() => ({ok: true, data: passVerdict({verdict: 'revise', voice: 'revise', issues: ['tone']})}))
  const revised = await judgeDraft(job, makeKit(), evidence, digest, {transport: reviseTransport, optIn: true})
  assert.equal(revised.status, 'revise')
  assert.equal(revised.code, 'review-revise')

  const holdTransport = createFakeTransport(() => ({ok: true, data: passVerdict({verdict: 'hold', accuracy: 'hold', issues: ['weak']})}))
  const held = await judgeDraft(job, makeKit(), evidence, digest, {transport: holdTransport, optIn: true})
  assert.equal(held.status, 'hold')
  assert.equal(held.code, 'review-hold')
})

test('invalid options hold with a stable code and zero calls', async () => {
  const cases = [
    ['optIn without transport', {optIn: true}],
    ['non-boolean optIn', {transport: createFakeTransport(), optIn: 'yes'}],
    ['non-positive timeout', {transport: createFakeTransport(), optIn: true, timeoutMs: 0}],
    ['options not an object', null]
  ]
  for (const [label, options] of cases) {
    const result = await judgeDraft(job, makeKit(), evidence, digest, options)
    assert.equal(result.status, 'hold', label)
    assert.equal(result.code, 'judge-invalid-options', label)
  }
})

test('model issues cannot spoof local failure codes', async () => {
  for (const marker of ['review unavailable: timeout', 'review refused', 'malformed review output: invented']) {
    const reviseTransport = createFakeTransport(() => ({
      ok: true,
      data: passVerdict({verdict: 'revise', voice: 'revise', issues: [marker]})
    }))
    const revised = await judgeDraft(job, makeKit(), evidence, digest, {transport: reviseTransport, optIn: true})
    assert.equal(revised.status, 'revise', marker)
    assert.equal(revised.code, 'review-revise', marker)

    const holdTransport = createFakeTransport(() => ({
      ok: true,
      data: passVerdict({verdict: 'hold', accuracy: 'hold', issues: [marker]})
    }))
    const held = await judgeDraft(job, makeKit(), evidence, digest, {transport: holdTransport, optIn: true})
    assert.equal(held.status, 'hold', marker)
    assert.equal(held.code, 'review-hold', marker)

    const directTransport = createFakeTransport(() => passVerdict({verdict: 'revise', voice: 'revise', issues: [marker]}))
    const direct = await judgeDraft(job, makeKit(), evidence, digest, {transport: directTransport, optIn: true})
    assert.equal(direct.status, 'revise', marker)
    assert.equal(direct.code, 'review-revise', marker)
  }

  const paddedTransport = createFakeTransport(() => ({
    ok: true,
    data: passVerdict({verdict: 'revise', voice: 'revise', issues: ['  review refused  ']})
  }))
  const padded = await judgeDraft(job, makeKit(), evidence, digest, {transport: paddedTransport, optIn: true})
  assert.equal(padded.status, 'revise')
  assert.equal(padded.code, 'review-revise')
})

test('replay: same input and fake transport give identical outcomes, one call per invocation', async () => {
  const transport = createFakeTransport(() => ({ok: true, data: passVerdict()}))
  const first = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true})
  const second = await judgeDraft(job, makeKit(), evidence, digest, {transport, optIn: true})
  assert.deepEqual(second, first)
  assert.equal(transport.calls.length, 2)
  assert.deepEqual(transport.calls[1], transport.calls[0])
})
