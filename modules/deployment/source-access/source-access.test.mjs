import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, readFile, writeFile, readdir, utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {querySource} from './index.ts'

async function root() {
  return mkdtemp(join(tmpdir(), 'source-access-'))
}

function clockAt(iso) {
  let now = new Date(iso)
  const clock = () => new Date(now)
  clock.advance = ms => { now = new Date(+now + ms) }
  clock.set = next => { now = new Date(next) }
  return clock
}

const hit = {url: 'https://example.com/jobs/1', title: 'Rust Developer', verified: true}

function countingTransport(rows = [hit], delayMs = 0) {
  const calls = []
  const transport = async packet => {
    calls.push(packet)
    if (delayMs) await new Promise(r => setTimeout(r, delayMs))
    return rows
  }
  transport.calls = calls
  return transport
}

test('disabled configuration returns unavailable with zero transport calls', async () => {
  const transport = countingTransport()
  const result = await querySource(
    {query: 'rust developer hiring'},
    {root: await root(), enabled: false, transport, clock: clockAt('2026-01-01T00:00:00Z')},
  )
  assert.equal(result.status, 'unavailable')
  assert.equal(result.code, 'disabled')
  assert.equal(result.reserved, false)
  assert.equal(transport.calls.length, 0)
})

test('absent transport returns unavailable with zero reservation', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const missing = await querySource({query: 'rust developer hiring'}, {root: dir, clock})
  assert.equal(missing.status, 'unavailable')
  assert.equal(missing.code, 'missing-transport')
  // No allowance was spent: a later enabled call can still take the last slot.
  const transport = countingTransport()
  const ok = await querySource({query: 'rust developer hiring'},
    {root: dir, transport, clock, limit: 1, approvedQueries: ['rust developer hiring']})
  assert.equal(ok.status, 'ok')
  assert.equal(transport.calls.length, 1)
})

test('parallel requests cannot exceed the last allowance', async () => {
  const transport = countingTransport([hit], 40)
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const roles = ['one', 'two', 'three', 'four', 'five']
  const results = await Promise.all(
    roles.map(q =>
      querySource({query: `rust role ${q}`}, {
        root: dir, transport, clock, limit: 1,
        approvedQueries: roles.map(role => `rust role ${role}`),
      })),
  )
  assert.equal(transport.calls.length, 1)
  assert.equal(results.filter(r => r.status === 'ok').length, 1)
  const denied = results.filter(r => r.status === 'unavailable')
  assert.equal(denied.length, 4)
  assert.ok(denied.every(r => r.code === 'quota-exhausted' && r.reserved === false))
})

test('stale lock from a dead owner is reclaimed without exceeding the allowance', async () => {
  const dir = await root()
  const lockPath = join(dir, '.source-access.lock')
  await writeFile(lockPath, JSON.stringify({token: 'dead-owner', pid: 2147483646}), {mode: 0o600})
  const old = new Date(Date.now() - 60000)
  await utimes(lockPath, old, old)
  const transport = countingTransport([hit], 40)
  const clock = clockAt('2026-01-01T00:00:00Z')
  const roles = ['one', 'two', 'three']
  const results = await Promise.all(roles.map(role =>
    querySource({query: `rust role ${role}`}, {
      root: dir, transport, clock, limit: 1,
      approvedQueries: roles.map(r => `rust role ${r}`),
    })))
  assert.equal(transport.calls.length, 1)
  assert.equal(results.filter(r => r.status === 'ok').length, 1)
  assert.equal(results.filter(r => r.code === 'quota-exhausted').length, 2)
  const files = await readdir(dir)
  assert.ok(!files.includes('.source-access.lock'))
})

