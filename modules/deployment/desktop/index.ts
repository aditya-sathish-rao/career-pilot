import {join} from 'node:path'
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {readState,saveState} from '../../discovery/exa/index.ts'
import {canonicalJson} from '../../history/artifacts.ts'
import {select} from './preferences.ts'
import type {Preferences} from './preferences.ts'
import type {Board,Opening} from './boards.ts'

type Options={
  root:string,prefs:Preferences,clock:()=>Date,resume?:string,
  fetchBoard:(board:Board)=>Promise<Opening[]>
}
type Decision={
  id:string,digest:string,company:string,title:string,url:string,day:string,
  'resume-hash':string,status:'approved'|'submitted'|'abandoned','approved-at':string,'confirmed-at'?:string
}
type State={decisions:Decision[],dismissed:string[]}
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')
const day=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')

export function daily(options:Options) {
  const {prefs,clock,root}=options
  const path=join(root,'desktop.json')
  mkdirSync(root,{recursive:true,mode:0o700})
  function read() {
    const state=readState<State>(path,{decisions:[],dismissed:[]})
    if (!Array.isArray(state.decisions) || !Array.isArray(state.dismissed)) throw Error('Invalid desktop history. Restore the private backup.')
    return state
  }
  function remaining() {
    const today=day(clock())
    return Math.max(0,prefs.limit-read().decisions.filter(r=>r.day===today).length)
  }
  function resume() {
    if (!options.resume) throw Error('Select a résumé PDF before approving.')
    const bytes=readFileSync(options.resume)
    if (bytes.toString('ascii',0,5)!=='%PDF-') throw Error('Choose a PDF file.')
    return bytes
  }
  function version(item:Opening,bytes=resume()) {
    return sha(canonicalJson({id:item.id,company:item.company,title:item.title,url:item.url,description:item.description,
      location:item.location??'',workplace:item.workplaceType??'',employment:item.employmentType??'',
      salary:item.salary??null,preferences:prefs,'resume-hash':sha(bytes)}))
  }
  function candidates(rows:Opening[]) {
    const {decisions,dismissed}=read()
    const seen=new Set([...dismissed,...decisions.map(r=>r.id)])
    const unique=new Map<string,Opening>()
    const conflicts=new Set<string>()
    for (const row of rows) {
      if (seen.has(row.id) || decisions.some(r=>r.url===row.url)) continue
      const prior=unique.get(row.id)
      if (prior && (prior.description!==row.description || prior.title!==row.title || prior.url!==row.url)) conflicts.add(row.id)
      unique.set(row.id,row)
    }
    return [...unique.values()].filter(row=>!conflicts.has(row.id) && select(prefs,row)!==null)
      .sort((a,b)=>select(prefs,a)!.length-select(prefs,b)!.length || (b.postedAt??0)-(a.postedAt??0))
  }
  async function scan(boards:Board[],progress?:(done:number)=>void) {
    let cursor=0,done=0,failed=0
    const rows:Opening[]=[]
    async function next() {
      while(cursor<boards.length) {
        const board=boards[cursor++]
        try { rows.push(...await options.fetchBoard(board)) }
        catch { failed++ }
        progress?.(++done)
      }
    }
    await Promise.all([next(),next(),next()])
    return {items:candidates(rows),failed,found:rows.length}
  }
  async function approve(item:Opening,digest:string) {
    if (!remaining()) throw Error('Daily limit reached.')
    const rows=await options.fetchBoard(item.board)
    const fresh=rows.filter(j=>j.id===item.id)
    const bytes=resume()
    if (fresh.length!==1 || version(fresh[0],bytes)!==digest || version(item,bytes)!==digest ||
        !candidates(fresh).length || !remaining()) throw Error('Posting, approval or résumé changed. Scan again.')
    const hash=sha(bytes)
    const dir=join(root,hash)
    mkdirSync(dir,{recursive:true,mode:0o700})
    const pdf=join(dir,'resume.pdf')
    if (!existsSync(pdf)) writeFileSync(pdf,bytes,{flag:'wx',mode:0o600,flush:true})
    if (sha(readFileSync(pdf))!==hash) throw Error('Saved PDF changed.')
    const now=clock()
    const decision:Decision={id:item.id,title:item.title,company:item.company,url:item.url,day:day(now),
      digest,'resume-hash':hash,status:'approved','approved-at':now.toISOString()}
    const state=read()
    state.decisions.push(decision)
    saveState(path,state)
    return {...decision,pdf}
  }
  function finish(id:string,digest:string,submitted:boolean) {
    const state=read()
    const decision=state.decisions.find(d=>d.id===id && d.digest===digest && d.status==='approved')
    if (!decision) throw Error('No matching outstanding approval.')
    if (submitted && sha(readFileSync(join(root,decision['resume-hash'],'resume.pdf')))!==decision['resume-hash'])
      throw Error('Saved PDF changed. Check the employer receipt before reconciling.')
    decision.status=submitted?'submitted':'abandoned'
    decision['confirmed-at']=clock().toISOString()
    saveState(path,state)
  }
  return {scan,version,remaining,candidates,approve,
    recent:()=>read().decisions.slice(-30).reverse(),
    pending:()=>read().decisions.filter(r=>r.status==='approved'),
    confirmed:()=>read().decisions.filter(r=>r.status==='submitted' && day(new Date(r['confirmed-at']!))===day(clock())).length,
    confirm:(id:string,digest:string)=>finish(id,digest,true),
    abandon:(id:string,digest:string)=>finish(id,digest,false),
    dismiss(item:Opening) {
      const state=read()
      if (!state.dismissed.includes(item.id)) state.dismissed.push(item.id)
      saveState(path,state)
    }
  }
}
