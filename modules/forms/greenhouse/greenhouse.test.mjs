import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readGreenhouse} from './index.ts'

// Synthetic Greenhouse apply page. No live browser, no network.
function basePage() {
  return {
    posting: {id: 48151623, title: 'Software Engineer', company: 'Acme'},
    fields: [
      {id: 'first_name', label: 'First name', type: 'text', required: true},
      {id: 'email', label: 'Email', type: 'text', required: true},
    ],
    questions: [
      {
        id: 7001,
        label: 'Are you authorized to work in the US?',
        required: true,
        fields: [
          {
            name: 'question_7001',
            type: 'select',
            values: [
              {value: 'yes', label: 'Yes'},
              {value: 'no', label: 'No'},
            ],
          },
        ],
      },
      {
        id: 7002,
        label: 'Years of experience',
        required: false,
        visibleWhen: {questionId: 7001, value: 'yes'},
        fields: [
          {
            name: 'question_7002',
            type: 'short_text',
            values: [],
          },
        ],
      },
    ],
    uploads: [
      {id: 'resume', label: 'Resume', required: true, accept: ['PDF', '.pdf', 'docx']},
      {id: 'cover_letter', label: 'Cover letter', required: false, accept: ['pdf']},
    ],
  }
}

async function assertRejectsCode(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    return true
  })
}

test('normalizes standard fields, custom questions and uploads into a snapshot', async () => {
  const snapshot = await readGreenhouse(basePage())
  assert.deepEqual(snapshot, {
    provider: 'greenhouse',
    'posting-id': '48151623',
    fields: [
      {'field-id': 'first_name', kind: 'standard', type: 'text', label: 'First name', required: true, options: [], 'visible-when': null},
      {'field-id': 'email', kind: 'standard', type: 'text', label: 'Email', required: true, options: [], 'visible-when': null},
      {
        'field-id': 'question_7001', kind: 'custom-question', type: 'select',
        label: 'Are you authorized to work in the US?', required: true,
        options: [
          {'option-id': 'yes', label: 'Yes'},
          {'option-id': 'no', label: 'No'},
        ],
        'visible-when': null,
      },
      {
        'field-id': 'question_7002', kind: 'custom-question', type: 'text',
        label: 'Years of experience', required: false, options: [],
        'visible-when': {'field-id': 'question_7001', 'option-id': 'yes'},
      },
      {
        'field-id': 'resume', kind: 'upload', type: 'file', label: 'Resume', required: true,
        options: [], 'visible-when': null, accept: ['.pdf', '.docx'],
      },
      {
        'field-id': 'cover_letter', kind: 'upload', type: 'file', label: 'Cover letter', required: false,
        options: [], 'visible-when': null, accept: ['.pdf'],
      },
    ],
  })
})

test('rejects changed option IDs despite identical labels', async () => {
  const before = await readGreenhouse(basePage())
  const drifted = basePage()
  // Same labels, different provider option IDs.
  drifted.questions[0].fields[0].values = [
    {value: 'y_98231', label: 'Yes'},
    {value: 'n_98231', label: 'No'},
  ]
  drifted.questions[1].visibleWhen = {questionId: 7001, value: 'y_98231'}
  await assertRejectsCode(readGreenhouse(drifted, {expected: before}), 'option-id-changed')
})

test('replay of the identical page against its own snapshot passes deterministically', async () => {
  const first = await readGreenhouse(basePage())
  const second = await readGreenhouse(basePage(), {expected: first})
  assert.deepEqual(second, first)
})

test('rejects a changed label for an unchanged option ID', async () => {
  const before = await readGreenhouse(basePage())
  const drifted = basePage()
  drifted.questions[0].fields[0].values[0] = {value: 'yes', label: 'Affirmative'}
  await assertRejectsCode(readGreenhouse(drifted, {expected: before}), 'option-label-changed')
})

test('rejects snapshot drift against the expected snapshot', async () => {
  const before = await readGreenhouse(basePage())
  const cases = [
    page => { page.posting.id = 999 }, // different posting
    page => { page.fields.pop() }, // field removed
    page => { page.questions[0].required = false }, // required flag changed
    page => { page.fields[0].label = 'Given name' }, // field label changed
  ]
  for (const mutate of cases) {
    const drifted = basePage()
    mutate(drifted)
    await assertRejectsCode(readGreenhouse(drifted, {expected: before}), 'snapshot-drift')
  }
})

test('uses an injected reader and replays identically', async () => {
  let calls = 0
  const reader = async () => {
    calls += 1
    return basePage()
  }
  const first = await readGreenhouse(reader)
  const second = await readGreenhouse(reader, {expected: first})
  assert.deepEqual(second, first)
  assert.equal(calls, 2)
})

test('merges an upload listed both as a file field and in uploads', async () => {
  const page = basePage()
  page.fields.push({id: 'resume', label: 'Resume', type: 'file', required: true, accept: ['pdf']})
  const snapshot = await readGreenhouse(page)
  const resumes = snapshot.fields.filter(field => field['field-id'] === 'resume')
  assert.equal(resumes.length, 1)
  assert.deepEqual(resumes[0].accept, ['.pdf', '.docx'])
})

