import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {createInterface} from 'node:readline/promises'
import {escapeHtml as escape} from '../native.ts'
import {preferences,parseYaml,select} from './preferences.ts'
import {boards,loadProviders,publicJson,readBoard} from './boards.ts'
import {daily} from './index.ts'

const clean=value=>String(value).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').trim()
const yaml=path=>parseYaml(readFileSync(path,'utf8'),basename(path))

function reviewPage(job,checks,digest,resume) {
  const facts=[job.location,job.workplaceType,job.employmentType,
    job.salary&&[job.salary.currency,job.salary.min,'–',job.salary.max].join(' ')].filter(Boolean)
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>Review opening</title>
<style>
body{background:#f4f6f4;color:#193335;font:17px/1.65 system-ui;margin:0}
main{max-width:47rem;margin:auto;padding:3rem 1.6rem;overflow-wrap:anywhere}
small{font-weight:600;color:#116458}h1{line-height:1.16;letter-spacing:-.02em}
header{border-top:4px solid #13645c;padding-top:1rem}
section{background:white;border:1px solid #d7dfdb;border-radius:12px;padding:1rem 1.3rem}
a{color:#125e55;font-weight:600}article{white-space:pre-wrap}code{font-size:.78rem}
</style><main>
<header><small>CAREER PILOT · DESKTOP REVIEW</small><h1>${escape(clean(job.title))}</h1>
<p>${escape(clean(job.company))} · ${escape(facts.map(clean).join(' · '))}</p></header>
<section><a href="${escape(pathToFileURL(resume).href)}">Review selected résumé PDF</a>
<p>${checks.length?'Check with the employer — '+escape(checks.join(', ')):'Check eligibility and all application answers.'}</p>
Return to Terminal to approve opening the employer form. You complete the fields and submit on the employer site.</section>
<h2>Employer description</h2><article>${escape(job.description)}</article>
<hr><small>Review version</small><br><code>${digest}</code></main></html>`
}

function choosePdf() {
  return execFileSync('/usr/bin/osascript',['-e','POSIX path of (choose file with prompt "Choose the résumé PDF to use for this review session" of type {"com.adobe.pdf"})'],{encoding:'utf8'}).trim()
}

export async function runDesktop(o) {
  if (!['check','scan','review','status'].includes(o.mode)) throw Error('Choose --check, --scan, --status or --review.')
  if (o.mode==='review' && !o.interactive) throw Error('Use an interactive owner terminal to review jobs.')
  if (!existsSync(o.prefs)) throw Error('Missing preferences.yaml. Use --preferences with its local path.')
  const prefs=preferences(yaml(o.prefs))
  const print=o.print
  if (o.mode==='status') {
    const queue=daily({root:o.root,prefs,clock:o.clock,fetchBoard:async()=>[]})
    print(queue.confirmed()+' confirmed today · '+queue.remaining()+' approvals left · '+queue.pending().length+' awaiting confirmation')
    for (const r of queue.recent()) print([r.day,r.status,r.company,r.title,r.url].map(clean).join(' · '))
    return
  }
  if (!o.portals || !existsSync(o.portals)) throw Error('No portals.yml found. Check the Career-Ops checkout.')
  const sources=boards(yaml(o.portals).tracked_companies,prefs)
  if (!sources.length) throw Error('No supported active boards. Check the tracked_companies list.')
  const providers=await o.load(o.checkout)
  print('Career Pilot   /   Desktop   /   '+o.mode)
  print(prefs.roles.length+' role filters · '+sources.length+' employer boards · daily cap '+prefs.limit)
  if (o.mode==='check') {print('Local checks passed. No employer requests.');return}
  mkdirSync(o.root,{recursive:true,mode:0o700})
  const lock=join(o.root,'desktop.lock')
  try {writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600})}
  catch {throw Error('Desktop queue locked. Check the recorded process before recovery.')}
  try {
    const settings={root:o.root,prefs,clock:o.clock,resume:o.resume,
      fetchBoard:board=>readBoard(board,providers[board.provider],o.read??publicJson)}
    const queue=daily(settings)
    const report=()=>print(queue.confirmed()+' confirmed today · '+queue.remaining()+' approvals left · '+queue.pending().length+' awaiting confirmation')
    async function settle(record) {
      const answer=await o.ask('Type submitted after employer confirmation, abandoned if you did not apply, or later: ')
      if (answer==='submitted') queue.confirm(record.id,record.digest)
      else if (answer==='abandoned') queue.abandon(record.id,record.digest)
    }
    if (o.mode==='review') {
      for (const record of queue.pending()) {
        print('Earlier approval · '+clean(record.company)+' / '+clean(record.title)+' · '+clean(record.url))
        await settle(record)
      }
    }
    report()
    if (!queue.remaining()) return
    print('Checking public employer boards. No résumé or preferences are sent.')
    const scan=await queue.scan(sources,done=>{if(done%10===0) print('Checked '+done+' of '+sources.length)})
    print(scan.found+' openings · '+scan.items.length+' new matches · '+scan.failed+' boards unavailable')
    if (scan.failed===sources.length) throw Error('No board responded. Check connectivity and retry.')
    if (o.mode==='scan') {
      for (const j of scan.items.slice(0,queue.remaining())) print([j.company,j.title,j.location,j.url].map(x=>clean(x??'')).join(' · '))
      return
    }
    if (!scan.items.length) return
    settings.resume??=choosePdf()
    for (const item of scan.items) {
      if (!queue.remaining()) break
      const digest=queue.version(item)
      const path=join(o.root,digest+'.html')
      const checks=select(prefs,item)
      writeFileSync(path,reviewPage(item,checks,digest,settings.resume),{mode:0o600})
      print('\n'+clean(item.company)+' / '+clean(item.title)+' · '+clean(item.location??'Location unknown'))
      print('Version '+digest)
      o.open(path)
      const answer=await o.ask('Type approve to open the employer form, dismiss to hide, quit to stop, or Enter to skip: ')
      if (answer==='quit') break
      if (answer==='dismiss') {queue.dismiss(item);continue}
      if (answer!=='approve') continue
      let record
      try {record=await queue.approve(item,digest)}
      catch {print('Could not reverify the opening and PDF. Nothing opened. Scan again.');continue}
      print('Use the selected PDF in Finder. Complete the form and press Submit yourself.')
      print(record.url)
      o.open('-R',record.pdf)
      const suffix={lever:'/apply',ashby:'/application',greenhouse:'#app'}[item.board.provider]
      o.open(record.url+suffix)
      await settle(record)
      report()
    }
  } finally {unlinkSync(lock)}
}

async function main() {
  const {values}=parseArgs({options:{status:{type:'boolean'},check:{type:'boolean'},scan:{type:'boolean'},review:{type:'boolean'},
    resume:{type:'string'},preferences:{type:'string'},portals:{type:'string'}}})
  const modes=['scan','check','review','status'].filter(mode=>values[mode])
  if (modes.length!==1) throw Error('Choose one of --check, --scan, --status or --review.')
  const home=homedir(),checkout=join(home,'Projects','career-ops')
  const data=join(home,'Documents','career-data')
  const portals=[join(data,'portals.yml'),join(checkout,'portals.yml'),join(checkout,'templates','portals.example.yml')].find(existsSync)
  const interactive=!!process.stdin.isTTY && !!process.stdout.isTTY
  let io
  async function ask(prompt) {
    io??=createInterface({input:process.stdin,output:process.stdout})
    return (await io.question(prompt)).trim().toLowerCase()
  }
  try {
    await runDesktop({mode:modes[0],prefs:values.preferences?resolve(values.preferences):join(data,'preferences.yaml'),
      portals:values.portals?resolve(values.portals):portals,checkout,root:join(home,'.career-pilot','desktop'),
      resume:values.resume?resolve(values.resume):undefined,interactive,clock:()=>new Date(),load:loadProviders,
      print:console.log,ask,
      open:(...args)=>execFileSync('/usr/bin/open',args,{stdio:'ignore'})})
  } finally {io?.close()}
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    console.error(error.code?'Could not finish. Check the selected files, application access and local checkout.':clean(error.message))
    process.exitCode=1
  })
}
