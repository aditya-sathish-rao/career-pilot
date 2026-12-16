import {readFileSync} from 'node:fs'

const spec = readFileSync(new URL('wave-4.md',import.meta.url),'utf8')
const cards = spec.split(/^### /m).slice(1)
const id = process.argv[2]
if (!id) {
  for (const card of cards) console.log(card.split('\n')[0])
} else {
  const card = cards.find(text=>text.startsWith(id+' '))
  if (!card) throw Error('Unknown Wave 4 ticket. Run without arguments to list tickets.')
  const [,scope,deps] = card.split(' ')
  console.log(`Implement only ${id} in a separate clean clone on build/${id}.
Read AGENTS.md, docs/skills.md, modules/deployment/README.md and modules/deployment/wave-4.md.
Check the coordinator's base SHA and prerequisite commits (${deps === '-' ? 'none' : deps}).
Write only in ${scope}/. Use synthetic inputs and fake transports. Automic Vault only.
No live credentials, installs, external inference, notifications or submissions.
${id==='W4-H'?'Public upstream source inspection permitted.':'Use H reports or local fixtures.'}

${card.trim()}

Start with a failing behavior test. Run the scoped tests, npm test and git diff --check.
Commit only your scope. No merge or push. Return base/head SHAs, changed paths, observed checks,
assumptions and remaining risks. Follow modules/matching/review-spec.md. At most two repair batches
across restarts. Escalate repeated failures and never silently waive a blocker.`)
}
