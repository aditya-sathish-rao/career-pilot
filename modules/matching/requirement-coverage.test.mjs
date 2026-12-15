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

for (const header of ['You will bring', "What you'll bring:", "You'll bring:", 'What you bring:']) {
  test('requirement header after excluded section counts for '+header, async () => {
    const description = 'About us:\nWe make bicycles.\n'+header+' Kubernetes in production.\n'+prefix
    assert.equal(await decision(description,[rust]),'hold')
    assert.equal(await decision(description,[rust,k8s]),'draft')
  })
}

test('requirement header alone after excluded section counts following items', async () => {
  const description = "About us:\nWe make bicycles.\nYou'll bring:\nKubernetes in production.\n"+prefix
  assert.equal(await decision(description,[rust]),'hold')
  assert.equal(await decision(description,[rust,k8s]),'draft')
})

for (const header of ['About us','Benefits','Perks','How to apply','What we offer']) {
  test('inline excluded section does not become qualifications for '+header, async () => {
    const description = prefix+'\n'+header+': Annual team trips and flexible hours are included.'
    assert.equal(await decision(description,[rust]),'draft')
    const more = description+'\nRequirements:\nKubernetes in production.'
    assert.equal(await decision(more,[rust]),'hold')
    assert.equal(await decision(more,[rust,k8s]),'draft')
  })
}

test('period-terminated excluded header does not become qualifications', async () => {
  const description = prefix+'\nBenefits.\nAnnual team trips and flexible hours are included.'
  assert.equal(await decision(description,[rust]),'draft')
})

for (const year of ['5-year','five-year','5\u2013year','eleven-year','twenty-one-year','twenty one years']) {
  test('hyphenated year expectation requires relevant professional evidence for '+year, async () => {
    const description = 'Requires a '+year+' background in Rust with Kubernetes in production.'
    assert.equal(await decision(description,[rust]),'hold')
    assert.equal(await decision(description,[rust,k8s]),'draft')
  })
}

for (const header of ['You\u2019ll bring:', 'What you\u2019ll bring:', "- You'll bring", '\u2022 You\'ll bring:']) {
  test('curly or bulleted requirement header after excluded section counts for '+JSON.stringify(header), async () => {
    const description = 'About us:\nWe make bicycles.\n'+header+' Kubernetes in production.\n'+prefix
    assert.equal(await decision(description,[rust]),'hold')
    assert.equal(await decision(description,[rust,k8s]),'draft')
  })
}

test('bulleted requirement header alone after excluded section counts following items', async () => {
  const description = "About us:\nWe make bicycles.\n- You'll bring:\n- Kubernetes in production.\n"+prefix
  assert.equal(await decision(description,[rust]),'hold')
  assert.equal(await decision(description,[rust,k8s]),'draft')
})

test('bulleted inline excluded section does not become qualifications', async () => {
  assert.equal(await decision(prefix+'\n- Benefits: Annual team trips and flexible hours are included.',[rust]),'draft')
})

for (const header of ["a) You'll bring:", "Step 1: You'll bring:", 'You\u2018ll bring:', 'You\u02bcll bring:', 'You`ll bring:']) {
  test('lettered, step, or apostrophe-variant header after excluded section counts for '+JSON.stringify(header), async () => {
    const description = 'About us:\nWe make bicycles.\n'+header+' Kubernetes in production.\n'+prefix
    assert.equal(await decision(description,[rust]),'hold')
    assert.equal(await decision(description,[rust,k8s]),'draft')
  })
}

for (const header of ['a) Benefits:', 'Step 1: Benefits:']) {
  test('lettered or step excluded header does not become qualifications for '+header, async () => {
    const description = prefix+'\n'+header+' Annual team trips and flexible hours are included.'
    assert.equal(await decision(description,[rust]),'draft')
  })
}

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
