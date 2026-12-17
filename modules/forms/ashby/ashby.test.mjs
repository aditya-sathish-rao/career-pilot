import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assessAshbySnapshot, readAshby, requiresFreshReview} from './index.ts'

// Synthetic Ashby page fixture (no live data).
function page(overrides = {}) {
  return {
    provider: 'ashby',
    'posting-id': 'posting-1',
    fields: [
      {'field-id': 'name', type: 'text', label: 'Full name', required: true},
      {
        'field-id': 'work-authorization',
        type: 'select',
        label: 'Authorized to work?',
        required: true,
        options: [
          {'option-id': 'yes', label: 'Yes'},
          {'option-id': 'no', label: 'No'},
        ],
      },
      {
        'field-id': 'visa-sponsorship',
        type: 'textarea',
        label: 'Sponsorship details',
        required: true,
        'visible-when': {field: 'work-authorization', equals: 'no'},
      },
      {
        'field-id': 'prior-application',
        type: 'radio',
        label: 'Applied before?',
        required: false,
        options: [
          {'option-id': 'yes', label: 'Yes'},
          {'option-id': 'no', label: 'No'},
        ],
      },
      {
        'field-id': 'prior-detail',
        type: 'text',
        label: 'When did you apply?',
        required: true,
        'visible-when': {field: 'prior-application', equals: 'yes'},
      },
    ],
    answers: {'work-authorization': 'yes', 'prior-application': 'no'},
    ...overrides,
  }
}

function snapshotShape(fields, overrides = {}) {
  return {
    provider: 'ashby',
    'posting-id': 'p',
    fields,
    'active-field-ids': [],
    ...overrides,
  }
}

function snapshotField(overrides = {}) {
  return {
    'field-id': 'a',
    type: 'text',
    label: 'A',
    required: false,
    'declared-required': false,
    active: true,
    'visible-when': null,
    options: [],
    ...overrides,
  }
}

const throwsCode = (fn, code) => assert.throws(
  fn,
  error => error instanceof Error && error.code === code,
  `expected ${code}`,
)

test('C1: a conditional field is active only when its visible condition holds', () => {
  const snapshot = readAshby(page())
  assert.equal(snapshot.provider, 'ashby')
  assert.equal(snapshot['posting-id'], 'posting-1')
  const byId = Object.fromEntries(snapshot.fields.map(f => [f['field-id'], f]))
  assert.equal(byId['visa-sponsorship'].active, false)
  assert.equal(byId['prior-detail'].active, false)
  assert.deepEqual(snapshot['active-field-ids'], ['name', 'work-authorization', 'prior-application'])

  const flipped = readAshby(page({answers: {'work-authorization': 'no', 'prior-application': 'yes'}}))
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
    answers: {'work-authorization': 'yes', 'prior-application': 'no', 'visa-sponsorship': 'stale'},
  })
  // visa-sponsorship is inactive (parent != no); a field conditioned on it must not activate.
  chained.fields.push({
    'field-id': 'visa-followup',
    type: 'text',
    label: 'Follow-up',
    required: false,
    'visible-when': {field: 'visa-sponsorship', equals: 'stale'},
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

  const visible = readAshby(page({answers: {'work-authorization': 'no', 'prior-application': 'no'}}))
  assert.ok(visible['required-field-ids'].includes('visa-sponsorship'))
  assert.equal(visible.fields.find(f => f['field-id'] === 'visa-sponsorship').required, true)
})

test('C2: a newly visible question forces fresh review with a stable code', () => {
  const before = page()
  const after = page({answers: {'work-authorization': 'no', 'prior-application': 'no'}})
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
  const after = page({answers: {'work-authorization': 'yes', 'prior-application': 'yes'}})
  const assessment = assessAshbySnapshot(beforeSnapshot, after)
  assert.equal(assessment.status, 'held')
  assert.deepEqual(assessment['newly-visible-field-ids'], ['prior-detail'])
})

test('snapshot replay is deterministic and keeps deep-cloned options', () => {
  const beforeSnapshot = readAshby(page())
  const replayed = readAshby(beforeSnapshot)
  assert.deepEqual(replayed, beforeSnapshot)
  replayed.fields[1].options[0].label = 'Mutated'
  assert.equal(beforeSnapshot.fields[1].options[0].label, 'Yes')
})

