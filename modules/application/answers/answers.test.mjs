import test from 'node:test'
import assert from 'node:assert/strict'
import { proposeAnswers } from './index.ts'

function throwsCode(fn, code) {
  assert.throws(fn, error => {
    assert.equal(error.code, code)
    return true
  })
}

const snapshot = {
  fields: [
    { id: 'years-experience', label: 'Years of experience', type: 'number', required: true },
    { id: 'tenure', label: 'Tenure at current employer', type: 'text', required: true },
    { id: 'work-auth', label: 'Authorized to work', type: 'select', required: true, options: ['yes', 'no'] },
    { id: 'salary', label: 'Salary expectation', type: 'number', required: false, sensitive: true },
    { id: 'attest', label: 'I attest the information is true', type: 'checkbox', required: true, legal: true, options: ['agreed'] },
    { id: 'nickname', label: 'Nickname', type: 'text', required: false }
  ]
}

test('exact match: approved response maps to exact field id and valid option', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' },
    { 'field-id': 'work-auth', value: 'yes', source: 'fact:auth', 'owner-decision': 'approved' }
  ])
  // tenure and attest are unanswered required, so overall held; proposed subset stays exact
  assert.equal(result.status, 'held')
  assert.deepEqual(result.answers, [
    { 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' },
    { 'field-id': 'work-auth', value: 'yes', source: 'fact:auth', 'owner-decision': 'approved' }
  ])
})

test('ready only when every required field is proposed', () => {
  const minimal = { fields: [{ id: 'years-experience', type: 'number', required: true }] }
  const result = proposeAnswers(minimal, [
    { 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' }
  ])
  assert.deepEqual(result, {
    status: 'ready',
    answers: [{ 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' }]
  })
})

test('missing tenure: required field without approved response requires owner input', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'tenure' && h.code === 'unanswered-required-field'))
  assert.ok(!result.answers.some(a => a['field-id'] === 'tenure'))
})

test('changed numeric claim: string for a number field is held, never coerced', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'years-experience', value: '5', source: 'fact:exp-5', 'owner-decision': 'approved' },
    { 'field-id': 'tenure', value: '3 years', source: 'fact:tenure', 'owner-decision': 'approved' },
    { 'field-id': 'work-auth', value: 'yes', source: 'fact:auth', 'owner-decision': 'approved' },
    { 'field-id': 'attest', value: true, source: 'fact:attest', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'years-experience' && h.code === 'invalid-value'))
  assert.ok(!result.answers.some(a => a['field-id'] === 'years-experience'))
})

test('unsupported question: unknown field id is held, label text never fuzzy-matches', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'Years of experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'Years of experience' && h.code === 'unsupported-field'))
  assert.deepEqual(result.answers, [])
})

test('C1: option not in the snapshot option set is held, never filled', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'work-auth', value: 'maybe', source: 'fact:auth', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'work-auth' && h.code === 'invalid-option'))
  assert.deepEqual(result.answers, [])
})

test('C2: sensitive and legal fields require owner input even when approved', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'salary', value: 100000, source: 'fact:salary', 'owner-decision': 'approved' },
    { 'field-id': 'attest', value: 'agreed', source: 'fact:attest', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'salary' && h.code === 'sensitive-field'))
  assert.ok(result.held.some(h => h['field-id'] === 'attest' && h.code === 'legal-field'))
  assert.deepEqual(result.answers, [])
})

test('C2 table: sensitive/legal classifier variants are never auto-filled', () => {
  const cases = [
    [{ id: 'passport-number', label: 'Passport number', type: 'text', required: true }, 'sensitive-field'],
    [{ id: 'dob', label: 'Date of birth', type: 'text', required: true }, 'sensitive-field'],
    [{ id: 'medical', label: 'Medical condition', type: 'text', required: true, sensitive: true }, 'sensitive-field'],
    [{ id: 'declaration', label: 'Declaration', type: 'text', required: true, legal: true }, 'legal-field'],
    [{ id: 'ack', label: 'Acknowledgement', type: 'checkbox', required: true, kind: 'attestation' }, 'legal-field']
  ]
  for (const [field, code] of cases) {
    const result = proposeAnswers({ fields: [field] }, [
      { 'field-id': field.id, value: 'approved-value', source: 'fact:x', 'owner-decision': 'approved' }
    ])
    assert.equal(result.status, 'held', field.id)
    assert.ok(result.held.some(h => h['field-id'] === field.id && h.code === code), `${field.id}: ${JSON.stringify(result.held)}`)
    assert.deepEqual(result.answers, [], field.id)
  }
})

test('C2: unapproved response is held and optional unanswered fields are omitted', () => {
  const result = proposeAnswers(snapshot, [
    { 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'draft' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'years-experience' && h.code === 'unapproved-response'))
  assert.ok(!result.held.some(h => h['field-id'] === 'nickname'))
  assert.ok(!result.held.some(h => h['field-id'] === 'salary'))
})

test('C2: missing source is held, not emitted without provenance', () => {
  const result = proposeAnswers({ fields: [{ id: 'a', type: 'text', required: true }] }, [
    { 'field-id': 'a', value: 'hello', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h.code === 'invalid-approved-response'))
  assert.deepEqual(result.answers, [])
})

test('C3: empty approved responses with required fields is held, not approved', () => {
  const result = proposeAnswers(snapshot, [])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h.code === 'unanswered-required-field'))
  assert.deepEqual(result.answers, [])
})

