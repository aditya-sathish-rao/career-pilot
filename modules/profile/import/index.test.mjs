import assert from 'node:assert/strict'
import test from 'node:test'

import {
  proposeEvidence,
  reconcileSource,
  sourceDigest,
  verifyFact,
} from './index.ts'

test('proposeEvidence extracts facts whose byte slice equals the excerpt', () => {
  const text =
    'Acme Corp | employment | 2021-2024 | Led the café migration.\n' +
    'State University | education | 2017-2021 | BSc Computer Science.\n'
  const source = {'source-id': 'src-synthetic-a', text}
  const facts = proposeEvidence(source)

  assert.equal(facts.length, 2)
  assert.equal(facts[0].organization, 'Acme Corp')
  assert.equal(facts[0].category, 'employment')
  assert.deepEqual(facts[0].dates, {start: '2021', end: '2024'})
  assert.equal(facts[0].verification, 'proposed')
  assert.equal(facts[0]['source-digest'], '64f81f1082a02189254d48dc499ccde9f27aa261719d64a3c4df543628d01ecf')
  assert.equal(facts[0]['source-id'], 'src-synthetic-a')
  assert.equal(facts[1].category, 'education')

  const bytes = Buffer.from(text, 'utf8')
  for (const fact of facts) {
    assert.ok(fact.id.startsWith('fact-'))
    assert.ok(fact.start < fact.end)
    assert.equal(bytes.subarray(fact.start, fact.end).toString('utf8'), fact.excerpt)
  }
})

test('byte offsets are UTF-8, not UTF-16 code units', () => {
  const text = 'Café Society | project | 2023 | Shipped café loyalty app.\n'
  const [fact] = proposeEvidence({'source-id': 'src-utf8', text})
  const bytes = Buffer.from(text, 'utf8')
  assert.equal(bytes.subarray(fact.start, fact.end).toString('utf8'), fact.excerpt)
  assert.equal(fact.excerpt, 'Café Society | project | 2023 | Shipped café loyalty app.')
  // The excerpt starts after two multibyte characters, so byte and
  // string offsets differ; byte offsets must round-trip exactly.
  assert.notEqual(fact.start, text.indexOf('Shipped'))
})

test('plain lines with astral characters keep dates null and exact excerpt', () => {
  const text = '🚀 Launched rocket in 2022.\n'
  const [fact] = proposeEvidence({'source-id': 'src-astral-plain', text})
  const bytes = Buffer.from(text, 'utf8')
  assert.equal(bytes.subarray(fact.start, fact.end).toString('utf8'), fact.excerpt)
  assert.equal(fact.excerpt, '🚀 Launched rocket in 2022.')
  assert.equal(fact.dates, null)
  assert.equal(fact.category, 'other')
})

test('replay is deterministic and preserves line order', () => {
  const text = 'B Org | project | 2022 | Second in file.\nA Org | skill | 2022 | First alphabetically.\n'
  const source = {'source-id': 'src-order', text}
  const first = proposeEvidence(source)
  const second = proposeEvidence(source)
  assert.deepEqual(second, first)
  assert.deepEqual(first.map(fact => fact.organization), ['B Org', 'A Org'])
})

test('lines without metadata become proposed other facts', () => {
  const [fact] = proposeEvidence({'source-id': 'src-plain', text: 'Mentored two juniors.\n'})
  assert.equal(fact.category, 'other')
  assert.equal(fact.organization, null)
  assert.equal(fact.dates, null)
  assert.equal(fact.excerpt, 'Mentored two juniors.')
  assert.equal(fact.verification, 'proposed')
})

test('date ranges only accept a plain hyphen', () => {
  const [enDash] = proposeEvidence({
    'source-id': 'src-en-dash',
    text: 'Acme | employment | 2017\u20132021 | Worked there.\n',
  })
  assert.equal(enDash.dates, null)

  const [emDash] = proposeEvidence({
    'source-id': 'src-em-dash',
    text: 'Beta | employment | 2017\u20142021 | Worked there.\n',
  })
  assert.equal(emDash.dates, null)
})

