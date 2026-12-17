import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {parseForm, digestForm, canonicalJson} from './index.ts'

const dir = new URL('./fixtures/', import.meta.url)
const fixture = name => JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
function codeOf(fn) {
  try { fn() } catch (e) { return e.code }
  return null
}
const clone = v => JSON.parse(JSON.stringify(v))
const valid = () => clone(fixture('greenhouse.positive.json'))

test('C1: parseForm accepts positive provider fixtures with stable identity, types, conditions and options', () => {
  for (const name of ['greenhouse.positive.json', 'lever.positive.json', 'ashby.positive.json', 'unsupported-optional.positive.json']) {
    const parsed = parseForm(fixture(name))
    assert.equal(parsed['schema-version'], 1, name)
    assert.ok(parsed.fields.length > 0, name)
    for (const f of parsed.fields) {
      assert.equal(typeof f.id, 'string', name)
      assert.ok(f.id.length > 0, name)
      assert.equal(typeof f.label, 'string', name)
      assert.equal(typeof f.required, 'boolean', name)
      assert.ok(Array.isArray(f.options), name)
    }
  }
  const gh = parseForm(valid())
  assert.equal(gh.provider, 'greenhouse')
  assert.deepEqual(gh.fields.map(f => f.id), ['full-name', 'resume', 'work-authorization', 'sponsorship'])
  assert.deepEqual(gh.fields[2].options, [
    {id: 'yes', label: 'Yes'},
    {id: 'no', label: 'No'},
  ])
  assert.deepEqual(gh.fields[3]['visible-when'], {'field-id': 'work-authorization', 'option-id': 'yes'})
  assert.equal(gh.fields[3].required, true)
  // replay: deterministic, fresh objects, input untouched
  const input = valid()
  const before = clone(input)
  const a = parseForm(input)
  assert.deepEqual(input, before)
  assert.deepEqual(parseForm(clone(input)), a)
  assert.notEqual(a.fields, input.fields)
})

test('C2: duplicate field IDs and duplicate option IDs stop with stable codes', () => {
  const dupField = valid()
  dupField.fields.push(clone(dupField.fields[0]))
  assert.equal(codeOf(() => parseForm(dupField)), 'duplicate-field-id')
  const dupOption = valid()
  dupOption.fields[2].options.push({id: 'yes', label: 'Yes again'})
  assert.equal(codeOf(() => parseForm(dupOption)), 'duplicate-option-id')
  // opposite: same label with different IDs is fine (identity is the ID, not the label)
  const sameLabel = valid()
  sameLabel.fields[2].options[1].label = 'Yes'
  assert.equal(parseForm(sameLabel).fields[2].options.length, 2)
})

test('C3: unsupported required field types stop; unsupported optional types are preserved, never coerced', () => {
  const req = valid()
  req.fields[0].type = 'signature'
  assert.equal(codeOf(() => parseForm(req)), 'unsupported-required-field')
  const opt = valid()
  opt.fields[0].type = 'signature'
  opt.fields[0].required = false
  const parsed = parseForm(opt)
  assert.equal(parsed.fields[0].type, 'signature')
  assert.equal(parsed.fields[0].required, false)
  // unknown type with non-boolean required still fails as invalid-record, not coerced
  const bad = valid()
  bad.fields[0].type = 'signature'
  bad.fields[0].required = 'yes'
  assert.equal(codeOf(() => parseForm(bad)), 'invalid-record')
})

