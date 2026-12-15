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
    for(const id of [...skill.evidence_ids,...profile.resumes[skill.resume_id]]) assert.ok(profile.evidence.some(e=>e.id===id))
  }
})
test('local documentation links resolve',()=>{
  for(const path of ['README.md','AGENTS.md',...['fleet','owner','architecture','review','tasks'].map(n=>'docs/'+n+'.md')]){
    for(const [,url] of read(path).matchAll(/\]\(([^)]+)\)/g)){
      if(!url.startsWith('https://')) assert.ok(existsSync(resolve(dirname(path),url)),url)
    }
  }
})
