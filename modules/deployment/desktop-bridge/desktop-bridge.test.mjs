import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSession, openSession, recordDecision, reconcileReadOnly} from './index.ts'
import {planMigration} from '../../history/reconcile/index.ts'
import {mapProfiles} from '../../profile/mapping/index.ts'
import {readBoards} from '../board-bridge/index.ts'

const clock = () => new Date('2026-01-02T03:04:05.000Z')
const digest = 'a'.repeat(64)

const readyMappings = () => mapProfiles({
  skills: [{name: 'build', enabled: true, 'evidence-ids': ['ev-1'], 'resume-id': 'r-1', titles: ['Developer'], keywords: ['js']}],
  evidence: [{id: 'ev-1'}],
  resumes: {'r-1': ['ev-1']},
})

const job = (id, extra = {}) => ({
  id, company: 'Example', title: 'Developer', url: `https://jobs.example.test/${id}`,
  description: 'Build things.', 'source-provider': 'greenhouse', 'source-board': 'gh-example', ...extra,
})

const boardsResult = (jobs, extra = {}) => ({
  results: [{provider: 'greenhouse', board: 'gh-example', status: 'ok', jobs, 'dropped-rows': 0, 'scanned-at': '2026-01-02T03:04:05.000Z'}],
  jobs, 'partial-coverage': false, 'scanned-at': '2026-01-02T03:04:05.000Z', ...extra,
})

const decision = (postingId, over = {}) => ({
  'event-id': `evt-${postingId}`,
  'opening-key': {provider: 'greenhouse', 'employer-board': 'gh-example', 'posting-id': postingId},
  digest, from: 'found', to: 'reviewed', actor: 'owner',
  at: '2026-01-01T00:00:00.000Z', reason: 'seen', ...over,
})

test('C1 buildSession combines mappings, board outcomes and reconciled decisions into one typed session', () => {
  const session = buildSession({
    mappings: readyMappings(),
    reconciled: {decisions: [decision('done:1')]},
    boards: boardsResult([job('fresh:1'), job('fresh:1'), job('done:1')]),
  }, {clock})
  assert.equal(session['mapping-status'], 'ready')
  assert.deepEqual(session.skills.map(s => s.name), ['build'])
  assert.equal(session['scanned-at'], '2026-01-02T03:04:05.000Z')
  assert.equal(session['built-at'], '2026-01-02T03:04:05.000Z')
  // unique successful results: duplicate fresh:1 collapses, first wins
  assert.deepEqual(session['successful-results'].map(j => j.id), ['fresh:1', 'done:1'])
  assert.deepEqual(session.decisions.map(d => d['opening-key']['posting-id']), ['done:1'])
  // fresh opening routed to the existing PDF review by default; decided one skipped
  assert.deepEqual(session.routed.map(r => [r.job.id, r.route]), [['fresh:1', 'pdf-review']])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [['done:1', 'already-decided']])
})

test('C1 wave-5 routing flag routes fresh openings to wave5-preparation instead of pdf-review', () => {
  const on = buildSession({
    mappings: readyMappings(), reconciled: {decisions: []},
    boards: boardsResult([job('fresh:1')]),
  }, {clock, 'wave-5-enabled': true})
  assert.deepEqual(on.routed.map(r => r.route), ['wave5-preparation'])
  const off = buildSession({
    mappings: readyMappings(), reconciled: {decisions: []},
    boards: boardsResult([job('fresh:1')]),
  }, {clock})
  assert.deepEqual(off.routed.map(r => r.route), ['pdf-review'])
})

test('C1 skipped opposite cases: excluded company/title and dismissed decision are skipped, fresh opening is routed', () => {
  const session = buildSession({
    mappings: readyMappings(),
    reconciled: {decisions: [decision('gone:1', {to: 'skipped'})]},
    boards: boardsResult([
      job('exco:1', {company: 'BlockedCo'}),
      job('extitle:1', {title: 'Senior Manager'}),
      job('gone:1'),
      job('fresh:1'),
    ]),
  }, {clock, 'excluded-companies': ['blockedco'], 'excluded-titles': ['senior manager']})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [
    ['exco:1', 'excluded'],
    ['extitle:1', 'excluded'],
    ['gone:1', 'excluded'],
  ])
})

