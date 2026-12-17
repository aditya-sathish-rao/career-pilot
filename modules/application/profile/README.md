# Application profile (W5-P)

`resolveProfile(settings, activeSkill)` selects the approved source (the
resolved resume id) for the active skill, using the W1-M profile mappings
shape and the W5-C hold-reason contract. Pure, offline and deterministic:
no I/O, clock, randomness or models. Synthetic profiles only in tests.

## Exports

- `resolveProfile(settings, activeSkill)` - the entry point.
- Types `ResolveProfileResult` and `HoldReason` (defined here), plus
  `MappingSettings` re-exported from `modules/profile/mapping`.

## Input (W1-M mappings shape)

```js
{
  skills: [
    {name: 'Rust', enabled: true, titles: ['Rust Developer'], keywords: ['Rust'],
     'evidence-ids': ['p1'], 'resume-ids': ['backend', 'systems']},
  ],
  evidence: [{id: 'p1', level: 'project', text: 'Built a system.'}],
  resumes: {backend: ['p1'], systems: ['p1', 'p2']},
}
```

- Skills may be the Profile list or the YAML map form; normalization and
  ordered alternatives are reused from W1-M (`enabledSkills`,
  `approvedMappings`) rather than reimplemented.
- A candidate resume is eligible when it exists in `resumes`, every
  evidence id it names is known, and the skill's own `evidence-ids` are
  all known (the `mapProfiles` eligibility rule, applied only to the
  active skill).
- Malformed structure (including a blank or non-string active skill)
  throws an `Error` with `code: 'invalid-profile'`.

## Output

Ready - exactly one distinct eligible source:

```js
{status: 'ready', skill: 'Rust', source: 'backend',
 'evidence-ids': ['p1'], titles: ['Rust Developer'], keywords: ['Rust']}
```

Held - drafting pauses; there is never a ready result or a guessed source:

```js
{status: 'held', code: 'missing-mapping',
 message: 'No eligible approved source for skill Go', skill: 'Go',
 candidates: [], reasons: [{code: 'missing-mapping', message: '...'}]}
```

Stable codes (also carried in `reasons[0]`, the W5-C hold-reason shape):

- `missing-mapping` - no enabled entry for the active skill, or no
  eligible candidate (unknown resume, unknown evidence inside the
  candidate, unknown skill evidence, or no candidates at all).
- `ambiguous-mapping` - two or more distinct eligible sources across
  enabled entries naming the active skill; `candidates` lists them in
  declared order.

## Rules

- Preference is not ambiguity: within one entry, `resume-ids` are ordered
  alternatives (W1-M), so the first eligible explicit choice wins and
  reversing the declared order reverses the choice.
- Ambiguity is across entries: no rule ranks one mapping entry against
  another. Duplicate entries that leave one distinct eligible source
  (identical source, or the other entry ineligible) still resolve.
- Disabled skills are missing, never resolved. An unrelated broken skill
  does not hold resolution for the active skill.
- Replay: the same input yields byte-identical output (`JSON.stringify`
  equal), independent of evidence array order. Output carries opaque IDs
  only, never evidence text.

## Verification

```sh
node --test modules/application/profile/*.test.mjs
npm test
```
