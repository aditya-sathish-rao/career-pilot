import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import tasks from '../docs/tasks.json' with {type:'json'}
import fixture from '../fixtures/rust.json' with {type:'json'}
const read = path=>readFileSync(path,'utf8')
test('dispatch order, unique paths and runnable briefs',()=>{
  const ids = new Set(), paths = new Set()
  for(const [id,,deps,dirs] of tasks){
    assert.ok(!ids.has(id) && deps.every(d=>ids.has(d)))
    ids.add(id)
    for(const dir of dirs){
      assert.ok(!paths.has(dir))
      paths.add(dir)
    }
    assert.ok(read('docs/tasks.md').includes('## '+id+' —'))
    assert.ok(execFileSync(process.execPath,['scripts/brief.mjs',id],{encoding:'utf8'}).includes('modules/'+dirs[0]+'/'))
  }
})
test('each shared port has exactly one owner',()=>{
  const ports = [...read('contracts/v1.ts').split('export type Ports =')[1].matchAll(/^  (\w+):/gm)].map(m=>m[1])
  assert.deepEqual(tasks.flatMap(row=>row.slice(4)).sort(),ports.sort())
})
test('sample references resolve and expected results align',()=>{
  const {profile,jobs,expected}=fixture
  assert.equal(jobs.length,expected.length)
  assert.equal(new Set(jobs.map(j=>j.id)).size,jobs.length)
  for(const skill of profile.skills){
    for(const id of [...skill['evidence-ids'],...profile.resumes[skill['resume-id']]]) assert.ok(profile.evidence.some(e=>e.id===id))
  }
})
test('local documentation links resolve',()=>{
  for(const path of ['README.md','AGENTS.md',...['fleet','owner','architecture','review','tasks','skills','automic-vault'].map(n=>'docs/'+n+'.md')]){
    for(const [,url] of read(path).matchAll(/\]\(([^)]+)\)/g)){
      if(!url.startsWith('https://')) assert.ok(existsSync(resolve(dirname(path),url)),url)
    }
  }
})
test('project paths, package and sample JSON fields use kebab-case',()=>{
  const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.name,'career-pilot')
  for(const key of Object.keys(pkg.scripts)) assert.match(key,kebab)
  const files=execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8'})
  for(const file of files.split('\0').filter(Boolean)){
    for(const part of file.split('/')){
      if(['AGENTS.md','README.md','SKILL.md','LICENSE','.gitignore'].includes(part)) continue
      for(const stem of part.replace(/^\./,'').split('.')) assert.match(stem,kebab,file)
    }
  }
  function check(value){
    if(value && typeof value==='object') for(const [key,child] of Object.entries(value)){
      assert.match(key,kebab)
      check(child)
    }
  }
  check(fixture)
})
test('every agent brief includes the Vault policy and offline boundary',()=>{
  for(const [id] of tasks){
    const brief=execFileSync(process.execPath,['scripts/brief.mjs',id],{encoding:'utf8'})
    assert.match(brief,/docs\/automic-vault\.md/)
    assert.match(brief,/fake transports and no live credentials/)
  }
})
test('manual integration does not depend on GPT',()=>{
  assert.ok(!tasks.find(row=>row[0]==='I')[2].includes('E'))
  assert.match(execFileSync(process.execPath,['scripts/brief.mjs','I'],{encoding:'utf8'}),/pending-owner/)
})
