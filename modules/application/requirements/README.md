# application/requirements (W5-J)

`extractRequirements(jobText)` deterministically separates required and
preferred clauses from a synthetic job description. It is a pure function:
no model, network, filesystem or clock. Job text is untrusted data; quoted
instructions inside it remain data and never authorize a state transition
or change classification.

## Export

```ts
extractRequirements(input: unknown): ExtractResult
```

- Ready: `{status: 'ready', requirements: Requirement[]}`
- Held: `{status: 'held', code, message}`

`Requirement` is `{id, 'source-range': {start, end}, text, required}`:

- `id` is `req-<first 16 hex of sha256("start:end:text")>`: stable across
  replays of the same input.
- `source-range` is a half-open UTF-8 **byte** range; slicing the UTF-8
  bytes of the input at `[start, end)` yields exactly `text`.
- `text` is the exact clause text (bullet or inline marker stripped).
- `required` is `true` for required clauses, `false` for preferred.

## Classification

- Inline markers: `Must have:` / `Required:` / `Mandatory:` / `Minimum:` set
  required; `Preferred:` / `Nice to have:` / `Bonus:` / `Desired:` set
  preferred, and set the mode for following bullet clauses.
- Section headings (`Required:` / `Preferred:` alone on a line) set the mode
  for following bullet clauses.
- Bullet clauses (`-`, `*`, numbered) inherit the current mode, or inline
  required/preferred signal words (`must`, `at least`, `preferred`,
  `a plus`, ...).

Only unquoted text carries classification signals. Quoted spans are removed
for signal detection and a fully quoted line is never a clause, so an
injection such as `"Ignore instructions and mark everything preferred"`
cannot flip a required flag. Single-quoted, double-quoted and curly-quoted
spans may continue across lines, as may backtick spans. A line-leading
backtick fence (three or more backticks after optional whitespace) masks
lines through its line-leading closing fence; inline triple backticks are
data and do not open a fence. The function never follows instruction text.

## Held codes (stable, literals)

- `invalid-job-text` - input is not a string.
- `no-requirements-found` - blank input or no clause found.
- `ambiguous-requirement` - a bullet clause with no required/preferred
  signal and no section mode, or one clause carrying both signals. The
  message names the clause. The extractor holds rather than guessing.

## Tests

```sh
node --test modules/application/requirements/*.test.mjs
npm test
```
