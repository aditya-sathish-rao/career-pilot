import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import fixture from '../../fixtures/rust.json' with {type:'json'}
import {create as history} from '../history/index.ts'
import {compile} from '../profile/index.ts'
import {samplePdf} from './discovery/sample-pdf.ts'
import {nativeScan,renderVerified,tracker,careerOpsPin} from './native.ts'
const fresh=()=>mkdtempSync(join(tmpdir(),'pilot-native-'))
const job=fixture.jobs[0]
const plan=compile(fixture.profile)
const receipt={version:'careerops.scan.receipt@1',dry_run:true,added:1,added_urls:[job.url],errors:[],partial:[],unverified_zero:[]}
const config=()=>({checkout:'/opt/career-ops',root:fresh(),pin:careerOpsPin,command:async()=>JSON.stringify(receipt),
  resolve:async()=>({job,verified:true,open:true,questions:[]})})

test('native receipt requires independent verification and rechecks previously discovered URLs',async()=>{
  const calls=[]
  let open=true
  const options={...config(),command:async packet=>{
    calls.push(packet)
    return JSON.stringify(calls.length===1?receipt:{...receipt,added:0,added_urls:[]})
  },resolve:async()=>({job,verified:true,open,questions:[]})}
  assert.deepEqual((await nativeScan(options)(plan)).jobs,[job])
  assert.deepEqual((await nativeScan(options)(plan)).jobs,[job])
  open=false
  assert.deepEqual((await nativeScan(options)(plan)).jobs,[])
  assert.deepEqual(calls[0].args,['/opt/career-ops/scan.mjs','--dry-run','--json'])
  assert.equal(calls[0].shell,false)
  assert.equal(calls[0].env.HOME,undefined)
  assert.equal(JSON.stringify(calls).includes('Tokio'),false)
})
test('empty plans, untrusted snapshots, pin drift and failed scans never launch drafting',async()=>{
  let calls=0
  const options={...config(),command:async()=>{calls++;return 'no'}}
  assert.deepEqual((await nativeScan(options)({titles:[],keywords:[],queries:[]})).jobs,[])
  await assert.rejects(nativeScan({...options,pin:'other'})(plan),/pin/)
  assert.equal(calls,0)
  await assert.rejects(nativeScan(options)(plan),/scan/)
  for(const change of [{verified:false},{job:{...job,description:''}},{job:{...job,url:'https://other.invalid'}},{questions:null}]){
    const scan=nativeScan({...config(),resolve:async()=>({verified:true,open:true,job,questions:[],...change})})
    assert.deepEqual((await scan(plan)).jobs,[])
  }
})
test('rendered resume must match ordered extracted claims and fit the page',async()=>{
  const input={job,resume:[{text:'Rust & Tokio <project>', 'evidence-ids':['p1']}],letter:[],answers:[]}
  let html
  const options={...config(),command:async({args})=>{
    html=readFileSync(args[1],'utf8')
    writeFileSync(args[2],samplePdf(input))
    return ''
  }}
  const ok={text:'Rust Developer Example Labs Selected work Rust & Tokio <project>',pages:1,clipped:false}
  for (const change of [{text:'invented'},{pages:2},{clipped:true}]){
    await assert.rejects(renderVerified({...options,extract:async()=>({...ok,...change})})(input),/pdf/)
  }
  assert.ok((await renderVerified({...options,extract:async()=>ok})(input)).length)
  assert.ok(html.includes('Rust &amp; Tokio &lt;project&gt;'))
})
test('tracker sync refuses approval alone and only updates a confirmed applied row once',async()=>{
  const calls=[]
  const options={...config(),command:async p=>{calls.push(p);return '{}'}}
  const h=history({root:join(options.root,'history')})
  const sync=tracker({...options,latest:h.latest,lookup:async()=>({id:job.id,row:17,identity:'b'.repeat(64),status:'evaluated'})})
  assert.equal(await sync(job.id),false)
  const latest=async()=>({to:'approved','job-id':job.id,digest:'a'.repeat(64)})
  const lookup=async()=>({id:job.id,row:17,identity:'b'.repeat(64),status:calls.length?'applied':'evaluated'})
  assert.equal(await tracker({...options,latest,lookup})(job.id),false)
  const applied=tracker({...options,latest:async()=>({...await latest(),to:'applied'}),lookup})
  assert.equal(await applied(job.id),true)
  assert.equal(await applied(job.id),false)
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].args.slice(1),['--row','17','applied','--expect-row','b'.repeat(64),'--expect-status','evaluated','--json'])
})
test('a form mentioning a skill cannot make an unrelated posting match',async()=>{
  const unrelated={...job,title:'Accountant',description:'Prepare reports.'}
  const scan=nativeScan({...config(),resolve:async()=>({verified:true,open:true,job:unrelated,questions:[{text:'Do you know Rust?'}]})})
  assert.deepEqual((await scan(plan)).jobs,[])
})
test('a private or incomplete board receipt never reaches the resolver',async()=>{
  for (const change of [{partial:[{}]},{errors:[{}]},{unverified_zero:[{}]},{dry_run:false},{added_urls:['https://127.0.0.1/test']}]){
    let calls=0
    const scan=nativeScan({...config(),command:async()=>JSON.stringify({...receipt,...change}),resolve:async()=>{calls++}})
    await assert.rejects(scan(plan),/scan-incomplete/)
    assert.equal(calls,0)
  }
})
