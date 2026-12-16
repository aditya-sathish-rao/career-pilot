import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactPath, create, publishKit, renderKit } from './index.ts'

const pdfBytes = Buffer.from('%PDF-1.7\nsynthetic resume bytes\n%%EOF\n')

const draft = {
  'job-id': 'job:synthetic-1',
  resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }],
  letter: [{ text: 'I built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['e1'] }],
  answers: [{ question: 'Why this role?', answer: { text: 'I want to maintain HTTP services.', 'evidence-ids': ['e1'] } }]
}

function extractedFor(d) {
  const parts = [...d.resume.map(c => c.text), ...d.letter.map(c => c.text), ...d.answers.filter(a => a.answer).map(a => a.answer.text)]
  return parts.join('\n')
}

function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'career-pilot-render-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

// C1: injected renderer -> ready with bytes, extracted text, exact sha256
test('C1 renderKit returns ready with PDF bytes, extracted text and exact sha256', async () => {
  const calls = []
  const renderer = async (input) => {
    calls.push(input)
    return { pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] }
  }
  const result = await renderKit(draft, renderer)
  assert.equal(result.status, 'ready')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], draft)
  assert.deepEqual(Buffer.from(result.pdfBytes), pdfBytes)
  assert.equal(result.extractedText, extractedFor(draft))
  assert.equal(result.kit['job-id'], 'job:synthetic-1')
  assert.equal(result.kit['pdf-sha256'], sha(pdfBytes))
  assert.deepEqual(result.kit.resume, draft.resume)
  assert.deepEqual(result.kit.letter, draft.letter)
  assert.deepEqual(result.kit.answers, draft.answers)
  // renderer cannot mutate the kit through the input it received
  calls[0].resume[0].text = 'mutated by renderer'
  assert.equal(result.kit.resume[0].text, draft.resume[0].text)
})

// C2: overflow / extraction mismatch / missing glyphs hold (table-driven)
const holdCases = [
  {
    name: 'layout overflow',
    output: (d) => ({ pdfBytes, extractedText: extractedFor(d), overflow: true, missingGlyphs: [] }),
    code: 'layout-overflow'
  },
  {
    name: 'extraction mismatch',
    output: (d) => ({ pdfBytes, extractedText: 'Completely different text.', overflow: false, missingGlyphs: [] }),
    code: 'extraction-mismatch'
  },
  {
    name: 'missing glyphs reported by renderer',
    output: (d) => ({ pdfBytes, extractedText: extractedFor(d), overflow: false, missingGlyphs: ['U+4E2D'] }),
    code: 'missing-glyphs'
  },
  {
    name: 'missing glyph replacement character in extracted text',
    output: (d) => ({ pdfBytes, extractedText: extractedFor(d).replace('Rust', '\uFFFD'), overflow: false, missingGlyphs: [] }),
    code: 'missing-glyphs'
  }
]

for (const { name, output, code } of holdCases) {
  test(`C2 hold on ${name}`, async (t) => {
    const root = await tempRoot(t)
    const renderer = async (input) => output(input)
    const result = await renderKit(draft, renderer)
    assert.equal(result.status, 'held')
    assert.equal(result.code, code)
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0)
    assert.equal(result.kit, undefined)
    assert.equal(result.pdfBytes, undefined)
    // a held result can never be published as an approved artifact
    await assert.rejects(() => publishKit(result, root))
    assert.deepEqual(await readdir(root).catch(() => []), [])
  })
}

// extraction tolerates whitespace / line-break differences from PDF extraction
test('extracted text with different line breaks still matches', async () => {
  const renderer = async (input) => ({
    pdfBytes,
    extractedText: extractedFor(input).replaceAll(' ', '  \n '),
    overflow: false,
    missingGlyphs: []
  })
  const result = await renderKit(draft, renderer)
  assert.equal(result.status, 'ready')
})

