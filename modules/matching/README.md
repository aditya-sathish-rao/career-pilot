# Matching and local model

Exports `match(profile, job, local)` from `index.ts` and `createLocal(options)`.

## Matching

`match` validates the profile and job at the boundary, then:

1. returns `skip` for `excluded-companies` or `excluded-titles` before inference
2. requires a usable local `Model` and at least one eligible resume
3. sends only enabled-skill resumes and verified evidence to `local('match', request)`
4. validates the returned object against the `Match` contract

It returns `hold` for malformed output, invented or ineligible resume and evidence IDs, evidence
outside the chosen resume, or a mandatory professional-experience requirement that cited evidence
does not support. Project and learning evidence never satisfy a mandatory professional
requirement. Professional evidence must also be relevant: a deterministic conservative check
counts terms from requirement fragments of the description (professional, year, mandatory -
including essential, critical, crucial, necessary or bare must - or qualification sentences,
including semicolon and newline continuations and period-terminated bullet, numbered and en-dash list items of such a sentence). No fragment term is silently
dropped for being absent from skill vocabulary: every term of every such fragment must appear in
cited professional evidence, so a term the candidate does not support holds the match closed. Job
titles alone do not create relevance terms, and there is no matched-skill fallback. If a requirement
fragment yields no meaningful terms, the guard holds closed. Numeric tokens such as `5+`, generic listing prose outside requirement
sentences, skill titles, generic role nouns, requirement wording, common verbs and soft-skill or
boilerplate terms do not count as relevance. Qualification headers and bare year expectations trigger
the same mandatory professional guard. If no meaningful requirement terms can be established, the
requirement holds closed with `uncertain-mandatory-requirement` even when cited evidence is
professional; relevant professional evidence still allows `draft` when the requirement names a
technology that an eligible skill also names. Operational model errors other than invalid output
propagate with a short `code`.

## Local model

`createLocal(options)` accepts:

- `model`: required non-empty Ollama model name
- `fetch`: required injected fetch function, never ambient `fetch`
- `endpoint`: optional loopback base URL, default `http://127.0.0.1:11434`
- `timeoutMs`: optional positive timeout, default `60000`

Only `match` and `draft` calls are allowed; `judge` and unknown tasks reject with
`local-task-rejected` before fetch. Requests go to `<endpoint>/api/chat` with `stream: false` and
an optional JSON `format` schema from the request input. The shared request contract is either
`{system?, prompt, schema?}` or `{messages, schema?}`. `match` sends `{system, prompt, schema}`;
`draft` also sends `{system, prompt, schema}` where the prompt is the JSON draft context and the
schema requests the structured `{resume, letter, answers}` object. The Ollama envelope and JSON
content are validated before returning the parsed object.

Error codes: `local-model-missing`, `local-fetch-missing`, `local-endpoint-rejected`,
`local-options-invalid`, `local-task-rejected`, `local-unavailable`, `local-timeout`,
`local-invalid-response`, `local-invalid-input`. No cloud fallback and no credentials are used.
Development tests inject fake fetch transports only.

Matching tests include the regressions where unrelated professional work, including systems
administration, numeric tokens, lowercase technology names without a matching skill, generic job
titles such as Backend Engineer, generic agile or collaborative prose, healthcare, and generic
project, team, customer, product, data, leading, testing or contract boilerplate, must hold for a
mandatory professional requirement; qualification headers and bare year expectations trigger the
guard; generic communication and documentation prose must not satisfy a Kubernetes requirement
while verified professional Kubernetes evidence does when a Kubernetes skill is eligible; an empty
skill vocabulary and a generic requirement without technology terms hold closed; and relevant
professional Rust evidence drafts when the requirement names Rust.
