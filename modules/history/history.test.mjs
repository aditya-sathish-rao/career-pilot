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

const digestFor = (pdfBytes, jobId = 'demo:1') => {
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
  return createHash('sha256').update(canonical(body), 'utf8').digest('hex')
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
    const history = create({
      root,
      clock: () => now,
      freshDigest: async () => digest,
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
      clock: () => now,
      freshDigest: async () => digest,
    })
    assert.deepEqual(await restarted.latest('demo:1'), reviewed)
    assert.deepEqual(await restarted.pendingNotices('demo:1'), [{ digest, 'queued-at': stamp(4) }])

    now = '2026-02-02T03:04:05.000Z'
    const approved = await restarted.owner.approve('demo:1', { reason: 'owner checked exact artifact' })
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
      clock: () => now,
      freshDigest: async () => digest,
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
    await rejectsCode(restartedAfterApprove.owner.approve('demo:1'), 'illegal-transition')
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
    const history = create({ root, freshDigest: async () => digest })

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
    await rejectsCode(history.owner.approve(third), 'illegal-transition')
  })
})

test('fresh digest comparison invalidates approval after a PDF edit and applied stays terminal', async () => {
  await withRoot(async root => {
    const scratch = await mkdtemp(join(tmpdir(), 'career-pilot-pdf-'))
    try {
      const pdfPath = join(scratch, 'kit.pdf')
      const v1 = Buffer.from('%PDF-1.4 synthetic resume version one')
      const v2 = Buffer.from('%PDF-1.4 synthetic resume version two edited')
      const v3 = Buffer.from('%PDF-1.4 synthetic resume version three edited')
      await writeFile(pdfPath, v1)
      const currentDigest = async () => digestFor(await readFile(pdfPath))
      const d1 = digestFor(v1)
      const d2 = digestFor(v2)
      const d3 = digestFor(v3)
      assert.notEqual(d1, d2)
      assert.notEqual(d2, d3)

      const history = create({ root, clock: () => stamp(50), freshDigest: currentDigest })
      await flowToReviewed(history, 'demo:1', d1)
      assert.equal((await history.latest('demo:1')).to, 'reviewed')

      await writeFile(pdfPath, v2)
      assert.equal(await currentDigest(), d2)
      await rejectsCode(history.owner.approve('demo:1'), 'stale-digest')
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
      const approved = await history.owner.approve('demo:1', { reason: 'approved exact version two' })
      assert.equal(approved.digest, d2)
      assert.equal(approved.to, 'approved')

      await writeFile(pdfPath, v3)
      assert.equal(await currentDigest(), d3)
      await rejectsCode(history.owner.confirmApplied('demo:1'), 'stale-digest')
      assert.equal((await history.latest('demo:1')).to, 'approved')

      await writeFile(pdfPath, v2)
      const applied = await history.owner.confirmApplied('demo:1', { reason: 'owner confirmed version two submission' })
      assert.equal(applied.to, 'applied')
      assert.equal(applied.digest, d2)
      assert.equal((await readRaw(root)).events.length, 9)

      await rejectsCode(history.owner.confirmApplied('demo:1'), 'illegal-transition')
      await rejectsCode(history.owner.approve('demo:1'), 'illegal-transition')
      await rejectsCode(history.append(event({
        'job-id': 'demo:1', digest: d2, from: 'applied', to: 'held', at: stamp(80), reason: 'auto reapply',
      })), 'illegal-transition')
      assert.equal((await history.latest('demo:1')).to, 'applied')
      assert.equal((await readRaw(root)).events.length, 9)

      const second = 'demo:2'
      await flowToReviewed(history, second, d2, 20)
      await history.owner.approve(second)
      await rejectsCode(history.append(event({
        'job-id': second, digest: d2, from: 'approved', to: 'held', at: stamp(40), reason: 'same version',
      })), 'unchanged-version')
      const held = event({
        'job-id': second, digest: d1, from: 'approved', to: 'held', at: stamp(41), reason: 'approved version changed',
      })
      await history.append(held)
      assert.deepEqual(await history.latest(second), held)
      await rejectsCode(history.owner.confirmApplied(second), 'illegal-transition')
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
})

test('owner actions fail closed without a fresh digest source and wrong states are rejected', async () => {
  await withRoot(async root => {
    const digest = digestFor(Buffer.from('synthetic pdf'))
    const history = create({ root, clock: () => stamp(99) })
    await flowToReviewed(history, 'demo:1', digest)
    await rejectsCode(history.owner.approve('demo:1'), 'fresh-digest-unavailable')
    assert.equal((await history.latest('demo:1')).to, 'reviewed')
    assert.equal((await readRaw(root)).events.length, 4)

    const throwing = create({ root, freshDigest: async () => { throw new Error('private provider detail') } })
    await rejectsCode(throwing.owner.approve('demo:1'), 'fresh-digest-unavailable')
    const malformed = create({ root, freshDigest: async () => 'not-a-digest' })
    await rejectsCode(malformed.owner.approve('demo:1'), 'invalid-digest')
    const exact = create({ root, freshDigest: async () => digest })
    const rejected = await exact.owner.reject('demo:1', { reason: 'synthetic private comment' })
    assert.equal(rejected.to, 'rejected')
    assert.equal((await history.pendingNotices('demo:1')).length, 0)

    await flowToReviewed(history, 'demo:2', digest, 10)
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
    const history = create({ root, freshDigest: async () => digest })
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
      const reader = create({ root, freshDigest: async () => digest })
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
