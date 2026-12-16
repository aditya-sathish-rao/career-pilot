import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const fresh=()=>mkdtempSync(join(tmpdir(),'pilot-'))
import {create} from './index.ts'
const request={query:'Rust',domains:['example.invalid']}
function setup(transport,limit=10){
  const root=fresh()
  let now=Date.UTC(2026,1,1)
  return {open:()=>create({root,clock:()=>new Date(now),transport,limit,approved:['rust','rust hiring','tokio','engineering'],domains:['example.invalid'],timeoutMs:30}),advance:h=>now+=h*3600000}
}
test('reserve before dispatch, reuse empty hits and share UTC capacity across restarts',async()=>{
  let calls=0
  const f=setup(async()=>{calls++;return []},1)
  await f.open().search(request)
  const next=f.open()
  await next.search({...request,query:' RUST '})
  assert.equal(next.stats.hits,1)
  f.advance(13)
  await f.open().search(request)
  assert.equal(calls,1)
  f.advance(11)
  await f.open().search(request)
  assert.equal(calls,2)
})
test('allowlisted wire only, shared social cache and employer-only research',async()=>{
  const packets=[]
  const f=setup(async p=>{
    packets.push(p)
    return ['example.invalid','other.invalid'].map(host=>({url:'https://'+host,title:'Hiring',verified:true}))
  })
  const x=f.open()
  for(const query of ['my resume','hi@private.invalid','123456789']) await x.search({query})
  await x.search({...request,profile:'private'},true)
  await x.search(request)
  assert.deepEqual(packets,[{query:'rust',includeDomains:['example.invalid'],type:'lite',numResults:5}])
  assert.equal((await x.research('example.invalid','engineering')).length,1)
  f.advance(71)
  await f.open().research('example.invalid','engineering')
  assert.equal(packets.length,2)
})
test('stop after transport failures, malformed data, rate limit or timeout',async()=>{
  for(const response of [()=>{throw Error('denied')},()=>({status:429}),()=>[{}],()=>new Promise(()=>{})]){
    const x=setup(response).open()
    await x.search(request)
    await x.search({query:'tokio'})
    assert.equal(x.stats.calls,1)
    assert.equal(x.stats.stopped,true)
  }
})
