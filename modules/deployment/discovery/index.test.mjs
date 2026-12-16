import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const fresh=()=>mkdtempSync(join(tmpdir(),'pilot-'))
import {readFileSync,writeFileSync} from 'node:fs'
import {worker,updatePortals,restore,dryRun} from './index.ts'
const clock=()=>new Date('2026-01-01')
test('offline, disabled, expired, unverified or mismatched grants never launch',async()=>{
  const calls=[]
  const options={enabled:true,verified:true,clock,grant:{purpose:'exa',expires:'2026-01-02',approved:true},
    launch:async packet=>{calls.push(packet);return []}}
  for(const change of [{offline:true},{enabled:false},{verified:false},{grant:null},{grant:{...options.grant,expires:'2025-12-01'}},{grant:{...options.grant,purpose:'review'}}]){
    await assert.rejects(worker({...options,offline:false,...change})({query:'rust',type:'lite',numResults:5}),/unavailable/)
  }
  assert.equal(calls.length,0)
  await worker({...options,offline:false})({query:'rust',type:'lite',numResults:5})
  assert.equal(calls.length,1)
  assert.equal(calls[0].endpoint,'https://api.exa.ai/search')
  assert.equal(JSON.stringify(calls).includes('expires'),false)
  await assert.rejects(worker({...options,offline:false,launch:async()=>{throw Error('private')}})({query:'rust',type:'lite',numResults:5}),/^Error: unavailable$/)
})
test('preview, reject unexpected diff, append once and restore failed validation',async()=>{
  const root=fresh(),path=join(root,'portals.yml')
  const original='tracked_companies:\n  - name: Manual\n# keep\nexcluded: [Sol]\n'
  writeFileSync(path,original)
  const proposal={key:'lever:luna',provider:'lever',name:'Luna',careers_url:'https://jobs.lever.co/luna'}
  const options={root,proposal,enabled:true,approve:()=>true,resolve:async()=>proposal,validate:async()=>true,
    inspect:async()=>({tracked:[{name:'Manual'}],exclusions:['Sol']})}
  const read=()=>readFileSync(path,'utf8')
  for(const change of [{enabled:false},{approve:()=>false},{resolve:async()=>({...proposal,key:'lever:sol'})},
    {inspect:async()=>({tracked:[],exclusions:['Luna']})},{approve:()=>{writeFileSync(path,original+'# edit');return true}}]){
    assert.equal(await updatePortals({...options,...change}),false)
    assert.equal(read(),change.approve&&read().includes('# edit')?original+'# edit':original)
    writeFileSync(path,original)
  }
  assert.equal(await updatePortals({...options,validate:async p=>p!==path}),false)
  assert.equal(read(),original)
  assert.equal(await updatePortals(options),true)
  assert.match(read(),/Manual\n# keep\n.*Luna/)
  assert.ok(read().endsWith('excluded: [Sol]\n'))
  assert.equal(await updatePortals(options),false)
  restore(root)
  assert.equal(read(),original)
})
test('native only defaults, synthetic pilot, exact PDF, separate leads and replay',async()=>{
  const root=fresh()
  const native=await dryRun({root,clock})
  assert.equal(native.counts['paid-calls'],0)
  assert.equal(native.notices,1)
  const flags={exa:true,social:true,research:true,'direct-x':true,portals:true}
  const first=await dryRun({root,clock,flags})
  assert.equal(first.leads.length,1)
  assert.equal(first.notices,1)
  assert.ok(first.held.includes('direct-x'))
  assert.equal(first.research.length,1)
  assert.equal(first.reviews.length,2)
  for(const review of first.reviews){
    assert.match(readFileSync(review['pdf-path'],'latin1'),/%%EOF/)
    assert.equal(review.record.kit.answers[0].answer['evidence-ids'][0],'p1')
    assert.doesNotMatch(JSON.stringify(review.record.kit),/Kubernetes/)
  }
  const next=await dryRun({root,clock:()=>new Date('2026-01-02'),flags})
  assert.equal(next.counts['skipped-board-queries'],1)
  assert.equal(next.notices,1)
  assert.equal((await dryRun({root,clock:()=>new Date('2026-01-02'),flags})).notices,0)
})
test('unrecognized packet fields and hung launches fail closed',async()=>{
  let launched=0
  const settings={enabled:true,verified:true,offline:false,clock,grant:{purpose:'exa',expires:'2026-01-02',approved:true},
    launch:async()=>{launched++;return []}}
  const send=worker(settings)
  await assert.rejects(send({type:'lite',numResults:5,query:'rust',profile:'private'}),/unavailable/)
  assert.equal(launched,0)
  const hung=worker({...settings,timeoutMs:10,launch:()=>new Promise(()=>{})})
  await assert.rejects(hung({type:'lite',numResults:5,query:'rust'}),/unavailable/)
})
test('configured discovery enforces the worker boundary while native jobs remain available',async()=>{
  const {configure}=await import('./index.ts')
  const job={id:'1',title:'Rust',company:'Luna',url:'https://example.invalid/1',description:'Rust projects'}
  let calls=0
  const options={root:fresh(),clock,approved:['Rust'],domains:[],nativeScan:async()=>({jobs:[job]}),
    confirmPosting:async()=>null,access:{offline:false,verified:true,grant:{purpose:'exa',approved:true,expires:'2026-01-02'},
    launch:async()=>{calls++;return []}}}
  const plan={titles:['Rust'],keywords:[],queries:['Rust']}
  const disabled=configure(options)
  assert.deepEqual(await disabled.scan(plan),[job])
  assert.deepEqual(await disabled.research('example.invalid','Rust'),[])
  assert.equal(calls,0)
  const expired=configure({...options,flags:{exa:true},access:{...options.access,grant:null}})
  assert.deepEqual(await expired.scan(plan),[job])
  assert.equal(calls,0)
  const enabled=configure({...options,root:fresh(),flags:{exa:true},access:options.access})
  assert.deepEqual(await enabled.scan(plan),[job])
  assert.equal(calls,1)
})
