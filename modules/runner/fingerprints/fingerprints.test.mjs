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

const throwsFingerprintError = (fn, name) => {
  assert.throws(fn, error => {
    assert.ok(error instanceof FingerprintError, name)
    assert.equal(error.code, 'invalid-fingerprint-inputs', name)
    return true
  }, name)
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

  // Editing a fact this job does not consume: the selection is unchanged.
  const editedUnrelated = profile.map(fact =>
    fact.id === 'fact-python' ? { ...fact, text: 'Studied Python for a month.' } : fact)
  const consumedAfter = editedUnrelated.filter(fact => fact.id !== 'fact-python')
  assert.equal(approvalInvalidated(original, fingerprintInputs({ ...baseInputs(), facts: consumedAfter })), false)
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
    ['sparse facts array', () => fingerprintInputs({ facts: [{ id: 'a' }, , { id: 'b' }], settings: {}, opening: { id: 'x' } })],
    ['array with own non-index property', () => fingerprintInputs({ ...baseInputs(), settings: { tags: Object.assign([1], { foo: 2 }) } })],
    ['array with non-enumerable property', () => fingerprintInputs({ ...baseInputs(), settings: { tags: Object.defineProperty([1], 'hidden', { value: 2, enumerable: false }) } })],
    ['array with symbol property', () => fingerprintInputs({ ...baseInputs(), settings: { tags: Object.assign([1], { [Symbol('x')]: 2 }) } })],
    ['array with non-enumerable index', () => {
      const tags = [1]
      Object.defineProperty(tags, '0', { value: 1, enumerable: false })
      return fingerprintInputs({ ...baseInputs(), settings: { tags } })
    }],
    ['array with accessor index', () => {
      const tags = []
      Object.defineProperty(tags, '0', { get: () => 1, enumerable: true })
      return fingerprintInputs({ ...baseInputs(), settings: { tags } })
    }],
    ['non-plain fact with Date value', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-dated', certified: new Date('2024-01-01') }] })],
    ['non-plain fact with Map value', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-mapped', tags: new Map([['a', 'b']]) }] })],
    ['non-plain fact with Set value', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-set', tags: new Set(['a']) }] })],
    ['non-plain fact with Uint8Array value', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-buffer', bytes: new Uint8Array(1) }] })],
    ['non-plain fact with boxed primitive value', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-boxed', count: new Number(1) }] })],
    ['non-plain fact with null-prototype Date value', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-dated-null', certified: Object.setPrototypeOf(new Date('2024-01-01'), null) }] })],
    ['non-plain fact with null-prototype boxed primitive', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-boxed-null', count: Object.setPrototypeOf(new Number(1), null) }] })],
    ['non-plain fact with accessor property', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-accessor', get bad() { throw new Error('secret') } }] })],
    ['non-plain fact with symbol key', () => fingerprintInputs({ ...baseInputs(), facts: [{ id: 'fact-symbol', [Symbol('x')]: 1 }] })],
    ['non-plain fact with non-enumerable key', () => {
      const fact = { id: 'fact-hidden', text: 'visible' }
      Object.defineProperty(fact, 'hidden', { value: 1, enumerable: false })
      return fingerprintInputs({ ...baseInputs(), facts: [fact] })
    }],
    ['non-plain opening with Date value', () => fingerprintInputs({ ...baseInputs(), opening: { ...baseInputs().opening, posted: new Date() } })],
    ['malformed previous fingerprint', () => approvalInvalidated('not-a-digest', digest)],
    ['malformed next fingerprint', () => approvalInvalidated(digest, 'ABC')],
    ['non-string fingerprint', () => approvalInvalidated(digest, null)],
  ]
  for (const [name, run] of cases) {
    throwsFingerprintError(run, name)
  }
})

test('fingerprint version is pinned', () => {
  assert.equal(FINGERPRINT_VERSION, 1)
})
