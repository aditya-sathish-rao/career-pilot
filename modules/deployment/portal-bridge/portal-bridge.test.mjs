import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {planAppend, appendPortalFile} from './index.ts'

const sha = text => createHash('sha256').update(text).digest('hex')

const original = 'tracked_companies:\n' +
  '  - name: Example Labs\n' +
  '    careers_url: https://example.invalid\n'
const candidate = {name: 'Luna Labs', provider: 'lever', careers_url: 'https://jobs.lever.co/luna'}
const addition = '  - name: "Luna Labs"\n' +
  '    provider: lever\n' +
  '    careers_url: "https://jobs.lever.co/luna"\n' +
  '    enabled: true\n'

function fakeFs(files) {
  const store = new Map(Object.entries(files))
  const writes = []
  return {
    store, writes,
    readFile: path => {
      if (!store.has(path)) throw new Error('missing')
      return store.get(path)
    },
    writeFile: (path, text) => { writes.push([path, text]); store.set(path, text) },
  }
}

test('C1 valid addition returns plan, exact after text and rollback snapshot', () => {
  const plan = planAppend({original, candidate})
  assert.equal(plan.status, 'added')
  assert.equal(plan.changed, true)
  assert.equal(plan.before, original)
  assert.equal(plan.after, original + addition)
  assert.equal(plan.addition, addition)
  assert.deepEqual(plan.issues, [])
  assert.equal(plan.snapshot.before, original)
  assert.equal(plan.snapshot['before-sha256'], sha(original))
  assert.equal(plan.snapshot['after-sha256'], sha(original + addition))
})

test('C1 insertion lands at end of tracked_companies, before the next top-level section', () => {
  const withSection = original + 'exclusions:\n  - Example Labs\n'
  const plan = planAppend({original: withSection, candidate})
  assert.equal(plan.status, 'added')
  assert.equal(plan.after, original + addition + 'exclusions:\n  - Example Labs\n')
})

test('C1 provider alias gh canonicalizes to greenhouse against the pinned hosts', () => {
  const plan = planAppend({original, candidate: {
    name: 'Sol', provider: 'gh', careers_url: 'https://boards.greenhouse.io/sol',
  }})
  assert.equal(plan.status, 'added')
  assert.equal(plan.addition,
    '  - name: "Sol"\n    provider: greenhouse\n' +
    '    careers_url: "https://boards.greenhouse.io/sol"\n    enabled: true\n')
})

test('C2/C4 duplicate by board URL adds nothing and writes nothing; replay is a duplicate', () => {
  const fs = fakeFs({'portals.yml': original})
  const first = appendPortalFile({path: 'portals.yml', candidate, ...fs})
  assert.equal(first.status, 'added')
  assert.deepEqual(fs.writes, [['portals.yml', original + addition]])

  // Replay: same candidate (now via a job URL that canonicalizes to the board) against plan.after.
  const dup = planAppend({original: first.after, candidate: {
    ...candidate, careers_url: 'https://jobs.lever.co/luna/jobs/1',
  }})
  assert.equal(dup.status, 'duplicate')
  assert.equal(dup.changed, false)
  assert.equal(dup.addition, null)
  assert.equal(dup.after, first.after)
  assert.equal(dup.snapshot.before, first.after)
  assert.deepEqual(dup.issues, [])

  const again = appendPortalFile({path: 'portals.yml', candidate, ...fs})
  assert.equal(again.status, 'duplicate')
  assert.equal(fs.writes.length, 1)
  assert.equal(fs.store.get('portals.yml'), original + addition)
})

test('C2 duplicate by provider slug against a quoted existing entry', () => {
  const existing = 'tracked_companies:\n' +
    '  - name: "Luna Labs"\n    provider: lever\n' +
    '    careers_url: "https://jobs.lever.co/luna"\n    enabled: true\n'
  const plan = planAppend({original: existing, candidate})
  assert.equal(plan.status, 'duplicate')
  assert.equal(plan.after, existing)
})

