import {isAbsolute,join} from 'node:path'
import {mkdir} from 'node:fs/promises'
import type {Profile,Job} from '../../contracts/v1.ts'
import {compile} from '../profile/index.ts'
import {createLocal,match} from '../matching/index.ts'
import {create as drafting} from '../drafting/index.ts'
import {create as history} from '../history/index.ts'
import {create as phone,createFileStore} from '../phone/index.ts'
import type {NoticePacket,Transport,TransportResult,PhoneConfig} from '../phone/index.ts'
import {run} from '../runner/index.ts'
import {careerOpsPin,nativeScan,renderVerified} from './native.ts'
import type {Runtime,Extract,Resolver,Question} from './native.ts'
import {preview} from './preview.ts'
export {resolveReview} from './preview.ts'

type Sender={
  phone:PhoneConfig,
  enabled:boolean,offline:boolean,clock:()=>Date,timeoutMs?:number,
  grant?:{purpose:string,approved:boolean,expires:string},
  launch:(request:{purpose:'ntfy',env:Record<string,string>,packet:NoticePacket},signal:AbortSignal)=>Promise<TransportResult>
}

export function isolatedSender(options:Sender):Transport {
  return async packet=>{
    const unavailable={ok:false,error:'unavailable'} as const
    const {grant}=options
    if (options.enabled!==true || options.offline!==false || grant?.approved!==true ||
        grant.purpose!=='ntfy' || !(Date.parse(grant.expires)>+options.clock())) return unavailable
    const {phone}=options
    const message=packet?.message
    if (!phone || !message || Object.keys(packet).length!==3 || Object.keys(message).length!==3 ||
        packet.destination!==phone.destination || packet.topic!==phone.topic ||
        message.title!=='Application review ready' || message.body!=='Open the private dashboard to review.' ||
        !phone.destination.startsWith('https://') || !phone.dashboardUrl.startsWith('https://') ||
        typeof message['view-link']!=='string') return unavailable
    const prefix=phone.dashboardUrl.replace(/\/?$/,'/')+'review/'
    if (!message['view-link'].startsWith(prefix) || !/^[a-zA-Z0-9_-]{16,128}$/.test(message['view-link'].slice(prefix.length)))
      return unavailable
    const controller=new AbortController()
    let timer:NodeJS.Timeout|undefined
    try {
      const timeout=new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>{controller.abort();reject(Error('timeout'))},options.timeoutMs??8000)
      })
      const result=await Promise.race([options.launch({purpose:'ntfy',env:{},packet:structuredClone(packet)},controller.signal),timeout])
      return result?.ok===true?{ok:true}:unavailable
    } catch { return unavailable }
    finally { clearTimeout(timer) }
  }
}

type Options=Runtime & {
  profile:Profile,clock:()=>Date,model:string,review:'manual',resolve:Resolver,extract:Extract,
  localFetch:typeof fetch,flags:{native:boolean,local:boolean,render:boolean,notify:boolean},
  phone?:PhoneConfig,transport?:Transport,sender?:Omit<Sender,'phone'|'clock'|'enabled'>
}

export async function deploy(options:Options) {
  const {profile,clock,root,flags,model}=options
  if (!isAbsolute(root) || !isAbsolute(options.checkout) || options.pin!==careerOpsPin ||
      options.review!=='manual' || !['qwen3.5:4b','qwen3.5:9b'].includes(model) ||
      ![options.command,options.resolve,options.extract,options.localFetch,clock].every(f=>typeof f==='function') ||
      flags?.native!==true || flags.local!==true || flags.render!==true) throw Error('preflight-unavailable')
  compile(profile)
  await mkdir(root,{recursive:true,mode:0o700})
  const artifactsRoot=join(root,'artifacts')
  const h=history({root:join(root,'history'),artifactsRoot,clock})
  const scan=nativeScan({...options,root:join(root,'career-ops')})
  const renderer=renderVerified({...options,root:join(root,'career-ops')})
  const local=createLocal({model,timeoutMs:180000,fetch:(url:string,init:RequestInit)=>
    options.localFetch(url,{...init,redirect:'error'})})
  let forms=new Map<string,Question[]>()
  let held=0
  const listing=(job:Job)=>{
    const form=forms.get(job.id)
    const suffix=form?.length?'\nApplication questions '+JSON.stringify(form):''
    return suffix && job.description.endsWith(suffix)?{...job,description:job.description.slice(0,-suffix.length)}:job
  }
  const lookup=async({jobId,digest}:{jobId:string,digest:string})=>(await preview(root,jobId,digest)).reference
  const notify=async(id:string,digest:string)=>{
    if (!options.phone) throw Error('notification-unavailable')
    const transport=options.sender?isolatedSender({...options.sender,phone:options.phone,clock,enabled:flags.notify===true}):options.transport
    if (!transport) throw Error('notification-unavailable')
    const sender=phone({config:options.phone,transport,resolveReviewLink:lookup,
      store:createFileStore({root:join(root,'acknowledgements')})})
    await sender.notify(id,digest)
  }
  const result=await run(profile,{
    compile,
    match:(profile,job,model)=>match(profile,listing(job),model),
    append:h.append,latest:h.latest,notify,
    pendingNotices:flags.notify===true?h.pendingNotices:async()=>[],
    async scan(plan) {
      const snapshot=await scan(plan)
      forms=snapshot.forms
      held=snapshot.held
      return snapshot.jobs
    },
    async draft(profile,job,selection,model,feedback) {
      const form=forms.get(job.id)
      if (!form) throw Error('missing-form')
      const questions=form.map(q=>q.required===false?q.text+' (optional)':q.text)
      const d=drafting({artifactsRoot,renderer,questions})
      const kit=await d.draft(profile,listing(job),selection,model,feedback)
      if (kit.answers.length!==form.length || form.some((q,i)=>kit.answers[i].question!==questions[i] ||
          (q.required!==false && !kit.answers[i].answer?.text.trim())))
        throw Object.assign(Error('incomplete-kit'),{code:'incomplete-kit'})
      return kit
    }
  },local,null,{root:join(root,'state'),artifactsRoot},clock)
  const reviews=[]
  for (const job of result.jobs) {
    if (job.state==='pending-owner' && job.digest) reviews.push(await preview(root,job['job-id'],job.digest))
  }
  return {...result,reviews,'unverified-openings':held}
}
