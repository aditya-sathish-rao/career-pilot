import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync, existsSync} from 'node:fs'
const brief = (...args) => execFileSync(process.execPath,['modules/deployment/brief.mjs',...args],{encoding:'utf8'})
test('discovery briefs have ordered dependencies, distinct scopes and concrete checks',()=>{
  const seen=new Set(), scopes=new Set()
  for(const row of brief().trim().split('\n')){
    const [id,scope,deps]=row.split(' ')
    assert.match(id,/^W4-[A-Z]$/)
    assert.ok(!seen.has(id) && !scopes.has(scope))
    if(deps!=='-') for(const dep of deps.split(',')) assert.ok(seen.has(dep))
    const output=brief(id)
    for(const required of [scope,'synthetic','Automic Vault','two repair batches','Accept','Hold','npm test']) assert.ok(output.includes(required),required)
    seen.add(id)
    scopes.add(scope)
  }
  assert.deepEqual([...seen],['W4-H','W4-X','W4-S','W4-P','W4-I','W4-J'])
})
test('handoff links resolve and the coordinator can locate both source plans',()=>{
  for(const file of ['README.md','wave-4.md']){
    const url=new URL(file,import.meta.url)
    const text=readFileSync(url,'utf8')
    for(const [,link] of text.matchAll(/\]\(([^)]+)\)/g)){
      if(!link.startsWith('https://')) assert.ok(existsSync(new URL(link,url)),link)
    }
    if(file==='wave-4.md') for(const name of ['exa-plan.md','agent-reach-plan.md','wave-3-notes.md','review-spec.md']) assert.ok(text.includes(name))
  }
})
