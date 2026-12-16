import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeDraft } from './index.ts'

const evidence = [
  { id: 'fact-1', text: 'Built Rust services for payments', level: 'professional' },
  { id: 'fact-2', text: 'Led Kubernetes rollout', level: 'professional' }
]
const requirements = [
  { id: 'req-1', text: 'Rust experience required', required: true },
  { id: 'req-2', text: 'Kubernetes preferred', required: false }
]
const resumeTemplate = { sections: ['summary', 'experience'] }

function validDraft() {
  return {
    sections: [
      { id: 'summary', claims: [{ text: 'Rust engineer', 'evidence-ids': ['fact-1'] }] },
      { id: 'experience', claims: [{ text: 'Led Kubernetes rollout', 'evidence-ids': ['fact-2'] }] }
    ],
    letter: [{ text: 'I build Rust services', 'evidence-ids': ['fact-1'] }]
  }
}

// Fake model: serves queued responses, records every call. Never touches network.
function fakeModel(responses) {
  const calls = []
  const queue = [...responses]
  const model = async (task, input) => {
    calls.push({ task, input })
    if (queue.length === 0) throw new Error('no-more-fake-responses')
    const next = queue.shift()
    return typeof next === 'function' ? next(input) : next
  }
  return { model, calls }
}

test('C1 valid model output yields structured draft with claims linked to supplied evidence', async () => {
  const { model, calls } = fakeModel([validDraft()])
  const result = await writeDraft(requirements, evidence, resumeTemplate, model)
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.draft.sections.map(s => s.id), ['summary', 'experience'])
  assert.equal(result.draft.letter.length, 1)
  for (const section of result.draft.sections) {
    for (const claim of section.claims) {
      assert.ok(claim.text.length > 0)
      assert.ok(claim['evidence-ids'].every(id => ['fact-1', 'fact-2'].includes(id)))
    }
  }
  assert.equal(result.draft.letter[0]['evidence-ids'][0], 'fact-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].task, 'draft')
  assert.ok(typeof calls[0].input.prompt === 'string')
  assert.ok(typeof calls[0].input.schema === 'object')
})

test('C2 structural invalid output holds after the initial call', async () => {
  const bad = () => ({ sections: [{ id: 'summary', claims: [{ text: 'x', 'evidence-ids': ['invented'] }] }], letter: [] })
  const { model, calls } = fakeModel([bad(), bad(), bad(), bad()])
  const result = await writeDraft(requirements, evidence, resumeTemplate, model)
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'draft-invalid-output')
  assert.equal(result.draft, undefined)
  assert.equal(calls.length, 1)
  assert.equal(result.attempts, 1)
  assert.ok(result.issues.length > 0)
})

test('C2 unstructured string output holds after the initial call', async () => {
  const { model, calls } = fakeModel(['free text', 'free text', 'free text', 'free text'])
  const result = await writeDraft(requirements, evidence, resumeTemplate, model)
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'draft-invalid-output')
  assert.equal(calls.length, 1)
  assert.equal(result.attempts, 1)
})

test('C3 repair revises failed claims only, preserves passing claims, rechecks whole draft', async () => {
  const broken = validDraft()
  broken.sections[1].claims[0] = { text: 'Led rollout', 'evidence-ids': ['invented-id'] }
  const { model, calls } = fakeModel([
    broken,
    { revised: [{ section: 'experience', index: 0, claim: { text: 'Led Kubernetes rollout', 'evidence-ids': ['fact-2'] } }] }
  ])
  const result = await writeDraft(requirements, evidence, resumeTemplate, model)
  assert.equal(result.status, 'ready')
  assert.equal(calls.length, 2)
  // Passing claims are untouched by the repair.
  assert.deepEqual(result.draft.sections[0].claims, validDraft().sections[0].claims)
  assert.deepEqual(result.draft.letter, validDraft().letter)
  assert.deepEqual(result.draft.sections[1].claims, validDraft().sections[1].claims)
})

