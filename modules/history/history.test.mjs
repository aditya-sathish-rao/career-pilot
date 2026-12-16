import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  append as unconfiguredAppend,
  latest as unconfiguredLatest,
  create,
  HistoryError,
  writeApplicationVersion,
  readApplicationVersion,
  applicationVersionDirectory,
} from './index.ts'

const indexUrl = new URL('./index.ts', import.meta.url).href

const hash = value => createHash('sha256').update(value).digest('hex')

const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

const makeRecord = (pdfBytes, jobId = 'demo:1', overrides = {}) => {
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
  const body = {
    version: 1,
    job: {
      id: jobId,
      company: 'Example Labs',
      title: 'Rust Developer',
      url: 'https://example.invalid/jobs/1',
      description: 'Synthetic listing for approval history tests.',
    },
    kit: {
      'job-id': jobId,
      resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
      letter: [],
      answers: [],
      'pdf-sha256': pdfSha,
    },
    evidence: [{ id: 'p1', level: 'project', text: 'Built a personal HTTP server using Rust and Tokio.' }],
    'policy-version': 'v1',
  }
  return { ...body, ...overrides }
}

const digestFor = (pdfBytes, jobId = 'demo:1', overrides = {}) => {
  const record = makeRecord(pdfBytes, jobId, overrides)
  return createHash('sha256').update(canonical(record), 'utf8').digest('hex')
}

const artifactsFor = root => join(root, 'artifacts')

const writeVersion = async (artifactsRoot, pdfBytes, jobId = 'demo:1', overrides = {}) => {
  const record = makeRecord(pdfBytes, jobId, overrides)
  const expected = createHash('sha256').update(canonical(record), 'utf8').digest('hex')
  const version = await writeApplicationVersion(artifactsRoot, record, pdfBytes)
  assert.equal(version.digest, expected)
  return version
}

const stamp = second => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()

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

const rawPath = (root, jobId = 'demo:1') => join(root, 'jobs', hash(jobId) + '.json')
const lockPath = (root, jobId = 'demo:1') => join(root, 'locks', hash(jobId) + '.lock')

const readRaw = async (root, jobId = 'demo:1') => JSON.parse(await readFile(rawPath(root, jobId), 'utf8'))

const withRoot = async fn => {
  const root = await mkdtemp(join(tmpdir(), 'career-pilot-history-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const rejectsCode = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof HistoryError, 'expected a HistoryError')
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    return true
  })
}

const flowToReviewed = async (history, jobId, digest, firstSecond = 1) => {
  await history.append(event({ 'job-id': jobId, to: 'found', from: null, digest: null, at: stamp(firstSecond), reason: 'found' }))
  await history.append(event({ 'job-id': jobId, to: 'selected', from: 'found', digest: null, at: stamp(firstSecond + 1), reason: 'selected' }))
  await history.append(event({ 'job-id': jobId, to: 'drafted', from: 'selected', digest, at: stamp(firstSecond + 2), reason: 'drafted' }))
  await history.append(event({ 'job-id': jobId, to: 'reviewed', from: 'drafted', digest, at: stamp(firstSecond + 3), reason: 'reviewed' }))
}

const flowToPendingOwner = async (history, jobId, digest, firstSecond = 1) => {
  await history.append(event({ 'job-id': jobId, to: 'found', from: null, digest: null, at: stamp(firstSecond), reason: 'found' }))
  await history.append(event({ 'job-id': jobId, to: 'selected', from: 'found', digest: null, at: stamp(firstSecond + 1), reason: 'selected' }))
  await history.append(event({ 'job-id': jobId, to: 'drafted', from: 'selected', digest, at: stamp(firstSecond + 2), reason: 'drafted' }))
  await history.append(event({ 'job-id': jobId, to: 'pending-owner', from: 'drafted', digest, at: stamp(firstSecond + 3), reason: 'manual review queue' }))
}

const spawnNode = script => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.on('error', reject)
  child.on('close', status => resolve({ status, stdout, stderr }))
})

test('named port exports fail closed until a private storage root is configured', async () => {
  const valid = event({ to: 'found' })
  await rejectsCode(unconfiguredAppend(valid), 'history-unconfigured')
  await rejectsCode(unconfiguredLatest('demo:1'), 'history-unconfigured')
})

