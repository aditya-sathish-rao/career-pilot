import assert from 'node:assert/strict'
import {test} from 'node:test'
import {enrichSession} from './index.ts'

const nativeJob = {
  id: 'lever:luna:1', company: 'Luna Labs', title: 'Rust Developer',
  url: 'https://jobs.lever.co/luna/1', description: 'Build Rust services.',
  'source-provider': 'lever', 'source-board': 'luna',
}
const secondNative = {...nativeJob, id: 'lever:luna:2', url: 'https://jobs.lever.co/luna/2', title: 'Systems Engineer'}
const confirmedJob = {
  id: 'greenhouse:acme:42', company: 'Acme', title: 'Platform Engineer',
  url: 'https://job-boards.greenhouse.io/acme/jobs/42', description: 'Run platforms.',
}
const exaLead = {
  source: 'exa', 'source-url': 'https://search.example.com/results/42',
  excerpt: 'Acme hiring a Platform Engineer', 'observed-at': '2026-01-01T00:00:00.000Z',
  'employer-url': 'https://job-boards.greenhouse.io/acme/jobs/42?utm_source=x', company: 'Acme',
}
const founderLead = {
  source: 'github', 'source-url': 'https://github.com/example/announcements/issues/9',
  excerpt: 'We are growing the team soon', 'observed-at': '2026-01-02T00:00:00.000Z',
}
const mirrorLead = {
  source: 'social', 'source-url': 'https://social.example.com/posts/1',
  excerpt: 'Luna Labs Rust Developer role', 'observed-at': '2026-01-03T00:00:00.000Z', company: 'Luna Labs',
}

function nativeSession() {
  return {
    'mapping-status': 'ready', skills: [], 'successful-results': structuredClone([nativeJob, secondNative]),
    'partial-coverage': false, decisions: [], 'built-at': '2026-01-01T00:00:00.000Z',
  }
}
const confirmByUrl = async lead => {
  if (lead['source-url'] === exaLead['source-url'])
    return {verified: true, open: true, 'stable-id': 'greenhouse:acme:42', 'posting-id': '42', job: structuredClone(confirmedJob)}
  if (lead['source-url'] === mirrorLead['source-url'])
    return {verified: true, open: true, 'stable-id': 'lever:luna:1', 'posting-id': '1', job: structuredClone(nativeJob)}
  return {verified: false, open: false, 'digest-only': true, code: 'unknown-status', provenance: null}
}

test('C1 confirmed lead joins session preserving source provenance', async () => {
  const session = nativeSession()
  const out = await enrichSession(session, {
    enabled: true, collectLeads: async () => [structuredClone(exaLead)], confirmPosting: confirmByUrl,
  })
  assert.equal(out['successful-results'].length, 3)
  assert.deepEqual(out['successful-results'][2], {
    ...confirmedJob, 'source-provider': 'greenhouse', 'source-board': 'acme',
  })
  assert.deepEqual(out['provenance']['greenhouse:acme:42'], [{
    source: 'exa', 'source-id': 'greenhouse:acme:42',
    'source-url': 'https://search.example.com/results/42',
    'canonical-url': 'https://job-boards.greenhouse.io/acme/jobs/42', provider: 'greenhouse',
  }])
  assert.deepEqual(out['provenance']['lever:luna:1'], [{
    source: 'native', 'source-id': 'lever:luna:1', 'source-url': 'https://jobs.lever.co/luna/1',
    'canonical-url': 'https://jobs.lever.co/luna/1', provider: 'lever',
  }])
  assert.equal(out['discovery-coverage'].status, 'enriched')
  assert.equal(out['discovery-coverage'].counts.additions, 1)
  assert.equal(out['discovery-coverage']['partial-coverage'], false)
  // input untouched
  assert.deepEqual(session, nativeSession())
})

test('C2 disabled extensions make zero calls and match two native runs exactly', async () => {
  let calls = 0
  const options = {
    enabled: false,
    collectLeads: async () => { calls++; return [exaLead] },
    confirmPosting: async () => { calls++; return confirmByUrl(exaLead) },
  }
  const session = nativeSession()
  const first = await enrichSession(session, options)
  const second = await enrichSession(nativeSession(), options)
  assert.equal(calls, 0)
  assert.deepEqual(first['successful-results'], session['successful-results'])
  assert.deepEqual(second, first)
  assert.equal(first['discovery-coverage'].status, 'disabled')
  assert.equal(first['discovery-coverage'].counts.additions, 0)
  assert.deepEqual(first['private-leads-digest'].entries, [])
})

