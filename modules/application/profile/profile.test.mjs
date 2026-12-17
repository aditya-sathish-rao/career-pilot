import test from 'node:test'
import assert from 'node:assert/strict'
import {resolveProfile} from './index.ts'
import {parseHoldReason} from '../contracts/index.ts'

const settings = (patch = {}) => ({
  skills: [
    {
      name: 'Rust', enabled: true,
      titles: ['Rust Developer'], keywords: ['Rust'],
      'evidence-ids': ['p1'],
      'resume-ids': ['backend', 'systems'],
    },
    {
      name: 'Python', enabled: false,
      titles: ['Backend Engineer'], keywords: ['Python'],
      'evidence-ids': ['p1'],
      'resume-ids': ['backend'],
    },
  ],
  evidence: [
    {id: 'p1', level: 'project', text: 'Built a system.'},
    {id: 'p2', level: 'professional', text: 'Shipped a service.'},
  ],
  resumes: {backend: ['p1'], systems: ['p1', 'p2']},
  ...patch,
})

// C1: one explicit eligible mapping resolves to that approved source.
test('C1: single eligible mapping resolves to the approved source', () => {
  const s = settings()
  delete s.skills[0]['resume-ids']
  s.skills[0]['resume-id'] = 'systems'
  const result = resolveProfile(s, 'Rust')
  assert.deepEqual(result, {
    status: 'ready',
    skill: 'Rust',
    source: 'systems',
    'evidence-ids': ['p1'],
    titles: ['Rust Developer'],
    keywords: ['Rust'],
  })
})

// C1 / W1-M preference order: ordered alternatives are not equally eligible -
// the first eligible explicit choice wins, and reversing the declared order
// reverses the choice.
test('C1: first eligible in declared preference order wins', () => {
  const result = resolveProfile(settings(), 'Rust')
  assert.equal(result.status, 'ready')
  assert.equal(result.source, 'backend')

  const reversed = settings()
  reversed.skills[0]['resume-ids'] = ['systems', 'backend']
  const flipped = resolveProfile(reversed, 'Rust')
  assert.equal(flipped.status, 'ready')
  assert.equal(flipped.source, 'systems')
})

test('C1: an ineligible first alternative resolves to the next eligible one', () => {
  const s = settings()
  s.skills[0]['resume-ids'] = ['missing-resume', 'systems']
  const result = resolveProfile(s, 'Rust')
  assert.equal(result.status, 'ready')
  assert.equal(result.source, 'systems')
})

// C2: missing mapping pauses drafting with a stable code and no ready result.
test('C2: no mapping for the active skill holds with missing-mapping', () => {
  const result = resolveProfile(settings(), 'Go')
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'missing-mapping')
  assert.equal(result.source, undefined)
  assert.deepEqual(result.candidates, [])
  assert.deepEqual(result.reasons, [parseHoldReason(result.reasons[0])])
  assert.equal(result.reasons[0].code, 'missing-mapping')
})

test('C2: a disabled skill is missing, not resolved', () => {
  const result = resolveProfile(settings(), 'Python')
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'missing-mapping')
})

test('C2: no eligible candidate holds with missing-mapping (table)', () => {
  const cases = [
    ['no resume candidates', s => { s.skills[0]['resume-ids'] = [] }],
    ['unknown resume id', s => { s.skills[0]['resume-ids'] = ['missing-resume'] }],
    ['resume cites unknown evidence', s => {
      s.resumes = {backend: ['ghost']}
      s.skills[0]['resume-ids'] = ['backend']
    }],
    ['skill cites unknown evidence', s => { s.skills[0]['evidence-ids'] = ['ghost'] }],
  ]
  for (const [label, mutate] of cases) {
    const s = settings()
    mutate(s)
    const result = resolveProfile(s, 'Rust')
    assert.equal(result.status, 'held', label)
    assert.equal(result.code, 'missing-mapping', label)
    assert.equal(result.source, undefined, label)
    assert.deepEqual(result.candidates, [], label)
  }
})

