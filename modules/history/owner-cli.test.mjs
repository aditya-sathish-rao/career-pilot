import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create, HistoryError, writeApplicationVersion, applicationVersionDirectory } from './index.ts'
import { runOwnerCli } from './owner-cli.ts'

const cliPath = fileURLToPath(new URL('./owner-cli.ts', import.meta.url))

const stamp = second => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()
const sha = value => createHash('sha256').update(value).digest('hex')

const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

const event = overrides => ({
  'job-id': 'demo:1',
  digest: null,
  from: null,
  to: 'found',
  actor: 'runner',
  at: stamp(1),
  reason: 'synthetic',
  ...overrides,
})

const rejectsCode = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof HistoryError, 'expected a HistoryError')
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    return true
  })
}

const flowToReviewed = async (history, jobId, digest, firstSecond = 1) => {
  await history.append(event({ 'job-id': jobId, to: 'found', from: null, digest: null, at: stamp(firstSecond) }))
  await history.append(event({ 'job-id': jobId, to: 'selected', from: 'found', digest: null, at: stamp(firstSecond + 1) }))
  await history.append(event({ 'job-id': jobId, to: 'drafted', from: 'selected', digest, at: stamp(firstSecond + 2) }))
  await history.append(event({ 'job-id': jobId, to: 'reviewed', from: 'drafted', digest, at: stamp(firstSecond + 3) }))
}

const flowToPendingOwner = async (history, jobId, digest, firstSecond = 1) => {
  await history.append(event({ 'job-id': jobId, to: 'found', from: null, digest: null, at: stamp(firstSecond) }))
  await history.append(event({ 'job-id': jobId, to: 'selected', from: 'found', digest: null, at: stamp(firstSecond + 1) }))
  await history.append(event({ 'job-id': jobId, to: 'drafted', from: 'selected', digest, at: stamp(firstSecond + 2) }))
  await history.append(event({ 'job-id': jobId, to: 'pending-owner', from: 'drafted', digest, at: stamp(firstSecond + 3), reason: 'manual review queue' }))
}

const withRoot = async fn => {
  const root = await mkdtemp(join(tmpdir(), 'career-pilot-owner-cli-'))
  try {
    return await fn(root, join(root, 'artifacts'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const makeRecord = (pdfBytes, jobId) => ({
  version: 1,
  job: {
    id: jobId,
    company: 'Example Labs',
    title: 'Rust Developer',
    url: 'https://example.invalid/jobs/1',
    description: 'Synthetic listing for owner CLI tests.',
  },
  kit: {
    'job-id': jobId,
    resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
    letter: [],
    answers: [],
    'pdf-sha256': sha(pdfBytes),
  },
  evidence: [{ id: 'p1', level: 'project', text: 'Built a personal HTTP server using Rust and Tokio.' }],
  'policy-version': 'v1',
})

const writeVersion = async (artifactsRoot, label, jobId) => {
  const pdfBytes = Buffer.from('%PDF-1.4 synthetic ' + label)
  const record = makeRecord(pdfBytes, jobId)
  const expected = sha(canonical(record))
  const version = await writeApplicationVersion(artifactsRoot, record, pdfBytes)
  assert.equal(version.digest, expected)
  return { ...version, pdfBytes, record }
}

const makeIo = (tty, answers) => {
  const output = []
  const prompts = []
  return {
    io: {
      isTTY: tty,
      ask: async prompt => {
        prompts.push(prompt)
        return answers.shift() ?? ''
      },
      write: text => { output.push(text) },
    },
    output,
    prompts,
  }
}

const spawnCli = args => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [cliPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.on('error', reject)
  child.on('close', status => resolve({ status, stdout, stderr }))
})

test('owner CLI refuses non-interactive sessions and cancelled confirmations without writes', async () => {
  await withRoot(async (root, artifactsRoot) => {
    const { digest } = await writeVersion(artifactsRoot, 'version one', 'demo:1')
    const history = create({ root })
    await flowToReviewed(history, 'demo:1', digest, 1)
    const reviewed = await history.latest('demo:1')

    const args = ['approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--digest', digest]
    const nonInteractive = makeIo(false, ['yes'])
    await rejectsCode(runOwnerCli(args, nonInteractive.io, { clock: () => stamp(50) }), 'owner-session-required')
    assert.equal(nonInteractive.prompts.length, 0)
    assert.deepEqual(nonInteractive.output, [])
    assert.deepEqual(await history.latest('demo:1'), reviewed)

    const spawned = await spawnCli(args)
    assert.equal(spawned.status, 1)
    assert.equal(spawned.stdout, '')
    assert.equal(spawned.stderr.trim(), 'owner-session-required')
    assert.deepEqual(await history.latest('demo:1'), reviewed)

    const cancelled = makeIo(true, ['no'])
    await rejectsCode(runOwnerCli(args, cancelled.io, { clock: () => stamp(50) }), 'owner-confirmation-required')
    assert.equal(cancelled.prompts.length, 1)
    assert.deepEqual(cancelled.output, ['job: demo:1\n', 'state: reviewed\n', 'version: ' + digest + '\n'])
    assert.deepEqual(await history.latest('demo:1'), reviewed)
  })
})

test('owner CLI rejects invalid commands, missing flags, caller digests and actor injection', async () => {
  await withRoot(async (root, artifactsRoot) => {
    const { digest } = await writeVersion(artifactsRoot, 'version one', 'demo:1')
    const history = create({ root })
    await flowToReviewed(history, 'demo:1', digest, 1)
    const reviewed = await history.latest('demo:1')
    const io = makeIo(true, ['yes']).io

    await rejectsCode(runOwnerCli([], io), 'invalid-command')
    await rejectsCode(runOwnerCli(['--help'], io), 'invalid-command')
    await rejectsCode(runOwnerCli(['approve', '--root', root, '--job-id', 'demo:1'], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest,
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--actor', 'owner',
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'reject', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest,
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--lock-timeout-ms', 'soon',
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', 'relative-root', '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--digest', digest,
    ], makeIo(true, ['yes']).io, { clock: () => stamp(50) }), 'invalid-root')
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', 'relative-artifacts', '--digest', digest,
    ], makeIo(true, ['yes']).io, { clock: () => stamp(50) }), 'invalid-root')

    assert.deepEqual(await history.latest('demo:1'), reviewed)
  })
})

