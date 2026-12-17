import assert from 'node:assert/strict'
import {test} from 'node:test'
import {planFill} from './index.ts'

const PDF_SHA = 'b'.repeat(64)
const OTHER_SHA = 'c'.repeat(64)

function snapshot() {
  return {
    'schema-version': 1,
    provider: 'greenhouse',
    'job-id': 'job-1',
    fields: [
      {id: 'full-name', type: 'text', label: 'Full name', required: true, 'visible-when': null, options: []},
      {id: 'resume', type: 'file', label: 'Resume', required: true, 'visible-when': null, options: []},
      {id: 'work-auth', type: 'radio', label: 'Authorized?', required: true, 'visible-when': null, options: [{id: 'yes', label: 'Yes'}, {id: 'no', label: 'No'}]},
      {id: 'sponsorship', type: 'select', label: 'Sponsorship?', required: true, 'visible-when': {'field-id': 'work-auth', 'option-id': 'yes'}, options: [{id: 'yes', label: 'Yes'}, {id: 'no', label: 'No'}]},
      {id: 'agree', type: 'checkbox', label: 'Agree', required: false, 'visible-when': null, options: []},
      {id: 'nickname', type: 'text', label: 'Nickname', required: false, 'visible-when': null, options: []},
      {id: 'send', type: 'submit', label: 'Submit application', required: false, 'visible-when': null, options: []},
    ],
  }
}

function kit(answers) {
  return {
    'schema-version': 2,
    'job-id': 'job-1',
    'pdf-sha256': PDF_SHA,
    facts: [{id: 'fact-1', text: 'Synthetic approved fact.'}],
    requirements: {status: 'ready', items: [{id: 'req-1', 'source-range': {start: 0, end: 3}, text: 'Rust', required: true}]},
    selection: {status: 'ready', items: [{'requirement-id': 'req-1', 'fact-ids': ['fact-1'], gaps: []}]},
    draft: {status: 'ready', claims: [{text: 'Synthetic claim.', 'fact-ids': ['fact-1']}]},
    answers: {status: 'ready', answers},
  }
}

function approved(value, fieldId) {
  return {'field-id': fieldId, value, source: 'fact-1', 'owner-decision': 'approved'}
}

function goodKit() {
  return kit([
    approved('Ada Synthetic', 'full-name'),
    approved('yes', 'work-auth'),
    approved('no', 'sponsorship'),
    approved('true', 'agree'),
  ])
}

function assertCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, code)
    return true
  })
}

test('C1 emits only approved assignments and the kit file hash, in snapshot order', () => {
  const plan = planFill(snapshot(), goodKit())
  assert.equal(plan['job-id'], 'job-1')
  assert.equal(plan.provider, 'greenhouse')
  assert.equal(plan['file-sha256'], PDF_SHA)
  assert.deepEqual(plan.operations, [
    {kind: 'fill', 'field-id': 'full-name', value: 'Ada Synthetic'},
    {kind: 'upload', 'field-id': 'resume', 'file-sha256': PDF_SHA},
    {kind: 'fill', 'field-id': 'work-auth', value: 'yes'},
    {kind: 'fill', 'field-id': 'sponsorship', value: 'no'},
    {kind: 'fill', 'field-id': 'agree', value: 'true'},
  ])
  // No operation targets the unanswered optional field or the submit field.
  assert.ok(!plan.operations.some(op => op['field-id'] === 'nickname' || op['field-id'] === 'send'))
  assert.ok(!plan.operations.some(op => op.kind === 'submit'))
  assert.deepEqual(plan['expected-fields'], [
    {'field-id': 'full-name', 'option-ids': []},
    {'field-id': 'resume', 'option-ids': []},
    {'field-id': 'work-auth', 'option-ids': ['yes', 'no']},
    {'field-id': 'sponsorship', 'option-ids': ['yes', 'no']},
    {'field-id': 'agree', 'option-ids': []},
    {'field-id': 'nickname', 'option-ids': []},
    {'field-id': 'send', 'option-ids': []},
  ])
})

test('C1 opposite: a missing approved answer is omitted, never invented', () => {
  const plan = planFill(snapshot(), kit([approved('yes', 'work-auth')]))
  assert.deepEqual(plan.operations, [
    {kind: 'upload', 'field-id': 'resume', 'file-sha256': PDF_SHA},
    {kind: 'fill', 'field-id': 'work-auth', value: 'yes'},
  ])
})

test('C1 hidden conditional field is not planned when its condition is not selected', () => {
  const plan = planFill(snapshot(), kit([approved('no', 'work-auth'), approved('Ada Synthetic', 'full-name')]))
  assert.deepEqual(plan.operations.map(op => op['field-id']), ['full-name', 'resume', 'work-auth'])
})

