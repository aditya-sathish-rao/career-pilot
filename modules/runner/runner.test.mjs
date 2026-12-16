import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fixture from '../../fixtures/rust.json' with { type: 'json' }
import { compile } from '../profile/index.ts'
import { create as createDiscovery } from '../discovery/index.ts'
import { match as matchJob } from '../matching/index.ts'
import { create as createDrafting } from '../drafting/index.ts'
import { judge as judgeReview } from '../review/index.ts'
import {
  applicationDigest,
  applicationVersionDirectory,
  create as createHistory,
  HistoryError,
  readApplicationVersion,
  writeApplicationVersion,
} from '../history/index.ts'
import { create as createPhone, createFileStore } from '../phone/index.ts'
import { run, RunnerError, POLICY_VERSION_MANUAL, POLICY_VERSION_JUDGE } from './index.ts'

const passVerdict = () => ({
  verdict: 'pass',
  accuracy: 'pass',
  relevance: 'pass',
  voice: 'pass',
  completeness: 'pass',
  issues: [],
  unsupported: [],
})

const reviseVerdict = (issue = 'Tie the letter to the role.') => ({
  verdict: 'revise',
  accuracy: 'pass',
  relevance: 'revise',
  voice: 'pass',
  completeness: 'pass',
  issues: [issue],
  unsupported: [],
})

const rejectsRunnerCode = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof RunnerError, 'expected a RunnerError')
    assert.equal(error.code, code)
    return true
  })
}

const rejectsHistoryCode = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof HistoryError, 'expected a HistoryError')
    assert.equal(error.code, code)
    return true
  })
}

async function makeHarness(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'career-pilot-runner-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const historyRoot = join(base, 'history')
  const artifactsRoot = join(base, 'artifacts')
  const stateRoot = join(base, 'state')
  let tick = 0
  const clock = options.clock ?? (() => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)))
  const profile = options.profile ?? structuredClone(fixture.profile)
  const jobs = options.jobs ?? structuredClone(fixture.jobs)
  const counts = { match: 0, draft: 0, judge: 0, transport: 0 }
  const draftFeedback = []
  const defaultLocal = async (task, input) => {
    if (task === 'match') {
      counts.match += 1
      const payload = typeof input.prompt === 'string' ? JSON.parse(input.prompt) : input
      if (payload.job.id === 'demo:2') {
        return { decision: 'hold', reason: 'professional-experience-required', 'resume-id': null, 'evidence-ids': [] }
      }
      return { decision: 'draft', reason: 'project-evidence-match', 'resume-id': 'backend', 'evidence-ids': ['p1'] }
    }
    if (task === 'draft') {
      counts.draft += 1
      draftFeedback.push([...(input.feedback ?? [])])
      if (options.draftOutput) return options.draftOutput(input)
      return {
        resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
        letter: [{ text: 'I built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
        answers: [],
      }
    }
    throw new Error('unexpected local task')
  }
  const local = options.local ?? defaultLocal
  const renderer = options.renderer ?? (input => Buffer.from(
    '%PDF-1.7\n' + input.job.id + '\n' + input.resume.map(claim => claim.text).join('\n') + '\n'
  ))
  const drafting = createDrafting({
    artifactsRoot,
    renderer,
    questions: options.questions ?? [],
  })
  const history = createHistory({ root: historyRoot, artifactsRoot, clock })
  const transportState = { fail: options.failNotify === true }
  const transportCalls = []
  const transport = options.transport ?? (async packet => {
    counts.transport += 1
    transportCalls.push(packet)
    if (transportState.fail) return { ok: false, error: 'unavailable' }
    return { ok: true, receipt: 'synthetic-receipt' }
  })
  const phone = createPhone({
    transport,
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
  const judgeCalls = []
  const basePorts = {
    compile,
    scan: discovery.scan,
    match: matchJob,
    draft: drafting.draft,
    judge: async (job, kit, evidence, digest, remote) => {
      counts.judge += 1
      const review = await judgeReview(job, kit, evidence, digest, remote)
      judgeCalls.push({ job, kit, evidence, digest, review })
      return review
    },
    notify: phone.notify,
    append: history.append,
    latest: history.latest,
    pendingNotices: history.pendingNotices,
  }
  const ports = options.ports ? options.ports(basePorts) : basePorts
  const store = { root: stateRoot, artifactsRoot }
  return {
    base,
    historyRoot,
    artifactsRoot,
    stateRoot,
    store,
    profile,
    jobs,
    clock,
    local,
    ports,
    basePorts,
    history,
    phone,
    counts,
    transportCalls,
    transportState,
    draftFeedback,
    judgeCalls,
  }
}

test('manual default persists pending-owner artifacts, delivers one notice and isolates hold and skip', async t => {
  const h = await makeHarness(t)
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const byId = Object.fromEntries(result.jobs.map(item => [item['job-id'], item]))

  assert.equal(byId['demo:1'].decision, 'draft')
  assert.equal(byId['demo:1'].state, 'pending-owner')
  assert.deepEqual(await h.history.latest('demo:1').then(event => [event.to, event.digest]), ['pending-owner', byId['demo:1'].digest])
  assert.equal(byId['demo:2'].decision, 'hold')
  assert.equal(byId['demo:2'].state, 'held')
  assert.equal((await h.history.latest('demo:2')).reason, 'professional-experience-required')
  assert.equal(byId['demo:3'].decision, 'skip')
  assert.equal(byId['demo:3'].state, 'skipped')
  assert.equal((await h.history.latest('demo:3')).reason, 'excluded-company')

  assert.equal(h.counts.judge, 0)
  assert.equal(h.counts.match, 2)
  assert.equal(h.counts.draft, 1)
  assert.equal(h.counts.transport, 1)
  assert.equal(h.transportCalls.length, 1)
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [{
    digest: byId['demo:1'].digest,
    'queued-at': (await h.history.latest('demo:1')).at,
  }])
  assert.deepEqual(await h.history.pendingNotices('demo:2'), [])
  assert.deepEqual(await h.history.pendingNotices('demo:3'), [])
  assert.equal(result.notices.length, 1)
  assert.equal(result.notices[0].status, 'delivered')

  const recordPath = byId['demo:1']['record-path']
  const pdfPath = byId['demo:1']['pdf-path']
  const record = JSON.parse(await readFile(recordPath, 'utf8'))
  const pdfBytes = await readFile(pdfPath)
  assert.equal(record['policy-version'], POLICY_VERSION_MANUAL)
  assert.equal(record.kit.resume[0].text, 'Built a personal HTTP server using Rust and Tokio.')
  assert.equal(record.evidence.length, 1)
  assert.equal(record.evidence[0].id, 'p1')
  assert.equal(applicationDigest(record, pdfBytes), byId['demo:1'].digest)
  const persisted = await readApplicationVersion(h.artifactsRoot, 'demo:1', byId['demo:1'].digest)
  assert.equal(persisted.digest, byId['demo:1'].digest)
  assert.equal((await stat(pdfPath)).mode & 0o777, 0o600)
  assert.equal((await stat(recordPath)).mode & 0o777, 0o600)

  const receipts = await readdir(join(h.stateRoot, 'receipts'))
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].startsWith('.'), false)
  const checkpoint = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  assert.equal(checkpoint.version, 1)
  assert.deepEqual(checkpoint.jobs.map(entry => [entry['job-id'], entry.stage]), [
    ['demo:1', 'pending-owner'],
    ['demo:2', 'held'],
    ['demo:3', 'skipped'],
  ])
  assert.equal((await stat(join(h.stateRoot, 'checkpoint.json'))).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(h.stateRoot).then(entries => entries.includes('run.lock')), false)
})

