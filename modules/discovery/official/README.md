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
   public HTTPS `url` (or `canonicalUrl`/`canonical_url`); otherwise
   `invalid-listing`. Blank or non-string fields fall through to their
   alternatives, and conflicting listing `company`/`employer` hints are
   `invalid-listing`.
3. When the lead names a company (`company`/`employer`), it must match the
   listing company after case/whitespace normalization, else
   `employer-mismatch` - including for closed listings. Conflicting lead
   `company`/`employer` hints are `employer-mismatch`.
4. The listing is official only on a Greenhouse/Lever/Ashby board host, an
   injected `trusted-hosts` entry, or the exact host of the lead's validated
   `employer-url`; otherwise `unofficial-source`.
5. A lead posting ID (explicit `posting-id` on the lead, or one extracted
   from its `employer-url`) must equal the listing posting ID (explicit
   `posting-id`/`postingId`/`id`, else extracted from the listing URL), else
   `posting-id-mismatch`.
6. Freshness is enforced only when `maxListingAgeMs` is injected: the
   listing's `fetched-at`/`observed-at` must be parseable, the clock value and
   bound must be finite, the listing must not be in the future relative to the
   injected `clock`, and it must be within the bound, else `stale-listing`.
   The transport call itself always fetches fresh data.
7. Open status must be explicit: every non-empty `status`/`state`/
   `application-status` alias is inspected. Any `open`/`accepting`/`active`,
   or `open: true`, or `closed: false` is an open signal;
   `closed`/`expired`/`filled`/`archived`/`no-longer-accepting`/
   `not-accepting`, `open: false` or `closed: true` mean closed (closed wins
   on conflict across aliases and flags). No open signal and no closed signal
   is `unknown-status`.

## Canonical URLs and stable identity

Canonicalization: public HTTPS only; `boards.greenhouse.io` folds to
`job-boards.greenhouse.io`; the fragment and tracking parameters are
stripped (`utm_*`, `gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`,
`mc-cid`, `mc-eid`, `_hsenc`, `_hsmi`, `igshid`, `yclid`, `rb-clickid`,
`s-cid`, `mkt-tok`, `vero-id`, `oly-enc-id`, `oly-anon-id`, `gh-src`,
`gh-partner`, `lever-origin`, `lever-source`; underscore forms such as
`gh_src` match too); remaining query parameters are sorted (meaningful ones
such as `ref` are kept); a trailing path slash is removed. This module's
canonical form is stronger than `canonicalUrl` in `modules/discovery`, which
keeps non-`#` fragments, parameter order, trailing slashes and legacy hosts.
Identity parity with `modules/discovery` is therefore not guaranteed here and
is coordinator integration follow-up.

Stable identity (`stableIdFor(url)`, also exported with `canonicalizeUrl`
and `postingIdOf`):

- known board with a posting ID: `provider:board:posting-id` (for example
  `greenhouse:luna:456`, `lever:luna:abc-123`), using the portal `boardKey`
  rules. Reserved path slugs (`embed`, `jobs`, `boards`, `identify`) are
  never treated as board names; Greenhouse embed URLs derive the board from
  the validated `for` parameter so they collapse with the direct board URL.
- other hosts with a numeric or UUID posting ID in the path (`/jobs/<id>`)
  or a numeric/UUID last segment, or one in the query (`gh_jid`, `job_id`,
  `posting_id`, ...): `posting:<host>:<posting-id>`. Greenhouse embed URLs
  (`/embed/job_app?...&for=<board>&token=<id>`) yield the `token` as the
  posting ID, not `job_app`.
- otherwise: `url:<sha256(canonical-url)>`, derived from this module's
  canonical URL only.

Alternate URLs (tracking parameters, fragments, legacy vs current Greenhouse
host, trailing slash, parameter order) therefore collapse to one identity,
while a different posting ID never does.

## Replay

Same lead, same transport fixture and same options always produce a deeply
equal result; no wall clock is read unless a freshness bound is injected.
