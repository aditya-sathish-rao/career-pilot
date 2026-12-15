import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create, HistoryError } from './index.ts'
import { runOwnerCli } from './owner-cli.ts'

const cliPath = fileURLToPath(new URL('./owner-cli.ts', import.meta.url))

const stamp = second => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()
const sha = value => createHash('sha256').update(value).digest('hex')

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

const withRoot = async fn => {
  const root = await mkdtemp(join(tmpdir(), 'career-pilot-owner-cli-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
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
  await withRoot(async root => {
    const digest = sha('synthetic pdf version one')
    const history = create({ root })
    await flowToReviewed(history, 'demo:1', digest, 1)
    const reviewed = await history.latest('demo:1')

    const nonInteractive = makeIo(false, ['yes'])
    await rejectsCode(runOwnerCli(
      ['approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest],
      nonInteractive.io,
      { clock: () => stamp(50) },
    ), 'owner-session-required')
    assert.equal(nonInteractive.prompts.length, 0)
    assert.deepEqual(nonInteractive.output, [])
    assert.deepEqual(await history.latest('demo:1'), reviewed)

    const spawned = await spawnCli(['approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest])
    assert.equal(spawned.status, 1)
    assert.equal(spawned.stdout, '')
    assert.equal(spawned.stderr.trim(), 'owner-session-required')
    assert.deepEqual(await history.latest('demo:1'), reviewed)

    const cancelled = makeIo(true, ['no'])
    await rejectsCode(runOwnerCli(
      ['approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest],
      cancelled.io,
      { clock: () => stamp(50) },
    ), 'owner-confirmation-required')
    assert.equal(cancelled.prompts.length, 1)
    assert.deepEqual(cancelled.output, [])
    assert.deepEqual(await history.latest('demo:1'), reviewed)
  })
})

test('owner CLI rejects invalid commands, missing flags and actor injection', async () => {
  await withRoot(async root => {
    const digest = sha('synthetic pdf version one')
    const history = create({ root })
    await flowToReviewed(history, 'demo:1', digest, 1)
    const reviewed = await history.latest('demo:1')
    const io = makeIo(true, ['yes']).io

    await rejectsCode(runOwnerCli([], io), 'invalid-command')
    await rejectsCode(runOwnerCli(['--help'], io), 'invalid-command')
    await rejectsCode(runOwnerCli(['approve', '--root', root, '--job-id', 'demo:1'], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest, '--actor', 'owner',
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'reject', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest,
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest, '--lock-timeout-ms', 'soon',
    ], io), 'invalid-command')
    await rejectsCode(runOwnerCli([
      'approve', '--root', 'relative-root', '--job-id', 'demo:1', '--fresh-digest', digest,
    ], io, { clock: () => stamp(50) }), 'invalid-root')

    assert.deepEqual(await history.latest('demo:1'), reviewed)
  })
})

test('owner CLI performs decisions with private comments absent from output', async () => {
  await withRoot(async root => {
    const digest = sha('synthetic pdf version one')
    const editedDigest = sha('synthetic pdf version two edited')
    assert.notEqual(digest, editedDigest)
    const marker = 'PRIVATE-REVIEW-COMMENT-synthetic-9f3'
    const reasonPath = join(root, 'private-reason.txt')
    await writeFile(reasonPath, marker, { mode: 0o600 })

    const history = create({ root })
    await flowToReviewed(history, 'demo:1', digest, 1)
    await flowToReviewed(history, 'demo:2', digest, 10)
    await flowToReviewed(history, 'demo:3', digest, 20)
    await flowToReviewed(history, 'demo:4', digest, 30)

    const approveRun = makeIo(true, ['yes'])
    const approved = await runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest, '--reason-file', reasonPath,
    ], approveRun.io, { clock: () => stamp(60) })
    assert.deepEqual(approved, {
      'job-id': 'demo:1',
      digest,
      from: 'reviewed',
      to: 'approved',
      actor: 'owner',
      at: stamp(60),
      reason: marker,
    })
    assert.deepEqual(await history.latest('demo:1'), approved)
    assert.equal(approveRun.output.join(''), 'committed approved\n')
    assert.equal(approveRun.output.join('').includes(marker), false)
    assert.equal(approveRun.prompts.join('').includes(marker), false)
    assert.equal(approveRun.prompts.join('').includes(digest), false)
    assert.equal((await readFile(reasonPath, 'utf8')), marker)

    const staleRun = makeIo(true, ['yes'])
    await rejectsCode(runOwnerCli([
      'approve', '--root', root, '--job-id', 'demo:4', '--fresh-digest', editedDigest,
    ], staleRun.io, { clock: () => stamp(61) }), 'stale-digest')
    assert.equal((await history.latest('demo:4')).to, 'reviewed')
    assert.equal(staleRun.output.join('').includes(marker), false)

    const wrongApply = makeIo(true, ['yes'])
    await rejectsCode(runOwnerCli([
      'confirm-applied', '--root', root, '--job-id', 'demo:1', '--fresh-digest', editedDigest,
    ], wrongApply.io, { clock: () => stamp(62) }), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'approved')
    assert.equal(wrongApply.output.join(''), '')

    const applyRun = makeIo(true, ['yes'])
    const applied = await runOwnerCli([
      'confirm-applied', '--root', root, '--job-id', 'demo:1', '--fresh-digest', digest, '--reason-file', reasonPath,
    ], applyRun.io, { clock: () => stamp(63) })
    assert.equal(applied.from, 'approved')
    assert.equal(applied.to, 'applied')
    assert.equal(applied.actor, 'owner')
    assert.equal(applied.digest, digest)
    assert.equal(applied.at, stamp(63))
    assert.equal(applied.reason, marker)
    assert.equal(applyRun.output.join(''), 'committed applied\n')
    assert.equal(applyRun.output.join('').includes(marker), false)

    const rejectRun = makeIo(true, ['yes'])
    const rejected = await runOwnerCli([
      'reject', '--root', root, '--job-id', 'demo:2', '--reason-file', reasonPath,
    ], rejectRun.io, { clock: () => stamp(64) })
    assert.equal(rejected.to, 'rejected')
    assert.equal(rejected.from, 'reviewed')
    assert.equal(rejected.digest, digest)
    assert.equal(rejected.reason, marker)
    assert.equal(rejectRun.output.join(''), 'committed rejected\n')
    assert.equal(rejectRun.output.join('').includes(marker), false)

    const reopenRun = makeIo(true, ['yes'])
    const reopened = await runOwnerCli([
      'reopen', '--root', root, '--job-id', 'demo:2',
    ], reopenRun.io, { clock: () => stamp(65) })
    assert.equal(reopened.to, 'found')
    assert.equal(reopened.from, 'rejected')
    assert.equal(reopened.actor, 'owner')
    assert.equal(reopened.digest, null)
    assert.equal(reopenRun.output.join(''), 'committed found\n')

    const changesRun = makeIo(true, ['yes'])
    const changes = await runOwnerCli([
      'request-changes', '--root', root, '--job-id', 'demo:3', '--reason-file', reasonPath,
    ], changesRun.io, { clock: () => stamp(66) })
    assert.equal(changes.to, 'selected')
    assert.equal(changes.from, 'reviewed')
    assert.equal(changes.actor, 'owner')
    assert.equal(changes.digest, digest)
    assert.equal(changes.reason, marker)
    assert.equal(changesRun.output.join(''), 'committed selected\n')
    assert.equal(changesRun.output.join('').includes(marker), false)
  })
})