test('rerun against the same state skips finished versions without duplicate drafts or notices', async t => {
  const h = await makeHarness(t)
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const firstDigest = first.jobs.find(item => item['job-id'] === 'demo:1').digest
  const rawHistoryPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json')
  const historyBefore = await readFile(rawHistoryPath, 'utf8')
  const countsBefore = { ...h.counts }

  const second = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.deepEqual(h.counts, countsBefore)
  assert.equal(second.jobs.length, 3)
  assert.ok(second.jobs.every(item => item.decision === 'finished'))
  assert.deepEqual(second.jobs.map(item => item.state), ['pending-owner', 'held', 'skipped'])
  assert.equal(second.notices.length, 1)
  assert.equal(second.notices[0].status, 'skipped')
  assert.equal(second.jobs.find(item => item['job-id'] === 'demo:1').digest, firstDigest)
  assert.equal(await readFile(rawHistoryPath, 'utf8'), historyBefore)
  assert.equal((await readdir(join(h.stateRoot, 'receipts'))).length, 1)
})

test('restart after an interrupt following drafting resumes pending-owner without redrafting', async t => {
  const h = await makeHarness(t)
  let interrupted = false
  const interruptPorts = {
    ...h.basePorts,
    append: async event => {
      await h.basePorts.append(event)
      if (!interrupted && event['job-id'] === 'demo:1' && event.to === 'drafted') {
        interrupted = true
        throw new Error('simulated process interruption')
      }
    },
  }
  await assert.rejects(
    run(h.profile, interruptPorts, h.local, null, h.store, h.clock),
    /simulated process interruption/,
  )
  assert.equal(interrupted, true)
  assert.equal((await h.history.latest('demo:1')).to, 'drafted')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
  assert.equal(h.counts.draft, 1)
  assert.equal(h.counts.transport, 0)
  assert.equal((await readdir(h.stateRoot)).includes('run.lock'), false)
  const draftedDigest = (await h.history.latest('demo:1')).digest
  assert.ok(await access(join(applicationVersionDirectory(h.artifactsRoot, 'demo:1', draftedDigest), 'application.json')).then(() => true))

  const resumed = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(h.counts.draft, 1)
  assert.equal(h.counts.transport, 1)
  assert.equal(resumed.jobs.find(item => item['job-id'] === 'demo:1').state, 'pending-owner')
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
  assert.equal((await h.history.latest('demo:1')).digest, draftedDigest)
  assert.equal((await h.history.pendingNotices('demo:1')).length, 1)
  assert.equal((await h.history.latest('demo:2')).to, 'held')
  assert.equal((await h.history.latest('demo:3')).to, 'skipped')
  assert.equal((await readdir(h.stateRoot)).includes('run.lock'), false)
})

test('restart after selected resumes drafting from the durable match without repeating match calls', async t => {
  const h = await makeHarness(t)
  let interrupted = false
  const interruptPorts = {
    ...h.basePorts,
    append: async event => {
      await h.basePorts.append(event)
      if (!interrupted && event['job-id'] === 'demo:1' && event.to === 'selected' && event.from === 'found') {
        interrupted = true
        throw new Error('simulated interruption after selection')
      }
    },
  }
  await assert.rejects(
    run(h.profile, interruptPorts, h.local, null, h.store, h.clock),
    /simulated interruption after selection/,
  )
  assert.equal(interrupted, true)
  assert.equal((await h.history.latest('demo:1')).to, 'selected')
  assert.equal(h.counts.match, 1)
  assert.equal(h.counts.draft, 0)
  assert.equal((await readdir(h.stateRoot)).includes('run.lock'), false)
  const checkpoint = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  const entry = checkpoint.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(entry.match.decision, 'draft')
  assert.deepEqual(entry.match['evidence-ids'], ['p1'])

  const resumed = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(h.counts.match, 2)
  assert.equal(h.counts.draft, 1)
  assert.equal(resumed.jobs.find(item => item['job-id'] === 'demo:1').state, 'pending-owner')
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
})

test('run lock fails closed while another writer holds it and releases after a fatal error', async t => {
  const h = await makeHarness(t)
  const { mkdir } = await import('node:fs/promises')
  await mkdir(h.stateRoot, { recursive: true, mode: 0o700 })
  const lockPath = join(h.stateRoot, 'run.lock')
  await writeFile(lockPath, JSON.stringify({
    pid: process.pid,
    token: 'other-runner-token',
    'locked-at': '2026-01-01T00:00:00.000Z',
  }), { mode: 0o600 })
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, null, h.store, h.clock), 'runner-locked')
  assert.equal(await readFile(lockPath, 'utf8').then(text => JSON.parse(text).token), 'other-runner-token')
  assert.equal(await h.history.latest('demo:1'), null)

  await rm(lockPath)
  const fatalPorts = {
    ...h.basePorts,
    append: async () => {
      throw new Error('simulated append failure')
    },
  }
  await assert.rejects(run(h.profile, fatalPorts, h.local, null, h.store, h.clock), /simulated append failure/)
  assert.equal(await access(lockPath).then(() => true, () => false), false)

  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(result.jobs.find(item => item['job-id'] === 'demo:1').state, 'pending-owner')
  assert.equal(await access(lockPath).then(() => true, () => false), false)
})

test('runner-level digest and approval path rejects changed artifacts and keeps approved distinct from applied', async t => {
  const h = await makeHarness(t)
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  const digest = job.digest
  await rejectsHistoryCode(h.history.owner.approve('demo:2', { digest: 'e'.repeat(64) }), 'illegal-transition')

  const editedRecord = JSON.parse(await readFile(job['record-path'], 'utf8'))
  editedRecord.kit.resume[0].text = 'Changed claim text on disk.'
  await writeFile(job['record-path'], JSON.stringify(editedRecord, null, 2) + '\n')
  await rejectsHistoryCode(h.history.owner.approve('demo:1', { digest }), 'stale-digest')
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')

  const requeued = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(requeued.jobs.find(item => item['job-id'] === 'demo:1').decision, 'requeued')
  assert.equal((await h.history.latest('demo:1')).to, 'selected')
  assert.equal((await h.history.pendingNotices('demo:1')).length, 0)

  const redrafted = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const redraftJob = redrafted.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(redraftJob.decision, 'draft')
  assert.equal(redraftJob.state, 'pending-owner')
  assert.equal(redraftJob.digest, digest)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
  assert.equal((await h.history.latest('demo:1')).digest, digest)
  const restoredRecord = JSON.parse(await readFile(job['record-path'], 'utf8'))
  assert.equal(restoredRecord.kit.resume[0].text, 'Built a personal HTTP server using Rust and Tokio.')
  assert.equal((await readApplicationVersion(h.artifactsRoot, 'demo:1', digest)).digest, digest)

  const h2 = await makeHarness(t)
  const second = await run(h2.profile, h2.ports, h2.local, null, h2.store, h2.clock)
  const job2 = second.jobs.find(item => item['job-id'] === 'demo:1')
  const approved = await h2.history.owner.approve('demo:1', { digest: job2.digest, reason: 'owner checked current artifact' })
  assert.equal(approved.to, 'approved')
  assert.equal(approved.from, 'pending-owner')
  assert.equal(approved.digest, job2.digest)
  assert.equal((await h2.history.latest('demo:1')).to, 'approved')
  assert.equal((await h2.history.pendingNotices('demo:1')).length, 0)

  const secondRun = await run(h2.profile, h2.ports, h2.local, null, h2.store, h2.clock)
  assert.equal(secondRun.jobs.find(item => item['job-id'] === 'demo:1').state, 'approved')
  assert.equal((await h2.history.latest('demo:1')).to, 'approved')

  const originalPdf = await readFile(job2['pdf-path'])
  await writeFile(job2['pdf-path'], Buffer.from('%PDF-1.7 changed after approval\n'))
  await rejectsHistoryCode(h2.history.owner.confirmApplied('demo:1'), 'stale-digest')
  assert.equal((await h2.history.latest('demo:1')).to, 'approved')

  await writeFile(job2['pdf-path'], originalPdf)
  const applied = await h2.history.owner.confirmApplied('demo:1', { reason: 'owner confirmed submission' })
  assert.equal(applied.to, 'applied')
  assert.equal(applied.from, 'approved')
  assert.equal(applied.digest, job2.digest)
  assert.equal((await h2.history.latest('demo:1')).to, 'applied')
})

