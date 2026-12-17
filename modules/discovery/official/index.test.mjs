import test from 'node:test'
import assert from 'node:assert/strict'
import {confirmOpening, canonicalizeUrl, stableIdFor} from './index.ts'

const lead = {
  source: 'social', excerpt: 'Luna is hiring a Rust Developer',
  'source-url': 'https://x.com/luna/status/42', 'observed-at': '2026-01-02T00:00:00.000Z',
  'employer-url': 'https://boards.greenhouse.io/luna/jobs/456?utm_source=x',
  company: 'Luna',
}
const openListing = {
  company: 'Luna', title: 'Rust Developer',
  url: 'https://job-boards.greenhouse.io/luna/jobs/456?gh_src=abc#apply',
  description: 'Build Rust services.', status: 'open',
}
const transportOf = listing => async () => listing

test('C1 open official ATS match is confirmed with stable identity', async () => {
  const seen = []
  const result = await confirmOpening(lead, async url => { seen.push(url); return openListing })
  assert.equal(result.status, 'confirmed')
  assert.equal(result.code, 'confirmed')
  assert.equal(result.verified, true)
  assert.equal(result.open, true)
  // Transport is asked for the employer (official) URL, not the social post.
  assert.deepEqual(seen, ['https://boards.greenhouse.io/luna/jobs/456?utm_source=x'])
  assert.deepEqual(result.job, {
    id: 'greenhouse:luna:456', company: 'Luna', title: 'Rust Developer',
    url: 'https://job-boards.greenhouse.io/luna/jobs/456', description: 'Build Rust services.',
  })
  assert.equal(result['stable-id'], 'greenhouse:luna:456')
  assert.equal(result['posting-id'], '456')
  assert.deepEqual(result.provenance, {
    source: 'social', 'source-url': 'https://x.com/luna/status/42',
    'official-url': 'https://job-boards.greenhouse.io/luna/jobs/456', 'posting-id': '456',
  })
})

test('C1 company-page listing on the employer host is confirmed', async () => {
  const pageLead = {...lead, 'employer-url': 'https://careers.luna.example/jobs/789'}
  const listing = {company: 'Luna', title: 'Rust Developer', url: 'https://careers.luna.example/jobs/789?ref=hn', description: '', open: true}
  const result = await confirmOpening(pageLead, transportOf(listing))
  assert.equal(result.status, 'confirmed')
  assert.equal(result['posting-id'], '789')
  assert.equal(result.job.url, 'https://careers.luna.example/jobs/789?ref=hn')
})

test('C2 every closed signal is rejected with the stable closed-job code, never confirmed', async () => {
  const closedVariants = [
    {status: 'closed'}, {status: 'expired'}, {status: 'filled'}, {status: 'archived'},
    {status: 'no-longer-accepting'}, {open: false}, {closed: true},
  ]
  for (const change of closedVariants) {
    const {status, open, closed, ...rest} = openListing
    const result = await confirmOpening(lead, transportOf({...rest, ...change}))
    assert.equal(result.status, 'closed', JSON.stringify(change))
    assert.equal(result.code, 'closed-job', JSON.stringify(change))
    assert.equal(result.verified, true)
    assert.equal(result.open, false)
  }
})

test('C3 alternate URLs for one posting collapse to one stable identity', () => {
  const variants = [
    'https://boards.greenhouse.io/luna/jobs/456',
    'https://job-boards.greenhouse.io/luna/jobs/456?utm_campaign=launch&gh_src=abc',
    'https://job-boards.greenhouse.io/luna/jobs/456/?gclid=xyz#top',
    'https://JOB-BOARDS.GREENHOUSE.IO/luna/jobs/456?b=2&utm_medium=cpc&a=1',
  ]
  const ids = variants.map(url => stableIdFor(url))
  assert.deepEqual(ids, ['greenhouse:luna:456', 'greenhouse:luna:456', 'greenhouse:luna:456', 'greenhouse:luna:456'])
  assert.equal(canonicalizeUrl(variants[1]), 'https://job-boards.greenhouse.io/luna/jobs/456')
  assert.equal(canonicalizeUrl(variants[3]), 'https://job-boards.greenhouse.io/luna/jobs/456?a=1&b=2')
  assert.equal(stableIdFor('https://jobs.lever.co/luna/abc-123?lever-origin=x'), 'lever:luna:abc-123')
  assert.equal(stableIdFor('https://jobs.lever.co/luna/abc-123'), 'lever:luna:abc-123')
  assert.notEqual(stableIdFor('https://job-boards.greenhouse.io/luna/jobs/457'), 'greenhouse:luna:456')
})

test('C3 uncertain cases stay unconfirmed for the digest only, with stable codes', async () => {
  const cases = [
    ['employer-mismatch', lead, {...openListing, company: 'Sol'}],
    ['unofficial-source', {...lead, 'employer-url': undefined}, {...openListing, url: 'https://aggregator.example/jobs/456'}],
    ['posting-id-mismatch', {...lead, 'employer-url': 'https://job-boards.greenhouse.io/luna/jobs/999'}, openListing],
    ['unknown-status', lead, {...openListing, status: undefined, open: undefined}],
    ['invalid-listing', lead, {...openListing, title: ' '}],
    ['invalid-listing', lead, {...openListing, url: 'http://job-boards.greenhouse.io/luna/jobs/456'}],
    ['invalid-listing', lead, 'not-a-record'],
  ]
  for (const [code, input, listing] of cases) {
    const result = await confirmOpening(structuredClone(input), transportOf(listing))
    assert.equal(result.status, 'uncertain', code)
    assert.equal(result.code, code)
    assert.equal(result.verified, false)
    assert.equal(result.open, false)
    assert.equal(result['digest-only'], true)
    assert.equal(result.job, undefined)
  }
})

test('C3 a closed listing for a different employer is uncertain, not closed', async () => {
  const result = await confirmOpening(lead, transportOf({...openListing, company: 'Sol', status: 'closed'}))
  assert.equal(result.status, 'uncertain')
  assert.equal(result.code, 'employer-mismatch')
})

test('C3 invalid lead URL and transport failure never confirm', async () => {
  const bad = await confirmOpening({...lead, 'employer-url': 'http://boards.greenhouse.io/luna/jobs/456'}, transportOf(openListing))
  assert.equal(bad.status, 'uncertain')
  assert.equal(bad.code, 'invalid-official-url')
  const down = await confirmOpening(lead, async () => { throw new Error('down') })
  assert.equal(down.status, 'uncertain')
  assert.equal(down.code, 'listing-unavailable')
})

test('C1 stale listing is uncertain when a freshness bound is injected', async () => {
  const clock = () => new Date('2026-01-03T00:00:00.000Z')
  const fresh = await confirmOpening(lead, transportOf({...openListing, 'fetched-at': '2026-01-02T12:00:00.000Z'}), {clock, maxListingAgeMs: 86400000})
  assert.equal(fresh.status, 'confirmed')
  const stale = await confirmOpening(lead, transportOf({...openListing, 'fetched-at': '2026-01-01T00:00:00.000Z'}), {clock, maxListingAgeMs: 86400000})
  assert.equal(stale.status, 'uncertain')
  assert.equal(stale.code, 'stale-listing')
})

test('C4 deterministic replay: same inputs, same result, one transport call each', async () => {
  let calls = 0
  const transport = async () => { calls++; return structuredClone(openListing) }
  const first = await confirmOpening(structuredClone(lead), transport)
  const second = await confirmOpening(structuredClone(lead), transport)
  assert.deepEqual(second, first)
  assert.equal(calls, 2)
})
