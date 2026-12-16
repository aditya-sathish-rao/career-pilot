import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fixture from '../../fixtures/rust.json' with { type: 'json' }
import { compile } from '../profile/index.ts'
import { create as createDiscovery } from '../discovery/index.ts'
import { match as matchJob } from '../matching/index.ts'
import { create as createDrafting } from '../drafting/index.ts'
import { judge as judgeReview } from '../review/index.ts'
import { applicationDigest, create as createHistory, readApplicationVersion } from '../history/index.ts'
import { create as createPhone, createFileStore } from '../phone/index.ts'
import { runOwnerCli } from '../history/owner-cli.ts'
import { run } from './index.ts'

const section = title => { console.log('\n=== ' + title + ' ===') }

async function makeScenario(name, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'career-pilot-demo-' + name + '-'))
  const historyRoot = join(base, 'history')
  const artifactsRoot = join(base, 'artifacts')
  const stateRoot = join(base, 'state')
  let tick = 0
  const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++))
  const profile = options.profile ?? structuredClone(fixture.profile)
  const jobs = options.jobs ?? structuredClone(fixture.jobs)
  const counts = { match: 0, draft: 0, judge: 0, transport: 0 }
  const draftFeedback = []
  const local = async (task, input) => {
    if (task === 'match') {
      counts.match += 1
      const payload = JSON.parse(input.prompt)
      if (payload.job.id === 'demo:2') {
        return {
          decision: 'hold',
          reason: 'professional-experience-required',
          'resume-id': null,
          'evidence-ids': [],
        }
      }
      return {
        decision: 'draft',
        reason: 'project-evidence-match',
        'resume-id': 'backend',
        'evidence-ids': ['p1'],
      }
    }
    if (task === 'draft') {
      counts.draft += 1
      draftFeedback.push([...(input.feedback ?? [])])
      return {
        resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
        letter: [{ text: 'I built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
        answers: [],
      }
    }
    throw Object.assign(new Error('local-task-rejected'), { code: 'local-task-rejected' })
  }
  const renderer = input => Buffer.from(
    '%PDF-1.7\nJob: ' + input.job.id + '\n' + input.resume.map(claim => '- ' + claim.text).join('\n') + '\n'
  )
  const drafting = createDrafting({ artifactsRoot, renderer })
  const history = createHistory({ root: historyRoot, artifactsRoot, clock })
  const transportCalls = []
  const phone = createPhone({
    transport: async packet => {
      counts.transport += 1
      transportCalls.push(structuredClone(packet))
      return { ok: true, receipt: 'synthetic-receipt-' + counts.transport }
    },
    resolveReviewLink: async () => 'opaque-review-ref-0123456789abcdef',
    config: {
      destination: 'https://ntfy.private.invalid/',
      topic: 'career-pilot-owner-topic',
      dashboardUrl: 'https://reviews.private.invalid/',
    },
    store: createFileStore({ root: join(base, 'phone-acks') }),
    timeoutMs: 1000,
  })
  const discovery = createDiscovery({ records: jobs })
  const ports = {
    compile,
    scan: discovery.scan,
    match: matchJob,
    draft: drafting.draft,
    judge: async (job, kit, evidence, digest, remote) => {
      counts.judge += 1
      return judgeReview(job, kit, evidence, digest, remote)
    },
    notify: phone.notify,
    append: history.append,
    latest: history.latest,
    pendingNotices: history.pendingNotices,
  }
  return {
    name,
    base,
    historyRoot,
    artifactsRoot,
    stateRoot,
    store: { root: stateRoot, artifactsRoot },
    profile,
    jobs,
    clock,
    local,
    history,
    ports,
    counts,
    transportCalls,
    draftFeedback,
  }
}

function printSummary(result) {
  for (const job of result.jobs) {
    console.log(
      'job ' + job['job-id'] +
      ' | decision=' + job.decision +
      ' | state=' + job.state +
      ' | reason=' + job.reason +
      ' | digest=' + job.digest
    )
    if (job['record-path']) console.log('  record: ' + job['record-path'])
    if (job['pdf-path']) console.log('  pdf:    ' + job['pdf-path'])
  }
  for (const notice of result.notices) {
    console.log('notice ' + notice['job-id'] + ' | status=' + notice.status + ' | digest=' + notice.digest)
  }
}

section('1. Manual review run with fixture inputs (GPT disabled, judge call count 0)')
const main = await makeScenario('main')
const first = await run(main.profile, main.ports, main.local, null, main.store, main.clock)
printSummary(first)
assert.equal(main.counts.judge, 0)
assert.equal(main.counts.draft, 1)
assert.equal(main.counts.transport, 1)
assert.equal(first.notices.length, 1)
assert.equal(first.notices[0].status, 'delivered')
assert.equal((await main.history.latest('demo:1')).to, 'pending-owner')
assert.equal((await main.history.latest('demo:2')).to, 'held')
assert.equal((await main.history.latest('demo:3')).to, 'skipped')
assert.deepEqual(
  first.jobs.map(job => job.state),
  ['pending-owner', 'held', 'skipped'],
)
const mainJob = first.jobs.find(job => job['job-id'] === 'demo:1')
const mainRecord = JSON.parse(await readFile(mainJob['record-path'], 'utf8'))
const mainPdf = await readFile(mainJob['pdf-path'])
assert.equal(applicationDigest(mainRecord, mainPdf), mainJob.digest)
const pendingNotice = await main.history.pendingNotices('demo:1')
assert.equal(pendingNotice.length, 1)
console.log('artifacts root: ' + main.artifactsRoot)
console.log('state root: ' + main.stateRoot)
console.log('kit: ' + JSON.stringify(mainRecord.kit))
console.log('evidence: ' + JSON.stringify(mainRecord.evidence))
console.log('policy-version: ' + mainRecord['policy-version'])
console.log('pdf bytes: ' + JSON.stringify(mainPdf.toString('utf8')))
console.log('pending notices: ' + JSON.stringify(pendingNotice))
console.log('notice packet: ' + JSON.stringify(main.transportCalls[0]))
console.log('checkpoint: ' + first['checkpoint-path'])
console.log('temporary storage kept for inspection: ' + main.base)
const mainHistoryPath = join(main.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json')
const mainHistoryBefore = await readFile(mainHistoryPath, 'utf8')

section('2. Repeat against the same state (duplicate prevention)')
const mainCountsBefore = { ...main.counts }
const second = await run(main.profile, main.ports, main.local, null, main.store, main.clock)
printSummary(second)
assert.deepEqual(main.counts, mainCountsBefore)
assert.equal(second.notices.length, 1)
assert.equal(second.notices[0].status, 'skipped')
assert.ok(second.jobs.every(job => job.decision === 'finished'))
assert.equal(await readFile(mainHistoryPath, 'utf8'), mainHistoryBefore)
console.log('rerun counts unchanged: ' + JSON.stringify(main.counts))

section('3. Restart recovery after an interrupt following drafting')
const recovery = await makeScenario('recovery')
let interrupted = false
const interruptPorts = {
  ...recovery.ports,
  append: async event => {
    await recovery.ports.append(event)
    if (!interrupted && event['job-id'] === 'demo:1' && event.to === 'drafted') {
      interrupted = true
      throw new Error('simulated interruption after drafting')
    }
  },
}
await assert.rejects(
  run(recovery.profile, interruptPorts, recovery.local, null, recovery.store, recovery.clock),
  /simulated interruption after drafting/,
)
assert.equal(interrupted, true)
const interruptedLatest = await recovery.history.latest('demo:1')
assert.equal(interruptedLatest.to, 'drafted')
const interruptedVersion = await readApplicationVersion(recovery.artifactsRoot, 'demo:1', interruptedLatest.digest)
assert.equal(recovery.counts.draft, 1)
assert.equal(recovery.counts.transport, 0)
console.log('after interrupt: state=' + interruptedLatest.to + ' | digest=' + interruptedLatest.digest)
console.log('persisted before drafted event: ' + interruptedVersion['record-path'])
console.log('pending notices after interrupt: ' + JSON.stringify(await recovery.history.pendingNotices('demo:1')))
const resumed = await run(recovery.profile, recovery.ports, recovery.local, null, recovery.store, recovery.clock)
printSummary(resumed)
assert.equal(recovery.counts.draft, 1)
assert.equal(recovery.counts.transport, 1)
assert.equal((await recovery.history.latest('demo:1')).to, 'pending-owner')
assert.equal((await recovery.history.latest('demo:1')).digest, interruptedLatest.digest)
console.log('after restart: state=' + (await recovery.history.latest('demo:1')).to + ' | draft calls still ' + recovery.counts.draft)
console.log('temporary storage kept for inspection: ' + recovery.base)

section('4. Stale approval rejection when an artifact changes, then approved distinct from applied')
const originalRecordText = await readFile(mainJob['record-path'], 'utf8')
const editedRecord = JSON.parse(originalRecordText)
editedRecord.kit.resume[0].text = 'Changed claim text after draft.'
await writeFile(mainJob['record-path'], JSON.stringify(editedRecord, null, 2) + '\n')
const cliOutput = []
const makeCliIo = () => ({
  isTTY: true,
  ask: async () => 'yes',
  write: text => { cliOutput.push(text) },
})
const mainDigest = mainJob.digest
await assert.rejects(
  runOwnerCli(
    ['approve', '--root', main.historyRoot, '--job-id', 'demo:1', '--artifacts-root', main.artifactsRoot, '--digest', mainDigest],
    makeCliIo(),
  ),
  error => error.code === 'stale-digest',
)
assert.equal((await main.history.latest('demo:1')).to, 'pending-owner')
console.log('changed artifact approval rejected: stale-digest (state remains pending-owner)')
await writeFile(mainJob['record-path'], originalRecordText)
const approvedEvent = await runOwnerCli(
  ['approve', '--root', main.historyRoot, '--job-id', 'demo:1', '--artifacts-root', main.artifactsRoot, '--digest', mainDigest],
  makeCliIo(),
)
assert.equal(approvedEvent.to, 'approved')
assert.equal(approvedEvent.from, 'pending-owner')
assert.equal((await main.history.latest('demo:1')).to, 'approved')
assert.notEqual((await main.history.latest('demo:1')).to, 'applied')
console.log('owner approval: ' + approvedEvent.from + ' -> ' + approvedEvent.to + ' (not applied)')
assert.deepEqual(await main.history.pendingNotices('demo:1'), [])

const originalPdfText = await readFile(mainJob['pdf-path'], 'utf8')
await writeFile(mainJob['pdf-path'], Buffer.from('%PDF-1.7 tampered after approval\n'))
await assert.rejects(
  runOwnerCli(
    ['confirm-applied', '--root', main.historyRoot, '--job-id', 'demo:1', '--artifacts-root', main.artifactsRoot],
    makeCliIo(),
  ),
  error => error.code === 'stale-digest',
)
assert.equal((await main.history.latest('demo:1')).to, 'approved')
console.log('changed PDF applied confirmation rejected: stale-digest (state remains approved)')
await writeFile(mainJob['pdf-path'], originalPdfText)
const appliedEvent = await runOwnerCli(
  ['confirm-applied', '--root', main.historyRoot, '--job-id', 'demo:1', '--artifacts-root', main.artifactsRoot],
  makeCliIo(),
)
assert.equal(appliedEvent.from, 'approved')
assert.equal(appliedEvent.to, 'applied')
assert.equal((await main.history.latest('demo:1')).to, 'applied')
console.log('owner confirmed applied: ' + appliedEvent.from + ' -> ' + appliedEvent.to)

section('5. Opt-in judge revision limit exhaustion (fake judge, zero network)')
const reviseRemote = async task => {
  if (task !== 'judge') throw Object.assign(new Error('unsupported-task'), { code: 'unsupported-task' })
  return {
    verdict: 'revise',
    accuracy: 'pass',
    relevance: 'revise',
    voice: 'pass',
    completeness: 'pass',
    issues: ['Tie the letter to the role.'],
    unsupported: [],
  }
}
const revisionLimit = await makeScenario('revision-limit')
const revisionResult = await run(revisionLimit.profile, revisionLimit.ports, revisionLimit.local, reviseRemote, revisionLimit.store, revisionLimit.clock)
printSummary(revisionResult)
assert.equal(revisionLimit.counts.draft, 3)
assert.equal(revisionLimit.counts.judge, 3)
assert.equal(revisionLimit.counts.transport, 0)
assert.equal(revisionResult.notices.length, 0)
assert.equal((await revisionLimit.history.latest('demo:1')).to, 'held')
assert.equal((await revisionLimit.history.latest('demo:1')).reason, 'revision-limit-exhausted')
assert.deepEqual(revisionLimit.draftFeedback, [[], ['Tie the letter to the role.'], ['Tie the letter to the role.']])
assert.deepEqual(await revisionLimit.history.pendingNotices('demo:1'), [])
console.log('revision attempts exhausted: ' + revisionResult.jobs.find(job => job['job-id'] === 'demo:1').reason + ' | draft calls=' + revisionLimit.counts.draft + ' | judge calls=' + revisionLimit.counts.judge + ' | transport calls=' + revisionLimit.counts.transport)
console.log('temporary storage kept for inspection: ' + revisionLimit.base)

section('6. Restart mid-revision persists attempts and feedback')
const restartRevision = await makeScenario('restart-revision')
let interruptedRevision = false
const interruptRevisionPorts = {
  ...restartRevision.ports,
  append: async event => {
    await restartRevision.ports.append(event)
    if (!interruptedRevision && event['job-id'] === 'demo:1' && event.from === 'drafted' && event.to === 'selected') {
      interruptedRevision = true
      throw new Error('simulated interruption after first revision')
    }
  },
}
await assert.rejects(
  run(restartRevision.profile, interruptRevisionPorts, restartRevision.local, reviseRemote, restartRevision.store, restartRevision.clock),
  /simulated interruption after first revision/,
)
assert.equal(interruptedRevision, true)
assert.equal((await restartRevision.history.latest('demo:1')).to, 'selected')
assert.equal(restartRevision.counts.draft, 1)
assert.equal(restartRevision.counts.judge, 1)
const revisionCheckpoint = JSON.parse(await readFile(join(restartRevision.stateRoot, 'checkpoint.json'), 'utf8'))
const revisionEntry = revisionCheckpoint.jobs.find(entry => entry['job-id'] === 'demo:1')
assert.equal(revisionEntry.attempt, 1)
assert.deepEqual(revisionEntry.feedback, ['Tie the letter to the role.'])
console.log('after revision interrupt: state=selected | attempt=' + revisionEntry.attempt + ' | feedback=' + JSON.stringify(revisionEntry.feedback))
const restartRevisionResult = await run(restartRevision.profile, restartRevision.ports, restartRevision.local, reviseRemote, restartRevision.store, restartRevision.clock)
printSummary(restartRevisionResult)
assert.equal(restartRevision.counts.draft, 3)
assert.equal(restartRevision.counts.judge, 3)
assert.equal(restartRevision.counts.transport, 0)
assert.deepEqual(restartRevision.draftFeedback, [[], ['Tie the letter to the role.'], ['Tie the letter to the role.']])
assert.equal((await restartRevision.history.latest('demo:1')).to, 'held')
assert.equal((await restartRevision.history.latest('demo:1')).reason, 'revision-limit-exhausted')
console.log('after revision restart: state=held | reason=revision-limit-exhausted | draft calls=' + restartRevision.counts.draft + ' | judge calls=' + restartRevision.counts.judge)
console.log('temporary storage kept for inspection: ' + restartRevision.base)

section('7. Disabled Rust excludes its targets')
const disabledProfile = structuredClone(fixture.profile)
disabledProfile.skills[0].enabled = false
const disabled = await makeScenario('disabled', { profile: disabledProfile })
const disabledResult = await run(disabled.profile, disabled.ports, disabled.local, null, disabled.store, disabled.clock)
printSummary(disabledResult)
assert.deepEqual(disabledResult.plan, { titles: [], keywords: [], queries: [] })
assert.deepEqual(disabledResult.jobs, [])
assert.equal(disabled.counts.match, 0)
assert.equal(disabled.counts.draft, 0)
assert.equal(disabled.counts.judge, 0)
assert.equal(disabled.counts.transport, 0)
console.log('plan: ' + JSON.stringify(disabledResult.plan) + ' | jobs=0 | match=0 draft=0 judge=0 notify=0')
console.log('temporary storage kept for inspection: ' + disabled.base)

console.log('\nDEMO OK: manual review default, zero judge calls in manual mode, one notice, one hold, one skip, duplicate prevention, restart recovery, stale rejection, revision-limit exhaustion, persisted revision attempts and disabled targets verified.')
