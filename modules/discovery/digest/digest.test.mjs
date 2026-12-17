import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildDigest, create, openingKey} from './index.ts'

const freshRoot = () => mkdtempSync(join(tmpdir(), 'pilot-digest-'))

function memoryStore() {
  let saved
  return {
    read: () => saved,
    write: (state) => { saved = structuredClone(state) },
    get saved() { return saved }
  }
}

const leadA1 = {
  source: 'exa',
  'source-url': 'https://mirror.example/jobs/1?utm_source=x#frag',
  'employer-url': 'https://jobs.example.com/luna/1',
  excerpt: 'PERSONAL-SENTINEL-ALPHA hiring Rust dev contact secret@example.invalid',
  role: 'Rust Developer PERSONAL-SENTINEL-ROLE',
  company: 'Luna PERSONAL-SENTINEL-COMPANY',
  'observed-at': '2026-01-02T00:00:00.000Z'
}
const leadA2 = {
  source: 'social',
  'source-url': 'https://news.example/story?utm_medium=y',
  'employer-url': 'https://jobs.example.com/luna/1?utm_campaign=z',
  excerpt: 'Another mention of the same opening',
  role: 'Rust Developer PERSONAL-SENTINEL-ROLE',
  'observed-at': '2026-01-01T00:00:00.000Z'
}
// Exact duplicate of A1 after URL canonicalization (tracking params differ only)
const leadA1Dup = {...leadA1, 'source-url': 'https://mirror.example/jobs/1'}
const leadB = {
  source: 'exa',
  'source-url': 'https://mirror.example/jobs/2',
  'employer-url': 'https://jobs.example.com/luna/2',
  excerpt: 'A different, newer requisition at the same employer',
  role: 'Systems Engineer',
  'observed-at': '2026-01-03T00:00:00.000Z'
}

test('C1: buildDigest groups by opening identity, deduplicates, deterministic replay', () => {
  const digest = buildDigest([leadA1, leadA2, leadA1Dup, leadB])
  assert.equal(digest.version, 1)
  assert.equal(digest.entries.length, 2)
  const [first, second] = digest.entries
  // Sorted by key: .../luna/1 before .../luna/2
  assert.match(first.key, /luna\/1/)
  assert.equal(first['lead-count'], 2) // A1 + A2, duplicate collapsed
  assert.deepEqual(first.sources, ['exa', 'social'])
  assert.deepEqual(first['source-urls'], [
    'https://mirror.example/jobs/1',
    'https://news.example/story'
  ])
  assert.equal(first['first-observed-at'], '2026-01-01T00:00:00.000Z')
  assert.equal(first['last-observed-at'], '2026-01-02T00:00:00.000Z')
  assert.match(second.key, /luna\/2/)
  assert.equal(second['lead-count'], 1)
  assert.equal(digest.counts['input-leads'], 4)
  assert.equal(digest.counts['valid-leads'], 4)
  assert.equal(digest.counts['invalid-leads'], 0)
  assert.equal(digest.counts['duplicate-leads'], 1)
  assert.equal(digest.counts.groups, 2)
  assert.equal(digest.counts['visible-groups'], 2)
  assert.equal(digest.counts['visible-leads'], 3)
  assert.equal(digest.counts['dismissed-groups'], 0)
  assert.deepEqual(digest.counts['by-source'], {exa: 2, social: 1})
  // Replay: shuffled input yields identical digest
  const replay = buildDigest([leadB, leadA1Dup, leadA2, leadA1])
  assert.deepEqual(replay, digest)
})

test('C1 opposite: different openings at same employer stay separate; explicit ids group', () => {
  const withIds = [
    {...leadA1, 'opening-id': 'lever:luna:1', 'employer-url': undefined},
    {...leadA2, 'opening-id': 'lever:luna:1', 'employer-url': undefined, 'source-url': 'https://other.example/x'},
    {...leadA1, 'opening-id': 'lever:luna:2', 'employer-url': undefined, 'source-url': 'https://other.example/y'}
  ]
  const digest = buildDigest(withIds)
  assert.equal(digest.entries.length, 2)
  assert.deepEqual(digest.entries.map(e => e.key).sort(), ['opening:lever:luna:1', 'opening:lever:luna:2'])
})

test('C4: no personal text (excerpt, role, company) leaks into digest output', () => {
  const digest = buildDigest([leadA1, leadA2])
  const serialized = JSON.stringify(digest)
  for (const sentinel of ['PERSONAL-SENTINEL-ALPHA', 'PERSONAL-SENTINEL-ROLE', 'PERSONAL-SENTINEL-COMPANY', 'secret@example.invalid', 'hiring Rust dev']) {
    assert.equal(serialized.includes(sentinel), false, `leaked: ${sentinel}`)
  }
})

