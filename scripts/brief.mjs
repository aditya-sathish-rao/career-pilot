import tasks from '../docs/tasks.json' with {type:'json'}
const id = process.argv[2]
if (!id) {
  for (const [key,name,deps] of tasks) console.log(key, name, key==='E'?'deferred':deps.length ? 'after '+deps.join(', ') : 'ready from scaffold')
} else {
  const task = tasks.find(t=>t[0]===id)
  if (!task) throw Error('Unknown task ID')
  const [,name,deps,paths,...ports] = task
  if(id==='E') console.log('DEFERRED until owner opts in to GPT. Do not implement now.')
  else console.log('Manual review only. Queue complete drafts as pending-owner. Skip GPT and benchmark collection.')
  console.log(`${id==='E'?'Future scope only for':'Implement only'} task ${id} — ${name} in your isolated clone, branch build/${id}.
Read AGENTS.md, docs/skills.md and docs/tasks.md section ${id}. Follow contracts/v1.ts.
Prerequisite merges: ${deps.join(', ')||'none'}. Confirm these with the coordinator.
Write only in ${paths.map(p=>'modules/'+p+'/').join(', ')}.
${ports.length?'Implement Ports members '+ports.join(', ')+' as named exports in index.ts.':''}
Read docs/automic-vault.md. Automic Vault only. Use fake transports and no live credentials.
Use synthetic inputs and run npm test. Commit only your scope. Return the handoff in AGENTS.md.`)
}
