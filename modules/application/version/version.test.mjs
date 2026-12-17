import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {buildManifest, parseManifest, digestKit, manifestDigest, canonicalJson, sha256Hex, pdfSha256} from './index.ts'

const golden = JSON.parse(readFileSync(new URL('./fixtures/golden.json', import.meta.url), 'utf8'))

function codeOf(fn) {
  try { fn() } catch (error) { return error.code }
  return null
}
function sha(bytes) { return createHash('sha256').update(bytes).digest('hex') }

// Synthetic PDF bytes and a W5-C v2 kit whose pdf-sha256 is the hash of those bytes.
const pdfBytes = new TextEncoder().encode('%PDF-1.4 synthetic W5-V fixture\n')
const openingBytes = new TextEncoder().encode('Opening job-001: Rust engineer, synthetic listing text.')

function baseKit() {
  return {
    'schema-version': 2,
    'job-id': 'job-001',
    'pdf-sha256': sha(pdfBytes),
    facts: [
      {id: 'fact-1', text: 'Shipped a Rust service in production for two years.'},
      {id: 'fact-2', text: 'Wrote integration tests in Rust.'},
    ],
    requirements: {status: 'ready', items: [
      {id: 'req-1', 'source-range': {start: 0, end: 24}, text: 'Experience with Rust', required: true},
    ]},
    selection: {status: 'ready', items: [
      {'requirement-id': 'req-1', 'fact-ids': ['fact-1'], gaps: []},
    ]},
    draft: {status: 'ready', claims: [
      {text: 'Shipped a Rust service in production.', 'fact-ids': ['fact-1']},
    ]},
    answers: {status: 'ready', answers: [
      {'field-id': 'field-1', value: 'Rust', source: 'fact-1', 'owner-decision': 'approved'},
    ]},
  }
}

function baseInput() {
  return {
    kit: baseKit(),
    'opening-id': 'opening-1',
    'opening-sha256': sha(openingBytes),
    'selected-sources': [{'source-id': 'source-1', 'sha256': sha(new TextEncoder().encode('synthetic source one'))}],
    'policy-version': 'policy-2026-01',
    'template-versions': {resume: 'resume-tpl-3', letter: 'letter-tpl-2'},
    letter: [{text: 'Your Rust role matches my production experience.', 'fact-ids': ['fact-1']}],
    'form-snapshot-digest': sha(new TextEncoder().encode('synthetic form snapshot')),
    pdfBytes,
  }
}

test('C1: golden vectors pin the exact canonical manifest and digest', () => {
  assert.ok(golden.vectors.length >= 2)
  for (const vector of golden.vectors) {
    const input = structuredClone(vector.input)
    if (input['pdf-bytes-base64'] !== undefined) {
      input.pdfBytes = Uint8Array.from(Buffer.from(input['pdf-bytes-base64'], 'base64'))
      delete input['pdf-bytes-base64']
    }
    const manifest = buildManifest(input)
    assert.equal(canonicalJson(manifest), vector['canonical-json'], vector.name)
    assert.equal(manifestDigest(manifest), vector['manifest-digest'], vector.name)
    assert.equal(digestKit(input), vector['manifest-digest'], vector.name)
  }
})

test('C1: replay is idempotent - rebuilding a built manifest yields the same digest', () => {
  const manifest = buildManifest(baseInput())
  assert.deepEqual(buildManifest(manifest), manifest)
  assert.deepEqual(parseManifest(manifest), manifest)
  assert.equal(digestKit(manifest), manifestDigest(manifest))
  assert.equal(digestKit(baseInput()), digestKit(baseInput()))
})

test('C2: object key reordering preserves the hash at every depth', () => {
  const input = baseInput()
  const reordered = JSON.parse(JSON.stringify(input, (key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).reverse())
    }
    return value
  }))
  reordered.pdfBytes = pdfBytes
  assert.equal(digestKit(reordered), digestKit(input))
  // canonicalJson itself: key order irrelevant, array order preserved as data
  assert.equal(canonicalJson({b: 1, a: {d: 4, c: 3}}), canonicalJson({a: {c: 3, d: 4}, b: 1}))
  assert.equal(canonicalJson({a: [1, 2]}), '{"a":[1,2]}')
})