test('C3 failing extension retains native results, reports reduced coverage, unconfirmed lead only in digest', async () => {
  const failing = await enrichSession(nativeSession(), {
    enabled: true, collectLeads: async () => { throw new Error('extension-down') }, confirmPosting: confirmByUrl,
  })
  const nativeRun = await enrichSession(nativeSession(), {enabled: false})
  assert.deepEqual(failing['successful-results'], nativeRun['successful-results'])
  assert.equal(failing['discovery-coverage'].status, 'reduced')
  assert.equal(failing['discovery-coverage']['partial-coverage'], true)
  assert.equal(failing['discovery-coverage'].code, 'extension-unavailable')

  const out = await enrichSession(nativeSession(), {
    enabled: true, collectLeads: async () => [structuredClone(founderLead)], confirmPosting: confirmByUrl,
  })
  assert.deepEqual(out['successful-results'], nativeSession()['successful-results'])
  assert.equal(out['private-leads-digest'].counts.groups, 1)
  assert.deepEqual(out['private-leads-digest'].entries[0].sources, ['github'])
  assert.ok(!JSON.stringify(out['successful-results']).includes('github.com/example'))
  assert.equal(out['discovery-coverage'].counts['unresolved-leads'], 1)
})

test('C4 duplicate confirmed mirror merges provenance without duplicating the opening; replay is deterministic', async () => {
  const leads = () => [structuredClone(exaLead), structuredClone(mirrorLead), structuredClone(exaLead)]
  const first = await enrichSession(nativeSession(), {enabled: true, collectLeads: async () => leads(), confirmPosting: confirmByUrl})
  assert.equal(first['successful-results'].length, 3)
  assert.equal(first['discovery-coverage'].counts.duplicates, 2) // mirror opening + repeated exa lead
  assert.deepEqual(first['provenance']['lever:luna:1'].map(p => p.source), ['native', 'social'])
  assert.equal(first['provenance']['lever:luna:1'][1]['canonical-url'], 'https://jobs.lever.co/luna/1')

  const replay = await enrichSession(nativeSession(), {enabled: true, collectLeads: async () => leads(), confirmPosting: confirmByUrl})
  assert.deepEqual(replay, first)

  // Enriching an already enriched session adds nothing new.
  const again = await enrichSession(first, {enabled: true, collectLeads: async () => leads(), confirmPosting: confirmByUrl})
  assert.deepEqual(again['successful-results'], first['successful-results'])
  assert.deepEqual(again['provenance'], first['provenance'])
  assert.equal(again['discovery-coverage'].counts.additions, 0)
})

test('C3/C1 opposite cases: closed, employer-mismatched and invalid confirmations never join', async () => {
  const closedLead = {...exaLead, 'source-url': 'https://search.example.com/results/closed'}
  const postingLead = {...exaLead, 'source-url': 'https://search.example.com/results/posting', 'employer-url': 'https://job-boards.greenhouse.io/acme/jobs/99', 'posting-id': '99'}
  const mismatchLead = {...exaLead, 'source-url': 'https://search.example.com/results/mismatch', company: 'Other Co', 'employer-url': 'https://job-boards.greenhouse.io/acme/jobs/99'}
  const confirm = async lead => {
    if (lead['source-url'].endsWith('/closed'))
      return {verified: true, open: false, 'stable-id': 'greenhouse:acme:42', job: structuredClone(confirmedJob)}
    if (lead['source-url'].endsWith('/mismatch'))
      return {verified: true, open: true, 'stable-id': 'greenhouse:acme:42', job: structuredClone(confirmedJob)}
    return {verified: true, open: true, 'stable-id': 'greenhouse:acme:42', job: structuredClone(confirmedJob)}
  }
  const out = await enrichSession(nativeSession(), {
    enabled: true, collectLeads: async () => [closedLead, mismatchLead, postingLead, {source: 'exa', excerpt: 'no url'}], confirmPosting: confirm,
  })
  assert.deepEqual(out['successful-results'], nativeSession()['successful-results'])
  assert.equal(out['discovery-coverage'].counts.additions, 0)
  assert.equal(out['discovery-coverage'].counts['invalid-leads'], 1)
  assert.equal(out['private-leads-digest'].counts.groups, 3)
})

