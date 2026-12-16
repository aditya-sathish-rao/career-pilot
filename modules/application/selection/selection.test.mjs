import assert from 'node:assert/strict'
import {test} from 'node:test'
import {selectFacts} from './index.ts'

function fact(overrides = {}) {
  const excerpt = overrides.excerpt ?? 'Senior Rust Engineer'
  const base = {
    id: 'fact-1',
    'source-digest': 'sha256:aaa',
    range: {start: 0, end: Buffer.byteLength(excerpt, 'utf8')},
    excerpt,
    category: 'professional',
    organization: 'Acme',
    dates: {start: '2020-01', end: '2024-01'},
    verification: 'owner-verified',
    ...overrides
  }
  if (!overrides.range) base.range = {start: 0, end: Buffer.byteLength(base.excerpt, 'utf8')}
  return base
}
function req(overrides = {}) {
  return {id: 'req-1', text: 'Rust in production', required: true, level: 'professional', ...overrides}
}
const profile = facts => ({facts})

// C1: only owner-verified, deterministic ranking (matched terms desc, id asc)
test('ranks only owner-verified facts with deterministic tie breaks', () => {
  const facts = [
    fact({id: 'fact-b', excerpt: 'Rust engineer'}),
    fact({id: 'fact-a', excerpt: 'Rust production engineer'}),
    fact({id: 'fact-c', excerpt: 'Rust production engineer', verification: 'proposed'})
  ]
  const first = selectFacts([req()], profile(facts))
  const second = selectFacts([req()], profile([...facts].reverse()))
  assert.equal(first.decision, 'ready')
  assert.deepEqual(first.selections, [{'requirement-id': 'req-1', 'fact-ids': ['fact-a', 'fact-b']}])
  assert.deepEqual(first.gaps, [])
  assert.deepEqual(second, first)
})

test('proposed and rejected facts never satisfy a requirement', () => {
  for (const verification of ['proposed', 'rejected', 'unverified']) {
    const result = selectFacts([req()], profile([fact({verification})]))
    assert.equal(result.decision, 'hold')
    assert.deepEqual(result.selections[0]['fact-ids'], [])
    assert.deepEqual(result.gaps, [{'requirement-id': 'req-1', code: 'mandatory-gap', required: true}])
  }
})

// C2: project work cannot satisfy professional tenure
test('project work cannot satisfy professional tenure', () => {
  const tenure = req({text: '5 years of professional experience', level: 'professional'})
  const projectOnly = selectFacts([tenure], profile([fact({category: 'project', excerpt: 'Built a Rust project'})]))
  assert.equal(projectOnly.decision, 'hold')
  assert.deepEqual(projectOnly.gaps, [{'requirement-id': 'req-1', code: 'mandatory-gap', required: true}])
  assert.deepEqual(projectOnly.selections, [{'requirement-id': 'req-1', 'fact-ids': []}])

  const professional = selectFacts([tenure], profile([fact({category: 'professional', excerpt: 'Rust engineer'})]))
  assert.equal(professional.decision, 'ready')
  assert.deepEqual(professional.selections[0]['fact-ids'], ['fact-1'])
})

test('learning and project facts cannot satisfy a professional topic requirement', () => {
  for (const category of ['learning', 'project']) {
    const result = selectFacts([req()], profile([fact({category, excerpt: 'Rust production engineer'})]))
    assert.equal(result.decision, 'hold')
  }
})

test('professional fact can satisfy a project-level requirement', () => {
  const result = selectFacts([req({level: 'project'})], profile([fact({excerpt: 'Rust production engineer'})]))
  assert.equal(result.decision, 'ready')
})

test('professional fact satisfies a project-level term-free requirement', () => {
  const tenure = req({text: '2 years of professional experience', level: 'project'})
  const result = selectFacts([tenure], profile([fact({category: 'professional', excerpt: 'Rust engineer'})]))
  assert.equal(result.decision, 'ready')
  assert.deepEqual(result.selections, [{'requirement-id': 'req-1', 'fact-ids': ['fact-1']}])
})

test('possessive apostrophes do not create a stray required term', () => {
  const requirement = req({text: "Bachelor's degree in Computer Science", level: 'learning'})
  const result = selectFacts([requirement], profile([
    fact({category: 'learning', excerpt: 'Bachelor of Science degree in Computer Science'})
  ]))
  assert.equal(result.decision, 'ready')
  assert.deepEqual(result.selections, [{'requirement-id': 'req-1', 'fact-ids': ['fact-1']}])
})

test('curly possessive apostrophes do not create a stray required term', () => {
  const requirement = req({text: 'Bachelor\u2019s degree', level: 'learning'})
  const result = selectFacts([requirement], profile([
    fact({category: 'learning', excerpt: 'Bachelor degree'})
  ]))
  assert.equal(result.decision, 'ready')
  assert.deepEqual(result.selections, [{'requirement-id': 'req-1', 'fact-ids': ['fact-1']}])
})

// C3: every requirement returned; optional gap does not hold; joint coverage
test('returns a selection for every requirement and holds only on mandatory gaps', () => {
  const result = selectFacts([
    req({id: 'req-ok'}),
    req({id: 'req-opt', text: 'Kubernetes', required: false, level: 'professional'})
  ], profile([fact({excerpt: 'Rust production engineer'})]))
  assert.equal(result.decision, 'ready')
  assert.deepEqual(result.selections.map(s => s['requirement-id']), ['req-ok', 'req-opt'])
  assert.deepEqual(result.gaps, [{'requirement-id': 'req-opt', code: 'optional-gap', required: false}])
})

test('multiple facts can jointly cover one requirement', () => {
  const result = selectFacts([req({text: 'Rust and Kubernetes'})], profile([
    fact({id: 'f-rust', excerpt: 'Rust engineer'}),
    fact({id: 'f-k8s', excerpt: 'Kubernetes operator'})
  ]))
  assert.equal(result.decision, 'ready')
  assert.deepEqual(result.selections[0]['fact-ids'], ['f-k8s', 'f-rust'])
})

test('missing mandatory requirement holds with stable code', () => {
  const result = selectFacts([req()], profile([]))
  assert.equal(result.decision, 'hold')
  assert.equal(result.gaps[0].code, 'mandatory-gap')
})

test('validates facts at the boundary', () => {
  assert.throws(() => selectFacts([req()], profile([fact({range: {start: 0, end: 2}})])),
    err => err.code === 'invalid-fact') // excerpt byte length must equal half-open range
  assert.throws(() => selectFacts([req()], profile([fact({id: ''})])), err => err.code === 'invalid-fact')
  assert.throws(() => selectFacts([req()], profile([fact(), fact()])), err => err.code === 'duplicate-fact-id')
  assert.throws(() => selectFacts([req(), req()], profile([])), err => err.code === 'duplicate-requirement-id')
  assert.throws(() => selectFacts([{id: 'r', text: '', required: true}], profile([])),
    err => err.code === 'invalid-requirement')
})