test('owner approval lifecycle persists history and pending notice across restart', async () => {
  await withRoot(async root => {
    const pdfBytes = Buffer.from('%PDF-1.4 synthetic approval version one')
    const digest = digestFor(pdfBytes)
    let now = '2026-02-01T00:00:00.000Z'
    await writeVersion(artifactsFor(root), pdfBytes)
    const history = create({
      root,
      artifactsRoot: artifactsFor(root),
      clock: () => now,
    })
    assert.equal(await history.latest('demo:1'), null)
    assert.deepEqual(await history.pendingNotices('demo:1'), [])

    await flowToReviewed(history, 'demo:1', digest)

    const reviewed = event({
      'job-id': 'demo:1',
      digest,
      from: 'drafted',
      to: 'reviewed',
      at: stamp(4),
      reason: 'reviewed',
    })
    assert.deepEqual(await history.latest('demo:1'), reviewed)
    assert.deepEqual(await history.pendingNotices('demo:1'), [{ digest, 'queued-at': stamp(4) }])

    const raw = await readRaw(root)
    assert.equal(raw.version, 1)
    assert.equal(raw['job-key'], hash('demo:1'))
    assert.equal(raw['job-id'], 'demo:1')
    assert.equal(raw.events.length, 4)
    assert.deepEqual(raw['pending-notices'], [{ digest, 'queued-at': stamp(4) }])
    assert.equal(raw['updated-at'], stamp(4))
    assert.equal((await readdir(join(root, 'jobs'))).includes('demo:1'), false)
    assert.deepEqual(await readdir(join(root, 'jobs')), [hash('demo:1') + '.json'])
    if (process.platform !== 'win32') {
      assert.equal((await stat(rawPath(root))).mode & 0o777, 0o600)
      assert.equal((await stat(join(root, 'jobs'))).mode & 0o777, 0o700)
      assert.equal((await stat(join(root, 'locks'))).mode & 0o777, 0o700)
    }
    assert.deepEqual(await readdir(join(root, 'locks')), [])

    const restarted = create({
      root,
      artifactsRoot: artifactsFor(root),
      clock: () => now,
    })
    assert.deepEqual(await restarted.latest('demo:1'), reviewed)
    assert.deepEqual(await restarted.pendingNotices('demo:1'), [{ digest, 'queued-at': stamp(4) }])

    now = '2026-02-02T03:04:05.000Z'
    const approved = await restarted.owner.approve('demo:1', { digest, reason: 'owner checked exact artifact' })
    assert.deepEqual(approved, {
      'job-id': 'demo:1',
      digest,
      from: 'reviewed',
      to: 'approved',
      actor: 'owner',
      at: now,
      reason: 'owner checked exact artifact',
    })
    assert.deepEqual(await restarted.latest('demo:1'), approved)
    assert.deepEqual(await restarted.pendingNotices('demo:1'), [])

    const restartedAfterApprove = create({
      root,
      artifactsRoot: artifactsFor(root),
      clock: () => now,
    })
    assert.deepEqual(await restartedAfterApprove.latest('demo:1'), approved)

    now = '2026-02-03T04:05:06.000Z'
    const applied = await restartedAfterApprove.owner.confirmApplied('demo:1', { reason: 'owner confirmed employer receipt' })
    assert.equal(applied.from, 'approved')
    assert.equal(applied.to, 'applied')
    assert.equal(applied.actor, 'owner')
    assert.equal(applied.digest, digest)
    assert.equal(applied.at, now)
    assert.deepEqual(await restartedAfterApprove.latest('demo:1'), applied)

    await rejectsCode(restartedAfterApprove.append(event({
      'job-id': 'demo:1', digest: null, from: 'applied', to: 'found', at: stamp(20), reason: 'reapply',
    })), 'illegal-transition')
    await rejectsCode(restartedAfterApprove.owner.reopen('demo:1'), 'illegal-transition')
    await rejectsCode(restartedAfterApprove.owner.approve('demo:1', { digest }), 'illegal-transition')
    await rejectsCode(restartedAfterApprove.owner.confirmApplied('demo:1'), 'illegal-transition')
    assert.deepEqual(await restartedAfterApprove.latest('demo:1'), applied)
    assert.equal((await readRaw(root)).events.length, 6)
  })
})

test('exact replay is ignored and stale from-state is rejected', async () => {
  await withRoot(async root => {
    const history = create({ root })
    const found = event({ to: 'found', from: null, digest: null, at: stamp(1), reason: 'found' })
    await history.append(found)
    await history.append({ ...found })
    assert.deepEqual(await history.latest('demo:1'), found)
    assert.equal((await readRaw(root)).events.length, 1)

    const selected = event({ to: 'selected', from: 'found', digest: null, at: stamp(2), reason: 'selected' })
    await history.append(selected)
    await history.append({ ...selected })
    assert.equal((await readRaw(root)).events.length, 2)
    assert.deepEqual(await history.latest('demo:1'), selected)

    await rejectsCode(history.append({ ...found }), 'stale-from-state')
    await rejectsCode(history.append(event({
      to: 'drafted', from: 'found', digest: digestFor(Buffer.from('synthetic')), at: stamp(3), reason: 'stale from',
    })), 'stale-from-state')
    assert.equal((await readRaw(root)).events.length, 2)
  })
})

