import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {deploy,resolveReview,isolatedSender} from './index.ts'
import {example} from './example.mjs'

const fresh=()=>mkdtempSync(join(tmpdir(),'pilot-deploy-'))
test('native dry run, exact private preview, pending delivery, restart and stale read refusal',async()=>{
  const root=fresh()
  const options=example(root)
  const result=await deploy(options)
  assert.deepEqual(result.jobs.map(j=>j.state),['pending-owner','held','skipped'])
  assert.equal(result.reviews.length,1)
  assert.equal(result.notices.length,0)
  assert.equal(options.calls.length,0)
  const review=result.reviews[0]
  const path=await resolveReview(root,review.reference)
  assert.equal(statSync(path).mode&0o777,0o600)
  const html=readFileSync(path,'utf8')
  for(const token of [review.digest,'kit.pdf','p1','project','Cover letter','What have you built','width=device-width']) assert.ok(html.includes(token),token)
  assert.doesNotMatch(html,/<script|<form|approve|onclick/i)
  options.flags.notify=true
  const second=await deploy(options)
  assert.equal(second.notices[0].status,'delivered')
  assert.equal(options.calls.length,1)
  assert.ok(options.calls[0].message['view-link'].endsWith(review.reference))
  assert.doesNotMatch(JSON.stringify(options.calls),/Tokio|Example Labs|demo:1|resume|@/)
  await deploy(options)
  assert.equal(options.calls.length,1)
  writeFileSync(review.pdf,'changed')
  await assert.rejects(resolveReview(root,review.reference),/stale/)
})
test('guard missing dependencies, unverified required review, disabled skills and simulated outage',async()=>{
  const root=fresh(),o=example(root)
  for(const change of [{review:'deepseek'},{model:'other'},{pin:'unknown'},{command:null},{localFetch:null},{extract:null}])
    await assert.rejects(deploy({...o,...change}),/preflight/)
  const off=structuredClone(o.profile)
  off.skills[0].enabled=false
  const failed=async()=>{throw Error('private data')}
  assert.equal((await deploy({...o,profile:off,command:failed})).jobs.length,0)
  const result=await deploy({...o,localFetch:failed})
  assert.equal(result.reviews.length,0)
  assert.doesNotMatch(JSON.stringify(result),/private data/)
})
test('requiredness comes from verified form and changed questions invalidate pending versions',async()=>{
  const root=fresh(),o=example(root)
  const resolve=o.resolve
  let required=false
  o.resolve=async url=>({...await resolve(url),questions:[{text:'Portfolio (optional)',required}]})
  const fetch=o.localFetch
  o.localFetch=async(url,init)=>{
    const response=await fetch(url,init)
    const envelope=await response.json()
    const output=JSON.parse(envelope.message.content)
    if(output.resume) output.answers=[]
    return {ok:true,json:async()=>({message:{content:JSON.stringify(output)}})}
  }
  const first=await deploy(o)
  assert.equal(first.reviews.length,1)
  required=true
  await deploy(o)
  assert.equal((await deploy(o)).jobs[0].state,'held')
  await assert.rejects(resolveReview(root,first.reviews[0].reference),/stale/)
})
test('only an approved ntfy grant launches, timeouts and denial stay pending',async()=>{
  const launches=[]
  const opts={phone:example(fresh()).phone,enabled:true,offline:false,clock:()=>new Date('2026-01-01'),timeoutMs:15,
    grant:{purpose:'ntfy',approved:true,expires:'2026-01-02'},
    launch:async request=>{launches.push(request);return {ok:true,receipt:'receipt'}}}
  const packet={destination:'https://ntfy.private.invalid/',topic:'pilot-private',message:{title:'Application review ready',body:'Open the private dashboard to review.','view-link':'https://reviews.private.invalid/review/abcdefghijklmnop'}}
  for(const change of [{offline:true},{enabled:false},{grant:null},{grant:{...opts.grant,expires:'2025-01-01'}},{grant:{...opts.grant,purpose:'exa'}}])
    assert.equal((await isolatedSender({...opts,...change})(packet)).ok,false)
  assert.equal(launches.length,0)
  assert.equal((await isolatedSender(opts)(packet)).ok,true)
  assert.deepEqual(launches[0].env,{})
  assert.equal(launches[0].purpose,'ntfy')
  assert.equal((await isolatedSender({...opts,launch:()=>new Promise(()=>{})})(packet)).ok,false)
})
test('a failed notice stays pending and a disabled source never marks it delivered',async()=>{
  const o=example(fresh())
  o.flags.notify=true
  const send=o.transport
  o.transport=async()=>{throw Error('private-data')}
  const failed=await deploy(o)
  assert.equal(failed.notices[0].status,'failed')
  o.flags.notify=false
  assert.deepEqual((await deploy(o)).notices,[])
  o.flags.notify=true
  o.transport=send
  assert.equal((await deploy(o)).notices[0].status,'delivered')
  await deploy(o)
  assert.equal(o.calls.length,1)
})
test('PDF verification failure holds, and official listing markup remains inert in review',async()=>{
  const o=example(fresh())
  const resolve=o.resolve
  o.resolve=async url=>{
    const result=await resolve(url)
    return {...result,job:{...result.job,description:result.job.description+' <script>bad()</script>'}}
  }
  const bad=await deploy({...o,root:fresh(),extract:async()=>({text:'wrong',pages:1,clipped:false})})
  assert.equal(bad.jobs[0].state,'held')
  assert.equal(bad.reviews.length,0)
  const good=await deploy(o)
  const page=readFileSync(good.reviews[0].path,'utf8')
  assert.match(page,/&lt;script&gt;/)
  assert.doesNotMatch(page,/<script>/)
})
test('a grant cannot route messages to a different host or send extra fields',async()=>{
  const o=example(fresh())
  let count=0
  const send=isolatedSender({enabled:true,offline:false,clock:()=>new Date('2026-01-01'),phone:o.phone,
    grant:{purpose:'ntfy',approved:true,expires:'2026-01-02'},launch:async()=>{count++;return {ok:true}}})
  const packet={destination:o.phone.destination,topic:o.phone.topic,message:{title:'Application review ready',body:'Open the private dashboard to review.','view-link':'https://reviews.private.invalid/review/abcdefghijklmnop'}}
  for (const change of [{destination:'https://other.invalid/'},{topic:'another-topic'},{profile:'private'},{message:{...packet.message,body:'secret'}},{message:{...packet.message,'view-link':'https://other.invalid/review/abcdefghijklmnop'}}])
    assert.equal((await send({...packet,...change})).ok,false)
  assert.equal(count,0)
  assert.equal((await send(packet)).ok,true)
})
