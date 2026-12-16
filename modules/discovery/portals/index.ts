const providers=new Map([
  ['gh','greenhouse'],['greenhouse','greenhouse'],['boards.greenhouse.io','greenhouse'],['job-boards.greenhouse.io','greenhouse'],
  ['ashby','ashby'],['jobs.ashbyhq.com','ashby'],['lever','lever'],['jobs.lever.co','lever']
])
export type Board={provider:string,'board-id':string,company:string,verified:boolean,aliases?:string[],url:string}
export type Tracked={name:string,careers_url?:string,key?:string,aliases?:string[]}
export type Outcomes=Record<string,'success'|'failed'|'unsupported'|'unknown'>
const normalize=(value:string)=>value.trim().toLowerCase().replace(/\s+/g,' ')

export function boardKey(provider:string,boardId:string) {
  const id=providers.get(normalize(provider))
  if (id && /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(boardId)) return id+':'+boardId.toLowerCase()
}

export function covered(key:string|undefined,outcomes:Outcomes) {
  if (!key) return false
  const [provider,id]=key.split(':')
  return boardKey(provider,id)===key && outcomes[key]==='success'
}

export function identify(value:string) {
  if (!URL.canParse(value)) return
  const url=new URL(value)
  if (url.protocol!=='https:' || url.username || url.password || url.port || !url.hostname.includes('.')) return
  const slug=url.pathname.split('/')[1]
  const key=boardKey(url.hostname,slug)
  if (!key || ['embed','jobs','boards'].includes(slug.toLowerCase())) return
  return {key,provider:key.split(':')[0],careers_url:url.origin+'/'+slug}
}

export function proposeBoard(board:Board,tracked:Tracked[],exclusions:string[]) {
  if (board.verified!==true || !board.company.trim()) return
  const link=identify(board.url)
  if (!link || link.key!==boardKey(board.provider,board['board-id'])) return
  const names=new Set([board.company,...board.aliases??[],link.key,board['board-id']].map(normalize))
  if (exclusions.some(name=>names.has(normalize(name)))) return
  for (const entry of tracked) {
    if (entry.key===link.key || identify(entry.careers_url??'')?.key===link.key ||
        [entry.name,...entry.aliases??[]].some(name=>names.has(normalize(name)))) return
  }
  return {...link,name:board.company.trim(),aliases:board.aliases??[]}
}
