import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {canonicalApplyUrl, hashPostingContent, readLever} from './index.ts'

const BOARD = 'example'
const POSTING = '11111111-2222-3333-4444-555555555555'
const CONTENT = 'Rust Developer at Example. Build things.'
const APPLY = `https://jobs.lever.co/${BOARD}/${POSTING}/apply`
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex')
const CONTENT_HASH = hash(CONTENT)

const expected = (overrides = {}) => ({
  provider: 'lever',
  'employer-board': BOARD,
  'posting-id': POSTING,
  'content-hash': CONTENT_HASH,
  ...overrides,
})

const goodPage = (overrides = {}) => ({
  url: APPLY,
  'posting-id': POSTING,
  content: CONTENT,
  fields: [
    {id: 'name', type: 'text', label: 'Full name', required: true},
    {id: 'email', type: 'email', label: 'Email', required: true},
    {id: 'resume', type: 'file', label: 'Resume'},
    {
      id: 'work-auth',
      type: 'select',
      label: 'Authorized to work?',
      required: true,
      options: [
        {id: 'yes', label: 'Yes'},
        {id: 'no', label: 'No'},
      ],
    },
  ],
  ...overrides,
})

const readerFor = page => async url => {
  assert.equal(url, APPLY)
  return structuredClone(page)
}

const codeOf = async promise => {
  try {
    await promise
  } catch (error) {
    return error.code
  }
  assert.fail('expected readLever to stop')
}

// C1 - matching posting binds and yields a snapshot
test('matching Lever page yields a bound snapshot', async () => {
  const snapshot = await readLever(expected(), readerFor(goodPage()))
  assert.deepEqual(snapshot, {
    provider: 'lever',
    'employer-board': BOARD,
    'posting-id': POSTING,
    'apply-url': APPLY,
    'content-hash': CONTENT_HASH,
    fields: [
      {id: 'name', type: 'text', label: 'Full name', required: true},
      {id: 'email', type: 'email', label: 'Email', required: true},
      {id: 'resume', type: 'file', label: 'Resume', required: false},
      {
        id: 'work-auth',
        type: 'select',
        label: 'Authorized to work?',
        required: true,
        options: [
          {id: 'yes', label: 'Yes'},
          {id: 'no', label: 'No'},
        ],
      },
    ],
  })
})

test('canonical apply url and content hash are the documented derivations', () => {
  assert.equal(canonicalApplyUrl(expected()), APPLY)
  assert.equal(hashPostingContent(CONTENT), CONTENT_HASH)
  // A precomputed page hash that agrees with content is accepted.
  return readLever(expected(), readerFor(goodPage({'content-hash': CONTENT_HASH}))).then(snapshot => {
    assert.equal(snapshot['content-hash'], CONTENT_HASH)
  })
})

test('changed page content stops even when posting id matches', async () => {
  const page = goodPage({content: 'Different posting body'})
  assert.equal(await codeOf(readLever(expected(), readerFor(page))), 'changed-posting')
})

// C2 - foreign destination stops, no snapshot
const foreignPages = [
  ['different host', goodPage({url: `https://evil.invalid/${BOARD}/${POSTING}/apply`})],
  ['http downgrade', goodPage({url: `http://jobs.lever.co/${BOARD}/${POSTING}/apply`})],
  ['different board slug', goodPage({url: `https://jobs.lever.co/other/${POSTING}/apply`})],
  ['different posting in path', goodPage({url: `https://jobs.lever.co/${BOARD}/99999999-8888-7777-6666-555555555555/apply`})],
  ['posting page, not apply route', goodPage({url: `https://jobs.lever.co/${BOARD}/${POSTING}`})],
  ['extra path segment', goodPage({url: `${APPLY}/extra`})],
  ['query string', goodPage({url: `${APPLY}?next=https://evil.invalid`})],
  ['fragment', goodPage({url: `${APPLY}#x`})],
  ['userinfo', goodPage({url: `https://jobs.lever.co@evil.invalid/${BOARD}/${POSTING}/apply`})],
  ['non-default port', goodPage({url: `https://jobs.lever.co:8443/${BOARD}/${POSTING}/apply`})],
  ['unparsable url', goodPage({url: 'not a url'})],
]

test('foreign destination stops with foreign-destination', async () => {
  for (const [name, page] of foreignPages) {
    assert.equal(await codeOf(readLever(expected(), readerFor(page))), 'foreign-destination', name)
  }
})