test('C2 duplicate detection decodes single-quoted and commented YAML scalars', () => {
  const cases = [
    "tracked_companies:\n  - name: Luna\n    careers_url: 'https://jobs.lever.co/luna'\n",
    'tracked_companies:\n  - name: Luna\n    careers_url: https://jobs.lever.co/luna # main\n',
    "tracked_companies:\n  - name: 'Luna Labs Inc' # main\n    careers_url: 'https://jobs.lever.co/luna' # board\n",
    'tracked_companies:\n  - name: Luna Labs Inc\n    careers_url: "https://jobs.lever.co/luna" # board\n',
  ]
  for (const existing of cases) {
    const plan = planAppend({original: existing, candidate: {
      name: 'Luna Labs Inc', provider: 'lever', careers_url: 'https://jobs.lever.co/luna',
    }})
    assert.equal(plan.status, 'duplicate', existing)
    assert.equal(plan.changed, false, existing)
    assert.equal(plan.after, existing, existing)
    assert.deepEqual(plan.issues, [], existing)
  }
})

test('C2 duplicate-name also decodes single-quoted and commented names', () => {
  const existing = 'tracked_companies:\n' +
    "  - name: 'Luna Labs' # main\n" +
    '    careers_url: https://jobs.lever.co/other\n'
  const plan = planAppend({original: existing, candidate})
  assert.equal(plan.status, 'invalid')
  assert.ok(plan.issues.includes('duplicate-name'))
  assert.equal(plan.after, existing)
})

test('C3 failed validation retains original bytes and writes nothing (table-driven)', () => {
  const cases = [
    ['unsupported-provider', {...candidate, provider: 'custom'}],
    ['invalid-careers-url', {...candidate, careers_url: 'http://jobs.lever.co/luna'}],
    ['invalid-careers-url', {...candidate, careers_url: 'https://user:pw@jobs.lever.co/luna'}],
    ['invalid-careers-url', {...candidate, careers_url: 'not a url'}],
    ['provider-url-mismatch', {...candidate, careers_url: 'https://jobs.ashbyhq.com/luna'}],
    ['invalid-careers-url', {...candidate, careers_url: 'https://lever.co/luna'}],
    ['invalid-careers-url', {...candidate, provider: 'greenhouse', careers_url: 'https://greenhouse.io/sol'}],
    ['invalid-careers-url', {...candidate, provider: 'ashby', careers_url: 'https://ashbyhq.com/luna'}],
    ['invalid-name', {...candidate, name: '  '}],
    ['invalid-name', {...candidate, name: 'Luna\nLabs'}],
    ['invalid-name', {...candidate, name: 'Luna\x00Labs'}],
    ['invalid-name', {...candidate, name: 'A\u0085B'}],
    ['invalid-name', {...candidate, name: 'A\u2028B'}],
    ['invalid-name', {...candidate, name: 'A\u2029B'}],
    ['invalid-name', {...candidate, name: 'A\ud800B'}],
    ['candidate-extra-field', {...candidate, homepage: 'https://example.invalid'}],
    ['invalid-candidate', {provider: 'lever', careers_url: 'https://jobs.lever.co/luna'}],
    ['invalid-candidate', null],
    ['invalid-candidate', 'Luna Labs'],
    ['invalid-enabled', {...candidate, enabled: 'yes'}],
  ]
  for (const [code, bad] of cases) {
    const fs = fakeFs({'portals.yml': original})
    const plan = appendPortalFile({path: 'portals.yml', candidate: bad, ...fs})
    assert.equal(plan.status, 'invalid', code)
    assert.equal(plan.changed, false, code)
    assert.ok(plan.issues.includes(code), `${code}: got ${plan.issues}`)
    assert.equal(plan.after, original, code)
    assert.equal(plan.snapshot.before, original, code)
    assert.deepEqual(fs.writes, [], code)
    assert.equal(fs.store.get('portals.yml'), original, code)
  }
})

test('C3 malformed originals are invalid and retained byte-for-byte', () => {
  const cases = [
    ['invalid-original', original.replaceAll('\n', '\r\n')],
    ['missing-tracked-companies', 'exclusions:\n  - Example Labs\n'],
    ['multiple-tracked-companies', original + 'tracked_companies:\n'],
    ['unsupported-layout', 'tracked_companies:\n    - name: Example\n'],
    ['unsupported-layout', 'tracked_companies:\n  - name: Example Labs\n\tcareers_url: https://example.invalid\n'],
    ['invalid-original', 'tracked_companies:\n  - name: Example Labs'],
  ]
  for (const [code, badOriginal] of cases) {
    const plan = planAppend({original: badOriginal, candidate})
    assert.equal(plan.status, 'invalid', code)
    assert.equal(plan.changed, false, code)
    assert.equal(plan.after, badOriginal, code)
    assert.ok(plan.issues.includes(code), `${code}: got ${plan.issues}`)
  }
})