test('forbidden transitions, actor forgery, forged owner source and malformed events fail closed', async () => {
  await withRoot(async root => {
    const digest = digestFor(Buffer.from('synthetic pdf'))
    const history = create({ root, artifactsRoot: artifactsFor(root) })

    await rejectsCode(history.append(event({ actor: 'model' })), 'invalid-actor')
    await rejectsCode(history.append(event({ actor: 'owner' })), 'owner-action-forbidden')
    await rejectsCode(history.append(event({ to: 'approved', from: null, digest })), 'illegal-transition')

    await rejectsCode(history.append({ ...event(), extra: 'must not be accepted' }), 'invalid-event')
    await rejectsCode(history.append(event({ digest: 'A'.repeat(64) })), 'invalid-digest')
    await rejectsCode(history.append(event({ digest: 'a'.repeat(63) })), 'invalid-digest')
    await rejectsCode(history.append(event({ to: 'unknown' })), 'invalid-event')
    await rejectsCode(history.append(event({ actor: 7 })), 'invalid-event')
    await rejectsCode(history.append(event({ at: 'not-a-timestamp' })), 'invalid-event')
    await rejectsCode(history.append(event({ reason: 17 })), 'invalid-event')
    await rejectsCode(history.append(event({ reason: 'x'.repeat(2001) })), 'invalid-event')
    await rejectsCode(history.append(event({ 'job-id': '' })), 'invalid-job-id')
    await rejectsCode(history.append(event({ 'job-id': 'x'.repeat(513) })), 'invalid-job-id')
    await rejectsCode(history.latest(''), 'invalid-job-id')
    await rejectsCode(history.append(event({ to: 'found', from: null, digest: 'a'.repeat(64) })), 'invalid-digest')

    await history.append(event({ to: 'found', from: null, digest: null }))
    await rejectsCode(history.append(event({ to: 'drafted', from: 'selected', digest })), 'stale-from-state')
    await rejectsCode(history.append(event({ to: 'drafted', from: 'found', digest })), 'illegal-transition')
    await history.append(event({ to: 'selected', from: 'found', digest: null, at: stamp(2) }))
    await rejectsCode(history.append(event({ to: 'reviewed', from: 'selected', digest, at: stamp(3) })), 'illegal-transition')
    await rejectsCode(history.append(event({ to: 'drafted', from: 'selected', digest: null, at: stamp(3) })), 'invalid-digest')
    await history.append(event({ to: 'drafted', from: 'selected', digest, at: stamp(3) }))
    await rejectsCode(history.append(event({ to: 'reviewed', from: 'drafted', digest: digestFor(Buffer.from('different pdf')), at: stamp(4) })), 'stale-digest')
    await rejectsCode(history.append(event({ to: 'approved', from: 'drafted', digest, at: stamp(4), actor: 'runner' })), 'illegal-transition')
    await history.append(event({ to: 'reviewed', from: 'drafted', digest, at: stamp(4) }))

    await rejectsCode(history.append(event({
      to: 'approved', from: 'reviewed', digest, actor: 'runner', at: stamp(5),
    })), 'owner-action-forbidden')
    await rejectsCode(history.append(event({
      to: 'approved', from: 'reviewed', digest, actor: 'owner', at: stamp(5),
    })), 'owner-action-forbidden')
    await rejectsCode(history.append(event({
      to: 'selected', from: 'reviewed', digest, actor: 'runner', at: stamp(5),
    })), 'unchanged-version')
    await history.append(event({
      to: 'selected', from: 'reviewed', digest: digestFor(Buffer.from('changed pdf')), actor: 'runner', at: stamp(5),
    }))
    assert.equal((await history.latest('demo:1')).to, 'selected')

    const other = 'demo:2'
    await flowToReviewed(history, other, digest, 10)
    const rejected = await history.owner.reject(other, { reason: 'private synthetic rejection' })
    assert.equal(rejected.to, 'rejected')
    assert.equal(rejected.actor, 'owner')
    await rejectsCode(history.append(event({
      'job-id': other, to: 'found', from: 'rejected', digest: null, at: stamp(30),
    })), 'owner-action-forbidden')
    const reopened = await history.owner.reopen(other, { reason: 'owner reopens' })
    assert.equal(reopened.to, 'found')
    assert.equal(reopened.from, 'rejected')
    assert.equal(reopened.actor, 'owner')
    assert.equal(reopened.digest, null)

    const third = 'demo:3'
    await history.append(event({ 'job-id': third, to: 'found', from: null, digest: null, at: stamp(1) }))
    await rejectsCode(history.owner.reject(third), 'illegal-transition')
    await rejectsCode(history.owner.requestChanges(third), 'owner-action-forbidden')
    await rejectsCode(history.owner.confirmApplied(third), 'illegal-transition')
    await rejectsCode(history.owner.approve(third, { digest }), 'illegal-transition')
  })
})