test('owner CLI performs decisions with private comments absent from output', async () => {
  await withRoot(async (root, artifactsRoot) => {
    const marker = 'PRIVATE-REVIEW-COMMENT-synthetic-9f3'
    const reasonPath = join(root, 'private-reason.txt')
    await writeFile(reasonPath, marker, { mode: 0o600 })

    const history = create({ root })
    const versions = {}
    for (const [index, jobId] of ['demo:1', 'demo:2', 'demo:3', 'demo:4'].entries()) {
      versions[jobId] = await writeVersion(artifactsRoot, 'version one ' + jobId, jobId)
      await flowToReviewed(history, jobId, versions[jobId].digest, 1 + index * 10)
    }

    const approveRun = makeIo(true, ['yes'])
    const approved = await runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--digest', versions['demo:1'].digest, '--reason-file', reasonPath,
    ], approveRun.io, { clock: () => stamp(60) })
    assert.deepEqual(approved, {
      'job-id': 'demo:1',
      digest: versions['demo:1'].digest,
      from: 'reviewed',
      to: 'approved',
      actor: 'owner',
      at: stamp(60),
      reason: marker,
    })
    assert.deepEqual(await history.latest('demo:1'), approved)
    assert.ok(approveRun.output.join('').endsWith('committed approved\n'))
    assert.equal(approveRun.output.join('').includes(marker), false)
    assert.equal(approveRun.prompts.join('').includes(marker), false)
    assert.equal(approveRun.prompts.join('').includes(versions['demo:1'].digest), false)
    assert.equal((await readFile(reasonPath, 'utf8')), marker)

    const staleRecordPath = join(versions['demo:4'].directory, 'application.json')
    const originalRecord = await readFile(staleRecordPath, 'utf8')
    const edited = JSON.parse(originalRecord)
    edited.kit.resume[0].text = 'Changed claim content after review.'
    await writeFile(staleRecordPath, JSON.stringify(edited, null, 2) + '\n')
    const staleRun = makeIo(true, ['yes'])
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:4', '--artifacts-root', artifactsRoot, '--digest', versions['demo:4'].digest,
    ], staleRun.io, { clock: () => stamp(61) }), 'stale-digest')
    assert.equal((await history.latest('demo:4')).to, 'reviewed')
    assert.equal(staleRun.output.join('').includes(marker), false)
    await writeFile(staleRecordPath, originalRecord)

    const pdfPath = join(applicationVersionDirectory(artifactsRoot, 'demo:1', versions['demo:1'].digest), 'kit.pdf')
    await writeFile(pdfPath, Buffer.from('%PDF-1.4 changed after approval'))
    const wrongApply = makeIo(true, ['yes'])
    await rejectsCode(runOwnerCli([
      'confirm-applied', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot,
    ], wrongApply.io, { clock: () => stamp(62) }), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'approved')
    assert.equal(wrongApply.output.join('').includes('committed'), false)
    await writeFile(pdfPath, versions['demo:1'].pdfBytes)

    const applyRun = makeIo(true, ['yes'])
    const applied = await runOwnerCli([
      'confirm-applied', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--reason-file', reasonPath,
    ], applyRun.io, { clock: () => stamp(63) })
    assert.equal(applied.from, 'approved')
    assert.equal(applied.to, 'applied')
    assert.equal(applied.actor, 'owner')
    assert.equal(applied.digest, versions['demo:1'].digest)
    assert.equal(applied.at, stamp(63))
    assert.equal(applied.reason, marker)
    assert.ok(applyRun.output.join('').endsWith('committed applied\n'))
    assert.equal(applyRun.output.join('').includes(marker), false)

    const missingVersion = await writeVersion(artifactsRoot, 'missing artifact version', 'demo:5')
    await flowToReviewed(history, 'demo:5', missingVersion.digest, 60)
    await rm(missingVersion.directory, { recursive: true, force: true })
    const missingRun = makeIo(true, ['yes'])
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:5', '--artifacts-root', artifactsRoot, '--digest', missingVersion.digest,
    ], missingRun.io, { clock: () => stamp(64) }), 'fresh-digest-unavailable')
    assert.equal((await history.latest('demo:5')).to, 'reviewed')

    const rejectRun = makeIo(true, ['yes'])
    const rejected = await runOwnerCli([
      'reject', '--root', root, '--job-id', 'demo:2', '--reason-file', reasonPath,
    ], rejectRun.io, { clock: () => stamp(64) })
    assert.equal(rejected.to, 'rejected')
    assert.equal(rejected.from, 'reviewed')
    assert.equal(rejected.digest, versions['demo:2'].digest)
    assert.equal(rejected.reason, marker)
    assert.ok(rejectRun.output.join('').endsWith('committed rejected\n'))
    assert.equal(rejectRun.output.join('').includes(marker), false)

    const reopenRun = makeIo(true, ['yes'])
    const reopened = await runOwnerCli([
      'reopen', '--root', root, '--job-id', 'demo:2',
    ], reopenRun.io, { clock: () => stamp(65) })
    assert.equal(reopened.to, 'found')
    assert.equal(reopened.from, 'rejected')
    assert.equal(reopened.actor, 'owner')
    assert.equal(reopened.digest, null)
    assert.ok(reopenRun.output.join('').endsWith('committed found\n'))

    const changesRun = makeIo(true, ['yes'])
    const changes = await runOwnerCli([
      'request-changes', '--root', root, '--job-id', 'demo:3', '--reason-file', reasonPath,
    ], changesRun.io, { clock: () => stamp(66) })
    assert.equal(changes.to, 'selected')
    assert.equal(changes.from, 'reviewed')
    assert.equal(changes.actor, 'owner')
    assert.equal(changes.digest, versions['demo:3'].digest)
    assert.equal(changes.reason, marker)
    assert.ok(changesRun.output.join('').endsWith('committed selected\n'))
    assert.equal(changesRun.output.join('').includes(marker), false)
  })
})