test('C3: malformed pages are rejected with stable codes', () => {
  const cases = [
    [null, 'invalid-ashby-snapshot'],
    ['nope', 'invalid-ashby-snapshot'],
    [{provider: 'greenhouse', 'posting-id': 'p', fields: []}, 'invalid-ashby-snapshot'],
    [{provider: 'ashby', fields: []}, 'invalid-ashby-snapshot'],
    [page({fields: 'nope'}), 'invalid-ashby-snapshot'],
    [page({fields: [
      {'field-id': 'a', type: 'text', label: 'A'},
      {'field-id': 'a', type: 'text', label: 'B'},
    ]}), 'duplicate-field-id'],
    [page({answers: []}), 'invalid-ashby-snapshot'],
    [page({answers: {ghost: 'x'}}), 'invalid-ashby-snapshot'],
    [
      page({fields: [{'field-id': 'a', type: 'text', label: 'A', 'visible-when': {field: 'ghost', equals: 'x'}}]}),
      'unknown-condition-field',
    ],
    [
      page({fields: [{'field-id': 'a', type: 'text', label: 'A', 'visible-when': {field: 'a', equals: 'x'}}], answers: {}}),
      'invalid-condition',
    ],
    [
      page({
        fields: [
          {'field-id': 'a', type: 'text', label: 'A', 'visible-when': {field: 'b', equals: 'x'}},
          {'field-id': 'b', type: 'text', label: 'B', 'visible-when': {field: 'a', equals: 'x'}},
        ],
        answers: {a: 'x', b: 'x'},
      }),
      'invalid-condition',
    ],
    [page({fields: [{'field-id': 'a', type: 'select', label: 'A'}]}), 'invalid-ashby-snapshot'],
    [
      page({
        fields: [
          {
            'field-id': 'a',
            type: 'select',
            label: 'A',
            options: [
              {'option-id': 'x', label: 'X'},
              {'option-id': 'x', label: 'X again'},
            ],
          },
        ],
      }),
      'duplicate-option-id',
    ],
    [
      page({
        fields: [
          {'field-id': 'p', type: 'select', label: 'P', options: [{'option-id': 'yes', label: 'Yes'}]},
          {'field-id': 'c', type: 'text', label: 'C', 'visible-when': {field: 'p', equals: 'maybe'}},
        ],
        answers: {p: 'yes'},
      }),
      'invalid-condition',
    ],
    [page({fields: [{'field-id': 'a', type: 'widget', label: 'A'}]}), 'invalid-ashby-snapshot'],
  ]
  for (const [input, code] of cases) {
    throwsCode(() => readAshby(input), code)
  }
})

test('malformed snapshot-shaped input is rejected with stable codes', () => {
  const cases = [
    [snapshotShape([snapshotField()], {'active-field-ids': 'nope'}), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField({options: [null]})]), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField({options: 'nope'})]), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField(), snapshotField()]), 'duplicate-field-id'],
    [snapshotShape([snapshotField({required: 'yes'})]), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField({'declared-required': 'yes'})]), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField({active: 'yes'})]), 'invalid-ashby-snapshot'],
    [snapshotShape([(() => {
      const withoutActive = snapshotField()
      delete withoutActive.active
      return withoutActive
    })()]), 'invalid-ashby-snapshot'],
    [snapshotShape([(() => {
      const withoutCondition = snapshotField()
      delete withoutCondition['visible-when']
      return withoutCondition
    })()]), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField({'visible-when': {field: 'ghost', equals: 'x'}})]), 'unknown-condition-field'],
    [snapshotShape([snapshotField({'visible-when': {field: 'a', equals: 'x'}})]), 'invalid-condition'],
    [snapshotShape([
      snapshotField({'field-id': 'a', 'visible-when': {field: 'b', equals: 'x'}}),
      snapshotField({'field-id': 'b', 'visible-when': {field: 'a', equals: 'x'}}),
    ]), 'invalid-condition'],
    [snapshotShape([snapshotField({'visible-when': {field: 'a', equals: 'x', in: ['x']}})]), 'invalid-condition'],
    [snapshotShape([
      snapshotField({
        'field-id': 'p',
        type: 'select',
        options: [{'option-id': 'yes', label: 'Yes'}],
      }),
      snapshotField({'field-id': 'c', 'visible-when': {field: 'p', equals: 'maybe'}}),
    ]), 'invalid-condition'],
    [snapshotShape([snapshotField({
      'field-id': 'p',
      type: 'select',
      options: [
        {'option-id': 'x', label: 'X'},
        {'option-id': 'x', label: 'X again'},
      ],
    })]), 'duplicate-option-id'],
    [snapshotShape([snapshotField({active: false})]), 'invalid-ashby-snapshot'],
    [snapshotShape([
      snapshotField({'field-id': 'r', active: true}),
      snapshotField({'field-id': 'p', 'visible-when': {field: 'r', equals: 'no'}, active: false}),
      snapshotField({'field-id': 'c', 'visible-when': {field: 'p', equals: 'x'}, active: true}),
    ]), 'invalid-ashby-snapshot'],
    [snapshotShape([snapshotField({
      'field-id': 'p',
      type: 'select',
      options: [{label: 'Missing id'}],
    })]), 'invalid-ashby-snapshot'],
  ]
  for (const [input, code] of cases) {
    throwsCode(() => readAshby(input), code)
  }
})