test('fresh digest comparison invalidates approval after a PDF edit and applied stays terminal', async () => {
  await withRoot(async root => {
    const artifactsRoot = artifactsFor(root)
    const v1 = Buffer.from('%PDF-1.4 synthetic resume version one')
    const v2 = Buffer.from('%PDF-1.4 synthetic resume version two edited')
    const v3 = Buffer.from('%PDF-1.4 synthetic resume version three edited')
    const d1 = await writeVersion(artifactsRoot, v1, 'demo:1').then(version => version.digest)
    const d2 = await writeVersion(artifactsRoot, v2, 'demo:1').then(version => version.digest)
    const d3 = digestFor(v3)
    assert.equal(d1, digestFor(v1))
    assert.equal(d2, digestFor(v2))
    assert.notEqual(d1, d2)
    assert.notEqual(d2, d3)

    const history = create({ root, artifactsRoot, clock: () => stamp(50) })
    await flowToReviewed(history, 'demo:1', d1)
    assert.equal((await history.latest('demo:1')).to, 'reviewed')

    await writeFile(join(applicationVersionDirectory(artifactsRoot, 'demo:1', d1), 'kit.pdf'), v2)
    await rejectsCode(history.owner.approve('demo:1', { digest: d1 }), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'reviewed')
    assert.equal((await readRaw(root)).events.length, 4)
    assert.deepEqual(await history.pendingNotices('demo:1'), [{ digest: d1, 'queued-at': stamp(4) }])
    await rejectsCode(history.owner.confirmApplied('demo:1'), 'illegal-transition')

    await history.append(event({
      'job-id': 'demo:1', digest: d2, from: 'reviewed', to: 'selected', at: stamp(10), reason: 'artifact changed; review invalidated',
    }))
    assert.equal((await history.latest('demo:1')).to, 'selected')
    assert.deepEqual(await history.pendingNotices('demo:1'), [])
    await history.append(event({
      'job-id': 'demo:1', digest: d2, from: 'selected', to: 'drafted', at: stamp(11), reason: 'redrafted',
    }))
    await rejectsCode(history.append(event({
      'job-id': 'demo:1', digest: d1, from: 'drafted', to: 'reviewed', at: stamp(12), reason: 'old review of edited pdf',
    })), 'stale-digest')
    await history.append(event({
      'job-id': 'demo:1', digest: d2, from: 'drafted', to: 'reviewed', at: stamp(12), reason: 'reviewed new version',
    }))
    const approved = await history.owner.approve('demo:1', { digest: d2, reason: 'approved exact version two' })
    assert.equal(approved.digest, d2)
    assert.equal(approved.to, 'approved')

    const versionTwoDir = applicationVersionDirectory(artifactsRoot, 'demo:1', d2)
    await writeFile(join(versionTwoDir, 'kit.pdf'), v3)
    await rejectsCode(history.owner.confirmApplied('demo:1'), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'approved')

    await writeFile(join(versionTwoDir, 'kit.pdf'), v2)
    const applied = await history.owner.confirmApplied('demo:1', { reason: 'owner confirmed version two submission' })
    assert.equal(applied.to, 'applied')
    assert.equal(applied.digest, d2)
    assert.equal((await readRaw(root)).events.length, 9)

    await rejectsCode(history.owner.confirmApplied('demo:1'), 'illegal-transition')
    await rejectsCode(history.owner.approve('demo:1', { digest: d2 }), 'illegal-transition')
    await rejectsCode(history.append(event({
      'job-id': 'demo:1', digest: d2, from: 'applied', to: 'held', at: stamp(80), reason: 'auto reapply',
    })), 'illegal-transition')
    assert.equal((await history.latest('demo:1')).to, 'applied')
    assert.equal((await readRaw(root)).events.length, 9)

    const second = 'demo:2'
    const secondDigest = (await writeVersion(artifactsRoot, v2, second)).digest
    await flowToReviewed(history, second, secondDigest, 20)
    await history.owner.approve(second, { digest: secondDigest })
    await rejectsCode(history.append(event({
      'job-id': second, digest: secondDigest, from: 'approved', to: 'held', at: stamp(40), reason: 'same version',
    })), 'unchanged-version')
    const held = event({
      'job-id': second, digest: d1, from: 'approved', to: 'held', at: stamp(41), reason: 'approved version changed',
    })
    await history.append(held)
    assert.deepEqual(await history.latest(second), held)
    await rejectsCode(history.owner.confirmApplied(second), 'illegal-transition')
  })
})

