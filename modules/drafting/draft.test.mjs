import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactPath, create, draft } from './index.ts'

const profile = {
  skills: [],
  evidence: [
    { id: 'e1', level: 'project', text: 'Built a personal HTTP server using Rust and Tokio.' },
    { id: 'e2', level: 'professional', text: 'Maintained payment services for 3 years.' }
  ],
  resumes: { backend: ['e1', 'e2'] },
  'excluded-companies': [],
  'excluded-titles': []
}

const job = {
  id: 'job:1',
  company: 'Example Labs',
  title: 'Rust Developer',
  url: 'https://example.invalid/jobs/1',
  description: 'Build and maintain HTTP services.'
}

const match = {
  decision: 'draft',
  reason: 'Relevant project evidence.',
  'resume-id': 'backend',
  'evidence-ids': ['e1', 'e2']
}

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'career-pilot-drafting-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('draft renders with the injected renderer, hashes the PDF bytes and persists privately', async t => {
  const root = await tempRoot(t)
  const pdfBytes = Buffer.from('%PDF-1.7\nsynthetic resume bytes\n')
  const rendererCalls = []
  const modelCalls = []
  const renderer = async input => {
    rendererCalls.push(input)
    return pdfBytes
  }
  const model = async (task, input) => {
    modelCalls.push({ task, input })
    return {
      resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }],
      letter: [{ text: 'I built a personal HTTP server using Rust and Tokio for Example Labs.', 'evidence-ids': ['e1'] }],
      answers: []
    }
  }
  const drafting = create({ renderer, artifactsRoot: root })
  const kit = await drafting.draft(profile, job, match, model, [])

  const expectedHash = createHash('sha256').update(pdfBytes).digest('hex')
  assert.equal(kit['job-id'], 'job:1')
  assert.equal(kit['pdf-sha256'], expectedHash)
  assert.deepEqual(kit.resume, [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }])
  assert.deepEqual(kit.letter, [{ text: 'I built a personal HTTP server using Rust and Tokio for Example Labs.', 'evidence-ids': ['e1'] }])
  assert.deepEqual(kit.answers, [])
  assert.equal(modelCalls.length, 1)
  assert.equal(modelCalls[0].task, 'draft')
  assert.equal(rendererCalls.length, 1)
  assert.deepEqual(rendererCalls[0].resume, kit.resume)

  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const pdfFile = entries.find(entry => entry.isFile() && entry.name.endsWith('.pdf'))
  assert.ok(pdfFile, 'expected a persisted PDF artifact')
  const path = join(pdfFile.parentPath, pdfFile.name)
  assert.deepEqual(await readFile(path), pdfBytes)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal((await stat(join(pdfFile.parentPath, '..'))).mode & 0o777, 0o700)
})

test('selects cited evidence in role-specific resume order and sends guidance, samples and feedback to local drafting', async t => {
  const root = await tempRoot(t)
  const orderProfile = {
    ...profile,
    evidence: [
      { id: 'e1', level: 'project', text: 'Built a personal HTTP server using Rust and Tokio.' },
      { id: 'e2', level: 'professional', text: 'Maintained payment services for 3 years.' },
      { id: 'e3', level: 'learning', text: 'Completed a Rust ownership course.' }
    ],
    resumes: { backend: ['e2', 'e1'], other: ['e3'] }
  }
  const calls = []
  const rendererCalls = []
  const drafting = create({
    artifactsRoot: root,
    renderer: input => {
      rendererCalls.push(input)
      return Buffer.from('%PDF-1.7\nrole order\n')
    },
    questions: ['Why are you interested?', 'Do you need sponsorship?'],
    voiceSamples: { cv: ['Shipped small tools carefully.'], letter: ['Dear hiring team, I like boring reliable systems.'] }
  })
  const model = async (task, input) => {
    calls.push({ task, input })
    return {
      resume: [{ text: 'Maintained payment services for 3 years.', 'evidence-ids': ['e2'] }],
      letter: [{ text: 'Maintained payment services for 3 years.', 'evidence-ids': ['e2'] }],
      answers: []
    }
  }
  const feedback = ['Tie the letter to HTTP services.']
  const kit = await drafting.draft(
    orderProfile,
    job,
    { decision: 'draft', reason: 'Relevant.', 'resume-id': 'backend', 'evidence-ids': ['e1', 'e3', 'e2'] },
    model,
    feedback
  )

  assert.equal(calls.length, 1)
  assert.equal(calls[0].task, 'draft')
  assert.deepEqual(calls[0].input.evidence.map(item => item.id), ['e2', 'e1', 'e3'])
  assert.deepEqual(calls[0].input.resumeOrder, ['e2', 'e1'])
  assert.equal(calls[0].input.guidance.source, 'Career-Ops writing guidance')
  assert.match(calls[0].input.guidance.resume.join(' '), /formal CV/i)
  assert.match(calls[0].input.guidance.letter.join(' '), /personal letter|local voice/i)
  assert.deepEqual(calls[0].input.voiceSamples, {
    cv: ['Shipped small tools carefully.'],
    letter: ['Dear hiring team, I like boring reliable systems.']
  })
  assert.deepEqual(calls[0].input.feedback, ['Tie the letter to HTTP services.'])
  assert.deepEqual(calls[0].input.questions, ['Why are you interested?', 'Do you need sponsorship?'])
  assert.deepEqual(Object.keys(rendererCalls[0]).sort(), ['answers', 'job', 'letter', 'resume'])
  assert.equal(JSON.stringify(rendererCalls[0]).includes('boring reliable systems'), false)
  assert.deepEqual(kit.answers, [
    { question: 'Why are you interested?', answer: null },
    { question: 'Do you need sponsorship?', answer: null }
  ])
})

