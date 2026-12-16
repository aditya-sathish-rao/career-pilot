import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createLocal, generateLocal, LocalModelError} from './index.ts'

const fresh = () => mkdtempSync(join(tmpdir(), 'w3l-'))

function setup(client, extra = {}) {
  const root = fresh()
  let now = Date.UTC(2026, 1, 1)
  const local = createLocal({
    root,
    clock: () => new Date(now),
    client,
    timeoutMs: 50,
    ...extra,
  })
  return {root, local, advance: (ms) => { now += ms }}
}

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return {promise, resolve, reject}
}

const code = async (promise) => {
  try { await promise } catch (e) { return e.code ?? e.message }
  throw new Error('expected rejection')
}

// C1: one active loopback call, FIFO order
test('serializes concurrent callers with one active call and resolves in order', async () => {
  const intervals = []
  let active = 0, maxActive = 0
  const gates = []
  const client = (req) => {
    active++; maxActive = Math.max(maxActive, active)
    const id = req.prompt
    intervals.push(`start:${id}`)
    const d = deferred(); gates.push(d)
    return d.promise.then((v) => { active--; intervals.push(`end:${id}`); return v })
  }
  const {local} = setup(client)
  const p1 = local.generateLocal({prompt: 'first'})
  const p2 = local.generateLocal({prompt: 'second'})
  const p3 = local.generateLocal({prompt: 'third'})
  // let first start
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(maxActive, 1)
  assert.deepEqual(intervals, ['start:first'])
  gates[0].resolve('one')
  assert.equal((await p1).text, 'one')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(maxActive, 1)
  gates[1].resolve('two')
  assert.equal((await p2).text, 'two')
  await new Promise((r) => setTimeout(r, 10))
  gates[2].resolve('three')
  assert.equal((await p3).text, 'three')
  assert.equal(maxActive, 1)
  assert.deepEqual(intervals, ['start:first', 'end:first', 'start:second', 'end:second', 'start:third', 'end:third'])
})

// C2: abort active releases queue; abort queued removes it
test('aborting the active caller rejects with aborted and next queued caller proceeds', async () => {
  const started = []
  const client = (req, signal) => new Promise((resolve, reject) => {
    started.push(req.prompt)
    if (req.prompt === 'hang') {
      signal.addEventListener('abort', () => reject(new Error('transport-aborted')))
    } else {
      resolve(`ok:${req.prompt}`)
    }
  })
  const {local} = setup(client)
  const ac = new AbortController()
  const p1 = local.generateLocal({prompt: 'hang'}, ac.signal)
  const p2 = local.generateLocal({prompt: 'next'})
  await new Promise((r) => setTimeout(r, 10))
  ac.abort()
  assert.equal(await code(p1), 'aborted')
  assert.equal((await p2).text, 'ok:next')
  assert.deepEqual(started, ['hang', 'next'])
})

test('aborting a queued caller removes it and following caller still completes', async () => {
  const started = []
  const gates = []
  const client = (req) => {
    started.push(req.prompt)
    const d = deferred(); gates.push(d); return d.promise
  }
  const {local} = setup(client)
  const ac = new AbortController()
  const p1 = local.generateLocal({prompt: 'a'})
  const p2 = local.generateLocal({prompt: 'b'}, ac.signal)
  const p3 = local.generateLocal({prompt: 'c'})
  await new Promise((r) => setTimeout(r, 10))
  ac.abort()
  assert.equal(await code(p2), 'aborted')
  gates[0].resolve('A')
  assert.equal((await p1).text, 'A')
  await new Promise((r) => setTimeout(r, 10))
  gates[1].resolve('C')
  assert.equal((await p3).text, 'C')
  assert.deepEqual(started, ['a', 'c'])
})

test('already-aborted signal rejects without calling client', async () => {
  let calls = 0
  const {local} = setup(() => { calls++; return Promise.resolve('x') })
  const ac = new AbortController(); ac.abort()
  assert.equal(await code(local.generateLocal({prompt: 'x'}, ac.signal)), 'aborted')
  assert.equal(calls, 0)
})

// C3: reject redirects, only loopback
test('rejects redirect responses and never follows them', async () => {
  for (const redirect of [
    {status: 302, headers: {location: 'http://evil.invalid/'}, text: 'x'},
    {status: 301, location: 'https://example.invalid/'},
    {redirect: 'http://127.0.0.1:9999/other'},
    {status: 303, headers: {Location: 'http://127.0.0.1:11434/api/generate'}},
  ]) {
    const {local} = setup(() => Promise.resolve(redirect))
    assert.equal(await code(local.generateLocal({prompt: 'hi'})), 'redirect-rejected')
  }
})

test('rejects non-loopback endpoints before calling client', async () => {
  let calls = 0
  const {local} = setup(() => { calls++; return Promise.resolve('x') })
  assert.equal(await code(local.generateLocal({prompt: 'hi', endpoint: 'http://example.invalid:11434/'})), 'non-loopback-endpoint')
  assert.equal(await code(local.generateLocal({prompt: 'hi', endpoint: 'http://192.168.1.5:11434/'})), 'non-loopback-endpoint')
  assert.equal(await code(local.generateLocal({prompt: 'hi', endpoint: 'not a url'})), 'invalid-endpoint')
  assert.equal(calls, 0)
})

