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
  const cases = [
    {raw: '<script>alert(1)</script>', escaped: '&lt;script&gt;alert(1)&lt;/script&gt;'},
    {raw: '"><img src=x onerror=alert(1)>', escaped: '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'},
    {raw: 'a|b|c', escaped: 'a&#124;b&#124;c'},
    {raw: 'line one\nline two', escaped: 'line one&#10;line two'},
    {raw: '&amp; already escaped', escaped: '&amp;amp; already escaped'},
    {raw: '`code` *star* [link](https://example.com)', escaped: '`code` *star* [link](https://example.com)'},
    {raw: "'single' \"double\" quotes", escaped: '&#39;single&#39; &quot;double&quot; quotes'}
  ]
  for (const {raw, escaped} of cases) {
    const kit = makeKit({
      'changes': [{'id': 'c', 'field': 'f', 'before': raw, 'after': raw}],
      'facts': [{'id': 'f', 'text': raw}],
      'gaps': [raw],
      'answers': [{'field': 'q', 'value': raw}]
    })
    const view = showKit(kit, current())
    const occurrences = view.html.split(escaped).length - 1
    assert.equal(occurrences, 5, `escaped form should appear once per listing field: ${raw}`)
    if (raw !== escaped) {
      assert.ok(!view.html.includes(raw), `raw payload leaked: ${raw}`)
    }
    assert.ok(!view.html.includes('<script'), `raw markup leaked: ${raw}`)
    assert.ok(!view.html.includes('<img'), `raw markup leaked: ${raw}`)
    assert.ok(!view.html.includes('<a href="https://example.com"'), 'markdown link should not become live markup')
  }
})

test('C2: unsafe PDF reference scheme renders as text, never as href', () => {
  const view = showKit(makeKit({'pdf-path': 'javascript:alert(1)'}), current())
  assert.ok(!view.html.includes('href="javascript:'), 'unsafe href must not be emitted')
  assert.ok(view.html.includes('javascript:alert(1)'), 'reference should still be visible as text')
  const schemeRelative = showKit(makeKit({'pdf-path': '//example.com/kit.pdf'}), current())
  assert.ok(!schemeRelative.html.includes('<a href='), 'scheme-relative path must not become a link')
  assert.ok(schemeRelative.html.includes('//example.com/kit.pdf'), 'reference should still be visible as text')
  for (const pdfPath of [
    '/\n/evil.com/kit.pdf',
    '/\t/evil.com/kit.pdf',
    '/\r/evil.com/kit.pdf',
    '/\\evil.com/kit.pdf'
  ]) {
    const normalized = showKit(makeKit({'pdf-path': pdfPath}), current())
    assert.ok(!normalized.html.includes('<a href='), `normalized path must not become a link: ${JSON.stringify(pdfPath)}`)
  }
})

test('C2: slash-prefixed PDF path is escaped inside the href attribute', () => {
  const view = showKit(makeKit({'pdf-path': '/kits/a"b&c.pdf'}), current())
  assert.ok(view.html.includes('<a href="/kits/a&quot;b&amp;c.pdf">'), 'attribute value must be escaped')
  assert.ok(view.html.includes('/kits/a&quot;b&amp;c.pdf'), 'visible reference must be escaped')
  assert.ok(!view.html.includes('href="/kits/a"b'), 'raw quote must not appear in attribute')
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