test('plain lines with a year or year range keep dates null', () => {
  const [yearOnly] = proposeEvidence({'source-id': 'src-year-only', text: '2022\n'})
  assert.equal(yearOnly.dates, null)
  assert.equal(yearOnly.category, 'other')

  const [rangeLine] = proposeEvidence({
    'source-id': 'src-range-line',
    text: '2017-2021 Mentored two juniors.\n',
  })
  assert.equal(rangeLine.dates, null)
  assert.equal(rangeLine.category, 'other')
})

test('unpaired surrogates keep the excerpt equal to the byte slice', () => {
  const text = 'a\ud800b\n'
  const [fact] = proposeEvidence({'source-id': 'src-surrogate', text})
  const bytes = Buffer.from(text, 'utf8')
  assert.equal(bytes.subarray(fact.start, fact.end).toString('utf8'), fact.excerpt)
  assert.equal(fact.excerpt, 'a\uFFFDb')

  const verified = verifyFact([fact], fact.id)
  const reconciled = reconcileSource(verified, {'source-id': 'src-surrogate', text})
  assert.equal(reconciled.facts[0].verification, 'verified')
  assert.deepEqual(reconciled.invalidated, [])
})

test('only owner verification promotes the named fact', () => {
  const text = 'Acme Corp | employment | 2021-2024 | Led migration.\nBeta | project | 2023 | Built tool.\n'
  const proposed = proposeEvidence({'source-id': 'src-verify', text})
  const verified = verifyFact(proposed, proposed[0].id)

  assert.equal(verified[0].verification, 'verified')
  assert.equal(verified[1].verification, 'proposed')
  // The proposed array is not mutated.
  assert.equal(proposed[0].verification, 'proposed')
})

test('verifying an unknown fact is rejected', () => {
  const proposed = proposeEvidence({'source-id': 'src-unknown', text: 'Built tool.\n'})
  assert.throws(() => verifyFact(proposed, 'fact-missing'), /unknown-fact/)
})

test('editing a source invalidates its verified facts but not other sources', () => {
  const original = 'Acme Corp | employment | 2021-2024 | Led migration.\n'
  const edited = 'Acme Corp | employment | 2021-2024 | Led the payments migration.\n'
  const otherText = 'Beta | project | 2023 | Built tool.\n'

  const first = proposeEvidence({'source-id': 'src-a', text: original})
  const other = proposeEvidence({'source-id': 'src-b', text: otherText})
  const verified = verifyFact(verifyFact([...first, ...other], first[0].id), other[0].id)

  const reconciled = reconcileSource(verified, {'source-id': 'src-a', text: edited})
  const factA = reconciled.facts.find(fact => fact['source-id'] === 'src-a')
  const factB = reconciled.facts.find(fact => fact['source-id'] === 'src-b')

  assert.equal(factA.verification, 'proposed')
  assert.equal(factA.excerpt, 'Acme Corp | employment | 2021-2024 | Led the payments migration.')
  assert.equal(factB.verification, 'verified')
  assert.deepEqual(reconciled.invalidated, [first[0].id])
})

test('verified facts from another source never leak across identical text', () => {
  const text = 'Acme Corp | employment | 2021-2024 | Led migration.\n'
  const factsA = proposeEvidence({'source-id': 'src-a', text})
  const proposedB = proposeEvidence({'source-id': 'src-b', text})
  const verifiedB = verifyFact(proposedB, proposedB[0].id)

  const reconciled = reconcileSource([...factsA, ...verifiedB], {'source-id': 'src-a', text})
  const factA = reconciled.facts.find(fact => fact['source-id'] === 'src-a')
  const factB = reconciled.facts.find(fact => fact['source-id'] === 'src-b')

  assert.equal(factA.verification, 'proposed')
  assert.equal(factB.verification, 'verified')
  assert.deepEqual(reconciled.invalidated, [])
})

