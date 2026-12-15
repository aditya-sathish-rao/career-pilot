// Shared build-time contracts. Network and model data require runtime validation.
export type Evidence = {id:string, text:string, level:'learning'|'project'|'professional'}
export type Skill = {
  name:string, enabled:boolean, titles:string[], keywords:string[],
  evidence_ids:string[], resume_id:string
}
export type Profile = {
  skills:Skill[], evidence:Evidence[], resumes:Record<string,string[]>,
  excluded_companies:string[], excluded_titles:string[]
}
export type Plan = {titles:string[], keywords:string[], queries:string[]}
export type Job = {id:string, company:string, title:string, url:string, description:string}
export type Match = {
  decision:'draft'|'hold'|'skip', reason:string, resume_id:string|null, evidence_ids:string[]
}
export type Claim = {text:string, evidence_ids:string[]}
export type Kit = {
  job_id:string, resume:Claim[], letter:Claim[], answers:{question:string, answer:Claim|null}[],
  pdf_sha256:string
}
export type Review = {
  verdict:'pass'|'revise'|'hold', issues:string[], unsupported:string[], digest:string
}
export type State = 'found'|'selected'|'drafted'|'reviewed'|'approved'|'rejected'|'held'|'skipped'|'applied'
export type Event = {
  job_id:string, digest:string|null, from:State|null, to:State,
  actor:'runner'|'owner', at:string, reason:string
}
export type Model = (task:'match'|'draft'|'judge', input:unknown)=>Promise<unknown>
export type Ports = {
  compile:(profile:Profile)=>Plan
  scan:(plan:Plan)=>Promise<Job[]>
  match:(profile:Profile, job:Job, local:Model)=>Promise<Match>
  draft:(profile:Profile, job:Job, match:Match, local:Model, feedback:string[])=>Promise<Kit>
  judge:(job:Job, kit:Kit, evidence:Evidence[], digest:string, remote:Model)=>Promise<Review>
  notify:(job_id:string, digest:string)=>Promise<void>
  append:(event:Event)=>Promise<void>
  latest:(job_id:string)=>Promise<Event|null>
}