test('openingKey: role distinguishes board-url leads, explicit id wins, invalid lead throws', () => {
  const base = {'source-url': 'https://mirror.example/jobs/1', 'employer-url': 'https://jobs.example.com/luna', source: 'exa', excerpt: 'x'}
  assert.notEqual(openingKey({...base, role: 'Rust'}), openingKey({...base, role: 'Go'}))
  assert.equal(openingKey({...base, role: 'Rust'}), openingKey({...base, role: ' rust '}))
  assert.equal(openingKey({...base, 'opening-id': 'lever:luna:9'}), 'opening:lever:luna:9')
  assert.throws(() => openingKey({source: 'exa'}), /invalid-lead/)
  assert.throws(() => openingKey(null), /invalid-lead/)
})

test('invalid leads are counted and skipped; non-array input throws', () => {
  const digest = buildDigest([
    leadB,
    null,
    'junk',
    {source: 'exa'},
    {'source-url': 'http://insecure.example/x', source: 'exa', excerpt: 'no https'},
    {'source-url': 'https://ok.example/x', source: 'exa', excerpt: 'ok', 'observed-at': 'not-a-date'}
  ])
  assert.equal(digest.counts['input-leads'], 6)
  assert.equal(digest.counts['invalid-leads'], 4)
  assert.equal(digest.counts['valid-leads'], 2)
  assert.equal(digest.entries.length, 2)
  const dated = digest.entries.find(e => e['source-urls'].includes('https://ok.example/x'))
  assert.equal(dated['first-observed-at'], null)
  assert.throws(() => buildDigest('nope'), /invalid-leads/)
  assert.throws(() => buildDigest(), /invalid-leads/)
})

test('pure buildDigest honours a dismissed set and reports separate counters', () => {
  const keyA = openingKey(leadA1)
  const digest = buildDigest([leadA1, leadA2, leadB], {dismissed: new Set([keyA])})
  assert.equal(digest.entries.length, 1)
  assert.match(digest.entries[0].key, /luna\/2/)
  assert.equal(digest.counts.groups, 2)
  assert.equal(digest.counts['dismissed-groups'], 1)
  assert.equal(digest.counts['dismissed-leads'], 2)
  assert.deepEqual(digest.counts['by-source'], {exa: 1})
  assert.throws(() => buildDigest([], {dismissed: [42]}), /invalid-dismissed/)
  assert.throws(() => buildDigest([], {dismissed: 'key'}), /invalid-dismissed/)
  assert.throws(() => buildDigest([], {dismissed: null}), error => error.code === 'invalid-dismissed')
})

test('C2+C3: dismissals survive restart via injected store and hide only the dismissed opening', async () => {
  const store = memoryStore()
  const port1 = create({store})
  const before = await port1.buildDigest([leadA1, leadA2, leadB])
  assert.equal(before.entries.length, 2)

  await port1.dismiss(openingKey(leadA1))
  await port1.dismiss(openingKey(leadA1)) // idempotent replay
  assert.deepEqual(await port1.dismissed(), [openingKey(leadA1)])
  assert.deepEqual(store.saved, {version: 1, dismissed: [openingKey(leadA1)]})

  // "Restart": a brand new port over the same backing store.
  const port2 = create({store})
  const after = await port2.buildDigest([leadA1, leadA2, leadB])
  assert.equal(after.entries.length, 1)
  // C3: the new requisition at the same employer (luna/2) is NOT hidden.
  assert.match(after.entries[0].key, /luna\/2/)
  assert.equal(after.counts['dismissed-groups'], 1)
  assert.equal(after.counts['dismissed-leads'], 2)
})

test('C3 opposite: dismissing by lead hides its whole group, not a new requisition id', async () => {
  const store = memoryStore()
  const port = create({store})
  await port.dismiss({...leadA1, 'opening-id': 'req-100', 'employer-url': undefined})
  const fresh = create({store})
  const digest = await fresh.buildDigest([
    {...leadA1, 'opening-id': 'req-100', 'employer-url': undefined},
    {...leadA1, 'opening-id': 'req-101', 'employer-url': undefined, 'source-url': 'https://mirror.example/new'}
  ])
  assert.deepEqual(digest.entries.map(e => e.key), ['opening:req-101'])
})

test('C2 file store: dismissals persist under root with private modes, restart hides group', async () => {
  const root = freshRoot()
  const port1 = create({root})
  await port1.dismiss(leadB) // dismiss by lead object
  const port2 = create({root})
  const digest = await port2.buildDigest([leadA1, leadB])
  assert.equal(digest.entries.length, 1)
  assert.match(digest.entries[0].key, /luna\/1/)
  assert.deepEqual(await port2.dismissed(), [openingKey(leadB)])
  // Private state file: owner-only
  assert.equal(statSync(join(root, 'digest.json')).mode & 0o777, 0o600)
})