test('concurrent processes racing a stale lock dispatch exactly once', async () => {
  const dir = await root()
  const lockPath = join(dir, '.source-access.lock')
  await writeFile(lockPath, JSON.stringify({token: 'dead-owner', pid: 2147483646}), {mode: 0o600})
  const old = new Date(Date.now() - 60000)
  await utimes(lockPath, old, old)
  const indexUrl = new URL('./index.ts', import.meta.url).pathname
  const script = join(dir, 'stale-worker.mjs')
  const go = join(dir, 'go')
  await writeFile(script, `
import {existsSync} from 'node:fs'
import {querySource} from ${JSON.stringify(indexUrl)}
const [,, root, query, go] = process.argv
const transport = async () => {
  await new Promise(r => setTimeout(r, 80))
  return [{url: 'https://example.com/jobs/1', title: 'Rust Developer', verified: true}]
}
process.stdout.write('ready\\n')
while (!existsSync(go)) await new Promise(r => setTimeout(r, 1))
const result = await querySource({query}, {
  root, transport, clock: () => new Date('2026-01-01T00:00:00Z'),
  limit: 1, approvedQueries: [query],
})
process.stdout.write(JSON.stringify(result) + '\\n')
`)
  const roles = ['alpha role', 'bravo role', 'charlie role', 'delta role']
  const ready = []
  const children = roles.map(query => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, dir, query, go], {stdio: ['ignore', 'pipe', 'pipe']})
    let out = ''
    let started = false
    let markReady
    const readyPromise = new Promise(r => { markReady = r })
    child.stdout.on('data', chunk => {
      out += chunk
      if (!started && out.includes('ready')) {
        started = true
        markReady()
      }
    })
    child.on('error', reject)
    child.on('close', code => {
      if (code !== 0) return reject(new Error(out))
      const lines = out.trim().split('\n')
      resolve(JSON.parse(lines[lines.length - 1]))
    })
    ready.push(readyPromise)
  }))
  await Promise.all(ready)
  await writeFile(go, 'go')
  const results = await Promise.all(children)
  assert.equal(results.filter(r => r.status === 'ok').length, 1)
  assert.equal(results.filter(r => r.code === 'quota-exhausted').length, roles.length - 1)
  const ledger = JSON.parse(await readFile(join(dir, 'source-access.json'), 'utf8'))
  assert.equal(ledger.calls, 1)
})

test('parallel identical queries share one paid dispatch', async () => {
  const transport = countingTransport([hit], 40)
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const results = await Promise.all(
    [1, 2, 3].map(() =>
      querySource({query: 'Rust   Developer Hiring'}, {
        root: dir, transport, clock, limit: 10, approvedQueries: ['rust developer hiring'],
      })),
  )
  assert.equal(transport.calls.length, 1)
  assert.equal(results.filter(r => r.status === 'ok').length, 1)
  assert.ok(results.filter(r => r.status === 'unavailable')
    .every(r => r.code === 'in-flight'))
})

test('reservation is persistent across a restart and consumes the last allowance', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const first = countingTransport()
  const approvedQueries = ['rust developer hiring', 'systems engineer hiring']
  assert.equal((await querySource({query: 'rust developer hiring'},
    {root: dir, transport: first, clock, limit: 1, approvedQueries})).status, 'ok')
  // A fresh caller (new process equivalent) reading the same store sees the spend.
  const second = countingTransport()
  const denied = await querySource({query: 'systems engineer hiring'},
    {root: dir, transport: second, clock, limit: 1, approvedQueries})
  assert.equal(denied.status, 'unavailable')
  assert.equal(denied.code, 'quota-exhausted')
  assert.equal(second.calls.length, 0)
})

