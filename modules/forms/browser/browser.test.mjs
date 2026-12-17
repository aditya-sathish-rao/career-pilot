import assert from 'node:assert/strict'
import {test} from 'node:test'
import {prefill} from './index.ts'

// Synthetic visible-browser double. Records every call, tracks at most one
// in-flight operation, and lets a test script state changes between ops.
function fakeBrowser({url = 'https://example.test/apply', state = 'ready', fields} = {}) {
  const calls = []
  const values = new Map()
  let inFlight = 0
  let maxInFlight = 0
  const enter = async (label) => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    calls.push(label)
    await Promise.resolve()
    inFlight -= 1
  }
  const browser = {
    calls,
    values,
    url,
    state,
    fields: fields ?? [
      {id: 'name', 'option-ids': []},
      {id: 'country', 'option-ids': ['us', 'ca']},
      {id: 'resume', 'option-ids': []},
    ],
    get maxInFlight() { return maxInFlight },
    async inspect() {
      await enter('inspect')
      return {url: browser.url, state: browser.state, fields: browser.fields.map(f => ({...f}))}
    },
    async fill(fieldId, value) {
      await enter(`fill:${fieldId}`)
      values.set(fieldId, value)
    },
    async upload(fieldId, file) {
      await enter(`upload:${fieldId}`)
      values.set(fieldId, file.sha256)
    },
    async readValue(fieldId) {
      await enter(`read:${fieldId}`)
      return values.get(fieldId) ?? null
    },
  }
  return browser
}

const SHA = 'a'.repeat(64)
function plan(operations) {
  return {
    'expected-url': 'https://example.test/apply',
    'expected-fields': [
      {'field-id': 'name', 'option-ids': []},
      {'field-id': 'country', 'option-ids': ['us', 'ca']},
      {'field-id': 'resume', 'option-ids': []},
    ],
    operations,
  }
}
const fillPlan = () => plan([
  {kind: 'fill', 'field-id': 'name', value: 'Ada Synthetic'},
  {kind: 'fill', 'field-id': 'country', value: 'us'},
  {kind: 'upload', 'field-id': 'resume', file: {name: 'resume.pdf', sha256: SHA}},
])

test('C1 drives one operation at a time and reads back every assigned value', async () => {
  const browser = fakeBrowser()
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'filled')
  assert.deepEqual(result.applied, [
    {kind: 'fill', 'field-id': 'name', value: 'Ada Synthetic'},
    {kind: 'fill', 'field-id': 'country', value: 'us'},
    {kind: 'upload', 'field-id': 'resume', file: {name: 'resume.pdf', sha256: SHA}},
  ])
  assert.deepEqual(result['read-back'], [
    {'field-id': 'name', value: 'Ada Synthetic'},
    {'field-id': 'country', value: 'us'},
    {'field-id': 'resume', value: SHA},
  ])
  // inspect -> apply -> read back, strictly sequential, never concurrent.
  assert.deepEqual(browser.calls, [
    'inspect', 'fill:name', 'read:name',
    'inspect', 'fill:country', 'read:country',
    'inspect', 'upload:resume', 'read:resume',
  ])
  assert.equal(browser.maxInFlight, 1)
})

test('C1 opposite: empty plan fills nothing and does not touch the browser', async () => {
  const browser = fakeBrowser()
  const result = await prefill(plan([]), browser)
  assert.deepEqual(result, {status: 'filled', applied: [], 'read-back': []})
  assert.deepEqual(browser.calls, [])
})

const stopCases = [
  ['login', 'login', 'login-required'],
  ['challenge', 'challenge', 'challenge-required'],
  ['attestation', 'attestation', 'challenge-required'],
]
for (const [label, state, code] of stopCases) {
  test(`C2 ${label} before the first operation stops without retry`, async () => {
    const browser = fakeBrowser({state})
    const result = await prefill(fillPlan(), browser)
    assert.equal(result.status, 'stopped')
    assert.equal(result.code, code)
    assert.deepEqual(result.applied, [])
    assert.deepEqual(browser.calls, ['inspect']) // one inspect, no fill, no retry
  })
}

test('C2 login appearing mid-plan stops after verified ops, no retry of the blocked op', async () => {
  const browser = fakeBrowser()
  const realFill = browser.fill.bind(browser)
  browser.fill = async (...args) => {
    await realFill(...args)
    browser.state = 'login'
  }
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'login-required')
  assert.deepEqual(result.applied.map(op => op['field-id']), ['name'])
  assert.equal(browser.calls.filter(c => c === 'fill:country').length, 0)
  assert.equal(browser.calls.filter(c => c === 'inspect').length, 2)
})

test('C2 navigation (url changed) stops without retry', async () => {
  const browser = fakeBrowser()
  const realFill = browser.fill.bind(browser)
  browser.fill = async (...args) => {
    await realFill(...args)
    browser.url = 'https://example.test/other'
  }
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'navigation-changed')
  assert.deepEqual(result.applied.map(op => op['field-id']), ['name'])
})

test('C3 drift: changed option set stops before applying further operations', async () => {
  const browser = fakeBrowser()
  const realFill = browser.fill.bind(browser)
  browser.fill = async (...args) => {
    await realFill(...args)
    browser.fields = browser.fields.map(f =>
      f.id === 'country' ? {...f, 'option-ids': ['us', 'mx']} : f)
  }
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'form-drift')
  assert.equal(result['failed-field-id'], 'country')
  assert.deepEqual(result.applied.map(op => op['field-id']), ['name'])
  assert.equal(browser.calls.includes('fill:country'), false)
})

test('C3 drift: a field disappearing from the snapshot stops', async () => {
  const browser = fakeBrowser({fields: [{id: 'name', 'option-ids': []}]})
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'form-drift')
  assert.deepEqual(browser.calls, ['inspect'])
})