test('owner approval recomputes the current on-disk artifact and ignores injected digest helpers', async () => {
  await withRoot(async root => {
    const artifactsRoot = artifactsFor(root)
    const pdfBytes = Buffer.from('%PDF-1.4 synthetic artifact digest recomputation')
    const version = await writeVersion(artifactsRoot, pdfBytes, 'demo:1')
    const digest = version.digest
    const history = create({
      root,
      artifactsRoot,
      clock: () => stamp(50),
      freshDigest: async () => digest,
    })
    await flowToReviewed(history, 'demo:1', digest)

    const recordPath = join(version.directory, 'application.json')
    const original = await readFile(recordPath, 'utf8')
    const edited = JSON.parse(original)
    edited.job.description = 'Changed listing text on disk.'
    await writeFile(recordPath, JSON.stringify(edited, null, 2) + '\n')
    await rejectsCode(history.owner.approve('demo:1', { digest }), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'reviewed')
    assert.equal((await readRaw(root)).events.length, 4)

    await writeFile(recordPath, original)
    const approved = await history.owner.approve('demo:1', { digest, reason: 'current artifact matches' })
    assert.equal(approved.to, 'approved')
    assert.equal(approved.digest, digest)

    await rm(join(version.directory, 'kit.pdf'))
    await rejectsCode(history.owner.confirmApplied('demo:1'), 'fresh-digest-unavailable')
    assert.equal((await history.latest('demo:1')).to, 'approved')

    await writeFile(join(version.directory, 'kit.pdf'), pdfBytes)
    await writeFile(recordPath, '{broken artifact json')
    await rejectsCode(history.owner.confirmApplied('demo:1'), 'fresh-digest-unavailable')
    assert.equal((await history.latest('demo:1')).to, 'approved')

    const missing = create({ root, artifactsRoot, clock: () => stamp(60) })
    await writeFile(recordPath, original)
    const applied = await missing.owner.confirmApplied('demo:1', { reason: 'restored exact artifact' })
    assert.equal(applied.to, 'applied')
    assert.equal(applied.digest, digest)
    assert.equal(applied.at, stamp(60))
    assert.deepEqual(await readApplicationVersion(artifactsRoot, 'demo:1', digest).then(result => result.digest), digest)
  })
})

test('pending-owner drafts queue notices and accept manual owner decisions without a judge verdict', async () => {
  await withRoot(async root => {
    const artifactsRoot = artifactsFor(root)
    const pdf = Buffer.from('%PDF-1.4 synthetic manual pending-owner artifact')
    const digest = (await writeVersion(artifactsRoot, pdf, 'demo:manual')).digest
    let now = stamp(70)
    const history = create({ root, artifactsRoot, clock: () => now })
    await flowToPendingOwner(history, 'demo:manual', digest, 1)
    const pending = event({
      'job-id': 'demo:manual',
      digest,
      from: 'drafted',
      to: 'pending-owner',
      at: stamp(4),
      reason: 'manual review queue',
    })
    assert.deepEqual(await history.latest('demo:manual'), pending)
    assert.deepEqual(await history.pendingNotices('demo:manual'), [{ digest, 'queued-at': stamp(4) }])
    assert.deepEqual((await readRaw(root, 'demo:manual'))['pending-notices'], [{ digest, 'queued-at': stamp(4) }])

    const restarted = create({ root, artifactsRoot, clock: () => now })
    assert.deepEqual(await restarted.latest('demo:manual'), pending)
    assert.deepEqual(await restarted.pendingNotices('demo:manual'), [{ digest, 'queued-at': stamp(4) }])

    const approved = await restarted.owner.approve('demo:manual', { digest, reason: 'owner reviewed manually' })
    assert.equal(approved.from, 'pending-owner')
    assert.equal(approved.to, 'approved')
    assert.equal(approved.digest, digest)
    assert.deepEqual(await restarted.pendingNotices('demo:manual'), [])

    const rejectDigest = (await writeVersion(artifactsRoot, Buffer.from('%PDF-1.4 reject pending-owner'), 'demo:reject')).digest
    await flowToPendingOwner(history, 'demo:reject', rejectDigest, 10)
    const rejected = await history.owner.reject('demo:reject', { reason: 'private manual rejection' })
    assert.equal(rejected.from, 'pending-owner')
    assert.equal(rejected.to, 'rejected')
    assert.deepEqual(await history.pendingNotices('demo:reject'), [])

    const changesDigest = (await writeVersion(artifactsRoot, Buffer.from('%PDF-1.4 changes pending-owner'), 'demo:changes')).digest
    await flowToPendingOwner(history, 'demo:changes', changesDigest, 20)
    const changes = await history.owner.requestChanges('demo:changes', { reason: 'manual revision request' })
    assert.equal(changes.from, 'pending-owner')
    assert.equal(changes.to, 'selected')
    assert.equal(changes.digest, changesDigest)
    assert.deepEqual(await history.pendingNotices('demo:changes'), [])

    const invalidateDigest = (await writeVersion(artifactsRoot, Buffer.from('%PDF-1.4 invalidated pending-owner'), 'demo:invalidate')).digest
    await flowToPendingOwner(history, 'demo:invalidate', invalidateDigest, 30)
    await rejectsCode(history.append(event({
      'job-id': 'demo:invalidate', digest: invalidateDigest, from: 'pending-owner', to: 'held', at: stamp(40), reason: 'same version',
    })), 'unchanged-version')
    await rejectsCode(history.append(event({
      'job-id': 'demo:invalidate', digest: null, from: 'pending-owner', to: 'held', at: stamp(40), reason: 'missing digest',
    })), 'invalid-digest')
    await history.append(event({
      'job-id': 'demo:invalidate', digest: digestFor(Buffer.from('changed pending-owner artifact')), from: 'pending-owner', to: 'held', at: stamp(41), reason: 'artifact changed',
    }))
    assert.equal((await history.latest('demo:invalidate')).to, 'held')
    assert.deepEqual(await history.pendingNotices('demo:invalidate'), [])

    const guardJob = 'demo:guard'
    await history.append(event({ 'job-id': guardJob, to: 'found', from: null, digest: null, at: stamp(1), reason: 'found' }))
    await history.append(event({ 'job-id': guardJob, to: 'selected', from: 'found', digest: null, at: stamp(2), reason: 'selected' }))
    await rejectsCode(history.append(event({
      'job-id': guardJob, digest: null, from: 'selected', to: 'drafted', at: stamp(3), reason: 'no digest',
    })), 'invalid-digest')
    await history.append(event({
      'job-id': guardJob, digest, from: 'selected', to: 'drafted', at: stamp(3), reason: 'drafted',
    }))
    await rejectsCode(history.append(event({
      'job-id': guardJob, digest: rejectDigest, from: 'drafted', to: 'pending-owner', at: stamp(4), reason: 'wrong digest',
    })), 'stale-digest')
    await rejectsCode(history.append(event({
      'job-id': guardJob, digest: null, from: 'drafted', to: 'pending-owner', at: stamp(4), reason: 'missing digest',
    })), 'invalid-digest')
    await rejectsCode(history.append(event({
      'job-id': guardJob, digest, from: 'drafted', to: 'approved', at: stamp(4), reason: 'runner cannot approve',
    })), 'illegal-transition')
    const pendingGuard = event({
      'job-id': guardJob, digest, from: 'drafted', to: 'pending-owner', at: stamp(4), reason: 'manual queue',
    })
    await history.append(pendingGuard)
    await history.append({ ...pendingGuard })
    assert.equal((await readRaw(root, guardJob)).events.length, 4)
    assert.deepEqual(await history.pendingNotices(guardJob), [{ digest, 'queued-at': stamp(4) }])

    const guardRecord = await readRaw(root, guardJob)
    const corruptGuard = structuredClone(guardRecord)
    corruptGuard['pending-notices'] = []
    await writeFile(rawPath(root, guardJob), JSON.stringify(corruptGuard))
    await rejectsCode(create({ root }).latest(guardJob), 'history-corrupt')
    await writeFile(rawPath(root, guardJob), JSON.stringify(guardRecord))
    assert.equal((await create({ root }).latest(guardJob)).to, 'pending-owner')
  })
})