test('validates a duplicate upload entry before merging it', async () => {
  const page = basePage()
  page.fields.push({id: 'resume', label: 'Resume', type: 'file', required: true, accept: ['pdf']})
  page.uploads[0].required = 'yes'
  await assertRejectsCode(readGreenhouse(page), 'invalid-page')

  const badLabel = basePage()
  badLabel.fields.push({id: 'resume', label: 'Resume', type: 'file', required: true, accept: ['pdf']})
  badLabel.uploads[0].label = 123
  await assertRejectsCode(readGreenhouse(badLabel), 'invalid-page')
})

test('rejects kind drift between standard fields and question sub-fields', async () => {
  const before = await readGreenhouse({posting: {id: 1}, fields: [{id: 'x', label: 'X', type: 'text'}]})
  const drifted = {posting: {id: 1}, questions: [{id: 9, label: 'Q?', fields: [{name: 'x', label: 'X', type: 'text'}]}]}
  await assertRejectsCode(readGreenhouse(drifted, {expected: before}), 'snapshot-drift')
})

test('does not inherit the question visibility when a sub-field explicitly sets null', async () => {
  for (const key of ['visibleWhen', 'visible-when']) {
    const page = {
      posting: {id: 1},
      questions: [
        {id: 7001, label: 'Authorized?', fields: [{name: 'question_7001', type: 'select', values: [{value: 'yes', label: 'Yes'}]}]},
        {
          id: 7002,
          label: 'Years of experience',
          visibleWhen: {questionId: 7001, value: 'yes'},
          fields: [{name: 'question_7002', type: 'text', [key]: null}],
        },
      ],
    }
    const snapshot = await readGreenhouse(page)
    assert.equal(snapshot.fields[1]['visible-when'], null, key)
  }
})

test('accepts IDs that collide with Object.prototype names', async () => {
  const page = {
    posting: {id: 1},
    fields: [{id: 'constructor', label: 'Constructor', type: 'text'}],
    questions: [
      {
        id: 9,
        label: 'Q?',
        fields: [{
          name: 'toString',
          type: 'select',
          values: [{value: 'constructor', label: 'One'}, {value: '__proto__', label: 'Two'}],
        }],
      },
    ],
  }
  const snapshot = await readGreenhouse(page)
  assert.deepEqual(snapshot.fields.map(field => field['field-id']), ['constructor', 'toString'])
  assert.deepEqual(snapshot.fields[1].options.map(option => option['option-id']), ['constructor', '__proto__'])
  assert.deepEqual(await readGreenhouse(page, {expected: snapshot}), snapshot)

  const duplicateField = {...page, fields: [{id: 'constructor', label: 'A', type: 'text'}, {id: 'constructor', label: 'B', type: 'text'}]}
  await assertRejectsCode(readGreenhouse(duplicateField), 'duplicate-field-id')
  const duplicateOption = {
    posting: {id: 1},
    questions: [{id: 9, label: 'Q?', fields: [{name: 'q', type: 'select', values: [{value: 'toString', label: 'A'}, {value: 'toString', label: 'B'}]}]}],
  }
  await assertRejectsCode(readGreenhouse(duplicateOption), 'duplicate-option-id')
})

test('rejects malformed pages with stable codes', async () => {
  const cases = [
    ['null page', null, 'invalid-page'],
    ['array page', [], 'invalid-page'],
    ['missing posting id', {fields: []}, 'invalid-page'],
    ['question without id', {...basePage(), questions: [{label: 'Q?', fields: [{name: 'q', type: 'text'}]}]}, 'invalid-page'],
    ['question without label', {...basePage(), questions: [{id: 1, fields: [{name: 'q', type: 'text'}]}]}, 'invalid-page'],
    ['option without value', {...basePage(), questions: [{id: 1, label: 'Q?', fields: [{name: 'q', type: 'select', values: [{label: 'Yes'}]}]}]}, 'invalid-page'],
    ['option without label', {...basePage(), questions: [{id: 1, label: 'Q?', fields: [{name: 'q', type: 'select', values: [{value: 'yes'}]}]}]}, 'invalid-page'],
    ['unknown field type', {...basePage(), fields: [{id: 'x', label: 'X', type: 'richtext'}]}, 'invalid-page'],
    ['non-boolean required', {...basePage(), fields: [{id: 'x', label: 'X', type: 'text', required: 'yes'}]}, 'invalid-page'],
    ['dangling visible-when', {...basePage(), questions: [{id: 9, label: 'Q?', visibleWhen: {questionId: 424242, value: 'yes'}, fields: [{name: 'question_9', type: 'text'}]}]}, 'invalid-page'],
    ['duplicate field id', {...basePage(), fields: [{id: 'email', label: 'A', type: 'text'}, {id: 'email', label: 'B', type: 'text'}]}, 'duplicate-field-id'],
    ['duplicate option id', {...basePage(), questions: [{id: 1, label: 'Q?', fields: [{name: 'question_1', type: 'select', values: [{value: 'a', label: 'A'}, {value: 'a', label: 'B'}]}]}]}, 'duplicate-option-id'],
  ]
  for (const [name, page, code] of cases) {
    await assert.rejects(readGreenhouse(page), error => {
      assert.equal(error.code, code, name)
      return true
    })
  }
})

test('rejects a malformed expected snapshot', async () => {
  await assertRejectsCode(readGreenhouse(basePage(), {expected: {provider: 'lever', fields: []}}), 'invalid-expected-snapshot')
  await assertRejectsCode(readGreenhouse(basePage(), {expected: 'nope'}), 'invalid-expected-snapshot')
})