test('accepts loopback endpoints and string or object responses', async () => {
  const {local} = setup(() => Promise.resolve({status: 200, text: 'hello'}))
  assert.equal((await local.generateLocal({prompt: 'hi', endpoint: 'http://localhost:11434/api/generate'})).text, 'hello')
  const s = setup(() => Promise.resolve('plain'))
  assert.equal((await s.local.generateLocal({prompt: 'hi', endpoint: 'http://[::1]:11434/'})).text, 'plain')
})

test('rejects response URL that drifts by query, fragment, path or credentials', async () => {
  for (const drift of [
    {status: 200, url: 'http://127.0.0.1:11434/api/generate?exfiltrated=prompt', text: 'ok'},
    {status: 200, url: 'http://127.0.0.1:11434/api/generate#frag', text: 'ok'},
    {status: 200, url: 'http://user@127.0.0.1:11434/api/generate', text: 'ok'},
    {status: 200, url: 'http://127.0.0.1:11434/api/other', text: 'ok'},
  ]) {
    const {local} = setup(() => Promise.resolve(drift))
    assert.equal(await code(local.generateLocal({prompt: 'hi'})), 'redirect-rejected')
  }
})

test('rejects non-finite status and treats explicit null error as no error', async () => {
  const nan = setup(() => Promise.resolve({status: NaN, text: 'hello'}))
  assert.equal(await code(nan.local.generateLocal({prompt: 'hi'})), 'invalid-response')

  const inf = setup(() => Promise.resolve({status: Infinity, text: 'hello'}))
  assert.equal(await code(inf.local.generateLocal({prompt: 'hi'})), 'invalid-response')

  const nullError = setup(() => Promise.resolve({status: 200, error: null, text: 'hello'}))
  assert.equal((await nullError.local.generateLocal({prompt: 'hi'})).text, 'hello')
})

test('rejects present response fields with wrong types as invalid-response', async () => {
  for (const malformed of [
    {status: '302', text: 'x'},
    {status: '500', text: 'Internal Server Error'},
    {status: 200, url: new URL('http://evil.invalid/'), text: 'ok'},
    {status: 200, headers: 'location: http://evil.invalid/', text: 'ok'},
    {status: 200, error: {message: 'oom'}, text: 'partial'},
  ]) {
    const {local} = setup(() => Promise.resolve(malformed))
    assert.equal(await code(local.generateLocal({prompt: 'hi'})), 'invalid-response')
  }
})

// C4: bounds, timeout, hold on failure, no fallback, deterministic replay
test('bounds response size and time with stable codes and holds on failure', async () => {
  const big = setup(() => Promise.resolve('x'.repeat(100)), {maxResponseBytes: 10})
  assert.equal(await code(big.local.generateLocal({prompt: 'hi'})), 'response-too-large')

  const slow = setup(() => new Promise(() => {}), {timeoutMs: 20})
  assert.equal(await code(slow.local.generateLocal({prompt: 'hi'})), 'local-timeout')

  const failing = setup(() => Promise.reject(new Error('down')))
  assert.equal(await code(failing.local.generateLocal({prompt: 'hi'})), 'local-unavailable')

  const badStatus = setup(() => Promise.resolve({status: 500, text: 'err'}))
  assert.equal(await code(badStatus.local.generateLocal({prompt: 'hi'})), 'local-unavailable')

  const malformed = setup(() => Promise.resolve({nope: true}))
  assert.equal(await code(malformed.local.generateLocal({prompt: 'hi'})), 'invalid-response')
})

test('holds failure in the ledger under root with clock time and no prompt text', async () => {
  const {root, local} = setup(() => Promise.reject(new Error('down')))
  await code(local.generateLocal({prompt: 'secret prompt'}))
  const ledger = JSON.parse(readFileSync(join(root, 'local-model.json'), 'utf8'))
  assert.equal(ledger.length, 1)
  assert.equal(ledger[0].outcome, 'held')
  assert.equal(ledger[0].code, 'local-unavailable')
  assert.equal(ledger[0].at, '2026-02-01T00:00:00.000Z')
  assert.ok(!JSON.stringify(ledger).includes('secret prompt'))
})

test('deterministic replay: same input, fake and clock gives same result and ledger', async () => {
  const run = async () => {
    const {root, local} = setup(() => Promise.resolve({response: 'answer'}))
    const result = await local.generateLocal({prompt: 'same', model: 'qwen-test'})
    const ledger = readFileSync(join(root, 'local-model.json'), 'utf8')
    return {result, ledger}
  }
  const a = await run(), b = await run()
  assert.deepEqual(a.result, b.result)
  assert.equal(a.ledger, b.ledger)
})