test('expected url that disagrees with the canonical posting stops as foreign', async () => {
  const foreign = expected({url: `https://jobs.lever.co/other/${POSTING}`})
  assert.equal(await codeOf(readLever(foreign, readerFor(goodPage()))), 'foreign-destination')
  const evil = expected({url: `https://evil.invalid/${BOARD}/${POSTING}`})
  assert.equal(await codeOf(readLever(evil, readerFor(goodPage()))), 'foreign-destination')
})

// C3 - changed posting stops
test('changed posting id in page stops as changed-posting', async () => {
  const page = goodPage({'posting-id': '99999999-8888-7777-6666-555555555555'})
  assert.equal(await codeOf(readLever(expected(), readerFor(page))), 'changed-posting')
})

test('changed content stops as changed-posting', async () => {
  const page = goodPage({content: CONTENT + ' Now hiring in another city.'})
  assert.equal(await codeOf(readLever(expected(), readerFor(page))), 'changed-posting')
})

test('page content-hash that disagrees with its own content stops as changed-posting', async () => {
  const page = goodPage({'content-hash': hash('some other posting')})
  assert.equal(await codeOf(readLever(expected(), readerFor(page))), 'changed-posting')
})

// Malformed inputs stop at the boundary, never yield a snapshot
const invalidCases = [
  ['wrong provider', () => readLever(expected({provider: 'greenhouse'}), readerFor(goodPage())), 'invalid-canonical-posting'],
  ['bad board slug', () => readLever(expected({'employer-board': '../evil'}), readerFor(goodPage())), 'invalid-canonical-posting'],
  ['bad posting id', () => readLever(expected({'posting-id': 'a/b'}), readerFor(goodPage())), 'invalid-canonical-posting'],
  ['bad content hash shape', () => readLever(expected({'content-hash': 'xyz'}), readerFor(goodPage())), 'invalid-canonical-posting'],
  ['missing content hash', () => readLever(
    {provider: 'lever', 'employer-board': BOARD, 'posting-id': POSTING},
    readerFor(goodPage()),
  ), 'invalid-canonical-posting'],
  ['page missing posting id', () => readLever(expected(), readerFor(goodPage({'posting-id': undefined}))), 'invalid-page'],
  ['page missing url', () => readLever(expected(), readerFor(goodPage({url: undefined}))), 'invalid-page'],
  ['page missing fields', () => readLever(expected(), readerFor(goodPage({fields: undefined}))), 'invalid-page'],
  [
    'duplicate field id',
    () => readLever(expected(), readerFor(goodPage({fields: [
      {id: 'name', type: 'text', label: 'Name'},
      {id: 'name', type: 'text', label: 'Again'},
    ]}))),
    'duplicate-field-id',
  ],
  [
    'unsupported required field type',
    () => readLever(expected(), readerFor(goodPage({fields: [
      {id: 'captcha', type: 'challenge', label: 'Verify', required: true},
    ]}))),
    'unsupported-field-type',
  ],
  [
    'duplicate option id despite different labels',
    () => readLever(expected(), readerFor(goodPage({fields: [
      {id: 'q', type: 'select', label: 'Q', options: [{id: 'a', label: 'One'}, {id: 'a', label: 'Two'}]},
    ]}))),
    'invalid-page',
  ],
  [
    'select without options',
    () => readLever(expected(), readerFor(goodPage({fields: [
      {id: 'q', type: 'select', label: 'Q'},
    ]}))),
    'invalid-page',
  ],
  [
    'reader throws',
    () => readLever(expected(), async () => { throw new Error('navigation failed') }),
    'page-unavailable',
  ],
]

test('malformed canonical posting or page stops with a stable code', async () => {
  for (const [name, run, code] of invalidCases) {
    assert.equal(await codeOf(run()), code, name)
  }
})

// C4 - deterministic replay, synthetic only
test('replay is deterministic and snapshots are immutable copies', async () => {
  const page = goodPage()
  const first = await readLever(expected(), readerFor(page))
  const second = await readLever(expected(), readerFor(page))
  assert.deepEqual(first, second)
  page.fields[0].label = 'Tampered after read'
  assert.equal(first.fields[0].label, 'Full name')
  assert.throws(() => { first.fields[0].label = 'Nope' }, TypeError)
})

test('reader is called once with the canonical apply url', async () => {
  const seen = []
  await readLever(expected(), async url => { seen.push(url); return goodPage() })
  assert.deepEqual(seen, [APPLY])
})