test('owner request-changes reason is forwarded to the redraft with a re-match', async t => {
  const h = await makeHarness(t)
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = first.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'pending-owner')
  const changes = await h.history.owner.requestChanges('demo:1', { reason: 'Tighten the letter to the Tokio work.' })
  assert.equal(changes.to, 'selected')
  assert.equal(changes.actor, 'owner')
  assert.equal(changes.digest, job.digest)
  const countsBefore = { ...h.counts }
  const feedbackBefore = h.draftFeedback.length

  const second = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const redrafted = second.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(redrafted.decision, 'draft')
  assert.equal(redrafted.state, 'pending-owner')
  assert.equal(h.counts.match, countsBefore.match + 1)
  assert.equal(h.counts.draft, countsBefore.draft + 1)
  assert.deepEqual(h.draftFeedback.slice(feedbackBefore), [['Tighten the letter to the Tokio work.']])
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
})

test('missing pending-owner artifact requeues and redrafts while approved stays unmutated', async t => {
  const h = await makeHarness(t)
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = first.jobs.find(item => item['job-id'] === 'demo:1')
  const digest = job.digest
  const versionDir = applicationVersionDirectory(h.artifactsRoot, 'demo:1', digest)
  await rm(versionDir, { recursive: true, force: true })

  const requeued = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const requeuedJob = requeued.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(requeuedJob.decision, 'requeued')
  assert.equal(requeuedJob.state, 'selected')
  assert.equal(requeuedJob.reason, 'artifact-missing')
  assert.equal((await h.history.latest('demo:1')).to, 'selected')
  assert.equal((await h.history.latest('demo:1')).reason, 'artifact-missing')

  const redrafted = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const redraftJob = redrafted.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(redraftJob.decision, 'draft')
  assert.equal(redraftJob.state, 'pending-owner')
  assert.equal(redraftJob.digest, digest)
  assert.equal((await readApplicationVersion(h.artifactsRoot, 'demo:1', digest)).digest, digest)

  const approved = await h.history.owner.approve('demo:1', { digest, reason: 'owner approved recreated version' })
  assert.equal(approved.to, 'approved')
  const historyPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json')
  const historyBefore = await readFile(historyPath, 'utf8')
  const countsBefore = { ...h.counts }
  await rm(versionDir, { recursive: true, force: true })
  const approvedRun = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const approvedJob = approvedRun.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(approvedJob.decision, 'error')
  assert.equal(approvedJob.state, 'approved')
  assert.equal(approvedJob.reason, 'artifact-unavailable')
  assert.equal((await h.history.latest('demo:1')).to, 'approved')
  assert.equal(await readFile(historyPath, 'utf8'), historyBefore)
  assert.equal(h.counts.draft, countsBefore.draft)
})

test('tampered PDF under pending-owner requeues and redrafts to a valid artifact', async t => {
  const h = await makeHarness(t)
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = first.jobs.find(item => item['job-id'] === 'demo:1')
  const digest = job.digest
  await writeFile(job['pdf-path'], Buffer.from('%PDF-1.7 tampered pdf bytes\n'))
  const requeued = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(requeued.jobs.find(item => item['job-id'] === 'demo:1').decision, 'requeued')
  assert.equal((await h.history.latest('demo:1')).to, 'selected')
  const redrafted = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const redraftJob = redrafted.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(redraftJob.decision, 'draft')
  assert.equal(redraftJob.state, 'pending-owner')
  assert.equal(redraftJob.digest, digest)
  assert.equal((await readApplicationVersion(h.artifactsRoot, 'demo:1', digest)).digest, digest)
})

test('missing drafted artifact after interrupt requeues and redrafts', async t => {
  const h = await makeHarness(t)
  let interrupted = false
  const interruptPorts = {
    ...h.basePorts,
    append: async event => {
      await h.basePorts.append(event)
      if (!interrupted && event['job-id'] === 'demo:1' && event.to === 'drafted') {
        interrupted = true
        throw new Error('simulated interruption after drafting')
      }
    },
  }
  await assert.rejects(
    run(h.profile, interruptPorts, h.local, null, h.store, h.clock),
    /simulated interruption after drafting/,
  )
  const drafted = await h.history.latest('demo:1')
  assert.equal(drafted.to, 'drafted')
  const digest = drafted.digest
  await rm(applicationVersionDirectory(h.artifactsRoot, 'demo:1', digest), { recursive: true, force: true })

  const requeued = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const requeuedJob = requeued.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(requeuedJob.decision, 'requeued')
  assert.equal(requeuedJob.state, 'selected')
  assert.equal(requeuedJob.reason, 'artifact-missing')
  assert.equal((await h.history.latest('demo:1')).to, 'selected')

  const redrafted = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const redraftJob = redrafted.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(redraftJob.decision, 'draft')
  assert.equal(redraftJob.state, 'pending-owner')
  assert.equal(redraftJob.digest, digest)
  assert.equal((await readApplicationVersion(h.artifactsRoot, 'demo:1', digest)).digest, digest)
})