test('validates untrusted inputs at the boundary', async () => {
  let calls = 0
  const {local} = setup(() => { calls++; return Promise.resolve('x') })
  assert.equal(await code(local.generateLocal({prompt: ''})), 'invalid-request')
  assert.equal(await code(local.generateLocal({prompt: 42})), 'invalid-request')
  assert.equal(await code(local.generateLocal({})), 'invalid-request')
  assert.equal(await code(local.generateLocal({prompt: 'x'.repeat(70000)})), 'invalid-request')
  assert.equal(calls, 0)
  assert.throws(() => createLocal({clock: () => new Date(), client: () => Promise.resolve('x')}),
    (e) => e instanceof LocalModelError && e.code === 'invalid-root')
  assert.throws(() => createLocal({root: fresh(), client: () => Promise.resolve('x')}),
    (e) => e.code === 'invalid-options')
})

test('generateLocal top-level delegates to a shared createLocal client', async () => {
  const {local} = setup(() => Promise.resolve('wrapped'))
  assert.equal((await generateLocal(local, {prompt: 'hi'})).text, 'wrapped')
})

test('generateLocal top-level serializes calls through the shared handle queue', async () => {
  const intervals = []
  let active = 0, maxActive = 0
  const gates = []
  const client = (req) => {
    active++; maxActive = Math.max(maxActive, active)
    intervals.push(req.prompt)
    const d = deferred(); gates.push(d)
    return d.promise.then((v) => { active--; return v })
  }
  const {local} = setup(client)
  const p1 = generateLocal(local, {prompt: 'a'})
  const p2 = generateLocal(local, {prompt: 'b'})
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(maxActive, 1)
  assert.deepEqual(intervals, ['a'])
  gates[0].resolve('A')
  await p1
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(maxActive, 1)
  gates[1].resolve('B')
  assert.equal((await p2).text, 'B')
})

test('errors are LocalModelError instances with stable code', async () => {
  const {local} = setup(() => Promise.reject(new Error('down')))
  const err = await local.generateLocal({prompt: 'hi'}).catch((e) => e)
  assert.ok(err instanceof LocalModelError)
  assert.equal(err.name, 'LocalModelError')
  assert.equal(err.code, 'local-unavailable')
})

test('default fetch client enforces maxResponseBytes while streaming', async () => {
  const originalFetch = global.fetch
  const encoder = new TextEncoder()
  const endpoint = 'http://127.0.0.1:11434/api/generate'
  try {
    global.fetch = () => Promise.resolve({
      status: 200,
      url: endpoint,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('x'.repeat(50)))
          controller.close()
        }
      }),
    })
    const {local} = setup(undefined, {maxResponseBytes: 30})
    assert.equal(await code(local.generateLocal({prompt: 'hi'})), 'response-too-large')

    global.fetch = () => Promise.resolve({
      status: 200,
      url: endpoint,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('ok'))
          controller.close()
        }
      }),
    })
    const {local: small} = setup(undefined, {maxResponseBytes: 10})
    assert.equal((await small.generateLocal({prompt: 'hi'})).text, 'ok')
  } finally {
    global.fetch = originalFetch
  }
})

test('default fetch client decodes Ollama response and error envelopes', async () => {
  const originalFetch = global.fetch
  const encoder = new TextEncoder()
  const endpoint = 'http://127.0.0.1:11434/api/generate'
  const streamOf = (body) => new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(body))
      controller.close()
    }
  })
  try {
    global.fetch = () => Promise.resolve({
      status: 200,
      url: endpoint,
      body: streamOf(JSON.stringify({response: 'hello', done: true})),
    })
    const {local: ok} = setup(undefined)
    assert.equal((await ok.generateLocal({prompt: 'hi'})).text, 'hello')

    global.fetch = () => Promise.resolve({
      status: 200,
      url: endpoint,
      body: streamOf(JSON.stringify({error: 'model not loaded'})),
    })
    const {local: err} = setup(undefined)
    assert.equal(await code(err.generateLocal({prompt: 'hi'})), 'local-unavailable')

    global.fetch = () => Promise.resolve({
      status: 200,
      url: endpoint,
      body: streamOf('plain text'),
    })
    const {local: plain} = setup(undefined)
    assert.equal((await plain.generateLocal({prompt: 'hi'})).text, 'plain text')
  } finally {
    global.fetch = originalFetch
  }
})

test('reused AbortSignal does not accumulate queued abort listeners', async () => {
  const {local} = setup(() => Promise.resolve('ok'))
  const ac = new AbortController()
  const signal = ac.signal
  const activeListeners = new Set()
  const add = signal.addEventListener.bind(signal)
  const remove = signal.removeEventListener.bind(signal)
  signal.addEventListener = (type, listener, options) => {
    if (type === 'abort') activeListeners.add(listener)
    return add(type, listener, options)
  }
  signal.removeEventListener = (type, listener, options) => {
    if (type === 'abort') activeListeners.delete(listener)
    return remove(type, listener, options)
  }
  const promises = []
  for (let i = 0; i < 5; i++) {
    promises.push(local.generateLocal({prompt: String(i)}, signal))
  }
  await Promise.all(promises)
  assert.equal(activeListeners.size, 0)
})
