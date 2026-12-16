import test from 'node:test'
import assert from 'node:assert/strict'
import {readBoards, retiresUnseenJobs, successfulJobs} from './index.ts'

const clock = () => new Date('2026-01-02T03:04:05.000Z')
const job = (id, extra = {}) => ({
  id, company: 'Example', title: 'Developer', url: `https://jobs.example.test/${id}`,
  description: 'Build things.', ...extra,
})
const boards = [
  {provider: 'greenhouse', board: 'gh-example', company: 'Example'},
  {provider: 'lever', board: 'lever-example', company: 'Example'},
  {provider: 'ashby', board: 'ashby-example', company: 'Example'},
]
const readers = (impl) => ({greenhouse: impl.g, lever: impl.l, ashby: impl.a})

test('C1 maps three provider results into typed outcomes with board identity and jobs', async () => {
  const out = await readBoards({
    boards, clock,
    readers: readers({
      g: async () => [job('gh:1')],
      l: async () => ({jobs: [job('lever:1')]}),
      a: async () => [job('ashby:1'), job('ashby:2')],
    }),
  })
  assert.deepEqual(out.results.map(r => [r.provider, r.board, r.status, r.jobs.length]), [
    ['greenhouse', 'gh-example', 'ok', 1],
    ['lever', 'lever-example', 'ok', 1],
    ['ashby', 'ashby-example', 'ok', 2],
  ])
  assert.equal(out.results[0].jobs[0].id, 'gh:1')
  assert.equal(out['partial-coverage'], false)
  assert.deepEqual(out.jobs.map(j => j.id), ['gh:1', 'lever:1', 'ashby:1', 'ashby:2'])
  assert.equal(out.jobs[0]['source-provider'], 'greenhouse')
  assert.equal(out.jobs[0]['source-board'], 'gh-example')
  assert.equal(out['scanned-at'], '2026-01-02T03:04:05.000Z')
})

test('C1 successful empty board maps to ok-empty with zero jobs', async () => {
  const out = await readBoards({
    boards: [boards[0]], clock,
    readers: readers({g: async () => [], l: async () => [], a: async () => []}),
  })
  assert.equal(out.results[0].status, 'ok-empty')
  assert.deepEqual(out.results[0].jobs, [])
  assert.equal(out['partial-coverage'], false)
  assert.equal(retiresUnseenJobs(out.results[0]), true)
})

test('C2 a timeout stays distinct from an empty successful board and never retires unseen jobs', async () => {
  const timeout = new Error('The operation timed out')
  timeout.name = 'TimeoutError'
  const out = await readBoards({
    boards, clock,
    readers: readers({
      g: async () => { throw timeout },
      l: async () => [],
      a: async () => [job('ashby:1')],
    }),
  })
  const [timedOut, empty, ok] = out.results
  assert.equal(timedOut.status, 'timeout')
  assert.notEqual(timedOut.status, empty.status)
  assert.deepEqual(timedOut.jobs, [])
  assert.equal(timedOut.error.code, 'timeout')
  assert.equal(retiresUnseenJobs(timedOut), false)
  assert.equal(retiresUnseenJobs(empty), true)
  assert.equal(retiresUnseenJobs(ok), true)
  assert.equal(out['partial-coverage'], true)
  // The failed scan contributes no jobs and does not hide the other boards.
  assert.deepEqual(out.jobs.map(j => j.id), ['ashby:1'])
})

test('C2 a hung reader with a bounded wait becomes a timeout, not an empty board', async () => {
  const out = await readBoards({
    boards: [boards[0]], clock, timeoutMs: 20,
    readers: readers({g: () => new Promise(() => {}), l: async () => [], a: async () => []}),
  })
  assert.equal(out.results[0].status, 'timeout')
  assert.equal(retiresUnseenJobs(out.results[0]), false)
})

