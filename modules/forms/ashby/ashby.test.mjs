import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assessAshbySnapshot, readAshby, requiresFreshReview} from './index.ts'

// Synthetic Ashby page fixture (no live data).
function page(overrides = {}) {
  return {
    provider: 'ashby',
    'posting-id': 'posting-1',
    fields: [
      {id: 'name', type: 'text', label: 'Full name', required: true},
      {
        id: 'work-authorization',
        type: 'select',
        label: 'Authorized to work?',
        required: true,
        options: [
          {id: 'yes', label: 'Yes'},
          {id: 'no', label: 'No'},
        ],
      },
      {
        id: 'visa-sponsorship',
        type: 'textarea',
        label: 'Sponsorship details',
        required: true,
        condition: {field: 'work-authorization', equals: 'no'},
      },
      {
        id: 'prior-application',
        type: 'radio',
        label: 'Applied before?',
        required: false,
        options: [
          {id: 'yes', label: 'Yes'},
          {id: 'no', label: 'No'},
        ],
      },
      {
        id: 'prior-detail',
        type: 'text',
        label: 'When did you apply?',
        required: true,
        condition: {field: 'prior-application', equals: 'yes'},
      },
    ],
    values: {'work-authorization': 'yes', 'prior-application': 'no'},
    ...overrides,
  }
}

test('C1: a conditional field is active only when its visible condition holds', () => {
  const snapshot = readAshby(page())
  assert.equal(snapshot.provider, 'ashby')
  assert.equal(snapshot['posting-id'], 'posting-1')
  const byId = Object.fromEntries(snapshot.fields.map(f => [f['field-id'], f]))
  assert.equal(byId['visa-sponsorship'].active, false)
  assert.equal(byId['prior-detail'].active, false)
  assert.deepEqual(snapshot['active-field-ids'], ['name', 'work-authorization', 'prior-application'])

  const flipped = readAshby(page({values: {'work-authorization': 'no', 'prior-application': 'yes'}}))
  const flippedById = Object.fromEntries(flipped.fields.map(f => [f['field-id'], f]))
  assert.equal(flippedById['visa-sponsorship'].active, true)
  assert.equal(flippedById['prior-detail'].active, true)
  assert.deepEqual(flipped['active-field-ids'], [
    'name',
    'work-authorization',
    'visa-sponsorship',
    'prior-application',
    'prior-detail',
  ])
})

test('C1 opposite: chained condition through an inactive parent stays inactive', () => {
  const chained = page({
    values: {'work-authorization': 'yes', 'prior-application': 'no', 'visa-sponsorship': 'stale'},
  })
  // visa-sponsorship is inactive (parent != no); a field conditioned on it must not activate.
  chained.fields.push({
    id: 'visa-followup',
    type: 'text',
    label: 'Follow-up',
    required: false,
    condition: {field: 'visa-sponsorship', equals: 'stale'},
  })
  const snapshot = readAshby(chained)
  const followup = snapshot.fields.find(f => f['field-id'] === 'visa-followup')
  assert.equal(followup.active, false)
})

test('C3: required conditional fields remain required only when visible', () => {
  const hidden = readAshby(page())
  const hiddenById = Object.fromEntries(hidden.fields.map(f => [f['field-id'], f]))
  assert.equal(hiddenById['visa-sponsorship'].required, false)
  assert.equal(hiddenById['visa-sponsorship']['declared-required'], true)
  assert.deepEqual(hidden['required-field-ids'], ['name', 'work-authorization'])

  const visible = readAshby(page({values: {'work-authorization': 'no', 'prior-application': 'no'}}))
  assert.ok(visible['required-field-ids'].includes('visa-sponsorship'))
  assert.equal(visible.fields.find(f => f['field-id'] === 'visa-sponsorship').required, true)
})

test('C2: a newly visible question forces fresh review with a stable code', () => {
  const before = page()
  const after = page({values: {'work-authorization': 'no', 'prior-application': 'no'}})
  const assessment = assessAshbySnapshot(before, after)
  assert.equal(assessment.status, 'held')
  assert.equal(requiresFreshReview(before, after), true)
  assert.deepEqual(assessment['newly-visible-field-ids'], ['visa-sponsorship'])
  assert.equal(assessment.reasons.length, 1)
  assert.equal(assessment.reasons[0].code, 'newly-visible-question')
  assert.equal(assessment.reasons[0]['field-id'], 'visa-sponsorship')

  // Opposite case: identical replay reuses the prior approval.
  const same = assessAshbySnapshot(before, page())
  assert.equal(same.status, 'reusable')
  assert.equal(requiresFreshReview(before, page()), false)
  assert.deepEqual(same['newly-visible-field-ids'], [])
  assert.deepEqual(same.reasons, [])
})