const unapprovedCases = [
  ['needs-owner answer', () => kit([
    {'field-id': 'full-name', value: 'Ada Synthetic', source: 'fact-1', 'owner-decision': 'needs-owner'},
  ]), 'unapproved-value'],
  ['choice value that is not a snapshot option id', () => kit([
    approved('maybe', 'work-auth'),
  ]), 'unapproved-value'],
  ['checkbox value outside true/false', () => kit([
    approved('yes', 'agree'),
  ]), 'unapproved-value'],
  ['answer for a field absent from the snapshot', () => kit([
    approved('ghost', 'no-such-field'),
  ]), 'unknown-field'],
  ['text answer targeting a file field instead of its hash', () => kit([
    approved('resume.pdf', 'resume'),
  ]), 'unapproved-value'],
  ['approved answer targeting a field hidden by its visible-when', () => kit([
    approved('no', 'work-auth'),
    approved('yes', 'sponsorship'),
  ]), 'field-not-visible'],
  ['held answers stage', () => {
    const held = goodKit()
    held.answers = {status: 'held', reasons: [{code: 'needs-owner', message: 'Review pending.'}]}
    return held
  }, 'kit-not-ready'],
  ['kit job-id differs from snapshot job-id', () => {
    const other = goodKit()
    other['job-id'] = 'job-2'
    return other
  }, 'job-id-mismatch'],
]
for (const [label, makeKit, code] of unapprovedCases) {
  test(`C2 rejects ${label} with ${code}`, () => {
    assertCode(() => planFill(snapshot(), makeKit()), code)
  })
}

test('C3 rejects an approved answer that targets a submit field', () => {
  assertCode(
    () => planFill(snapshot(), kit([approved('Send', 'send')])),
    'submission-action-rejected',
  )
})

test('C3 proposed mode accepts only assignments identical to approved ones', () => {
  const plan = planFill(snapshot(), goodKit(), [
    {kind: 'fill', 'field-id': 'work-auth', value: 'yes'},
    {kind: 'upload', 'field-id': 'resume', 'file-sha256': PDF_SHA},
  ])
  assert.deepEqual(plan.operations, [
    {kind: 'upload', 'field-id': 'resume', 'file-sha256': PDF_SHA},
    {kind: 'fill', 'field-id': 'work-auth', value: 'yes'},
  ])
})

const proposedCases = [
  ['a proposed value different from the approved value',
    [{kind: 'fill', 'field-id': 'full-name', value: 'Mallory Synthetic'}], 'unapproved-value'],
  ['a proposed fill with no approved answer',
    [{kind: 'fill', 'field-id': 'nickname', value: 'Ada'}], 'unapproved-value'],
  ['a proposed upload hash different from the kit PDF hash',
    [{kind: 'upload', 'field-id': 'resume', 'file-sha256': OTHER_SHA}], 'unapproved-value'],
  ['a proposed upload targeting a non-file field',
    [{kind: 'upload', 'field-id': 'full-name', 'file-sha256': PDF_SHA}], 'unapproved-value'],
  ['a submit operation',
    [{kind: 'submit', 'field-id': 'full-name'}], 'submission-action-rejected'],
  ['a submit-application operation',
    [{kind: 'submit-application'}], 'submission-action-rejected'],
  ['a proposed fill targeting a submit field',
    [{kind: 'fill', 'field-id': 'send', value: 'Send'}], 'submission-action-rejected'],
  ['a navigate operation',
    [{kind: 'navigate', 'field-id': 'full-name'}], 'unsupported-operation'],
  ['a fill operation missing its value',
    [{kind: 'fill', 'field-id': 'full-name'}], 'invalid-proposed-operation'],
  ['a fill operation with an extra key',
    [{kind: 'fill', 'field-id': 'full-name', value: 'Ada Synthetic', action: 'submit'}], 'invalid-proposed-operation'],
  ['two proposed operations for one field',
    [
      {kind: 'fill', 'field-id': 'full-name', value: 'Ada Synthetic'},
      {kind: 'fill', 'field-id': 'full-name', value: 'Ada Synthetic'},
    ], 'duplicate-field-assignment'],
]
for (const [label, proposed, code] of proposedCases) {
  test(`C2/C3 proposed mode rejects ${label} with ${code}`, () => {
    assertCode(() => planFill(snapshot(), goodKit(), proposed), code)
  })
}

test('C4 replay is deterministic and inputs are never mutated', () => {
  const snap = snapshot()
  const approvedKit = goodKit()
  const before = JSON.stringify({snap, approvedKit})
  const first = planFill(snap, approvedKit)
  const second = planFill(snap, approvedKit)
  assert.deepEqual(first, second)
  assert.notEqual(first, second)
  assert.equal(JSON.stringify({snap, approvedKit}), before)
})

test('C4 proposed order does not change the emitted snapshot order', () => {
  const forward = planFill(snapshot(), goodKit(), [
    {kind: 'fill', 'field-id': 'full-name', value: 'Ada Synthetic'},
    {kind: 'fill', 'field-id': 'agree', value: 'true'},
  ])
  const reversed = planFill(snapshot(), goodKit(), [
    {kind: 'fill', 'field-id': 'agree', value: 'true'},
    {kind: 'fill', 'field-id': 'full-name', value: 'Ada Synthetic'},
  ])
  assert.deepEqual(reversed, forward)
  assert.deepEqual(forward.operations.map(op => op['field-id']), ['full-name', 'agree'])
})

test('boundary validation is reused: malformed snapshot and kit surface their stable codes', () => {
  const badSnap = snapshot()
  badSnap.fields.push({...badSnap.fields[0]})
  assertCode(() => planFill(badSnap, goodKit()), 'duplicate-field-id')
  const badKit = goodKit()
  badKit['schema-version'] = 99
  assertCode(() => planFill(snapshot(), badKit), 'unknown-schema-version')
})