test('owner actions fail closed without artifacts and wrong states are rejected', async () => {
  await withRoot(async root => {
    const artifactsRoot = artifactsFor(root)
    const pdf = Buffer.from('%PDF-1.4 synthetic pdf')
    const digest = (await writeVersion(artifactsRoot, pdf, 'demo:1')).digest
    const history = create({ root, clock: () => stamp(99) })
    await flowToReviewed(history, 'demo:1', digest)
    await rejectsCode(history.owner.approve('demo:1', { digest }), 'fresh-digest-unavailable')
    assert.equal((await history.latest('demo:1')).to, 'reviewed')
    assert.equal((await readRaw(root)).events.length, 4)

    const noArtifact = create({ root, artifactsRoot: join(root, 'empty-artifacts'), clock: () => stamp(99) })
    await rejectsCode(noArtifact.owner.approve('demo:1', { digest }), 'fresh-digest-unavailable')
    const exact = create({ root, artifactsRoot, clock: () => stamp(99) })
    const rejected = await exact.owner.reject('demo:1', { reason: 'synthetic private comment' })
    assert.equal(rejected.to, 'rejected')
    assert.equal((await history.pendingNotices('demo:1')).length, 0)

    await flowToReviewed(history, 'demo:2', digest, 10)
    await rejectsCode(history.owner.approve('demo:2', { digest }), 'fresh-digest-unavailable')
    const changes = await history.owner.requestChanges('demo:2', { reason: 'owner wants a rewrite' })
    assert.deepEqual(changes, {
      'job-id': 'demo:2',
      digest,
      from: 'reviewed',
      to: 'selected',
      actor: 'owner',
      at: stamp(99),
      reason: 'owner wants a rewrite',
    })
    assert.deepEqual(await history.pendingNotices('demo:2'), [])
    await history.append(event({
      'job-id': 'demo:2', digest, from: 'selected', to: 'drafted', at: stamp(15), reason: 'redraft allowed',
    }))
    assert.equal((await history.latest('demo:2')).to, 'drafted')
  })
})