test('transport-only confirmation via official confirmOpening joins a supported-board lead', async () => {
  const out = await enrichSession(nativeSession(), {
    enabled: true,
    collectLeads: async () => [structuredClone(exaLead)],
    transport: async () => ({
      company: 'Acme', title: 'Platform Engineer', url: 'https://job-boards.greenhouse.io/acme/jobs/42',
      description: 'Run platforms.', status: 'open', 'posting-id': '42',
    }),
  })
  assert.equal(out['successful-results'].length, 3)
  assert.equal(out['successful-results'][2]['source-provider'], 'greenhouse')
  assert.equal(out['successful-results'][2]['source-board'], 'acme')
})

test('malformed session throws invalid-session-input', async () => {
  await assert.rejects(() => enrichSession(null, {enabled: true}), /invalid-session-input/)
  await assert.rejects(() => enrichSession({}, {enabled: true}), /invalid-session-input/)
  await assert.rejects(() => enrichSession({'successful-results': 'nope'}, {enabled: true}), /invalid-session-input/)
})

test('dismissed lead is neither confirmed nor digested', async () => {
  let confirms = 0
  const out = await enrichSession(nativeSession(), {
    enabled: true, collectLeads: async () => [structuredClone(founderLead)],
    confirmPosting: async () => { confirms++; return null },
    dismissed: ['source:https://github.com/example/announcements/issues/9'],
  })
  assert.equal(confirms, 0)
  assert.equal(out['discovery-coverage'].counts['dismissed-leads'], 1)
  assert.deepEqual(out['private-leads-digest'].entries, [])
})

test('distinct-source leads sharing an opening key both keep provenance when confirmed', async () => {
  const employerUrl = 'https://job-boards.greenhouse.io/acme/jobs/77'
  const job = {
    id: 'greenhouse:acme:77', company: 'Acme', title: 'Platform Engineer',
    url: employerUrl, description: 'Run platforms.',
  }
  const leadA = {
    source: 'exa', 'source-url': 'https://search.example.com/results/77a',
    excerpt: 'Acme hiring', 'observed-at': '2026-01-01T00:00:00.000Z',
    'employer-url': employerUrl, company: 'Acme',
  }
  const leadB = {
    source: 'social', 'source-url': 'https://social.example.com/posts/77b',
    excerpt: 'Acme hiring', 'observed-at': '2026-01-02T00:00:00.000Z',
    'employer-url': employerUrl, company: 'Acme',
  }
  const confirm = async () => ({
    verified: true, open: true, 'stable-id': 'greenhouse:acme:77', job: structuredClone(job),
  })
  const out = await enrichSession(nativeSession(), {
    enabled: true, collectLeads: async () => [leadA, leadB], confirmPosting: confirm,
  })
  assert.equal(out['successful-results'].length, 3)
  assert.equal(out['discovery-coverage'].counts.additions, 1)
  assert.equal(out['discovery-coverage'].counts.duplicates, 1)
  assert.deepEqual(out.provenance['greenhouse:acme:77'].map(p => p.source), ['exa', 'social'])
  assert.deepEqual(out.provenance['greenhouse:acme:77'].map(p => p['source-url']), [
    leadA['source-url'], leadB['source-url'],
  ])
})

test('distinct-source unconfirmed leads sharing an opening key both appear in the digest', async () => {
  const employerUrl = 'https://job-boards.greenhouse.io/acme/jobs/88'
  const leadA = {
    source: 'exa', 'source-url': 'https://search.example.com/results/88a',
    excerpt: 'Acme role', 'observed-at': '2026-01-01T00:00:00.000Z',
    'employer-url': employerUrl, company: 'Acme',
  }
  const leadB = {
    source: 'social', 'source-url': 'https://social.example.com/posts/88b',
    excerpt: 'Acme role', 'observed-at': '2026-01-02T00:00:00.000Z',
    'employer-url': employerUrl, company: 'Acme',
  }
  const out = await enrichSession(nativeSession(), {
    enabled: true, collectLeads: async () => [leadA, leadB],
    confirmPosting: async () => ({verified: false, open: false, 'digest-only': true}),
  })
  assert.equal(out['private-leads-digest'].counts.groups, 1)
  assert.deepEqual(out['private-leads-digest'].entries[0].sources, ['exa', 'social'])
  assert.deepEqual(out['private-leads-digest'].entries[0]['source-urls'], [
    leadA['source-url'], leadB['source-url'],
  ])
  assert.equal(out['discovery-coverage'].counts['unresolved-leads'], 2)
  assert.equal(out['discovery-coverage'].counts.duplicates, 0)
})

