import test from 'node:test'
import assert from 'node:assert/strict'
import {available} from './index.ts'
test('only native and manual inputs are independent of metered access',()=>{
  assert.equal(available('native'),true)
  for(const channel of ['direct-x','reddit','web','unknown']) assert.equal(available(channel),false)
})
