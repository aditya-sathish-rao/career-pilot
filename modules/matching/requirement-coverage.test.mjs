import test from 'node:test'
import assert from 'node:assert/strict'
import {match} from './index.ts'
import fixture from '../../fixtures/rust.json' with {type:'json'}

async function decision(description, texts) {
  const profile = structuredClone(fixture.profile)
  const ids = texts.map((text, i) => {
    const id = 'verified-' + i
    profile.evidence.push({id, level:'professional', text})
    profile.resumes.backend.push(id)
    return id
  })
  const job = {...fixture.jobs[1], description}
  const result = await match(profile, job, async () => ({
    decision:'draft', reason:'synthetic recommendation', 'resume-id':'backend', 'evidence-ids':ids
  }))
  return result.decision
}

const rust = 'Five years of professional Rust experience.'
const k8s = 'Professional Kubernetes in production.'
const prefix = 'Requires five years of professional Rust experience.'
for (const marker of ['What you bring:', 'Your background:\n', 'You will bring', '›', '▸', '◦', '✔️', 'Step 1:', 'ii.', '1a.', '\n']) {
  test('professional coverage across '+JSON.stringify(marker), async () => {
    const description = prefix+' '+marker+' Kubernetes in production.'
    assert.equal(await decision(description,[rust]),'hold')
    assert.equal(await decision(description,[rust,k8s]),'draft')
  })
}
for (const [terms,partial,complete] of [
  ['Rust, e.g. Kubernetes in production',rust,k8s],
  ['Rust, i.e. Kubernetes in production',rust,k8s],
  ['C++ and Rust',rust+' Used C.', 'Professional C++ development.'],
  ['C# and Rust',rust+' Used C.', 'Professional C# development.'],
  ['data analysis and software testing','Professional data analysis.', 'Professional software testing.'],
  ['visual design and hardware validation','Professional visual design.', 'Professional hardware validation.'],
  ['Rust and infrastructure documentation',rust,'Professional infrastructure documentation.']
]) {
  test('require missing evidence and accept full coverage for '+terms, async () => {
    const description = 'Requires five years of professional experience with '+terms+'.'
    assert.equal(await decision(description,[partial]),'hold')
    assert.equal(await decision(description,[partial,complete]),'draft')
  })
}

test('company and benefits prose do not become qualifications, later requirements still count', async () => {
  const description = [
    'About us:', 'We make bicycles.', 'Requirements:', prefix,
    'Benefits:', 'Annual team trips and flexible hours.'
  ].join('\n')
  assert.equal(await decision(description,[rust]),'draft')
  const more = description+'\nQualifications:\nKubernetes in production.'
  assert.equal(await decision(more,[rust]),'hold')
  assert.equal(await decision(more,[rust,k8s]),'draft')
})

test('soft skill wording cannot hide a technical term', async () => {
  const description = prefix+' Strong Kubernetes skills.'
  assert.equal(await decision(description,[rust]),'hold')
  assert.equal(await decision(description,[rust,k8s]),'draft')
})

test('a parenthesized technology remains required', async () => {
  const description = prefix+' (Kubernetes)'
  assert.equal(await decision(description,[rust]),'hold')
  assert.equal(await decision(description,[rust,k8s]),'draft')
})