test('C3 per-board error isolation: one failure does not hide or corrupt other boards', async () => {
  const out = await readBoards({
    boards, clock,
    readers: readers({
      g: async () => [job('gh:1')],
      l: async () => { const e = new Error('board-unavailable'); e.code = 'board-unavailable'; throw e },
      a: async () => ({jobs: {nope: true}}),
    }),
  })
  assert.deepEqual(out.results.map(r => r.status), ['ok', 'error', 'error'])
  assert.equal(out.results[1].error.code, 'board-unavailable')
  assert.equal(out.results[2].error.code, 'invalid-result')
  assert.equal(retiresUnseenJobs(out.results[1]), false)
  assert.equal(retiresUnseenJobs(out.results[2]), false)
  assert.deepEqual(out.jobs.map(j => j.id), ['gh:1'])
  assert.equal(out['partial-coverage'], true)
})

test('C3 replay of the same provider results is deterministic regardless of completion order', async () => {
  const delay = (ms) => new Promise(r => setTimeout(r, ms))
  const make = (d) => readBoards({
    boards, clock,
    readers: readers({
      g: async () => { await delay(d.g); return [job('gh:1')] },
      l: async () => { await delay(d.l); return [] },
      a: async () => { await delay(d.a); return [job('ashby:1')] },
    }),
  })
  const first = await make({g: 30, l: 10, a: 0})
  const second = await make({g: 0, l: 10, a: 30})
  assert.deepEqual(second, first)
})

test('untrusted rows are validated at the boundary; malformed rows are dropped, not trusted', async () => {
  const out = await readBoards({
    boards: [boards[0]], clock,
    readers: readers({
      g: async () => [
        job('good:1'),
        job('bad:url', {url: 'javascript:alert(1)'}),
        job('bad:empty', {title: '  '}),
        {id: 'bad:shape'},
        job('good:1'), // duplicate within the board: first wins
        'not-a-job',
      ],
      l: async () => [], a: async () => [],
    }),
  })
  assert.deepEqual(out.jobs.map(j => j.id), ['good:1'])
  assert.equal(out.results[0].status, 'ok')
  assert.equal(out.results[0]['dropped-rows'], 5)
})

test('only clean successful scans retire unseen jobs; all-invalid rows are an error', async () => {
  const cases = [
    {
      name: 'all rows invalid',
      rows: [{id: 'a', company: 'A', title: 'T', url: 'http://x', description: 'D'}],
      status: 'error',
      code: 'all-rows-invalid',
      retires: false,
      partial: true,
      dropped: 0,
      jobs: [],
    },
    {
      name: 'some rows dropped',
      rows: [job('good:1'), job('bad:url', {url: 'http://x'})],
      status: 'ok',
      retires: false,
      partial: true,
      dropped: 1,
      jobs: ['good:1'],
    },
    {
      name: 'genuinely empty',
      rows: [],
      status: 'ok-empty',
      retires: true,
      partial: false,
      dropped: 0,
      jobs: [],
    },
  ]
  for (const testCase of cases) {
    const out = await readBoards({
      boards: [boards[0]], clock,
      readers: readers({g: async () => testCase.rows, l: async () => [], a: async () => []}),
    })
    const outcome = out.results[0]
    assert.equal(outcome.status, testCase.status, testCase.name)
    if (testCase.code) assert.equal(outcome.error.code, testCase.code, testCase.name)
    assert.equal(outcome['dropped-rows'], testCase.dropped, testCase.name)
    assert.equal(retiresUnseenJobs(outcome), testCase.retires, testCase.name)
    assert.equal(out['partial-coverage'], testCase.partial, testCase.name)
    assert.deepEqual(out.jobs.map(j => j.id), testCase.jobs, testCase.name)
  }
})

