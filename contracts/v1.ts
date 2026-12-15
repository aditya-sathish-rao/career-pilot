// Shared build-time contracts. Network and model data require runtime validation.
export type Evidence = {id:string, text:string, level:'learning'|'project'|'professional'}
export type Skill = {
  name:string, enabled:boolean, titles:string[], keywords:string[],
  evidenceIds:string[], resumeId:string
}
export type Profile = {
  skills:Skill[], evidence:Evidence[], resumes:Record<string,string[]>,
  excludedCompanies:string[], excludedTitles:string[]
}
export type Plan = {titles:string[], keywords:string[], queries:string[]}
export type Job = {id:string, company:string, title:string, url:string, description:string}
export type Match = {
  decision:'draft'|'hold'|'skip', reason:string, resumeId:string|null, evidenceIds:string[]
}
export type Claim = {text:string, evidenceIds:string[]}
export type Kit = {
  jobId:string, resume:Claim[], letter:Claim[], answers:{question:string, answer:Claim|null}[],
  pdfSha256:string
}
export type Review = {
  verdict:'pass'|'revise'|'hold', issues:string[], unsupported:string[], digest:string
}
export type State = 'found'|'selected'|'drafted'|'reviewed'|'approved'|'rejected'|'held'|'skipped'|'applied'
export type Event = {
  jobId:string, digest:string|null, from:State|null, to:State,
  actor:'runner'|'owner', at:string, reason:string
}
export type Model = (task:'match'|'draft'|'judge', input:unknown)=>Promise<unknown>
export type Ports = {
  compile:(profile:Profile)=>Plan
  scan:(plan:Plan)=>Promise<Job[]>
  match:(profile:Profile, job:Job, local:Model)=>Promise<Match>
  draft:(profile:Profile, job:Job, match:Match, local:Model, feedback:string[])=>Promise<Kit>
  judge:(job:Job, kit:Kit, evidence:Evidence[], digest:string, remote:Model)=>Promise<Review>
  notify:(jobId:string, digest:string)=>Promise<void>
  append:(event:Event)=>Promise<void>
  latest:(jobId:string)=>Promise<Event|null>
}