async function rejectsWith(t, promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.name, 'DraftError')
    assert.equal(error.code, code)
    return true
  })
}

function output(overrides = {}) {
  return {
    resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }],
    letter: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }],
    answers: [],
    ...overrides
  }
}

test('rejects unsupported numbers while accepting numbers present in cited evidence', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nnumbers\n')
  })
  const okKit = await drafting.draft(profile, job, match, async () => output({
    resume: [{ text: 'Maintained payment services for 3 years.', 'evidence-ids': ['e2'] }],
    letter: [{ text: 'Maintained payment services for 3 years.', 'evidence-ids': ['e2'] }]
  }), [])
  assert.equal(okKit.resume[0].text, 'Maintained payment services for 3 years.')

  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    resume: [{ text: 'Maintained payment services for 7 years.', 'evidence-ids': ['e2'] }]
  }), []), 'unsupported-number')

  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    letter: [{ text: 'Maintained payment services for five years.', 'evidence-ids': ['e2'] }]
  }), []), 'unsupported-number')
})

test('rejects plural number words, multipliers and hyphenated numbers absent from cited evidence', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nguard numbers\n')
  })

  for (const text of [
    'Saved millions of dollars building a Rust server.',
    'Tripled deployment speed for a Rust server.',
    'Saved thousands of dollars building a Rust server.',
    'Built twenty-five Rust services.'
  ]) {
    await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
      resume: [{ text, 'evidence-ids': ['e1'] }]
    }), []), 'unsupported-number')
  }

  const supportedProfile = {
    ...profile,
    evidence: [
      ...profile.evidence,
      { id: 'e4', level: 'project', text: 'Improved deployment speed by 3x and supported millions of requests for 25 services.' }
    ],
    resumes: { ...profile.resumes, backend: ['e4'] }
  }
  const supported = await drafting.draft(
    supportedProfile,
    job,
    { decision: 'draft', reason: 'Relevant.', 'resume-id': 'backend', 'evidence-ids': ['e4'] },
    async () => ({
      resume: [{ text: 'Tripled deployment speed and supported millions of requests for twenty-five services.', 'evidence-ids': ['e4'] }],
      letter: [],
      answers: []
    }),
    []
  )
  assert.equal(supported.resume[0].text, 'Tripled deployment speed and supported millions of requests for twenty-five services.')
})

test('rejects seniority and employment level markers beyond cited evidence', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nguard levels\n')
  })
  for (const text of [
    'Senior Rust developer.',
    'Staff Rust developer.',
    'Principal Rust developer.',
    'Lead Rust developer.'
  ]) {
    await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
      resume: [{ text, 'evidence-ids': ['e1'] }]
    }), []), 'altered-employment-level')
  }
})

