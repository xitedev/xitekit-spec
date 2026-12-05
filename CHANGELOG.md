# Changelog

## [Unreleased]

### Added

- `docs/backlog.md`: planned work after 0.3.0-alpha.1, as self-sufficient briefs (D35+ is tracked as in flight; a detail page, richer stats and a lazy stat widget are the next contract slice).

## [0.3.0-alpha.2] - 2026-12-05

Answers to the open questions of the xitekit-rs R2c and xitekit-vue R1.4a rounds and open questions 14 and 16, written down as decisions D35–D47 in `docs/decisions.md`.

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
