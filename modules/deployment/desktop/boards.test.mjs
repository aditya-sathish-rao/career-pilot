import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {existsSync} from 'node:fs'
import {boards,readBoard,loadProviders} from './boards.ts'
import {preferences} from './preferences.ts'
const prefs=preferences({'target-roles':['Developer'],'excluded-companies':['Excluded']})
const entries=['jobs.lever.co','job-boards.greenhouse.io','jobs.ashbyhq.com'].map(host=>({name:'Example',careers_url:'https://'+host+'/example',enabled:true}))
test('only configured supported public boards, no excluded employers, custom scripts or duplicates',()=>{
  assert.equal(boards([...entries,...entries,{...entries[0],enabled:false},{name:'Test',careers_url:'https://other.invalid/a'}],prefs).length,3)
  assert.deepEqual(boards([{...entries[0],name:'Excluded'},{...entries[1],enabled:false}],prefs),[])
})
test('verify posting identity, URL and board before keeping any job',async()=>{
  const [board]=boards(entries,prefs)
  const item={title:'Developer',company:'Example',description:'Build things',url:'https://jobs.lever.co/example/123',listingIdentity:{ats_provider:'lever',board_slug:'example',posting_id:'123'}}
  for (const change of [{url:'https://jobs.lever.co/another/123'},{url:'https://evil.invalid/example/123'},{url:item.url+'4'},{description:''},{listingIdentity:{}}]){
    const rows=await readBoard(board,{fetch:async()=>[{...item,...change}]},async()=>{throw Error()})
    assert.deepEqual(rows,[])
  }
  const rows=await readBoard(board,{fetch:async()=>[item]},async()=>{throw Error()})
  assert.equal(rows[0].id,'lever:example:123')
})
const checkout=join(homedir(),'Projects','career-ops')
test('pinned Career-Ops normalizes three fake board responses without any live transport',{skip:!existsSync(join(checkout,'providers/ashby.mjs'))},async()=>{
  const providers=await loadProviders(checkout)
  const calls=[]
  for(const b of boards(entries,prefs)){
    const url=b.careers_url+(b.provider==='greenhouse'?'/jobs':'')+'/123'
    const item={id:'123',title:'Developer',text:'Developer',hostedUrl:url,jobUrl:url,absolute_url:url,descriptionPlain:'Build things',content:'Build things',location:{name:'India'}}
    if (b.provider==='ashby') item.location='India'
    const rows=await readBoard(b,providers[b.provider],async u=>{
      calls.push(u)
      return b.provider==='lever'?[item]:{jobs:[item]}
    })
    assert.equal(rows[0]?.id,b.provider+':example:123')
  }
  assert.equal(calls.length,3)
})
