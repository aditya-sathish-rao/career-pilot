import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {deploy} from './index.ts'
import {example} from './example.mjs'

const args=process.argv.slice(2)
if (args.length!==1 || args[0]!=='--dry-run') {
  console.error('Use node modules/deployment/run.mjs --dry-run with Node 24. Live activation is unavailable.')
  process.exitCode=2
} else {
  const root=await mkdtemp(join(tmpdir(),'career-pilot-native-'))
  const config=example(root)
  const start=performance.now()
  console.log('CAREER PILOT   /   OFFLINE   /   Manual review')
  console.log('Synthetic jobs, local model responses and PDF renderer. No live connections.')
  console.log('Private folder  '+root)
  const result=await deploy(config)
  for (const job of result.jobs) {
    const label=job['job-id']+'   '+job.state+'   '
    console.log(label+({
      'professional-experience-required':'Five years of professional Rust required. Project evidence only.',
      'excluded-company':'Employer excluded by the profile.',
      'manual-review-queue':'Rust project evidence matches this opening.'
    }[job.reason]??job.reason))
  }
  for (const review of result.reviews) {
    console.log('\nReview  '+review.path+'\nPDF     '+review.pdf+'\nDigest  '+review.digest)
  }
  const replay=await deploy(config)
  if (result.reviews.length!==1 || replay.reviews[0]?.digest!==result.reviews[0].digest ||
      replay.jobs.some(j=>j.decision!=='finished') || config.calls.length) throw Error('unexpected-replay')
  console.log('\nRestart verified. Same version, zero new drafts or messages.')
  console.log('Two offline runs in '+Math.round(performance.now()-start)+' ms. Peak process RSS '+Math.round(process.resourceUsage().maxRSS/1024)+' MiB.')
}