test('corrupt history fails closed without being overwritten', async () => {
  await withRoot(async root => {
    const digest = digestFor(Buffer.from('synthetic pdf'))
    const history = create({ root, artifactsRoot: artifactsFor(root) })
    await flowToReviewed(history, 'demo:1', digest)
    const base = await readRaw(root)
    const original = JSON.stringify(base)

    await writeFile(rawPath(root), '{broken json')
    const broken = create({ root })
    await rejectsCode(broken.latest('demo:1'), 'history-corrupt')
    await rejectsCode(broken.append(event({
      'job-id': 'demo:1', digest, from: 'reviewed', to: 'selected', at: stamp(20), reason: 'must not overwrite corrupt history',
    })), 'history-corrupt')
    assert.equal(await readFile(rawPath(root), 'utf8'), '{broken json')

    const mutations = [
      record => { record.version = 2 },
      record => { record['job-id'] = 'other:job' },
      record => { record['job-key'] = hash('other:job') },
      record => { record.events = [] },
      record => { record.events[1].digest = 'Z'.repeat(64) },
      record => { record.events[1].from = 'drafted' },
      record => { record.events[1].to = 'reviewed' },
      record => { record['pending-notices'] = [] },
      record => { record['pending-notices'][0].digest = hash('wrong digest') },
      record => { record['pending-notices'][0]['queued-at'] = 'yesterday' },
      record => { record['updated-at'] = stamp(80) },
      record => { record.events[3].source = 'owner-cli' },
      record => { record.events[3].actor = 'owner' },
      record => { record.extra = 'unexpected' },
    ]
    for (const mutate of mutations) {
      const copy = JSON.parse(original)
      mutate(copy)
      await writeFile(rawPath(root), JSON.stringify(copy))
      const reader = create({ root, artifactsRoot: artifactsFor(root) })
      await rejectsCode(reader.latest('demo:1'), 'history-corrupt')
      await rejectsCode(reader.append(event({
        'job-id': 'demo:1', digest, from: 'reviewed', to: 'selected', at: stamp(20), reason: 'must not overwrite corrupt history',
      })), 'history-corrupt')
      assert.equal(await readFile(rawPath(root), 'utf8'), JSON.stringify(copy))
    }
  })
})

test('concurrent writers serialize, exact duplicates coalesce and one competing transition wins', async () => {
  await withRoot(async root => {
    const history = create({ root, lockTimeoutMs: 4000, lockRetryMs: 5 })
    const found = event({ to: 'found', from: null, digest: null, at: stamp(1), reason: 'concurrent found' })
    await Promise.all(Array.from({ length: 12 }, () => history.append({ ...found })))
    assert.deepEqual(await history.latest('demo:1'), found)
    assert.equal((await readRaw(root)).events.length, 1)

    const attempts = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => history.append(event({
      to: 'selected',
      from: 'found',
      digest: null,
      at: stamp(2 + index),
      reason: 'competing writer ' + index,
    }))))
    const fulfilled = attempts.filter(result => result.status === 'fulfilled')
    const rejected = attempts.filter(result => result.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(rejected.length, 7)
    for (const result of rejected) {
      assert.equal(result.reason instanceof HistoryError, true)
      assert.equal(result.reason.code, 'stale-from-state')
    }
    assert.equal((await history.latest('demo:1')).to, 'selected')
    const raw = await readRaw(root)
    assert.equal(raw.events.length, 2)
    assert.deepEqual(await readdir(join(root, 'locks')), [])

    const procJob = 'demo:proc'
    await history.append(event({ 'job-id': procJob, to: 'found', from: null, digest: null, at: stamp(1), reason: 'found' }))
    const children = Array.from({ length: 4 }, (_, index) => {
      const childEvent = event({
        'job-id': procJob,
        to: 'selected',
        from: 'found',
        digest: null,
        at: stamp(10 + index),
        reason: 'process writer ' + index,
      })
      const script = `import { create } from ${JSON.stringify(indexUrl)}
const history = create({ root: ${JSON.stringify(root)}, lockTimeoutMs: 8000, lockRetryMs: 5 })
try {
  await history.append(${JSON.stringify(childEvent)})
  process.stdout.write('ok\\n')
} catch (error) {
  process.stdout.write('err:' + error.code + '\\n')
}`
      return spawnNode(script)
    })
    const results = await Promise.all(children)
    for (const result of results) {
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stderr, '')
    }
    const outputs = results.map(result => result.stdout.trim()).sort()
    assert.deepEqual(outputs, ['err:stale-from-state', 'err:stale-from-state', 'err:stale-from-state', 'ok'])
    assert.equal((await history.latest(procJob)).to, 'selected')
    assert.equal((await readRaw(root, procJob)).events.length, 2)
    assert.deepEqual(await readdir(join(root, 'locks')), [])
  })
})