test('C1 confirmed and unresolved openings are skipped even when otherwise fresh', () => {
  const session = buildSession({
    mappings: readyMappings(),
    reconciled: {
      decisions: [
        decision('applied:1', {to: 'applied'}),
        decision('stuck:1', {to: 'approved', 'attempt-status': 'unresolved'}),
      ],
      unresolved: [{'opening-key': decision('stuck:1')['opening-key']}],
    },
    boards: boardsResult([job('applied:1'), job('stuck:1'), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [
    ['applied:1', 'confirmed'],
    ['stuck:1', 'unresolved'],
  ])
  assert.deepEqual(session.unresolved.map(u => u['posting-id']), ['stuck:1'])
})

test('C1 held mapping blocks wave-5 preparation but not the existing pdf-review route', () => {
  const held = {status: 'held', code: 'unknown-reference', message: 'Unknown reference for skill x: ev-9', skill: 'x', missing: ['ev-9']}
  const parts = {mappings: held, reconciled: {decisions: []}, boards: boardsResult([job('fresh:1')])}
  const wave5 = buildSession(parts, {clock, 'wave-5-enabled': true})
  assert.equal(wave5['mapping-status'], 'held')
  assert.deepEqual(wave5['mapping-hold'].missing, ['ev-9'])
  assert.deepEqual(wave5.routed, [])
  assert.deepEqual(wave5.skipped.map(s => s.code), ['mapping-held'])
  const pdf = buildSession(parts, {clock})
  assert.deepEqual(pdf.routed.map(r => r.route), ['pdf-review'])
})

test('C1 confirmed decision is accepted by recordDecision and skips the opening as confirmed on restart', async () => {
  const stored = {decisions: []}
  const store = {
    async loadDecisions() { return structuredClone(stored.decisions) },
    async saveDecisions(next) { stored.decisions = structuredClone(next) },
  }
  const added = await recordDecision(store, decision('done:1', {to: 'confirmed'}))
  assert.equal(added['written'], true)
  const session = await openSession({store, mappings: readyMappings(), boards: boardsResult([job('done:1'), job('fresh:1')]), clock})
  assert.deepEqual(session['decision-holds'], [])
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [['done:1', 'confirmed']])
})

test('C2 restart preserves decisions: reopening yields identical decisions with no duplicates', async () => {
  const stored = {decisions: [decision('done:1'), decision('done:1')]} // duplicate already on disk
  let saves = 0
  const store = {
    async loadDecisions() { return structuredClone(stored.decisions) },
    async saveDecisions(next) { saves++; stored.decisions = structuredClone(next) },
  }
  const boards = boardsResult([job('done:1'), job('fresh:1')])
  const first = await openSession({store, mappings: readyMappings(), boards, clock})
  const afterFirst = structuredClone(stored.decisions)
  const second = await openSession({store, mappings: readyMappings(), boards, clock})
  assert.deepEqual(second.decisions, first.decisions)
  assert.deepEqual(stored.decisions, afterFirst)
  assert.equal(stored.decisions.length, 1)
  assert.deepEqual(second.routed.map(r => r.job.id), ['fresh:1'])
  assert.ok(saves >= 1)
})

test('C2 recordDecision appends once by event-id and replay adds nothing', async () => {
  const stored = {decisions: []}
  const store = {
    async loadDecisions() { return structuredClone(stored.decisions) },
    async saveDecisions(next) { stored.decisions = structuredClone(next) },
  }
  const one = decision('fresh:1')
  const added = await recordDecision(store, one)
  assert.equal(added['written'], true)
  const replay = await recordDecision(store, one)
  assert.equal(replay['written'], false)
  assert.equal(stored.decisions.length, 1)
  assert.deepEqual(stored.decisions[0], one)
  // a fresh decision for a new opening still appends (opposite case)
  await recordDecision(store, decision('fresh:2'))
  assert.equal(stored.decisions.length, 2)
})

test('C3 partial coverage flagged when one board times out while another succeeds, errors reported per board', async () => {
  const timeout = new Error('hung'); timeout.name = 'TimeoutError'
  const boards = await readBoards({
    boards: [
      {provider: 'greenhouse', board: 'gh-example'},
      {provider: 'lever', board: 'lever-example'},
      {provider: 'ashby', board: 'ashby-example'},
    ],
    clock,
    readers: {
      greenhouse: async () => { throw timeout },
      lever: async () => [job('lever:1', {'source-provider': 'lever', 'source-board': 'lever-example'})],
      ashby: async () => [],
    },
  })
  const session = buildSession({
    mappings: readyMappings(), reconciled: {decisions: []}, boards,
  }, {clock})
  assert.equal(session['partial-coverage'], true)
  assert.deepEqual(session['board-errors'].map(e => [e.provider, e.board, e.status, e.code]),
    [['greenhouse', 'gh-example', 'timeout', 'timeout']])
  // the successful board is not hidden by the failed one
  assert.deepEqual(session['successful-results'].map(j => j.id), ['lever:1'])
  assert.deepEqual(session.routed.map(r => r.job.id), ['lever:1'])
  assert.deepEqual(session['source-outcomes'].map(o => o.status), ['timeout', 'ok', 'ok-empty'])
})

test('C3 full coverage opposite case: all boards ok or ok-empty is not partial, an ok scan with dropped rows is partial', () => {
  const clean = buildSession({
    mappings: readyMappings(), reconciled: {decisions: []},
    boards: boardsResult([job('a:1')], {
      results: [
        {provider: 'greenhouse', board: 'gh-example', status: 'ok', jobs: [job('a:1')], 'dropped-rows': 0, 'scanned-at': '2026-01-02T03:04:05.000Z'},
        {provider: 'lever', board: 'lever-example', status: 'ok-empty', jobs: [], 'dropped-rows': 0, 'scanned-at': '2026-01-02T03:04:05.000Z'},
      ],
    }),
  }, {clock})
  assert.equal(clean['partial-coverage'], false)
  assert.deepEqual(clean['board-errors'], [])

  const dropped = buildSession({
    mappings: readyMappings(), reconciled: {decisions: []},
    boards: boardsResult([job('a:1')], {
      'partial-coverage': undefined,
      results: [{provider: 'greenhouse', board: 'gh-example', status: 'ok', jobs: [job('a:1')], 'dropped-rows': 2, 'scanned-at': '2026-01-02T03:04:05.000Z'}],
    }),
  }, {clock})
  assert.equal(dropped['partial-coverage'], true)
})

test('C4 deterministic replay: same injected inputs produce a deeply equal session and mutate nothing', () => {
  const parts = {
    mappings: readyMappings(),
    reconciled: {decisions: [decision('done:1', {to: 'applied'})]},
    boards: boardsResult([job('done:1'), job('fresh:1')]),
  }
  const snapshot = structuredClone(parts)
  const first = buildSession(parts, {clock, 'wave-5-enabled': true})
  const second = buildSession(parts, {clock, 'wave-5-enabled': true})
  assert.deepEqual(second, first)
  assert.deepEqual(parts, snapshot)
})

test('C4 reconcileReadOnly plans without writes and surfaces unresolved attempts as blocked openings', () => {
  const ledger = [{
    'event-id': 'evt-keep', 'opening-key': decision('keep:1')['opening-key'], digest,
    from: 'drafted', to: 'pending-owner', actor: 'runner', at: '2026-01-01T00:00:00.000Z',
    reason: 'ready', manifest: {digest}, 'attempt-status': 'unresolved',
  }]
  const reconciled = reconcileReadOnly(ledger, [])
  assert.deepEqual(reconciled.unresolved.map(u => u['posting-id']), ['keep:1'])
  const session = buildSession({
    mappings: readyMappings(), reconciled,
    boards: boardsResult([job('keep:1'), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [['keep:1', 'unresolved']])
})

test('C4 reconcileReadOnly never clears unresolved-attempt holds without an explicit resolved latest decision', () => {
  const opening = decision('stuck:1')['opening-key']
  const digestBase = 'b'.repeat(64)
  const ledgerEntry = (eventId, over = {}) => ({
    'event-id': eventId, 'opening-key': opening, digest: digestBase,
    from: 'drafted', to: 'pending-owner', actor: 'runner',
    at: '2026-01-01T00:00:00.000Z', reason: 'ready',
    manifest: {digest: digestBase}, 'attempt-status': 'resolved', ...over,
  })
  const unresolvedEntry = ledgerEntry('evt-unresolved', {
    digest: 'c'.repeat(64), manifest: {digest: 'c'.repeat(64)}, 'attempt-status': 'unresolved',
  })
  const priorRunnerEvent = {
    'event-id': 'evt-found', 'opening-key': opening, digest: 'd'.repeat(64),
    from: null, to: 'found', actor: 'runner', at: '2025-12-31T00:00:00.000Z', reason: 'found',
  }
  const fromLedger = reconcileReadOnly([ledgerEntry('evt-planned'), unresolvedEntry], [])
  assert.deepEqual(fromLedger.unresolved.map(u => u['posting-id']), ['stuck:1'])
  const fromRunner = reconcileReadOnly([unresolvedEntry], [priorRunnerEvent])
  assert.deepEqual(fromRunner.unresolved.map(u => u['posting-id']), ['stuck:1'])
  const session = buildSession({
    mappings: readyMappings(), reconciled: fromLedger,
    boards: boardsResult([job('stuck:1'), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [['stuck:1', 'unresolved']])

  const resolved = buildSession({
    mappings: readyMappings(),
    reconciled: {
      decisions: [decision('stuck:1', {'attempt-status': 'resolved'})],
      holds: [{code: 'unresolved-attempt', 'event-id': 'evt-unresolved', 'opening-key': opening}],
    },
    boards: boardsResult([job('stuck:1')]),
  }, {clock})
  assert.deepEqual(resolved.unresolved, [])
})

test('C1 bare MigrationPlan with skip-existing is rejected instead of routing an applied opening fresh', () => {
  const opening = decision('applied:1')['opening-key']
  const entry = {
    'event-id': 'evt-applied', 'opening-key': opening, digest,
    from: 'found', to: 'applied', actor: 'runner',
    at: '2026-01-01T00:00:00.000Z', reason: 'submitted',
    manifest: {digest}, 'attempt-status': 'resolved',
  }
  const plan = planMigration([entry], [entry])
  assert.equal(plan.report['skipped-existing'], 1)
  assert.throws(
    () => buildSession({mappings: readyMappings(), reconciled: plan, boards: boardsResult([job('applied:1')])}, {clock}),
    err => err?.code === 'invalid-session-input',
  )
})

test('boundary: non-array reconciled state fields and malformed entries throw invalid-session-input', () => {
  const boards = boardsResult([job('fresh:1')])
  const badStates = [
    {decisions: [], unresolved: 5},
    {decisions: [], holds: 'nope'},
    {decisions: [], 'decision-holds': {}},
    {decisions: [], unresolved: [5]},
    {decisions: [], holds: [null]},
    {decisions: [], 'decision-holds': [{}]},
  ]
  for (const reconciled of badStates) {
    assert.throws(
      () => buildSession({mappings: readyMappings(), reconciled, boards}, {clock}),
      err => err?.code === 'invalid-session-input',
    )
  }
})

test('boundary: openings missing valid identity fields are dropped instead of routed fresh', () => {
  const session = buildSession({
    mappings: readyMappings(),
    reconciled: {decisions: [decision('noboard:1')]},
    boards: boardsResult([
      job('noboard:1', {'source-board': ''}),
      job('noprovider:1', {'source-provider': 42}),
      job('fresh:1'),
    ]),
  }, {clock})
  assert.deepEqual(session['dropped-openings'].map(d => d.code), ['invalid-opening', 'invalid-opening'])
  assert.deepEqual(session['successful-results'].map(j => j.id), ['fresh:1'])
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
})

test('boundary: malformed openings and decisions are held/dropped with codes, never trusted or fatal to the session', () => {
  const session = buildSession({
    mappings: readyMappings(),
    reconciled: {decisions: [{bogus: true}, decision('seen:1')]},
    boards: boardsResult([job('bad:1', {url: 'http://insecure.example.test/x'}), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(session['successful-results'].map(j => j.id), ['fresh:1'])
  assert.deepEqual(session['dropped-openings'].map(d => d.code), ['invalid-opening'])
  assert.deepEqual(session['decision-holds'].map(d => d.code), ['invalid-decision'])
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.throws(() => buildSession(null, {clock}), /invalid-session-input/)
  assert.throws(() => buildSession({mappings: readyMappings(), reconciled: {decisions: []}, boards: null}, {clock}), /invalid-session-input/)
})

test('reconcileReadOnly normalizes legacy desktop ledger outcomes so decided openings never route fresh', () => {
  const opening = id => ({provider: 'greenhouse', 'employer-board': 'gh-example', 'posting-id': id})
  const row = (id, to, over = {}) => ({
    'event-id': `evt-${id}`, 'opening-key': opening(id), digest,
    from: 'found', to, actor: 'runner', at: '2026-01-01T00:00:00.000Z', reason: 'done',
    manifest: {digest}, 'attempt-status': 'resolved', ...over,
  })
  const ledger = [
    row('confirmed:1', 'confirmed'),
    row('submitted:1', 'submitted'),
    row('dismissed:1', 'dismissed'),
    row('abandoned:1', 'abandoned'),
    row('status:1', undefined, {to: undefined, status: 'confirmed'}),
    row('legacy:1', 'confirmed', {from: undefined, 'attempt-status': undefined}),
    row('stuck:1', 'pending-owner', {'attempt-status': 'unresolved'}),
  ]
  const reconciled = reconcileReadOnly(ledger, [])
  assert.deepEqual(reconciled['decision-holds'], [])
  assert.deepEqual(reconciled.unresolved.map(u => u['posting-id']), ['stuck:1'])
  const ids = ['confirmed:1', 'submitted:1', 'dismissed:1', 'abandoned:1', 'status:1', 'legacy:1', 'stuck:1', 'fresh:1']
  const session = buildSession({
    mappings: readyMappings(), reconciled,
    boards: boardsResult(ids.map(id => job(id))),
  }, {clock})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [
    ['confirmed:1', 'confirmed'],
    ['submitted:1', 'confirmed'],
    ['dismissed:1', 'excluded'],
    ['abandoned:1', 'excluded'],
    ['status:1', 'confirmed'],
    ['legacy:1', 'confirmed'],
    ['stuck:1', 'unresolved'],
  ])
})

test('boundary: undocumented opening-key and job-id aliases are rejected', () => {
  const base = decision('alias:1')
  const session = buildSession({
    mappings: readyMappings(),
    reconciled: {
      decisions: [
        {...base, 'event-id': 'evt-a', 'opening-key': {provider: 'greenhouse', 'source-board': 'gh-example', 'posting-id': 'alias:1'}},
        {...base, 'event-id': 'evt-b', 'opening-key': {provider: 'greenhouse', 'employer-board': 'gh-example', postingId: 'alias:1'}},
        {...base, 'event-id': 'evt-c', 'opening-key': {provider: 'greenhouse', board: 'gh-example', 'posting-id': 'alias:1'}},
      ],
    },
    boards: boardsResult([
      {...job('x'), id: undefined, 'posting-id': 'jobalias:1'},
      job('fresh:1'),
    ]),
  }, {clock})
  assert.deepEqual(session['decision-holds'].map(h => h.code), ['invalid-decision', 'invalid-decision', 'invalid-decision'])
  assert.deepEqual(session['dropped-openings'].map(d => d.code), ['invalid-opening'])
  assert.deepEqual(session['successful-results'].map(j => j.id), ['fresh:1'])
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
})

test('reconcileReadOnly keeps legacy decisions without manifest and explicit resolved attempts', () => {
  const opening = id => ({provider: 'greenhouse', 'employer-board': 'gh-example', 'posting-id': id})
  const row = (id, to, over = {}) => ({
    'event-id': `evt-${id}`, 'opening-key': opening(id), digest,
    from: 'found', to, actor: 'owner', at: '2026-01-01T00:00:00.000Z', reason: 'done', ...over,
  })
  const noManifest = row('confirmed:1', 'confirmed')
  const unresolvedNoManifest = row('stuck:1', 'pending-owner', {
    'attempt-status': 'unresolved', manifest: {digest: 'not-hex'},
  })
  const explicitResolved = reconcileReadOnly([
    row('kept:1', 'pending-owner', {'attempt-status': 'unresolved', 'event-id': 'evt-kept-u'}),
    row('kept:1', 'confirmed', {'attempt-status': 'resolved', 'event-id': 'evt-kept-r'}),
  ], [])
  assert.deepEqual(explicitResolved.unresolved, [])
  const reconciled = reconcileReadOnly([noManifest, unresolvedNoManifest], [])
  assert.deepEqual(reconciled.unresolved.map(u => u['posting-id']), ['stuck:1'])

  const session = buildSession({
    mappings: readyMappings(), reconciled,
    boards: boardsResult([job('confirmed:1'), job('stuck:1'), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [
    ['confirmed:1', 'confirmed'],
    ['stuck:1', 'unresolved'],
  ])

  const resolvedSession = buildSession({
    mappings: readyMappings(), reconciled: explicitResolved,
    boards: boardsResult([job('kept:1'), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(resolvedSession.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(resolvedSession.skipped.map(s => [s.job.id, s.code]), [['kept:1', 'confirmed']])
})

test('reconcileReadOnly does not let migrated runner events shadow ledger attempt-status', () => {
  const opening = {provider: 'greenhouse', 'employer-board': 'gh-example', 'posting-id': 'kept:1'}
  const base = {
    'opening-key': opening, from: 'found', actor: 'owner',
    at: '2026-01-01T00:00:00.000Z', reason: 'done',
  }
  const unresolved = {
    ...base, 'event-id': 'evt-u', digest: 'b'.repeat(64), to: 'pending-owner',
    manifest: {digest: 'b'.repeat(64)}, 'attempt-status': 'unresolved',
  }
  const resolved = {
    ...base, 'event-id': 'evt-e', digest, to: 'confirmed',
    manifest: {digest}, 'attempt-status': 'resolved',
  }
  const runnerEvent = {
    ...base, 'event-id': 'evt-e', digest, to: 'applied', reason: 'done',
  }
  const reconciled = reconcileReadOnly([unresolved, resolved], [runnerEvent])
  assert.deepEqual(reconciled.unresolved, [])
  const session = buildSession({
    mappings: readyMappings(), reconciled,
    boards: boardsResult([job('kept:1'), job('fresh:1')]),
  }, {clock})
  assert.deepEqual(session.routed.map(r => r.job.id), ['fresh:1'])
  assert.deepEqual(session.skipped.map(s => [s.job.id, s.code]), [['kept:1', 'confirmed']])
})