test('C2: accepting a prior snapshot object also detects newly visible fields', () => {
  const beforeSnapshot = readAshby(page())
  const after = page({values: {'work-authorization': 'yes', 'prior-application': 'yes'}})
  const assessment = assessAshbySnapshot(beforeSnapshot, after)
  assert.equal(assessment.status, 'held')
  assert.deepEqual(assessment['newly-visible-field-ids'], ['prior-detail'])
})

test('C3: malformed snapshots are rejected with stable codes', () => {
  const cases = [
    [null, 'invalid-ashby-snapshot'],
    ['nope', 'invalid-ashby-snapshot'],
    [{provider: 'greenhouse', 'posting-id': 'p', fields: []}, 'invalid-ashby-snapshot'],
    [{provider: 'ashby', fields: []}, 'invalid-ashby-snapshot'],
    [page({fields: 'nope'}), 'invalid-ashby-snapshot'],
    [page({fields: [{id: 'a', type: 'text', label: 'A'}, {id: 'a', type: 'text', label: 'B'}]}), 'duplicate-field-id'],
    [page({values: []}), 'invalid-ashby-snapshot'],
    [page({values: {ghost: 'x'}}), 'invalid-ashby-snapshot'],
    [
      page({fields: [{id: 'a', type: 'text', label: 'A', condition: {field: 'ghost', equals: 'x'}}]}),
      'unknown-condition-field',
    ],
    [
      page({fields: [{id: 'a', type: 'text', label: 'A', condition: {field: 'a', equals: 'x'}}], values: {}}),
      'invalid-condition',
    ],
    [
      page({
        fields: [
          {id: 'a', type: 'text', label: 'A', condition: {field: 'b', equals: 'x'}},
          {id: 'b', type: 'text', label: 'B', condition: {field: 'a', equals: 'x'}},
        ],
        values: {a: 'x', b: 'x'},
      }),
      'invalid-condition',
    ],
    [page({fields: [{id: 'a', type: 'select', label: 'A'}]}), 'invalid-ashby-snapshot'],
    [
      page({
        fields: [
          {
            id: 'a',
            type: 'select',
            label: 'A',
            options: [
              {id: 'x', label: 'X'},
              {id: 'x', label: 'X again'},
            ],
          },
        ],
      }),
      'duplicate-option-id',
    ],
    [
      page({
        fields: [
          {id: 'p', type: 'select', label: 'P', options: [{id: 'yes', label: 'Yes'}]},
          {id: 'c', type: 'text', label: 'C', condition: {field: 'p', equals: 'maybe'}},
        ],
        values: {p: 'yes'},
      }),
      'invalid-condition',
    ],
    [page({fields: [{id: 'a', type: 'widget', label: 'A'}]}), 'invalid-ashby-snapshot'],
  ]
  for (const [input, code] of cases) {
    assert.throws(
      () => readAshby(input),
      error => error instanceof Error && error.code === code,
      `expected ${code}`,
    )
  }
})

test('C4: deterministic replay - same synthetic page yields identical snapshots', () => {
  const input = page({values: {'work-authorization': 'no', 'prior-application': 'yes'}})
  const first = readAshby(input)
  const second = readAshby(structuredClone(input))
  assert.deepEqual(first, second)
  // Input is not mutated.
  assert.deepEqual(input, page({values: {'work-authorization': 'no', 'prior-application': 'yes'}}))
})

test('condition with "in" list and camelCase aliases normalize to the same snapshot shape', () => {
  const snapshot = readAshby({
    provider: 'ashby',
    postingId: 'posting-2',
    fields: [
      {
        fieldId: 'kind',
        type: 'radio',
        label: 'Kind',
        required: true,
        options: [
          {id: 'a', label: 'A'},
          {id: 'b', label: 'B'},
          {id: 'c', label: 'C'},
        ],
      },
      {fieldId: 'detail', type: 'text', label: 'Detail', condition: {field: 'kind', in: ['b', 'c']}},
    ],
    answers: {kind: 'c'},
  })
  assert.equal(snapshot['posting-id'], 'posting-2')
  const detail = snapshot.fields.find(f => f['field-id'] === 'detail')
  assert.equal(detail.active, true)
  assert.deepEqual(detail['visible-when'], {field: 'kind', in: ['b', 'c']})
})
