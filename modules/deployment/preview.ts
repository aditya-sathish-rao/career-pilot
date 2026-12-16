import {randomBytes} from 'node:crypto'
import {mkdir,rename,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {create,readApplicationVersion} from '../history/index.ts'
import type {ApplicationRecord} from '../history/artifacts.ts'
import type {Claim} from '../../contracts/v1.ts'
import {readState,saveState} from '../discovery/exa/index.ts'
import {escapeHtml as escape} from './native.ts'

function page(record:ApplicationRecord,digest:string) {
  const {job,kit,evidence}=record
  function claim(c:Claim) {
    return '<p>'+escape(c.text)+' <small>'+c['evidence-ids'].map(escape).join(', ')+'</small></p>'
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Application review</title>
<style>
*{box-sizing:border-box}body{background:#f5f6f3;color:#192d30;font:17px/1.55 system-ui;margin:0}
main{max-width:42rem;padding:clamp(1.2rem,5vw,3rem);margin:auto;overflow-wrap:anywhere}
header{border-top:4px solid #13645c;padding-top:1rem}small{font-size:.8rem;color:#12605b;font-weight:600}
h1{font-size:clamp(1.7rem,6vw,2.4rem);line-height:1.15;margin:.6rem 0}h2{font-size:1.12rem;border-top:1px solid #cbd6d1;padding-top:1.25rem;margin-top:1.6rem}
a{color:#135e58}a.pdf{display:inline-block;background:#105e58;color:white;padding:.8rem 1rem;text-decoration:none;border-radius:.4rem}
code{display:block;font-size:.8rem}p{white-space:pre-wrap}
</style></head><body><main>
<header><small>CAREER PILOT · READ ONLY</small><h1>${escape(job.title)}</h1>${escape(job.company)}</header>
<p>Manual review · Confirm the exact version in the owner terminal.</p>
<a class="pdf" href="kit.pdf">Open the saved résumé PDF</a>
<h2>Résumé</h2>${kit.resume.map(claim).join('')}
<h2>Cover letter</h2>${kit.letter.map(claim).join('')||'<p>No letter provided.</p>'}
<h2>Application answers</h2>${kit.answers.map(a=>'<strong>'+escape(a.question)+'</strong>'+(a.answer?claim(a.answer):'<p>Unanswered</p>')).join('')||'<p>No questions.</p>'}
<h2>Supporting evidence</h2>${evidence.map(e=>'<small>'+escape(e.id)+' · '+escape(e.level)+'</small><p>'+escape(e.text)+'</p>').join('')}
<h2>Listing</h2><p>${escape(job.description.replace(/\nApplication questions \[.*\]$/,''))}</p>
<h2>Version</h2><code>${digest}</code>
<p><a href="http://127.0.0.1:3000/">Career-Ops on this Mac</a></p>
</main></body></html>`
}

type Entry={'job-id':string,digest:string,reference:string}
const registry=(root:string)=>join(root,'reviews','references.json')

export async function resolveReview(root:string,reference:string) {
  if (!/^[a-f0-9]{48}$/.test(reference)) throw Error('stale-review')
  const row=readState<Entry[]>(registry(root),[]).find(r=>r.reference===reference)
  if (!row) throw Error('stale-review')
  const history=create({root:join(root,'history')})
  const current=await history.latest(row['job-id'])
  if (current?.to!=='pending-owner' || current.digest!==row.digest) throw Error('stale-review')
  const version=await readApplicationVersion(join(root,'artifacts'),row['job-id'],row.digest).catch(()=>null)
  if (!version || version.digest!==row.digest || version.record.job.id!==row['job-id']) throw Error('stale-review')
  const path=join(version.directory,'review.html')
  const temp=path+'.'+randomBytes(12).toString('hex')
  await writeFile(temp,page(version.record,version.digest),{flag:'wx',mode:0o600})
  await rename(temp,path)
  return path
}

export async function preview(root:string,id:string,digest:string) {
  await mkdir(join(root,'reviews'),{recursive:true,mode:0o700})
  const entries=readState<Entry[]>(registry(root),[])
  let entry=entries.find(r=>r['job-id']===id && r.digest===digest)
  if (!entry) {
    entry={'job-id':id,digest,reference:randomBytes(24).toString('hex')}
    saveState(registry(root),[...entries,entry])
  }
  const path=await resolveReview(root,entry.reference)
  return {...entry,path,pdf:join(dirname(path),'kit.pdf')}
}