// C3: deterministic replay, no volatile timestamps
test('C3 replay is deterministic and kit carries no timestamps', async () => {
  const renderer = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })
  const first = await renderKit(draft, renderer)
  const second = await renderKit(draft, renderer)
  assert.equal(first.status, 'ready')
  assert.deepEqual(second.kit, first.kit)
  assert.equal(second.kit['pdf-sha256'], first.kit['pdf-sha256'])
  assert.deepEqual(Buffer.from(second.pdfBytes), Buffer.from(first.pdfBytes))
  assert.deepEqual(Object.keys(first.kit).sort(), ['answers', 'job-id', 'letter', 'pdf-sha256', 'resume'])
})

// C3: publish is private, atomic-looking, idempotent; failure never mutates approved artifact
test('C3 publishKit persists privately and replay does not rewrite', async (t) => {
  const root = await tempRoot(t)
  const renderer = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })
  const ready = await renderKit(draft, renderer)
  const published = await publishKit(ready, root)
  assert.equal(published['pdf-sha256'], sha(pdfBytes))
  assert.equal(published['job-id'], 'job:synthetic-1')
  assert.equal(published.path, artifactPath(root, 'job:synthetic-1', sha(pdfBytes)))
  assert.deepEqual(await readFile(published.path), pdfBytes)
  assert.equal((await stat(published.path)).mode & 0o777, 0o600)
  assert.equal((await stat(join(root, sha('job:synthetic-1')))).mode & 0o777, 0o700)
  const before = await stat(published.path)

  // idempotent replay: same publish again, same path, bytes unchanged
  const again = await publishKit(ready, root)
  assert.equal(again.path, published.path)
  assert.deepEqual(await readFile(published.path), pdfBytes)
  assert.equal((await stat(published.path)).mtimeMs, before.mtimeMs)
  // no staging temp files left behind
  const entries = await readdir(join(root, sha('job:synthetic-1')))
  assert.deepEqual(entries, [sha(pdfBytes) + '.pdf'])

  // a later rendering failure must not mutate the approved artifact
  const failing = await renderKit(draft, async () => { throw new Error('renderer exploded') })
  assert.equal(failing.status, 'held')
  assert.equal(failing.code, 'renderer-failure')
  await assert.rejects(() => publishKit(failing, root))
  assert.deepEqual(await readFile(published.path), pdfBytes)
  assert.equal((await stat(published.path)).mtimeMs, before.mtimeMs)
})

test('duplicate evidence-ids are preserved through resume, letter and answers', async () => {
  const dupDraft = {
    'job-id': 'job:dups',
    resume: [{ text: 'Resume claim.', 'evidence-ids': ['e1', 'e1', 'e2'] }],
    letter: [{ text: 'Letter claim.', 'evidence-ids': ['e3', 'e3'] }],
    answers: [{ question: 'Why?', answer: { text: 'Answer claim.', 'evidence-ids': ['e4', 'e4'] } }]
  }
  let seen
  const renderer = async (input) => {
    seen = input
    return { pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] }
  }
  const result = await renderKit(dupDraft, renderer)
  assert.equal(result.status, 'ready')
  assert.deepEqual(seen.resume[0]['evidence-ids'], ['e1', 'e1', 'e2'])
  assert.deepEqual(seen.letter[0]['evidence-ids'], ['e3', 'e3'])
  assert.deepEqual(seen.answers[0].answer['evidence-ids'], ['e4', 'e4'])
  assert.deepEqual(result.kit.resume[0]['evidence-ids'], ['e1', 'e1', 'e2'])
  assert.deepEqual(result.kit.letter[0]['evidence-ids'], ['e3', 'e3'])
  assert.deepEqual(result.kit.answers[0].answer['evidence-ids'], ['e4', 'e4'])
})

test('publishKit publishes at the path returned by artifactPath', async (t) => {
  const root = await tempRoot(t)
  const renderer = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })
  const ready = await renderKit(draft, renderer)
  const published = await publishKit(ready, root)
  const expected = artifactPath(root, draft['job-id'], sha(pdfBytes))
  assert.equal(published.path, expected)
  assert.deepEqual(await readFile(expected), pdfBytes)
})

test('publishKit rejects a relative artifactsRoot', async () => {
  const renderer = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })
  const ready = await renderKit(draft, renderer)
  await assert.rejects(() => publishKit(ready, 'relative/root'), /invalid-artifacts-root/)
})