test('profile evidence changes re-evaluate scanned jobs under whole-profile invalidation', async t => {
  const h = await makeHarness(t)
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const firstJob = first.jobs.find(item => item['job-id'] === 'demo:1')
  const firstDigest = firstJob.digest
  const demo2HistoryPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:2').digest('hex') + '.json')
  const demo3HistoryPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:3').digest('hex') + '.json')
  const demo2HistoryBefore = await readFile(demo2HistoryPath, 'utf8')
  const demo3HistoryBefore = await readFile(demo3HistoryPath, 'utf8')
  const countsBefore = { ...h.counts }

  const changedProfile = structuredClone(h.profile)
  changedProfile.evidence[0].text = 'Built a personal HTTP server using Rust and Tokio for a local community.'
  const second = await run(changedProfile, h.ports, h.local, null, h.store, h.clock)
  const secondJob = second.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(secondJob.decision, 'draft')
  assert.equal(secondJob.state, 'pending-owner')
  assert.notEqual(secondJob.digest, firstDigest)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
  assert.equal((await h.history.latest('demo:1')).digest, secondJob.digest)
  const record = JSON.parse(await readFile(secondJob['record-path'], 'utf8'))
  assert.equal(record.evidence[0].text, changedProfile.evidence[0].text)
  assert.equal(applicationDigest(record, await readFile(secondJob['pdf-path'])), secondJob.digest)
  assert.equal(h.counts.match, countsBefore.match + 2)
  assert.equal(h.counts.draft, countsBefore.draft + 1)
  assert.equal(h.counts.transport, countsBefore.transport + 1)
  assert.equal((await h.history.latest('demo:2')).to, 'held')
  assert.equal((await h.history.latest('demo:3')).to, 'skipped')
  assert.notEqual(await readFile(demo2HistoryPath, 'utf8'), demo2HistoryBefore)
  assert.notEqual(await readFile(demo3HistoryPath, 'utf8'), demo3HistoryBefore)
  const demo1History = JSON.parse(await readFile(join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json'), 'utf8'))
  assert.ok(demo1History.events.some(event => event.from === 'pending-owner' && event.to === 'selected' && event.reason === 'profile-changed'))
})

test('held jobs re-evaluate when uncited eligible evidence changes', async t => {
  const profile = structuredClone(fixture.profile)
  profile.evidence.push({ id: 'p2', level: 'project', text: 'Personal Rust project notes.' })
  profile.resumes.backend.push('p2')
  const h = await makeHarness(t, { profile })
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(first.jobs.find(item => item['job-id'] === 'demo:2').state, 'held')
  const countsBefore = { ...h.counts }

  const changedProfile = structuredClone(h.profile)
  const p2 = changedProfile.evidence.find(item => item.id === 'p2')
  p2.level = 'professional'
  p2.text = 'Five years of professional Rust services.'
  const secondLocal = async (task, input) => {
    if (task === 'match') {
      const payload = JSON.parse(input.prompt)
      if (payload.job.id === 'demo:2') {
        const professional = payload.evidence.find(item => item.id === 'p2' && item.level === 'professional')
        if (professional) {
          return { decision: 'draft', reason: 'verified-professional-rust', 'resume-id': 'backend', 'evidence-ids': ['p2'] }
        }
      }
      return h.local(task, input)
    }
    if (task === 'draft') {
      const context = JSON.parse(input.prompt)
      if (context.job?.id === 'demo:2') {
        return {
          resume: [{ text: p2.text, 'evidence-ids': ['p2'] }],
          letter: [{ text: p2.text, 'evidence-ids': ['p2'] }],
          answers: [],
        }
      }
      return h.local(task, input)
    }
    return h.local(task, input)
  }
  const second = await run(changedProfile, h.ports, secondLocal, null, h.store, h.clock)
  const demo2 = second.jobs.find(item => item['job-id'] === 'demo:2')
  assert.equal(demo2.decision, 'draft')
  assert.equal(demo2.state, 'pending-owner')
  assert.ok(h.counts.match > countsBefore.match)
  const demo2History = JSON.parse(await readFile(join(h.historyRoot, 'jobs', createHash('sha256').update('demo:2').digest('hex') + '.json'), 'utf8'))
  assert.ok(demo2History.events.some(event => event.from === 'held' && event.to === 'found' && event.reason === 'profile-changed'))
})

test('any profile edit re-evaluates scanned jobs under whole-profile invalidation', async t => {
  const h = await makeHarness(t)
  await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const historyPaths = ['demo:1', 'demo:2', 'demo:3'].map(jobId => join(h.historyRoot, 'jobs', createHash('sha256').update(jobId).digest('hex') + '.json'))
  const before = await Promise.all(historyPaths.map(path => readFile(path, 'utf8')))
  const countsBefore = { ...h.counts }
  const changedProfile = structuredClone(h.profile)
  changedProfile.evidence.push({ id: 'p-unused', level: 'professional', text: 'Unused evidence not referenced by any skill or resume.' })
  const second = await run(changedProfile, h.ports, h.local, null, h.store, h.clock)
  assert.deepEqual(second.jobs.map(item => item.decision), ['draft', 'hold', 'skip'])
  assert.deepEqual(second.jobs.map(item => item.state), ['pending-owner', 'held', 'skipped'])
  assert.equal(h.counts.match, countsBefore.match + 2)
  assert.equal(h.counts.draft, countsBefore.draft + 1)
  for (let index = 0; index < historyPaths.length; index += 1) {
    assert.notEqual(await readFile(historyPaths[index], 'utf8'), before[index])
  }
})


test('profile changes reopen held and skipped jobs to found and re-evaluate them', async t => {
  const h = await makeHarness(t, {
    local: async (task, input) => {
      if (task === 'match') {
        const payload = JSON.parse(input.prompt)
        if (payload.job.id === 'demo:2') {
          const professional = payload.evidence.find(item => item.id === 'p2' && item.level === 'professional')
          if (!professional) {
            return { decision: 'hold', reason: 'professional-experience-required', 'resume-id': null, 'evidence-ids': [] }
          }
          return { decision: 'draft', reason: 'verified-professional-rust', 'resume-id': 'backend', 'evidence-ids': ['p2'] }
        }
        return { decision: 'draft', reason: 'project-evidence-match', 'resume-id': 'backend', 'evidence-ids': ['p1'] }
      }
      if (task === 'draft') {
        const cited = input.evidence.find(item => item.id === 'p2') ?? input.evidence.find(item => item.id === 'p1')
        return {
          resume: [{ text: cited.text, 'evidence-ids': [cited.id] }],
          letter: [{ text: cited.text, 'evidence-ids': [cited.id] }],
          answers: [],
        }
      }
      throw new Error('unexpected local task')
    },
  })
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(first.jobs.find(item => item['job-id'] === 'demo:2').state, 'held')
  assert.equal(first.jobs.find(item => item['job-id'] === 'demo:3').state, 'skipped')

  const changedProfile = structuredClone(h.profile)
  changedProfile.evidence.push({ id: 'p2', level: 'professional', text: 'Five years of professional Rust services.' })
  changedProfile.resumes.backend.push('p2')
  changedProfile['excluded-companies'] = []
  const second = await run(changedProfile, h.ports, h.local, null, h.store, h.clock)
  const demo2 = second.jobs.find(item => item['job-id'] === 'demo:2')
  assert.equal(demo2.decision, 'draft')
  assert.equal(demo2.state, 'pending-owner')
  assert.equal((await h.history.latest('demo:2')).to, 'pending-owner')
  const demo3 = second.jobs.find(item => item['job-id'] === 'demo:3')
  assert.equal(demo3.decision, 'draft')
  assert.equal(demo3.state, 'pending-owner')
  assert.equal((await h.history.latest('demo:3')).to, 'pending-owner')
  const demo2History = JSON.parse(await readFile(join(h.historyRoot, 'jobs', createHash('sha256').update('demo:2').digest('hex') + '.json'), 'utf8'))
  assert.ok(demo2History.events.some(event => event.from === 'held' && event.to === 'found' && event.reason === 'profile-changed'))
  const demo3History = JSON.parse(await readFile(join(h.historyRoot, 'jobs', createHash('sha256').update('demo:3').digest('hex') + '.json'), 'utf8'))
  assert.ok(demo3History.events.some(event => event.from === 'skipped' && event.to === 'found' && event.reason === 'profile-changed'))
})

test('profile changes leave rejected history closed', async t => {
  const h = await makeHarness(t)
  await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const rejected = await h.history.owner.reject('demo:1', { reason: 'owner rejected version' })
  assert.equal(rejected.to, 'rejected')
  const demo1HistoryPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json')
  const historyBefore = await readFile(demo1HistoryPath, 'utf8')
  const changedProfile = structuredClone(h.profile)
  changedProfile.evidence[0].text = 'Changed profile evidence after rejection.'
  const second = await run(changedProfile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(second.jobs.find(item => item['job-id'] === 'demo:1').state, 'rejected')
  assert.equal((await h.history.latest('demo:1')).to, 'rejected')
  assert.equal(await readFile(demo1HistoryPath, 'utf8'), historyBefore)
})

test('profile skill changes re-evaluate pending-owner artifacts through match and draft', async t => {
  const h = await makeHarness(t)
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const firstDigest = first.jobs.find(item => item['job-id'] === 'demo:1').digest
  const countsBefore = { ...h.counts }
  const changedProfile = structuredClone(h.profile)
  changedProfile.skills[0].keywords = ['Rust', 'Tokio', 'HTTP services']
  const second = await run(changedProfile, h.ports, h.local, null, h.store, h.clock)
  const job = second.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.decision, 'draft')
  assert.equal(job.state, 'pending-owner')
  assert.equal(job.digest, firstDigest)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
  assert.equal((await h.history.latest('demo:1')).digest, firstDigest)
  assert.equal(h.counts.match, countsBefore.match + 2)
  assert.equal(h.counts.draft, countsBefore.draft + 1)
  const rawHistory = JSON.parse(await readFile(join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json'), 'utf8'))
  assert.ok(rawHistory.events.some(event => event.from === 'pending-owner' && event.to === 'selected' && event.reason === 'profile-changed'))
  assert.equal(rawHistory.events.filter(event => event.to === 'drafted').length, 2)
})

test('profile changes leave approved versions immutable', async t => {
  const h = await makeHarness(t, { jobs: [structuredClone(fixture.jobs[0])] })
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = first.jobs.find(item => item['job-id'] === 'demo:1')
  const digest = job.digest
  const recordBefore = await readFile(job['record-path'], 'utf8')
  const pdfBefore = await readFile(job['pdf-path'])
  const approved = await h.history.owner.approve('demo:1', { digest, reason: 'owner approved immutable version' })
  assert.equal(approved.to, 'approved')
  const demo1HistoryPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json')
  const historyBefore = await readFile(demo1HistoryPath, 'utf8')
  const countsBefore = { ...h.counts }

  const changedProfile = structuredClone(h.profile)
  changedProfile.evidence[0].text = 'Changed profile evidence that must not rewrite approved artifacts.'
  changedProfile.skills[0].keywords = ['Rust', 'Tokio', 'Other']
  const second = await run(changedProfile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(second.jobs.find(item => item['job-id'] === 'demo:1').state, 'approved')
  assert.equal((await h.history.latest('demo:1')).to, 'approved')
  assert.equal((await h.history.latest('demo:1')).digest, digest)
  assert.equal(await readFile(job['record-path'], 'utf8'), recordBefore)
  assert.ok((await readFile(job['pdf-path'])).equals(pdfBefore))
  assert.equal(await readFile(demo1HistoryPath, 'utf8'), historyBefore)
  assert.equal(h.counts.match, countsBefore.match)
  assert.equal(h.counts.draft, countsBefore.draft)
})

test('opt-in judge pass reviews selected facts with judge policy version and queues one notice', async t => {
  const profile = structuredClone(fixture.profile)
  profile.evidence.push({ id: 'p-unused', level: 'professional', text: 'Unrelated private history never sent to judge.' })
  const h = await makeHarness(t, { profile })
  const seen = []
  const remote = async (task, packet) => {
    seen.push({ task, packet })
    return passVerdict()
  }
  const result = await run(h.profile, h.ports, h.local, remote, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'reviewed')
  assert.equal(h.counts.judge, 1)
  assert.equal(h.counts.transport, 1)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].task, 'judge')
  assert.equal(JSON.stringify(seen[0].packet).includes('p-unused'), false)
  assert.deepEqual(h.judgeCalls[0].evidence.map(item => item.id), ['p1'])
  const record = JSON.parse(await readFile(job['record-path'], 'utf8'))
  assert.equal(record['policy-version'], POLICY_VERSION_JUDGE)
  assert.equal((await h.history.latest('demo:1')).to, 'reviewed')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [{
    digest: job.digest,
    'queued-at': (await h.history.latest('demo:1')).at,
  }])
  assert.equal((await h.history.latest('demo:2')).to, 'held')
  assert.equal((await h.history.latest('demo:3')).to, 'skipped')
})

test('opt-in judge exhausts three bounded revision attempts and holds with a safe reason', async t => {
  const h = await makeHarness(t)
  const remote = async () => reviseVerdict('Tie the letter to the role.')
  const result = await run(h.profile, h.ports, h.local, remote, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'revision-limit-exhausted')
  assert.equal(h.counts.draft, 3)
  assert.equal(h.counts.judge, 3)
  assert.deepEqual(h.draftFeedback, [[], ['Tie the letter to the role.'], ['Tie the letter to the role.']])
  assert.equal((await h.history.latest('demo:1')).to, 'held')
  assert.equal((await h.history.latest('demo:1')).reason, 'revision-limit-exhausted')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
  assert.equal(result.notices.length, 0)
  assert.equal(h.counts.transport, 0)
  const checkpoint = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  const entry = checkpoint.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(entry.attempt, 2)
  assert.deepEqual(entry.feedback, ['Tie the letter to the role.'])
})

test('revision attempts and feedback persist across restarts instead of resetting', async t => {
  const h = await makeHarness(t)
  const remote = async () => reviseVerdict('Tie the letter to the role.')
  let interrupted = false
  const interruptPorts = {
    ...h.basePorts,
    append: async event => {
      await h.basePorts.append(event)
      if (!interrupted && event['job-id'] === 'demo:1' && event.from === 'drafted' && event.to === 'selected') {
        interrupted = true
        throw new Error('simulated restart after first revision')
      }
    },
  }
  await assert.rejects(
    run(h.profile, interruptPorts, h.local, remote, h.store, h.clock),
    /simulated restart after first revision/,
  )
  assert.equal(interrupted, true)
  assert.equal((await h.history.latest('demo:1')).to, 'selected')
  assert.equal(h.counts.draft, 1)
  assert.equal(h.counts.judge, 1)
  const checkpointAfterInterrupt = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  const entryAfterInterrupt = checkpointAfterInterrupt.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(entryAfterInterrupt.attempt, 1)
  assert.deepEqual(entryAfterInterrupt.feedback, ['Tie the letter to the role.'])

  const second = await run(h.profile, h.ports, h.local, remote, h.store, h.clock)
  const job = second.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'revision-limit-exhausted')
  assert.equal(h.counts.draft, 3)
  assert.equal(h.counts.judge, 3)
  assert.deepEqual(h.draftFeedback, [
    [],
    ['Tie the letter to the role.'],
    ['Tie the letter to the role.'],
  ])
  assert.equal((await h.history.latest('demo:1')).to, 'held')
  assert.equal((await readdir(h.stateRoot)).includes('run.lock'), false)
})

test('any profile edit resets held judge attempts under whole-profile invalidation', async t => {
  const h = await makeHarness(t)
  const remote = async () => reviseVerdict('Tie the letter to the role.')
  await run(h.profile, h.ports, h.local, remote, h.store, h.clock)
  const latestBefore = await h.history.latest('demo:1')
  assert.equal(latestBefore.to, 'held')
  assert.equal(latestBefore.reason, 'revision-limit-exhausted')
  const historyPath = join(h.historyRoot, 'jobs', createHash('sha256').update('demo:1').digest('hex') + '.json')
  const historyBefore = await readFile(historyPath, 'utf8')
  const countsBefore = { ...h.counts }
  const changedProfile = structuredClone(h.profile)
  changedProfile.evidence.push({ id: 'p-unused', level: 'professional', text: 'Unused evidence not referenced by any skill or resume.' })
  const second = await run(changedProfile, h.ports, h.local, remote, h.store, h.clock)
  assert.equal(second.jobs.find(item => item['job-id'] === 'demo:1').state, 'held')
  assert.notEqual(await readFile(historyPath, 'utf8'), historyBefore)
  const rawHistory = JSON.parse(await readFile(historyPath, 'utf8'))
  assert.ok(rawHistory.events.some(event => event.from === 'held' && event.to === 'found' && event.reason === 'profile-changed'))
  assert.equal(h.counts.draft, countsBefore.draft + 3)
  assert.equal(h.counts.judge, countsBefore.judge + 3)
  const checkpoint = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  const entry = checkpoint.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(entry.attempt, 2)
  assert.deepEqual(entry.feedback, ['Tie the letter to the role.'])
})

test('judge failure holds instead of switching to manual review', async t => {
  const h = await makeHarness(t)
  const failingJudge = {
    ...h.basePorts,
    judge: async () => {
      throw Object.assign(new Error('PRIVATE-JUDGE-DETAIL-9f3'), { code: 'refused' })
    },
  }
  const remote = async () => passVerdict()
  const result = await run(h.profile, failingJudge, h.local, remote, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'refused')
  const latest = await h.history.latest('demo:1')
  assert.equal(latest.to, 'held')
  assert.equal(latest.reason, 'refused')
  assert.equal(JSON.stringify(latest).includes('PRIVATE-JUDGE-DETAIL'), false)
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
  assert.equal(result.notices.length, 0)
  assert.equal(h.counts.transport, 0)
})

test('incomplete kits are held before entering pending-owner', async t => {
  const h = await makeHarness(t, {
    questions: ['Do you require sponsorship?'],
    draftOutput: input => ({
      resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      letter: [{ text: 'I built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      answers: [{ question: input.questions[0], answer: null }],
    }),
  })
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.decision, 'error')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'incomplete-kit')
  const latest = await h.history.latest('demo:1')
  assert.equal(latest.to, 'held')
  assert.equal(latest.from, 'selected')
  assert.equal(latest.reason, 'incomplete-kit')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
  assert.equal(result.notices.length, 0)
  assert.equal(h.counts.draft, 1)
  assert.equal(h.counts.transport, 0)
})

test('per-job draft errors record safe reasons and do not stop later jobs', async t => {
  const h = await makeHarness(t, {
    local: async (task, input) => {
      if (task === 'match') {
        h.counts.match += 1
        const payload = typeof input.prompt === 'string' ? JSON.parse(input.prompt) : input
        if (payload.job.id === 'demo:2') {
          return { decision: 'hold', reason: 'professional-experience-required', 'resume-id': null, 'evidence-ids': [] }
        }
        return { decision: 'draft', reason: 'project-evidence-match', 'resume-id': 'backend', 'evidence-ids': ['p1'] }
      }
      h.counts.draft += 1
      throw Object.assign(new Error('PRIVATE-DRAFT-DETAIL-4a7'), { code: 'unsupported-number' })
    },
  })
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(result.jobs.find(item => item['job-id'] === 'demo:1').state, 'held')
  assert.equal((await h.history.latest('demo:1')).reason, 'unsupported-number')
  assert.equal((await h.history.latest('demo:1')).to, 'held')
  assert.equal((await h.history.latest('demo:2')).to, 'held')
  assert.equal((await h.history.latest('demo:3')).to, 'skipped')
  const raw = await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8')
  assert.equal(raw.includes('PRIVATE-DRAFT-DETAIL'), false)
  assert.equal(h.counts.draft, 1)
})

test('disabled Rust yields an empty plan and no scan, match, draft or notice calls', async t => {
  const profile = structuredClone(fixture.profile)
  profile.skills[0].enabled = false
  const h = await makeHarness(t, { profile })
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.deepEqual(result.plan, { titles: [], keywords: [], queries: [] })
  assert.deepEqual(result.jobs, [])
  assert.deepEqual(result.notices, [])
  assert.equal(h.counts.match, 0)
  assert.equal(h.counts.draft, 0)
  assert.equal(h.counts.transport, 0)
  assert.equal(await h.history.latest('demo:1'), null)
})

test('failed notice delivery stays pending and retries until a receipt is recorded', async t => {
  const h = await makeHarness(t, { failNotify: true })
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(first.notices.length, 1)
  assert.equal(first.notices[0].status, 'failed')
  assert.equal(first.notices[0].reason, 'unavailable')
  assert.equal(h.counts.transport, 1)
  assert.equal((await readdir(join(h.stateRoot, 'receipts'))).length, 0)
  assert.equal((await h.history.pendingNotices('demo:1')).length, 1)
  const checkpointAfterFail = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  assert.equal(checkpointAfterFail.jobs.find(item => item['job-id'] === 'demo:1')['notice-error'], 'unavailable')

  h.transportState.fail = false
  const second = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(second.notices.length, 1)
  assert.equal(second.notices[0].status, 'delivered')
  assert.equal(h.counts.transport, 2)
  assert.equal((await readdir(join(h.stateRoot, 'receipts'))).length, 1)
  assert.equal(h.counts.draft, 1)
  const checkpointAfterSuccess = JSON.parse(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'))
  assert.equal(checkpointAfterSuccess.jobs.find(item => item['job-id'] === 'demo:1')['notice-error'], null)

  const third = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(third.notices[0].status, 'skipped')
  assert.equal(h.counts.transport, 2)
})

test('checkpoint parser accepts null profile fingerprints written for unscanned entries', async t => {
  const h = await makeHarness(t)
  await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const checkpointPath = join(h.stateRoot, 'checkpoint.json')
  const checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
  const entry = checkpoint.jobs.find(item => item['job-id'] === 'demo:2')
  delete entry['profile-fingerprint']
  await writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n')
  const disabledProfile = structuredClone(h.profile)
  disabledProfile.skills[0].enabled = false
  const first = await run(disabledProfile, h.ports, h.local, null, h.store, h.clock)
  assert.deepEqual(first.jobs, [])
  const saved = JSON.parse(await readFile(checkpointPath, 'utf8'))
  assert.equal(saved.jobs.find(item => item['job-id'] === 'demo:2')['profile-fingerprint'], null)
  const second = await run(disabledProfile, h.ports, h.local, null, h.store, h.clock)
  assert.deepEqual(second.jobs, [])
})

test('invalid stores and ports fail closed and corrupt checkpoints are not overwritten', async t => {
  const h = await makeHarness(t)
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, null, { root: 'relative', artifactsRoot: h.artifactsRoot }, h.clock), 'invalid-store')
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, null, h.stateRoot, h.clock), 'invalid-store')
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, null, { root: h.stateRoot }, h.clock), 'invalid-store')
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, null, { root: h.stateRoot, artifactsRoot: 'relative' }, h.clock), 'invalid-store')
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, {}, h.store, h.clock), 'invalid-remote')
  await rejectsRunnerCode(run(h.profile, h.ports, null, null, h.store, h.clock), 'invalid-local')
  const { pendingNotices, ...portsWithoutPendingNotices } = h.basePorts
  void pendingNotices
  await rejectsRunnerCode(run(h.profile, portsWithoutPendingNotices, h.local, null, h.store, h.clock), 'invalid-ports')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(h.stateRoot, { recursive: true, mode: 0o700 })
  await writeFile(join(h.stateRoot, 'checkpoint.json'), '{broken checkpoint', { mode: 0o600 })
  await rejectsRunnerCode(run(h.profile, h.ports, h.local, null, h.store, h.clock), 'runner-corrupt')
  assert.equal(await readFile(join(h.stateRoot, 'checkpoint.json'), 'utf8'), '{broken checkpoint')
  assert.equal((await readdir(h.stateRoot)).includes('run.lock'), false)
})

