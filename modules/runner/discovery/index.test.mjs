import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const fresh=()=>mkdtempSync(join(tmpdir(),'pilot-'))
import {create} from './index.ts'
import {create as exa} from '../../discovery/exa/index.ts'
import {create as social} from '../../discovery/social/index.ts'
import fixture from '../../../fixtures/rust.json' with {type:'json'}
import {compile} from '../../profile/index.ts'
import {run} from '../index.ts'
import {create as history} from '../../history/index.ts'
import {create as drafting} from '../../drafting/index.ts'
import {match} from '../../matching/index.ts'
const plan=compile(fixture.profile)
const job={...fixture.jobs[0],url:'https://jobs.lever.co/example/1'}
const board={provider:'lever','board-id':'example',company:job.company,url:job.url,verified:true}
const founder={'source-url':'https://x.com/team/status/23',excerpt:'Hiring Rust'}
const mirror={'source-url':'https://news.invalid/1',excerpt:'Hiring Rust'}
const queries=[{query:'Rust',board:'lever:example',domains:['example.invalid']}]
const clock=()=>new Date('2026-01-01')
const confirm=job=>({job,verified:true,open:true,board:{...board,url:job.url}})
test('two locked runs, new native role after expiry, mirror yields one notice, persistent founder digest',async()=>{
  const root=fresh(),artifactsRoot=join(root,'artifacts')
  let now=+clock(),calls=0,notices=0,second=false
  const clockNow=()=>new Date(now++)
  const newer={...job,id:'lever:2',url:'https://jobs.lever.co/example/2'}
  const h=history({root:join(root,'history'),artifactsRoot,clock:clockNow})
  const d=drafting({artifactsRoot,renderer:()=>Buffer.from('%PDF-fake')})
  const local=async task=>task==='match'?{decision:'draft',reason:'project-evidence-match','resume-id':'backend','evidence-ids':['p1']}:
    {resume:[{text:fixture.profile.evidence[0].text,'evidence-ids':['p1']}],letter:[],answers:[]}
  let tracked=[]
  async function cycle(){
    const x=exa({root,clock:clockNow,approved:['Rust'],domains:['example.invalid'],transport:async()=>{
      calls++;return [{url:mirror['source-url'],title:'Rust job'}]
    }})
    const s=social({root,clock:clockNow,manual:second?[founder,mirror]:[founder]})
    const scanner=create({root,clock:clockNow,queries,tracked,search:x.search,stats:x.stats,collect:s.collect,dismissed:s.dismissed,
      nativeScan:async()=>second?{jobs:[job,newer],outcomes:{'lever:example':'success'}}:{jobs:[]},
      confirmPosting:async lead=>lead.excerpt==='Hiring Rust'&&lead.source==='manual'&&lead['source-url']===founder['source-url']?null:confirm(second?newer:job)})
    const result=await run(fixture.profile,{...h,compile,match,draft:d.draft,scan:scanner.scan,notify:async()=>{notices++}},local,null,{root,artifactsRoot},clockNow)
    return {...scanner.report(),result}
  }
  const first=await cycle()
  assert.equal(first.proposals.length,1)
  assert.equal(first.leads.length,1)
  assert.equal(notices,1)
  tracked=first.proposals
  assert.equal((await cycle()).counts['cache-hits'],1)
  now+=13*3600000
  second=true
  const next=await cycle()
  assert.equal(next.counts['skipped-board-queries'],1)
  assert.equal(next.counts.duplicates,1)
  assert.equal(next.leads.length,1)
  assert.equal(next.proposals.length,0)
  assert.equal(calls,1)
  assert.equal(notices,2)
  assert.equal((await cycle()).counts['new-leads'],0)
  assert.equal(notices,2)
})
test('optional outage, empty target, scoped coverage and conflicting or closed confirmations',async()=>{
  const root=fresh()
  let calls=0
  const base={root,clock,nativeScan:async()=>({jobs:[job],outcomes:{'lever:example':'failed'}}),queries,
    confirmPosting:async()=>null}
  assert.deepEqual(await create(base).scan(plan),[job])
  const scanner=create({...base,search:async()=>{calls++;throw Error('offline')}})
  assert.deepEqual(await scanner.scan({titles:[],queries:[],keywords:[]}),[])
  assert.deepEqual(await scanner.scan(plan),[job])
  assert.equal(calls,1)
  for(const response of [null,{...confirm(job),open:false},{...confirm(job),verified:false},confirm({...job,description:''})]){
    assert.deepEqual(await create({...base,nativeScan:async()=>({jobs:[]}),collect:async()=>[mirror],confirmPosting:async()=>response}).scan(plan),[])
  }
  const conflict=create({...base,collect:async()=>[mirror],confirmPosting:async()=>confirm({...job,title:'Systems Engineer'})})
  assert.deepEqual(await conflict.scan(plan),[])
  assert.equal(conflict.report().proposals.length,0)
})
test('dismissal hides old leads and later official confirmation promotes once',async()=>{
  const root=fresh()
  const s=social({root,clock,manual:[founder,mirror]})
  let verified=false
  const open=()=>create({root,clock,collect:s.collect,dismissed:s.dismissed,nativeScan:async()=>({jobs:[]}),confirmPosting:async()=>verified?confirm(job):null})
  const a=open()
  await a.scan(plan)
  s.dismiss(a.report().leads[0].key)
  const b=open()
  await b.scan(plan)
  assert.equal(b.report().leads.length,1)
  verified=true
  const c=open()
  assert.deepEqual(await c.scan(plan),[job])
  assert.equal(c.report().leads.length,0)
})