test('snapshot effective required is active and declared-required', () => {
  const snapshot = readAshby(snapshotShape([
    snapshotField({
      'field-id': 'p',
      type: 'select',
      active: true,
      options: [{'option-id': 'yes', label: 'Yes'}],
    }),
    snapshotField({
      'field-id': 'a',
      required: true,
      'declared-required': true,
      active: false,
      'visible-when': {field: 'p', equals: 'yes'},
    }),
  ], {'active-field-ids': ['p', 'a'], 'required-field-ids': ['a']}))
  assert.deepEqual(snapshot['active-field-ids'], ['p'])
  assert.deepEqual(snapshot['required-field-ids'], [])
  assert.equal(snapshot.fields[1].active, false)
  assert.equal(snapshot.fields[1]['declared-required'], true)
  assert.equal(snapshot.fields[1].required, false)
})

test('assessAshbySnapshot fails closed on malformed snapshots', () => {
  const malformedCurrent = (() => {
    const withoutActive = snapshotField()
    delete withoutActive.active
    return snapshotShape([withoutActive])
  })()
  throwsCode(() => assessAshbySnapshot(page(), malformedCurrent), 'invalid-ashby-snapshot')
  throwsCode(
    () => assessAshbySnapshot(snapshotShape([snapshotField({options: [null]})]), page()),
    'invalid-ashby-snapshot',
  )
  throwsCode(
    () => assessAshbySnapshot(page(), snapshotShape([snapshotField({'field-id': 'a', active: false})])),
    'invalid-ashby-snapshot',
  )
  assert.equal(requiresFreshReview(page(), page()), false)
})

test('condition with "in" list uses the canonical kebab-case input keys', () => {
  const snapshot = readAshby({
    provider: 'ashby',
    'posting-id': 'posting-2',
    fields: [
      {
        'field-id': 'kind',
        type: 'radio',
        label: 'Kind',
        required: true,
        options: [
          {'option-id': 'a', label: 'A'},
          {'option-id': 'b', label: 'B'},
          {'option-id': 'c', label: 'C'},
        ],
      },
      {'field-id': 'detail', type: 'text', label: 'Detail', 'visible-when': {field: 'kind', in: ['b', 'c']}},
    ],
    answers: {kind: 'c'},
  })
  assert.equal(snapshot['posting-id'], 'posting-2')
  const detail = snapshot.fields.find(f => f['field-id'] === 'detail')
  assert.equal(detail.active, true)
  assert.deepEqual(detail['visible-when'], {field: 'kind', in: ['b', 'c']})
})

test('unrequired camelCase and underscore input aliases are not accepted', () => {
  throwsCode(() => readAshby({
    provider: 'ashby',
    postingId: 'posting-2',
    fields: [],
  }), 'invalid-ashby-snapshot')
  throwsCode(() => readAshby({
    provider: 'ashby',
    posting_id: 'posting-2',
    fields: [],
  }), 'invalid-ashby-snapshot')
  throwsCode(() => readAshby(page({fields: [{fieldId: 'a', type: 'text', label: 'A'}]})), 'invalid-ashby-snapshot')
  throwsCode(() => readAshby(page({
    fields: [{
      'field-id': 'kind',
      type: 'select',
      label: 'Kind',
      options: [{optionId: 'a', label: 'A'}],
    }],
  })), 'invalid-ashby-snapshot')
  const withoutFieldId = snapshotField()
  delete withoutFieldId['field-id']
  throwsCode(() => readAshby(snapshotShape([{...withoutFieldId, fieldId: 'a'}])), 'invalid-ashby-snapshot')
})

test('C4: deterministic replay - same synthetic page yields identical snapshots', () => {
  const input = page({answers: {'work-authorization': 'no', 'prior-application': 'yes'}})
  const first = readAshby(input)
  const second = readAshby(structuredClone(input))
  assert.deepEqual(first, second)
  // Input is not mutated.
  assert.deepEqual(input, page({answers: {'work-authorization': 'no', 'prior-application': 'yes'}}))
})