test('publishKit maps filesystem EEXIST to artifact-persist-failed', async (t) => {
  const root = await tempRoot(t)
  const renderer = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })
  const ready = await renderKit(draft, renderer)
  const jobKey = createHash('sha256').update('job:synthetic-1', 'utf8').digest('hex')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(root, jobKey), 'blocking file')
  await assert.rejects(() => publishKit(ready, root), /artifact-persist-failed/)
})

test('publishKit refuses to overwrite an existing artifact with different bytes', async (t) => {
  const root = await tempRoot(t)
  const renderer = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })
  const ready = await renderKit(draft, renderer)
  const published = await publishKit(ready, root)
  // simulate a tampered/corrupt artifact at the published path
  const tampered = Buffer.from('%PDF-1.7\ntampered bytes\n%%EOF\n')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(published.path, tampered)
  await assert.rejects(() => publishKit(ready, root), /artifact-conflict/)
  assert.deepEqual(await readFile(published.path), tampered)
})

test('claim text rejects C1 controls but allows tab, LF and CR', async () => {
  const good = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })

  const c1Draft = { ...draft, resume: [{ text: 'C1 \u0080 control', 'evidence-ids': ['e1'] }] }
  const c1Result = await renderKit(c1Draft, good)
  assert.deepEqual([c1Result.status, c1Result.code], ['held', 'invalid-draft'])

  for (const whitespace of ['\t', '\n', '\r']) {
    const wsDraft = { ...draft, resume: [{ text: `allowed${whitespace}whitespace`, 'evidence-ids': ['e1'] }] }
    const wsResult = await renderKit(wsDraft, good)
    assert.equal(wsResult.status, 'ready', `whitespace U+${whitespace.codePointAt(0).toString(16).toUpperCase()} should be allowed`)
  }
})

test('invalid draft, renderer failure and invalid renderer output all hold without a kit', async () => {
  const good = async (input) => ({ pdfBytes, extractedText: extractedFor(input), overflow: false, missingGlyphs: [] })

  const invalidDraft = await renderKit({ 'job-id': '', resume: [], letter: [], answers: [] }, good)
  assert.deepEqual([invalidDraft.status, invalidDraft.code], ['held', 'invalid-draft'])

  const noRenderer = await renderKit(draft, null)
  assert.deepEqual([noRenderer.status, noRenderer.code], ['held', 'invalid-renderer-output'])

  const notPdf = await renderKit(draft, async (input) => ({ pdfBytes: Buffer.from('not a pdf'), extractedText: extractedFor(input), overflow: false, missingGlyphs: [] }))
  assert.deepEqual([notPdf.status, notPdf.code], ['held', 'invalid-renderer-output'])

  const emptyPdf = await renderKit(draft, async (input) => ({ pdfBytes: new Uint8Array(0), extractedText: extractedFor(input), overflow: false, missingGlyphs: [] }))
  assert.deepEqual([emptyPdf.status, emptyPdf.code], ['held', 'invalid-renderer-output'])

  const badOutput = await renderKit(draft, async () => ({ pdfBytes, extractedText: 42 }))
  assert.deepEqual([badOutput.status, badOutput.code], ['held', 'invalid-renderer-output'])

  const threw = await renderKit(draft, async () => { throw new Error('boom') })
  assert.deepEqual([threw.status, threw.code], ['held', 'renderer-failure'])
})

test('create() binds an injected renderer and fails closed without one', async () => {
  const bound = create({ renderer: async (input) => ({ pdfBytes, extractedText: extractedFor(input) }) })
  const result = await bound.renderKit(draft)
  assert.equal(result.status, 'ready')
  assert.throws(() => create({}), /unconfigured/)
  assert.throws(() => create(), /unconfigured/)
})

test('artifactPath is deterministic and rejects bad inputs', () => {
  const root = join(tmpdir(), 'synthetic-root')
  assert.equal(artifactPath(root, 'job:1', sha(pdfBytes)), join(root, sha('job:1'), sha(pdfBytes) + '.pdf'))
  assert.throws(() => artifactPath('relative/root', 'job:1', sha(pdfBytes)))
  assert.throws(() => artifactPath(root, '', sha(pdfBytes)))
  assert.throws(() => artifactPath(root, 'job:1', 'not-a-hash'))
})