test('R1 original entry and scalar forms the decoder cannot decode are held', () => {
  const cases = [
    'tracked_companies:\n - name: Luna Labs\n careers_url: https://jobs.lever.co/other\n',
    'tracked_companies:\n  - "name": Luna Labs\n    careers_url: https://jobs.lever.co/other\n',
    'tracked_companies:\n  - {name: Luna Labs, careers_url: https://jobs.lever.co/other}\n',
    'tracked_companies:\n  - name: Luna Labs\n    careers_url : https://jobs.lever.co/other\n',
    'tracked_companies:\n  - name: Other\n    "careers_url": https://jobs.lever.co/luna\n',
    "tracked_companies:\n  - name: Other\n    careers_url: 'https://jobs.lever.co/luna\n",
    'tracked_companies:\n  - name: Other\n    careers_url: "https://jobs.lever.co/luna\n',
    'tracked_companies:\n  - name: Other\n    careers_url: "https:\\x2f\\x2fjobs.lever.co\\x2fluna"\n',
    'tracked_companies:\n  - name: Other\n    careers_url: "https://jobs.lever.co/luna" junk\n',
  ]
  for (const badOriginal of cases) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
    assert.equal(plan.status, 'invalid', badOriginal)
    assert.equal(plan.changed, false, badOriginal)
    assert.equal(plan.after, badOriginal, badOriginal)
    assert.ok(plan.issues.includes('unsupported-layout'), `${badOriginal}: got ${plan.issues}`)
    assert.deepEqual(fs.writes, [], badOriginal)
  }
})

test('review-1 non-plain YAML scalar syntax is held for both name and careers_url', () => {
  const cases = [
    'tracked_companies:\n  - name: Other\n    careers_url: !!str https://jobs.lever.co/luna\n',
    'tracked_companies:\n  - name: Other\n    careers_url: !str https://jobs.lever.co/luna\n',
    'tracked_companies:\n  - name: Other\n    careers_url: &board https://jobs.lever.co/luna\n',
    'tracked_companies:\n  - name: Other\n    careers_url: *board\n',
    'tracked_companies:\n  - name: Other\n    careers_url: |\n',
    'tracked_companies:\n  - name: Other\n    careers_url: >\n',
    'tracked_companies:\n  - name: Other\n    careers_url: {url: https://jobs.lever.co/luna}\n',
    'tracked_companies:\n  - name: Other\n    careers_url: [https://jobs.lever.co/luna]\n',
    'tracked_companies:\n  - name: !str Luna Labs\n    careers_url: https://jobs.lever.co/other\n',
    'tracked_companies:\n  - name: &luna Luna Labs\n    careers_url: https://jobs.lever.co/other\n',
    'tracked_companies:\n  - name: *luna\n    careers_url: https://jobs.lever.co/other\n',
    'tracked_companies:\n  - name: Luna: Labs\n    careers_url: https://jobs.lever.co/other\n',
  ]
  for (const badOriginal of cases) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
    assert.equal(plan.status, 'invalid', badOriginal)
    assert.equal(plan.changed, false, badOriginal)
    assert.equal(plan.after, badOriginal, badOriginal)
    assert.ok(plan.issues.includes('unsupported-layout'), `${badOriginal}: got ${plan.issues}`)
    assert.deepEqual(fs.writes, [], badOriginal)
  }
})

test('review-2 colon without whitespace is held for entry, field and header forms', () => {
  const cases = [
    ['tracked_companies:# c\n  - name: Example\n    careers_url: https://example.invalid\n', candidate],
    ['tracked_companies:\n  - careers_url:https://jobs.lever.co/luna\n', candidate],
    ['tracked_companies:\n  - name:Luna Labs\n    careers_url: https://jobs.lever.co/other\n', candidate],
    ['tracked_companies:\n  - name: Luna\n    careers_url:https://jobs.lever.co/luna\n', {
      name: 'Sol', provider: 'greenhouse', careers_url: 'https://boards.greenhouse.io/sol',
    }],
  ]
  for (const [badOriginal, candidateForCase] of cases) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate: candidateForCase, ...fs})
    assert.equal(plan.status, 'invalid', badOriginal)
    assert.equal(plan.changed, false, badOriginal)
    assert.equal(plan.after, badOriginal, badOriginal)
    assert.ok(plan.issues.includes('unsupported-layout'), `${badOriginal}: got ${plan.issues}`)
    assert.deepEqual(fs.writes, [], badOriginal)
  }
})

