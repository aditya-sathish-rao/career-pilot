import {spawnSync} from 'node:child_process'

const yamlReader=String.raw`
text=STDIN.read
begin
  STDOUT.write(JSON.generate(YAML.safe_load(text)))
rescue Psych::SyntaxError => error
  if error.problem.to_s.include?('tab')
    cleaned=text.gsub(/^[ \t]*\t[ \t]*(?=\r?$)/, '')
    if cleaned!=text
      text=cleaned
      retry
    end
    line=text.lines.find_index { |s| s.match?(/^ *\t/) }
    STDERR.write("tab #{line ? line+1 : error.line}")
  else
    STDERR.write("syntax #{error.line}")
  end
  exit 2
rescue Psych::Exception
  exit 3
end
`

export function parseYaml(input:string,source='YAML') {
  const result=spawnSync('/usr/bin/ruby',['--disable-gems','-ryaml','-rjson','-e',yamlReader],
    {input,encoding:'utf8',timeout:5000,maxBuffer:4*1024*1024,env:{LANG:'en_US.UTF-8'}})
  if (result.error || result.signal) throw Error('Could not run the macOS Ruby YAML reader for '+source+'.')
  if (result.status===2) {
    const [,kind,line]=/^(tab|syntax) (\d+)$/.exec(result.stderr)??[]
    const where=line?' near line '+line:''
    throw Error(source+where+(kind==='tab'?'. Use spaces instead of tabs for indentation.':'. Check YAML indentation and punctuation.'))
  }
  if (result.status===3) throw Error(source+' contains an unsupported YAML tag, type or alias.')
  if (result.status!==0) throw Error('macOS Ruby could not load '+source+'. Check the Ruby YAML and JSON libraries.')
  return JSON.parse(result.stdout)
}

type Raw=Record<string,unknown>
const norm=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu,' ').trim()
const has=(s:string,t:string)=>(' '+norm(s)+' ').includes(' '+norm(t)+' ')
const all=(list:string[])=>!list.length || list.some(t=>['any','all','flexible'].includes(t))

export function preferences(raw:Raw) {
  function list(key:string) {
    const values=raw[key]??[]
    if (!Array.isArray(values) || !values.every(v=>typeof v==='string' && norm(v))) throw Error('Expected a list in '+key)
    return values.map(norm)
  }
  const roles=list('target-roles')
  if (!roles.length) throw Error('Add target-roles in preferences.yaml.')
  const limit=raw['daily-application-limit']??15
  if (typeof limit!=='number' || !Number.isInteger(limit) || limit<0) throw Error('Invalid daily-application-limit.')
  const pay=raw['minimum-compensation'] as Raw|undefined
  const minimum=pay?.annual??0
  const currency=pay?.currency??''
  if (typeof minimum!=='number' || !Number.isFinite(minimum) || minimum<0 || typeof currency!=='string' ||
      (minimum>0 && !/^[a-z]{3}$/i.test(currency))) throw Error('Check minimum-compensation annual and currency.')
  const visa=(raw['visa-sponsorship'] as Raw|undefined)?.required
  if (visa!=null && typeof visa!=='boolean') throw Error('Check visa-sponsorship required.')
  return {roles,limit:Math.min(15,limit),minimum,currency:currency.toUpperCase(),visa:visa??null,
    locations:list('locations'),types:list('employment-types'),levels:list('experience-level'),
    modes:list('work-preference').map(v=>v==='on site'?'onsite':v),
    excluded:list('excluded-companies'),keywords:list('excluded-keywords')}
}

export type Preferences=ReturnType<typeof preferences>
export type Listing={
  company:string,title:string,description:string,location?:string,locations?:string[],country?:string,
  employmentType?:string,workplaceType?:string,salary?:{currency:string,min?:number,max?:number}
}
export function excluded(p:Preferences,company:string) {
  return p.excluded.some(t=>has(company,t))
}
export function select(p:Preferences,j:Listing):string[]|null {
  if (excluded(p,j.company) || p.keywords.some(k=>has(j.title,k)) || !p.roles.some(role=>has(j.title,role))) return null
  const checks:string[]=[]
  const location=[j.location,...j.locations??[],j.country].filter(Boolean).join(' ')
  if (!all(p.locations) && !p.locations.some(t=>has(location,t))) {
    if (location && norm(location)!=='remote') return null
    checks.push('eligible location')
  }
  for (const [label,field,allowed] of [
    ['employment type',j.employmentType,p.types],['work arrangement',j.workplaceType,p.modes]
  ] as const) {
    if (all(allowed)) continue
    if (!field) checks.push(label)
    else if (!allowed.includes(norm(field))) return null
  }
  if (!all(p.levels)) {
    const levels=[['intern','internship'],['junior','entry','entry level','associate','graduate','fresher','jr'],
      ['mid','mid level','intermediate'],['senior','sr'],['staff'],['lead'],['principal'],['director'],['manager']]
    const level=levels.find(group=>group.some(t=>has(j.title,t)))
    if (!level) checks.push('experience level')
    else if (!level.some(t=>p.levels.includes(t)) && !p.levels.some(t=>has(j.title,t))) return null
  }
  if (p.minimum) {
    const salary=j.salary
    if (salary && salary.currency===p.currency && typeof salary.max==='number' && salary.max<p.minimum) return null
    if (!salary || salary.currency!==p.currency || !(Number(salary.min)>=p.minimum)) checks.push('compensation')
  }
  if (p.visa) {
    if (/\b(?:cannot|unable to|do not|does not|will not|no)\b[^.\n]{0,40}\bsponsor(?:ship)?\b|\bsponsorship (?:is )?not (?:available|offered|provided)/i.test(j.description)) return null
    checks.push('sponsorship')
  }
  return checks
}