test('C2: array reordering changes the hash', () => {
  const input = baseInput()
  const swapped = baseInput()
  swapped.kit.facts.reverse()
  assert.notEqual(digestKit(swapped), digestKit(input))
  const claimSwapped = baseInput()
  claimSwapped.kit.facts.push({id: 'fact-3', text: 'Mentored two engineers.'})
  claimSwapped.kit.selection.items[0]['fact-ids'] = ['fact-1', 'fact-3']
  const claimReordered = baseInput()
  claimReordered.kit.facts.push({id: 'fact-3', text: 'Mentored two engineers.'})
  claimReordered.kit.selection.items[0]['fact-ids'] = ['fact-3', 'fact-1']
  assert.notEqual(digestKit(claimReordered), digestKit(claimSwapped))
})

test('C2: one changed PDF byte invalidates the digest, and stale PDF hash is rejected', () => {
  const input = baseInput()
  const changed = new Uint8Array(pdfBytes)
  changed[changed.length - 2] ^= 1
  // Bytes changed and kit hash updated to match: valid manifest, different digest.
  const rebuilt = baseInput()
  rebuilt.pdfBytes = changed
  rebuilt.kit['pdf-sha256'] = pdfSha256(changed)
  assert.notEqual(digestKit(rebuilt), digestKit(input))
  // Bytes changed but kit still claims the old hash: rejected, never silently re-hashed over.
  const stale = baseInput()
  stale.pdfBytes = changed
  assert.equal(codeOf(() => buildManifest(stale)), 'pdf-hash-mismatch')
  assert.equal(pdfSha256(pdfBytes), sha(pdfBytes))
  assert.equal(sha256Hex('abc'), sha('abc'))
})

test('C3: unsupported values are rejected with stable codes', () => {
  for (const bad of [1.5, NaN, Infinity, -Infinity, 2 ** 53, undefined, () => 1, 10n, Symbol('x')]) {
    assert.equal(codeOf(() => canonicalJson({n: bad})), 'unsupported-value', String(bad))
  }
  const badSchema = baseInput(); badSchema.kit['schema-version'] = 3
  assert.equal(codeOf(() => buildManifest(badSchema)), 'unknown-schema-version')
  const nonInt = baseInput(); nonInt.kit.requirements.items[0]['source-range'].start = 0.5
  assert.equal(codeOf(() => buildManifest(nonInt)), 'invalid-record')
  const unsafe = baseInput(); unsafe.kit.requirements.items[0]['source-range'].end = 2 ** 53
  assert.equal(codeOf(() => buildManifest(unsafe)), 'invalid-record')
  const extraTop = baseInput(); extraTop['bogus-field'] = 1
  assert.equal(codeOf(() => buildManifest(extraTop)), 'extra-field')
  const extraNested = baseInput(); extraNested['template-versions'].bogus = 'x'
  assert.equal(codeOf(() => buildManifest(extraNested)), 'extra-field')
  const badHex = baseInput(); badHex['opening-sha256'] = 'XYZ'
  assert.equal(codeOf(() => buildManifest(badHex)), 'invalid-record')
  const danglingLetter = baseInput(); danglingLetter.letter[0]['fact-ids'] = ['fact-nope']
  assert.equal(codeOf(() => buildManifest(danglingLetter)), 'dangling-fact-id')
  const dupSource = baseInput(); dupSource['selected-sources'].push({'source-id': 'source-1', 'sha256': sha('other')})
  assert.equal(codeOf(() => buildManifest(dupSource)), 'invalid-record')
})

test('C3: volatile display timestamps are excluded from the digest', () => {
  const input = baseInput()
  const stamped = baseInput()
  stamped['display-timestamp'] = '2026-01-01T00:00:00Z'
  stamped.kit['created-at'] = '2026-01-01T00:00:00Z'
  stamped.kit.draft.claims[0]['updated-at'] = '2026-01-02T00:00:00Z'
  stamped.letter[0].timestamp = '2026-01-03T00:00:00Z'
  assert.equal(digestKit(stamped), digestKit(input))
})