test('C3: deterministic replay with the same injected inputs', () => {
  const approved = [
    { 'field-id': 'years-experience', value: 5, source: 'fact:exp-5', 'owner-decision': 'approved' },
    { 'field-id': 'unknown-q', value: 'x', source: 'fact:x', 'owner-decision': 'approved' }
  ]
  const first = proposeAnswers(snapshot, approved)
  const second = proposeAnswers(structuredClone(snapshot), structuredClone(approved))
  assert.deepEqual(second, first)
  assert.deepEqual(first.held.map(h => `${h['field-id']}:${h.code}`), [
    'tenure:unanswered-required-field',
    'work-auth:unanswered-required-field',
    'attest:legal-field',
    'unknown-q:unsupported-field'
  ])
})

test('malformed snapshot and duplicate ids throw coded errors', () => {
  throwsCode(() => proposeAnswers(null, []), 'invalid-snapshot')
  throwsCode(() => proposeAnswers({ fields: [{ id: 'a' }, { id: 'a' }] }, []), 'invalid-snapshot')
  throwsCode(() => proposeAnswers({ fields: [{ id: 'a', options: ['x', 'x'] }] }, []), 'invalid-snapshot')
})

test('duplicate approved responses for one field throw a coded error', () => {
  throwsCode(() => proposeAnswers(snapshot, [
    { 'field-id': 'years-experience', value: 5, source: 'fact:a', 'owner-decision': 'approved' },
    { 'field-id': 'years-experience', value: 6, source: 'fact:b', 'owner-decision': 'approved' }
  ]), 'invalid-approved-responses')
})

test('unsupported field type is held, unknown snapshot shape throws', () => {
  const weird = { fields: [{ id: 'file', type: 'file-upload', required: true }] }
  const result = proposeAnswers(weird, [
    { 'field-id': 'file', value: 'doc.pdf', source: 'fact:file', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'file' && h.code === 'unsupported-field-type'))
  throwsCode(() => proposeAnswers({ fields: 'nope' }, []), 'invalid-snapshot')
  throwsCode(() => proposeAnswers(snapshot, 'nope'), 'invalid-approved-responses')
})

test('select/radio field with no options holds any response as invalid-option', () => {
  const noOptions = {
    fields: [
      { id: 'select-x', type: 'select', required: true },
      { id: 'radio-x', type: 'radio', required: true }
    ]
  }
  const result = proposeAnswers(noOptions, [
    { 'field-id': 'select-x', value: 'anything', source: 'fact:a', 'owner-decision': 'approved' },
    { 'field-id': 'radio-x', value: 'anything', source: 'fact:b', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'select-x' && h.code === 'invalid-option'))
  assert.ok(result.held.some(h => h['field-id'] === 'radio-x' && h.code === 'invalid-option'))
  assert.deepEqual(result.answers, [])
})

test('checkbox with declared options only accepts values in the option set', () => {
  const result = proposeAnswers({
    fields: [{ id: 'newsletter', type: 'checkbox', options: ['yes'] }]
  }, [
    { 'field-id': 'newsletter', value: true, source: 'fact:newsletter', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'newsletter' && h.code === 'invalid-option'))
  assert.deepEqual(result.answers, [])

  const ok = proposeAnswers({
    fields: [{ id: 'newsletter', type: 'checkbox', options: ['yes'] }]
  }, [
    { 'field-id': 'newsletter', value: 'yes', source: 'fact:newsletter', 'owner-decision': 'approved' }
  ])
  assert.equal(ok.status, 'ready')
  assert.deepEqual(ok.answers, [
    { 'field-id': 'newsletter', value: 'yes', source: 'fact:newsletter', 'owner-decision': 'approved' }
  ])
})

test('checkbox without declared options accepts boolean values', () => {
  const result = proposeAnswers({
    fields: [
      { id: 'subscribe', type: 'checkbox', required: false },
      { id: 'remote', type: 'checkbox', required: true }
    ]
  }, [
    { 'field-id': 'subscribe', value: true, source: 'fact:sub', 'owner-decision': 'approved' },
    { 'field-id': 'remote', value: false, source: 'fact:remote', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.answers, [
    { 'field-id': 'subscribe', value: true, source: 'fact:sub', 'owner-decision': 'approved' },
    { 'field-id': 'remote', value: false, source: 'fact:remote', 'owner-decision': 'approved' }
  ])
})

test('checkbox without declared options rejects non-boolean values', () => {
  const result = proposeAnswers({
    fields: [{ id: 'subscribe', type: 'checkbox', required: true }]
  }, [
    { 'field-id': 'subscribe', value: 'yes', source: 'fact:sub', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.ok(result.held.some(h => h['field-id'] === 'subscribe' && h.code === 'invalid-value'))
  assert.deepEqual(result.answers, [])
})

test('empty approved string is emitted for optional text/textarea, held for required', () => {
  const result = proposeAnswers({
    fields: [
      { id: 'optional-text', type: 'text', required: false },
      { id: 'optional-textarea', type: 'textarea', required: false },
      { id: 'required-text', type: 'text', required: true }
    ]
  }, [
    { 'field-id': 'optional-text', value: '', source: 'fact:empty', 'owner-decision': 'approved' },
    { 'field-id': 'optional-textarea', value: '   ', source: 'fact:spaces', 'owner-decision': 'approved' },
    { 'field-id': 'required-text', value: '', source: 'fact:empty', 'owner-decision': 'approved' }
  ])
  assert.equal(result.status, 'held')
  assert.deepEqual(result.answers, [
    { 'field-id': 'optional-text', value: '', source: 'fact:empty', 'owner-decision': 'approved' },
    { 'field-id': 'optional-textarea', value: '   ', source: 'fact:spaces', 'owner-decision': 'approved' }
  ])
  assert.ok(result.held.some(h => h['field-id'] === 'required-text' && h.code === 'unanswered-required-field'))
})