test('parallel separate processes cannot exceed the last allowance', async () => {
  const dir = await root()
  const indexUrl = new URL('./index.ts', import.meta.url).pathname
  const script = join(dir, 'worker.mjs')
  await writeFile(script, `
import {querySource} from ${JSON.stringify(indexUrl)}
const [,, root, query] = process.argv
const transport = async () => {
  await new Promise(r => setTimeout(r, 60))
  return [{url: 'https://example.com/jobs/1', title: 'Rust Developer', verified: true}]
}
const result = await querySource({query}, {root, transport, clock: () => new Date('2026-01-01T00:00:00Z'), limit: 1, approvedQueries: [query]})
process.stdout.write(JSON.stringify(result))
`)
  const run = query => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, dir, query], {stdio: ['ignore', 'pipe', 'pipe']})
    let out = ''
    child.stdout.on('data', d => { out += d })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(JSON.parse(out)) : reject(new Error(out)))
  })
  const results = await Promise.all(['alpha role', 'bravo role', 'charlie role'].map(run))
  assert.equal(results.filter(r => r.status === 'ok').length, 1)
  assert.equal(results.filter(r => r.status === 'unavailable' && r.code === 'quota-exhausted').length, 2)
  const ledger = JSON.parse(await readFile(join(dir, 'source-access.json'), 'utf8'))
  assert.equal(ledger.calls, 1)
})

test('valid cache reuse returns cached result without a new reservation', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const transport = countingTransport()
  const approvedQueries = ['rust developer hiring', 'systems engineer hiring']
  const opts = {root: dir, transport, clock, limit: 1, approvedQueries}
  const first = await querySource({query: 'rust developer hiring'}, opts)
  assert.equal(first.status, 'ok')
  assert.equal(first.cached, false)
  assert.equal(first.reserved, true)
  const second = await querySource({query: '  RUST   Developer Hiring '}, opts)
  assert.equal(second.status, 'ok')
  assert.equal(second.cached, true)
  assert.equal(second.reserved, false)
  assert.deepEqual(second.results, first.results)
  assert.equal(transport.calls.length, 1)
  // Cache hit spent nothing beyond the first reservation.
  const denied = await querySource({query: 'systems engineer hiring'}, opts)
  assert.equal(denied.code, 'quota-exhausted')
})

test('expired cache dispatches again and empty success is cached', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const transport = countingTransport([])
  const opts = {root: dir, transport, clock, limit: 2, cacheTtlMs: 1000,
    approvedQueries: ['rust developer hiring']}
  assert.equal((await querySource({query: 'rust developer hiring'}, opts)).status, 'ok')
  const cached = await querySource({query: 'rust developer hiring'}, opts)
  assert.equal(cached.cached, true)
  assert.equal(transport.calls.length, 1)
  clock.advance(1001)
  const fresh = await querySource({query: 'rust developer hiring'}, opts)
  assert.equal(fresh.status, 'ok')
  assert.equal(fresh.cached, false)
  assert.equal(transport.calls.length, 2)
})

test('direct query covered by a successful scan is skipped; broad queries are retained', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const transport = countingTransport()
  const opts = {root: dir, transport, clock, limit: 2, coveredBoards: ['lever:luna'],
    approvedQueries: ['rust developer hiring', 'systems engineer hiring']}
  const covered = await querySource({query: 'rust developer hiring', board: 'lever:luna'}, opts)
  assert.equal(covered.status, 'skipped-covered')
  assert.equal(covered.reserved, false)
  assert.equal(transport.calls.length, 0)
  // Broad query (no board) and uncovered board both proceed.
  assert.equal((await querySource({query: 'rust developer hiring'}, opts)).status, 'ok')
  assert.equal((await querySource({query: 'systems engineer hiring', board: 'lever:other'}, opts)).status, 'ok')
  assert.equal(transport.calls.length, 2)
})

test('only sanitized queries reach transport; raw candidate data is rejected or dropped', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const transport = countingTransport()
  const opts = {root: dir, transport, clock, approvedQueries: ['rust developer', 'rust developer hiring']}
  const leaky = await querySource({query: 'rust developer jane@example.com'}, opts)
  assert.equal(leaky.status, 'unavailable')
  assert.equal(leaky.code, 'invalid-query')
  assert.equal(transport.calls.length, 0)
  const withExtra = await querySource(
    {query: 'Rust Developer', domains: ['Example.COM'], location: 'us', resume: 'RAW RESUME TEXT', 'candidate-name': 'Jane Doe'},
    opts,
  )
  assert.equal(withExtra.status, 'ok')
  assert.deepEqual(transport.calls[0], {
    query: 'rust developer', type: 'lite', numResults: 5,
    includeDomains: ['example.com'], userLocation: 'US',
  })
  assert.ok(!JSON.stringify(transport.calls).includes('RAW RESUME'))
  assert.ok(!JSON.stringify(transport.calls).includes('Jane Doe'))
})

