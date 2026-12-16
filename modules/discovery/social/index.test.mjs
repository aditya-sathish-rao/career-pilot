import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const fresh=()=>mkdtempSync(join(tmpdir(),'pilot-'))
import {create,leadKey} from './index.ts'
import {create as metered} from '../exa/index.ts'
const plan={titles:['Rust Developer'],keywords:['Rust'],queries:[]}
const post={'source-url':'https://twitter.com/a/status/42',excerpt:'Hiring Rust developers'}
const clock=()=>new Date('2026-01-01')
test('status aliases collapse across restart, roles remain distinct and dismissal persists',async()=>{
  const root=fresh()
  const manual=[post,{...post,'source-url':'https://x.com/b/status/42?s=1'}, {...post,role:'designer'}]
  const open=()=>create({root,clock,manual})
  const leads=await open().collect(plan)
  assert.equal(leads.length,2)
  open().dismiss(leadKey(leads[0]))
  assert.equal((await open().collect(plan)).length,1)
  assert.deepEqual(await open().collect({...plan,titles:[],keywords:[]}),[])
})
test('ignore unsafe, expired and seeker posts and unavailable channels',async()=>{
  const manual=['looking for work','Hiring closed','Hiring, upload a résumé','Please sign in'].map(excerpt=>({...post,excerpt}))
  const s=create({root:fresh(),clock,manual,channels:['direct-x','web'],search:async()=>{throw Error('denied')}})
  assert.deepEqual(await s.collect(plan),[])
})
test('social budget across restarts and shared web hits',async()=>{
  const root=fresh()
  const titles=['Rust','Go','Python','Java','Ruby','Swift','Scala']
  const approved=titles.map(t=>t+' hiring')
  let count=0
  const open=()=>metered({root,clock,approved,domains:[],transport:async()=>{count++;return []}})
  await open().search({query:'Rust hiring'})
  for(const title of titles) await create({root,clock,channels:['web'],search:open().search}).collect({...plan,titles:[title]})
  assert.equal(count,6)
  const x=open()
  await x.search({query:'Go hiring'},true)
  assert.equal(x.stats.hits,1)
  await create({root,clock,channels:['web'],search:x.search}).collect(plan)
  assert.equal(count,6)
})
