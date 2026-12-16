import {existsSync,lstatSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {proposeBoard} from '../../discovery/portals/index.ts'
import type {Tracked} from '../../discovery/portals/index.ts'

type Proposal=Tracked & {key:string,provider:string,careers_url:string}
type Change={
  root:string,enabled:boolean,proposal:Proposal,
  inspect:(path:string)=>Promise<{tracked:Tracked[],exclusions:string[]}>,
  resolve:(name:string)=>Promise<Proposal>,
  approve:(before:string,after:string)=>boolean|Promise<boolean>,
  validate:(path:string)=>Promise<boolean>
}
const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
const write=(path:string,text:string)=>writeFileSync(path,text,{mode:0o600,flag:'wx',flush:true})

export function restore(root:string) {
  const path=join(root,'portals.yml')
  const backup=path+'.backup'
  const {before,after}=JSON.parse(readFileSync(backup,'utf8'))
  const current=readFileSync(path,'utf8')
  if (sha(current)!==after && current!==before) throw Error('manual-edit')
  const stage=path+'.'+randomUUID()
  write(stage,before)
  renameSync(stage,path)
  unlinkSync(backup)
}

export async function updatePortals(options:Change) {
  if (options.enabled!==true) return false
  const {root,proposal,inspect,resolve,approve,validate}=options
  const path=join(root,'portals.yml')
  const backup=path+'.backup'
  const stage=path+'.'+randomUUID()+'.yml'
  if (existsSync(backup) || !lstatSync(path).isFile()) return false
  const before=readFileSync(path,'utf8')
  const {tracked,exclusions}=await inspect(path)
  const resolved=await resolve(proposal.name)
  if (!resolved || resolved.key!==proposal.key || resolved.name!==proposal.name ||
      resolved.provider!==proposal.provider || resolved.careers_url!==proposal.careers_url) return false
  const checked=proposeBoard({verified:true,url:resolved.careers_url,company:resolved.name,
    aliases:proposal.aliases,provider:resolved.provider,'board-id':resolved.key.split(':')[1]},tracked,exclusions)
  if (!checked || checked.key!==proposal.key || checked.careers_url!==proposal.careers_url ||
      checked.provider!==proposal.provider || /[\x00-\x1f]/.test(proposal.name)) return false
  const headers=[...before.matchAll(/^tracked_companies:[ \t]*(?:#.*)?\n/gm)]
  if (headers.length!==1 || before.includes('\r')) return false
  const start=headers[0].index!+headers[0][0].length
  const body=before.slice(start).split(/^(?=[^\s#])/m)[0]
  if (body.split('\n').some(line=>line.trim() && !/^\s*#|^  - |^    /.test(line))) return false
  const offset=start+body.length
  const addition='  - name: '+JSON.stringify(checked.name)+'\n    provider: '+checked.provider+
    '\n    careers_url: '+JSON.stringify(checked.careers_url)+'\n    enabled: true\n'
  if (before.includes(addition) || !before.slice(0,offset).endsWith('\n')) return false
  const after=before.slice(0,offset)+addition+before.slice(offset)
  write(stage,after)
  try {
    if (await validate(stage)!==true || await approve(before,after)!==true ||
        readFileSync(path,'utf8')!==before || readFileSync(stage,'utf8')!==after) return false
    write(backup,JSON.stringify({before,after:sha(after)}))
    renameSync(stage,path)
    try {
      if (await validate(path)===true && readFileSync(path,'utf8')===after) return true
    } catch {}
    restore(root)
    return false
  } finally {
    if (existsSync(stage)) unlinkSync(stage)
  }
}
