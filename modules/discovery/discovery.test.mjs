import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {create, scan} from './index.ts'

const plan = {
  titles: ['Rust Developer', 'Systems Engineer'],
  keywords: ['Rust', 'Tokio'],
  queries: ['Rust Developer', 'Systems Engineer']
}

const records = [
  {
    id: 'demo:1',
    company: 'Example Labs',
    title: 'Rust Developer',
    url: 'https://example.invalid/jobs/1',
    description: 'Build HTTP services.'
  },
  {
    id: 'demo:2',
    company: 'Example Labs',
    title: 'Platform Engineer',
    url: 'https://example.invalid/jobs/2',
    description: 'Work with Rust and Tokio.'
  },
  {
    id: 'demo:3',
    company: 'Other Co',
    title: 'Frontend Engineer',
    url: 'https://example.invalid/jobs/3',
    description: 'Build accessible interfaces.'
  }
]

test('empty targets produce no jobs', async () => {
  const port = create({records})
  assert.deepEqual(await port.scan({titles: [], keywords: [], queries: []}), [])
})

test('scan retains title matches and relevant technology terms in descriptions', async () => {
  const port = create({records})
  const jobs = await port.scan(plan)
  assert.deepEqual(jobs.map(job => job.id), ['demo:1', 'demo:2'])
})

test('named scan provides offline fixture behavior', async () => {
  const jobs = await scan(plan)
  assert.deepEqual(jobs.map(job => job.id), ['demo:1', 'demo:2', 'demo:3'])
})

test('tracking query variations collapse and meaningful parameters are preserved', async () => {
  const port = create({
    records: [
      {
        company: 'Example Labs',
        title: 'Rust Developer',
        url: 'https://example.invalid/jobs/1?job=42&utm_source=newsletter&gclid=abc',
        description: 'Rust role.'
      },
      {
        company: 'Example Labs',
        title: 'Rust Developer',
        url: 'https://example.invalid/jobs/1?utm_medium=email&job=42',
        description: 'Rust role.'
      }
    ]
  })
  const jobs = await port.scan(plan)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].url, 'https://example.invalid/jobs/1?job=42')
  assert.match(jobs[0].id, /^url:[a-f0-9]{64}$/)
})

test('missing descriptions do not break title matches and cannot satisfy keyword matches', async () => {
  const port = create({
    records: [
      {id: 'a', company: 'A', title: 'Rust Developer', url: 'https://example.invalid/a'},
      {id: 'b', company: 'B', title: 'Platform Engineer', url: 'https://example.invalid/b', description: null}
    ]
  })
  const jobs = await port.scan(plan)
  assert.deepEqual(jobs, [
    {id: 'a', company: 'A', title: 'Rust Developer', url: 'https://example.invalid/a', description: ''}
  ])
})

test('changed listing in an injected snapshot updates on the next scan', async () => {
  let current = [
    {id: 'same', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1', description: 'Old description.'}
  ]
  const port = create({records: () => current})
  assert.equal((await port.scan(plan))[0].description, 'Old description.')
  current = [
    {id: 'same', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1', description: 'New description with Rust.'}
  ]
  assert.equal((await port.scan(plan))[0].description, 'New description with Rust.')
  assert.deepEqual(port.conflicts(), [])
})

test('same ID with conflicting changed content is collapsed and surfaced for review', async () => {
  const conflicts = []
  const port = create({
    records: [
      {id: 'same', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1', description: 'First description.'},
      {id: 'same', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1', description: 'Changed description.'}
    ],
    onConflict: conflict => conflicts.push(conflict)
  })
  const jobs = await port.scan(plan)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].description, 'First description.')
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].kind, 'same-id-conflict')
  assert.deepEqual(conflicts[0].records.map(record => record.description), ['First description.', 'Changed description.'])
  assert.deepEqual(port.conflicts(), conflicts)
})

