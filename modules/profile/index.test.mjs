import test from 'node:test'
import assert from 'node:assert/strict'
import fixture from '../../fixtures/rust.json' with {type:'json'}
import {compile} from './index.ts'

const clone = value => structuredClone(value)
const freeze = value => {
  if(value && typeof value === 'object'){
    for(const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
const profileWith = patch => ({...clone(fixture.profile), ...patch})

test('fixture compiles to literal sorted role targets',()=>{
  const plan = compile(clone(fixture.profile))
  assert.deepEqual(plan, {
    titles:['Rust Developer','Systems Engineer'],
    keywords:['Rust','Tokio'],
    queries:['Rust','Rust Developer','Systems Engineer','Tokio'],
  })
})

test('adding Rust alongside another enabled skill combines both plans',()=>{
  const base = clone(fixture.profile)
  const python = {
    name:'Python', enabled:true, titles:['Backend Engineer'],
    keywords:['Python','Django'], 'resume-id':'backend', 'evidence-ids':['p1'],
  }
  const withPython = {...base, skills:[python, ...base.skills]}
  const pythonOnly = compile(withPython)
  assert.deepEqual(pythonOnly.titles, ['Backend Engineer','Rust Developer','Systems Engineer'])
  assert.deepEqual(pythonOnly.keywords, ['Django','Python','Rust','Tokio'])
  assert.deepEqual(pythonOnly.queries, [
    'Backend Engineer','Django','Python','Rust','Rust Developer','Systems Engineer','Tokio',
  ])
})

test('disabling Rust removes its titles, keywords and queries but keeps other skills',()=>{
  const base = clone(fixture.profile)
  const disabledRust = {...base.skills[0], enabled:false}
  const python = {
    name:'Python', enabled:true, titles:['Backend Engineer'],
    keywords:['Python'], 'resume-id':'backend', 'evidence-ids':['p1'],
  }
  const plan = compile({...base, skills:[python, disabledRust]})
  assert.deepEqual(plan, {
    titles:['Backend Engineer'], keywords:['Python'],
    queries:['Backend Engineer','Python'],
  })
  const empty = compile({...base, skills:[disabledRust]})
  assert.deepEqual(empty, {titles:[], keywords:[], queries:[]})
})

test('banned titles are excluded case-insensitively after trimming',()=>{
  const base = clone(fixture.profile)
  const profile = {
    ...base,
    'excluded-titles':['  systems engineer ','RUST DEVELOPER'],
  }
  const plan = compile(profile)
  assert.deepEqual(plan, {titles:[], keywords:['Rust','Tokio'], queries:['Rust','Tokio']})
})

test('banned title phrases match on word boundaries across titles, keywords and queries',()=>{
  const base = clone(fixture.profile)
  const profile = {
    ...base,
    'excluded-titles':['  Principal  '],
    skills:[{
      ...base.skills[0],
      titles:['Principal Rust Architect','Rust Developer','Principality Engineer'],
      keywords:['Rust','Principal','Principalish'],
    }],
  }
  const plan = compile(profile)
  assert.deepEqual(plan, {
    titles:['Principality Engineer','Rust Developer'],
    keywords:['Principalish','Rust'],
    queries:['Principalish','Principality Engineer','Rust','Rust Developer'],
  })
})

test('trims and deduplicates titles and keywords case-insensitively across skills',()=>{
  const base = clone(fixture.profile)
  const extra = {
    name:'Extra', enabled:true,
    titles:[' rust developer ','Backend Engineer','backend engineer',''],
    keywords:[' tokio ','RUST','Async','async','   '],
    'resume-id':'backend', 'evidence-ids':['p1'],
  }
  const plan = compile({...base, skills:[...base.skills, extra]})
  assert.deepEqual(plan.titles, ['Backend Engineer','Rust Developer','Systems Engineer'])
  assert.deepEqual(plan.keywords, ['Async','Rust','Tokio'])
  assert.deepEqual(plan.queries, [
    'Async','Backend Engineer','Rust','Rust Developer','Systems Engineer','Tokio',
  ])
})

test('rejects duplicate evidence ids and unknown evidence levels',()=>{
  const base = clone(fixture.profile)
  assert.throws(() => compile({
    ...base,
    evidence:[...base.evidence, {...base.evidence[0]}],
  }), /duplicate-evidence-id/)
  assert.throws(() => compile({
    ...base,
    evidence:[{id:'p1', level:'senior', text:'Invented level'}],
  }), /unknown-evidence-level/)
})

test('rejects dangling skill evidence, dangling resume evidence and missing resume',()=>{
  const base = clone(fixture.profile)
  assert.throws(() => compile({
    ...base,
    skills:[{...base.skills[0], 'evidence-ids':['p1','missing']}],
  }), /unknown-evidence/)
  assert.throws(() => compile({
    ...base,
    resumes:{backend:['p1','missing']},
  }), /unknown-evidence/)
  assert.throws(() => compile({
    ...base,
    skills:[{...base.skills[0], 'resume-id':'missing'}],
  }), /unknown-resume/)
})

test('repeated compilation is stable, preserves master data and handles empty targets',()=>{
  const profile = freeze(clone(fixture.profile))
  const snapshot = JSON.stringify(profile)
  const first = compile(profile)
  const second = compile(profile)
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(profile), snapshot)

  const emptyProfile = freeze({
    skills:[{name:'Empty', enabled:true, titles:['  '], keywords:[],
      'resume-id':'general', 'evidence-ids':[]}],
    evidence:[], resumes:{general:[]},
    'excluded-companies':[], 'excluded-titles':[],
  })
  assert.deepEqual(compile(emptyProfile), {titles:[], keywords:[], queries:[]})
})

test('does not infer skill level from titles or names',()=>{
  const profile = clone(fixture.profile)
  profile.evidence = [{id:'p1', level:'learning', text:'Learning Rust'}]
  profile.resumes = {backend:['p1']}
  profile.skills = [{
    ...profile.skills[0],
    name:'Senior Principal Rust',
    titles:['Senior Rust Architect'],
  }]
  const plan = compile(profile)
  assert.deepEqual(plan.titles, ['Senior Rust Architect'])
  assert.equal(profile.evidence[0].level, 'learning')
})
