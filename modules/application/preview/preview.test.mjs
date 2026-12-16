import test from 'node:test'
import assert from 'node:assert/strict'
import {showKit, assertApprovable} from './index.ts'

const DIGEST = 'a'.repeat(64)

function makeKit(overrides = {}) {
  return {
    'job-id': 'job-1',
    'digest': DIGEST,
    'changes': [
      {'id': 'chg-1', 'field': 'summary', 'before': 'old summary', 'after': 'new summary'}
    ],
    'facts': [
      {'id': 'fact-1', 'text': 'Built a CLI in Rust'}
    ],
    'gaps': ['missing kubernetes experience'],
    'answers': [
      {'field': 'q1', 'value': 'Yes'}
    ],
    'pdf-sha256': 'b'.repeat(64),
    'pdf-path': '/private/kits/job-1/kit.pdf',
    ...overrides
  }
}

function current(overrides = {}) {
  return {
    'reviewed-digest': DIGEST,
    'current-inputs-digest': DIGEST,
    ...overrides
  }
}

function throwsCode(fn, code) {
  return assert.throws(fn, error => {
    assert.equal(error.code, code)
    return true
  })
}

test('C1: preview shows changes, facts, gaps, answers and actual PDF reference', () => {
  const view = showKit(makeKit(), current())
  for (const text of [
    'chg-1', 'summary', 'old summary', 'new summary',
    'fact-1', 'Built a CLI in Rust',
    'missing kubernetes experience',
    'q1', 'Yes',
    'b'.repeat(64), '/private/kits/job-1/kit.pdf'
  ]) {
    assert.ok(view.html.includes(text), `html should include: ${text}`)
  }
  assert.equal(view['approve-enabled'], true)
  assert.equal(view['decision-code'], 'ready')
  assertApprovable(view)
})

test('C2: listing markup is escaped, never live markup or split columns', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '"><img src=x onerror=alert(1)>',
    'a|b|c',
    'line one\nline two',
    '&amp; already escaped',
    '`code` *star* [link](https://example.com)',
    "'single' \"double\" quotes"
  ]
  for (const payload of payloads) {
    const kit = makeKit({
      'changes': [{'id': 'c', 'field': 'f', 'before': payload, 'after': payload}],
      'facts': [{'id': 'f', 'text': payload}],
      'gaps': [payload],
      'answers': [{'field': 'q', 'value': payload}]
    })
    const view = showKit(kit, current())
    assert.ok(!view.html.includes('<script'), `raw markup leaked: ${payload}`)
    assert.ok(!view.html.includes('<img'), `raw markup leaked: ${payload}`)
    assert.ok(!view.html.includes('a|b|c'), 'pipe should not appear raw in listing output')
    assert.ok(!view.html.includes('line one\nline two'), 'raw newline should not split listing rows')
    assert.ok(!view.html.includes('<a href="https://example.com"'), 'markdown link should not become live markup')
  }
  const amp = showKit(makeKit({'gaps': ['&amp; already escaped']}), current())
  assert.ok(amp.html.includes('&amp;amp; already'), 'ampersand should be escaped, not passed through')
})

test('C2: unsafe PDF reference scheme renders as text, never as href', () => {
  const view = showKit(makeKit({'pdf-path': 'javascript:alert(1)'}), current())
  assert.ok(!view.html.includes('href="javascript:'), 'unsafe href must not be emitted')
  assert.ok(view.html.includes('javascript:alert(1)'), 'reference should still be visible as text')
})

test('C3: matching digests enable approval', () => {
  const view = showKit(makeKit(), current())
  assert.equal(view['approve-enabled'], true)
  assert.equal(view['decision-code'], 'ready')
  assertApprovable(view)
})

test('C3: stale reviewed digest disables and rejects approval', () => {
  const view = showKit(makeKit(), current({'reviewed-digest': 'c'.repeat(64)}))
  assert.equal(view['approve-enabled'], false)
  assert.equal(view['decision-code'], 'stale-digest')
  throwsCode(() => assertApprovable(view), 'stale-digest')
})

test('C3: stale current inputs digest disables and rejects approval', () => {
  const view = showKit(makeKit(), current({'current-inputs-digest': 'd'.repeat(64)}))
  assert.equal(view['approve-enabled'], false)
  assert.equal(view['decision-code'], 'stale-digest')
  throwsCode(() => assertApprovable(view), 'stale-digest')
})

test('replay: same inputs produce identical view', () => {
  const first = showKit(makeKit(), current())
  const second = showKit(makeKit(), current())
  assert.deepEqual(second, first)
})

test('invalid kits are rejected with a stable code', () => {
  throwsCode(() => showKit(makeKit({'pdf-path': ''}), current()), 'invalid-kit')
  throwsCode(() => showKit(makeKit({'pdf-sha256': 'not-hex'}), current()), 'invalid-kit')
  throwsCode(() => showKit(makeKit({'facts': [{'id': '', 'text': 'x'}]}), current()), 'invalid-kit')
  throwsCode(() => showKit(makeKit(), current({'reviewed-digest': ''})), 'invalid-kit')
  throwsCode(() => showKit(null, current()), 'invalid-kit')
})
