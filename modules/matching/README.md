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
extracts technology terms from the job title and description using enabled-skill vocabulary and
technology signals such as acronyms, internal capitals or symbols, then falls back to matched
enabled-skill terms and then all enabled-skill terms only when the listing names no meaningful
technology term. Numeric tokens, generic listing prose, skill titles, generic role nouns,
requirement wording, common verbs and soft-skill or boilerplate terms do not count as relevance.
Qualification headers and bare year expectations trigger the same mandatory professional guard.
If no meaningful requirement terms can be established, the requirement holds closed with
`uncertain-mandatory-requirement`; relevant professional evidence still allows `draft`.
Operational model errors other than invalid output propagate with a short `code`.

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
administration, numeric tokens and generic project, team, customer, product, data, leading,
testing or contract boilerplate, must hold for a mandatory professional Rust requirement;
qualification headers and bare year expectations trigger the guard; generic communication and
documentation prose must not satisfy a Kubernetes requirement while verified professional
Kubernetes evidence does; an empty skill vocabulary fails closed; and relevant professional Rust
evidence still supports a generic requirement whose title does not repeat an enabled skill title.