test('owner CLI handles pending-owner manual decisions and rejects changed artifacts', async () => {
  await withRoot(async (root, artifactsRoot) => {
    const marker = 'PRIVATE-PENDING-COMMENT-synthetic-4a7'
    const reasonPath = join(root, 'private-reason.txt')
    await writeFile(reasonPath, marker, { mode: 0o600 })
    const history = create({ root })
    const approvedVersion = await writeVersion(artifactsRoot, 'pending approve', 'demo:p1')
    const rejectedVersion = await writeVersion(artifactsRoot, 'pending reject', 'demo:p2')
    const changesVersion = await writeVersion(artifactsRoot, 'pending changes', 'demo:p3')
    const staleVersion = await writeVersion(artifactsRoot, 'pending stale', 'demo:p4')
    await flowToPendingOwner(history, 'demo:p1', approvedVersion.digest, 1)
    await flowToPendingOwner(history, 'demo:p2', rejectedVersion.digest, 10)
    await flowToPendingOwner(history, 'demo:p3', changesVersion.digest, 20)
    await flowToPendingOwner(history, 'demo:p4', staleVersion.digest, 30)

    assert.deepEqual(await history.pendingNotices('demo:p1'), [{ digest: approvedVersion.digest, 'queued-at': stamp(4) }])

    const approveRun = makeIo(true, ['yes'])
    const approved = await runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:p1', '--artifacts-root', artifactsRoot, '--digest', approvedVersion.digest, '--reason-file', reasonPath,
    ], approveRun.io, { clock: () => stamp(70) })
    assert.equal(approved.from, 'pending-owner')
    assert.equal(approved.to, 'approved')
    assert.equal(approved.digest, approvedVersion.digest)
    assert.equal(approved.reason, marker)
    assert.ok(approveRun.output.join('').endsWith('committed approved\n'))
    assert.equal(approveRun.output.join('').includes(marker), false)
    assert.deepEqual(await history.pendingNotices('demo:p1'), [])

    const rejectRun = makeIo(true, ['yes'])
    const rejected = await runOwnerCli([
      'reject', '--root', root, '--job-id', 'demo:p2', '--reason-file', reasonPath,
    ], rejectRun.io, { clock: () => stamp(71) })
    assert.equal(rejected.from, 'pending-owner')
    assert.equal(rejected.to, 'rejected')
    assert.equal(rejected.digest, rejectedVersion.digest)
    assert.ok(rejectRun.output.join('').endsWith('committed rejected\n'))
    assert.deepEqual(await history.pendingNotices('demo:p2'), [])

    const changesRun = makeIo(true, ['yes'])
    const changes = await runOwnerCli([
      'request-changes', '--root', root, '--job-id', 'demo:p3', '--reason-file', reasonPath,
    ], changesRun.io, { clock: () => stamp(72) })
    assert.equal(changes.from, 'pending-owner')
    assert.equal(changes.to, 'selected')
    assert.equal(changes.digest, changesVersion.digest)
    assert.ok(changesRun.output.join('').endsWith('committed selected\n'))

    const recordPath = join(staleVersion.directory, 'application.json')
    const original = await readFile(recordPath, 'utf8')
    const edited = JSON.parse(original)
    edited.job.description = 'Changed current job input on disk.'
    await writeFile(recordPath, JSON.stringify(edited, null, 2) + '\n')
    const staleRun = makeIo(true, ['yes'])
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:p4', '--artifacts-root', artifactsRoot, '--digest', staleVersion.digest,
    ], staleRun.io, { clock: () => stamp(73) }), 'stale-digest')
    assert.equal((await history.latest('demo:p4')).to, 'pending-owner')
    assert.equal(staleRun.output.join('').includes('committed'), false)
    assert.equal((await history.latest('demo:p4')).reason, 'manual review queue')

    await writeFile(recordPath, original)
    const restoredRun = makeIo(true, ['yes'])
    const restored = await runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:p4', '--artifacts-root', artifactsRoot, '--digest', staleVersion.digest,
    ], restoredRun.io, { clock: () => stamp(74) })
    assert.equal(restored.from, 'pending-owner')
    assert.equal(restored.to, 'approved')
    assert.equal(restored.digest, staleVersion.digest)
  })
})