test('review-3 padded existing entry URL still matches the consumer board identity', () => {
  const urls = [
    '"https://jobs.lever.co/luna/jobs/1 "',
    '" https://jobs.lever.co/luna/jobs/1"',
    '"https://jobs.lever.co/luna?utm=1 "',
  ]
  for (const quoted of urls) {
    const existing = 'tracked_companies:\n  - name: Other\n    careers_url: ' + quoted + '\n'
    const plan = planAppend({original: existing, candidate})
    assert.equal(plan.status, 'duplicate', quoted)
    assert.equal(plan.changed, false, quoted)
    assert.equal(plan.after, existing, quoted)
  }
})

test('review-4 malformed tracked_companies headers are held', () => {
  const cases = [
    ['tracked_companies: []\n', ['unsupported-layout']],
    ['tracked_companies: {}\n', ['unsupported-layout']],
    ['tracked_companies: [x]\n', ['unsupported-layout']],
    ['tracked_companies:\t[]\n', ['unsupported-layout']],
    ['tracked_companies:\n  - name: Example\n    careers_url: https://example.invalid\ntracked_companies: []\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
  ]
  for (const [badOriginal, expected] of cases) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
    assert.equal(plan.status, 'invalid', badOriginal)
    assert.equal(plan.changed, false, badOriginal)
    assert.equal(plan.after, badOriginal, badOriginal)
    for (const code of expected) {
      assert.ok(plan.issues.includes(code), `${badOriginal}: ${code}: got ${plan.issues}`)
    }
    assert.deepEqual(fs.writes, [], badOriginal)
  }
})

test('unicode line breaks and non-well-formed strings are held', () => {
  const originals = [
    ['invalid-original', 'tracked_companies:\n  - name: Example\n    careers_url: https://example.invalid\n#\u0085tracked_companies: []\n'],
    ['invalid-original', 'tracked_companies:\n  - name: A\u2028B\n    careers_url: https://example.invalid\n'],
    ['invalid-original', 'tracked_companies:\n  - name: A\u2029B\n    careers_url: https://example.invalid\n'],
    ['invalid-original', 'tracked_companies:\n  - name: A\ud800B\n    careers_url: https://example.invalid\n'],
    ['unsupported-layout', 'tracked_companies:\n  - name: "A\\ud800B"\n    careers_url: https://example.invalid\n'],
    ['unsupported-layout', 'tracked_companies:\n  - name: "A\\ud83d\\ude00B"\n    careers_url: https://example.invalid\n'],
  ]
  for (const [code, badOriginal] of originals) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
    assert.equal(plan.status, 'invalid', code)
    assert.equal(plan.changed, false, code)
    assert.equal(plan.after, badOriginal, code)
    assert.ok(plan.issues.includes(code), `${code}: got ${plan.issues}`)
    assert.deepEqual(fs.writes, [], code)
  }
})