test('corrupt injected store fails closed instead of showing dismissed leads', async () => {
  const bad = {read: () => ({version: 99, dismissed: 'nope'}), write: () => {}}
  const port = create({store: bad})
  await assert.rejects(() => port.buildDigest([leadA1]), /invalid-digest-state/)
  await assert.rejects(() => port.dismiss(openingKey(leadA1)), /invalid-digest-state/)
  await assert.rejects(() => port.dismissed(), /invalid-digest-state/)
  const badLead = create({store: memoryStore()})
  await assert.rejects(() => badLead.dismiss({source: 'exa'}), /invalid-lead/)
  await assert.rejects(() => badLead.dismiss(''), /invalid-dismissal-key/)
  assert.throws(() => create({}), /invalid-options/)
  assert.throws(() => create({store: {read: () => {}}}), /invalid-options/)
  assert.throws(() => create({root: 42}), /invalid-options/)
})

test('duplicate leads with different observed times merge deterministically', () => {
  const early = {...leadA1, 'observed-at': '2025-12-01T00:00:00.000Z'}
  const a = buildDigest([leadA1, early])
  const b = buildDigest([early, leadA1])
  assert.deepEqual(b, a)
  assert.equal(a.entries[0]['first-observed-at'], '2025-12-01T00:00:00.000Z')
  assert.equal(a.entries[0]['lead-count'], 1)
  assert.equal(a.counts['duplicate-leads'], 1)
})

test('long canonical URLs still dismiss, persist and hide across all dismissal paths', async () => {
  const longLead = {
    source: 'exa',
    'source-url': 'https://mirror.example/x',
    'employer-url': 'https://jobs.example/' + 'a'.repeat(2020),
    role: 'Dev'
  }
  const key = openingKey(longLead)
  assert.ok(key.length > 2048)
  const root = freshRoot()
  const port = create({root})
  assert.deepEqual(await port.dismiss(longLead), [key])
  assert.deepEqual(await port.dismissed(), [key])
  const restarted = create({root})
  const digest = await restarted.buildDigest([longLead])
  assert.equal(digest.entries.length, 0)
  assert.equal(digest.counts['dismissed-groups'], 1)
  const pure = buildDigest([longLead], {dismissed: [key]})
  assert.equal(pure.entries.length, 0)
  assert.equal(pure.counts['dismissed-leads'], 1)
  const otherRoot = freshRoot()
  const other = create({root: otherRoot})
  assert.deepEqual(await other.dismiss(key), [key])
  assert.deepEqual(await create({root: otherRoot}).dismissed(), [key])
  await assert.rejects(() => other.dismiss('k'.repeat(2075)), /invalid-dismissal-key/)
})

test('concurrent dismissals serialize without losing updates across ports', async () => {
  const store = memoryStore()
  const port = create({store})
  await Promise.all([
    port.dismiss('opening:c'),
    port.dismiss('opening:a'),
    port.dismiss('opening:b')
  ])
  assert.deepEqual(await port.dismissed(), ['opening:a', 'opening:b', 'opening:c'])
  assert.deepEqual(await create({store}).dismissed(), ['opening:a', 'opening:b', 'opening:c'])

  const sharedStore = memoryStore()
  const storePort1 = create({store: sharedStore})
  const storePort2 = create({store: sharedStore})
  await Promise.all([
    storePort1.dismiss('opening:y'),
    storePort2.dismiss('opening:x'),
    storePort1.dismiss('opening:z')
  ])
  assert.deepEqual(await create({store: sharedStore}).dismissed(), ['opening:x', 'opening:y', 'opening:z'])

  const root = freshRoot()
  const rootPort1 = create({root})
  const rootPort2 = create({root})
  await Promise.all([
    rootPort1.dismiss('opening:y'),
    rootPort2.dismiss('opening:x'),
    rootPort1.dismiss('opening:z')
  ])
  assert.deepEqual(await create({root}).dismissed(), ['opening:x', 'opening:y', 'opening:z'])
})

test('private and IP-literal hosts are rejected as public HTTPS URLs', () => {
  const privateUrls = [
    'https://127.0.0.1/admin',
    'https://10.0.0.5/x',
    'https://192.168.1.10/job',
    'https://[::1]/x',
    'https://2130706433/x'
  ]
  const digest = buildDigest(privateUrls.map(url => ({source: 'exa', 'source-url': url})))
  assert.equal(digest.entries.length, 0)
  assert.equal(digest.counts['invalid-leads'], privateUrls.length)
  assert.equal(digest.counts['valid-leads'], 0)
  for (const url of privateUrls) {
    assert.throws(() => openingKey({'employer-url': url, role: 'Dev'}), /invalid-lead/)
  }
})

test('empty input yields an empty deterministic digest', async () => {
  const digest = buildDigest([])
  assert.deepEqual(digest.entries, [])
  assert.equal(digest.counts['input-leads'], 0)
  assert.deepEqual(digest.counts['by-source'], {})
  const port = create({store: memoryStore()})
  assert.deepEqual(await port.buildDigest([]), digest)
  assert.deepEqual(await port.dismissed(), [])
})
