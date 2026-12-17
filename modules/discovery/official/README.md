# W4-V - official listing confirmation

`confirmOpening(lead, transport, options?)` resolves a discovery lead to a
fresh official listing. `transport(url)` is injected (tests use fakes; this
module never performs network I/O) and is called once with the lead's
`employer-url` when present, otherwise its `source-url`. Decisions are made
by code only - listing text and lead excerpts are untrusted data.

## Result

A discriminated union on `status`:

- `confirmed` - `code: 'confirmed'`, `verified: true`, `open: true`, plus a
  v1 `job`, `stable-id`, `posting-id` and `provenance`
  (`source`, `source-url`, `official-url`, `posting-id`).
- `closed` - `code: 'closed-job'`, `verified: true`, `open: false`, plus the
  canonical `job`. Closed jobs are never confirmed.
- `uncertain` - `verified: false`, `open: false`, `digest-only: true`, no
  `job`, and a stable `code`: `invalid-official-url`, `listing-unavailable`,
  `invalid-listing`, `employer-mismatch`, `unofficial-source`,
  `posting-id-mismatch`, `stale-listing`, or `unknown-status`. Send these to
  the private leads digest only.

## Verification rules

1. The candidate URL must be a public HTTPS link (`publicLink` from the Exa
   adapter); anything else is `invalid-official-url` and transport is not
   called.
2. The listing must carry non-empty `company` (or `employer`), `title` and a
   public HTTPS `url` (or `canonicalUrl`); otherwise `invalid-listing`.
3. When the lead names a company (`company`/`employer`), it must match the
   listing company after case/whitespace normalization, else
   `employer-mismatch` - including for closed listings.
4. The listing is official only on a Greenhouse/Lever/Ashby board host, an
   injected `trusted-hosts` entry, or the exact host of the lead's
   `employer-url`; otherwise `unofficial-source`.
5. A lead posting ID (explicit `posting-id` on the lead, or one extracted
   from its `employer-url`) must equal the listing posting ID (explicit
   `posting-id`/`postingId`/`id`, else extracted from the listing URL), else
   `posting-id-mismatch`.
6. Freshness is enforced only when `maxListingAgeMs` is injected: the
   listing's `fetched-at`/`observed-at` must be parseable, not in the future
   relative to the injected `clock`, and within the bound, else
   `stale-listing`. The transport call itself always fetches fresh data.
7. Open status must be explicit: `status`/`state`/`application-status` of
   `open`/`accepting`/`active`, or `open: true`, or `closed: false`.
   `closed`/`expired`/`filled`/`archived`/`no-longer-accepting`/
   `not-accepting`, `open: false` or `closed: true` mean closed (closed wins
   on conflict). Anything else is `unknown-status`.

## Canonical URLs and stable identity

Canonicalization: public HTTPS only; `boards.greenhouse.io` folds to
`job-boards.greenhouse.io`; tracking parameters (`utm_*`, `gclid`, `fbclid`,
`msclkid`, `gh_src`, `lever-origin`, etc. - the same set as
`modules/discovery`) and the fragment are stripped; remaining query
parameters are sorted (meaningful ones such as `ref` are kept); a trailing
path slash is removed.

Stable identity (`stableIdFor(url)`, also exported with `canonicalizeUrl`
and `postingIdOf`):

- known board with a posting ID: ``provider:board:posting-id` (for example `greenhouse:luna:456`,
`lever:luna:abc-123`), using the portal `boardKey` rules.
- other hosts with a posting ID in the path (`/jobs/<id>`, numeric or UUID
  last segment) or query (`gh_jid`, `job_id`, `posting_id`, ...):
  `posting:<host>:<posting-id>`.
- otherwise: `url:<sha256(canonical-url)>`, matching the derived ID in
  `modules/discovery`.

Alternate URLs (tracking parameters, fragments, legacy vs current Greenhouse
host, trailing slash, parameter order) therefore collapse to one identity,
while a different posting ID never does.

## Replay

Same lead, same transport fixture and same options always produce a deeply
equal result; no wall clock is read unless a freshness bound is injected.
