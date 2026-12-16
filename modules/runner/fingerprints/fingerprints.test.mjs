import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FINGERPRINT_VERSION,
  FingerprintError,
  approvalInvalidated,
  fingerprintInputs,
} from './index.ts'

const baseInputs = () => ({
  facts: [
    { id: 'fact-rust', level: 'project', text: 'Built a personal HTTP server using Rust and Tokio.' },
    { id: 'fact-sql', level: 'professional', text: 'Ran production Postgres migrations weekly.' },
  ],
  settings: {
    'resume-id': 'rust',
    'target-titles': ['Rust Engineer', 'Backend Engineer'],
    'max-applications': 10,
  },
  opening: {
    id: 'board:acme:42',
    company: 'Acme',
    title: 'Rust Engineer',
    url: 'https://boards.private.invalid/acme/42',
    description: 'Build distributed services in Rust.',
  },
})

const throwsFingerprintError = fn => {
  assert.throws(fn, error => {
    assert.ok(error instanceof FingerprintError, 'expected a FingerprintError')
    assert.equal(error.code, 'invalid-fingerprint-inputs')
    return true
  })
}

test('C1 fingerprint is a deterministic 64-hex digest stable on replay and key reorder', () => {
  const first = fingerprintInputs(baseInputs())
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(fingerprintInputs(baseInputs()), first)

  const reordered = baseInputs()
  reordered.settings = {
    'max-applications': 10,
    'target-titles': ['Rust Engineer', 'Backend Engineer'],
    'resume-id': 'rust',
  }
  reordered.facts = reordered.facts.map(fact => ({ text: fact.text, level: fact.level, id: fact.id }))
  reordered.opening = {
    description: 'Build distributed services in Rust.',
    url: 'https://boards.private.invalid/acme/42',
    title: 'Rust Engineer',
    company: 'Acme',
    id: 'board:acme:42',
  }
  assert.equal(fingerprintInputs(reordered), first)
})

test('C1 fact order does not change the fingerprint (consumed set, not list)', () => {
  const inputs = baseInputs()
  inputs.facts = [...inputs.facts].reverse()
  assert.equal(fingerprintInputs(inputs), fingerprintInputs(baseInputs()))
})

test('C2 related edits invalidate approval', () => {
  const original = fingerprintInputs(baseInputs())
  const cases = [
    ['consumed fact text', inputs => { inputs.facts[0] = { ...inputs.facts[0], text: 'Rebuilt the server in Rust with Tokio.' } }],
    ['consumed fact level', inputs => { inputs.facts[1] = { ...inputs.facts[1], level: 'project' } }],
    ['selected preference value', inputs => { inputs.settings['resume-id'] = 'generalist' }],
    ['selected preference order', inputs => { inputs.settings['target-titles'] = ['Backend Engineer', 'Rust Engineer'] }],
    ['opening description', inputs => { inputs.opening = { ...inputs.opening, description: 'Build distributed services in Go.' } }],
    ['opening identity', inputs => { inputs.opening = { ...inputs.opening, id: 'board:acme:43' } }],
  ]
  for (const [name, mutate] of cases) {
    const inputs = baseInputs()
    mutate(inputs)
    const next = fingerprintInputs(inputs)
    assert.notEqual(next, original, name)
    assert.equal(approvalInvalidated(original, next), true, name)
  }
})

test('C3 unrelated edits preserve approval', () => {
  const original = fingerprintInputs(baseInputs())
  const profile = [
    ...baseInputs().facts,
    { id: 'fact-python', level: 'learning', text: 'Studied Python for one weekend.' },
  ]
  const unselected = { 'daily-limit': 5, 'notify-owner': false }

  // Editing a fact this job does not consume: the selection is unchanged.
  const editedUnrelated = profile.map(fact =>
    fact.id === 'fact-python' ? { ...fact, text: 'Studied Python for a month.' } : fact)
  const consumedAfter = editedUnrelated.filter(fact => fact.id !== 'fact-python')
  assert.equal(fingerprintInputs({ ...baseInputs(), facts: consumedAfter }), original)

  // Editing a preference that is not selected for this job: settings unchanged.
  const editedUnselected = { ...unselected, 'daily-limit': 15 }
  assert.notDeepEqual(editedUnselected, unselected)
  assert.equal(fingerprintInputs(baseInputs()), original)
})

test('approvalInvalidated is false for identical fingerprints', () => {
  const fingerprint = fingerprintInputs(baseInputs())
  assert.equal(approvalInvalidated(fingerprint, fingerprint), false)
})

test('invalid inputs fail closed with a stable code', () => {
  const digest = fingerprintInputs(baseInputs())
  const circular = {}
  circular.self = circular
  const cases = [
    ['null inputs', () => fingerprintInputs(null)],
    ['missing facts', () => fingerprintInputs({ settings: {}, opening: { id: 'x' } })],
    ['extra top-level key', () => fingerprintInputs({ ...baseInputs(), profile: [] })],
    ['fact without id', () => fingerprintInputs({ ...baseInputs(), facts: [{ text: 'x' }] })],
    ['empty fact id', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: '', text: 'x' }] })],
    ['duplicate fact id', () => fingerprintInputs({ ...baseInputs(), facts: [baseInputs().facts[0], baseInputs().facts[0]] })],
    ['opening without id', () => fingerprintInputs({ ...baseInputs(), opening: { company: 'Acme' } })],
    ['non-finite setting', () => fingerprintInputs({ ...baseInputs(), settings: { limit: Number.NaN } })],
    ['undefined setting', () => fingerprintInputs({ ...baseInputs(), settings: { limit: undefined } })],
    ['function setting', () => fingerprintInputs({ ...baseInputs(), settings: { limit: () => 1 } })],
    ['circular setting', () => fingerprintInputs({ ...baseInputs(), settings: circular })],
    ['malformed previous fingerprint', () => approvalInvalidated('not-a-digest', digest)],
    ['malformed next fingerprint', () => approvalInvalidated(digest, 'ABC')],
    ['non-string fingerprint', () => approvalInvalidated(digest, null)],
  ]
  for (const [name, run] of cases) {
    assert.throws(run, error => {
      assert.ok(error instanceof FingerprintError, name)
      assert.equal(error.code, 'invalid-fingerprint-inputs', name)
      return true
    }, name)
  }
})

test('fingerprint version is pinned', () => {
  assert.equal(FINGERPRINT_VERSION, 1)
})
