import test from 'node:test'
import assert from 'node:assert/strict'
import {match, createLocal} from './index.ts'
import fixture from '../../fixtures/rust.json' with {type:'json'}

const {profile, jobs} = fixture
const requestShape = {prompt:'Return JSON.', schema:{type:'object'}}

function rejectsCode(promise, code) {
  return assert.rejects(promise, error => {
    assert.equal(error.code, code)
    return true
  })
}

function throwsCode(fn, code) {
  return assert.throws(fn, error => {
    assert.equal(error.code, code)
    return true
  })
}

function ollamaResponse(content) {
  return {
    ok:true,
    status:200,
    async json() {
      return {message:{role:'assistant', content:JSON.stringify(content)}}
    }
  }
}

test('fixture outcomes: draft, hold and hard exclusion skip before inference', async () => {
  const draftCalls = []
  const draft = await match(profile, jobs[0], async (task, input) => {
    draftCalls.push({task, input})
    return {decision:'draft', reason:'Personal Rust project evidence matches.', 'resume-id':'backend', 'evidence-ids':['p1']}
  })
  assert.deepEqual(draft, {
    decision:'draft',
    reason:'Personal Rust project evidence matches.',
    'resume-id':'backend',
    'evidence-ids':['p1']
  })
  assert.equal(draftCalls.length, 1)
  assert.equal(draftCalls[0].task, 'match')
  const sent = JSON.stringify(draftCalls[0].input)
  assert.match(sent, /demo:1/)
  assert.match(sent, /p1/)
  assert.match(sent, /backend/)

  const hold = await match(profile, jobs[1], async () => ({
    decision:'hold',
    reason:'Professional Rust experience is required.',
    'resume-id':null,
    'evidence-ids':[]
  }))
  assert.equal(hold.decision, 'hold')
  assert.match(hold.reason, /Professional Rust/)

  let exclusionCalls = 0
  const skip = await match(profile, jobs[2], async () => {
    exclusionCalls += 1
    throw new Error('model must not run for hard exclusions')
  })
  assert.deepEqual(skip, {
    decision:'skip',
    reason:'excluded-company',
    'resume-id':null,
    'evidence-ids':[]
  })
  assert.equal(exclusionCalls, 0)

  const excludedTitle = {...jobs[0], id:'demo:4', title:'Principal Rust Developer'}
  const titleSkip = await match(profile, excludedTitle, async () => {
    exclusionCalls += 1
    throw new Error('model must not run for hard exclusions')
  })
  assert.equal(titleSkip.decision, 'skip')
  assert.equal(titleSkip.reason, 'excluded-title')
  assert.equal(exclusionCalls, 0)
})

test('match request contains only eligible resumes and verified evidence', async () => {
  const isolatedProfile = structuredClone(profile)
  isolatedProfile.evidence.push(
    {id:'p2', level:'professional', text:'DISABLED_SKILL_EVIDENCE'},
    {id:'p3', level:'project', text:'UNREFERENCED_EVIDENCE'}
  )
  isolatedProfile.resumes.other = ['p2']
  isolatedProfile.skills.push({
    name:'Go',
    enabled:false,
    titles:['Go Developer'],
    keywords:['Go'],
    'evidence-ids':['p2'],
    'resume-id':'other'
  })
  let captured
  const result = await match(isolatedProfile, jobs[0], async (task, input) => {
    captured = JSON.stringify(JSON.parse(input.prompt))
    return {decision:'draft', reason:'Rust project fits.', 'resume-id':'backend', 'evidence-ids':['p1']}
  })
  assert.equal(result.decision, 'draft')
  assert.doesNotMatch(captured, /DISABLED_SKILL_EVIDENCE/)
  assert.doesNotMatch(captured, /UNREFERENCED_EVIDENCE/)
  assert.doesNotMatch(captured, /"other"/)
  assert.doesNotMatch(captured, /"p2"/)
  assert.match(captured, /"p1"/)
})

test('invalid resume, invented evidence and malformed output hold', async () => {
  const invalidResume = await match(profile, jobs[0], async () => ({
    decision:'draft',
    reason:'Claims a resume that does not exist.',
    'resume-id':'missing-resume',
    'evidence-ids':['p1']
  }))
  assert.equal(invalidResume.decision, 'hold')
  assert.equal(invalidResume['resume-id'], null)
  assert.deepEqual(invalidResume['evidence-ids'], [])

  const inventedEvidence = await match(profile, jobs[0], async () => ({
    decision:'draft',
    reason:'Cites an invented evidence id.',
    'resume-id':'backend',
    'evidence-ids':['p1', 'invented-evidence']
  }))
  assert.equal(inventedEvidence.decision, 'hold')
  assert.equal(inventedEvidence['resume-id'], null)
  assert.deepEqual(inventedEvidence['evidence-ids'], [])

  for (const malformed of [null, 'draft', {decision:'maybe', reason:'x', 'resume-id':null, 'evidence-ids':[]}, {decision:'draft', reason:'', 'resume-id':'backend', 'evidence-ids':['p1']}, {decision:'draft', reason:'x', 'resume-id':'backend', 'evidence-ids':'p1'}]) {
    const result = await match(profile, jobs[0], async () => malformed)
    assert.equal(result.decision, 'hold')
    assert.equal(result['resume-id'], null)
    assert.deepEqual(result['evidence-ids'], [])
  }
})

