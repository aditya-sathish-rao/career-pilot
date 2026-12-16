import test from 'node:test'
import assert from 'node:assert/strict'
import { parse, ready, tasks } from './brief.mjs'

test('initial assignments and integration gates', () => {
  assert.equal(tasks.size, 39)
  assert.equal(ready([]).length, 30)
  assert.ok(!ready(['W1-M','W2-R']).includes('W3-I'))
  assert.ok(ready(['W1-M','W2-R','W3-B']).includes('W3-I'))
  assert.deepEqual(ready([...tasks.keys()]), [])
})
test('bad dispatch graphs fail before assignment', () => {
  const row = (id,path,dep) => '| '+id+' | '+path+' | '+dep+' | run | check |'
  const first = row('W1-A','a/b','W1-B')
  assert.throws(() => parse(first), /Unknown/)
  assert.throws(() => parse(first+'\n'+row('W1-B','a/c','W1-A')), /Cycle/)
  assert.throws(() => parse(first+'\n'+row('W1-B','a/b/c','-')), /Overlap/)
})
test('unknown and incomplete base rejected', () => {
  assert.throws(() => ready(['W9-X']), /Unknown/)
  assert.throws(() => ready(['W3-I']), /Missing/)
})
