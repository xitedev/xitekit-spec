# Changelog

## [Unreleased]

### Added

- `docs/backlog.md`: planned work after 0.3.0-alpha.1, as self-sufficient briefs (D35+ is tracked as in flight; a detail page, richer stats and a lazy stat widget are the next contract slice).

## [0.3.0-alpha.2] - 2026-12-05

Answers to the owner's questions U1–U5, the open questions of the xitekit-rs R2c and xitekit-vue R1.4a rounds, open questions 14 and 16, and three questions raised during the release, written down as decisions D35–D49 in `docs/decisions.md` (with a question map). Every change to the schemas is additive or a widening: no payload that validated against 0.3.0-alpha.1 is rejected, every fixture of 0.3.0-alpha.1 keeps its verdict and its expected output, and no existing fixture was edited. Rules that JSON Schema cannot express without rejecting payloads that validated before (D36 default validity, D41 unique filter names) are documented, not machine-checked (open questions 15 and 18).

### Behaviour to adopt

No JSON shape changes, but implementations that did the following change behaviour (not Breaking: no previously valid JSON becomes invalid and no existing fixture changes its expectation; the category is defined for pre-releases in `docs/versioning.md`). The list is complete for this release:

- **D36, filter defaults:** a backend that ignored a filter `default` (xitekit-rs R2c serializes and checks it but does not apply it) now applies it when the request has no `filter[x]` parameter of any shape and reports it in `meta.filters`; a blank `filter[x]=` clears it. A renderer sends the blank form that matches the filter's `state` when the user clears a filter that has a `default`.
- **D37, blank filter values:** a backend that answered a blank value, or a blank parameter of a shape the filter does not take, with a 422 or listed it in `meta.ignored`, now treats it as no value. The blank test runs on the value as sent, before the trim and the control-character test (a tab-only text value is blank). Text values are trimmed of Unicode White_Space: a backend whose trim removed only ASCII whitespace now also removes U+00A0, U+3000 and the rest of the N3 set.
- **D40, action answers:** a backend that answered an Inertia visit of a row or global action with a plain 422, 409 or 429 now answers `303` to the table page with the message in `props.errors` under the command key; 403 and 404 stay plain JSON `errorBody`, never an error page. Actions of dashboard widget tables are plain JSON calls answered with `buttonResponse` (a renderer that sent them as Inertia visits, and a backend that redirected them to the table's own page, change).
- **D41, control characters:** a backend that answered a control character in a `text`, text range or `async_select` filter value with a 500, or applied it, now answers 422 with the filter's key; a backend that refused one in a search term now replaces it with a space.
- **D42, `perPage`:** a backend that fell back silently for a `perPage` the table does not offer (xitekit-rs R2c) now lists it in `meta.ignored` as `{param: "perPage", value, reason: "not_allowed"}`. On a page table without `perPageOptions` every `perPage`, the table's own size included, is `disabled` (before, `disabled` for `perPage` was defined only for a widget with pagination off); a renderer does not send `perPage` there. **D42, options request:** a backend that answered 422 to an options request parameter now applies the lenient defaults (`limit` not an integer or below 1 → 20, above 100 → 100; a bad `cursor` → the first page).
- **D48, invalid filters on Inertia visits:** a backend that answered an Inertia visit (full or partial) or a document request of a table page with the 422 of S9 now renders the page (200) with the invalid filter dropped and its message in `props.errors`; plain-JSON clients keep the 422.

### Added

- D35, boolean filter states: *any* (a blank parameter, or no parameter when the filter has no `default`), *yes* (`1`), *no* (`0`); `nullable` adds no wire value and `0` never matches NULL; a "not set" choice needs `options` and `strategy: "custom"`. Described on `filter.schema.json` (`nullable` gains a description). Fixtures `filter/valid/{boolean-nullable,boolean-default}.json`.
- D36, filter `default`: MUST be a valid value for its filter, checked by the server when it builds the schema (never a 422, never dropped silently); applied by the server when the parameter is missing, on page tables and widget tables with `features.filters`. Described on `filter.schema.json` `default`.
- D37, blank filter values (empty or whitespace: the value, both range bounds, every list item) mean no value: nothing applied, nothing ignored, no 422; text values are trimmed of Unicode White_Space (the set of N3, not an ASCII-only trim), others read as sent; a range with one bound is half-open; the blank test runs on the value as sent, then text is trimmed, then the control-character test runs; a blank parameter of any shape is blank; with widget `features.filters` off every `filter[...]` is `disabled`.
- D38, `meta.filters` reports the typed state (booleans, option values with their type, integers within `safeInteger` for number filters with fractional or larger values left to open question 10, strings; `async_select` strings as sent). Described on `table-data.schema.json` `meta.filters`. Fixture `table-data/valid/typed-filters.json`.
- D39, global `action` commands: `POST {endpoint}/buttons/{key}` with `{}`. New `command.schema.json#/$defs/globalButtonRequest` (title `GlobalCommandRequest`, closed empty object); `buttonRequest` unchanged. Fixtures `command/valid/global-action.json`, `command/defs/globalButtonRequest/valid/empty.json`, `command/defs/globalButtonRequest/invalid/{row-key,fields}.json`.
- D40, answers to row and global action calls per client (table in `docs/decisions.md`, §3 of `docs/02-schema-contract.md`, `docs/dashboard.md`); a JSON success with nothing to say may be 204. Descriptions of `buttonRequest`, `buttonResponse`, `page.schema.json#/$defs/errors` and `validation-error.schema.json`. Fixtures `page/valid/table-command-error.json`, `validation-error/valid/{command-key,row-key}.json`, `validation-error/invalid/{key-leading-dash,dash-below-first-segment}.json`.
- D41, filter query rules: invalid values stay 422 (no `invalid` reason); filter names are unique (documented); `filter[k]` for a sort or filter field of a visible, unmasked column without a filter `k` is `not_allowed` (`unknown` and `masked` are tried first, Q13); control characters (U+0000–U+001F, U+007F–U+009F) in a text, text range or `async_select` value are a 422, an `async_select` value over 255 characters too; search terms replace them with spaces and are never a 422. Descriptions of `filter`, `table` `filters`, `table-data` `ignored` and `search`.
- D42, `perPage` and the options request: a `perPage` the table does not offer falls back to `perPage` and is reported as `not_allowed` with its value (Q13's `not_allowed` extended to "a value the table does not offer"; no new enum value); without `perPageOptions` any `perPage` is `disabled`. The options request is lenient and bounded and never a 422 for its own parameters. Descriptions of `table.schema.json` `perPageOptions`, `table-data` `ignored`, `options.schema.json#/$defs/request`.
- D43, commands in the renderer: fail closed on any command that does not validate; `can.<commandKey>: false` hides it; row links win over `href`, a bad row link drops the command; `confirm: ""` still asks; a `link` with `confirm` is never a plain anchor. Descriptions of `common.schema.json#/$defs/{confirm,can}`, `command.schema.json` and `href`, `table-data` row `links`.
- D44, the `meta.ignored` notice (each line, which echoes the address, MUST be rendered as escaped plain text, never as HTML) and five dictionary keys in en, uk, ru and ka: `ui.table.ignored.{title,unknown,masked,not_allowed,disabled}` (149 keys, 120 under `ui.*`; the ka texts await native review: Q21 of the 0.1.0-alpha.1 list, not open question 21). The `not_allowed` text reads "not allowed for this table", because D42 also reports `perPage` values with it; "masked" is translated as masked, not hidden, in uk, ru and ka.
- D45, `select` values: `multiple` is always an array, `[]` for nothing; `nullable` clears a single select to `null`; values outside the options are kept or dropped as described; `attrs` on a select has no defined effect. Description of `field.schema.json#/$defs/select`.
- D46: `page.back.href` and layout `back` stay `href`; a non-preset form answers a JSON client with `saveResponse` including `status`. Descriptions of `form.schema.json` `saveResponse` and `back`, `layout.schema.json` `back`.
- D47, the case DSL: a protocol step may list expected response `headers` (`null` for a header that must be absent; `Location` stays `location`); forms and commands of `input.json` may declare `throttle: {maxAttempts, decaySeconds, key?}` (`case-input.schema.json#/$defs/throttle`). Fixtures `case-protocol/invalid/{header-location,header-number-value,headers-empty}.json`, `case-input/invalid/{throttle-zero-attempts,command-throttle-without-decay}.json`.
- D48, client classes: a request is an Inertia visit (`X-Inertia: true`), else a plain-JSON client (`X-Xitekit: 1`), else a document request; "a JSON client" in D20, D22, D26 and D40 is the plain-JSON class. Invalid filter values on Inertia visits and document requests: the page is rendered with `props.errors`, the invalid filter dropped, no redirect, errors for that response only; the general rule that an Inertia request never gets a non-Inertia 4xx JSON body for a problem the user can correct. Fixture `page/valid/partial-data-with-filter-errors.json`.
- D49, a proposal only: `docs/proposals/0001-detail-page-and-stat-values.md` (a detail page kind, richer stat values with `date`/`datetime` first, a lazy stat loaded like a lazy table widget, and the note that a fixed sort for a lazy table widget needs no spec change; no schema, fixture or type). Open question 6 (lazy stats) points at it.
- Case DSL: `table.filters[].default` and `table.perPageOptions` (`case-input.schema.json`); fixtures `case-input/invalid/{filter-default-empty-list,per-page-options-zero}.json`.
- Access case `access/table-query-rules` (required): a filter default applied without the parameter and cleared by a blank one, a blank range, `not_allowed` and `unknown` filter keys, a trimmed text filter reported typed, a control character answered 422, the order of the blank test, the trim and the control-character test (a tab-only value is blank, a tab inside a value is 422, U+00A0 and U+3000 are trimmed), an offered and a not offered `perPage`, and a bad date sent as a full and a partial Inertia visit answered with the page and `props.errors` (D36, D37, D38, D41, D42, D48).
- Access case `access/rate-limited-submit` (required): `profile.password` with `throttle`; the throttled Inertia submit answers 303 without `Retry-After` and the next visit carries the message under the declared key; the JSON client gets 429 with `Retry-After: 60` (D26, D47).
- `check:cases`: filter defaults applied and cleared (D36, D37); action calls answered per client, widget actions never Inertia visits or 303 and their `buttons/` answers checked like any JSON client's (D40); an Inertia visit of a table page never 422 (D48); `Retry-After` whole seconds, only on a 429 and never pinned absent on one, and declared throttles reached with the D26 answers, a command's throttle key being its command key (D47); a 422 of a table step never names a filter whose parameter is blank (D37). `check:gates` tests each rule both ways (276 gate tests).
- Open questions 17–21 (the numbered list of `docs/decisions.md`; not Q17–Q21): `nullable` on non-boolean filters, a machine check of filter `default` validity, an `attrs` allowlist for `select`, a detail page kind, stat value types.

### Changed

- The key pattern of `validation-error.schema.json` error bags and `page.schema.json#/$defs/errors` allows `-` in the first segment, so a command key such as `mark-paid` can carry a message (D40). A widening: every key that matched before still matches.
- The key pattern of `common.schema.json#/$defs/can` allows `-` after the first character, like a command `key`, so `can.<commandKey>` can hide every command, `mark-paid` included (D43). A widening. Fixtures `common/defs/can/valid/command-key-with-dash.json`, `common/defs/can/invalid/{leading-dash,non-boolean,uppercase-first}.json`.
- §2.3 of `docs/02-schema-contract.md` shows the schema shape of commands (`scope`, `kind`, top-level `confirm`; no `global` flag, no nested `action`) and the renderer rules (D43); §3, §8.1, §8.3 and §8.14 carry D36–D42 and D48; the options rows of §3 and §5 show the request of `options.schema.json` (`search`, `limit`, `cursor`, `values`) instead of the old `q=` and `page=`.
- S9's first bullet and the D20 table row read "for plain-JSON clients (D48)".
- `case-protocol.schema.json` compares the listed response headers instead of none but `Location`; `case-request.schema.json` and `docs/fixtures.md` make the runner rule for page URLs a MUST: a step without `headers` that `GET`s the case's `table.url` is sent as the plain-JSON table data call (`Accept: application/json`, `X-Xitekit: 1`), one on any other page URL (`dashboard.url`) as an Inertia visit; a page URL is never requested bare (D48). Every existing step keeps the answer it expects.
- Open questions 14 (resolved by D47) and 16 (resolved by D38); 15 now also covers filter names (D41); 13 notes D46.
- `scripts/gen-types.mjs` emits a closed object without properties as `Record<string, never>` instead of an empty interface, so `GlobalCommandRequest` rejects any key, as its schema does (D39); `tests/types/smoke.ts` pins it.
- Regenerated `types/index.d.ts` (`GlobalCommandRequest`, `CaseThrottle`, case-protocol `headers`, case-input `default`, `perPageOptions` and `throttle`, descriptions).
- README: the `check:cases` row lists the new rules.
- `docs/versioning.md` defines the pre-release category "Behaviour to adopt".

### Known gaps

- No access case runs an action call as an Inertia visit (D40): the case formats cannot describe the toasts or the table page a successful visit lands on; `check:cases` lints the statuses of such steps, unit fixtures pin the bodies.
- D36 default validity and D41 unique filter names are not machine-checked (open questions 18 and 15).
- The options request (D42) has no case format.

## [0.3.0-alpha.1] - 2026-12-05

Answers to the xitekit-rs R2b questions and question 1 of the xitekit-vue R1.3b table round, written down as decisions D26–D34 in `docs/decisions.md`. Clarifications, documented rules, a backward-compatible `enum` addition and new valid fixtures: every fixture of 0.3.0-alpha.0 keeps its verdict and none was edited, and no payload that validated against 0.3.0-alpha.0 is rejected. Rules that JSON Schema cannot express and that a checker could only enforce by rejecting payloads that validated before (D28, D29) are documented, not machine-checked (open question 15).

### Added

- D26, rate-limited submits: a page-form or preset endpoint over a rate limit answers an Inertia visit with `303 See Other` to the form page (no `Retry-After` on the redirect) and the message in `props.errors` of the next visit, one string under one key; any other client gets `429 Too Many Requests` with `Retry-After` in whole seconds (rounded up, at least 1) and the body `common.schema.json#/$defs/errorBody` (`{message}`). No password is echoed in either answer. Documented in `docs/decisions.md`, `docs/dashboard.md` ("Failed submits"), §5 and §8.6 of `docs/02-schema-contract.md`, and the descriptions of `form` (`presetRules`), `auth` (`response`), `page` (`errors`), `validation-error` and `common` (`errorBody`).
- `case-protocol.schema.json`: status `429`. A 429 step without `body` expects exactly `{message}`, whose text is not compared; response headers other than `Location` (`Retry-After`) are not compared.
- `check:cases`: an Inertia submit of a page form is never answered 429 (D26), and a 429 step carries `{message}` only (no body file, no schema other than `common.schema.json#/$defs/errorBody`). `check:gates` tests both rules (a 429 with a body file included) and the allowed 429 variants (with and without a body, and with an empty `message`, which `errorBody` allows).
- D27, the key of the throttle message: `email` on `auth.*` presets, a field path the server chooses on other forms; no form-level key. Renderers MUST show an error whose key matches no rendered field in the form-level error alert.
- D28, unique input names: the input names of a form (every field `name`, plus `<name>_confirmation` for a `text` field with `confirmation: true`) MUST be unique. Described on `form.schema.json` `fields`, with an invalid example in `docs/decisions.md` and a conformance note in `docs/fixtures.md`; not checked by `check:schema` (open question 15).
- D29, labels of application fields on preset forms: a field the server adds to a preset form that the dictionaries do not label MUST carry `label`; a renderer falls back to the field name and MAY warn in development.
- D30, asset version: every Inertia `GET` visit sends `X-Inertia-Version`; on a mismatch the server answers `409` with `X-Inertia-Location` and the client does a full page load. Backends document how they compute the version; tests that act as Inertia clients send it (`docs/dashboard.md`, `docs/fixtures.md`, `case-request.schema.json` `headers`). No schema change.
- D31, remember-me is optional in `auth.login`; when present it stays a `type: "boolean"` field.
- D32, boolean filter wire value: a `boolean` filter without `options` is sent as `filter[x]=1` / `filter[x]=0`; any other value is an invalid filter value, 422 with the key `filter.x` (S9). A boolean filter with `options` sends the option values. Described on `filter.schema.json`, in §3 and §8.1 of `docs/02-schema-contract.md` and in `docs/fixtures.md`.
- D33, `errors` on partial reloads: a server SHOULD send `errors` (`{}` when empty) in every Inertia response, partial reloads included; renderers MUST NOT treat an absent `errors` on a partial reload as "no change" for the table's own error area. `errors` stays optional in `page.schema.json#/$defs/partialProps`.
- Fixtures: valid `auth/valid/login-without-remember.json` (D31, pinned in `REQUIRED_FIXTURES`), `auth/valid/profile-edit-application-field.json` (D29), `page/valid/auth-login-throttled.json` (D26, D27), `page/valid/partial-data-with-errors.json` (D33), `common/defs/errorBody/valid/too-many-attempts.json` (D26), `filter/valid/{boolean,boolean-options}.json` (D32); invalid `case-protocol/invalid/too-many-requests-with-location.json` (a 429 is not a redirect).
- Open questions 14 (response headers and rate limits in the case DSL), 15 (machine check for unique input names) and 16 (applied state of a boolean filter in `meta.filters`).

### Changed

- D34: the reorder request shape (`table.schema.json#/$defs/reorderRequest`, `{op: "up"|"down", key}` / `{op: "order", keys}` with reassign-existing-order semantics, checked as S9 says) is confirmed as it is; open question 3 is resolved. §3 of `docs/02-schema-contract.md` shows the confirmed shape instead of `{key, toIndex}`.
- The S3 rule for steps without a body covers 429 (`docs/decisions.md`, `docs/fixtures.md`, `case-protocol.schema.json`).
- Regenerated `types/index.d.ts` (status `429` in `CaseProtocolStep`, descriptions).
- README: the `check:cases` and `check:gates` rows mention the rate-limit rules.

### Known gaps

- The 429 with `Retry-After` and the throttled 303 have no access case: the case formats cannot express response headers or a rate limit (open question 14).
- D28 and D29 are not machine-checked; enforcing them would reject payloads that validated before.
- The applied state of a boolean filter in `meta.filters` is open (16), so no table-data fixture shows one.

## [0.3.0-alpha.0] - 2026-12-04

Release for the pilot path login → app layout → dashboard → table. Every entry is relative to 0.2.0-alpha.0. Every valid fixture of 0.2.0-alpha.0 stays valid and every invalid one stays invalid, and no 0.2.0-alpha.0 fixture was edited except `auth/valid/login.json`, which gained the optional `links`. The URL rules are stricter (see **Breaking**): payloads that 0.2.0-alpha.0 accepted can now be rejected if they put whitespace or control characters in a link, percent-escapes, dot segments or other characters outside `A-Z a-z 0-9 . _ ~ -` in a protocol endpoint, an absolute or off-site URL in a redirect, command `href`, row link, client action or page `url`, or `.`/`..` or a key containing `/` or `\`, and a notification `url` must be same-origin. A pre-filled password input is rejected too (D20), and every plain-JSON call under `/_xk/` needs `X-Xitekit: 1` (D24). The decisions are D14–D25 in `docs/decisions.md`; the dashboard, page and auth contracts are in `docs/dashboard.md`.

### Breaking

- Same-origin action URLs (`docs/decisions.md`, "Same-origin action URLs"). New `common.schema.json#/$defs/localHref`: an app-relative path starting with a single `/`, `pchar` segments that are never empty, `.` or `..`, no percent-escape of `.`, `/` or `\` in the path, optional query and fragment; no scheme, no absolute or protocol-relative URL (`//host`, `/\host`, `\\host`), no backslash, whitespace or control character anywhere. It replaces `href` on `page.redirectAfterSave`, `form.schema.json#/$defs/saveResponse` `redirect`, `auth.schema.json#/$defs/response` `redirect`, `command.schema.json#/$defs/buttonResponse` `redirect`, command `href`, `table-data` row `links`, `clientAction.url` (topbar items, palette results) and the Xitekit page `url`. An `https:` or `mailto:` value in those fields was valid in 0.2.0-alpha.0 and is now rejected; no 0.2.0-alpha.0 fixture used one. Display links (menu, breadcrumbs, `back`, cells, stat `href`, media, avatar, brand) keep `href`; auth `links` are `navHref` and notification `url` is `localHref` (D21, below).
- `common.schema.json#/$defs/endpoint` is segment-wise: `/`-separated segments of `A-Z a-z 0-9 . _ ~ -`, no `.` or `..` segment, no empty segment, no `%`, `\`, whitespace, query or fragment. Before, any path without whitespace, `?` or `#` passed, so `/`, `/_xk/a/` and non-ASCII segments that 0.2.0-alpha.0 accepted are rejected. Form and table `endpoint`, the case DSL endpoints and the lazy widget `url` use it; preset endpoints add `^/_xk/(auth|profile)…`. No fixture changes.
- `common.schema.json#/$defs/href` rejects control characters (C0, DEL, C1) and any whitespace anywhere in the string, including tab, CR, LF, NBSP, U+2028 and U+FEFF. `/\t/evil.example` used to pass and resolve to `//evil.example`. Spaces in a link must be percent-encoded. Every display link field already used this definition; no field had its own pattern.
- A string `common.schema.json#/$defs/key` is never `.` or `..`: keys are appended to endpoints as one `encodeURIComponent` path segment (`PUT {endpoint}/{key}`), which leaves dot segments as they are.
- A string `common.schema.json#/$defs/key` never contains `/` or `\`. Such a key becomes `%2F` or `%5C` in a row link, page URL or redirect, which `localHref` rejects, so a backend with path-like keys (file paths, nested slugs) could never conform; it needs another key. `common/defs/key/invalid/{slash,backslash}.json`.
- Notification `url` is `localHref` instead of `href` (D21): an absolute, `mailto:` or `tel:` notification URL that 0.2.0-alpha.0 accepted is rejected. No fixture used one.
- D24: every plain-JSON call under `/_xk/` (table data, options, selection, actions, reorder, reveal, form load, resolve, validate and JSON save, lazy widgets, palette, notifications poll, uploads) carries `X-Xitekit: 1`; the server answers 400 without it, before routing and access checks. Clients of 0.2.0-alpha.0 did not send it. Inertia visits and page URLs are unaffected.
- D25, computed target URLs: the update target of a form with a `model` is exactly `endpoint + "/" + encodeURIComponent(String(model.key))`; the endpoint never ends with `/` and is never `/`, the client inserts exactly one `/` and never strips, adds or normalizes slashes, and the computed URL must match `localHref`. `check:schema` computes it for forms, auth forms, Xitekit form pages and case step bodies. With the `endpoint` and `key` rules above, the only new rejection is length: an endpoint near its 2048-character limit whose update target exceeds the 2048 characters of `localHref`. The same rule is written down for every `{endpoint}/{suffix}` target (`buttons/{key}`, `actions/{key}`, `actions/runs/{runId}`, `options/{name}`, `upload/{name}`, `resolve`, `validate`, `selection`, `reveal`, `reorder`). `form/invalid/model-endpoint-{root,trailing-slash}.json`, `form/invalid/model-target-too-long.json`, `page/invalid/form-model-target-too-long.json`, `common/defs/endpoint/invalid/root.json`.
- D20: a password input (`inputType: "password"`, and the `<name>_confirmation` input of a field with `confirmation: true`) is never pre-filled; `check:schema` rejects a form whose `values` carry a non-empty value for one, on forms, auth presets, Xitekit pages, resolve patches and case step bodies.

### Added

- Page kind `dashboard` (`schema/dashboard.schema.json`): `{$v, kind, id, title?, description?, grid?: {cols}, widgets}`. Widgets are discriminated by `type`:
  - `stat`: `id`, `label`, `value`, optional `delta` `{value, direction, tone?, unit?}`, `icon`, `href`, `span`. The client formats values; there is no `formatted`. Stats the actor may not see are absent; stats are never masked.
  - `table`: `id`, `title?`, `span?`, `features?`, and either `table` + `data` (embedded table schema and first page) or `url` (lazy, `GET` under `/_xk/` answering `$defs/tableWidgetResponse` `{table, data}`).
  - `$defs/tone` (`success`, `danger`, `warning`, `neutral`, `info`).
- Numbers on the wire (D19): `common.schema.json#/$defs/safeInteger` (|n| <= 2^53−1) and `$defs/decimal` (canonical non-integral decimal string). `stat.value` is a safe integer, a canonical decimal string or money at the canonical currency scale; `delta.value` follows the same rule (a money amount string for a money stat without `unit`); `up`/`down` need a non-zero magnitude. Older number-typed keys are listed in open question 10.
- `span` is measured in `grid.cols` (12 without `grid`) and may not exceed it; `grid.cols` has its own description.
- Table widget `features` (`$defs/tableFeatures`): `{pagination, sort, filters, search, selection}`, all `false` by default. A flag that is off means no control on the client, and the matching query parameters on the lazy URL are ignored with reason `disabled`. Embedded widgets may only enable `selection`.
- Lazy widget transport (`docs/dashboard.md`): plain JSON `GET` with `Accept: application/json` and `X-Xitekit: 1`, bare `{table, data}` body, 400 without the header, 403/404 with the S3 bodies, 401/419 to the session-expiry handling, 5xx to the widget error state.
- `schema/page.schema.json`, the Xitekit page (D16): component `Xitekit` for every kind, payload in `props.schema` (form, table or dashboard), shared props in `props.xk`, a table page's first page in `props.data`, Inertia `errors` (one string per key, D23); an `auth.*` preset page must carry `xk.layout` with `kind: "auth"` (D18).
- Auth links: `auth.*` preset forms may carry `links: {forgot?, register?}` (`navHref`, D21). An absent link is not rendered, which is how a backend disables registration or password reset. Rejected on other forms.
- Case DSL: `subject: "dashboard"`, `input.json` `dashboard` (stat aggregates `count` and exact `sum` inside the actor scope, lazy table widgets with their own `tableId` and `endpoint`), request step `headers`, protocol status 400.
- Access case `access/dashboard-widgets` (required): hidden revenue stat absent for manager and readonly, in-scope counts and sums, lazy widget 200/403/404/400, ignored query parameters. `check:cases` lints dashboard cases against the DSL and `seed.sql`.
- `check:schema` rejects a dashboard with duplicate widget ids, duplicate embedded `table.id` values, or a `span` wider than `grid.cols`, and applies the SearchSpec rules to embedded tables and lazy table responses.
- `check:schema` fails when a fixture consumers pin by name is missing (`REQUIRED_FIXTURES` in `scripts/validate.mjs`: dashboard, every auth preset, the auth layout, the Xitekit page).
- Fixtures: `dashboard/{valid,invalid,defs}`, `page/{valid,invalid}`, `common/defs/endpoint`, new `common/defs/href` negatives (tab, CR, LF, space, NBSP, U+2028, U+FEFF, NUL, DEL, C1), `auth/valid/{register,forgot,reset,verify,profile-edit,login-without-links,login-registration-disabled}.json`, `auth/invalid/{register-email-without-autocomplete,profile-edit-with-model,links-*}.json`, `form/invalid/links-without-preset.json`, `layout/valid/auth.json`, `layout/invalid/auth-with-*.json`, `shared-props/valid/auth-page.json`, `case-input/invalid/dashboard-*.json`, `case-request/invalid/header-*.json`.
- Dictionary keys in en, uk, ru and ka: `auth.<preset>.submit` for register, forgot, reset, verify and twofactor; `auth.profile.save`, `auth.profile.update_password`; `auth.field.name`, `auth.field.code`; `auth.login.forgot_link`, `auth.login.register_link`; `ui.dashboard.title`, `ui.dashboard.delta_up`, `ui.dashboard.delta_down`, `ui.dashboard.delta_flat`; `ui.password.new`.
- `check:gates` tests for the dashboard fixtures and rules, lazy URL and href variants, stat encodings, the auth layout and links, the Xitekit page, the dashboard access case, and the required fixtures.
- D20, validation errors on page forms: a failed submit of a page-mode form by an Inertia visit (every `auth.*` and `profile.*` preset included) answers `303 See Other` to the form page, and the next visit carries the errors in `props.errors`; modal and drawer forms, live validation, filters and JSON clients keep 422 with `validation-error.schema.json`. Password values are never echoed, neither in `props.errors`, the form `values`, shared props nor any other prop; there is no `old` prop. Schema descriptions of `form`, `auth`, `page` and `validation-error` say which mode gets which answer; `docs/dashboard.md` has the auth flow.
- Access case `access/page-form-errors` (required): two failed `profile.password` submits answer 303 to `/profile/password`, the next visit carries the error, neither submitted password comes back. Case DSL: protocol status 303 with `location` (required on 303, allowed on 302 only), `input.json` `form.url` (required for page forms). `check:cases` lints page forms (Inertia submit, 303 to `form.url`, never 422, errors in the next visit) and scans every form case for echoed password values. `check:schema` applies the rules JSON Schema cannot express to case step bodies that name a schema.
- Fixtures: `common/defs/localHref/{valid,invalid}`, `common/defs/endpoint/invalid/{protocol-relative,https-absolute,javascript,tab,newline,encoded-dot-dot}.json`, `common/defs/key/invalid/{dot,dot-dot}.json`; six single-change negatives (`//evil.example/x`, `/\evil.example`, `https://evil.example/x`, `javascript:alert(1)`, tab, newline) for each of form `endpoint`, `auth.login` endpoint, `redirectAfterSave`, save, auth and row-command `redirect`, command `href`, `clientAction.url`, table `endpoint`, row link and page `url`; `form/invalid/submit-action-key.json`; valid `form/valid/page-redirect.json`, `command/defs/buttonResponse/valid/redirect.json`; D20 negatives `auth/invalid/{login-password-value,profile-password-confirmation-value,profile-password-current-value}.json`, `page/invalid/{auth-login-errors-password-echo,old-input-prop,values-prop}.json`, `field/invalid/password-with-{default,value}.json`.
- `common.schema.json#/$defs/navHref` (D21): a `localHref` or an absolute `https://` URL without userinfo, navigation only; used by auth `links`.
- `page.schema.json#/$defs/partialProps`: a partial reload (`only: ["data"]`) validates with `props` reduced to `data` and/or `errors` (closed, at least one).
- `check:schema` applies the payload rules inside Xitekit pages: dashboard rules (unique ids, span) for `kind: "dashboard"`, SearchSpec rules for `kind: "table"`, besides the password rule for forms. Money stats and money deltas without `unit` must have exactly the ISO 4217 minor unit as scale (the oracle's table, now shared in `scripts/lib.mjs`); this also covers the expected dashboard files of access cases, so `117.740` USD fails.
- Case DSL: `input.json` form fields may set `confirmation`. Runners send `Accept: application/json` and `X-Xitekit: 1` on every step under `/_xk/` without `headers` (D24); `check:cases` requires 400 for a step under `/_xk/` that sets headers without `X-Xitekit: 1` and without `X-Inertia`, comparing header names case-insensitively.
- `access/page-form-errors` gains a JSON-client submit answered 422 with a `validation-error` body (D22), and the `profile.password` field has `confirmation: true` with a submitted `password_confirmation`.
- Fixtures: `common/defs/navHref/{valid,invalid}`, `common/defs/key/invalid/{slash,backslash}.json`, `auth/valid/login-external-register.json`, `auth/invalid/links-{http,userinfo}-register.json`, `notifications/invalid/url-*.json`, `page/valid/partial-{data,errors}.json`, `page/invalid/{partial-*,errors-list-value,errors-empty-message,dashboard-span-exceeds-cols,table-search-allowlist-undeclared}.json`, `dashboard/valid/stat-money-jpy.json`, `dashboard/invalid/{stat-money-scale-*,delta-money-scale}.json`.
- `docs/dashboard.md`; decisions D14 (dashboard), D15 (auth layout and preset labels), D16 (Xitekit page), D17 (widget table ids), D18 (auth layout rule), D19 (numbers on the wire), D20 (page-form errors and password echo), D21 (auth and notification links), D22 (preset endpoints speak Inertia first, JSON clients get 422), D23 (one error string per key in `props.errors`), D24 (`X-Xitekit: 1` on every JSON call under `/_xk/`), D25 (computed target URLs), and the same-origin URL rule.

### Changed

- `layout.kind` accepts `auth` (`app | guest | auth`). `kind: "auth"` forbids `topbar`, `showNotifications` and `collapsibleSidebar`. `auth.*` presets render in `auth`: the server must send it, and the client falls back to `auth` only when no layout arrives (D18). Consumers with an exhaustive switch over `layout.kind` need a branch for `auth`.
- A preset form without `title` or `submit.label` takes them from the dictionary keys listed in D15 (previously renderer-defined); a new-password input without `label` uses `ui.password.new`. Every preset posts with `POST`, `profile.edit` included.
- `meta.ignored` may list `page` and `perPage` (reason `disabled`) for lazy dashboard widgets with pagination off.
- Expected `*.schema.json` files in conformance cases may be `kind: "dashboard"`; steps without a body may be 400.
- `auth/valid/login.json` carries `links`; its previous content is `auth/valid/login-without-links.json`.
- `check:gates` `restore()` removes paths a test created that do not exist in the repository. `mustPass` gates check that allowed variants (lower-case header names, a form page URL with a query, a successful 303 elsewhere) pass.
- Within this release: `props.errors` of a Xitekit page has ONE message string per key (D23; several messages are joined server-side with `" "`); it first accepted lists too. The 422 body (`validation-error.schema.json`) keeps lists. `props.errors` did not exist in 0.2.0-alpha.0.
- Within this release: an `auth.*` preset page must carry `xk.layout` with `kind: "auth"` (D18); `page/valid/auth-login-without-layout.json` moved to `page/invalid/`. The client fallback to `auth` stays as renderer robustness only.
- Within this release: auth `links` are `navHref` instead of `href` (D21), so `http:`, `mailto:`, `tel:` and `?query` links are rejected and `https://` links may not carry userinfo.
- `check:cases` page-form lint follows D20 in both directions: an Inertia submit is never 302 or 422; a 303 to `form.url` (query included) must be followed by the visit of that `Location` with errors, a 303 elsewhere is a successful save (never to the endpoint); a JSON client gets 422 with a `validation-error` body and never a 302 or 303. `Location` values are part of the leak and password-echo scans.
- Table widget features: a control is shown only when the widget flag is on and the table offers the feature (`docs/dashboard.md`).
- Regenerated `types/index.d.ts` (new `LocalHref`, `Dashboard`, `DashboardWidget`, `StatWidget`, `StatValue`, `StatDelta`, `Tone`, `TableWidget`, `EmbeddedTableWidget`, `LazyTableWidget`, `TableWidgetFeatures`, `WidgetUrl`, `TableWidgetResponse`, `DashboardGrid`, `SafeInteger`, `Decimal`, `StatDeltaMagnitude`, `NumberMagnitude`, `MoneyMagnitude`, `ZeroMagnitude`, `AuthLinks`, `NavHref`, `XitekitPage`, `XitekitPageProps`, `XitekitPartialProps`, `XitekitPagePayload`, `XitekitPageErrors`, and the case DSL types `CaseDashboard`, `CaseDashboardWidget`, `CaseStatWidget`, `CaseTableWidget`, `CaseAggregate`). Some numbered aliases (`PlainText1`, `Identifier1`, …) are renumbered by the generator; import the titled types instead.

### Known gaps

- Q15, Q16, Q18, Q20 and Q21 stay open; widget refresh and more widget types are deferred (open questions 5, 6). Open questions 8, 9, 10, 12 and 13 in `docs/decisions.md`: delta period label, default layout for non-auth pages, number rule outside dashboards (including integer `key` values above 2^53-1; large ids are string keys), width without `span`, the display links that keep `href`. Open question 11 (error bag values) is closed by D23.

## [0.2.0-alpha.0] - 2026-12-04

Review fixes and owner decisions for the 0.1.0-alpha.1 pull request. 0.1.0-alpha.1 was never merged into `main`; it is kept as a heading for the record, and this release goes out from the same branch. Every entry below is relative to 0.1.0-alpha.1. The decisions are written down in `docs/decisions.md`.

### Breaking

- Auth and profile pages are `kind: "form"` with an optional `preset` (`auth.login`, …, `profile.password`). The `auth.*` and `profile.*` kinds are rejected. The preset rules (page mode, no model, `/_xk/auth|profile/*` endpoint, `autocomplete` on password and email inputs) apply to any form with a preset; `auth.schema.json` is the form schema with `preset` required. (Q1)
- Options requests accept only `search`, `limit` and `cursor`; `q` and `page` are rejected. (Q6)
- Notifications use `createdAt` instead of `created_at`. Every wire key is camelCase, and `check:schema` fails on a schema property name that is not. (Q8)
- Phone `country` is the region of the number itself, derived from the number; the default region for input is the field option `country`. Non-geographic numbers (+800, +808, +870, +878, +881, +882, +883, +888, +979) are rejected by `phone.schema.json` and parse to the new error `non_geographic`. `docs/02-schema-contract.md` §8.13 is corrected. (Q11)
- A masked cell may carry only `v`, `masked`, `class`, `color` and `icon`; `formatted`, `text`, `format`, `href`, `tooltip`, `popover`, `items`, `media`, `props`, `id` and the rest are rejected. A masked column rejects the `copy`, `link` and `quick_filter` decorations. (B1)
- Mask kinds `email`, `partial` and `full` are removed; only `phone` is defined. (N8)
- The canonical money scale is the ISO 4217 minor unit, not the CLDR digits (HUF `12.50`, IQD `1.500`); codes without a numeric minor unit (XAU, XXX, …) are `invalid_currency`. (S4)
- Search semantics that implementations must follow: `search[key]=` on an `exact[]` key compares with `=`; in strict mode a relation key is ignored with reason `disabled`; `enabled: false` ignores `search=`, `search[key]=` and `strict=` with reason `disabled`; every LIKE carries `ESCAPE '\'`; tokens split on Unicode White_Space and `minLength` counts code points; `keyExact` ignores leading zeros and keys above 2^63−1. (S5, S6, S7, N1, N2, N3)
- A SearchSpec whose `allowlist`, `normalize` or `strategy` names a key that is not in `fields`, `exact` or a relation is invalid. (S6)

### Added

- `docs/decisions.md`: resolved decisions Q1–Q14, Q17, Q19, Q22 and review items, the boundary of the camelCase rule, backend requirements for case folding (SQLite, PostgreSQL, MySQL), and the questions still open.
- Access cases `filter-invalid-422` (422 with dotted filter keys; the legacy `filter=a:1;b:2` string is ignored as `unknown`) and `reorder-policy` (reorder, moveUp, moveDown checked against policy and scope per call). (S9)
- `table.schema.json#/$defs/reorderRequest`, `common.schema.json#/$defs/errorBody`, and the DSL keys `table.reorder` and filter `title`.
- 422 path rules for list elements (`items.0.name`) and range filter bounds (`filter.createdAt.from`, `.to`), with fixtures. (Q7)
- `data` in case manifests: `cldr`, `icu`, `libphonenumber`, `iso4217` versions the expected strings depend on. (Q10, N7)
- Search cases: `strict-relation-key`, `field-exact-no-partial`, `field-exact-equal`, `strict-escape`, `key-exact-leading-zeros`, `key-exact-overflow`, `search-disabled`, `hidden-column-key`, `full-text-fallback`, `relation-field-search`, `whitespace-nbsp`, `zero-width-not-space`, `min-length-code-points`. (S5–S7, N1–N4)
- Money vectors for HUF, IQD, IDR, CLF, XAU and XXX; phone vectors for non-geographic numbers.
- Invalid fixtures for masked cells and columns, snake_case keys, auth kinds, options `q`/`page`, undeclared search keys.
- `check:gates`: runs the gates on deliberately broken temporary copies of the repository and expects each to fail; part of `npm run check` and CI.

### Changed

- `check:cases` leak scan also matches formatted forms of a leaked number: any 7 consecutive digits of a leak (more than any mask `keep`) inside the digits of a received string. `reveal-audit` lists leaks for manager and readonly. (S1)
- `check:cases` fails when a required access case is missing or a directory under `fixtures/access/` has no `case.json`. (S2)
- Protocol steps without a body: empty, or exactly `{message}` for 403 and 404; runners apply `leaks` to actual responses, error bodies included. (S3)
- `check:vectors` compares money `formatted` and phone display strings only when the recorded data versions match, and warns otherwise; `XK_STRICT_DATA=1` makes a mismatch fail. CI pins Node.js 22.23.5 (ICU 78.3, CLDR 48.0) and sets it. (Q10, S8)
- The 409 conflict body never carries current values. (Q22)
- `docs/canonical-json.md` covers `i18n/` and has notes for PHP and Rust; `docs/fixtures.md` documents the new conventions; `docs/columns.md` documents the masked-cell allowlist.

### Fixed

- `search/valid/full.json` normalized a field it did not declare.

### Known gaps

- Q15, Q16, Q18, Q20 and Q21 stay open (`docs/decisions.md`).
- The reorder request shape is new and awaits owner review; `reorder-policy` checks statuses and final positions, not the table schema each actor receives.

## [0.1.0-alpha.1] - 2026-12-04

Breaking: none. Every change is additive against 0.1.0-alpha.0: new schemas, new fixtures, new checks. The envelope schema only changes its versioned `$id`.

### Added

- Schemas for contract v1-alpha (§2–§8 of `docs/02-schema-contract.md`): shared definitions (`common`), shared props, table, ten column primitives with the `text` format registry and decorations, filters, a single `command` model for buttons and bulk actions (with button, run and progress calls), table data with JSON-only cells and `meta.ignored`, selection with locked state, reveal, field primitives (including `checkbox`, `radio`, `phone`, `money`), forms with and without a model, auth and profile pages, 422 validation errors, options, `SearchSpec`, money, phone, menu, layout, notifications and toasts, diff, and i18n dictionaries.
- URL contract in the schemas is Spatie-style (`filter[x]=`, `sort=`, `search=`, `search[field]=`, `strict=1`); legacy `a:1;b:2` filters are rejected.
- Conformance case formats: `case`, `case-input` (draft DSL), `case-actors`, `case-request`, `case-protocol`.
- Access cases in `fixtures/access/` for admin, manager and readonly: scoping, column-hidden, masked-sort-blocked, reveal-audit, form-readonly, fill-ignores-masked, hidden-not-saved, locked-selection, action-per-row-policy.
- Search cases with `expected_ids` in `fixtures/search/`, money vectors (canonical scale, HALF_EVEN division and conversion, HALF_UP display) in `fixtures/money/`, phone parsing vectors in `fixtures/phone/`.
- Unit fixtures: at least one valid and one invalid fixture per schema, checked in CI.
- Shared dictionaries `i18n/{en,uk,ru,ka}.json` (128 keys, 110 under `ui.*`).
- Generated TypeScript types in `types/index.d.ts`.
- Checks: `check:cases`, `check:vectors` (SQLite, BigInt and libphonenumber reference oracle), `check:i18n`, `check:types`; `check:canonical` also covers `i18n/` and has a `--write` mode.
- `docs/fixtures.md` and `docs/columns.md`.
- Node.js 22.13 or later is required for the checks (`node:sqlite`).

## [0.1.0-alpha.0] - 2026-12-04

### Added

- Contract skeleton: JSON Schema 2020-12 under `schema/`, shared fixtures under `fixtures/`.
- Minimal Inertia page envelope schema (`component`, `props`, `url`, `version`) with one valid and one invalid fixture.
- Semver rules for the contract in `docs/versioning.md`.
- Canonical JSON rules and `scripts/check-canonical.mjs`.
- CI jobs for Ajv validation, canonical JSON, version records, gitleaks, and a forbidden-term scrub.
- Canonical JSON serializer keeps lexicographic key order for integer-like keys; datetime strings must be valid UTC RFC 3339 instants.
- `docs/02-schema-contract.md` §8.17 now points at `docs/versioning.md` for the 0.x breaking-change rule.