test('boundary IDs and section names are normalized before validation', async () => {
  const paddedEvidence = [
    { id: ' fact-1 ', text: 'Built Rust services for payments', level: 'professional' },
    { id: ' fact-2 ', text: 'Led Kubernetes rollout', level: 'professional' }
  ]
  const paddedTemplate = { sections: [' summary ', ' experience '] }
  const draft = {
    sections: [
      { id: ' summary ', claims: [{ text: 'Rust engineer', 'evidence-ids': [' fact-1 '] }] },
      { id: ' experience ', claims: [{ text: 'Led Kubernetes rollout', 'evidence-ids': [' fact-2 '] }] }
    ],
    letter: [{ text: 'I build Rust services', 'evidence-ids': [' fact-1 '] }]
  }
  const { model, calls } = fakeModel([draft])
  const result = await writeDraft(requirements, paddedEvidence, paddedTemplate, model)
  assert.equal(result.status, 'ready')
  assert.equal(calls.length, 1)
  assert.deepEqual(result.draft.sections.map(s => s.id), ['summary', 'experience'])
  assert.deepEqual(result.draft.sections[0].claims[0]['evidence-ids'], ['fact-1'])
  assert.deepEqual(result.draft.sections[1].claims[0]['evidence-ids'], ['fact-2'])
  assert.deepEqual(result.draft.letter[0]['evidence-ids'], ['fact-1'])
})

test('C3 claims without fact IDs are rejected, never returned ready', async () => {
  const noIds = validDraft()
  delete noIds.letter[0]['evidence-ids']
  const { model, calls } = fakeModel([noIds, noIds, noIds])
  const result = await writeDraft(requirements, evidence, resumeTemplate, model)
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'draft-invalid-output')
  assert.equal(calls.length, 3)
})

test('malformed revision entries are rejected and hold after bounded repairs', async () => {
  const broken = validDraft()
  broken.sections[1].claims[0] = { text: 'Led rollout', 'evidence-ids': ['invented-id'] }
  const badRevision = {
    revised: [{ section: 'experience', index: '0', claim: { text: 'Led Kubernetes rollout', 'evidence-ids': ['fact-2'] }, extra: true }]
  }
  const { model, calls } = fakeModel([broken, badRevision, badRevision])
  const result = await writeDraft(requirements, evidence, resumeTemplate, model)
  assert.equal(result.status, 'held')
  assert.equal(result.code, 'draft-invalid-output')
  assert.equal(calls.length, 3)
})

test('reserved letter section name is rejected as an invalid template', async () => {
  let called = 0
  const model = async () => { called += 1; return validDraft() }
  await assert.rejects(writeDraft(requirements, evidence, { sections: ['letter'] }, model), (e) => e.code === 'invalid-resume-template')
  await assert.rejects(writeDraft(requirements, evidence, { sections: [' letter '] }, model), (e) => e.code === 'invalid-resume-template')
  assert.equal(called, 0)
})

test('C3 deterministic replay: same fake script yields identical result', async () => {
  const run = () => {
    const { model } = fakeModel([validDraft()])
    return writeDraft(requirements, evidence, resumeTemplate, model)
  }
  assert.deepEqual(await run(), await run())
})

test('model operational failure propagates instead of holding silently', async () => {
  const model = async () => { const e = new Error('down'); e.code = 'local-unavailable'; throw e }
  await assert.rejects(writeDraft(requirements, evidence, resumeTemplate, model), (e) => e.code === 'local-unavailable')
})

test('invalid caller inputs throw coded errors before any model call', async () => {
  let called = 0
  const model = async () => { called += 1; return validDraft() }
  await assert.rejects(writeDraft([], evidence, resumeTemplate, model), (e) => e.code === 'invalid-requirements')
  await assert.rejects(writeDraft(requirements, [], resumeTemplate, model), (e) => e.code === 'invalid-evidence')
  await assert.rejects(writeDraft(requirements, evidence, { sections: [] }, model), (e) => e.code === 'invalid-resume-template')
  await assert.rejects(writeDraft(requirements, evidence, resumeTemplate, null), (e) => e.code === 'model-unavailable')
  assert.equal(called, 0)
})