test('C1/C3 read-back mismatch stops and does not count the field as applied', async () => {
  const browser = fakeBrowser()
  const realRead = browser.readValue.bind(browser)
  browser.readValue = async (fieldId) => {
    const value = await realRead(fieldId)
    return fieldId === 'country' ? 'ca' : value
  }
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'read-back-mismatch')
  assert.equal(result['failed-field-id'], 'country')
  assert.deepEqual(result.applied.map(op => op['field-id']), ['name'])
})

const refused = [
  ['submit kind', plan([{kind: 'submit', 'field-id': 'name'}]), 'unsupported-operation'],
  ['click kind', plan([{kind: 'click', 'field-id': 'name'}]), 'unsupported-operation'],
  ['navigate kind', plan([{kind: 'navigate', url: 'https://example.test/x'}]), 'unsupported-operation'],
  ['unknown kind', plan([{kind: 'type', 'field-id': 'name', value: 'x'}]), 'unsupported-operation'],
  ['extra field on fill', plan([{kind: 'fill', 'field-id': 'name', value: 'x', submit: true}]), 'invalid-plan'],
  ['non-string value', plan([{kind: 'fill', 'field-id': 'name', value: 42}]), 'invalid-plan'],
  ['missing field-id', plan([{kind: 'fill', value: 'x'}]), 'invalid-plan'],
  ['malformed upload hash', plan([{kind: 'upload', 'field-id': 'resume', file: {name: 'r.pdf', sha256: 'nope'}}]), 'invalid-plan'],
  ['upload without file name', plan([{kind: 'upload', 'field-id': 'resume', file: {sha256: SHA}}]), 'invalid-plan'],
  ['duplicate field operation', plan([
    {kind: 'fill', 'field-id': 'name', value: 'a'},
    {kind: 'fill', 'field-id': 'name', value: 'b'},
  ]), 'invalid-plan'],
  ['operation field outside expected-fields', plan([{kind: 'fill', 'field-id': 'ssn', value: 'x'}]), 'invalid-plan'],
  ['operations not an array', {'expected-url': 'https://example.test/apply', 'expected-fields': [], operations: {}}, 'invalid-plan'],
  ['missing expected fields', {'expected-url': 'https://example.test/apply', operations: []}, 'invalid-plan'],
  ['null plan', null, 'invalid-plan'],
]
for (const [label, badPlan, code] of refused) {
  test(`C4 refused before any browser call: ${label}`, async () => {
    const browser = fakeBrowser()
    const result = await prefill(badPlan, browser)
    assert.equal(result.status, 'stopped')
    assert.equal(result.code, code, label)
    assert.deepEqual(result.applied, [])
    assert.deepEqual(browser.calls, [])
  })
}

const malformedSnapshots = [
  ['fields null', {url: 'https://example.test/apply', state: 'ready', fields: null}],
  ['non-record field', {url: 'https://example.test/apply', state: 'ready', fields: [null]}],
  ['non-string field id', {url: 'https://example.test/apply', state: 'ready', fields: [{id: 1}]}],
  ['option-ids string', {url: 'https://example.test/apply', state: 'ready', fields: [{id: 'name', 'option-ids': 'us'}]}],
  ['option-ids null', {url: 'https://example.test/apply', state: 'ready', fields: [{id: 'name', 'option-ids': null}]}],
  ['duplicate field ids', {url: 'https://example.test/apply', state: 'ready', fields: [{id: 'name'}, {id: 'name'}]}],
]
for (const [label, snapshot] of malformedSnapshots) {
  test(`C3 malformed snapshot is reported as invalid-snapshot: ${label}`, async () => {
    const browser = fakeBrowser()
    browser.inspect = async () => { browser.calls.push('inspect'); return snapshot }
    const result = await prefill(plan([{kind: 'fill', 'field-id': 'name', value: 'Ada Synthetic'}]), browser)
    assert.equal(result.status, 'stopped')
    assert.equal(result.code, 'invalid-snapshot', label)
    assert.deepEqual(result.applied, [])
    assert.deepEqual(browser.calls, ['inspect'])
  })
}

test('C3 absent option-ids on a snapshot field defaults to an empty option set', async () => {
  const browser = fakeBrowser({fields: [{id: 'name'}, {id: 'country', 'option-ids': ['us', 'ca']}, {id: 'resume'}]})
  const result = await prefill(plan([{kind: 'fill', 'field-id': 'name', value: 'Ada Synthetic'}]), browser)
  assert.equal(result.status, 'filled')
  assert.deepEqual(result.applied, [{kind: 'fill', 'field-id': 'name', value: 'Ada Synthetic'}])
})

test('C4 browser failure is reported once, never retried', async () => {
  const browser = fakeBrowser()
  let fills = 0
  browser.fill = async () => { fills += 1; throw new Error('element detached') }
  const result = await prefill(fillPlan(), browser)
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'browser-error')
  assert.equal(result['failed-field-id'], 'name')
  assert.equal(fills, 1)
})

test('C4 missing browser port methods are refused before any operation', async () => {
  const result = await prefill(fillPlan(), {inspect: async () => ({})})
  assert.equal(result.status, 'stopped')
  assert.equal(result.code, 'invalid-browser')
  assert.deepEqual(result.applied, [])
})

test('C4 deterministic replay: same plan and same double script give identical result and calls', async () => {
  const run = async () => {
    const browser = fakeBrowser()
    const result = await prefill(fillPlan(), browser)
    return {result, calls: [...browser.calls], values: [...browser.values.entries()]}
  }
  assert.deepEqual(await run(), await run())
})