test('approved-queries allowlist rejects unapproved public terms without spending', async () => {
  const transport = countingTransport()
  const result = await querySource({query: 'rust developer hiring'}, {
    root: await root(), transport, clock: clockAt('2026-01-01T00:00:00Z'),
    approvedQueries: ['systems engineer hiring'],
  })
  assert.equal(result.code, 'invalid-query')
  assert.equal(transport.calls.length, 0)
})

test('missing, empty, or malformed approved queries fail closed without dispatching', async () => {
  const clock = clockAt('2026-01-01T00:00:00Z')
  for (const approvedQueries of [undefined, [], 'rust developer hiring', ['rust developer hiring', 7]]) {
    const transport = countingTransport()
    const result = await querySource({query: 'rust developer hiring'}, {
      root: await root(), transport, clock, approvedQueries,
    })
    assert.equal(result.status, 'error')
    assert.equal(result.code, 'invalid-options')
    assert.equal(result.reserved, false)
    assert.equal(transport.calls.length, 0)
  }
})

test('free-form candidate name or phone query is rejected by the allowlist with zero transport calls', async () => {
  const transport = countingTransport()
  const result = await querySource({query: 'jane doe 4155551234'}, {
    root: await root(), transport, clock: clockAt('2026-01-01T00:00:00Z'),
    approvedQueries: ['rust developer hiring'],
  })
  assert.equal(result.status, 'unavailable')
  assert.equal(result.code, 'invalid-query')
  assert.equal(result.reserved, false)
  assert.equal(transport.calls.length, 0)
})

test('malformed enabled and coveredBoards options fail closed without dispatching', async () => {
  const clock = clockAt('2026-01-01T00:00:00Z')
  for (const options of [
    {enabled: 'false'},
    {coveredBoards: 'lever:luna'},
    {coveredBoards: ['lever:luna', 7]},
  ]) {
    const transport = countingTransport()
    const result = await querySource({query: 'rust developer hiring', board: 'lever:luna'}, {
      root: await root(), transport, clock, limit: 1,
      approvedQueries: ['rust developer hiring'],
      ...options,
    })
    assert.equal(result.status, 'error')
    assert.equal(result.code, 'invalid-options')
    assert.equal(result.reserved, false)
    assert.equal(transport.calls.length, 0)
  }
})

test('transport failure consumes the reservation, caches nothing, and retry may succeed', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  let attempt = 0
  const flaky = async () => {
    attempt++
    if (attempt === 1) throw new Error('boom')
    return [hit]
  }
  const opts = {root: dir, transport: flaky, clock, limit: 2,
    approvedQueries: ['rust developer hiring', 'systems engineer hiring']}
  const failed = await querySource({query: 'rust developer hiring'}, opts)
  assert.equal(failed.status, 'error')
  assert.equal(failed.code, 'transport-error')
  assert.equal(failed.reserved, true)
  const retried = await querySource({query: 'rust developer hiring'}, opts)
  assert.equal(retried.status, 'ok')
  assert.equal(retried.cached, false)
  const denied = await querySource({query: 'systems engineer hiring'}, opts)
  assert.equal(denied.code, 'quota-exhausted')
})

