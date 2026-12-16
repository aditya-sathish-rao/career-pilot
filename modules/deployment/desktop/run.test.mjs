import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {runDesktop} from './run.mjs'
function setup(){
  const root=mkdtempSync(join(tmpdir(),'pilot-cli-')),seen=[],out=[]
  const resume=join(root,'synthetic.pdf')
  writeFileSync(resume,'%PDF-test')
  const prefs=join(root,'preferences.yaml')
  writeFileSync(prefs,'target-roles: [Developer]\ndaily-application-limit: 10\n')
  const portals=join(root,'portals.yml')
  writeFileSync(portals,'tracked_companies:\n  - name: Fiction\n    careers_url: https://jobs.lever.co/fiction\n')
  const options={prefs,portals,root,resume,checkout:root,clock:()=>new Date(),interactive:true,
    print:line=>out.push(line),ask:async()=> 'quit',open:(...args)=>seen.push(args),
    load:async()=>({lever:{fetch:async()=>[{company:'Fiction',description:'Rust <script>test</script>',title:'Developer',
      listingIdentity:{board_slug:'fiction',posting_id:'111',ats_provider:'lever'},url:'https://jobs.lever.co/fiction/111'}]}})}
  return {seen,out,options}
}
test('check makes zero source calls, scan cannot open a form, and approval reveals the exact PDF',async()=>{
  const {options,seen,out}=setup()
  await runDesktop({...options,mode:'check',load:async()=>({lever:{fetch:()=>assert.fail()}})})
  await runDesktop({...options,mode:'scan'})
  assert.equal(seen.length,0)
  const answers=['approve','submitted']
  await runDesktop({...options,mode:'review',ask:async()=>answers.shift()??'quit'})
  assert.ok(seen.some(row=>row.includes('https://jobs.lever.co/fiction/111/apply')))
  const preview=seen.find(row=>row[0].endsWith('.html'))[0]
  assert.match(readFileSync(preview,'utf8'),/&lt;script&gt;/)
  assert.ok(out.some(line=>line.includes('1 confirmed')))
  seen.length=0
  await runDesktop({...options,mode:'review'})
  assert.equal(seen.length,0)
})
test('no approval or piped decision can open an employer site',async()=>{
  const {options,seen}=setup()
  await assert.rejects(runDesktop({...options,mode:'review',interactive:false}))
  await runDesktop({...options,mode:'review'})
  assert.ok(seen.every(row=>row[0].endsWith('.html')))
})
test('failed browser launch leaves an outstanding approval and no second launch',async()=>{
  const {options,seen}=setup()
  const run={...options,mode:'review',ask:async()=> 'approve',open:(...args)=>{
    seen.push(args)
    if(args[0].startsWith('https://')) throw Error('unavailable')
  }}
  await assert.rejects(runDesktop(run))
  assert.equal(seen.at(-1)[0],'https://jobs.lever.co/fiction/111/apply')
  const prompts=[]
  await runDesktop({...run,ask:async prompt=>{prompts.push(prompt);return 'later'}})
  assert.equal(prompts.length,1)
  assert.equal(seen.filter(args=>args[0].startsWith('https:')).length,1)
})
test('status uses saved confirmations without scanning, sending or opening anything',async()=>{
  const {options,seen,out}=setup()
  const answers=['approve','submitted']
  await runDesktop({...options,mode:'review',ask:async()=>answers.shift()??'quit'})
  seen.length=out.length=0
  await runDesktop({...options,mode:'status',load:async()=>assert.fail('no board access')})
  assert.ok(out.some(line=>line.includes('1 confirmed')))
  assert.ok(out.some(line=>line.includes('Fiction')))
  assert.equal(seen.length,0)
})
test('desktop check accepts a final tab-only line without rewriting preferences',async()=>{
  const {options,out}=setup()
  const text='target-roles: [Developer]\r\ndaily-application-limit: 12\r\n\t'
  writeFileSync(options.prefs,text)
  await runDesktop({...options,mode:'check'})
  assert.ok(out.some(line=>line.includes('daily cap 12')))
  assert.equal(readFileSync(options.prefs,'utf8'),text)
})
test('invalid indentation identifies the input and line without repeating private values',async()=>{
  const {options}=setup()
  writeFileSync(options.portals,'tracked_companies:\n\t- name: private-example\n')
  await assert.rejects(runDesktop({...options,mode:'check'}),error=>
    /portals.yml.*line 2/.test(error.message) && !error.message.includes('private-example'))
})
