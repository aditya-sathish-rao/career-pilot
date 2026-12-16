import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {parseKit, parseRequirements, parseSelection, parseDraft, parseAnswers, parseHoldReason, digestKit, canonicalJson} from './index.ts'

const dir = new URL('./fixtures/', import.meta.url)
function fixture(name) {
  return JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
}
function codeOf(fn) {
  try {
    fn()
  } catch (error) {
    return error.code
  }
  return null
}

const validKit = fixture('kit.positive.json')

test('C1: parseKit accepts the valid v2 kit fixture with exact expected fields', () => {
  const parsed = parseKit(validKit)
  assert.equal(parsed['schema-version'], 2)
  assert.equal(parsed['job-id'], 'job-001')
  assert.deepEqual(parsed.facts.map(f => f.id), ['fact-1', 'fact-2'])
  assert.equal(parsed.requirements.status, 'ready')
  assert.deepEqual(parsed.selection.items[0], {'requirement-id': 'req-1', 'fact-ids': ['fact-1'], gaps: []})
  assert.deepEqual(parsed.draft.claims[0], {text: 'Shipped a Rust service in production.', 'fact-ids': ['fact-1']})
  assert.deepEqual(parsed.answers.answers[0], {'field-id': 'field-1', value: 'Rust', source: 'fact-1', 'owner-decision': 'approved'})
  // replay: parsing the same record again yields an identical value
  assert.deepEqual(parseKit(validKit), parsed)
})

test('C1: parseKit rejects extra fields, dangling fact IDs and unknown versions with stable codes', () => {
  const cases = [
    ['kit.negative-extra-field-top.json', 'extra-field'],
    ['kit.negative-extra-field-nested.json', 'extra-field'],
    ['kit.negative-dangling-fact-selection.json', 'dangling-fact-id'],
    ['kit.negative-dangling-fact-draft.json', 'dangling-fact-id'],
    ['kit.negative-dangling-fact-answer.json', 'dangling-fact-id'],
    ['kit.negative-unknown-schema-version.json', 'unknown-schema-version'],
    ['kit.negative-missing-field.json', 'invalid-record'],
    ['kit.negative-wrong-type.json', 'invalid-record'],
    ['kit.negative-duplicate-fact.json', 'invalid-record'],
    ['kit.negative-dangling-requirement.json', 'dangling-requirement-id'],
  ]
  for (const [name, expected] of cases) {
    const fx = fixture(name)
    assert.equal(codeOf(() => parseKit(fx.record ?? fx)), expected, name)
  }
})

test('C1: parseKit rejects dangling requirement-id even when requirements are held', () => {
  const kit = JSON.parse(JSON.stringify(validKit))
  kit.requirements = {status: 'held', reasons: [{code: 'blocked', message: 'Requirements held'}]}
  kit.selection = {status: 'ready', items: [{'requirement-id': 'req-bogus', 'fact-ids': ['fact-1'], gaps: []}]}
  assert.equal(codeOf(() => parseKit(kit)), 'dangling-requirement-id')
})

test('C3: every published stage fixture pair parses or rejects as labelled', () => {
  const parsers = {requirements: parseRequirements, selection: parseSelection, draft: parseDraft, answers: parseAnswers}
  for (const name of readdirSync(dir).sort()) {
    if (!name.includes('.positive.') && !name.includes('.negative.')) continue
    if (name.startsWith('kit.') || name.startsWith('hold-reason.')) continue
    const fx = fixture(name)
    const [stage, kind] = name.split('.')
    const parse = parsers[stage]
    assert.ok(parse, name)
    const record = fx.record ?? fx
    const ctx = fx.context ?? undefined
    if (kind === 'positive' || kind === 'held') {
      const out = ctx ? parse(record, ctx) : parse(record)
      assert.equal(out.status, record.status, name)
    } else {
      assert.equal(codeOf(() => (ctx ? parse(record, ctx) : parse(record))), fx['expected-code'], name)
    }
  }
})

test('C3: hold reason has a stable code plus a display message', () => {
  const reason = parseHoldReason(fixture('hold-reason.positive.json'))
  assert.equal(reason.code, 'missing-mandatory-tenure')
  assert.equal(typeof reason.message, 'string')
  assert.ok(reason.message.length > 0)
})

test('C4: each stage result is discriminated ready or held and unsupported values are rejected', () => {
  const held = parseRequirements(fixture('requirements.held.json'))
  assert.equal(held.status, 'held')
  assert.equal(held.reasons[0].code, 'missing-mandatory-requirement')
  // held must carry reasons, ready must not; unknown status is not coerced
  assert.equal(codeOf(() => parseRequirements({status: 'held', items: []})), 'invalid-record')
  assert.equal(codeOf(() => parseRequirements({status: 'unknown', items: []})), 'invalid-record')
  assert.equal(codeOf(() => parseRequirements({status: 'ready', items: [], reasons: []})), 'extra-field')
  assert.equal(codeOf(() => parseRequirements(null)), 'invalid-record')
  assert.equal(codeOf(() => parseRequirements([])), 'invalid-record')
})

test('C2: canonical digest is stable under key reordering and replay, sensitive to array order and PDF bytes', () => {
  const a = digestKit(validKit)
  assert.match(a, /^[0-9a-f]{64}$/)
  assert.equal(digestKit(validKit), a)
  const reordered = JSON.parse(JSON.stringify(validKit))
  reordered.selection.items[0] = {'fact-ids': ['fact-1'], gaps: [], 'requirement-id': 'req-1'}
  assert.equal(digestKit(reordered), a)
  const arrayReordered = JSON.parse(JSON.stringify(validKit))
  arrayReordered.facts.reverse()
  assert.notEqual(digestKit(arrayReordered), a)
  const pdfChanged = JSON.parse(JSON.stringify(validKit))
  pdfChanged['pdf-sha256'] = (pdfChanged['pdf-sha256'][0] === 'a' ? 'b' : 'a') + pdfChanged['pdf-sha256'].slice(1)
  assert.notEqual(digestKit(pdfChanged), a)
})

test('C2: volatile display timestamps do not affect the hash; non-finite and non-safe numbers are rejected', () => {
  const withTs = JSON.parse(JSON.stringify(validKit))
  withTs['display-timestamp'] = '2026-01-01T00:00:00.000Z'
  assert.equal(digestKit(withTs), digestKit(validKit))
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(codeOf(() => canonicalJson({n: bad})), 'unsupported-value', String(bad))
  }
  assert.equal(digestKit({...validKit, 'display-timestamp': undefined}), digestKit(validKit))
})