test('invalid transport rows are an error, consume quota, and are not cached', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const bad = countingTransport([{url: 'http://example.com/x', title: 'insecure'}])
  const badResult = await querySource({query: 'rust developer hiring'},
    {root: dir, transport: bad, clock, limit: 2, approvedQueries: ['rust developer hiring']})
  assert.equal(badResult.status, 'error')
  assert.equal(badResult.code, 'invalid-result')
  assert.equal(badResult.reserved, true)
  const good = countingTransport()
  const retry = await querySource({query: 'rust developer hiring'},
    {root: dir, transport: good, clock, limit: 2, approvedQueries: ['rust developer hiring']})
  assert.equal(retry.status, 'ok')
  assert.equal(retry.cached, false)
})

test('timeout is an error and the reservation can be retried', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const hanging = () => new Promise(() => {})
  const timedOut = await querySource({query: 'rust developer hiring'},
    {root: dir, transport: hanging, clock, limit: 2, timeoutMs: 20,
      approvedQueries: ['rust developer hiring']})
  assert.equal(timedOut.status, 'error')
  assert.equal(timedOut.code, 'timeout')
  const good = countingTransport()
  assert.equal((await querySource({query: 'rust developer hiring'},
    {root: dir, transport: good, clock, limit: 2, approvedQueries: ['rust developer hiring']})).status, 'ok')
})

test('timeout stays classified as timeout when transport rejects on abort', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const aborting = (_packet, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  const result = await querySource({query: 'rust developer hiring'},
    {root: dir, transport: aborting, clock, limit: 2, timeoutMs: 20,
      approvedQueries: ['rust developer hiring']})
  assert.equal(result.status, 'error')
  assert.equal(result.code, 'timeout')
  assert.equal(result.reserved, true)
})

test('throwing injected clock returns invalid-clock without dispatching', async () => {
  const transport = countingTransport()
  const result = await querySource({query: 'rust developer hiring'}, {
    root: await root(), transport, clock: () => { throw new Error('clock failed') },
    approvedQueries: ['rust developer hiring'],
  })
  assert.equal(result.status, 'error')
  assert.equal(result.code, 'invalid-clock')
  assert.equal(result.reserved, false)
  assert.equal(transport.calls.length, 0)
})

test('UTC day rollover restores allowance', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T23:59:00Z')
  const transport = countingTransport([] , 0)
  const opts = {root: dir, transport, clock, limit: 1,
    approvedQueries: ['rust developer hiring', 'systems engineer hiring']}
  assert.equal((await querySource({query: 'rust developer hiring'}, opts)).status, 'ok')
  assert.equal((await querySource({query: 'systems engineer hiring'}, opts)).code, 'quota-exhausted')
  clock.set('2026-01-02T00:01:00Z')
  assert.equal((await querySource({query: 'systems engineer hiring'}, opts)).status, 'ok')
})

test('corrupt reservation store fails closed with zero transport calls', async () => {
  const dir = await root()
  await writeFile(join(dir, 'source-access.json'), 'not json', {mode: 0o600})
  const transport = countingTransport()
  const result = await querySource({query: 'rust developer hiring'},
    {root: dir, transport, clock: clockAt('2026-01-01T00:00:00Z'),
      approvedQueries: ['rust developer hiring']})
  assert.equal(result.status, 'error')
  assert.equal(result.code, 'store-unavailable')
  assert.equal(transport.calls.length, 0)
})

test('replay after restart is deterministic: same input, cached output, no extra spend', async () => {
  const dir = await root()
  const clock = clockAt('2026-01-01T00:00:00Z')
  const transport = countingTransport()
  const run = () => querySource({query: 'rust developer hiring', domains: ['example.com']},
    {root: dir, transport, clock, limit: 1, approvedQueries: ['rust developer hiring']})
  const first = await run()
  const second = await run()
  const third = await run()
  assert.deepEqual(second.results, first.results)
  assert.deepEqual(third.results, first.results)
  assert.equal(transport.calls.length, 1)
  const files = await readdir(dir)
  assert.ok(files.includes('source-access.json'))
  assert.ok(!files.some(f => f.includes('.tmp')))
})