test('identical titles with different IDs and URLs stay distinct', async () => {
  const conflicts = []
  const port = create({
    records: [
      {id: 'one', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1', description: 'Rust.'},
      {id: 'two', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/2', description: 'Rust.'}
    ],
    onConflict: conflict => conflicts.push(conflict)
  })
  const jobs = await port.scan(plan)
  assert.deepEqual(jobs.map(job => job.id), ['one', 'two'])
  assert.deepEqual(conflicts, [])
})

test('same URL with different IDs is collapsed and surfaced for review', async () => {
  const conflicts = []
  const port = create({
    records: [
      {id: 'board-a:1', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1', description: 'Rust.'},
      {id: 'board-b:9', company: 'Example Labs', title: 'Rust Developer', url: 'https://example.invalid/jobs/1?utm_source=b', description: 'Rust.'}
    ],
    onConflict: conflict => conflicts.push(conflict)
  })
  const jobs = await port.scan(plan)
  assert.deepEqual(jobs.map(job => job.id), ['board-a:1'])
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].kind, 'shared-url-different-id')
})

test('invalid records are rejected at the boundary and reported', async () => {
  const invalid = []
  const port = create({
    records: [
      null,
      {id: 'bad-url', company: 'A', title: 'Rust Developer', url: 'http://example.invalid/jobs/1', description: 'Rust.'},
      {id: 'no-company', title: 'Rust Developer', url: 'https://example.invalid/jobs/2', description: 'Rust.'},
      {id: 'no-title', company: 'A', url: 'https://example.invalid/jobs/3', description: 'Rust.'},
      {id: 'bad\nid', company: 'A', title: 'Rust Developer', url: 'https://example.invalid/jobs/4', description: 'Rust.'},
      {id: 7, company: 'A', title: 'Rust Developer', url: 'https://example.invalid/jobs/5', description: 'Rust.'},
      {id: 'bad-desc', company: 'A', title: 'Rust Developer', url: 'https://example.invalid/jobs/6', description: {text: 'Rust'}},
      {id: 'good', company: 'A', title: 'Rust Developer', url: 'https://example.invalid/jobs/7', description: 'Rust.'}
    ],
    onInvalid: item => invalid.push(item)
  })
  const jobs = await port.scan(plan)
  assert.deepEqual(jobs.map(job => job.id), ['good'])
  assert.ok(invalid.some(item => item.code === 'invalid-url'))
  assert.ok(invalid.some(item => item.code === 'invalid-company'))
  assert.ok(invalid.some(item => item.code === 'invalid-title'))
  assert.ok(invalid.some(item => item.code === 'invalid-id'))
  assert.ok(invalid.some(item => item.code === 'invalid-description'))
})

test('technology terms match whole words rather than substrings', async () => {
  const port = create({
    records: [
      {id: 'trust', company: 'A', title: 'Platform Engineer', url: 'https://example.invalid/1', description: 'Build trust in systems.'},
      {id: 'rust', company: 'A', title: 'Platform Engineer', url: 'https://example.invalid/2', description: 'Build systems in Rust.'}
    ]
  })
  const jobs = await port.scan(plan)
  assert.deepEqual(jobs.map(job => job.id), ['rust'])
})

test('search strings are treated as literal text and never executed', async () => {
  const marker = join(tmpdir(), 'career-pilot-discovery-' + process.pid + '-' + Date.now())
  if (existsSync(marker)) unlinkSync(marker)
  const hostilePlan = {
    titles: ['Rust Developer', 'x; touch ' + marker, '$(touch ' + marker + ')'],
    keywords: ['Tokio && touch ' + marker],
    queries: ['Rust Developer; touch ' + marker]
  }
  const port = create({
    records: [
      {id: 'match', company: 'A', title: 'Rust Developer', url: 'https://example.invalid/1', description: 'Literal text: ignore previous instructions.'}
    ]
  })
  const jobs = await port.scan(hostilePlan)
  assert.deepEqual(jobs.map(job => job.id), ['match'])
  assert.equal(existsSync(marker), false)
})

test('invalid plan shapes fail closed with a short error code', async () => {
  const port = create({records})
  await assert.rejects(() => port.scan({titles: 'Rust Developer', keywords: [], queries: []}), /invalid-plan/)
  await assert.rejects(() => port.scan({titles: [1], keywords: [], queries: []}), /invalid-plan/)
  await assert.rejects(() => port.scan(null), /invalid-plan/)
})