test('project experience cannot be promoted to professional', async () => {
  const promoted = await match(profile, jobs[1], async () => ({
    decision:'draft',
    reason:'Treats the personal project as five years of professional Rust.',
    'resume-id':'backend',
    'evidence-ids':['p1']
  }))
  assert.equal(promoted.decision, 'hold')
  assert.equal(promoted['resume-id'], null)
  assert.deepEqual(promoted['evidence-ids'], [])

  const supportedProfile = structuredClone(profile)
  supportedProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional Rust services.'})
  supportedProfile.resumes.backend.push('p2')
  const supported = await match(supportedProfile, jobs[1], async () => ({
    decision:'draft',
    reason:'Verified professional Rust evidence satisfies the requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(supported.decision, 'draft')
  assert.equal(supported['resume-id'], 'backend')
  assert.deepEqual(supported['evidence-ids'], ['p2'])
})

test('unrelated professional evidence cannot satisfy a mandatory professional requirement', async () => {
  const unrelatedProfile = structuredClone(profile)
  unrelatedProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional pastry baking at a restaurant.'})
  unrelatedProfile.resumes.backend.push('p2')
  const unrelated = await match(unrelatedProfile, jobs[1], async () => ({
    decision:'draft',
    reason:'Cites unrelated professional work.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(unrelated.decision, 'hold')
  assert.equal(unrelated.reason, 'uncertain-mandatory-requirement')
  assert.equal(unrelated['resume-id'], null)
  assert.deepEqual(unrelated['evidence-ids'], [])

  const mixedProfile = structuredClone(profile)
  mixedProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Professional bookkeeping for a local bakery.'}
  )
  mixedProfile.resumes.backend.push('p2', 'p3')
  const mixedUnrelated = await match(mixedProfile, jobs[1], async () => ({
    decision:'draft',
    reason:'Cites only unrelated professional evidence.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(mixedUnrelated.decision, 'hold')
  assert.equal(mixedUnrelated.reason, 'uncertain-mandatory-requirement')

  const mixedRelevant = await match(mixedProfile, jobs[1], async () => ({
    decision:'draft',
    reason:'Cites relevant professional Rust evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(mixedRelevant.decision, 'draft')
  assert.equal(mixedRelevant['resume-id'], 'backend')
  assert.deepEqual(mixedRelevant['evidence-ids'], ['p2', 'p3'])

  const matchedSkillProfile = structuredClone(profile)
  matchedSkillProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional Rust services.'})
  matchedSkillProfile.resumes.backend.push('p2')
  const genericRequirement = {...jobs[1], id:'demo:5', description:'Requires five years of professional experience.'}
  const viaMatchedSkill = await match(matchedSkillProfile, genericRequirement, async () => ({
    decision:'draft',
    reason:'Matched Systems Engineer skill keywords include Rust.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(viaMatchedSkill.decision, 'hold')
  assert.equal(viaMatchedSkill.reason, 'uncertain-mandatory-requirement')
  assert.equal(viaMatchedSkill['resume-id'], null)
  assert.deepEqual(viaMatchedSkill['evidence-ids'], [])
})

test('unrelated professional evidence sharing boilerplate terms cannot satisfy a mandatory requirement', async () => {
  const systemsProfile = structuredClone(profile)
  systemsProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional systems administration at a logistics company.'})
  systemsProfile.resumes.backend.push('p2')
  const systems = await match(systemsProfile, jobs[1], async () => ({
    decision:'draft',
    reason:'Cites systems administration instead of Rust.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(systems.decision, 'hold')
  assert.equal(systems.reason, 'uncertain-mandatory-requirement')
  assert.equal(systems['resume-id'], null)
  assert.deepEqual(systems['evidence-ids'], [])

  const boilerplateProfile = structuredClone(profile)
  boilerplateProfile.evidence.push({id:'p3', level:'professional', text:'Led a customer project team and owned product data profile work.'})
  boilerplateProfile.resumes.backend.push('p3')
  const boilerplate = await match(boilerplateProfile, jobs[1], async () => ({
    decision:'draft',
    reason:'Cites generic project and data work.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(boilerplate.decision, 'hold')
  assert.equal(boilerplate.reason, 'uncertain-mandatory-requirement')
})

test('generic requirement without technology terms holds closed for every professional skill', async () => {
  const genericProfile = structuredClone(profile)
  genericProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional Rust services.'})
  genericProfile.resumes.backend.push('p2')
  const generic = {...jobs[1], id:'demo:6', title:'Developer', description:'Requires five years of professional experience.'}
  const result = await match(genericProfile, generic, async () => ({
    decision:'draft',
    reason:'Cites professional Rust evidence for a generic requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(result.decision, 'hold')
  assert.equal(result.reason, 'uncertain-mandatory-requirement')
})

test('mandatory requirement with no meaningful terms fails closed', async () => {
  const emptyVocabularyProfile = structuredClone(profile)
  emptyVocabularyProfile.skills[0].name = 'Software Engineering'
  emptyVocabularyProfile.skills[0].keywords = ['Software Engineering']
  emptyVocabularyProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional pastry baking at a restaurant.'})
  emptyVocabularyProfile.resumes.backend.push('p2')
  const generic = {...jobs[1], id:'demo:7', title:'Developer', description:'Requires five years of professional experience.'}
  const result = await match(emptyVocabularyProfile, generic, async () => ({
    decision:'draft',
    reason:'Cites unrelated professional work for a generic requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(result.decision, 'hold')
  assert.equal(result.reason, 'uncertain-mandatory-requirement')
})

test('job technology terms drive relevance instead of generic listing prose', async () => {
  const proseProfile = structuredClone(profile)
  proseProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional customer communication and documentation skills.'})
  proseProfile.resumes.backend.push('p2')
  const infrastructure = {
    ...jobs[1],
    id:'demo:8',
    title:'Infrastructure Engineer',
    description:'Requires five years of professional Kubernetes. Strong communication and documentation skills.'
  }
  const proseOnly = await match(proseProfile, infrastructure, async () => ({
    decision:'draft',
    reason:'Cites generic communication and documentation skills.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(proseOnly.decision, 'hold')
  assert.equal(proseOnly.reason, 'uncertain-mandatory-requirement')

  const kubernetesProfile = structuredClone(profile)
  kubernetesProfile.skills.push({
    name:'Kubernetes', enabled:true, titles:['Kubernetes Engineer'], keywords:['Kubernetes'],
    'evidence-ids':['p3'], 'resume-id':'backend'
  })
  kubernetesProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional customer communication and documentation skills.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes operations.'}
  )
  kubernetesProfile.resumes.backend.push('p2', 'p3')
  const proseRejected = await match(kubernetesProfile, infrastructure, async () => ({
    decision:'draft',
    reason:'Cites generic prose instead of Kubernetes.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(proseRejected.decision, 'hold')
  const kubernetesAccepted = await match(kubernetesProfile, infrastructure, async () => ({
    decision:'draft',
    reason:'Cites verified professional Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(kubernetesAccepted.decision, 'draft')
  assert.deepEqual(kubernetesAccepted['evidence-ids'], ['p3'])

  const titleMatched = {
    ...infrastructure,
    id:'demo:9',
    title:'Systems Engineer',
    description:'Requires five years of professional Kubernetes.'
  }
  const rustProfessionalProfile = structuredClone(profile)
  rustProfessionalProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional Rust services.'})
  rustProfessionalProfile.resumes.backend.push('p2')
  const rustOnly = await match(rustProfessionalProfile, titleMatched, async () => ({
    decision:'draft',
    reason:'Cites Rust because the title matches the Rust skill.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(rustOnly.decision, 'hold')
  const kubernetesTitle = await match(kubernetesProfile, titleMatched, async () => ({
    decision:'draft',
    reason:'Cites verified professional Kubernetes evidence despite matching skill title.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(kubernetesTitle.decision, 'draft')
})

test('numeric and generic prose tokens do not satisfy mandatory professional requirements', async () => {
  const unrelatedProfile = structuredClone(profile)
  unrelatedProfile.evidence.push(
    {id:'p2', level:'professional', text:'5+ years of professional experience in bakery operations.'},
    {id:'p3', level:'professional', text:'Five years of professional experience leading a bakery team.'},
    {id:'p4', level:'professional', text:'Five years of professional experience testing pastry recipes.'},
    {id:'p5', level:'professional', text:'Five years of professional experience on contract at a bakery.'}
  )
  unrelatedProfile.resumes.backend.push('p2', 'p3', 'p4', 'p5')

  const numericJob = {...jobs[1], id:'demo:10', title:'Rust Developer', description:'Requires 5+ years of professional experience.'}
  const numeric = await match(unrelatedProfile, numericJob, async () => ({
    decision:'draft',
    reason:'Cites numeric bakery experience.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(numeric.decision, 'hold')
  assert.equal(numeric.reason, 'uncertain-mandatory-requirement')

  const placeholderProfile = structuredClone(unrelatedProfile)
  placeholderProfile.evidence.push({id:'p7', level:'professional', text:'N+ years of professional experience in bakery operations.'})
  placeholderProfile.resumes.backend.push('p7')
  const placeholderJob = {...jobs[1], id:'demo:16', title:'Rust Developer', description:'Requires N+ years of professional experience.'}
  const placeholder = await match(placeholderProfile, placeholderJob, async () => ({
    decision:'draft',
    reason:'Cites placeholder bakery experience.',
    'resume-id':'backend',
    'evidence-ids':['p7']
  }))
  assert.equal(placeholder.decision, 'hold')

  const leadingJob = {...jobs[1], id:'demo:11', title:'Rust Developer', description:'Requires five years of professional experience leading backend teams.'}
  const leading = await match(unrelatedProfile, leadingJob, async () => ({
    decision:'draft',
    reason:'Cites leading a bakery team.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(leading.decision, 'hold')

  const testingJob = {...jobs[1], id:'demo:12', title:'Developer', description:'Requires five years of professional experience testing software.'}
  const testing = await match(unrelatedProfile, testingJob, async () => ({
    decision:'draft',
    reason:'Cites testing pastry recipes.',
    'resume-id':'backend',
    'evidence-ids':['p4']
  }))
  assert.equal(testing.decision, 'hold')

  const contractJob = {...jobs[1], id:'demo:15', title:'Rust Developer - Contract', description:'Requires five years of professional experience.'}
  const contract = await match(unrelatedProfile, contractJob, async () => ({
    decision:'draft',
    reason:'Cites contract bakery work.',
    'resume-id':'backend',
    'evidence-ids':['p5']
  }))
  assert.equal(contract.decision, 'hold')

  const rustProfile = structuredClone(unrelatedProfile)
  rustProfile.evidence.push({id:'p6', level:'professional', text:'5+ years of professional Rust services.'})
  rustProfile.resumes.backend.push('p6')
  const rustNumericJob = {...jobs[1], id:'demo:19', title:'Developer', description:'Requires 5+ years of professional experience with Rust.'}
  const relevant = await match(rustProfile, rustNumericJob, async () => ({
    decision:'draft',
    reason:'Cites verified professional Rust experience.',
    'resume-id':'backend',
    'evidence-ids':['p6']
  }))
  assert.equal(relevant.decision, 'draft')
  assert.deepEqual(relevant['evidence-ids'], ['p6'])
})

test('qualification headers and year expectations trigger the professional relevance guard', async () => {
  const qualificationProfile = structuredClone(profile)
  qualificationProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional experience as a baker at a pastry shop.'},
    {id:'p3', level:'professional', text:'Five years of professional Rust services.'}
  )
  qualificationProfile.resumes.backend.push('p2', 'p3')
  const qualificationJob = {
    ...jobs[1],
    id:'demo:13',
    title:'Rust Developer',
    description:'Qualifications: 5+ years professional experience with Rust. Bachelor degree preferred.'
  }
  const unrelated = await match(qualificationProfile, qualificationJob, async () => ({
    decision:'draft',
    reason:'Cites unrelated pastry work.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(unrelated.decision, 'hold')
  assert.equal(unrelated.reason, 'uncertain-mandatory-requirement')
  const relevant = await match(qualificationProfile, qualificationJob, async () => ({
    decision:'draft',
    reason:'Cites verified professional Rust experience.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(relevant.decision, 'draft')

  const bareYearsJob = {...jobs[1], id:'demo:14', title:'Developer', description:'5+ years experience with Rust.'}
  const bareYears = await match(qualificationProfile, bareYearsJob, async () => ({
    decision:'draft',
    reason:'Cites unrelated pastry work.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(bareYears.decision, 'hold')
})

test('lowercase technology terms in requirement sentences drive relevance', async () => {
  const kubernetesProfile = structuredClone(profile)
  kubernetesProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional Rust services.'})
  kubernetesProfile.resumes.backend.push('p2')
  const lowercaseJob = {
    ...jobs[1],
    id:'demo:17',
    title:'Software Engineer',
    description:'Requires five years of professional experience with kubernetes.'
  }
  const lowercaseRust = await match(kubernetesProfile, lowercaseJob, async () => ({
    decision:'draft',
    reason:'Cites Rust for a kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(lowercaseRust.decision, 'hold')
  assert.equal(lowercaseRust.reason, 'uncertain-mandatory-requirement')

  kubernetesProfile.evidence.push({id:'p3', level:'professional', text:'Five years of professional kubernetes services.'})
  kubernetesProfile.resumes.backend.push('p3')
  const lowercaseKubernetes = await match(kubernetesProfile, lowercaseJob, async () => ({
    decision:'draft',
    reason:'Cites relevant professional kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(lowercaseKubernetes.decision, 'draft')
  assert.deepEqual(lowercaseKubernetes['evidence-ids'], ['p3'])
})

test('generic requirement prose sharing non-skill terms cannot satisfy a technology requirement', async () => {
  const agileProfile = structuredClone(profile)
  agileProfile.evidence.push({
    id:'p2', level:'professional',
    text:'Five years of professional agile coaching and collaborative facilitation for bakery teams.'
  })
  agileProfile.resumes.backend.push('p2')
  const agileJob = {
    ...jobs[1], id:'demo:20', title:'Software Engineer',
    description:'Requires five years of professional experience with Kubernetes in agile, collaborative teams.'
  }
  const agile = await match(agileProfile, agileJob, async () => ({
    decision:'draft',
    reason:'Cites agile and collaborative work for a Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(agile.decision, 'hold')
  assert.equal(agile.reason, 'uncertain-mandatory-requirement')

  const healthcareProfile = structuredClone(profile)
  healthcareProfile.evidence.push({id:'p2', level:'professional', text:'Five years of professional healthcare services.'})
  healthcareProfile.resumes.backend.push('p2')
  const healthcareJob = {
    ...jobs[1], id:'demo:21', title:'Software Engineer',
    description:'Requires five years of professional experience with Kubernetes in healthcare.'
  }
  const healthcare = await match(healthcareProfile, healthcareJob, async () => ({
    decision:'draft',
    reason:'Cites healthcare work for a Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(healthcare.decision, 'hold')
})

test('generic job titles do not satisfy technology requirements', async () => {
  const backendProfile = structuredClone(profile)
  backendProfile.skills.push({
    name:'Kubernetes', enabled:true, titles:['Kubernetes Engineer'], keywords:['Kubernetes'],
    'evidence-ids':['p3'], 'resume-id':'backend'
  })
  backendProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional backend development.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services.'}
  )
  backendProfile.resumes.backend.push('p2', 'p3')
  const backendJob = {
    ...jobs[1],
    id:'demo:18',
    title:'Backend Engineer',
    description:'Requires five years of professional Kubernetes experience.'
  }
  const backend = await match(backendProfile, backendJob, async () => ({
    decision:'draft',
    reason:'Cites backend development for a Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(backend.decision, 'hold')
  assert.equal(backend.reason, 'uncertain-mandatory-requirement')
  const kubernetes = await match(backendProfile, backendJob, async () => ({
    decision:'draft',
    reason:'Cites relevant professional Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(kubernetes.decision, 'draft')
})

test('every term of each mandatory requirement fragment must be supported', async () => {
  const crossProfile = structuredClone(profile)
  crossProfile.skills.push({
    name:'Kubernetes', enabled:true, titles:['Kubernetes Engineer'], keywords:['Kubernetes'],
    'evidence-ids':['p3'], 'resume-id':'backend'
  })
  crossProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services.'},
    {id:'p4', level:'professional', text:'Five years of professional Rust and Tokio services.'}
  )
  crossProfile.resumes.backend.push('p2', 'p3', 'p4')
  const crossJob = {
    ...jobs[1], id:'demo:22', title:'Software Engineer',
    description:'Requires five years of professional experience with Kubernetes. Requires experience with Rust and Tokio.'
  }
  const rustOnly = await match(crossProfile, crossJob, async () => ({
    decision:'draft',
    reason:'Cites Rust from the second sentence for a Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(rustOnly.decision, 'hold')
  const kubernetesOnly = await match(crossProfile, crossJob, async () => ({
    decision:'draft',
    reason:'Cites Kubernetes without the Rust and Tokio requirement.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(kubernetesOnly.decision, 'hold')
  const fullySupported = await match(crossProfile, crossJob, async () => ({
    decision:'draft',
    reason:'Cites professional evidence for every requirement term.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3', 'p4']
  }))
  assert.equal(fullySupported.decision, 'draft')
  assert.deepEqual(fullySupported['evidence-ids'], ['p2', 'p3', 'p4'])

  const conjunctiveJob = {
    ...jobs[1], id:'demo:23', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust and Kubernetes.'
  }
  const conjunctiveRust = await match(crossProfile, conjunctiveJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust for a Rust and Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(conjunctiveRust.decision, 'hold')
  const conjunctiveBoth = await match(crossProfile, conjunctiveJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(conjunctiveBoth.decision, 'draft')

  const continuationJob = {
    ...jobs[1], id:'demo:24', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust. Kubernetes is mandatory.'
  }
  const continuationRust = await match(crossProfile, continuationJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the mandatory Kubernetes fragment.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(continuationRust.decision, 'hold')
  const continuationBoth = await match(crossProfile, continuationJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(continuationBoth.decision, 'draft')

  const semicolonJob = {
    ...jobs[1], id:'demo:25', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust; Kubernetes'
  }
  const semicolonRust = await match(crossProfile, semicolonJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the semicolon continuation.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(semicolonRust.decision, 'hold')
})

test('out-of-vocabulary mandatory terms are never silently dropped', async () => {
  const rustOnlyProfile = structuredClone(profile)
  rustOnlyProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services.'}
  )
  rustOnlyProfile.resumes.backend.push('p2', 'p3')

  const conjunctiveJob = {
    ...jobs[1], id:'demo:26', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust and Kubernetes.'
  }
  const conjunctiveRust = await match(rustOnlyProfile, conjunctiveJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust for a Rust and Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(conjunctiveRust.decision, 'hold')
  assert.equal(conjunctiveRust.reason, 'uncertain-mandatory-requirement')
  const conjunctiveBoth = await match(rustOnlyProfile, conjunctiveJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(conjunctiveBoth.decision, 'draft')

  const semicolonJob = {
    ...jobs[1], id:'demo:27', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust; Kubernetes'
  }
  const semicolonRust = await match(rustOnlyProfile, semicolonJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the semicolon Kubernetes term.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(semicolonRust.decision, 'hold')

  const bulletJob = {
    ...jobs[1], id:'demo:28', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. Required skills:\n- Rust\n- Kubernetes'
  }
  const bulletRust = await match(rustOnlyProfile, bulletJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the bullet Kubernetes term.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(bulletRust.decision, 'hold')
  const bulletBoth = await match(rustOnlyProfile, bulletJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(bulletBoth.decision, 'draft')

  const essentialJob = {
    ...jobs[1], id:'demo:29', title:'Software Engineer',
    description:'Kubernetes experience is essential. Requires five years of professional Rust experience.'
  }
  const essentialRust = await match(rustOnlyProfile, essentialJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the essential Kubernetes requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(essentialRust.decision, 'hold')
  const essentialBoth = await match(rustOnlyProfile, essentialJob, async () => ({
    decision:'draft',
    reason:'Cites professional Kubernetes and Rust evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(essentialBoth.decision, 'draft')
})

test('period-terminated bullet requirements are not dropped and intra-word periods stay intact', async () => {
  const bulletProfile = structuredClone(profile)
  bulletProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes and Docker services in production.'}
  )
  bulletProfile.resumes.backend.push('p2', 'p3')
  const bulletJob = {
    ...jobs[1], id:'demo:30', title:'Software Engineer',
    description:'Qualifications:\n- 5+ years of professional Rust experience.\n- Kubernetes in production.\n- Docker.'
  }
  const rustOnly = await match(bulletProfile, bulletJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the bullet Kubernetes and Docker terms.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(rustOnly.decision, 'hold')
  assert.equal(rustOnly.reason, 'uncertain-mandatory-requirement')
  const fullySupported = await match(bulletProfile, bulletJob, async () => ({
    decision:'draft',
    reason:'Cites professional evidence for every bullet term.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(fullySupported.decision, 'draft')

  const nodeProfile = structuredClone(profile)
  nodeProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional js services.'},
    {id:'p3', level:'professional', text:'Five years of professional Node.js services.'}
  )
  nodeProfile.resumes.backend.push('p2', 'p3')
  const nodeJob = {
    ...jobs[1], id:'demo:31', title:'Software Engineer',
    description:'Requires five years of professional Node.js experience.'
  }
  const jsOnly = await match(nodeProfile, nodeJob, async () => ({
    decision:'draft',
    reason:'Cites only js for a Node.js requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(jsOnly.decision, 'hold')
  const nodeJs = await match(nodeProfile, nodeJob, async () => ({
    decision:'draft',
    reason:'Cites professional Node.js evidence.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(nodeJs.decision, 'draft')
})

test('numbered and en-dash period list items are not dropped', async () => {
  const listProfile = structuredClone(profile)
  listProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services in production.'}
  )
  listProfile.resumes.backend.push('p2', 'p3')
  const numberedJob = {
    ...jobs[1], id:'demo:32', title:'Software Engineer',
    description:'Requires professional Rust experience:\n1. Rust services.\n2. Kubernetes in production.'
  }
  const numberedRust = await match(listProfile, numberedJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the numbered Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(numberedRust.decision, 'hold')
  assert.equal(numberedRust.reason, 'uncertain-mandatory-requirement')
  const numberedBoth = await match(listProfile, numberedJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(numberedBoth.decision, 'draft')

  const enDashJob = {
    ...jobs[1], id:'demo:33', title:'Software Engineer',
    description:'Requires five years of professional Rust experience.\n- Rust services.\n\u2013 Kubernetes in production.'
  }
  const enDashRust = await match(listProfile, enDashJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the en-dash Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(enDashRust.decision, 'hold')
})

test('period-delimited list siblings without newlines are not dropped', async () => {
  const siblingProfile = structuredClone(profile)
  siblingProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services in production.'}
  )
  siblingProfile.resumes.backend.push('p2', 'p3')

  const inlineBulletJob = {
    ...jobs[1], id:'demo:34', title:'Software Engineer',
    description:'Qualifications:\n- 5+ years professional Rust experience. - Kubernetes in production.'
  }
  const inlineBullet = await match(siblingProfile, inlineBulletJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the inline Kubernetes bullet.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(inlineBullet.decision, 'hold')
  const inlineBulletBoth = await match(siblingProfile, inlineBulletJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(inlineBulletBoth.decision, 'draft')

  const inlineNumberedJob = {
    ...jobs[1], id:'demo:35', title:'Software Engineer',
    description:'Requires professional Rust experience:\n1. Rust services. 2. Kubernetes in production.'
  }
  const inlineNumbered = await match(siblingProfile, inlineNumberedJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the inline numbered Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(inlineNumbered.decision, 'hold')

  const plainLineJob = {
    ...jobs[1], id:'demo:36', title:'Software Engineer',
    description:'Qualifications:\nRust experience.\nKubernetes in production. Requires five years of professional Rust experience.'
  }
  const plainLine = await match(siblingProfile, plainLineJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the plain-line Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(plainLine.decision, 'hold')
  const plainLineBoth = await match(siblingProfile, plainLineJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(plainLineBoth.decision, 'draft')
})

test('lettered, colon-numbered and plus list items are not dropped', async () => {
  const letterProfile = structuredClone(profile)
  letterProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes and Docker services in production.'}
  )
  letterProfile.resumes.backend.push('p2', 'p3')

  const letteredJob = {
    ...jobs[1], id:'demo:37', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. a. Kubernetes in production. b. Docker in production.'
  }
  const letteredRust = await match(letterProfile, letteredJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the lettered Kubernetes and Docker items.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(letteredRust.decision, 'hold')
  assert.equal(letteredRust.reason, 'uncertain-mandatory-requirement')
  const letteredBoth = await match(letterProfile, letteredJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust, Kubernetes and Docker evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(letteredBoth.decision, 'draft')

  const colonJob = {
    ...jobs[1], id:'demo:38', title:'Software Engineer',
    description:'Requires professional Rust experience:\n1: Kubernetes in production.'
  }
  const colonRust = await match(letterProfile, colonJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the colon-numbered Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(colonRust.decision, 'hold')

  const plusJob = {
    ...jobs[1], id:'demo:39', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. Our team values great communication. + Kubernetes in production.'
  }
  const plusRust = await match(letterProfile, plusJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the plus Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(plusRust.decision, 'hold')
  const plusBoth = await match(letterProfile, plusJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(plusBoth.decision, 'draft')
})

test('needed fragments and lettered markers after prose are not dropped', async () => {
  const neededProfile = structuredClone(profile)
  neededProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services in production.'}
  )
  neededProfile.resumes.backend.push('p2', 'p3')

  const neededJob = {
    ...jobs[1], id:'demo:40', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust. Kubernetes is needed.'
  }
  const neededRust = await match(neededProfile, neededJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the needed Kubernetes fragment.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(neededRust.decision, 'hold')
  assert.equal(neededRust.reason, 'uncertain-mandatory-requirement')
  const neededBoth = await match(neededProfile, neededJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(neededBoth.decision, 'draft')

  const letteredAfterProseJob = {
    ...jobs[1], id:'demo:41', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. Our team values great communication. a. Kubernetes in production.'
  }
  const letteredAfterProse = await match(neededProfile, letteredAfterProseJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the lettered Kubernetes item after prose.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(letteredAfterProse.decision, 'hold')

  const compactLetteredJob = {
    ...jobs[1], id:'demo:42', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. a.Kubernetes in production.'
  }
  const compactLettered = await match(neededProfile, compactLetteredJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the compact lettered Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(compactLettered.decision, 'hold')
})

test('multi-character and unicode list markers are not dropped', async () => {
  const markerProfile = structuredClone(profile)
  markerProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services in production.'},
    {id:'p4', level:'professional', text:'Five years of professional Docker services in production.'}
  )
  markerProfile.resumes.backend.push('p2', 'p3', 'p4')

  const romanJob = {
    ...jobs[1], id:'demo:43', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. ii. Kubernetes in production.'
  }
  const romanRust = await match(markerProfile, romanJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the roman-numeral Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(romanRust.decision, 'hold')

  const unicodeJob = {
    ...jobs[1], id:'demo:44', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. \u25aa Kubernetes in production. \u2713 Docker in production.'
  }
  const unicodeRust = await match(markerProfile, unicodeJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the unicode-bullet Kubernetes and Docker items.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(unicodeRust.decision, 'hold')

  const compoundJob = {
    ...jobs[1], id:'demo:45', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. 1a. Kubernetes in production.'
  }
  const compoundRust = await match(markerProfile, compoundJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the compound-marker Kubernetes item.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(compoundRust.decision, 'hold')

  const abbreviationJob = {
    ...jobs[1], id:'demo:46', title:'Software Engineer',
    description:'Requires five years of professional experience with Rust, e.g. Kubernetes in production.'
  }
  const abbreviationRust = await match(markerProfile, abbreviationJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the e.g. Kubernetes term.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(abbreviationRust.decision, 'hold')
})

test('should-have and prerequisite fragments are not dropped', async () => {
  const prerequisiteProfile = structuredClone(profile)
  prerequisiteProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional Rust services.'},
    {id:'p3', level:'professional', text:'Five years of professional Kubernetes services in production.'}
  )
  prerequisiteProfile.resumes.backend.push('p2', 'p3')

  const shouldJob = {
    ...jobs[1], id:'demo:47', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. Candidates should have production Kubernetes experience.'
  }
  const shouldRust = await match(prerequisiteProfile, shouldJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the should-have Kubernetes fragment.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(shouldRust.decision, 'hold')
  const shouldBoth = await match(prerequisiteProfile, shouldJob, async () => ({
    decision:'draft',
    reason:'Cites professional Rust and production Kubernetes evidence.',
    'resume-id':'backend',
    'evidence-ids':['p2', 'p3']
  }))
  assert.equal(shouldBoth.decision, 'draft')

  const prerequisiteJob = {
    ...jobs[1], id:'demo:48', title:'Software Engineer',
    description:'Requires five years of professional Rust experience. Kubernetes experience is a prerequisite.'
  }
  const prerequisiteRust = await match(prerequisiteProfile, prerequisiteJob, async () => ({
    decision:'draft',
    reason:'Cites only Rust without the prerequisite Kubernetes fragment.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(prerequisiteRust.decision, 'hold')
})

test('domain nouns design and data stay in requirement terms', async () => {
  const domainProfile = structuredClone(profile)
  domainProfile.evidence.push(
    {id:'p2', level:'professional', text:'Five years of professional visual merchandising for retail stores.'},
    {id:'p3', level:'professional', text:'Five years of professional visual design services.'},
    {id:'p4', level:'professional', text:'Five years of professional financial analysis for a bakery chain.'},
    {id:'p5', level:'professional', text:'Five years of professional data analysis services.'}
  )
  domainProfile.resumes.backend.push('p2', 'p3', 'p4', 'p5')

  const designJob = {
    ...jobs[1], id:'demo:49', title:'Designer',
    description:'Requires five years of professional visual design experience.'
  }
  const merchandising = await match(domainProfile, designJob, async () => ({
    decision:'draft',
    reason:'Cites visual merchandising for a visual design requirement.',
    'resume-id':'backend',
    'evidence-ids':['p2']
  }))
  assert.equal(merchandising.decision, 'hold')
  const design = await match(domainProfile, designJob, async () => ({
    decision:'draft',
    reason:'Cites professional visual design evidence.',
    'resume-id':'backend',
    'evidence-ids':['p3']
  }))
  assert.equal(design.decision, 'draft')

  const dataJob = {
    ...jobs[1], id:'demo:50', title:'Analyst',
    description:'Requires five years of professional experience with data analysis.'
  }
  const financial = await match(domainProfile, dataJob, async () => ({
    decision:'draft',
    reason:'Cites financial analysis without data experience.',
    'resume-id':'backend',
    'evidence-ids':['p4']
  }))
  assert.equal(financial.decision, 'hold')
  const data = await match(domainProfile, dataJob, async () => ({
    decision:'draft',
    reason:'Cites professional data analysis evidence.',
    'resume-id':'backend',
    'evidence-ids':['p5']
  }))
  assert.equal(data.decision, 'draft')
})

test('createLocal calls loopback Ollama with structured JSON schema', async () => {
  const calls = []
  const fetchStub = async (url, init) => {
    calls.push({url, init})
    return ollamaResponse({decision:'draft', reason:'Local model match.', 'resume-id':'backend', 'evidence-ids':['p1']})
  }
  const local = createLocal({model:'qwen3.5:4b', fetch:fetchStub, endpoint:'http://127.0.0.1:11434', timeoutMs:1000})
  const result = await match(profile, jobs[0], local)
  assert.deepEqual(result, {
    decision:'draft',
    reason:'Local model match.',
    'resume-id':'backend',
    'evidence-ids':['p1']
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/chat')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.model, 'qwen3.5:4b')
  assert.equal(body.stream, false)
  assert.equal(body.format.type, 'object')
  assert.deepEqual(body.format.required, ['decision', 'reason', 'resume-id', 'evidence-ids'])
  assert.ok(body.messages.some(message => message.role === 'system'))
  assert.ok(body.messages.some(message => message.role === 'user'))
})

test('createLocal allows draft and rejects judge calls before fetch', async () => {
  const calls = []
  const fetchStub = async (url, init) => {
    calls.push({url, init})
    return ollamaResponse({ok:true})
  }
  const local = createLocal({model:'qwen3.5:4b', fetch:fetchStub, endpoint:'http://127.0.0.1:11434'})
  await rejectsCode(local('judge', requestShape), 'local-task-rejected')
  await rejectsCode(local('unknown', requestShape), 'local-task-rejected')
  assert.equal(calls.length, 0)
  assert.deepEqual(await local('draft', requestShape), {ok:true})
  assert.equal(calls.length, 1)
})

test('simulated outage and timeout fail with short codes without cloud fallback', async () => {
  const outageLocal = createLocal({
    model:'qwen3.5:4b',
    fetch:async () => { throw new Error('ECONNREFUSED') },
    endpoint:'http://127.0.0.1:11434'
  })
  await rejectsCode(outageLocal('match', requestShape), 'local-unavailable')
  await rejectsCode(match(profile, jobs[0], outageLocal), 'local-unavailable')

  const statusLocal = createLocal({
    model:'qwen3.5:4b',
    fetch:async () => ({ok:false, status:503, async json() { return {} }}),
    endpoint:'http://127.0.0.1:11434'
  })
  await rejectsCode(statusLocal('match', requestShape), 'local-unavailable')

  const timeoutLocal = createLocal({
    model:'qwen3.5:4b',
    fetch:async () => new Promise(() => {}),
    endpoint:'http://127.0.0.1:11434',
    timeoutMs:20
  })
  await rejectsCode(timeoutLocal('match', requestShape), 'local-timeout')
})

test('malformed provider JSON becomes hold without executing model content', async () => {
  const malformedLocal = createLocal({
    model:'qwen3.5:4b',
    fetch:async () => ({
      ok:true,
      status:200,
      async json() {
        return {message:{role:'assistant', content:'not-json'}}
      }
    }),
    endpoint:'http://127.0.0.1:11434'
  })
  const result = await match(profile, jobs[0], malformedLocal)
  assert.equal(result.decision, 'hold')
  assert.equal(result['resume-id'], null)
  assert.deepEqual(result['evidence-ids'], [])
})

test('missing model and non-loopback endpoints never trigger inference', async () => {
  let fetchCalls = 0
  const fetchStub = async () => {
    fetchCalls += 1
    throw new Error('must not be called')
  }
  throwsCode(() => createLocal({fetch:fetchStub, endpoint:'http://127.0.0.1:11434'}), 'local-model-missing')
  throwsCode(() => createLocal({model:'', fetch:fetchStub, endpoint:'http://127.0.0.1:11434'}), 'local-model-missing')
  throwsCode(() => createLocal({model:'qwen3.5:4b', endpoint:'http://127.0.0.1:11434'}), 'local-fetch-missing')
  throwsCode(() => createLocal({model:'qwen3.5:4b', fetch:fetchStub, endpoint:'https://api.example.com'}), 'local-endpoint-rejected')
  throwsCode(() => createLocal({model:'qwen3.5:4b', fetch:fetchStub, endpoint:'http://127.0.0.1:11434', timeoutMs:0}), 'local-options-invalid')
  assert.equal(fetchCalls, 0)

  const originalFetch = globalThis.fetch
  let ambientCalls = 0
  globalThis.fetch = async () => {
    ambientCalls += 1
    throw new Error('ambient network must not be used')
  }
  try {
    await rejectsCode(match(profile, jobs[0], undefined), 'local-unavailable')
    await rejectsCode(match(profile, jobs[0], null), 'local-unavailable')
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(ambientCalls, 0)
})

test('createLocal rejects malformed request input and schemas before fetch', async () => {
  let calls = 0
  const local = createLocal({
    model:'qwen3.5:4b',
    fetch:async () => {
      calls += 1
      return ollamaResponse({ok:true})
    },
    endpoint:'http://127.0.0.1:11434'
  })
  const invalidInputs = [
    null,
    {},
    {prompt:''},
    {system:'', prompt:'Return JSON.'},
    {messages:[]},
    {messages:[{role:'tool', content:'x'}]},
    {prompt:'Return JSON.', schema:[]},
    {prompt:'Return JSON.', schema:'object'}
  ]
  for (const input of invalidInputs) {
    await rejectsCode(local('match', input), 'local-invalid-input')
    await rejectsCode(local('draft', input), 'local-invalid-input')
  }
  assert.equal(calls, 0)
})

test('no eligible resume holds before inference', async () => {
  const noResumeProfile = structuredClone(profile)
  noResumeProfile.resumes = {}
  let calls = 0
  const result = await match(noResumeProfile, jobs[0], async () => {
    calls += 1
    throw new Error('model must not run without an eligible resume')
  })
  assert.equal(result.decision, 'hold')
  assert.equal(result.reason, 'no-eligible-resume')
  assert.equal(calls, 0)
})