test('an existing writer lock times out without mutating history and lock is cleaned after validation failures', async () => {
  await withRoot(async root => {
    await mkdir(join(root, 'locks'), { recursive: true, mode: 0o700 })
    await mkdir(join(root, 'jobs'), { recursive: true, mode: 0o700 })
    await writeFile(lockPath(root, 'demo:1'), JSON.stringify({
      pid: process.pid,
      token: 'synthetic-holder',
      'locked-at': stamp(1),
    }), { mode: 0o600 })

    const history = create({ root, lockTimeoutMs: 60, lockRetryMs: 5 })
    await rejectsCode(history.append(event({ to: 'found', from: null, digest: null })), 'history-locked')
    assert.deepEqual(await readdir(join(root, 'jobs')), [])
    await rm(lockPath(root, 'demo:1'))
    await rejectsCode(history.append(event({ to: 'drafted', from: 'selected', digest: null })), 'stale-from-state')
    assert.deepEqual(await readdir(join(root, 'locks')), [])
    await history.append(event({ to: 'found', from: null, digest: null }))
    assert.deepEqual(await readdir(join(root, 'locks')), [])
  })
})

test('writeApplicationVersion quarantines mismatched existing content at the same digest path', async () => {
  await withRoot(async root => {
    const artifactsRoot = artifactsFor(root)
    const pdf = Buffer.from('%PDF-1.4 synthetic immutable version quarantine test')
    const version = await writeVersion(artifactsRoot, pdf, 'demo:1')
    const recordPath = join(version.directory, 'application.json')
    const pdfPath = join(version.directory, 'kit.pdf')

    await writeFile(recordPath, '{broken artifact json')
    const repairedRecord = await writeApplicationVersion(artifactsRoot, makeRecord(pdf), pdf)
    assert.equal(repairedRecord.digest, version.digest)
    assert.equal(await readFile(recordPath, 'utf8'), JSON.stringify(makeRecord(pdf), null, 2) + '\n')

    await writeFile(pdfPath, Buffer.from('%PDF-1.4 tampered bytes for quarantine'))
    const repairedPdf = await writeApplicationVersion(artifactsRoot, makeRecord(pdf), pdf)
    assert.equal(repairedPdf.digest, version.digest)
    assert.deepEqual(await readFile(pdfPath), pdf)
    const readBack = await readApplicationVersion(artifactsRoot, 'demo:1', version.digest)
    assert.equal(readBack.digest, version.digest)
    const parentEntries = await readdir(join(artifactsRoot, hash('demo:1')))
    assert.equal(parentEntries.filter(name => name.startsWith('.corrupt-')).length, 2)
  })
})

test('W3-01 owner approval binds to the exact reviewed digest; older versions cannot be approved', async () => {
  await withRoot(async root => {
    const artifactsRoot = artifactsFor(root)
    const v1 = Buffer.from('%PDF-1.4 synthetic reviewed version one')
    const v2 = Buffer.from('%PDF-1.4 synthetic reviewed version two')
    const d1 = await writeVersion(artifactsRoot, v1, 'demo:1').then(version => version.digest)
    const d2 = await writeVersion(artifactsRoot, v2, 'demo:1').then(version => version.digest)
    assert.notEqual(d1, d2)

    const history = create({ root, artifactsRoot, clock: () => stamp(50) })
    await flowToPendingOwner(history, 'demo:1', d1)
    assert.equal((await history.latest('demo:1')).digest, d1)

    // A newer version D2 replaces D1 before approval; approving the
    // previously reviewed D1 must fail and leave the state untouched.
    await history.append(event({ 'job-id': 'demo:1', digest: digestFor(Buffer.from('invalidation marker')), from: 'pending-owner', to: 'selected', at: stamp(10), reason: 'artifact changed; review invalidated' }))
    await history.append(event({ 'job-id': 'demo:1', digest: d2, from: 'selected', to: 'drafted', at: stamp(11), reason: 'redrafted' }))
    await history.append(event({ 'job-id': 'demo:1', digest: d2, from: 'drafted', to: 'pending-owner', at: stamp(12), reason: 'manual review queue' }))
    assert.equal((await history.latest('demo:1')).digest, d2)
    const eventsBefore = (await readRaw(root)).events.length

    await rejectsCode(history.owner.approve('demo:1', { digest: d1 }), 'stale-digest')
    assert.equal((await history.latest('demo:1')).to, 'pending-owner')
    assert.equal((await history.latest('demo:1')).digest, d2)
    assert.equal((await readRaw(root)).events.length, eventsBefore)

    await rejectsCode(history.owner.approve('demo:1', {}), 'invalid-digest')
    await rejectsCode(history.owner.approve('demo:1', { digest: 'not-a-digest' }), 'invalid-digest')
    assert.equal((await history.latest('demo:1')).to, 'pending-owner')

    const approved = await history.owner.approve('demo:1', { digest: d2, reason: 'owner reviewed version two' })
    assert.equal(approved.to, 'approved')
    assert.equal(approved.digest, d2)
    assert.equal((await history.latest('demo:1')).to, 'approved')
  })
})