// C3: ambiguous mapping pauses with a stable code. Two enabled entries for
// the same active skill are equally eligible mappings: no rule ranks one
// entry against another, so drafting pauses for the owner.
test('C3: duplicate enabled entries for the active skill hold with ambiguous-mapping', () => {
  const s = settings()
  s.skills.push({
    name: 'Rust', enabled: true,
    titles: ['Rust Engineer'], keywords: ['Rust'],
    'evidence-ids': ['p2'],
    'resume-ids': ['systems'],
  })
  const result = resolveProfile(s, 'Rust')
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'ambiguous-mapping')
  assert.equal(result.source, undefined)
  assert.deepEqual(result.candidates, ['backend', 'systems'])
  assert.equal(result.reasons[0].code, 'ambiguous-mapping')
})

test('C3 opposite: duplicate entries left with one distinct eligible source resolve', () => {
  const sameSource = settings()
  sameSource.skills.push({
    name: 'Rust', enabled: true, titles: ['Rust Engineer'], keywords: ['Rust'],
    'evidence-ids': ['p1'], 'resume-ids': ['backend'],
  })
  const a = resolveProfile(sameSource, 'Rust')
  assert.equal(a.status, 'ready')
  assert.equal(a.source, 'backend')

  const oneIneligible = settings()
  oneIneligible.skills.push({
    name: 'Rust', enabled: true, titles: ['Rust Engineer'], keywords: ['Rust'],
    'evidence-ids': ['p1'], 'resume-ids': ['missing-resume'],
  })
  const b = resolveProfile(oneIneligible, 'Rust')
  assert.equal(b.status, 'ready')
  assert.equal(b.source, 'backend')
})

test('C3 opposite: a single entry resolves even when other skills exist', () => {
  const s = settings()
  s.skills.push({
    name: 'Go', enabled: true,
    titles: ['Go Developer'], keywords: ['Go'],
    'evidence-ids': ['p1'],
    'resume-ids': ['systems'],
  })
  const result = resolveProfile(s, 'Rust')
  assert.equal(result.status, 'ready')
  assert.equal(result.source, 'backend')
})

// C4: deterministic replay; evidence array order does not change the result.
test('C4: replay is byte-identical and evidence order does not matter', () => {
  const a = resolveProfile(settings(), 'Rust')
  const b = resolveProfile(settings(), 'Rust')
  assert.equal(JSON.stringify(a), JSON.stringify(b))

  const reordered = settings()
  reordered.evidence = [...reordered.evidence].reverse()
  assert.equal(JSON.stringify(resolveProfile(reordered, 'Rust')), JSON.stringify(a))

  const heldA = resolveProfile(settings(), 'Go')
  assert.equal(JSON.stringify(resolveProfile(settings(), 'Go')), JSON.stringify(heldA))
})

test('output carries opaque IDs only, never evidence text', () => {
  const text = JSON.stringify(resolveProfile(settings(), 'Rust'))
  assert.ok(!text.includes('Built a system'))
  assert.ok(!text.includes('Shipped a service'))
})

test('map-form skills resolve by map key name', () => {
  const result = resolveProfile({
    skills: {
      Rust: {enabled: 'on', titles: ['Rust Developer'], keywords: ['Rust'], 'evidence-ids': ['p1'], 'resume-ids': ['backend']},
    },
    evidence: [{id: 'p1'}],
    resumes: {backend: ['p1']},
  }, 'Rust')
  assert.equal(result.status, 'ready')
  assert.equal(result.source, 'backend')
})

test('malformed inputs throw invalid-profile', () => {
  assert.throws(() => resolveProfile(null, 'Rust'), err => err.code === 'invalid-profile')
  assert.throws(() => resolveProfile(settings(), ''), err => err.code === 'invalid-profile')
  assert.throws(() => resolveProfile(settings(), 7), err => err.code === 'invalid-profile')
  assert.throws(() => resolveProfile(settings({resumes: {backend: 'p1'}}), 'Rust'), err => err.code === 'invalid-profile')
  assert.throws(() => resolveProfile(settings({evidence: ['p1']}), 'Rust'), err => err.code === 'invalid-profile')
})