test('url alias fallback skips invalid candidates and uses the first valid url', async () => {
  const out = await readBoards({
    boards: [boards[0]], clock,
    readers: readers({
      g: async () => [{
        id: 'url-alias:1',
        company: 'Example',
        title: 'Developer',
        url: '   ',
        hostedUrl: 'https://hosted.example.test/1',
        description: 'Build things.',
      }],
      l: async () => [],
      a: async () => [],
    }),
  })
  assert.equal(out.results[0].status, 'ok')
  assert.deepEqual(out.jobs.map(j => j.id), ['url-alias:1'])
  assert.equal(out.jobs[0].url, 'https://hosted.example.test/1')
})

test('a reader that returns jobs synchronously is mapped like an async reader', async () => {
  const out = await readBoards({
    boards: [boards[0]], clock,
    readers: readers({g: () => [job('sync:1')], l: async () => [], a: async () => []}),
  })
  assert.equal(out.results[0].status, 'ok')
  assert.deepEqual(out.jobs.map(j => j.id), ['sync:1'])
})

test('a record-shaped rejection keeps its code and message', async () => {
  const out = await readBoards({
    boards: [boards[0]], clock,
    readers: readers({
      g: async () => { throw {code: 'board-unavailable', message: '  service   down  '} },
      l: async () => [],
      a: async () => [],
    }),
  })
  assert.equal(out.results[0].status, 'error')
  assert.equal(out.results[0].error.code, 'board-unavailable')
  assert.equal(out.results[0].error.message, 'service down')
})

test('missing reader and unsupported provider are per-board errors, not throws', async () => {
  const out = await readBoards({
    boards: [...boards, {provider: 'indeed', board: 'x', company: 'X'}], clock,
    readers: {greenhouse: async () => []}, // lever and ashby readers absent
  })
  assert.deepEqual(out.results.map(r => r.status), ['ok-empty', 'error', 'error', 'error'])
  assert.equal(out.results[1].error.code, 'missing-reader')
  assert.equal(out.results[3].error.code, 'unsupported-provider')
  assert.equal(out['partial-coverage'], true)
})

test('invalid top-level arguments throw a coded error; an empty board list is empty success', async () => {
  await assert.rejects(readBoards({boards: 'nope', readers: {}}), /invalid-boards/)
  await assert.rejects(readBoards({boards: [], readers: null}), /invalid-readers/)
  const out = await readBoards({boards: [], readers: {}, clock})
  assert.deepEqual(out.results, [])
  assert.deepEqual(out.jobs, [])
  assert.equal(out['partial-coverage'], false)
})

test('successfulJobs returns jobs only for successful outcomes', async () => {
  const out = await readBoards({
    boards, clock,
    readers: readers({
      g: async () => [job('gh:1')],
      l: async () => { throw new Error('boom') },
      a: async () => [],
    }),
  })
  assert.deepEqual(successfulJobs(out.results[1]), [])
  assert.deepEqual(successfulJobs(out.results[0]).map(j => j.id), ['gh:1'])
})

test('invalid clock that is not a function throws invalid-clock', async () => {
  await assert.rejects(
    readBoards({boards: [boards[0]], readers: readers({g: async () => [], l: async () => [], a: async () => []}), clock: 'not-a-function'}),
    /invalid-clock/,
  )
})

test('ordinary error whose message mentions timeout is reported as error, not timeout', async () => {
  const err = new Error('timeout not configured')
  const out = await readBoards({
    boards: [boards[0]], clock,
    readers: readers({g: async () => { throw err }, l: async () => [], a: async () => []}),
  })
  assert.equal(out.results[0].status, 'error')
  assert.equal(out.results[0].error.code, 'board-error')
  assert.equal(retiresUnseenJobs(out.results[0]), false)
})

test('unsupported provider preserves the caller-supplied provider string in the error outcome', async () => {
  const out = await readBoards({
    boards: [{provider: 'indeed', board: 'x', company: 'X'}], clock,
    readers: {},
  })
  assert.equal(out.results[0].status, 'error')
  assert.equal(out.results[0].error.code, 'unsupported-provider')
  assert.equal(out.results[0].provider, 'indeed')
})
