import test from 'node:test'
import assert from 'node:assert/strict'
import {preferences,select,parseYaml} from './preferences.ts'
const yaml=`
target-roles:
  - Software Engineer
  - Rust Developer
locations: [India, Remote]
work-preference: [remote, hybrid]
employment-types: [full-time]
experience-level: [entry-level, mid-level]
excluded-companies: [Do Not Apply]
excluded-keywords: [sales, intern]
minimum-compensation:
  annual: 100000
  currency: INR
visa-sponsorship:
  required: true
daily-application-limit: 12
`
const job={company:'Acme',title:'Software Engineer, Storage',location:'Delhi, India',description:'Build storage systems.',employmentType:'full_time',workplaceType:'hybrid'}
test('local safe YAML parser, hard exclusions and explicit unknown requirements',()=>{
  const p=preferences(parseYaml(yaml))
  assert.equal(p.limit,12)
  const result=select(p,job)
  assert.ok(result.includes('compensation'))
  assert.ok(result.includes('sponsorship'))
  for(const change of [{company:'Do Not Apply'},{title:'Sales Software Engineer'},{title:'Senior Software Engineer'},
    {location:'Tokyo'},{workplaceType:'onsite'},{employmentType:'contract'},{salary:{max:99999,currency:'INR'}},
    {description:'We cannot provide visa sponsorship.'},{title:'Other'}]){
    assert.equal(select(p,{...job,...change}),null,JSON.stringify(change))
  }
  assert.ok(select(p,{...job,title:'Internal Software Engineer'}))
})
test('malformed preferences never broaden scope or exceed the daily cap',()=>{
  const raw=parseYaml(yaml)
  assert.equal(preferences({...raw,'daily-application-limit':25}).limit,15)
  assert.equal(preferences({...raw,'daily-application-limit':5}).limit,5)
  for(const change of [{'target-roles':[]},{locations:{}},{'daily-application-limit':-1},{'visa-sponsorship':{required:'sometimes'}}])
    assert.throws(()=>preferences({...raw,...change}))
  assert.throws(()=>parseYaml('x: !ruby/object:File {}'))
})
