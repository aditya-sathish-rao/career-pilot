import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocal, match } from '../matching/index.ts'
import { create } from './index.ts'
import fixture from '../../fixtures/rust.json' with { type: 'json' }

function ollamaResponse(content) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { message: { role: 'assistant', content: JSON.stringify(content) } }
    }
  }
}

test('match and draft share one createLocal instance with Ollama structured output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'career-pilot-local-integration-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls = []
  const local = createLocal({
    model: 'qwen3.5:4b',
    endpoint: 'http://127.0.0.1:11434',
    timeoutMs: 1000,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ url, init, body })
      if (Array.isArray(body.format?.required) && body.format.required.includes('decision')) {
        return ollamaResponse({
          decision: 'draft',
          reason: 'Personal Rust project evidence matches.',
          'resume-id': 'backend',
          'evidence-ids': ['p1']
        })
      }
      return ollamaResponse({
        resume: [{ text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }],
        letter: [{ text: 'I built a personal HTTP server using Rust and Tokio for Example Labs.', 'evidence-ids': ['p1'] }],
        answers: []
      })
    }
  })

  const matchResult = await match(fixture.profile, fixture.jobs[0], local)
  assert.deepEqual(matchResult, {
    decision: 'draft',
    reason: 'Personal Rust project evidence matches.',
    'resume-id': 'backend',
    'evidence-ids': ['p1']
  })

  const pdfBytes = Buffer.from('%PDF-1.7\ncross-module local draft\n')
  const drafting = create({
    artifactsRoot: root,
    renderer: () => pdfBytes,
    questions: ['Why are you interested?'],
    voiceSamples: { cv: ['Shipped small tools carefully.'], letter: ['Dear hiring team.'] }
  })
  const kit = await drafting.draft(
    fixture.profile,
    fixture.jobs[0],
    matchResult,
    local,
    ['Keep the letter grounded.']
  )
  assert.equal(kit['job-id'], 'demo:1')
  assert.equal(kit['pdf-sha256'], createHash('sha256').update(pdfBytes).digest('hex'))
  assert.deepEqual(kit.resume, [
    { text: 'Built a personal HTTP server using Rust and Tokio.', 'evidence-ids': ['p1'] }
  ])
  assert.deepEqual(kit.answers, [{ question: 'Why are you interested?', answer: null }])

  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.url, 'http://127.0.0.1:11434/api/chat')
    assert.equal(call.init.method, 'POST')
    assert.equal(call.init.headers['content-type'], 'application/json')
    assert.equal(call.body.model, 'qwen3.5:4b')
    assert.equal(call.body.stream, false)
    assert.ok(call.body.messages.some(message => message.role === 'system'))
    assert.ok(call.body.messages.some(message => message.role === 'user'))
  }

  const [matchCall, draftCall] = calls
  assert.deepEqual(matchCall.body.format.required, ['decision', 'reason', 'resume-id', 'evidence-ids'])
  assert.equal(draftCall.body.format.type, 'object')
  assert.deepEqual(draftCall.body.format.required, ['resume', 'letter', 'answers'])
  assert.ok(draftCall.body.format.properties.resume)
  assert.ok(draftCall.body.format.properties.letter)
  assert.ok(draftCall.body.format.properties.answers)
  const draftUser = draftCall.body.messages.find(message => message.role === 'user')
  assert.match(draftUser.content, /Career-Ops writing guidance/)
  assert.match(draftUser.content, /Built a personal HTTP server using Rust and Tokio/)
  assert.match(draftUser.content, /Keep the letter grounded/)
  assert.match(draftUser.content, /Why are you interested\?/)
  assert.match(draftUser.content, /Shipped small tools carefully/)
})