test('rejects unknown evidence and altered employment levels', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nprovenance\n')
  })
  let modelCalled = 0
  const model = async () => {
    modelCalled++
    return output()
  }
  await rejectsWith(t, drafting.draft(
    profile,
    job,
    { decision: 'draft', reason: 'Relevant.', 'resume-id': 'backend', 'evidence-ids': ['e1', 'missing'] },
    model,
    []
  ), 'unknown-evidence')
  assert.equal(modelCalled, 0)

  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    resume: [{ text: 'Built a personal HTTP server.', 'evidence-ids': ['unknown'] }]
  }), []), 'unknown-evidence')

  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    resume: [{ text: 'Professional Rust developer building HTTP servers.', 'evidence-ids': ['e1'] }]
  }), []), 'altered-employment-level')

  const learningProfile = {
    ...profile,
    evidence: [...profile.evidence, { id: 'e3', level: 'learning', text: 'Completed a Rust course.' }],
    resumes: { ...profile.resumes, backend: ['e3'] }
  }
  await rejectsWith(t, drafting.draft(
    learningProfile,
    job,
    { decision: 'draft', reason: 'Relevant.', 'resume-id': 'backend', 'evidence-ids': ['e3'] },
    async () => output({
      resume: [{ text: 'Built a personal Rust project.', 'evidence-ids': ['e3'] }]
    }),
    []
  ), 'altered-employment-level')
})

test('normalizes claim formatting and rejects malformed claim text', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nformatting\n')
  })
  const kit = await drafting.draft(profile, job, match, async () => output({
    resume: [{ text: '  - Built   a personal\nHTTP server using Rust and Tokio.  ', 'evidence-ids': ['e1'] }],
    letter: [{ text: '  Dear team,\r\n\r\nBuilt a personal HTTP server using Rust and Tokio.  ', 'evidence-ids': ['e1'] }],
    answers: []
  }), [])
  assert.equal(kit.resume[0].text, 'Built a personal HTTP server using Rust and Tokio.')
  assert.equal(kit.letter[0].text, 'Dear team,\n\nBuilt a personal HTTP server using Rust and Tokio.')

  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    resume: [{ text: '   ', 'evidence-ids': ['e1'] }]
  }), []), 'invalid-claim')
  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    resume: [{ text: 'Built a server\u0000 with Rust.', 'evidence-ids': ['e1'] }]
  }), []), 'invalid-claim')
})

test('leaves uncertain and missing answers unanswered and validates answer claims', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nanswers\n'),
    questions: ['Why this role?', 'Need sponsorship?', 'Notice period?']
  })
  const kit = await drafting.draft(profile, job, match, async () => output({
    answers: [
      { question: 'Why this role?', answer: { text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] } },
      { question: 'Need sponsorship?', answer: null }
    ]
  }), [])
  assert.deepEqual(kit.answers, [
    { question: 'Why this role?', answer: { text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] } },
    { question: 'Need sponsorship?', answer: null },
    { question: 'Notice period?', answer: null }
  ])

  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    answers: [{ question: 'Unasked question?', answer: null }]
  }), []), 'unknown-question')
  await rejectsWith(t, drafting.draft(profile, job, match, async () => output({
    answers: [{
      question: 'Why this role?',
      answer: { text: 'Maintained payment services for 9 years.', 'evidence-ids': ['e2'] }
    }]
  }), []), 'unsupported-number')
})

test('passes review feedback to local drafting so revisions can address it', async t => {
  const root = await tempRoot(t)
  const seen = []
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nfeedback\n')
  })
  const model = async (task, input) => {
    seen.push({ task, feedback: input.feedback })
    return input.feedback.length === 0
      ? output()
      : output({
          letter: [{ text: 'Dear hiring team, I built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }]
        })
  }
  const first = await drafting.draft(profile, job, match, model, [])
  const second = await drafting.draft(profile, job, match, model, ['Add a personal letter greeting.'])
  assert.deepEqual(seen, [
    { task: 'draft', feedback: [] },
    { task: 'draft', feedback: ['Add a personal letter greeting.'] }
  ])
  assert.equal(first.letter[0].text, 'Built a personal HTTP server using Rust and Tokio.')
  assert.equal(second.letter[0].text, 'Dear hiring team, I built a personal HTTP server using Rust and Tokio.')
})