test('canonical-URL duplicate with a different company or title is held as a conflict', async () => {
  const url = nativeJob.url
  const companyConflictLead = {
    source: 'exa', 'source-url': 'https://search.example.com/results/conflict-company',
    excerpt: 'Other role', 'observed-at': '2026-01-01T00:00:00.000Z',
    'employer-url': url, company: 'Other Co',
  }
  const titleConflictLead = {
    source: 'social', 'source-url': 'https://social.example.com/posts/conflict-title',
    excerpt: 'Luna role', 'observed-at': '2026-01-01T00:00:00.000Z',
    'employer-url': url, company: 'Luna Labs',
  }
  const confirm = async lead => {
    const company = lead['source-url'].endsWith('conflict-company') ? 'Other Co' : 'Luna Labs'
    return {
      verified: true, open: true,
      job: {
        id: 'greenhouse:acme:9', company, title: 'Other Role', url,
        description: 'Different posting text.',
      },
    }
  }
  const out = await enrichSession(nativeSession(), {
    enabled: true,
    collectLeads: async () => [companyConflictLead, titleConflictLead],
    confirmPosting: confirm,
  })
  assert.deepEqual(out['successful-results'], nativeSession()['successful-results'])
  assert.equal(out['discovery-coverage'].counts.conflicts, 2)
  assert.equal(out['discovery-coverage'].counts.duplicates, 0)
  assert.equal(out['discovery-coverage'].counts.additions, 0)
  assert.deepEqual(out.provenance['lever:luna:1'].map(p => p.source), ['native'])
  assert.equal(out['private-leads-digest'].counts.groups, 1)
  assert.equal(out['private-leads-digest'].counts['visible-leads'], 2)
})

test('conflicting company and employer hints on lead or confirmation never join', async () => {
  const leadConflict = {
    ...exaLead, 'source-url': 'https://search.example.com/results/lead-hint-conflict',
    company: 'Acme', employer: 'Other Co',
  }
  const jobConflict = {
    ...exaLead, 'source-url': 'https://search.example.com/results/job-hint-conflict',
  }
  const confirm = async lead => {
    if (lead['source-url'].endsWith('job-hint-conflict'))
      return {
        verified: true, open: true, 'stable-id': 'greenhouse:acme:42',
        job: {...confirmedJob, employer: 'Other Co'},
      }
    return {verified: true, open: true, 'stable-id': 'greenhouse:acme:42', job: structuredClone(confirmedJob)}
  }
  const out = await enrichSession(nativeSession(), {
    enabled: true,
    collectLeads: async () => [leadConflict, jobConflict],
    confirmPosting: confirm,
  })
  assert.deepEqual(out['successful-results'], nativeSession()['successful-results'])
  assert.equal(out['discovery-coverage'].counts.additions, 0)
  assert.equal(out['discovery-coverage'].counts.conflicts, 0)
  assert.equal(out['discovery-coverage'].counts['unresolved-leads'], 2)
})

test('posting ID is derived from employer-url and must match the confirmed posting', async () => {
  const wrongPostingLead = {
    source: 'exa', 'source-url': 'https://search.example.com/results/wrong-posting',
    excerpt: 'Acme hiring', 'observed-at': '2026-01-01T00:00:00.000Z',
    'employer-url': 'https://job-boards.greenhouse.io/acme/jobs/42', company: 'Acme',
  }
  const conflictingLeadPosting = {
    source: 'exa', 'source-url': 'https://search.example.com/results/conflicting-posting',
    excerpt: 'Acme hiring', 'observed-at': '2026-01-01T00:00:00.000Z',
    'employer-url': 'https://job-boards.greenhouse.io/acme/jobs/42', 'posting-id': '7', company: 'Acme',
  }
  const confirm = async () => ({
    verified: true, open: true, 'stable-id': 'greenhouse:acme:99',
    job: {
      id: 'greenhouse:acme:99', company: 'Acme', title: 'Platform Engineer',
      url: 'https://job-boards.greenhouse.io/acme/jobs/99', description: 'Run platforms.',
    },
  })
  const out = await enrichSession(nativeSession(), {
    enabled: true,
    collectLeads: async () => [wrongPostingLead, conflictingLeadPosting],
    confirmPosting: confirm,
  })
  assert.deepEqual(out['successful-results'], nativeSession()['successful-results'])
  assert.equal(out['discovery-coverage'].counts.additions, 0)
  assert.equal(out['discovery-coverage'].counts['unresolved-leads'], 2)
})