test('review-5 tracked_companies header whitespace variants are held', () => {
  const cases = [
    ['tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\ntracked_companies : []\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
    ['tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\ntracked_companies\t: []\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
    ['tracked_companies : []\n', ['unsupported-layout']],
    ['tracked_companies : []\ntracked_companies:\n  - name: Example\n    careers_url: https://example.invalid\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
  ]
  for (const [badOriginal, expected] of cases) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
    assert.equal(plan.status, 'invalid', badOriginal)
    assert.equal(plan.changed, false, badOriginal)
    assert.equal(plan.after, badOriginal, badOriginal)
    for (const code of expected) {
      assert.ok(plan.issues.includes(code), `${badOriginal}: ${code}: got ${plan.issues}`)
    }
    assert.deepEqual(fs.writes, [], badOriginal)
  }
})

test('review-6 prototype-named providers report unsupported-provider', () => {
  for (const provider of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const fs = fakeFs({'portals.yml': original})
    const plan = appendPortalFile({path: 'portals.yml', candidate: {...candidate, provider}, ...fs})
    assert.equal(plan.status, 'invalid', provider)
    assert.equal(plan.changed, false, provider)
    assert.ok(plan.issues.includes('unsupported-provider'), `${provider}: got ${plan.issues}`)
    assert.ok(!plan.issues.includes('provider-url-mismatch'), `${provider}: got ${plan.issues}`)
    assert.equal(plan.after, original, provider)
    assert.deepEqual(fs.writes, [], provider)
  }
})

test('review-7 structural boundary and equivalent headers are held', () => {
  const cases = [
    ['tracked_companies:\n- name: Other\n careers_url: https://jobs.lever.co/other\n',
      ['unsupported-layout']],
    ['tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\njunk\n',
      ['unsupported-layout']],
    ['tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n"tracked_companies": []\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
    ["tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n'tracked_companies': []\n",
      ['unsupported-layout', 'multiple-tracked-companies']],
    ['tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n\uFEFFtracked_companies: []\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
    ['tracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n? tracked_companies\n',
      ['unsupported-layout', 'multiple-tracked-companies']],
    ['\uFEFFtracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n',
      ['unsupported-layout']],
    ['this is not yaml\ntracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n',
      ['unsupported-layout']],
    ['- item\ntracked_companies:\n  - name: Other\n    careers_url: https://jobs.lever.co/other\n',
      ['unsupported-layout']],
  ]
  for (const [badOriginal, expected] of cases) {
    const fs = fakeFs({'portals.yml': badOriginal})
    const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
    assert.equal(plan.status, 'invalid', badOriginal)
    assert.equal(plan.changed, false, badOriginal)
    assert.equal(plan.after, badOriginal, badOriginal)
    for (const code of expected) {
      assert.ok(plan.issues.includes(code), `${badOriginal}: ${code}: got ${plan.issues}`)
    }
    assert.deepEqual(fs.writes, [], badOriginal)
  }
})

test('C3 a same-name different-board addition is held, not appended', () => {
  const plan = planAppend({original, candidate: {
    name: 'example labs', provider: 'lever', careers_url: 'https://jobs.lever.co/other',
  }})
  assert.equal(plan.status, 'invalid')
  assert.ok(plan.issues.includes('duplicate-name'))
  assert.equal(plan.after, original)
})

test('C2 entries outside the tracked_companies body do not affect planning', () => {
  const other = 'tracked_companies:\n' +
    '  - name: Luna\n' +
    '    careers_url: https://jobs.lever.co/other\n'
  const originalWithPreamble = 'exclusions:\n' +
    '  - name: Luna Labs Inc\n' +
    '  - name: "Luna Labs"\n' +
    '    provider: lever\n' +
    '    careers_url: "https://jobs.lever.co/luna"\n' +
    '    enabled: true\n' +
    other
  const plan = planAppend({original: originalWithPreamble, candidate})
  assert.equal(plan.status, 'added')
  assert.equal(plan.changed, true)
  assert.equal(plan.after, originalWithPreamble.replace(other, other + addition))
})

test('C4 deterministic: identical inputs give identical plans; enabled:false renders literally', () => {
  const input = {original, candidate: {...candidate, enabled: false}}
  const a = planAppend(input)
  const b = planAppend(input)
  assert.deepEqual(a, b)
  assert.equal(a.status, 'added')
  assert.ok(a.addition.endsWith('    enabled: false\n'))
})

test('C3 file helper performs exactly one write with the planned bytes on success', () => {
  const fs = fakeFs({'portals.yml': original})
  const plan = appendPortalFile({path: 'portals.yml', candidate, ...fs})
  assert.equal(plan.status, 'added')
  assert.deepEqual(fs.writes, [['portals.yml', plan.after]])
  assert.equal(fs.store.get('portals.yml'), plan.after)
})

test('malformed top-level arguments throw a coded error', () => {
  assert.throws(() => planAppend(null), error => error.code === 'invalid-options')
  assert.throws(() => planAppend({original: 42, candidate}), error => error.code === 'invalid-options')
  assert.throws(() => appendPortalFile({path: 'portals.yml', candidate}), error => error.code === 'invalid-options')
})
