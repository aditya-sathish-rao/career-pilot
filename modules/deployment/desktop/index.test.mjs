import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs'
import {daily} from './index.ts'
import {preferences} from './preferences.ts'
function setup(){
  const root=mkdtempSync(join(tmpdir(),'desktop-pilot-'))
  let now=new Date(2026,11,16,23,30)
  const board={key:'lever:demo',provider:'lever',name:'Example',careers_url:'https://jobs.lever.co/demo'}
  const jobs=Array.from({length:20},(_,i)=>({id:'lever:demo:'+i,title:'Rust Developer',description:'Build Rust '+i,company:'Example',board,url:board.careers_url+'/'+i}))
  const prefs=preferences({'target-roles':['Rust Developer'],'daily-application-limit':12})
  const resume=join(root,'test.pdf')
  writeFileSync(resume,'%PDF-synthetic')
  const options={root,prefs,clock:()=>now,resume,fetchBoard:async()=>jobs}
  return {jobs,options,open:()=>daily(options),tomorrow:()=>{now=new Date(2026,11,17,0,30)}}
}
test('daily limit survives restart, confirmed applications stay closed and rollover is local',async()=>{
  const f=setup()
  const q=f.open()
  assert.equal(q.pending().length,0)
  for(const job of f.jobs.slice(0,12)){
    const ref=await q.approve(job,q.version(job))
    assert.ok(ref.pdf.endsWith('.pdf'))
    assert.equal(readFileSync(ref.pdf,'utf8'),'%PDF-synthetic')
    q.confirm(ref.id,ref.digest)
  }
  const next=f.open()
  assert.equal(next.remaining(),0)
  await assert.rejects(next.approve(f.jobs[12],next.version(f.jobs[12])),/limit/)
  f.tomorrow()
  assert.equal(next.remaining(),12)
  assert.equal(next.candidates(f.jobs).length,8)
  assert.equal(next.candidates([f.jobs[0]]).length,0)
})
test('revalidation holds expired, changed or ambiguous job, PDF change and stale approvals',async()=>{
  for (const mode of ['expired','changed','duplicate','pdf','stale']){
    const f=setup(),item=f.jobs[0]
    f.options.fetchBoard=async()=>mode==='expired'?[]:mode==='changed'?[{...item,title:'Changed'}]:mode==='duplicate'?[item,item]:[item]
    const q=f.open(),digest=q.version(item)
    if(mode==='pdf') writeFileSync(f.options.resume,'%PDF-new')
    await assert.rejects(q.approve(item,mode==='stale'?'x':digest))
    assert.equal(q.remaining(),12)
  }
})
test('a crash after approval cannot trigger another handoff, confirmation requires current version',async()=>{
  const f=setup(),q=f.open(),item=f.jobs[0]
  const record=await q.approve(item,q.version(item))
  const next=f.open()
  assert.equal(next.pending().length,1)
  assert.equal(next.candidates([item]).length,0)
  await assert.rejects(next.approve(item,record.digest))
  assert.throws(()=>next.confirm(item.id,'changed'))
  next.confirm(item.id,record.digest)
  assert.equal(next.pending().length,0)
  assert.throws(()=>next.confirm(item.id,record.digest))
})
test('failure on one board leaves other jobs, duplicate and excluded roles stay out',async()=>{
  const f=setup(),q=f.open(),job=f.jobs[0]
  f.options.fetchBoard=async b=>{if(b.key==='bad') throw Error('offline');return [job,job,{...job,id:'other',title:'Sales'}]}
  const scan=await q.scan([{key:'bad'},job.board])
  assert.equal(scan.failed,1)
  assert.equal(scan.items.length,1)
  q.dismiss(job)
  assert.equal(f.open().candidates([job]).length,0)
})
test('saved copy has a usable upload filename and confirmation refuses changed bytes',async()=>{
  const f=setup(),q=f.open(),job=f.jobs[0]
  const record=await q.approve(job,q.version(job))
  assert.ok(record.pdf.endsWith('/resume.pdf'))
  writeFileSync(record.pdf,'modified')
  assert.throws(()=>q.confirm(record.id,record.digest))
  assert.equal(q.confirmed(),0)
})