test('C4: extra/unknown fields rejected at every level; bad shapes and versions rejected', () => {
  const cases = [
    ['top', s => { s.extra = 1 }, 'extra-field'],
    ['field', s => { s.fields[0].hint = 'x' }, 'extra-field'],
    ['option', s => { s.fields[2].options[0].points = 1 }, 'extra-field'],
    ['visible-when', s => { s.fields[3]['visible-when'].op = 'eq' }, 'extra-field'],
    ['missing label', s => { delete s.fields[0].label }, 'invalid-record'],
    ['empty id', s => { s.fields[0].id = '' }, 'invalid-record'],
    ['required not boolean', s => { s.fields[0].required = 1 }, 'invalid-record'],
    ['unknown provider', s => { s.provider = 'workday' }, 'unsupported-provider'],
    ['schema v2', s => { s['schema-version'] = 2 }, 'unknown-schema-version'],
    ['schema missing', s => { delete s['schema-version'] }, 'invalid-record'],
    ['schema non-integer', s => { s['schema-version'] = 1.5 }, 'invalid-record'],
    ['choice without options', s => { s.fields[2].options = [] }, 'invalid-record'],
    ['text with options', s => { s.fields[0].options = [{id: 'a', label: 'A'}] }, 'invalid-record'],
    ['options not array', s => { s.fields[0].options = 'x' }, 'invalid-record'],
    ['dangling visible field', s => { s.fields[3]['visible-when'] = {'field-id': 'nope', 'option-id': 'yes'} }, 'dangling-field-id'],
    ['dangling visible option', s => { s.fields[3]['visible-when'] = {'field-id': 'work-authorization', 'option-id': 'maybe'} }, 'dangling-option-id'],
    ['self visible', s => { s.fields[2]['visible-when'] = {'field-id': 'work-authorization', 'option-id': 'yes'} }, 'invalid-record'],
    ['empty fields ok opposite', s => {}, null],
  ]
  for (const [label, mutate, expected] of cases) {
    const s = valid()
    mutate(s)
    if (expected === null) {
      assert.doesNotThrow(() => parseForm(s), label)
    } else {
      assert.equal(codeOf(() => parseForm(s)), expected, label)
    }
  }
  assert.equal(codeOf(() => parseForm(null)), 'invalid-record')
  assert.equal(codeOf(() => parseForm([])), 'invalid-record')
  assert.equal(codeOf(() => parseForm('x')), 'invalid-record')
})

test('C4: sparse arrays are rejected at every snapshot and canonical boundary', () => {
  const sparseOptions = valid()
  sparseOptions.fields[2].options = new Array(2)
  assert.equal(codeOf(() => parseForm(sparseOptions)), 'invalid-record')
  const sparseFields = valid()
  sparseFields.fields = new Array(2)
  assert.equal(codeOf(() => parseForm(sparseFields)), 'invalid-record')
  assert.equal(codeOf(() => canonicalJson(new Array(1))), 'unsupported-value')
  const partial = new Array(3)
  partial[0] = 1
  partial[2] = 2
  assert.equal(codeOf(() => canonicalJson(partial)), 'unsupported-value')
  assert.equal(canonicalJson([1, 2]), '[1,2]')
})

test('C4: canonicalJson accepts only JSON primitives, arrays and plain records', () => {
  for (const value of [new Date(0), new Map([['a', 1]]), new Set([1]), new Uint8Array([1])]) {
    assert.equal(codeOf(() => canonicalJson(value)), 'unsupported-value')
  }
  const nullProto = Object.assign(Object.create(null), {b: 1, a: 2})
  assert.equal(canonicalJson(nullProto), '{"a":2,"b":1}')
  assert.equal(canonicalJson({b: [1, 2], a: 'x'}), '{"a":"x","b":[1,2]}')
})

test('C4: visible-when cycle stops', () => {
  const s = valid()
  s.fields[2]['visible-when'] = {'field-id': 'sponsorship', 'option-id': 'yes'}
  s.fields[3].options = [{id: 'yes', label: 'Yes'}, {id: 'no', label: 'No'}]
  assert.equal(codeOf(() => parseForm(s)), 'invalid-record')
})

test('C1/C4: digestForm is deterministic and key-order independent', () => {
  const s = valid()
  const reordered = JSON.parse('{"fields":' + JSON.stringify(s.fields) + ',"job-id":"job-gh-1","provider":"greenhouse","schema-version":1}')
  assert.equal(digestForm(s), digestForm(reordered))
  assert.match(digestForm(s), /^[0-9a-f]{64}$/)
  const changed = valid()
  changed.fields[0].label = 'Legal name'
  assert.notEqual(digestForm(changed), digestForm(s))
  assert.equal(codeOf(() => canonicalJson({n: 1.5})), 'unsupported-value')
})

test('fixtures: every published fixture parses or rejects as labelled', () => {
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue
    const fx = fixture(name)
    if (name.includes('.positive.')) {
      assert.doesNotThrow(() => parseForm(fx), name)
    } else {
      assert.ok(name.includes('.negative'), name)
      assert.equal(codeOf(() => parseForm(fx.record)), fx['expected-code'], name)
    }
  }
})