test('W3-02 switching to judge mode requeues a manual pending-owner draft for judge review', async t => {
  const h = await makeHarness(t)
  const manual = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const manualJob = manual.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(manualJob.state, 'pending-owner')
  assert.equal(manualJob.decision, 'draft')
  assert.equal(h.counts.judge, 0)
  const manualRecord = JSON.parse(await readFile(manualJob['record-path'], 'utf8'))
  assert.equal(manualRecord['policy-version'], POLICY_VERSION_MANUAL)
  const manualDigest = manualJob.digest

  const seen = []
  const remote = async (task, packet) => {
    seen.push({ task, packet })
    return passVerdict()
  }
  const judged = await run(h.profile, h.ports, h.local, remote, h.store, h.clock)
  const judgedJob = judged.jobs.find(item => item['job-id'] === 'demo:1')
  assert.notEqual(judgedJob.state, 'pending-owner')
  assert.equal(judgedJob.state, 'reviewed')
  assert.equal(judgedJob.decision, 'draft')
  assert.notEqual(judgedJob.digest, manualDigest)
  assert.equal(h.counts.judge, 1)
  assert.equal(seen.length, 1)
  const judgedRecord = JSON.parse(await readFile(judgedJob['record-path'], 'utf8'))
  assert.equal(judgedRecord['policy-version'], POLICY_VERSION_JUDGE)
  assert.equal((await h.history.latest('demo:1')).to, 'reviewed')
})

