import test from 'node:test'
import assert from 'node:assert/strict'
import {mapProfiles, enabledSkills, approvedMappings} from './index.ts'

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

test('C1: disabled skills disappear and resume alternatives keep declared order', () => {
  const result = mapProfiles(settings())
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.skills.map(s => s.name), ['Rust'])
  assert.deepEqual(result.skills[0], {
    name: 'Rust',
    'resume-id': 'backend',
    'resume-ids': ['backend', 'systems'],
    'evidence-ids': ['p1'],
    titles: ['Rust Developer'],
    keywords: ['Rust'],
  })
})

test('C1 opposite: reversed alternatives choose the new first and keep that order', () => {
  const s = settings()
  s.skills[0]['resume-ids'] = ['systems', 'backend']
  const result = mapProfiles(s)
  assert.equal(result.status, 'ready')
  assert.equal(result.skills[0]['resume-id'], 'systems')
  assert.deepEqual(result.skills[0]['resume-ids'], ['systems', 'backend'])
})

test('C2: known references yield ready, unknown resume yields held with stable code', () => {
  assert.equal(mapProfiles(settings()).status, 'ready')
  const s = settings()
  s.skills[0]['resume-ids'] = ['missing-resume']
  const held = mapProfiles(s)
  assert.deepEqual(held, {
    status: 'held',
    code: 'unknown-reference',
    message: 'Unknown reference for skill Rust: missing-resume',
    skill: 'Rust',
    missing: ['missing-resume'],
  })
})

test('C2: unknown evidence reference holds, not silently dropped', () => {
  const s = settings()
  s.skills[0]['evidence-ids'] = ['p1', 'ghost-evidence']
  const held = mapProfiles(s)
  assert.equal(held.status, 'held')
  assert.equal(held.code, 'unknown-reference')
  assert.equal(held.skill, 'Rust')
  assert.deepEqual(held.missing, ['ghost-evidence'])
})

test('C2: unknown evidence inside the only resume candidate holds', () => {
  const s = settings({resumes: {backend: ['ghost']}})
  s.skills[0]['resume-ids'] = ['backend']
  const held = mapProfiles(s)
  assert.equal(held.status, 'held')
  assert.equal(held.code, 'unknown-reference')
  assert.deepEqual(held.missing, ['ghost'])
})

test('first eligible: an ineligible first alternative resolves to the next eligible one', () => {
  const s = settings()
  s.skills[0]['resume-ids'] = ['missing-resume', 'systems']
  const result = mapProfiles(s)
  assert.equal(result.status, 'ready')
  assert.equal(result.skills[0]['resume-id'], 'systems')
  assert.deepEqual(result.skills[0]['resume-ids'], ['missing-resume', 'systems'])
})

test('C3: deterministic replay is byte-identical and disabled does not resurrect', () => {
  const a = mapProfiles(settings())
  const b = mapProfiles(settings())
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.deepEqual(a.skills.map(s => s.name), ['Rust'])
})

test('disabled skill with unknown references does not hold', () => {
  const s = settings()
  s.skills[1]['resume-ids'] = ['missing']
  s.skills[1]['evidence-ids'] = ['ghost']
  assert.equal(mapProfiles(s).status, 'ready')
})

test('legacy single resume-id normalizes to one alternative', () => {
  const s = settings()
  delete s.skills[0]['resume-ids']
  s.skills[0]['resume-id'] = 'systems'
  const result = mapProfiles(s)
  assert.equal(result.status, 'ready')
  assert.equal(result.skills[0]['resume-id'], 'systems')
  assert.deepEqual(result.skills[0]['resume-ids'], ['systems'])
})

test('output passes opaque IDs only, never evidence text', () => {
  const text = JSON.stringify(mapProfiles(settings()))
  assert.ok(!text.includes('Built a system'))
  assert.ok(!text.includes('Shipped a service'))
})

test('helpers: enabledSkills filters disabled, approvedMappings preserves order', () => {
  const s = settings()
  assert.deepEqual(enabledSkills(s).map(x => x.name), ['Rust'])
  assert.deepEqual(approvedMappings(s.skills[0]), ['backend', 'systems'])
})

test('malformed settings throw invalid-profile', () => {
  assert.throws(() => mapProfiles(null), /invalid-profile/)
  assert.throws(() => mapProfiles({skills: 'Rust'}), /invalid-profile/)
})

test('null resume value throws invalid-profile instead of resolving', () => {
  const s = settings({resumes: {backend: null}})
  assert.throws(() => mapProfiles(s), /invalid-profile/)
})

test('alternate evidence shapes throw invalid-profile', () => {
  assert.throws(() => mapProfiles(settings({evidence: ['p1']})), /invalid-profile/)
  assert.throws(() => mapProfiles(settings({evidence: {p1: {level: 'project'}}})), /invalid-profile/)
})

test('map-form skills treat the map key as the skill name', () => {
  const result = mapProfiles({
    skills: {
      Rust: {
        name: 'Python', enabled: true,
        titles: ['Rust Developer'], keywords: ['Rust'],
        'evidence-ids': ['p1'], 'resume-ids': ['backend'],
      },
    },
    evidence: [{id: 'p1', level: 'project', text: 'Built a system.'}],
    resumes: {backend: ['p1']},
  })
  assert.equal(result.status, 'ready')
  assert.equal(result.skills.length, 1)
  assert.equal(result.skills[0].name, 'Rust')
  assert.equal(result.skills[0]['resume-id'], 'backend')
})

test('map-form skills normalize string switches and default missing switch to enabled', () => {
  const s = {
    skills: {
      BoolOn: true,
      BoolOff: false,
      StrOn: 'on',
      StrYes: 'yes',
      StrTrue: 'true',
      StrOff: 'off',
      StrNo: 'no',
      StrFalse: 'false',
      Defaulted: {titles: [], keywords: [], 'evidence-ids': [], 'resume-ids': ['backend']},
    },
  }
  assert.deepEqual(
    enabledSkills(s).map(x => x.name),
    ['BoolOn', 'StrOn', 'StrYes', 'StrTrue', 'Defaulted'],
  )
})

test('map-form scalar switches with disabled entries disappear before hold checks', () => {
  const s = {
    skills: {
      Rust: {enabled: 'on', 'evidence-ids': ['p1'], 'resume-ids': ['backend']},
      Python: 'off',
      Go: {enabled: false, 'resume-ids': ['missing'], 'evidence-ids': ['ghost']},
    },
    evidence: [{id: 'p1'}],
    resumes: {backend: ['p1']},
  }
  const result = mapProfiles(s)
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.skills.map(x => x.name), ['Rust'])
  assert.deepEqual(enabledSkills(s).map(x => x.name), ['Rust'])
})