test('byte offsets stay exact across indented multiline astral input', () => {
  const text = '  🚀 First line.\n\n   Café second line.\n'
  const facts = proposeEvidence({'source-id': 'src-multiline-utf8', text})
  const bytes = Buffer.from(text, 'utf8')
  assert.equal(facts.length, 2)
  assert.equal(facts[0].excerpt, '🚀 First line.')
  assert.equal(facts[1].excerpt, 'Café second line.')
  for (const fact of facts) {
    assert.equal(bytes.subarray(fact.start, fact.end).toString('utf8'), fact.excerpt)
  }
})

test('identical text in different sources yields distinct fact IDs', () => {
  const text = 'Acme Corp | employment | 2021-2024 | Led migration.\n'
  const [factA] = proposeEvidence({'source-id': 'src-a', text})
  const [factB] = proposeEvidence({'source-id': 'src-b', text})
  assert.notEqual(factA.id, factB.id)

  const verifiedB = verifyFact([factA, factB], factB.id)
  assert.equal(verifiedB[0].verification, 'proposed')
  assert.equal(verifiedB[1].verification, 'verified')

  const verifiedBoth = verifyFact(verifiedB, factA.id)
  assert.equal(verifiedBoth[0].verification, 'verified')
  assert.equal(verifiedBoth[1].verification, 'verified')
})

test('reconciling a source keeps its facts in their original position', () => {
  const original = 'Acme | employment | 2021-2024 | Led migration.\n'
  const edited = 'Acme | employment | 2021-2024 | Led payments.\n'
  const otherText = 'Beta | project | 2023 | Built tool.\n'

  const factsA = proposeEvidence({'source-id': 'src-a', text: original})
  const factsB = proposeEvidence({'source-id': 'src-b', text: otherText})
  const reconciled = reconcileSource([...factsA, ...factsB], {'source-id': 'src-a', text: edited})

  assert.deepEqual(
    reconciled.facts.map(fact => fact['source-id']),
    ['src-a', 'src-b'],
  )
  assert.equal(reconciled.facts[0].excerpt, 'Acme | employment | 2021-2024 | Led payments.')
  assert.equal(reconciled.facts[1].excerpt, 'Beta | project | 2023 | Built tool.')
})

test('reconciling a new source appends its facts after existing ones', () => {
  const factsA = proposeEvidence({'source-id': 'src-a', text: 'Alpha | skill | 2022 | Wrote tool.\n'})
  const sourceB = {'source-id': 'src-b', text: 'Beta | project | 2023 | Built tool.\n'}
  const reconciled = reconcileSource(factsA, sourceB)

  assert.deepEqual(
    reconciled.facts.map(fact => fact['source-id']),
    ['src-a', 'src-b'],
  )
})

test('unchanged sources retain verification across replay', () => {
  const text = 'Acme Corp | employment | 2021-2024 | Led migration.\n'
  const proposed = proposeEvidence({'source-id': 'src-same', text})
  const verified = verifyFact(proposed, proposed[0].id)
  const reconciled = reconcileSource(verified, {'source-id': 'src-same', text})

  assert.equal(reconciled.facts[0].verification, 'verified')
  assert.deepEqual(reconciled.invalidated, [])
})

test('a digest mismatch at the boundary is rejected', () => {
  assert.throws(
    () => proposeEvidence({'source-id': 'src-x', text: 'Built tool.\n', digest: '0'.repeat(64)}),
    /source-digest-mismatch/,
  )
})

test('sourceDigest is the sha256 of the UTF-8 bytes', () => {
  assert.equal(sourceDigest('café'), '850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e')
})

test('blank lines and empty sources yield no facts', () => {
  assert.deepEqual(proposeEvidence({'source-id': 'src-empty', text: '\n  \n'}), [])
})