test('W3-02 switching from judge to manual mode requeues instead of finishing without judge review', async t => {
  const h = await makeHarness(t)
  const remote = async () => passVerdict()
  const first = await run(h.profile, h.ports, h.local, remote, h.store, h.clock)
  const firstJob = first.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(firstJob.state, 'reviewed')
  assert.equal(firstJob.decision, 'draft')
  const firstRecord = JSON.parse(await readFile(firstJob['record-path'], 'utf8'))
  assert.equal(firstRecord['policy-version'], POLICY_VERSION_JUDGE)
  assert.equal(h.counts.judge, 1)

  const second = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const secondJob = second.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(secondJob.state, 'pending-owner')
  assert.equal(secondJob.decision, 'draft')
  assert.equal(secondJob.reason, 'manual-review-queue')
  assert.notEqual(secondJob.digest, firstJob.digest)
  assert.equal(h.counts.judge, 1)
  const secondRecord = JSON.parse(await readFile(secondJob['record-path'], 'utf8'))
  assert.equal(secondRecord['policy-version'], POLICY_VERSION_MANUAL)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
})

test('W3-03 unsupported resume claims never reach human review in manual mode', async t => {
  const h = await makeHarness(t)
  const { mkdir } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const { artifactPath } = await import('../drafting/index.ts')
  const pdfBytes = Buffer.from('%PDF-1.7\nJob: demo:1\n- Managed 50 engineers for a small prototype.\n')
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const pdfPath = artifactPath(h.artifactsRoot, 'demo:1', pdfSha)
  await mkdir(join(pdfPath, '..'), { recursive: true, mode: 0o700 })
  await writeFile(pdfPath, pdfBytes, { mode: 0o600 })
  const ports = {
    ...h.basePorts,
    draft: async (profile, job, match, local, feedback) => ({
      'job-id': job.id,
      resume: [{ text: 'Managed 50 engineers for a small prototype.', 'evidence-ids': ['p1'] }],
      letter: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      answers: [],
      'pdf-sha256': pdfSha,
    }),
  }
  const result = await run(h.profile, ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.decision, 'error')
  assert.equal(job.reason, 'unsupported-claim')
  assert.equal(h.counts.transport, 0)
  assert.equal(result.notices.length, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
})

test('W3-03 level-promoted letter claims never reach human review in manual mode', async t => {
  const h = await makeHarness(t)
  const { mkdir } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const { artifactPath } = await import('../drafting/index.ts')
  const pdfBytes = Buffer.from('%PDF-1.7\nJob: demo:1\n- Worked as a senior production engineer.\n')
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const pdfPath = artifactPath(h.artifactsRoot, 'demo:1', pdfSha)
  await mkdir(join(pdfPath, '..'), { recursive: true, mode: 0o700 })
  await writeFile(pdfPath, pdfBytes, { mode: 0o600 })
  const ports = {
    ...h.basePorts,
    draft: async (profile, job, match, local, feedback) => ({
      'job-id': job.id,
      resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      letter: [{ text: 'Worked as a senior production engineer.', 'evidence-ids': ['p1'] }],
      answers: [],
      'pdf-sha256': pdfSha,
    }),
  }
  const result = await run(h.profile, ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'unsupported-claim')
  assert.equal(h.counts.transport, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
})

test('W3-03 invented tool wording never reaches human review in manual mode', async t => {
  const h = await makeHarness(t)
  const { mkdir } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const { artifactPath } = await import('../drafting/index.ts')
  const pdfBytes = Buffer.from('%PDF-1.7\nJob: demo:1\n- Built a personal HTTP server using Rust, Tokio and Kubernetes.\n')
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const pdfPath = artifactPath(h.artifactsRoot, 'demo:1', pdfSha)
  await mkdir(join(pdfPath, '..'), { recursive: true, mode: 0o700 })
  await writeFile(pdfPath, pdfBytes, { mode: 0o600 })
  const ports = {
    ...h.basePorts,
    draft: async (profile, job, match, local, feedback) => ({
      'job-id': job.id,
      resume: [{ text: 'Built a personal HTTP server using Rust, Tokio and Kubernetes.', 'evidence-ids': ['p1'] }],
      letter: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      answers: [],
      'pdf-sha256': pdfSha,
    }),
  }
  const result = await run(h.profile, ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'unsupported-claim')
  assert.equal(h.counts.transport, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
})

test('W3-03 changed metric with the same number never reaches human review in manual mode', async t => {
  const profile = structuredClone(fixture.profile)
  profile.evidence.push({ id: 'm1', level: 'project', text: 'Reduced deployment time by 40%.' })
  profile.resumes.backend.push('m1')
  const h = await makeHarness(t, { profile })
  const { mkdir } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const { artifactPath } = await import('../drafting/index.ts')
  const pdfBytes = Buffer.from('%PDF-1.7\nJob: demo:1\n- Reduced costs by 40%.\n')
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const pdfPath = artifactPath(h.artifactsRoot, 'demo:1', pdfSha)
  await mkdir(join(pdfPath, '..'), { recursive: true, mode: 0o700 })
  await writeFile(pdfPath, pdfBytes, { mode: 0o600 })
  const ports = {
    ...h.basePorts,
    match: async (profile, job, local) => ({
      decision: 'draft', reason: 'project-evidence-match', 'resume-id': 'backend', 'evidence-ids': ['m1'],
    }),
    draft: async (profile, job, match, local, feedback) => ({
      'job-id': job.id,
      resume: [{ text: 'Reduced costs by 40%.', 'evidence-ids': ['m1'] }],
      letter: [{ text: 'Reduced deployment time by 40%.', 'evidence-ids': ['m1'] }],
      answers: [],
      'pdf-sha256': pdfSha,
    }),
  }
  const result = await run(h.profile, ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'unsupported-claim')
  assert.equal(h.counts.transport, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
})

test('W3-03 unchanged fixture fact still passes to human review in manual mode', async t => {
  const h = await makeHarness(t)
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'pending-owner')
  assert.equal(job.decision, 'draft')
  assert.equal(result.notices.length, 1)
  assert.equal(h.counts.transport, 1)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
})

test('W3-03 stored unsupported wording is rechecked and held on resume', async t => {
  const h = await makeHarness(t)
  const pdfBytes = Buffer.from('%PDF-1.7\nJob: demo:1\n- Built a personal HTTP server using Rust, Tokio and Kubernetes.\n')
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const record = {
    version: 1,
    job: structuredClone(fixture.jobs[0]),
    kit: {
      'job-id': 'demo:1',
      resume: [{ text: 'Built a personal HTTP server using Rust, Tokio and Kubernetes.', 'evidence-ids': ['p1'] }],
      letter: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      answers: [],
      'pdf-sha256': pdfSha,
    },
    evidence: structuredClone(fixture.profile.evidence),
    'policy-version': 'v1-manual',
  }
  const version = await writeApplicationVersion(h.artifactsRoot, record, pdfBytes)
  await h.history.append({ 'job-id': 'demo:1', digest: null, from: null, to: 'found', actor: 'runner', at: '2026-01-01T00:00:00.000Z', reason: 'found' })
  await h.history.append({ 'job-id': 'demo:1', digest: null, from: 'found', to: 'selected', actor: 'runner', at: '2026-01-01T00:00:01.000Z', reason: 'selected' })
  await h.history.append({ 'job-id': 'demo:1', digest: version.digest, from: 'selected', to: 'drafted', actor: 'runner', at: '2026-01-01T00:00:02.000Z', reason: 'drafted' })
  const resumed = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const resumedJob = resumed.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(resumedJob.state, 'held')
  assert.equal(resumedJob.decision, 'hold')
  assert.equal(resumedJob.reason, 'unsupported-claim')
  assert.equal(resumedJob.digest, version.digest)
  assert.equal(h.counts.transport, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
  assert.equal((await h.history.latest('demo:1')).reason, 'unsupported-claim')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
})

test('W3-03 stored pending-owner wording is rechecked and held before approval', async t => {
  const h = await makeHarness(t)
  const pdfBytes = Buffer.from('%PDF-1.7\nJob: demo:1\n- Built a personal HTTP server using Rust, Tokio and Kubernetes.\n')
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const record = {
    version: 1,
    job: structuredClone(fixture.jobs[0]),
    kit: {
      'job-id': 'demo:1',
      resume: [{ text: 'Built a personal HTTP server using Rust, Tokio and Kubernetes.', 'evidence-ids': ['p1'] }],
      letter: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      answers: [],
      'pdf-sha256': pdfSha,
    },
    evidence: structuredClone(fixture.profile.evidence),
    'policy-version': 'v1-manual',
  }
  const version = await writeApplicationVersion(h.artifactsRoot, record, pdfBytes)
  await h.history.append({ 'job-id': 'demo:1', digest: null, from: null, to: 'found', actor: 'runner', at: '2026-01-01T00:00:00.000Z', reason: 'found' })
  await h.history.append({ 'job-id': 'demo:1', digest: null, from: 'found', to: 'selected', actor: 'runner', at: '2026-01-01T00:00:01.000Z', reason: 'selected' })
  await h.history.append({ 'job-id': 'demo:1', digest: version.digest, from: 'selected', to: 'drafted', actor: 'runner', at: '2026-01-01T00:00:02.000Z', reason: 'drafted' })
  await h.history.append({ 'job-id': 'demo:1', digest: version.digest, from: 'drafted', to: 'pending-owner', actor: 'runner', at: '2026-01-01T00:00:03.000Z', reason: 'manual review queue' })
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.decision, 'hold')
  assert.equal(job.reason, 'unsupported-claim')
  assert.notEqual(job.digest, version.digest)
  assert.equal(h.counts.transport, 0)
  assert.equal(result.notices.length, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
  assert.equal((await h.history.latest('demo:1')).reason, 'unsupported-claim')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])
})

test('W3-05 a transient scan outage preserves history and retries notices exactly once', async t => {
  const h = await makeHarness(t, { failNotify: true })
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const firstJob = first.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(firstJob.state, 'pending-owner')
  assert.equal(first.notices[0].status, 'failed')
  assert.equal(h.counts.transport, 1)
  h.transportState.fail = false
  const historyCalls = { match: h.counts.match, draft: h.counts.draft }
  const failingScan = { ...h.basePorts, scan: async () => { throw new Error('transient scan outage') } }
  await assert.rejects(run(h.profile, failingScan, h.local, null, h.store, h.clock))
  assert.equal(h.counts.transport, 1)
  assert.equal(h.counts.match, historyCalls.match)
  assert.equal(h.counts.draft, historyCalls.draft)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [{ digest: firstJob.digest, 'queued-at': (await h.history.latest('demo:1')).at }])
  const resumed = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  assert.deepEqual(resumed.notices, [{ 'job-id': 'demo:1', digest: firstJob.digest, status: 'delivered', reason: null }])
  assert.equal(h.counts.transport, 2)
  assert.equal(h.counts.draft, historyCalls.draft)
})

test('W3-04 runner holds a kit whose mandatory not-optional question is unanswered', async t => {
  const h = await makeHarness(t, { questions: ['Is salary disclosure not optional?'] })
  const result = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const job = result.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(job.state, 'held')
  assert.equal(job.reason, 'incomplete-kit')
  assert.equal(h.counts.transport, 0)
  assert.equal(result.notices.length, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'held')
})

test('W3-05 disabling a job target prevents retained and retry notifications', async t => {
  const profile = structuredClone(fixture.profile)
  const h = await makeHarness(t, { profile, failNotify: true })
  const first = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const firstJob = first.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(firstJob.state, 'pending-owner')
  assert.equal(first.notices.length, 1)
  assert.equal(first.notices[0].status, 'failed')
  assert.equal(first.notices[0].reason, 'unavailable')
  assert.equal(h.counts.transport, 1)
  assert.equal(h.transportCalls.length, 1)

  h.transportState.fail = false
  const disabledProfile = structuredClone(h.profile)
  disabledProfile.skills[0].enabled = false
  const second = await run(disabledProfile, h.ports, h.local, null, h.store, h.clock)
  assert.equal(second.jobs.length, 0)
  assert.deepEqual(second.plan, { titles: [], keywords: [], queries: [] })
  assert.equal(h.counts.transport, 1)
  assert.equal(h.transportCalls.length, 1)
  assert.deepEqual(second.notices, [{ 'job-id': 'demo:1', digest: firstJob.digest, status: 'skipped', reason: 'target-disabled' }])
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')

  const third = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const thirdJob = third.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(thirdJob.decision, 'finished')
  assert.equal(thirdJob.state, 'pending-owner')
  assert.equal(thirdJob.digest, firstJob.digest)
  assert.equal(h.counts.transport, 2)
  assert.equal(h.transportCalls.length, 2)
  assert.deepEqual(third.notices, [{ 'job-id': 'demo:1', digest: firstJob.digest, status: 'delivered', reason: null }])
})

test('W3-02 an interrupted judge-mode draft resumed in manual mode is requeued without judge review', async t => {
  const h = await makeHarness(t)
  const remote = async () => passVerdict()
  let interrupted = false
  const interruptPorts = {
    ...h.basePorts,
    append: async event => {
      await h.basePorts.append(event)
      if (!interrupted && event['job-id'] === 'demo:1' && event.from === 'selected' && event.to === 'drafted') {
        interrupted = true
        throw new Error('simulated restart after drafting')
      }
    },
  }
  await assert.rejects(run(h.profile, interruptPorts, h.local, remote, h.store, h.clock))
  assert.equal((await h.history.latest('demo:1')).to, 'drafted')
  const interruptedDigest = (await h.history.latest('demo:1')).digest
  assert.equal(h.counts.judge, 0)

  const resumed = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const resumedJob = resumed.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(resumedJob.state, 'selected')
  assert.equal(resumedJob.decision, 'requeued')
  assert.equal(resumedJob.reason, 'review-mode-changed')
  assert.equal(resumedJob.digest, interruptedDigest)
  assert.equal(h.counts.judge, 0)
  assert.equal((await h.history.latest('demo:1')).to, 'selected')
  assert.equal((await h.history.latest('demo:1')).reason, 'review-mode-changed')
  assert.deepEqual(await h.history.pendingNotices('demo:1'), [])

  const redrafted = await run(h.profile, h.ports, h.local, null, h.store, h.clock)
  const redraftedJob = redrafted.jobs.find(item => item['job-id'] === 'demo:1')
  assert.equal(redraftedJob.state, 'pending-owner')
  assert.equal(redraftedJob.decision, 'draft')
  assert.notEqual(redraftedJob.digest, interruptedDigest)
  assert.equal(h.counts.judge, 0)
  const redraftedRecord = JSON.parse(await readFile(redraftedJob['record-path'], 'utf8'))
  assert.equal(redraftedRecord['policy-version'], POLICY_VERSION_MANUAL)
  assert.equal((await h.history.latest('demo:1')).to, 'pending-owner')
})