test('W3-01 owner CLI requires the reviewed digest and rejects older versions', async () => {
  await withRoot(async (root, artifactsRoot) => {
    const first = await writeVersion(artifactsRoot, 'version one', 'demo:1')
    const second = await writeVersion(artifactsRoot, 'version two', 'demo:1')
    assert.notEqual(first.digest, second.digest)
    const history = create({ root })
    await flowToPendingOwner(history, 'demo:1', first.digest, 1)
    const invalidated = sha('invalidation marker')
    await history.append(event({ 'job-id': 'demo:1', digest: invalidated, from: 'pending-owner', to: 'selected', at: stamp(10), reason: 'artifact changed' }))
    await history.append(event({ 'job-id': 'demo:1', digest: second.digest, from: 'selected', to: 'drafted', at: stamp(11), reason: 'redrafted' }))
    await history.append(event({ 'job-id': 'demo:1', digest: second.digest, from: 'drafted', to: 'pending-owner', at: stamp(12), reason: 'manual review queue' }))

    await rejectsCode(runOwnerCli(['approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot], makeIo(true, ['yes']).io, { clock: () => stamp(60) }), 'invalid-command')
    await rejectsCode(runOwnerCli(['reject', '--root', root, '--job-id', 'demo:1', '--digest', second.digest], makeIo(true, ['yes']).io, { clock: () => stamp(60) }), 'invalid-command')
    await rejectsCode(runOwnerCli(['approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--digest', first.digest], makeIo(true, ['yes']).io, { clock: () => stamp(61) }), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'pending-owner')
    assert.equal((await history.latest('demo:1')).digest, second.digest)
    const approveIo = makeIo(true, ['yes'])
    const approved = await runOwnerCli(['approve', '--root', root, '--job-id', 'demo:1', '--artifacts-root', artifactsRoot, '--digest', second.digest], approveIo.io, { clock: () => stamp(62) })
    assert.equal(approved.to, 'approved')
    assert.equal(approved.digest, second.digest)
    assert.equal((await history.latest('demo:1')).to, 'approved')
    assert.deepEqual(approveIo.output, ['job: demo:1\n', 'state: pending-owner\n', 'version: ' + second.digest + '\n', 'committed approved\n'])
  })
})
