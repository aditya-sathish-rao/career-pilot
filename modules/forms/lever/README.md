# W6-L Lever form reader

`readLever` binds the Lever apply route to the canonical posting and yields
a form snapshot. Page data is untrusted; every guard lives at this boundary.
No network access happens here: the page comes from an injected reader, so
tests run fully offline on synthetic pages. A live browser reader is a
separate, reviewed integration (Wave 6 pseudocode in
`docs/waves/architecture.md`) and is out of scope for this ticket.

W6-C (`modules/forms/contracts`, `parseForm`) is not in this base yet, so
the snapshot shape below is local to this module. It carries the fields
W6-C names - provider field ID, type, label, required flag and stable
option IDs - and should be reconciled with `parseForm` when W6-C lands.

## Exports (`index.ts`)

- `readLever(expected, reader)` - resolve to a frozen `FormSnapshot`, or
  throw a coded `Error` and produce no snapshot.
- `canonicalApplyUrl(expected)` - the one apply route a posting may bind to:
  `https://jobs.lever.co/{employer-board}/{posting-id}/apply`.
- `hashPostingContent(content)` - SHA-256 hex of the UTF-8 posting content.

## Inputs

Canonical posting (`expected`):

```json
{
  "provider": "lever",
  "employer-board": "example",
  "posting-id": "11111111-2222-3333-4444-555555555555",
  "content-hash": "<64 lowercase hex>",
  "url": "<optional canonical posting or apply url>"
}
```

Reader page (`LeverPage`, from the injected `reader(applyUrl)`):

```json
{
  "url": "https://jobs.lever.co/example/<posting-id>/apply",
  "posting-id": "11111111-2222-3333-4444-555555555555",
  "content": "posting text the hash is taken over",
  "content-hash": "<optional precomputed hash; must agree with content>",
  "fields": [
    {"id": "name", "type": "text", "label": "Full name", "required": true},
    {"id": "work-auth", "type": "select", "label": "Authorized?",
     "options": [{"id": "yes", "label": "Yes"}]}
  ]
}
```

Supported field types: `text`, `textarea`, `email`, `tel`, `url`, `number`,
`select`, `radio`, `checkbox`, `file`. `select`/`radio` fields must carry
non-empty `options` with unique stable ids.

## Snapshot

```json
{
  "provider": "lever",
  "employer-board": "example",
  "posting-id": "11111111-2222-3333-4444-555555555555",
  "apply-url": "https://jobs.lever.co/example/<posting-id>/apply",
  "content-hash": "<sha256 of page content>",
  "fields": [
    {"id": "name", "type": "text", "label": "Full name", "required": true},
    {"id": "resume", "type": "file", "label": "Resume", "required": false}
  ]
}
```

Field order follows the page. `required` defaults to `false`. The snapshot
is a deep-frozen copy; mutating the page afterwards cannot change it.

## Binding rules and stable error codes

Errors are `Error` with a `code` property; on any stop, no snapshot exists.

- `invalid-canonical-posting` - expected posting is malformed (wrong
  provider, bad board/posting slug, missing or malformed content-hash).
- `foreign-destination` - the page url (or a caller-supplied expected
  `url`) is not on the canonical Lever route for this posting: different
  host, board or posting in the path, http, userinfo, port, query,
  fragment, extra path segments, or (for the page url) the bare posting
  page instead of `/apply`. A caller-supplied expected `url` may be the
  canonical posting page or `/apply`; the page url must be `/apply`. One
  trailing slash is accepted on either route.
- `changed-posting` - the page `posting-id` differs, the page content hash
  differs from the expected `content-hash`, or a page-supplied
  `content-hash` disagrees with the page `content`.
- `invalid-page` - page or field shape is malformed (missing url,
  posting-id, content/hash, fields, option ids/labels; duplicate option id).
- `duplicate-field-id` - two fields share a provider field id.
- `unsupported-field-type` - a field type outside the supported set.
- `page-unavailable` - the injected reader threw or is not a function.

## Tests

```sh
node --test modules/forms/lever/*.test.mjs
```