test('C4: manifest includes every documented required field bound to the kit', () => {
  const manifest = buildManifest(baseInput())
  assert.equal(manifest['schema-version'], 2)
  assert.equal(manifest['opening-id'], 'opening-1')
  assert.equal(manifest['opening-sha256'], sha(openingBytes))
  assert.deepEqual(manifest['selected-sources'].map(s => s['source-id']), ['source-1'])
  // Selected fact hashes are derived from the exact kit fact records, in kit order.
  assert.deepEqual(manifest['selected-facts'].map(f => f['fact-id']), ['fact-1', 'fact-2'])
  for (const entry of manifest['selected-facts']) {
    const fact = manifest.kit.facts.find(f => f.id === entry['fact-id'])
    assert.equal(entry['sha256'], sha(canonicalJson({id: fact.id, text: fact.text})))
  }
  assert.equal(manifest['policy-version'], 'policy-2026-01')
  assert.deepEqual(manifest['template-versions'], {resume: 'resume-tpl-3', letter: 'letter-tpl-2'})
  // Draft, answers ride inside the validated kit; letter is a manifest field bound to kit facts.
  assert.equal(manifest.kit.draft.status, 'ready')
  assert.equal(manifest.kit.answers.status, 'ready')
  assert.deepEqual(manifest.letter.map(c => c.text), ['Your Rust role matches my production experience.'])
  assert.equal(manifest['form-snapshot-digest'], sha(new TextEncoder().encode('synthetic form snapshot')))
  assert.equal(manifest['pdf-sha256'], sha(pdfBytes))
  assert.match(manifest['kit-digest'], /^[0-9a-f]{64}$/)
  assert.match(manifestDigest(manifest), /^[0-9a-f]{64}$/)
})

test('C4: a missing form snapshot is recorded explicitly as null (document review only)', () => {
  const input = baseInput()
  delete input['form-snapshot-digest']
  const manifest = buildManifest(input)
  assert.equal(manifest['form-snapshot-digest'], null)
  assert.ok('form-snapshot-digest' in manifest)
})

test('C4: manifest-shaped input must carry every required manifest field', () => {
  const manifest = buildManifest(baseInput())
  for (const key of ['selected-facts', 'kit-digest', 'pdf-sha256', 'selected-sources', 'letter', 'form-snapshot-digest']) {
    const incomplete = JSON.parse(JSON.stringify(manifest))
    delete incomplete[key]
    assert.equal(codeOf(() => parseManifest(incomplete)), 'invalid-record', key)
    assert.equal(codeOf(() => manifestDigest(incomplete)), 'invalid-record', key)
  }
  const undefinedField = buildManifest(baseInput())
  undefinedField['form-snapshot-digest'] = undefined
  assert.equal(codeOf(() => parseManifest(undefinedField)), 'invalid-record')
})

test('C4: supplied PDF bytes are hashed without being traversed or copied as a record', () => {
  const input = baseInput()
  const bytes = new Uint8Array(pdfBytes)
  Object.defineProperty(bytes, 'probe', {
    enumerable: true,
    get() { throw new Error('PDF bytes must not be traversed') },
  })
  input.pdfBytes = bytes
  const manifest = buildManifest(input)
  assert.equal(manifest['pdf-sha256'], sha(pdfBytes))
  assert.equal(digestKit(input), manifestDigest(manifest))
})

test('C4: parseManifest rejects a tampered manifest whose bindings do not recompute', () => {
  const manifest = buildManifest(baseInput())
  const tamperedDigest = JSON.parse(JSON.stringify(manifest)); tamperedDigest['kit-digest'] = sha('tampered')
  assert.equal(codeOf(() => parseManifest(tamperedDigest)), 'manifest-mismatch')
  const tamperedPdf = JSON.parse(JSON.stringify(manifest)); tamperedPdf['pdf-sha256'] = sha('tampered pdf')
  assert.equal(codeOf(() => parseManifest(tamperedPdf)), 'manifest-mismatch')
  const tamperedFact = JSON.parse(JSON.stringify(manifest)); tamperedFact['selected-facts'][0]['sha256'] = sha('tampered fact')
  assert.equal(codeOf(() => parseManifest(tamperedFact)), 'manifest-mismatch')
  const badVersion = JSON.parse(JSON.stringify(manifest)); badVersion['schema-version'] = 1
  assert.equal(codeOf(() => parseManifest(badVersion)), 'unknown-schema-version')
})
