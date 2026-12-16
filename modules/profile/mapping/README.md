# Profile mapping (W1-M)

`mapProfiles` normalizes YAML skill switches and ordered resume alternatives
into the opaque-ID shape later stages consume. It reuses the existing
`modules/profile` Profile vocabulary (`skills`, `evidence`, `resumes`,
`evidence-ids`, `resume-id`) and adds the ordered plural `resume-ids`.
Pure and deterministic: no I/O, clock, randomness, sorting or storage.
Originals are never copied out; output carries IDs only.

## Exports

- `mapProfiles(settings)` - the mapping entry point.
- `enabledSkills(settings)` - enabled skill entries in declared order.
- `approvedMappings(skill)` - ordered resume alternatives for one skill.
- Types `MapProfilesResult`, `MappedSkill`, `MappingSettings`.

## Input

```js
{
  skills: [
    {name: 'Rust', enabled: true, titles: ['Rust Developer'], keywords: ['Rust'],
     'evidence-ids': ['p1'], 'resume-ids': ['backend', 'systems']},
  ],
  evidence: [{id: 'p1', level: 'project', text: '...'}],
  resumes: {backend: ['p1'], systems: ['p1', 'p2']},
}
```

- `skills` is a list (Profile shape) or a YAML map `name -> switch/entry`,
  where the map key is the skill name. `enabled` is a boolean switch (string
  switches `true/false/on/off/yes/no` are also accepted); a missing switch
  means enabled.
- Alternatives come from `resume-ids`, then the singular Profile field
  `resume-id`, concatenated in that order and preserved exactly.
- Known evidence comes from `evidence`, a Profile-shaped array of objects
  each carrying a string `id`.
- Malformed structure throws an `Error` with `code: 'invalid-profile'`
  (same convention as `modules/profile`).

## Output

Ready (every enabled skill resolved):

```js
{status: 'ready', skills: [
  {name: 'Rust', 'resume-id': 'backend', 'resume-ids': ['backend', 'systems'],
   'evidence-ids': ['p1'], titles: ['Rust Developer'], keywords: ['Rust']},
]}
```

Held (first enabled skill, in declared order, that cannot resolve):

```js
{status: 'held', code: 'unknown-reference',
 message: 'Unknown reference for skill Rust: missing-resume',
 skill: 'Rust', missing: ['missing-resume']}
```

## Rules

- Disabled skills disappear entirely: they are absent from ready output and
  their unknown references never hold the result.
- Resume alternatives keep declared preference order (never sorted). The
  resolved `resume-id` is the first eligible explicit choice: the first
  candidate that exists in `resumes` and whose evidence ids are all known.
- Unknown references hold for the owner with the stable code
  `unknown-reference`: unknown skill `evidence-ids`, or no eligible resume
  candidate (unknown resume id or unknown evidence inside every candidate).
  Nothing is silently dropped or mapped.
- Replay: the same input yields byte-identical output (`JSON.stringify`
  equal), and disabled switches stay off.

## Verification

```sh
node --test modules/profile/mapping/*.test.mjs
npm test
```
