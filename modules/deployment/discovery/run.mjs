import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {dryRun} from './index.ts'

const args=process.argv.slice(2)
const switches=['exa','social','research','direct-x','portals','pilot']
if (args.some(arg=>!switches.some(name=>arg==='--'+name))) {
  console.error('Offline only. Choose '+switches.map(name=>'--'+name).join(', ')+'. No live services are configured.')
  process.exitCode=2
} else {
  const root=await mkdtemp(join(tmpdir(),'career-pilot-wave-4-'))
  const flags=Object.fromEntries(args.map(arg=>[arg.slice(2),true]))
  const start=Date.UTC(2026,11,16)
  console.log('CAREER PILOT  /  OFFLINE  /  Synthetic data · manual review')
  console.log('No live calls, charges, messages or submissions. Private sample files in '+root)
  async function show(label,hours,options) {
    let tick=start+hours*3600000
    const result=await dryRun({root,clock:()=>new Date(tick++),flags:options})
    const counts=result.counts
    console.log('\n'+label)
    console.log(counts['paid-calls']+' simulated requests · '+counts['cache-hits']+' cache hits · '+
      counts['skipped-board-queries']+' covered queries skipped · '+result.notices+' new simulated notices')
    if (result.held.includes('direct-x')) console.log('Direct X unavailable. Only public indexed or manual links are supported.')
    if (result.updated) console.log('Added Luna Labs to the temporary portal file. Its next scan will be direct.')
    for (const job of result.jobs) {
      const review=result.reviews.find(item=>item.digest===job.digest)
      if (review) {
        const {record,digest}=review
        console.log('\n'+record.job.company+' / '+record.job.title+' · '+job.state)
        console.log('Personal project evidence matches Rust. No professional tenure claimed.')
        console.log('Version '+digest+'\n'+review['pdf-path'])
        if (job.decision==='finished') continue
        const claim=c=>c.text+' ['+c['evidence-ids'].join(', ')+']'
        for (const c of record.kit.resume) console.log('Resume   '+claim(c))
        for (const c of record.kit.letter) console.log('Letter   '+claim(c))
        for (const a of record.kit.answers) console.log(a.question+'  '+(a.answer?claim(a.answer):'Unanswered'))
        for (const e of record.evidence) console.log('['+e.id+'] '+e.level+' · '+e.text)
      } else if (job['job-id']==='demo:2' && job.state==='held') {
        console.log('Held · Systems Engineer requires five years of professional Rust. Only project evidence is available.')
      } else if (job.state==='skipped') console.log('Skipped · Excluded Labs is on the exclusion list.')
      else console.log(job['job-id'],job.state,job.reason)
    }
    if (result.leads.length) console.log('\nUnconfirmed leads · no draft or alert')
    for (const lead of result.leads) console.log(lead.excerpt+'\n'+lead.source+' · observed '+lead['observed-at']+' · '+lead['source-url'])
    for (const item of result.research) console.log('Employer only · '+item.excerpt+' '+item['source-url'])
  }
  if (flags.pilot) {
    await show('1   Native baseline',0,{})
    Object.assign(flags,{exa:true,social:true,portals:true})
    await show('2   Discovery enabled',1,flags)
    await show('3   Direct scan after cache expiry',14,flags)
    await show('4   Replay using the same history',15,flags)
  } else await show('Single scan',0,flags)
}
