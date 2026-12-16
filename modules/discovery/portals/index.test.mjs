import test from 'node:test'
import assert from 'node:assert/strict'
import {boardKey,covered,proposeBoard} from './index.ts'
const board={provider:'greenhouse','board-id':'luna',company:'Luna',verified:true,aliases:['Moon'],url:'https://boards.greenhouse.io/luna/jobs/1'}
test('exact successful coverage includes empty boards only',()=>{
  const key=boardKey('job-boards.greenhouse.io','Luna')
  assert.equal(key,'greenhouse:luna')
  const results={[key]:'success'}
  assert.equal(covered(key,results),true)
  for(const other of ['greenhouse:sol','lever:luna',undefined]) assert.equal(covered(other,results),false)
  for(const status of ['failed','unsupported',undefined]) assert.equal(covered(key,{[key]:status}),false)
})
test('one verified board only, preserve aliases and exclusions',()=>{
  const first=proposeBoard(board,[],[])
  assert.equal(first.key,'greenhouse:luna')
  assert.equal(proposeBoard({...board,url:board.url+'2'},[first],[]),undefined)
  assert.equal(proposeBoard(board,[],[' moon ']),undefined)
  assert.equal(proposeBoard(board,[{name:'Manual',careers_url:'https://job-boards.greenhouse.io/luna'}],[]),undefined)
  for(const change of [{verified:false},{provider:'custom'},{url:'https://boards.greenhouse.io/sol/jobs/1'}])
    assert.equal(proposeBoard({...board,...change},[],[]),undefined)
})
test('Career-Ops resolver vendor gh and canonical provider agree',()=>{
  assert.equal(boardKey('gh','Luna'),'greenhouse:luna')
  assert.equal(boardKey('fake','Luna'),undefined)
})
