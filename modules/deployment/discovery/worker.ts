type Options={
  timeoutMs?:number,offline:boolean,enabled:boolean,verified:boolean,clock:()=>Date,
  grant?:{purpose:string,approved:boolean,expires:string},
  launch:(request:{purpose:string,endpoint:string,packet:unknown},signal:AbortSignal)=>Promise<unknown>
}

function valid(value:unknown) {
  if (!value || typeof value!=='object') return false
  const packet=value as Record<string,unknown>
  return Object.keys(packet).every(key=>['query','numResults','includeDomains','type','userLocation'].includes(key)) &&
    packet.type==='lite' && packet.numResults===5 &&
    typeof packet.query==='string' && /^[a-z][a-z +#-]{0,95}$/.test(packet.query) &&
    (packet.userLocation===undefined || typeof packet.userLocation==='string' && /^[A-Z]{2}$/.test(packet.userLocation)) &&
    (packet.includeDomains===undefined || Array.isArray(packet.includeDomains) &&
      packet.includeDomains.every(d=>typeof d==='string' && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)))
}

export function worker(options:Options) {
  return async (packet:unknown,signal=new AbortController().signal)=>{
    const {grant}=options
    if (options.offline!==false || options.enabled!==true || options.verified!==true ||
        grant?.approved!==true || grant.purpose!=='exa' || !(Date.parse(grant.expires)>+options.clock()) ||
        signal.aborted || !valid(packet)) throw Error('unavailable')
    const controller=new AbortController()
    const combined=AbortSignal.any([signal,controller.signal])
    const timer=setTimeout(()=>controller.abort(),options.timeoutMs??5000)
    try {
      return await Promise.race([
        options.launch({purpose:'exa',endpoint:'https://api.exa.ai/search',packet:structuredClone(packet)},combined),
        new Promise<never>((_,reject)=>combined.addEventListener('abort',()=>reject(Error('timeout')),{once:true}))
      ])
    } catch { throw Error('unavailable') } finally { clearTimeout(timer) }
  }
}
