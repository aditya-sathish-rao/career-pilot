import {isAbsolute,join} from 'node:path'
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import type {Job,Plan,Event} from '../../contracts/v1.ts'
import type {RenderInput} from '../drafting/index.ts'
import {create as snapshot} from '../discovery/index.ts'
import {publicLink,readState,saveState} from '../discovery/exa/index.ts'

export const careerOpsPin='22a615dd3907d924bbb2995dbe76f64056a73f2e'
export type Command={file:string,args:string[],cwd:string,env:Record<string,string>,shell:false,timeout:number}
export type Runtime={checkout:string,root:string,pin:string,command:(request:Command)=>Promise<string>}
export type Question={text:string,required?:boolean}
export type Posting={job:Job,verified:boolean,open:boolean,questions:Question[]}
export type Resolver=(url:string)=>Promise<Posting|null>
export type Extract=(bytes:Buffer)=>Promise<{text:string,pages:number,clipped:boolean}>

function command(runtime:Runtime,script:string,args:string[]) {
  if (runtime.pin!==careerOpsPin || !isAbsolute(runtime.checkout) || !isAbsolute(runtime.root)) throw Error('pin-required')
  return runtime.command({file:process.execPath,args:[join(runtime.checkout,script),...args],
    cwd:runtime.checkout,env:{CAREER_OPS_ROOT:runtime.root},shell:false,timeout:120000})
}

function form(questions:Question[]) {
  if (!Array.isArray(questions)) throw Error('missing-form')
  const seen=new Set<string>()
  return questions.map(q=>{
    if (typeof q?.text!=='string' || !q.text.trim() || seen.has(q.text.trim()) ||
        (q.required!==undefined && typeof q.required!=='boolean')) throw Error('invalid-form')
    const text=q.text.trim()
    seen.add(text)
    return {text,required:q.required!==false}
  })
}

export function nativeScan(options:Runtime & {resolve:Resolver}) {
  return async (plan:Plan)=>{
    const forms=new Map<string,Question[]>()
    if (!plan.titles.length && !plan.keywords.length) return {jobs:[],forms,held:0}
    let receipt
    try {
      receipt=JSON.parse(await command(options,'scan.mjs',['--dry-run','--json']))
    } catch(error) {
      if (error instanceof Error && error.message==='pin-required') throw error
      throw Error('scan-unavailable')
    }
    if (receipt?.version!=='careerops.scan.receipt@1' || receipt.dry_run!==true ||
        !Array.isArray(receipt.added_urls) || receipt.added!==receipt.added_urls.length ||
        !receipt.added_urls.every(publicLink) ||
        ![receipt.errors,receipt.partial,receipt.unverified_zero].every(a=>Array.isArray(a)&&!a.length))
      throw Error('scan-incomplete')
    const cache=join(options.root,'native-urls.json')
    const prior=readState<string[]>(cache,[])
    if (!Array.isArray(prior) || !prior.every(publicLink)) throw Error('scan-state')
    const urls=new Set<string>([...prior,...receipt.added_urls])
    const records:Job[]=[]
    const disputed=new Set<string>()
    let held=0
    for (const url of urls) {
      try {
        const posting=await options.resolve(url)
        if (posting?.verified!==true || posting.job?.url!==url) throw Error('unverified')
        if (posting.open===false) { urls.delete(url); continue }
        const job=posting.job
        if (posting.open!==true || ![job.id,job.description,job.title,job.company].every(v=>typeof v==='string' && v.trim()))
          throw Error('incomplete')
        const questions=form(posting.questions)
        if (forms.has(job.id) && JSON.stringify(forms.get(job.id))!==JSON.stringify(questions)) disputed.add(job.id)
        forms.set(job.id,questions)
        records.push(job)
      } catch { held++ }
    }
    await mkdir(options.root,{recursive:true,mode:0o700})
    saveState(cache,[...urls])
    const source=snapshot({records})
    const jobs=await source.scan(plan)
    for (const conflict of source.conflicts()) for (const job of conflict.records) disputed.add(job.id)
    const eligible=jobs.filter(job=>!disputed.has(job.id) && forms.has(job.id))
    // Bind form changes to the runner fingerprint only after discovery has matched the listing.
    const bound=eligible.map(job=>{
      const questions=forms.get(job.id)!
      if (!questions.length) return job
      return {...job,description:job.description+'\nApplication questions '+JSON.stringify(questions)}
    })
    return {jobs:bound,forms,held:held+disputed.size}
  }
}

export const escapeHtml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const normalize=(s:string)=>s.trim().replace(/\s+/g,' ')

export function renderVerified(options:Runtime & {extract:Extract}) {
  return async (input:RenderInput)=>{
    const lines=[input.job.title,input.job.company,'Selected work',...input.resume.map(c=>c.text)]
    const html='<!doctype html><meta charset="utf-8"><style>body{font:12pt system-ui;color:#162535;margin:36pt}h1{font-size:22pt}</style>'+
      lines.map((value,i)=>i===0?'<h1>'+escapeHtml(value)+'</h1>':'<p>'+escapeHtml(value)+'</p>').join('')
    await mkdir(options.root,{recursive:true,mode:0o700})
    const dir=await mkdtemp(join(options.root,'render-'))
    try {
      const source=join(dir,'resume.html'),target=join(dir,'resume.pdf')
      await writeFile(source,html,{mode:0o600})
      await command(options,'generate-pdf.mjs',[source,target,'--kind=cv','--max-pages=1','--strict-pages','--strict-fact-check'])
      const bytes=await readFile(target)
      const output=await options.extract(Buffer.from(bytes))
      if (!bytes.subarray(0,5).equals(Buffer.from('%PDF-')) || output.pages!==1 || output.clipped!==false ||
          normalize(output.text)!==normalize(lines.join(' '))) throw Error('pdf-mismatch')
      return bytes
    } catch { throw Object.assign(Error('pdf-unverified'),{code:'pdf-unverified'}) }
    finally { await rm(dir,{recursive:true,force:true}) }
  }
}

export function tracker(options:Runtime & {
  latest:(id:string)=>Promise<Event|null>,
  lookup:(id:string)=>Promise<{id:string,row:number,status:string,identity:string}|null>
}) {
  return async (id:string)=>{
    const event=await options.latest(id)
    if (event?.to!=='applied' || event['job-id']!==id || !event.digest) return false
    const row=await options.lookup(id)
    if (!row || row.id!==id || row.status!=='evaluated' || !Number.isSafeInteger(row.row) || row.row<1 ||
        !/^[0-9a-f]{64}$/.test(row.identity)) return false
    await command(options,'set-status.mjs',['--row',String(row.row),'applied','--expect-row',row.identity,'--expect-status','evaluated','--json'])
    const current=await options.lookup(id)
    return current?.id===id && current.row===row.row && current.status==='applied'
  }
}