test('optional humanizer edits precede rendering and repeat evidence checks', async t => {
  const root = await tempRoot(t)
  const rendererCalls = []
  const humanizerCalls = []
  const drafting = create({
    artifactsRoot: root,
    renderer: input => {
      rendererCalls.push(input)
      return Buffer.from('%PDF-1.7\nhumanized\n')
    },
    voiceSamples: { letter: ['Private sample sentence.'] },
    humanize: async (draftInput, evidence) => {
      humanizerCalls.push({ draftInput, evidence })
      return {
        ...draftInput,
        resume: [{ text: 'Built a personal HTTP server using Rust and Tokio cleanly.', 'evidence-ids': ['e1'] }]
      }
    }
  })
  const kit = await drafting.draft(profile, job, match, async () => output(), [])
  assert.equal(humanizerCalls.length, 1)
  assert.equal(JSON.stringify(humanizerCalls[0]).includes('Private sample sentence.'), false)
  assert.equal(kit.resume[0].text, 'Built a personal HTTP server using Rust and Tokio cleanly.')
  assert.equal(rendererCalls[0].resume[0].text, kit.resume[0].text)

  const rejectHumanizer = async (replacement, code) => {
    const invalid = create({
      artifactsRoot: root,
      renderer: () => Buffer.from('%PDF-1.7\nrejected\n'),
      humanize: draftInput => ({ ...draftInput, ...replacement })
    })
    await rejectsWith(t, invalid.draft(profile, job, match, async () => output(), []), code)
  }
  await rejectHumanizer({
    resume: [{ text: 'Maintained payment services for 8 years.', 'evidence-ids': ['e2'] }]
  }, 'unsupported-number')
  await rejectHumanizer({
    resume: [{ text: 'Professional Rust developer building HTTP servers.', 'evidence-ids': ['e1'] }]
  }, 'altered-employment-level')
  await rejectHumanizer({
    resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e9'] }]
  }, 'unknown-evidence')
})

test('changed PDF bytes change the hash and tampered artifacts are invalidated', async t => {
  const root = await tempRoot(t)
  let bytes = Buffer.from('%PDF-1.7\nfirst version\n')
  const drafting = create({
    artifactsRoot: root,
    renderer: () => bytes
  })
  const first = await drafting.draft(profile, job, match, async () => output(), [])
  const firstHash = createHash('sha256').update(bytes).digest('hex')
  assert.equal(first['pdf-sha256'], firstHash)
  const firstPath = artifactPath(root, job.id, firstHash)
  assert.deepEqual(await readFile(firstPath), bytes)

  bytes = Buffer.from('%PDF-1.7\nsecond version\n')
  const second = await drafting.draft(profile, job, match, async () => output(), [])
  const secondHash = createHash('sha256').update(bytes).digest('hex')
  assert.notEqual(secondHash, firstHash)
  assert.equal(second['pdf-sha256'], secondHash)
  const secondPath = artifactPath(root, job.id, secondHash)
  assert.deepEqual(await readFile(secondPath), bytes)
  assert.deepEqual(await readFile(firstPath), Buffer.from('%PDF-1.7\nfirst version\n'))

  await writeFile(secondPath, Buffer.from('%PDF-1.7\ntampered version\n'))
  await rejectsWith(t, drafting.draft(profile, job, match, async () => output(), []), 'artifact-conflict')
})

test('named draft fails closed when unconfigured and accepts injected options directly', async t => {
  const root = await tempRoot(t)
  await rejectsWith(t, draft(profile, job, match, async () => output(), []), 'unconfigured')
  await rejectsWith(t, create({ renderer: () => Buffer.from('%PDF-1.7\nx\n') }).draft(profile, job, match, async () => output(), []), 'invalid-artifacts-root')
  const kit = await draft(profile, job, match, async () => output(), [], {
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\ndirect\n')
  })
  assert.equal(kit['job-id'], job.id)
})

test('rejects non-draft matches, invalid renderer output and malformed model output', async t => {
  const root = await tempRoot(t)
  const drafting = create({
    artifactsRoot: root,
    renderer: () => Buffer.from('%PDF-1.7\nvalid\n')
  })
  await rejectsWith(t, drafting.draft(profile, job, { ...match, decision: 'hold' }, async () => output(), []), 'match-not-draft')
  await rejectsWith(t, drafting.draft(profile, job, { ...match, 'resume-id': 'missing' }, async () => output(), []), 'invalid-resume')
  await rejectsWith(t, drafting.draft(profile, job, match, async () => ({ resume: 'nope' }), []), 'invalid-model-output')
  await rejectsWith(t, drafting.draft(profile, job, match, async () => output(), 'feedback'), 'invalid-feedback')

  const badRenderers = [
    () => Buffer.alloc(0),
    () => Buffer.from('not a pdf'),
    () => 'not bytes'
  ]
  for (const renderer of badRenderers) {
    const bad = create({ artifactsRoot: root, renderer })
    await rejectsWith(t, bad.draft(profile, job, match, async () => output(), []), 'invalid-renderer-output')
  }
})
