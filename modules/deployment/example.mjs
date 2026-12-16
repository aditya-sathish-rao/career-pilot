import {readFileSync,writeFileSync} from 'node:fs'
import config from './example.json' with {type:'json'}
import fixture from '../../fixtures/rust.json' with {type:'json'}
import {careerOpsPin} from './native.ts'
import {sampleResume} from './discovery/sample-pdf.ts'

export function example(root) {
  const calls=[]
  const question='What have you built with Rust?'
  const claim={text:fixture.profile.evidence[0].text,'evidence-ids':['p1']}
  return {
    root,checkout:'/synthetic/career-ops',pin:careerOpsPin,profile:structuredClone(fixture.profile),
    ...structuredClone(config),clock:()=>new Date(),calls,
    phone:{destination:'https://ntfy.private.invalid/',topic:'pilot-private',dashboardUrl:'https://reviews.private.invalid/'},
    async transport(packet) { calls.push(packet); return {ok:true} },
    async command({args}) {
      if (args[0].endsWith('/scan.mjs')) return JSON.stringify({version:'careerops.scan.receipt@1',
        dry_run:true,added:fixture.jobs.length,added_urls:fixture.jobs.map(j=>j.url),partial:[],errors:[],unverified_zero:[]})
      if (!args[0].endsWith('/generate-pdf.mjs')) throw Error('unknown-command')
      const html=readFileSync(args[1],'utf8')
      const lines=[...html.matchAll(/<(h1|p)>([^<]+)<\/\1>/g)].map(m=>m[2])
      writeFileSync(args[2],sampleResume(lines))
      return ''
    },
    async resolve(url) {
      const job=fixture.jobs.find(j=>j.url===url)
      return job?{job,open:true,verified:true,questions:[{text:question,required:true}]}:null
    },
    async extract(bytes) {
      const lines=[...bytes.toString().matchAll(/\(([^)]+)\) Tj/g)].map(m=>m[1])
      return {pages:1,clipped:false,text:lines.join('\n')}
    },
    async localFetch(url,init) {
      const body=JSON.parse(init.body)
      if (url!=='http://127.0.0.1:11434/api/chat' || init.redirect!=='error' || !body.format) throw Error('unexpected-request')
      const context=JSON.parse(body.messages.at(-1).content)
      const output=body.format.properties.decision?
        context.job.id==='demo:2'?{decision:'hold',reason:'professional-experience-required','resume-id':null,'evidence-ids':[]}:
        {decision:'draft',reason:'project-evidence-match','resume-id':'backend','evidence-ids':['p1']}:
        {resume:[claim],letter:[{...claim,text:'I built a personal HTTP server using Rust and Tokio.'}],answers:[{question,answer:claim}]}
      return {ok:true,json:async()=>({message:{content:JSON.stringify(output)}})}
    }
  }
}
