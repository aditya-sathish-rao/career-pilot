import { readFileSync } from 'node:fs'

export function parse(source) {
  const result = new Map()
  for (const line of source.split('\n').filter(line => line.startsWith('| W'))) {
    const parts = line.split('|').slice(1,-1).map(value => value.trim())
    const [id, path, deps, task, check] = parts
    if (parts.length !== 5 || !/^W\d+-[A-Z]+$/.test(id) ||
        !/^[a-z0-9-]+(?:\/[a-z0-9-]+)+$/.test(path) || !task || !check || result.has(id))
      throw Error('Invalid assignment '+line)
    for (const other of result.values()) {
      if ((path+'/').startsWith(other.path+'/') || (other.path+'/').startsWith(path+'/'))
        throw Error('Overlap '+id+' '+other.id)
    }
    result.set(id, {id,path,task,check,needs:deps === '-' ? [] : deps.split(',')})
  }
  const checked = new Set()
  function visit(id, chain) {
    if (checked.has(id)) return
    if (!result.has(id)) throw Error('Unknown '+id)
    if (chain.includes(id)) throw Error('Cycle '+id)
    for (const dep of result.get(id).needs) visit(dep,[...chain,id])
    checked.add(id)
  }
  for (const id of result.keys()) visit(id,[])
  return result
}

export const tasks = parse(readFileSync(new URL('./dispatch.md',import.meta.url),'utf8'))

export function ready(ids) {
  const done = new Set(ids)
  const available = id => tasks.get(id).needs.every(dep => done.has(dep))
  for (const id of ids) {
    if (!tasks.has(id)) throw Error('Unknown '+id)
    if (!available(id)) throw Error('Missing prerequisites for '+id)
  }
  return [...tasks.keys()].filter(id => !done.has(id) && available(id))
}

if (import.meta.main) {
  const [id,...accepted] = process.argv.slice(2)
  if (!id || id === '--ready') console.log(ready(accepted).join(' '))
  else {
    const item = tasks.get(id)
    if (!item) throw Error('Unknown '+id)
    console.log([
      id+' owns modules/'+item.path+' only on codex/'+id.toLowerCase(),
      'Required in base: '+(item.needs.join(', ') || 'none'),
      'Read AGENTS.md, docs/waves/README.md and docs/waves/architecture.md.',
      item.task, 'Start with a failing test. '+item.check+'. Cover replay.',
      'Use synthetic inputs and injected fakes only. No installs, live actions, nested agents or pushes.',
      'Run npm test and git diff --check. Commit only your directory and report base, head, paths, results and risks.'
    ].join('\n'))
  }
}
