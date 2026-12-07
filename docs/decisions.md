# Resolved decisions

`docs/02-schema-contract.md` is a draft written before the schemas. Where it disagrees with `schema/` and `fixtures/`, the decisions below are what the machine contract implements. The sections of `docs/02` are not rewritten to match (except §8.13, see Q11); this file is the record.

Numbers `Q1`–`Q22` are the open questions of the 0.1.0-alpha.1 pull request; `B`, `S` and `N` items come from its review. Decided for `0.2.0-alpha.0` on 2026-12-04. Q15, Q16, Q18, Q20 and Q21 stay open (Q18 since resolved by D60, Q16 by D66); they are listed at the end with the questions this release adds.

`D14` and `D15` are decided for `0.3.0-alpha.0` on 2026-12-04 (dashboard page kind, auth layout); `D16`–`D19` were added in the same release after its review (the Xitekit page, widget table ids, the auth layout rule, numbers on the wire), and `D20`–`D25` after the later review rounds (page-form errors, navigation links, the Inertia protocol of preset endpoints, the error bag shape, the `X-Xitekit` header, computed target URLs). `D26`–`D34` are decided for `0.3.0-alpha.1` on 2026-12-05; they answer the questions of the xitekit-rs R2b round (a backend built against a downstream app) and question 1 of the xitekit-vue R1.3b table round, and confirm the reorder request shape. They continue the numbering of the owner decisions `D3` and `D13` cited in `docs/02-schema-contract.md`. `D35`–`D53` are decided for `0.3.0-alpha.2` on 2026-12-05; they answer the owner's questions U1–U5, the questions of the xitekit-rs R2c round (RS1–RS12) and of the xitekit-vue R1.4a round (VUE1–VUE17), open questions 14 and 16 of 0.3.0-alpha.1, six questions raised during the release (INT-a–INT-f; D42 was amended for INT-a, D48 and D49 are new), and the questions of the xitekit-vue R3.0 and xitekit-rs R3.0 rounds that repinned the renderer and the backend onto 0.3.0-alpha.1 (VR1–VR10, RR1–RR13; D50–D53).

## Wire shapes

### Q1. Auth and profile pages are `kind: "form"` with a `preset`

§8.6 says auth pages are ordinary forms and `auth.*` are presets; §8.6's own list of `kind: "auth.login|…"` values is read as the list of presets. The wire is `kind: "form"` plus an optional `preset` (`auth.login`, `auth.register`, `auth.forgot`, `auth.reset`, `auth.verify`, `auth.twofactor`, `profile.edit`, `profile.password`). There is no `auth.*` or `profile.*` kind.

A form with a `preset` must be `mode: "page"`, without `model`, posting to `/_xk/auth/*` or `/_xk/profile/*`, and every `password` or `email` text input declares `autocomplete` (`form.schema.json#/$defs/presetRules`). `auth.schema.json` is the form schema with `preset` required. Breaking against alpha.1.

### Q2. Columns are primitives on the wire

Only the ten primitives of §2.2 travel. The preset names of §2 and §2.1 (`id`, `belongs_to`, `has_many`, `datetime`, …) are server-side DSL; `docs/columns.md` maps each preset to its primitive. Confirmed as implemented.

### Q3. A masked cell is `{v: mask, masked: true}`

Not the bare string of the §6a.3 example, so every cell has the same shape. Confirmed, together with B1: a masked cell carries only `v`, `masked`, `class`, `color` and `icon`; every other cell key (`formatted`, `text`, `format`, `href`, `tooltip`, `popover`, `copy`, `filter`, `highlight`, `items`, `more`, `media`, `props`, `id`) is rejected. A masked column must not declare the `copy`, `link` or `quick_filter` decorations.

### Q4. `meta.search` is `{term, fields, strict}`

Not the string of §2.1. All three keys are always present, so the state is lossless (`search[key]=` and `strict=1` included) and byte-stable. Confirmed.

### Q5. Only UTC `Z` instants on the wire

The `+02:00` offsets in the `docs/02` examples are illustrations. Instants are RFC 3339 UTC with second precision and uppercase `T`/`Z` (`docs/canonical-json.md`). Local time is shown through server `text`/`formatted` or formatted by the client. Confirmed. A related question about the optimistic-lock token is new open question 2 below.

### Q6. Options requests use `search`, `limit` and `cursor`

`GET {endpoint}/options/{name}?search=&limit=&cursor=` as in §8.14 (decision D13, the same `search` parameter as the table). The `q=` and `page=` spelling of §3 and §5 is removed from `options.schema.json#/$defs/request`; invalid fixtures pin the removal. Breaking against alpha.1. The command palette (`GET /_xk/palette?q=`) and notifications (`?page=`) are separate endpoints and are not affected.

### Q7. 422 is `{message?, errors: {"a.b": [string]}}`

Keys are dotted paths, never brackets; each value is a non-empty list of messages. Confirmed, with the path rules completed:

| Error on | Key |
| --- | --- |
| a field | `name` |
| one locale of a translatable value | `name.uk` |
| an element of a list | `items.0.name` (0-based index, then the element key) |
| a table filter | `filter.status` |
| one bound of a range filter | `filter.createdAt.from`, `filter.createdAt.to` |
| a range filter as a whole (`from` after `to`) | `filter.createdAt` |

Fixtures: `validation-error/valid/{list-item,range-filter}.json`, `validation-error/invalid/bracket-*.json`, and the `access/filter-invalid-422` case.

### Q8. camelCase for every wire key

One casing rule for the whole contract: `created_at` → `createdAt` in notifications (`pollMs` was already camelCase). Breaking against alpha.1. `check:schema` now fails on any schema property name that is not camelCase.

Where the rule stops:

- **Covered:** every object key that a schema in `schema/` defines and that travels over HTTP or Inertia props, plus the keys of the conformance formats that describe wire data (`case-input`, `case-protocol`, `case-request`, `case-actors`).
- **`$v`** is the contract generation marker and keeps its spelling.
- **Harness keys** `expected_ids` and `expected_ignored` in search case manifests are test-harness format, never sent by a server; renaming them would only churn every runner. They are the only listed exceptions in the lint.
- **Application names are data, not contract keys.** Column, field, filter and relation names, keys of `values`, `old`, `properties`, actor `attributes`, database columns in `seed.sql` and in the DSL (`foreignKey: "brand_id"`), and i18n message keys (`ui.table.select_all`) are chosen by the application; the contract does not constrain their case. Fixtures keep a few snake_case examples (`internal_code`, `team_id`, `password_confirmation`) on purpose.
- **Enum values are values, not keys.** `drag_handle`, `quick_filter`, `not_allowed`, `full_text`, `alnum_upper`, `belongs_to` keep the spelling of `docs/02`.

Invalid fixtures: `notifications/invalid/snake-created-at.json`, `notifications/defs/settings/invalid/snake-poll-ms.json`, `table-data/invalid/snake-per-page.json`.

### Q11. Phone `country` is the region of the number

`{number, country}`: `number` is E.164; `country` is the region the number itself belongs to, derived from the number with libphonenumber metadata. `+1 202 555 0143` typed into a form whose default region is UA is `US`. The default region for national input is a field option, `field.schema.json#/$defs/phone` `country`; it is not copied into the value. §8.13 is corrected accordingly. Breaking against alpha.1 (semantics, plus the validation below).

Non-geographic numbers (calling codes +800, +808, +870, +878, +881, +882, +883, +888, +979) have no region. They are rejected: `phone.schema.json` refuses them, and parsing returns `non_geographic` (`fixtures/phone/parse`, `fixtures/phone/invalid/non-geographic-*.json`). Whether a later version should accept them is new open question 1.

### Q13. `meta.ignored`

`{param, value?, reason}` with `reason` one of `unknown`, `masked`, `not_allowed`, `disabled`, in query-string order; `value` is echoed only for unbracketed parameters (`sort`, `strict`, `search`, the legacy `filter` string; `page` and `perPage` are unbracketed too, and are echoed where D14 and D42 report them). A hidden column is reported as `unknown`, exactly like a column that does not exist, so the response is not an oracle for hidden columns (§6a.2). `masked` reveals nothing new, because a masked column is in the schema. Confirmed.

### Q17. Selection scope is table id + actor

§8.3.1 wins over the "id + base URL" of §3: the Referer and the base URL are client-controlled. Locked state (selection, running action and its parameters) is keyed by table id and actor. Consequence: one table shown on two pages with different base filters shares one selection per actor. If that becomes a problem, the fix is a server-side `context` in the key, never the URL. Confirmed.

### Q19. Column decorations

`copy`, `tooltip`, `popover`, `link`, `icon`, `quick_filter`, `prefix`, `suffix` as designed in `column.schema.json`; per-row content travels in the cell. On a masked column `copy`, `link` and `quick_filter` are forbidden (B1). Confirmed.

### Q22. 409 carries `updatedAt`, not values

`{conflict: true, updatedAt}`, where `updatedAt` is the current lock token of the record. Current `values` are **not** added to a 409: they would have to pass exactly the same visibility and masking as the form (§6a.6), or a 409 would become a way around them. Any future proposal to send values in a 409 must come with that rule and fixtures. Confirmed. (Amended by D67: with `version`, the 409 is `{conflict, updatedAt?, version?}` and `version` is the lock.)

### Reveal value, notifications, SearchSpec, dictionaries (★ in the review)

- §6a.5 and §8.16 show `{value}` as a string. The reveal body is `{value}` where `value` has the wire shape of the column type: `{number, country}` for a phone, `{amount, currency}` for money, a string or number otherwise.
- §8.9 `poll_ms` is `pollMs` (Q8).
- §8.14 `SearchSpec` has two keys the draft lacks: `allowlist` (without it there is no `search[key]=` at all) and `driver` (`"sql"`, reserved for external engines).
- §8.10 says about 80 `ui.*` keys; the dictionaries had 110 then (120 since 0.3.0-alpha.2, D44). The dictionaries in `i18n/` are the source.
- §7 `expected.protocol.http` is a JSON file per actor, `expected.<actor>.protocol.json` (`docs/fixtures.md`).

## Search (§8.14)

### Q9. Case folding is Unicode default case mapping

Case-insensitive matching folds every letter with the Unicode default case mapping, independent of locale (no Turkish dotless i rules, no locale tailoring). Both sides are lowered: `LOWER(column)` and the lowered term. What each backend needs:

- **SQLite:** `lower()` folds ASCII only. Register a function that applies Unicode lowercase and use it on both sides: PDO `sqliteCreateFunction`, rusqlite `create_scalar_function` (the oracle uses `xk_lower`). The ICU extension also works if it is loaded everywhere.
- **PostgreSQL:** `lower()` follows the collation's ctype. Under the `C` collation it leaves Cyrillic unchanged. Use a database or column with an ICU or `C.UTF-8` (builtin `pg_c_utf8`) collation, or write `lower(col COLLATE "und-x-icu")` explicitly.
- **MySQL / MariaDB:** `LIKE` compares with the column collation. The `_ai_ci` collations (MySQL 8's default `utf8mb4_0900_ai_ci`) are also accent-insensitive, so `é` matches `e` and the `cyrillic` and diacritic fixtures diverge. Use an explicit accent-sensitive collation (`utf8mb4_0900_as_ci` or `utf8mb4_bin` with `LOWER()` on both sides).

### Q14 with S5, S6, S7

Confirmed with these rules, each pinned by a search case:

- `exact` mode compares the whole term, untokenized, with `=` on every field and relation field.
- Hybrid escapes `%`, `_` and `\` in the term; strict keeps the caller's wildcards.
- **S7.** Every LIKE in every mode is `LIKE ? ESCAPE '\'`, on every database. SQLite has no default escape character and MySQL/PostgreSQL use `\`, so without the clause `spare\_part` matches on one and not the other (`search/strict-escape`).
- **S5.** Strict searches root `fields` only. `search[relation.field]=` in strict mode is ignored and reported with reason `disabled` (it is in the allowlist, so not `unknown`); a root key is a LIKE pattern on that key (`search/strict-relation-key`).
- **S6.** `search[key]=` runs the global pipeline on one key: LIKE when the key is a field or relation field, `=` when it is in `exact` (`search/field-exact-no-partial`, `search/field-exact-equal`). `allowlist`, `normalize` and `strategy` keys must be declared in `fields`, `exact` or a relation's `fields`; `check:schema` rejects a SearchSpec that breaks this wherever it appears (`search/invalid/*-undeclared.json`).
- Relation keys are one level deep (`brand.name`).

### Search details from the review nits

- **N1.** `keyExact` reads a digits-only fragment as an unsigned decimal integer without loss: leading zeros are ignored (`007` is key 7), and a value above 2^63−1 matches no key instead of failing. Never through a float.
- **N2.** With `enabled: false`, `search=`, `search[key]=` and `strict=` are all ignored with reason `disabled`.
- **N3.** Terms are trimmed of Unicode White_Space and split on runs of it (U+00A0 separates, U+FEFF does not); `minLength` counts code points.
- A column the actor cannot see drops out of `fields`, `exact` and `allowlist`; `search[hidden]=` is `unknown`.

## Money (§8.13)

### Q10. `v` always, `formatted` only on the same CLDR

Runners compare values (`v`, amounts, ids, E.164 numbers, errors) byte for byte, always. They compare `formatted` byte for byte only when their CLDR (and ICU) version equals the one recorded in the case manifest (`data.cldr`, `data.icu`); otherwise they skip `formatted` and print a warning with both versions. `check:vectors` does the same, and fails instead when `XK_STRICT_DATA=1`, which CI sets while pinning Node.js 22.23.5 (ICU 78.3, CLDR 48.0). Phone display strings follow the same rule with `data.libphonenumber`.

PHP `NumberFormatter` rounds HALF_EVEN by default. Display rounding is HALF_UP: set `NumberFormatter::ROUNDING_MODE` to `NumberFormatter::ROUND_HALFUP`.

### S4. Canonical scale is the ISO 4217 minor unit

The canonical scale of an amount is the ISO 4217 minor unit (List One, edition recorded in `data.iso4217`), as in `brick/money`, not the CLDR currency digits. They differ for AFN, ALL, COP, HUF, IDR, IQD, IRR, KPW, LAK, LBP, MGA, MMK, PKR, SOS, SYP and YER: `12.5 HUF` is `12.50`, `1.5 IQD` is `1.500`. CLDR digits only set the default display scale. Codes whose minor unit is "N.A." (XAU, XDR, XTS, XXX, …) are not money (`invalid_currency`).

## Access and protocol

### S3. Steps without a body

A protocol step without `body` and `bodyFile` expects no body: empty for 204, 302 and 303; for 400, 403 and 404 either empty or exactly `{message}` (`common.schema.json#/$defs/errorBody`), whose text is not compared. A 429 (D26) always has that body: a 429 step without `body` expects exactly `{message}`. A 409 from a form save has its own body (`form.schema.json#/$defs/conflictResponse`) and is written out in full. Runners apply the case `leaks` to the actual responses of every step, error bodies included.

### S9. Invalid filters, the legacy filter string, reorder

- Invalid filter values are 422 with the Q7 keys, for plain-JSON clients (D48; an Inertia visit or a document request gets the page with the errors in `props.errors`) (`access/filter-invalid-422`).
- The legacy `filter=a:1;b:2` string is **ignored, not 422**: it is an unknown parameter like any other (§8.1), reported as `{param: "filter", value: "a:1;b:2", reason: "unknown"}`, and the page is the unfiltered list inside the scope. A 422 would turn every old bookmark into an error page; a converter for old bookmarks stays outside the core.
- Reorder, moveUp and moveDown are `POST {endpoint}/reorder` (`table.schema.json#/$defs/reorderRequest`), checked on every call in the order of D52: `X-Xitekit: 1` missing (400, D24), a body that breaks `reorderRequest` or names one key twice (400 with `{message}`), a table without `sortableRows` (404), every key through the actor scope (404, nothing changes), then the reorder ability (403); success is 204 (`access/reorder-policy`, `access/reorder-invalid`). The request shape was new in 0.2.0-alpha.0 and is confirmed by D34 (open question 3, resolved).

### N8. Mask kinds

Only the `phone` mask is defined (`•••• •• ` plus the last `keep` digits, constant prefix). `email`, `partial` and `full` were described in alpha.1 without vectors and are removed until they come with vectors (new open question 4). Breaking against alpha.1.

### Same-origin action URLs (0.3.0-alpha.0)

*Since 0.6.0 breadcrumbs, back links, the brand `href`, stat card `href` and menu items without `external: true` are `localHref` too (D68 (2)); the list of display links below describes 0.3.0.*

Every URL the client calls or navigates to as the result of an action is same-origin and app-relative. Two shared definitions cover all of them:

| Definition | For | Accepts |
| --- | --- | --- |
| `common.schema.json#/$defs/endpoint` | protocol calls: form and table `endpoint` (submit, modal load `GET {endpoint}?key=`, resolve, validate, options, upload, selection, actions, reveal, reorder), case DSL endpoints, lazy widget `url` (plus the `/_xk/` prefix), preset endpoints (plus `^/_xk/(auth\|profile)…`) | `/`-separated segments of `A-Z a-z 0-9 . _ ~ -`; no query or fragment |
| `common.schema.json#/$defs/localHref` | navigation as an action: `page.redirectAfterSave`, the save, auth and row-command `redirect`, command `href`, row `links`, `clientAction.url` (topbar, palette), the Xitekit page `url`, notification `url` (D21), the case-protocol `location` | `/` plus `pchar` segments, optional query and fragment |
| `common.schema.json#/$defs/navHref` | auth `links` (D21): navigation only, never a submit target | a `localHref`, or `https://host[:port]` plus path, query, fragment; no userinfo |

Neither accepts a scheme (`https:`, `javascript:`, `data:`, `mailto:`), an absolute or protocol-relative URL (`//host`, `/\host`, `\\host`), a backslash, whitespace or a control character anywhere, an empty, `.` or `..` segment, or a percent-escape that decodes to `.`, `/` or `\` in the path (after one percent-decoding; `%252f` stays valid, so consumers decode once). Path parameters the client appends (`{key}`, `{runId}`, `{name}`) are one `encodeURIComponent` segment each, and every target the client computes from an endpoint follows D25 (computed target URLs: exactly `endpoint + "/" + suffix`, one inserted `/`, the result a `localHref`); a string key is never `.` or `..` and never contains `/` or `\`, because `localHref` cannot carry `%2F` or `%5C` and a path-like key could never appear in a row link or page URL (Breaking; fix round 3). A `submit` object carries no URL: the submit target is the form `endpoint`.

Display links that may legitimately leave the app keep `#/$defs/href` (http(s), `mailto:`, `tel:`): menu items, breadcrumbs and `back`, cells and cell items, stat cards, media and avatars, brand. Auth `links` are `navHref` and notification `url` is `localHref` (D21). Fixtures: `common/defs/{localHref,endpoint,key}/`, and per field six single-change negatives (`//evil.example/x`, `/\evil.example`, `https://evil.example/x`, `javascript:alert(1)`, a tab and a newline in the path), e.g. `form/invalid/endpoint-*.json`, `form/invalid/redirect-after-save-*.json`, `command/invalid/href-*.json`, `page/invalid/url-*.json`.

## Pages and layouts (0.3.0-alpha.0)

### D14. Dashboard page kind

`kind: "dashboard"` is a page payload like `table` and `form`: `{$v, kind, id, title?, description?, grid?: {cols}, widgets}` (`schema/dashboard.schema.json`, `docs/dashboard.md`). Two widget types, discriminated by `type`; an unknown type is invalid.

- **`stat`**: `value` is an integer, a non-integral decimal string or money `{amount, currency}`, each figure in exactly one encoding (D19). The client formats it with the display locale; there is no `formatted`, so fixtures pin values only. `delta` is `{value, direction, tone?, unit?}` (`label?` since D64): `value` is the non-negative magnitude under the same rule (a money amount string for a money stat without `unit`), `direction` is `up | down | flat` and carries the sign (`up` and `down` need a non-zero magnitude), `tone` (`success | danger | warning | neutral | info`, default `neutral`) says good or bad independently of the direction, and `unit: "percent"` marks a percentage (otherwise the unit of the stat value). The contract had no tone enum (`color` is an open token), so `$defs/tone` is new. Notifications keep their own `type` vocabulary (`success | error | warning | info`); a renderer maps tone `danger` and notification `error` to the same palette entry, and `neutral` has no notification counterpart.
- **`table`**: exactly one of `table` + `data` (embedded schema and first page) or `url` (lazy, a segment-checked path under `/_xk/`, loaded with a plain JSON `GET` and the `X-Xitekit: 1` header, answering the bare `{table, data}`, 400 without the header, or 403/404 with the S3 bodies; transport in `docs/dashboard.md`). `data` is required with `table` because a table schema alone has no rows; the brief listed only `table`. Every table rule applies unchanged, including selection scope by `table.id` + actor; widget tables have ids of their own (D17). Embedded table ids and widget ids are unique per page (`check:schema`); across lazy tables it is a backend requirement. Interactive controls are opt-in through `features` (`pagination`, `sort`, `filters`, `search`, `selection`, all `false` by default); a flag that is off means no control on the client, and the matching query parameters on the lazy URL are ignored with reason `disabled`. Embedded widgets may only enable `selection`.
- **Grid**: `span` is measured in `grid.cols` columns, 12 without `grid`, and may not exceed it (`check:schema`). Without `span`: the default of D62.
- **Access**: no access key on widgets. A widget the actor may not see is absent, as for columns, fields and menu entries (§6a.2, §8.4); the server enforces it. No second vocabulary (`ability`, `can`, `visible`) is introduced.
- **Masking**: stats are hidden, never masked. A stat whose figure the actor would only see masked is absent; `masked` and mask strings are invalid on a stat.
- **Texts**: `title` and `label` are server-localized plain text, the convention of every other title in the contract. The common schema has no "text or i18n key" definition, and adding one only for dashboards would give the renderer two rules for the same kind of key. Without `title` the client shows `ui.dashboard.title`.
- **`widgets` may be empty** (`minItems` 0): an actor who may see no widget gets an empty dashboard and the renderer's empty state (`ui.state.empty`), not a 403.

### D15. `auth` layout, and dictionary labels for preset forms

`layout.kind` is `app | guest | auth`. The open question from the Vue renderer ("which layout does an auth page use?") is answered:

1. `auth.*` presets render in `auth`; the server must send it (D18, which replaces the "explicit `kind` wins" wording of the first draft of this decision).
2. When no `shared.xk.layout` arrives, a client renders a form whose `preset` starts with `auth.` in `auth` (renderer robustness only; such server output is invalid, D18). Other pages without a layout: `guest` (D65).
3. Servers send `app` for `profile.*` presets; `guest` stays for public pages that are not auth pages.
4. The auth layout has no app navigation: `topbar`, `showNotifications` and `collapsibleSidebar` are invalid with `kind: "auth"`.

`auth.*` preset forms may carry `links: {forgot?, register?}` (`navHref`, D21). A link that is absent is not rendered, which is how a backend switches off registration or password reset; the labels stay `auth.login.forgot_link` and `auth.login.register_link`.

A preset form without `title` or `submit.label` takes them from fixed dictionary keys (`auth.<preset>.title` / `auth.<preset>.submit`, `profile.edit` → `auth.profile.title` / `auth.profile.save`, `profile.password` → `auth.profile.password` / `auth.profile.update_password`; table in `docs/dashboard.md`). Wire texts stay plain text: a preset form that wants the dictionary label omits `submit.label`; it never sends a key string in a text field. Missing keys were added in all four locales; their uk, ru and ka wording is part of Q21. A new-password input without `label` uses `ui.password.new`; field label fallbacks and the `POST` method of every preset (including `profile.edit`) are tabled in `docs/dashboard.md`.

### D16. One Inertia component, `Xitekit`, with the payload in `schema`

Every xitekit page, whatever its kind (form, table, dashboard, and the auth and profile presets), is the Inertia component `Xitekit`. Its props are `schema` (the page payload, told apart by `kind`), `xk` (shared props, `shared-props.schema.json`, as before), `errors` (the Inertia error bag) and, on table pages only, `data` (the first page of rows; partial reloads use `only: ["data"]` instead of the `table.rows` / `table.meta` of §3). Nothing else is a xitekit prop. `schema/page.schema.json` is this contract: `component` is the constant `Xitekit`, `props` is closed, and `props.schema` is one of form, table and dashboard. The generic `envelope.schema.json` and its fixtures are unchanged; they keep describing any Inertia page. This matches what the Vue renderer already does. Answers review question 1.

### D17. Widget tables have ids of their own

A dashboard table widget's `table.id` is distinct from the id of every full-page table, and unique within the dashboard. Selection state is keyed by table id and actor (Q17), so a shared id would share one selection between the widget and the full page. `check:schema` enforces uniqueness among embedded tables in one dashboard; the case DSL gives a lazy widget its own `tableId` and `endpoint`, and `check:cases` fails when `tableId` equals the full-page table id. Across pages it is a backend requirement, not expressible in a schema. Answers review question 2.

### D18. `auth.*` presets always render in the `auth` layout

The server must send `shared.xk.layout.kind: "auth"` for a page whose form has an `auth.*` preset, overriding any layout its global middleware shares. The client renders in the layout it is told; an `auth.*` page with another `layout.kind`, or without `xk.layout`, is a server contract violation, and `page.schema.json` rejects both (`page/invalid/auth-login-{app-layout,guest-layout,without-layout}.json`). As renderer robustness only, a client that receives an `auth.*` page without a layout still renders it in `auth`; a page without an `auth.*` preset and without a layout renders in `guest` (D65). This replaces "an explicit `kind` wins" from the first draft of D15 and `docs/dashboard.md`. Answers review question 3.

### D19. Numbers on the wire

*Extended by D68 (1) to every JSON number of the wire schemas.*

A JSON number on the wire is an integer within the IEEE 754 safe range, |n| <= 2^53−1 (`common.schema.json#/$defs/safeInteger`). A value with a fractional part is a decimal string; money stays `{amount: decimal string, currency}` at the canonical currency scale (ISO 4217 minor unit, S4). For decimal strings that are not money, the canonical form is `common.schema.json#/$defs/decimal`: at least one fractional digit, the last one non-zero, no exponent, grouping, leading `+` or leading zeros. An integer is never written as a decimal string, so `"128"` and `"128.0"` are invalid and `"3.75"` is valid: every figure has exactly one encoding, which keeps the backends byte-identical without either side tracking a display scale. Display precision is the client's formatting choice.

Applied in this release to dashboard `stat.value` and `delta.value` (a money stat's delta without `unit` is a money amount string). Older number-typed keys are not changed here; they are listed in open question 10. Answers review question 4.

### D20. Validation errors on page forms: 303 back, errors in the next visit, no password echo

Owner decision (given as "D19"; recorded as D20 because D19 is the number rule).

Which answer a failed submit gets depends on how the form was submitted, not on the preset:

| Submitted by | Failed submit answers | Errors arrive in |
| --- | --- | --- |
| an Inertia visit of a page-mode form (`mode: "page"`, every `auth.*` and `profile.*` preset, any page form without a preset) | `303 See Other`, `Location` = the URL of the page that showed the form (its Inertia `url`, a `localHref`) | `props.errors` of the page visit that follows the redirect (`page.schema.json`) |
| a modal or drawer form, live validation (`/validate`), a table filter (for plain-JSON clients, D48), or any plain-JSON client (`X-Xitekit: 1` without `X-Inertia`; the client classes of D48) | `422` with `validation-error.schema.json` (Q7), unchanged | the 422 body |

- **303 for every method.** `POST`, `PUT` and `DELETE` alike answer 303, so the browser follows with a `GET`. A 302 is not conformant; Laravel's default for a failed `POST` is 302 (Inertia's middleware upgrades only `PUT`, `PATCH` and `DELETE`), so a Laravel adapter sets 303 itself.
- **Same path.** `Location` is the page URL the server served the form at, never the endpoint (`/_xk/auth/login` → `/login`) and never an unchecked `Referer`. It follows the same-origin rule below.
- **The error bag** has the dotted keys of Q7 (`password`, `items.0.name`, `name.uk`) and one message string per key (D23). Errors are shown once: a later visit without a new failed submit has `errors: {}`.
- **Passwords are never echoed.** For every password input (`type: "text"` with `inputType: "password"`, and the `<name>_confirmation` input of a field with `confirmation: true`, e.g. `password`, `password_confirmation`, `current_password`), the submitted value appears nowhere in the follow-up page: not in `props.errors` (a message never quotes the input), not in the form's `values` (the value is absent, `""` or null), not in shared props (flash, toasts) and not in any other prop. The server omits it; it is not up to the client to drop it.
- **Other old input.** Non-password values may come back only where the contract already carries form values: the form's `values`. There is no `old` or `values` prop; `page.schema.json` keeps `props` closed (`page/invalid/{old-input,values}-prop.json`).
- **Machine form.** `check:schema` rejects a pre-filled password input on every form a client can receive: unit fixtures, auth presets, Xitekit pages, resolve patches (when the password field is in the patch: a patch is checked against the fields it carries) and the bodies of case steps (`auth/invalid/login-password-value.json`, `profile-password-*-value.json`, `page/invalid/auth-login-errors-password-echo.json`); a password field with `default` or `value` was already invalid and is pinned (`field/invalid/password-with-{default,value}.json`). The access case `access/page-form-errors` (required) runs two failed `profile.password` submits as Inertia visits: each answers 303 to `/profile/password`, the next visit carries the error, and no submitted password (nor its confirmation) comes back; a third submit by a JSON client gets 422 with a `validation-error` body. `check:cases` enforces, for page forms in the DSL (`form.url`): an Inertia submit is never answered 302 or 422; a 303 to `form.url` (compared with its query) is a failed submit and the next step is the Inertia visit of that `Location` with non-empty `props.errors`; a 303 elsewhere is a successful save, but never to the endpoint; a JSON client (no `X-Inertia`) gets 422 with `validation-error.schema.json` and never a 302 or 303. For every form case, no submitted password value occurs in anything the actor receives, `Location` headers included.

### D21. Auth links may leave the app; notification links may not

*Since 0.6.0 breadcrumbs, back links, the brand href, stat card hrefs and non-external menu items are `localHref` too (D68 (2)).*

Owner decision. Auth `links` (`forgot`, `register`) are `common.schema.json#/$defs/navHref`: a same-origin `localHref`, or an absolute `https://` URL so that sign-up or password reset can live at an external identity provider. The absolute form has a host of letters, digits, `-` and `.`, an optional port and an optional path, query and fragment. It rejects `http:`, every other scheme (`javascript:`, `data:`, `mailto:`), `//host`, userinfo (`https://user@host`, which also stops `https://app.example@evil.example`), backslashes, whitespace and control characters, like `localHref`. A `navHref` is rendered as a link only; it is never a submit, load or redirect target. `href` was not reused: it also allows `http:`, `mailto:`, `tel:` and bare `?query` references.

Notification `url` is `localHref`: a notification leads into the app, and a server that wants an external target puts an app page in front of it. Breaking for absolute notification URLs (no fixture used one). Fixtures: `common/defs/navHref/{valid,invalid}`, `auth/valid/login-external-register.json`, `auth/invalid/links-{http,userinfo}-register.json`, `notifications/invalid/url-*.json`. Closes open question 13 for these two fields; the other display links keep `href`.

### D22. Preset endpoints speak Inertia first

Owner decision. Inertia visits are the primary protocol of the `auth.*` and `profile.*` preset endpoints (`/_xk/auth/*`, `/_xk/profile*`): the page posts with `X-Inertia: true` and gets the D20 answers (303 to the form page on failure, a redirect on success). A JSON client of the same endpoints is supported: it sends `X-Xitekit: 1` (D24), gets 422 with `validation-error.schema.json` on failure (as D20) and the JSON body of `auth.schema.json#/$defs/response` on success, never a redirect. `access/page-form-errors` runs both. Answers the fix-round-2 question whether a JSON client of `/_xk/auth/*` is supported. A rate-limited submit follows the same split (D26): 303 to an Inertia visit, 429 to a JSON client.

### D23. The page error bag has one string per key

Owner decision. `props.errors` of a Xitekit page (`page.schema.json#/$defs/errors`) maps each dotted key to ONE non-empty message string, the Inertia convention (Laravel's adapter sends the first message by default). When a key has several messages, the server joins them with a single space (`" "`) before sending; the client never joins or splits messages. The 422 body (`validation-error.schema.json`, the `ErrorBag` of Q7) keeps a list of messages per key:

| Where | Shape |
| --- | --- |
| `props.errors` of a page visit (Inertia, D20) | `{"password": "New password is required."}` |
| 422 body to a JSON client (Q7) | `{"errors": {"password": ["New password is required."]}}` |

The two shapes differ on purpose: each follows the convention of its transport. `props.errors` is new in 0.3.0-alpha.0, where it first accepted both shapes, so this is a change inside the release (**Changed**), not a break against 0.2.0-alpha.0. Fixtures: `page/valid/auth-login-errors.json`, `page/invalid/errors-{list-value,empty-message}.json`; `access/page-form-errors` carries both shapes. Closes open question 11.

### D24. `X-Xitekit: 1` on every plain-JSON call under `/_xk/`

Owner decision. Every plain-JSON request the client makes under `/_xk/` carries `X-Xitekit: 1`: table data, options, selection, actions (button, bulk, runs), reorder, reveal, form load, resolve, validate and the JSON save, lazy widgets, the command palette, the notifications poll, uploads. The server answers **400** (empty body or `{message}`) to a request under `/_xk/` without it, before routing and before any access check, so one middleware on the prefix does it. Unaffected: page URLs and Inertia visits (`X-Inertia: true`), including Inertia submits to the preset endpoints; a JSON client of a preset endpoint sends the header (D22). The header guards against cross-site and navigation requests on top of the session's CSRF token; it is not an authorization.

In conformance cases a runner sends `Accept: application/json` and `X-Xitekit: 1` on every step under `/_xk/` that has no `headers`. A step with `headers` sends exactly those, and a step under `/_xk/` that sets headers without `X-Xitekit: 1` and without `X-Inertia` must expect 400 (`check:cases`; header names compare case-insensitively). This widens the widget-only scope of the lazy transport (D14) and answers fix-round-1 question 4 and re-review should 5. Steps on page URLs without `headers` are never sent bare either: D48 sends a `GET` of the case's `table.url` as a plain-JSON call and one of any other page URL as an Inertia visit.

### D25. Computed target URLs

Owner decision (review v4, should 1). Every URL the client computes from an `endpoint` is built by plain concatenation and is checked as a whole:

- The update target of a form with a `model` is exactly `endpoint + "/" + encodeURIComponent(String(model.key))`.
- Every other `{endpoint}/{suffix}` target is exactly `endpoint + "/" + suffix`. A fixed suffix is appended as is: `resolve`, `validate`, `selection`, `reveal`, `reorder`. A path parameter is one segment `encodeURIComponent(String(param))` after its fixed prefix: `buttons/{key}` and `actions/{key}` (command `key`), `actions/runs/{runId}`, `options/{name}` (field `source.options`, filter `options`), `upload/{name}` (field `name`).
- `endpoint` never ends with `/` and is never `/` (`common.schema.json#/$defs/endpoint`). The client inserts exactly one `/` and never strips, adds or normalizes slashes.
- The computed URL MUST match `common.schema.json#/$defs/localHref`. With `endpoint` `/` the update target would be `//12`, a protocol-relative URL that `fetch` sends to another host.

The parameters are already restricted (`key` is never `.` or `..` and never contains `/` or `\`; command keys, `runId` and names have patterns), so with a valid `endpoint` every computed target is a `localHref` except for length: an endpoint near its 2048-character limit can push the target past the 2048 characters of `localHref`. `check:schema` therefore computes the update target of every form with a `model` (form fixtures, Xitekit pages of kind form, expected case files and case step bodies) and requires it to match `localHref` (`scripts/lib.mjs` `modelTargetProblems`), so the rule does not rest on the `endpoint` pattern alone. Fixtures: `common/defs/endpoint/invalid/root.json`, `form/invalid/model-endpoint-{root,trailing-slash}.json`, `form/invalid/model-target-too-long.json`, `page/invalid/form-model-target-too-long.json`. `check:gates` loosens the `endpoint` pattern to accept `/` and shows that the semantic check still rejects `//12`, and drops the semantic check to show that the length fixtures fail without it. The modal load `GET {endpoint}?key=` carries the key in the query and is not a computed path.

## Backend and renderer answers (0.3.0-alpha.1)

The questions of the xitekit-rs R2b round are numbered R2b-1 to R2b-6 below; R1.3b-1 is question 1 of the xitekit-vue R1.3b table round. None of them found a divergence: each named a place where the spec was silent and said what the implementation chose.

### D26. Rate-limited submits: 303 with the message for Inertia, 429 for JSON clients

Owner decision. Answers R2b-1.

A page-form or preset endpoint (the submit of any `mode: "page"` form, `/_xk/auth/*`, `/_xk/profile*`) that refuses a submit because the client is over a rate limit answers per client, exactly like a failed submit (D20, D22):

| Submitted by | Over the rate limit answers | The message arrives in |
| --- | --- | --- |
| an Inertia visit (`X-Inertia: true`) | `303 See Other`, `Location` = the URL of the page that showed the form (as D20); **no** `Retry-After` header on the redirect | `props.errors` of the visit that follows the redirect, under one key (D27), one string (D23) |
| any other client (plain JSON with `X-Xitekit: 1`, D24) | `429 Too Many Requests` with `Retry-After` | the body, exactly `common.schema.json#/$defs/errorBody`: `{message}` |

- **`Retry-After`** on the 429 is in whole seconds (delta-seconds, never an HTTP date): the remaining wait rounded up, at least `1`. The 303 carries no `Retry-After`: on a redirect it asks the user agent to wait before following it, and the page with the message must come at once.
- **The 429 body** is `{message}` and nothing else: no `errors`, not a `validation-error.schema.json` body. The text is server-localized plain text and not part of the contract (it may say how long to wait). Other headers, such as a framework's `X-RateLimit-*`, are allowed and not part of the contract.
- **Passwords are never echoed** in either answer: the D20 rule applies to the 303 and the next visit (no password in `values`, in a message or in any prop), and the 429 body never quotes the input either.
- The Inertia path needs no special handling in a renderer: the next visit is a page with `props.errors`, shown like any other error (D27).
- Which endpoints are limited, how many attempts are allowed and what the limit is keyed on (for example email plus IP address) is the backend's choice; this decision fixes only the answer. Rate limits on the other plain-JSON calls under `/_xk/` (lazy widgets, options, actions, reorder and the rest) get the same 429 answer (D50).

**Why.** An Inertia page cannot show a plain 429 response (Inertia shows any non-Inertia response in a modal), and the error bag is where the form already looks for messages, so the Inertia path follows D20. A JSON client gets the standard status and the time to back off.

**Status tables and fixtures.** 429 is added to the S3 rule for steps without a body (`case-protocol.schema.json`), with one difference from 400, 403 and 404: a 429 always has its body, so a 429 step without `body` expects exactly `{message}`, whose text is not compared. It is also added to the `errorBody` description, the case-protocol status enum and §5 of `docs/02-schema-contract.md`. The case DSL cannot express the scenario yet: a protocol step compares no response header except `Location`, so `Retry-After` cannot be pinned, and `input.json` cannot declare a rate limit (new open question 14, resolved by D47). `check:cases` enforces what the formats can carry: an Inertia submit of a page form is never answered 429, and a 429 step names no body schema other than `common.schema.json#/$defs/errorBody`, carries no body file, and an inline body is exactly `{message}`. Fixtures: `page/valid/auth-login-throttled.json` (the visit after the 303: the message under `email` and the password empty; it illustrates the recommended answer, the email kept in `values`, which is a SHOULD, not a rule: D50 (5)) and `common/defs/errorBody/valid/too-many-attempts.json` (the 429 body).

### D27. The key that carries the throttle message, and errors without a field

Owner decision. Answers R2b-2.

- On `auth.*` presets the D26 message is under the key `email`, the login field of the `auth.*` presets and the key under which a failed login is reported (`page/valid/auth-login-errors.json`). A preset form without an `email` field (`auth.verify`, `auth.twofactor`) gets the same key, and the rule below shows it.
- On other forms the server chooses the key. It is a dotted field path under the key pattern of `validation-error.schema.json` (the pattern of `page.schema.json#/$defs/errors`); it need not name a rendered field. On a `profile.*` preset it SHOULD be the field of the preset the user was submitting, `current_password` for `profile.password`; a backend library MAY accept only a subset of the pattern for a non-preset form's key, as long as it accepts the keys named here (D50 (3), (4)).
- No form-level key is added: there is no reserved key such as `_form` or `""`, and the key pattern is unchanged (D40 later widened its first segment to allow `-`, for command keys).
- **Renderer rule.** A renderer MUST show every error whose key matches no rendered field of the form in the form-level error alert, as escaped plain text. A key matches a rendered field when it is the field's `name`, the `<name>_confirmation` input of a field with `confirmation: true`, or a path below the name (`name.uk`, `items.0.name`). Hidden inputs (`inputType: "hidden"`) and fields with `visible: false` are not rendered. This holds for `props.errors` and for a 422 body alike, so a message is never dropped and a failed submit never looks like a reset form. A key below the name of a built-in, non-translatable field (`username.0`) MAY be shown next to the field or in the form-level alert, but MUST NOT be dropped (D51 (3)). The Vue renderer already does this.

**Why.** `email` is where a backend already reports a failed login, so the throttle message lands where the user looks. A reserved form-level key would add vocabulary to both error shapes; the alert rule covers it and every other key without a field (a hidden `token`, a field the server hid). No schema change; `page/valid/auth-login-throttled.json` carries the key.

### D28. Input names are unique within a form

*Machine-checked since 0.6.0 (D68 (3)).*

Owner decision. Answers R2b-3.

The input names of one form MUST be unique. The input names are the `name` of every entry of `fields`, plus `<name>_confirmation` for every `text` field with `confirmation: true`: a field that asks for a confirmation owns that second input, and no other field may use the name. This holds for every form a client receives, including the fields a server adds to or replaces on a preset form (§8.6). A renderer that receives a form whose input names repeat fails closed: it renders no input and nothing that can submit (D51 (1)).

**Why.** Values (`values`, the submitted `{values}`), errors (`props.errors`, the 422 body) and re-sent input are all keyed by name, so two inputs with one name would share one value and one error, and the server could not tell which input a message belongs to. The password rule of D20 also finds password inputs by name.

Invalid, because `password` with `confirmation: true` already owns `password_confirmation`:

```json
"fields": [
  { "type": "text", "name": "email", "inputType": "email", "autocomplete": "username" },
  { "type": "text", "name": "password", "inputType": "password", "autocomplete": "new-password", "confirmation": true },
  { "type": "text", "name": "password_confirmation", "inputType": "password", "autocomplete": "new-password" }
]
```

Two `email` fields in one form, for example an application field `email` added to a `profile.edit` form that already has one, are invalid for the same reason.

**Not machine-checked in this release.** JSON Schema cannot compare a property across array items (`uniqueItems` compares whole items). `check:schema` could check it, but rejecting forms that passed before tightens validation, which `docs/versioning.md` treats as breaking, so the rule is a backend and renderer requirement for now (conformance note in `docs/fixtures.md`). Duplicate names never had a defined meaning, and no fixture has them. Whether `check:schema` should enforce it in the next breaking release is new open question 15.

### D29. Labels of application fields on preset forms

Owner decision. Answers R2b-4.

A renderer labels the fields of a preset form from its dictionaries (D15; the table "Field labels" in `docs/dashboard.md`: `ui.password.new`, `ui.password.current`, `ui.password.confirm`, `auth.field.<name>`). A field the server adds to a preset form (§8.6) that none of those rows labels, i.e. a field that is not one of the password inputs the `ui.password.*` rows cover and whose `name` has no `auth.field.<name>` key in the shared dictionaries (today `code`, `email`, `name`, `password`, `remember`), MUST carry `label` (server-localized plain text). A renderer that receives such a field without `label` falls back to the field name (it MAY humanize it, `first_name` → "First name") and MAY warn in development; it never fails the page. D51 (2) adds the details: a whitespace-only `label` counts as none, a server's own `auth.field.<name>` row in `xk.i18n` also labels a field, hidden, `visible: false` and gated fields need no label, the humanizing is not locale-aware, and the complete list of dictionary rows is the one table in `docs/dashboard.md`.

**Why.** The renderer has no dictionary entry for a name the application chose, and only the server knows the localized text.

Not machine-checked: the rule depends on the dictionaries, and rejecting such forms would tighten validation (see D28). Fixture: `auth/valid/profile-edit-application-field.json` (`profile.edit` with an application field `first_name` that carries its `label`).

### D30. Asset version: `X-Inertia-Version` and 409

Owner decision; it restates the Inertia protocol for xitekit pages. Answers R2b-5. Documentation only, no schema change.

- Every Inertia `GET` visit of a xitekit page, full visits and partial reloads alike, sends `X-Inertia-Version` with the asset version the client has: the `version` of the last page object it received (`page.schema.json`). A backend without a versioned build sends and expects the version `""`.
- Inertia clients send `X-Inertia-Version` only when that version is truthy, so with `version: ""` the header is absent. A backend without a versioned build MUST treat an absent `X-Inertia-Version` (and `""`) as a match (D53 (2)).
- A backend with a versioned build answers a `GET` Inertia visit whose header is absent or differs from its current asset version with `409 Conflict`, `X-Inertia-Location` set to the requested URL and no page, and the client does a full page load of that URL. Only `GET` visits are checked.
- Backends document how they compute the asset version (for example a hash of the build manifest); the contract does not fix it.
- Tests that act as Inertia clients (backend test helpers, conformance runners) MUST send `X-Inertia-Version` with the backend's current asset version on every Inertia `GET`; without it a backend with a versioned build answers 409. The expected pages of the access cases pin `version: ""`, so conformance runs use a backend without an asset version, where the header changes nothing.
- This 409 is the Inertia protocol's answer to a `GET` visit. It is not the 409 of a form save (Q22, `form.schema.json#/$defs/conflictResponse`), and it is not a case-protocol status.

**Why.** A backend's tests hit the 409 once it had a versioned build; the rule is Inertia's, but a test helper that does not know it fails on a body it cannot read. No fixture: the cases run without an asset version.

### D31. Remember-me is optional in `auth.login`

Owner decision. Answers R2b-6.

An `auth.login` form without the `remember` field and without a `remember` value is a conforming `auth.login`. `presetRules` requires no field of any preset, and §8.6 lets the server add or replace fields. When `remember` is present it stays a `type: "boolean"` field (variant `checkbox` in the fixtures) with a boolean value; JSON Schema does not tie a field type to a name, so this is a rule for servers, not a schema check.

**Why.** Remember-me is a product choice of the application; the preset names the defaults it starts from, not a required field set. Fixture: `auth/valid/login-without-remember.json` (pinned in `REQUIRED_FIXTURES`).

### D32. Boolean filter wire value

Owner decision. Answers R1.3b-1.

- A `boolean` filter without `options` is sent as `filter[x]=1` for true and `filter[x]=0` for false. The Vue renderer offers the two values with the labels `ui.common.yes` and `ui.common.no`.
- Any other value of `filter[x]` for such a filter (`true`, `false`, `yes`, `2`, a list `filter[x][]=1`, a range) is an invalid filter value: the server answers 422 with the key `filter.x` and the `table.filter.invalid` message (S9, §8.1), like any other invalid filter value (for a plain-JSON client; an Inertia visit gets the page with `props.errors`, D48). A blank value (`filter[x]=`, empty or only whitespace) is not one of them: it is no value, not a 422 (D37, D53 (3)). It is not ignored: `meta.ignored` is for parameters the table does not accept at all (Q13), and its reasons (`unknown`, `masked`, `not_allowed`, `disabled`) have no "invalid".
- A `boolean` filter with declared `options` sends the `value` of the chosen option, like a `select` filter; a value that is not one of the options is a 422 in the same way.
- **Why.** `1`/`0` is what the Vue renderer already sends, is short and is the same in every backend language; answering other values with 422 keeps one rule for invalid filter values (S9).
- The applied state that `meta.filters` reports for a boolean filter (`true` or `"1"`) was not fixed by this decision (open question 16, resolved by D38): a server MUST emit the typed `true`/`false`; a renderer SHOULD also read `"1"`/`"0"` (D53 (3)). The wire value lives in the query string, which unit fixtures cannot carry; `filter/valid/{boolean,boolean-options}.json` show the two declarations.

### D33. `errors` on partial reloads

*Since 0.6.0 a partial reload MUST carry `errors` (D68 (6)).*

Owner decision.

- A server SHOULD include `errors` (`{}` when there are none) in every Inertia response of a xitekit page, partial reloads included, whatever `only` asks for, as Laravel's adapter does with `Inertia::always`. `page/valid/partial-data-with-errors.json` is the recommended answer to `only: ["data"]`; `page/valid/partial-data.json`, without `errors`, stays valid.
- **Why.** Inertia merges the props of a partial reload into the current page, and a prop the answer leaves out keeps its old value. An old error bag would stay in the page props and in history, and the client would raise error events again for an earlier request.
- **Renderer rule.** A renderer MUST NOT treat an absent `errors` on a partial reload as "no change" for the table's own error area (the messages it shows above the rows): for that area an absent `errors` counts as `{}`, so messages from an earlier answer are cleared when new `data` arrives. After Inertia's merge a client may not be able to tell an absent `errors` from an unchanged one (the merge keeps the old object, and a bag sent again unchanged can be swapped for the old, deep-equal one), so for the table's own error area it MUST decide on the raw answer, before the merge (a visit response interceptor or an equivalent): an absent `errors` on a partial reload is `{}`, and a bag the server sends again, even unchanged, is shown as new (D53 (1)). Making `errors` required on partial reloads is open question 23.
- `errors` stays optional in `page.schema.json#/$defs/partialProps`: requiring it would reject partial reloads that validated before.

### D34. Reorder request shape confirmed

*Since 0.6.0-alpha.15 renderers send only `order` with on-screen keys, in the default order (D92, D93); servers keep accepting `up`/`down`.*

Owner decision. Closes open question 3.

`table.schema.json#/$defs/reorderRequest` stays as it is: `{op: "up" | "down", key}` (moveUp, moveDown: swap with the neighbour among the rows the actor can see; nothing changes at the edge) and `{op: "order", keys}` (drag and drop, at least two unique keys: the server takes the order values those rows already hold, sorts them ascending and assigns them to `keys` in the given order). Every call is checked as S9 says: every key through the actor scope first (404 for the whole call, nothing changes), then the reorder ability (403); success is 204 without a body (`access/reorder-policy`). D52 puts the 400 of a missing `X-Xitekit` or a broken body and the 404 of a table without `sortableRows` before those checks, makes keys unique by `String(key)` and bounds `keys` at 500. Backends may build on it.

**Why.** The shape is the one the access case already pins, and reassigning existing order values keeps the order column's gaps and offsets the backend's business, with no index arithmetic on the client. No schema or fixture change.

## Answers to the open questions (0.3.0-alpha.2)

Question ids: **U1**–**U5** are the owner's questions; **RS1**–**RS12** are the questions of the xitekit-rs R2c round (table query, filters, options, JSON answers); **VUE1**–**VUE17** are the questions of the xitekit-vue R1.4a round (table commands, `meta.ignored`, `select`); **SP14**–**SP16** are open questions 14–16 of 0.3.0-alpha.1; **INT-a**–**INT-f** were raised by the owner during this release (a `perPage` the table does not offer, invalid filters on Inertia visits, a detail page, `date` stats, a lazy stat, a fixed widget sort); **VR1**–**VR10** and **RR1**–**RR13** are the questions of the xitekit-vue R3.0 and xitekit-rs R3.0 rounds, which repinned the renderer and the backend onto 0.3.0-alpha.1 (rate limits, form rules, reorder failures, text corrections; D50–D53). VUE7, VUE14 and VUE16 were notes, not questions; VUE16 is answered in passing by D40. VR9 and RR13 are notes too, answered by D53 (4). The table "Question map" at the end of this section lists every id with its decision.

No previously valid JSON becomes invalid in this release, and no fixture of 0.3.0-alpha.1 changes its verdict or its expected output. Seventeen decisions change what implementations do, without changing any JSON shape: D35 (`0` never matches NULL on a boolean filter), D36 (the server applies a filter `default`), D37 (a blank parameter of any shape is no value), D38 (`meta.filters` reports the typed state), D39 (global `action` commands are posted to `buttons/{key}` without `rowKey`; keys unique within each scope, disambiguated by the body and the commands the table has), D40 (the answers to row and global action calls, `return` for the `Location` of the 303, a renderer SHOULD send `return` on an Inertia visit of a page table, widget actions as JSON calls), D41 (control characters in filter values are a 422, in search terms cleaned; `not_allowed` for a column's own filter key), D42 (a `perPage` the table does not offer is reported as `not_allowed`, `disabled` without `perPageOptions`; a lenient options request), D43 (a renderer drops a command that does not validate and never exposes a confirmed `link` as a plain anchor), D44 (`meta.ignored` lines shown as escaped text), D45 (`[]` for an empty `multiple` select, values outside the options kept), D47 (case runners compare listed headers and declared throttles), D48 (an Inertia visit with an invalid filter gets the page with `props.errors`, not a 422), D50 (a 429 with `Retry-After` and `{message}` on every rate-limited plain-JSON call under `/_xk/`), D51 (a renderer fails closed on repeated input names; servers ignore `X-Inertia-Error-Bag`; `ui.password.current` matches only the input named `current_password`; `autocomplete` on that input is `current-password` or absent), D52 (a malformed reorder body is a 400, a table without `sortableRows` a 404, before the scope and ability checks) and D53 (an unversioned backend treats an absent `X-Inertia-Version` as a match; a renderer decides on the raw `errors` before Inertia's merge). D46 confirms what the schemas and xitekit-rs already do, and D49 is a proposal. `CHANGELOG.md` lists them under "Behaviour to adopt", a pre-release category defined in `docs/versioning.md`.

### D35. Boolean filter: three states

Owner decision. Answers U1.

A `boolean` filter has three client states, and each has one rule:

| State | Query | Rows |
| --- | --- | --- |
| *any* | a blank `filter[x]` parameter (D37); or no parameter when the filter has no `default` (a missing parameter applies the `default`, D36) | not restricted by this filter |
| *yes* | `filter[x]=1` | rows whose value is true |
| *no* | `filter[x]=0` | rows whose value is false |

- `nullable: true` on a boolean filter only declares that the underlying value can be NULL. It adds no wire value and never makes `0` match NULL: `0` matches rows whose value is false, `1` rows whose value is true, and a NULL row matches neither; it appears only under *any*.
- A server that wants a "has no value" choice MUST declare `options` (D32) and handle those option values itself (`strategy: "custom"`), for example `{value: "none", label: "Not set"}`.
- The control SHOULD offer all three states (any, yes, no). A renderer MAY render a two-state switch (yes, no) only when the filter is not `nullable` and has a `default`.
- `default: true` and `default: false` are valid on a boolean filter without `options` (D36).
- `nullable` on a filter of another type: the same rule, by D61 (open question 17).

**Behaviour to adopt.** A backend that matched NULL rows for `filter[x]=0` on a `nullable` boolean filter (reading "no" as false or NULL) now matches false only; a "not set" choice needs `options`. A renderer that offered a two-state switch for a `nullable` filter, or one without a `default`, SHOULD offer the three states (a two-state switch only when the filter is not `nullable` and has a `default`). No JSON shape changes.

**Why.** One wire value per state keeps the query string, `meta.filters` (D38) and bookmarks unambiguous. A `0` that also matched NULL would make "no" mean two things, and the SQL comparison `col = false` does not match NULL in any database, so backends agree without special cases. A "not set" choice is a product decision, and `options` (D32) already carries such choices.

No schema change: the `filter.schema.json` description and the `nullable` description say it. Fixtures: `filter/valid/boolean-nullable.json`, `filter/valid/boolean-default.json`. No invalid fixture: the combinations this decision rules out are behaviour, not shapes JSON Schema could reject without rejecting filters that validated before.

### D36. Filter `default`: validated by the server when it builds the schema, applied by the server when the parameter is missing

*Since 0.6.0 `check:schema` checks the `default` (D68 (4)), and a fractional `number` default is a decimal string (D68 (1)).*

Owner decision. Answers U2 and RS4.

**(a) Validity.** A filter `default` MUST be a valid value for its filter, under the same rules as a value in the query string:

| Filter | Valid `default` |
| --- | --- |
| `boolean` without `options` | `true` or `false` |
| `select`, `boolean` with `options`, any filter with `options` | one of the `options` values, exactly as declared (type included); a list of them for `multiple` |
| `state: "scalar"` | one scalar of the filter's type |
| `state: "list"` (with `multiple`) | a non-empty list |
| `state: "range"`, `date_range`, `number_range` | a range with at least one bound |
| `text`, `date`, `async_select` | strings, as the query string would carry them; a list of strings for a `multiple` one |
| `number` | an integer within `safeInteger` (D19) or, for a fractional value, a decimal string (D68 (1)) |

The **server** checks the default when it builds the table schema, not per request. An invalid `default` is a server configuration error: the server MUST NOT send that schema; it fails the build, the startup or the response that would carry the schema, and never answers the user with a 422 and never drops the default silently. A renderer does not validate `default`; it MAY ignore a `default` that does not fit its control.

JSON Schema cannot express the cross-key check (a `default` against the same filter's `type`, `options` and `state`) without rejecting filters that validated before, which would tighten validation (`docs/versioning.md`). So it is a documented server rule (`docs/fixtures.md`, "requirements on servers and renderers that no checker enforces yet"), and a machine check is new open question 18.

**(b) Application.** When the request carries **no** `filter[x]` parameter of any shape (neither a value nor a blank one, D37), and the filter `x` is declared and sent to the actor, the server applies its `default` exactly as if the client had sent it, and `meta.filters.x` reports it (`meta` is the effective state, D38).

- A client that sends `filter[x]=` (blank, D37) gets no filter `x`: that is how a user clears a default. A reset (`GET` without parameters) therefore restores every default.
- A filter that is not sent to the actor (gated away by a policy) has no default applied.
- A default applies on every table surface, per the query the server receives: page tables and the lazy tables of dashboard widgets whose `features.filters` is on. A widget with `features.filters` off applies no filter at all, its defaults included (`docs/dashboard.md`).
- A renderer MUST therefore send the blank form that matches the filter's `state` (`filter[x]=`, `filter[x][]=`, `filter[x][from]=&filter[x][to]=`, D37) when the user clears a filter that has a `default`, and SHOULD omit the parameter when the user clears a filter without one.
- The blank form persists. A renderer that takes its control state from `meta` (D38, D40 "Location of the 303") sees a cleared filter only as an absent `meta.filters.x` (D37), the same as a filter whose invalid value was dropped (D48). For a filter the user cleared (its control is shown: a page table, or a widget table with `features.filters` on) that has a `default` and is absent from `meta.filters`, the renderer MUST keep sending the blank form on every later request of the table (sort, page, search, other filters) until the user sets a value or resets; otherwise the next request carries no parameter and the server applies the default again.

**Behaviour to adopt.** This changes what a backend that ignored `default` did: xitekit-rs (R2c) serializes and checks `default` but does not apply it. The spec has no released version, so this is recorded as an owner decision in the pre-release, and `CHANGELOG.md` lists it under "Behaviour to adopt". No JSON shape changes.

**Why.** `meta` already reports the effective state, so a default that the client had to send would either be missing from the first page (an Inertia page load carries no filter) or would appear in every URL. A server-side default keeps bookmarks short and makes reset mean "the table as designed". Blank versus missing is the only way to tell "the user cleared it" from "the user never touched it" in a query string.

Fixtures: `filter/valid/boolean-default.json`; the access case `access/table-query-rules` (below) has a `select` filter with `default: "draft"`: without the parameter the default is applied and reported in `meta.filters`, with `filter[status]=` nothing is applied, and a blank parameter of another filter leaves the default in place. The case DSL gains `table.filters[].default`, and `check:cases` checks, for every table step of such a case, that `meta.filters` carries the default exactly when the step's URL has no parameter for that filter and that the expected table schema sends the default.

### D37. Blank filter values

Owner decision. Answers U3 and RS7.

A filter parameter whose every value is **blank** means *no value*: nothing is applied, nothing is reported in `meta.ignored`, there is no 422, and the filter does not appear in `meta.filters`. A value is blank when it is the empty string or only whitespace (Unicode White_Space, as for search terms, N3). It applies to every shape: the one value of a scalar filter, each bound of a range, each item of a list.

- **Text is trimmed, other values are read as sent.** The values of `text` filters and the bounds of a text range are trimmed before use: leading and trailing Unicode White_Space is removed, the same set as the blank test and as search terms (N3; listed on `search.schema.json`: U+0009–U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000; not U+FEFF). An ASCII-only trim (or PHP's `trim()` with its default characters) is not conformant: `filter[name]=%C2%A0Alpha` is the text `Alpha`, not `"\u00A0Alpha"`. Values of other types are not: `filter[qty]=%205` (a leading space) is an invalid number and a 422 (S9).
- **Order of the steps.** A server reads each value of a declared filter in this order: (1) the blank test, on the value as sent (after URL decoding); a blank value stops here; (2) the trim of `text` values and text range bounds; (3) the type check and the control-character test of D41 (4), on the trimmed value (on the value as sent for every other type). U+0009–U+000D (tab, LF, VT, FF, CR) and U+0085 are both White_Space and control characters, so the order decides: `filter[name]=%09` is blank (no 422), `filter[name]=%09Alpha%0A` is the text `Alpha`, and `filter[name]=Al%09pha` is a 422 (`access/table-query-rules`, steps `tab-blank`, `tab-trimmed`, `nbsp-trimmed` (U+00A0 and U+3000 trimmed), `control-inside`).
- **Lists.** Blank items of a list are dropped; a list whose every item is blank is blank.
- **Ranges.** A range with only `from` or only `to` (the other bound missing or blank) is a half-open range. A range whose both bounds are blank is blank.
- **Missing versus blank** differ only for a filter that has a `default` (D36): missing → the default applies; blank → no filter.
- The blank wire forms are `filter[x]=`, `filter[x][]=` and `filter[x][from]=&filter[x][to]=` (either bound blank is fine; one blank bound next to a value is a half-open range). A renderer sends the form that matches the filter's `state`: `filter[x]=` for `scalar`, `filter[x][]=` for `list`, `filter[x][from]=&filter[x][to]=` for `range`.
- **Any shape.** A server treats a parameter whose every value is blank as blank whatever its shape, also a shape the filter does not take (`filter[flag][]=` on a scalar boolean filter, `filter[status][from]=` on a `select`): the blank test runs before the shape check of S9 and D32, so clearing a control never fails. A shape the filter does not take with a value that is not blank stays a 422.
- Blank applies to a filter that is declared and sent to the actor. A parameter that names no such filter is reported in `meta.ignored` as Q13 and D41 say, whatever its value.
- **Filters switched off.** On a lazy dashboard table widget whose `features.filters` is off, every `filter[...]` parameter, blank or not, is ignored with reason `disabled` (D14, `docs/dashboard.md`): D37 applies only where filters are read.

**Behaviour to adopt.** A backend that answered a blank value (or a blank parameter of a shape the filter does not take) with a 422, or listed it in `meta.ignored`, now treats it as no value. No JSON shape changes.

**Why.** A renderer sends empty values when a control is cleared, and a 422 or an `ignored` entry for that would punish an ordinary click. Trimming only text keeps "invalid stays invalid" for numbers and dates (S9).

Unit fixtures cannot carry a query string. The access case `access/table-query-rules` sends `filter[status]=` (blank, the default is not applied) and `filter[updatedAt][from]=&filter[updatedAt][to]=` (a blank range: nothing applied, nothing ignored, the `status` default still applied because its parameter is missing).

### D38. `meta.filters` reports the typed state

*Since 0.6.0 a fractional `number` filter value is a decimal string (D68 (1)).*

Owner decision. Answers RS5, RS8 (the type of an `async_select` value) and SP16 (open question 16, resolved).

`meta.filters` reports each applied filter in its **typed** state, the same shape as a filter `default` (`filter.schema.json#/$defs/value`), never the raw query string:

| Filter | `meta.filters.x` |
| --- | --- |
| `boolean` without `options` | `true` / `false` (not `"1"` / `"0"`) |
| any filter with `options` (`select`, `boolean` with `options`) | the option's `value` exactly as declared, type preserved (`3`, not `"3"`); a list of them for `multiple` |
| `number`, `number_range` | JSON integers within `common.schema.json#/$defs/safeInteger` (a range `{from?, to?}` of them); how a fractional value or one above 2^53−1 is reported stays open question 10 |
| `date`, `date_range`, `text` | strings (text trimmed, D37); a range `{from?, to?}` of strings |
| `async_select` | strings exactly as sent: the server cannot know the option type, so `filter[owner]=12` is `"12"`, and the application checks the value against its scope when it loads the rows; a `multiple` one is an array of strings |

A filter that applies nothing (blank, D37) is absent. A default the server applied (D36) is reported like a sent value.

**Behaviour to adopt.** A backend that reported the raw query strings in `meta.filters` (`"1"` for a boolean, `"3"` for an integer option) now reports the typed state; an `async_select` value stays the string as sent. No JSON shape changes.

**Why.** `meta` is the effective state after the server parsed and cleaned the query (Q13), so it carries the parsed values; a renderer can feed them straight back into its controls and compare them with `options` by exact JSON value (D45). It matches what xitekit-rs already sends for booleans (RS5).

No schema change: `meta.filters` already takes `filter.schema.json#/$defs/value`, which accepts both typed and string values, and rejecting `"1"` would need the table schema next to the data. The rule is described on `table-data.schema.json` `meta.filters`. Fixture: `table-data/valid/typed-filters.json` (a boolean `true`, a declared integer option, a number range, a date range, an `async_select` `"12"`, a multiple `async_select` `["12", "15"]`, a trimmed text); the access case `access/table-query-rules` reports `"draft"` (a string option) and a trimmed text.

### D39. Global `action` commands

*Unique keys within a scope are machine-checked since 0.6.0 (D68 (3)).*

Owner decision. Answers U4 and VUE1.

A command with `scope: "global"` and `kind: "action"` (a toolbar button such as "Recalculate all") is run by `POST {endpoint}/buttons/{key}`, the path of row `action` commands. The target follows D25: exactly `endpoint + "/buttons/" + encodeURIComponent(String(key))`, a `localHref`. The body is `command.schema.json#/$defs/globalButtonRequest` (title `GlobalCommandRequest`): no `rowKey`, and an optional `return` (D40). `buttonRequest` is `{rowKey}` with the same optional `return`.

- The path `buttons/{key}` serves row and global `action` commands; bulk commands keep `actions/{key}` (`runRequest`).
- A server MUST ignore any key in the body other than `rowKey` and `return`, as for `runRequest`. How `rowKey` selects the command is in the uniqueness rule below.
- The server re-checks the command's ability for the actor on every call. There is no row to load; the table scope applies to everything the handler touches.
- A key that resolves to no row or global `action` command of this table is 404. A body without `rowKey` that reaches a key that has only a row command is 422 with the key `rowKey` (step 2 below).
- **Command keys are unique within a scope, not across the table.** The `key`s of `buttons.row` MUST be unique within that list, those of `buttons.global` within that list, and those of `actions` within that list. The same `key` MAY appear in more than one list (a row `archive` and a global `archive` is allowed). The key is resolved together with the scope, so routing stays unambiguous without putting `scope` in the URL. For `POST {endpoint}/buttons/{key}` the body is inspected first, then the commands this table actually has:
  1. A body **with** `rowKey`: run the **row** `action` of that key if the table has one; otherwise ignore `rowKey` and run the **global** `action` of that key if the table has one; otherwise 404.
  2. A body **without** `rowKey`: run the **global** `action` of that key if the table has one; otherwise, if the table has a row `action` of that key, 422 with the key `rowKey`; otherwise 404.
  3. `POST {endpoint}/actions/{key}` is the **bulk** command of that key (`runRequest`), never a row or global command (404 if this table has no bulk command of that key).
  - `can.<key>` (D43) hides every command of that key, in every scope it appears in (a `can.archive: false` hides a row `archive` and a global `archive` if both exist; a server that wants them gated separately uses two keys, or simply leaves out the command the actor may not use). The error key of D40, `rows[].links[key]` and a command `throttle` key follow the command that ran or that owns the link.
  Like D28 and D41 (2) uniqueness within a scope is documented, not machine-checked: JSON Schema cannot compare a property across the items of an array, and a `check:schema` rule would reject tables that validated before (`docs/fixtures.md`, open question 15).
- The answers are D40's.

**Behaviour to adopt.** A backend routes `POST {endpoint}/buttons/{key}` without `rowKey` to a global `action` command (before, such a command had no target) and a renderer posts it there, optionally with `return` (D40). A table may use the same `key` in more than one scope; a backend that rejected that, or that ran the wrong command when both existed, now disambiguates by the body (`rowKey` present or not) and by the path (`actions/{key}` for bulk). The optional `return` is a new key (additive; `{}` and `{rowKey}` stay valid).

**Why.** One path for single commands keeps one handler, one route and one D25 rule; the body, not a second URL, says whether a row is involved. Uniqueness within a scope is enough for that rule, and it does not force a server to rename a row `archive` just because a toolbar `archive` already exists. A global action could not be rendered without a target (VUE1), and disallowing it in the schema would reject commands that validated before.

Fixtures: `command/valid/global-action.json` (with `confirm`), `command/defs/globalButtonRequest/valid/{empty,with-return}.json`, `command/defs/globalButtonRequest/invalid/{row-key,fields,return-https-absolute}.json`, `command/defs/buttonRequest/valid/{row,row-with-return}.json`, `command/defs/buttonRequest/invalid/{missing-row,with-keys,return-https-absolute,return-protocol-relative}.json`. Types: `GlobalCommandRequest`. §2.3 and the §3 protocol table of `docs/02-schema-contract.md` show the call.

### D40. Answers to row and global action calls

Owner decision. Answers U5, VUE2, VUE3 and VUE4.

The answer depends on the client, as for forms (D20, D22) and rate limits (D26). It covers `POST {endpoint}/buttons/{key}` for row and global `action` commands (D39).

| Client | Success | A refusal the user must read: a 422 (`rowKey`, or a domain refusal with a message), a 409 conflict, a 429 rate limit | 403, 404 and anything not user-fixable |
| --- | --- | --- | --- |
| an Inertia visit (`X-Inertia: true`; page tables only) | `303 See Other`, `Location` = the table page URL built as below ("Location of the 303"), or the `redirect` the handler asks for when it is a `localHref`; the toasts in the shared `xk.notify` of the next visit (flash) | `303` to the same table page, no `Retry-After` on the redirect (as D26); the message in `props.errors` of the next visit under ONE key, the command `key` (one string, D23) | the status, with `common.schema.json#/$defs/errorBody` (or no body, S3) as plain JSON; never an HTML or Inertia error page, never a `Location` |
| any other client (plain JSON with `X-Xitekit: 1`, D24) | `200` with `command.schema.json#/$defs/buttonResponse` (`{redirect?, notify?}`) | 422 with `validation-error.schema.json` (key `rowKey` or the command key), 409 with `errorBody`, 429 with `Retry-After` and `errorBody` (D26) | 403 / 404 with `errorBody` or no body (S3) |

- **Location of the 303.** On an Inertia visit of a page table, a renderer SHOULD send the table's current page `url` (the Inertia page URL, including its query: `filter`, `sort`, `page`, `search`, `perPage`) in an optional body field `return` (`buttonRequest` and `globalButtonRequest`). JSON clients and widget actions do not send `return` (a server that receives one from them ignores it). The server builds `Location` (of the success and of the refusal alike) as follows: if `return` is present and is a `localHref` (D25) whose path equals the table page's path, `Location` is that `return` (path plus its query and fragment); otherwise, and when `return` is absent, `Location` is the table page's path without a query. A `return` that is not a `localHref` (an absolute URL, a protocol-relative URL, a path that leaves the app) or whose path is not the table page's path is ignored, never followed. The result MUST be a `localHref`. The server MUST NOT read the `Referer` header, and MUST NOT use a previous URL kept in the session, to build `Location` (D20: an unchecked `Referer` is never a redirect target; this decision drops even a checked one, so a missing or stripped `Referer` cannot change the landing page). When the handler asks for a `redirect` that is a `localHref`, that `redirect` wins over `return`. A renderer takes the state its controls show from the `meta` of the page it lands on (the effective state, D38), never from the state it had before the visit. JSON clients and widget actions never answer 303.
- **403 and 404** are a policy refusal, or a key or row outside the actor's scope; a hidden row is 404 (§6a.2). A renderer MUST show them as an error message (`ui.state.forbidden`, `ui.state.not_found`) and MUST NOT render the response as a page. 401 and 419 are the framework's session answers; the renderer hands them to its session-expiry handling.
- **The error bag** of the refused Inertia visit carries the message under the command `key`. The table has no field with that name, so the renderer shows it in the table's error area, which shows every key (D33). Command keys may contain `-` (`publish-selected`), so the key pattern of `page.schema.json#/$defs/errors` and `validation-error.schema.json` now allows `-` in the first segment (a widening; no payload that validated before is rejected).
- **No content.** A JSON success with nothing to say MAY be `204 No Content`, which a renderer treats as `{}`; `access/action-per-row-policy` (unchanged since 0.2.0-alpha.0) answers a successful row action that way.
- **Passwords and secrets** are never echoed in any answer.
- **The general rule** behind this table is D48 (4): an Inertia request never receives a non-Inertia 4xx JSON body for a problem the user can correct.
- **Widgets.** Row and global commands of a dashboard widget table (`docs/dashboard.md`) are ALWAYS plain JSON calls (`X-Xitekit: 1`) and get the JSON answers above; they never answer 303, so an action never leaves the dashboard. After the answer the renderer applies `notify`, follows `redirect` if present, and otherwise refreshes the widget: a lazy widget re-requests its `url` with its current query; an embedded widget (`table` + `data`) has no URL of its own, so the renderer reloads the dashboard page with a full Inertia visit of the current page URL (a partial reload carries only `data` and `errors`, D33, and a dashboard has no `data`). A server MUST NOT answer an action of a widget table with a 303 to the table's own page. Because widget actions are JSON calls, a renderer MAY run actions of different widgets at the same time; one action at a time per page table (an Inertia visit cancels the one before it) remains a renderer behaviour (VUE16).

**Behaviour to adopt.** An Inertia visit that is refused for a reason the user must read now gets the 303 with the message in `props.errors`, not a plain 422, 409 or 429 (a backend that answered those, and a renderer that only handled them as JSON, change). Widget actions are JSON calls (a renderer that sent them as Inertia visits, and a backend that redirected them to the table's own page, change). The `Location` of the 303 is the optional `return` in the body when it is a `localHref` of the table page, otherwise the bare page path (a backend that built `Location` from a `Referer` or a session previous-URL, or that always redirected to the bare path, changes). A renderer that did not send `return` on an Inertia visit of a page table now SHOULD send the current page `url`. The `return` field is additive. No previously valid body becomes invalid.

**Why.** An Inertia page cannot show a plain 4xx body (Inertia shows any non-Inertia response in a modal), so a refusal the user can act on travels the way a failed form submit does; a 403 or 404 is not fixable by the user, and turning it into a redirect would hide it, so it keeps its status. Widgets live on a page that is not the table's, and a redirect would leave it.

`check:cases` enforces what the cases can carry: a `POST {endpoint}/buttons/{key}` step sent as an Inertia visit is answered 303 (never to the endpoint), 403 or 404, never 200, 204, 302, 409, 422 or 429; a JSON step is never answered 302 or 303, its 200 names `command.schema.json#/$defs/buttonResponse` and its 422 `validation-error.schema.json`; and a step to the `buttons/` or `actions/` path of a dashboard widget table is never an Inertia visit and never answered 303. The case formats cannot yet describe the toasts or the table page a successful Inertia visit lands on, so no access case runs the Inertia path (`CHANGELOG.md`, "Known gaps"). Unit fixtures: `page/valid/table-command-error.json` (the visit after a refused action, the message under the command key), `validation-error/valid/command-key.json` (the JSON client's 422 under a key with `-`), `command/defs/buttonResponse/valid/{notify,redirect}.json`, `common/defs/errorBody/valid/message.json`, `command/defs/buttonRequest/valid/row-with-return.json`, `command/defs/buttonRequest/invalid/return-{https-absolute,protocol-relative}.json`, `command/defs/globalButtonRequest/valid/with-return.json`.

### D41. Filter query rules

*Unique filter names are machine-checked since 0.6.0 (D68 (3)).*

Owner decision. Answers RS1, RS2, RS8 (length of an `async_select` value), RS11 and RS12.

1. **Invalid values are 422, never `ignored`.** An invalid filter value is a `422` with the Q7 keys (for a plain-JSON client; an Inertia visit or a document request gets the page with the errors, D48), never a `meta.ignored` entry. No `invalid` reason is added: S9 and D32 stand (RS1).
2. **Filter names are unique.** The `name`s of the filters of one table MUST be unique: the query (`filter[name]`) and `meta.filters` are keyed by name, so two filters with one name could neither both be applied nor both be reported. Like D28 this is documented, not machine-checked: JSON Schema cannot compare a property across array items, and a `check:schema` rule would reject tables that validated before (`docs/fixtures.md`, open question 15) (RS2).
3. **`not_allowed` for a column's filter key.** A query key `filter[k]` where `k` is a sort or filter field of a **visible column that is not masked** (its `name`, or a sort or filter key the column declares) and the table has no filter `k` sent to the actor is ignored with reason `not_allowed`; a gated filter and a filter that was never declared give the same answer. The reasons are tried in the order of Q13: a `k` that names nothing visible stays `unknown` (a hidden column is `unknown`), a `k` of a masked column stays `masked` (`access/masked-sort-blocked`), and only then `not_allowed` (RS11).
4. **Control characters.** A control character is U+0000–U+001F or U+007F–U+009F.
   - A value of a `text` filter, of a text range bound, or of an `async_select` filter that contains one after the blank test and the trim of D37 (in that order; a value that is only whitespace is blank, not a 422) is a `422` with the filter's key (`filter.x`, `filter.x.from`, `filter.x.to`). An `async_select` value longer than 255 characters is a 422 too (RS8). A static option value is matched exactly, so a value with a control character is already a 422 unless the application declared such an option.
   - A search term (`search`, `search[key]`, the options request's `search`) is never a 422: each control character is replaced with a space, then the term is trimmed (N3). Servers SHOULD bound its length; 255 characters is the recommended limit, a longer term is cut.
   - An options `cursor` that contains one is dropped (the first page, D42).
   - Values echoed in `meta.ignored` are not changed; they are JSON-escaped and never handed to the application as accepted values (RS12). JSON escaping is not HTML escaping: a renderer shows them as escaped plain text (D44).

**Behaviour to adopt.** A backend that answered a control character in a filter value with a 500, or applied the value, now answers 422; a backend that refused a control character in a search term now cleans it. A backend that answered `filter[k]` for a sort or filter key of a visible, unmasked column without a filter `k` with `unknown` now answers `not_allowed` (3). No JSON shape changes.

**Why.** Stores such as PostgreSQL reject U+0000 in a bound text parameter (SQLSTATE 22021), so an application that binds a filter value as documented would answer 500; "invalid → 422, never 500" needs a rule that makes it testable. Search is free text a user types, so it is cleaned instead of refused. `not_allowed` for a column's own filter key tells a client that the column exists but cannot be filtered this way, which a visible column already reveals; it is what xitekit-rs sends.

Fixtures: the access case `access/table-query-rules` sends `filter[id]=1` (`id` is a visible, unmasked, sortable column without a filter: `not_allowed`), `filter[nope]=1` (`unknown`), `filter[name]=%00` and `filter[name]=Al%09pha` (422 with `filter.name`), `filter[name]=%09` (blank) and `filter[name]=%09Alpha%0A` (`Alpha`); `access/masked-sort-blocked` keeps `masked` for `filter[phone]`. The descriptions of `filter.schema.json`, `table.schema.json` `filters`, `table-data.schema.json` `ignored` and `search.schema.json` say it.

### D42. `perPage` and the options request

Owner decision, amended by the owner during this release (its first wording fell back silently). Answers RS3 and RS9.

1. **`perPage`.** A `perPage` that the table does not accept (not one of its `perPageOptions` and not its own `pagination.perPage`, or not a positive integer) is never a 422: a stale bookmark must not become an error page, the reason S9 gives for the legacy `filter` string. The server falls back to the table's `perPage` and MUST list the parameter in `meta.ignored` as `{param: "perPage", value: "<as sent>", reason: "not_allowed"}` (`perPage` is unbracketed, so Q13 echoes its value). `meta.perPage` reports the effective size. When the table has no `perPageOptions`, or its widget `features` switch pagination off, any `perPage` (the table's own size included) is ignored with reason `disabled`. Before this release `disabled` for `perPage` was defined only for a widget with pagination off; for a page table without `perPageOptions` it is new ("Behaviour to adopt" below). A renderer SHOULD NOT send `perPage` for a table without `perPageOptions` (it offers no size control), so such a table does not show a `disabled` notice (D44) on every request.
   - **Q13 extended.** `not_allowed` now covers "a value the table does not offer for this parameter" as well as "a visible column that is not filterable, sortable or searchable". It is not a new enum value; `table-data.schema.json` `ignored` keeps its four reasons.
2. **The options request** (`options.schema.json#/$defs/request`, Q6) is lenient and bounded and never answers 422 for its own parameters: a `limit` that is not an integer (non-numeric, fractional, empty) or is below 1 is the default 20, and a `limit` above 100 is 100; a `cursor` longer than 512 characters, malformed, or with a control character (D41) is the first page; `search` is cleaned (D41), trimmed and cut at 255 characters. The old spelling `q=` and `page=` is not read. The request schema keeps describing what a conforming client sends.

**Behaviour to adopt.** A backend that fell back silently for a `perPage` it does not offer (xitekit-rs R2c) now reports it in `meta.ignored`. A backend that ignored `perPage` silently on a page table without `perPageOptions`, or reported only sizes other than the table's own, now reports every `perPage` there as `disabled`. A backend that answered 422 to a parameter of the options request now applies the lenient defaults of (2).

**Why.** A page size is chosen from a list the table shows; an unknown size is a stale link, not an error, but a client that asked for it should see why it got another size, the same as for a sort key or filter the table does not offer. The options endpoint is called while the user types; refusing a request there would only show an empty dropdown.

Fixtures: `access/table-query-rules` declares `perPageOptions: [25, 50]` (the case DSL gains `table.perPageOptions`): `perPage=50` is applied, `perPage=7` falls back to 25 and is reported as `not_allowed` with value `"7"`; `access/dashboard-widgets` keeps `disabled` for a widget with pagination off. The options request has no case format (it runs inside a field or filter, without rows to compare); its leniency is described on `options.schema.json#/$defs/request`.

### D48. Invalid filter values and Inertia visits

Owner decision. Answers INT-b (raised during this release: an Inertia visit, full or partial, or a bookmark opened in the browser, that carries a bad `filter[x]` received the raw 422 JSON of S9, which the Inertia client shows in its "invalid response" modal and a document request cannot show at all).

The answer follows the client, as in D20, D24, D26 and D40.

**Client classes.** A server classifies every request by its headers, in this order, and by nothing else (not by `Accept`, not by the path):

- `X-Inertia: true` → an **Inertia visit** (a full visit or a partial reload), whatever other headers it carries;
- otherwise `X-Xitekit: 1` → a **plain-JSON client** (D24);
- otherwise → a **document request** (a browser navigation, a bookmark, a link opened in a new tab). Under `/_xk/` such a request is the 400 of D24; on a page URL it gets the page as HTML.

"A JSON client" in D20, D22, D26 and D40 is the plain-JSON class.

1. **Inertia visits and document requests.** A request for a table page that is an Inertia visit (`X-Inertia: true`, a full visit or a partial reload) or a document request is NEVER answered 422 for an invalid filter value, or for any other invalid table query parameter. The server renders the page (`200`; the Inertia page object, or HTML, as for any page), **drops each invalid filter** as if it had been blank (nothing applied; a declared `default` does not come back for it, because the parameter was present, D36), and reports it in `props.errors` under the Q7 keys (`filter.x`, `filter.x.from`, `filter.x.to`, `filter.x` for an inverted range), one string per key (D23). `meta.filters` shows the effective state, without the dropped filter (D38).
   - These `errors` belong to this response only: stateless, nothing is flashed to the session, and the next response without a bad value has `errors: {}` (D33).
   - No redirect: a `GET` is idempotent, and a redirect to a cleaned URL would need session state and could loop. The URL keeps the bad parameter. A renderer SHOULD show the errors in the table's own error area (D33) and MAY offer to clear the filter.
2. **Plain-JSON clients** (`X-Xitekit: 1`, D24: lazy widget tables and any other non-Inertia JSON call) keep the `422` with `validation-error.schema.json` exactly as S9 says.
3. **Partial reloads** are Inertia visits: `only: ["data"]` over a bad filter gets the page response of (1), a partial page with `data` and `errors` (D33, `page.schema.json#/$defs/partialProps`), not a 422.
4. **The general rule.** An Inertia request never receives a non-Inertia 4xx JSON body for a problem the user can correct. For an idempotent `GET` (nothing changed) the page is rendered with `props.errors`; for `POST`, `PUT`, `PATCH` and `DELETE` the answer is `303` back with `props.errors` (D20, D26, D40). Statuses that are not user-correctable (403 and 404) keep their status and `errorBody`. A 409 of an action call is a refusal the user must read (D40): an Inertia visit gets the `303` with the message in `props.errors`, and only a plain-JSON client gets the 409 with `errorBody`.

The D20 table row "a table filter" and S9's first bullet now read "for plain-JSON clients (D48)".

**Behaviour to adopt.** A backend that answered an Inertia or document request for a table page with the 422 of S9 now renders the page with `props.errors`; a renderer shows those errors in the table's error area.

**Why.** S9 was written for the JSON data call, where a 422 body is the natural answer; on an Inertia visit or a bookmark the same body breaks the page, and the user can only fix the filter if the page is there. Dropping only the invalid filter keeps the rest of the query, and stateless errors keep the answer a pure function of the URL.

**Conflict resolved for the case runner.** The access cases write table data steps as a `GET` of the page URL without `headers` (`access/filter-invalid-422` expects 422 there, `access/table-query-rules` expects 422 or rows). Read by the client classes above, a headerless request would be a document request and get the page, so the runner rule is now explicit: a step that `GET`s the case's `table.url` without `headers` is a plain-JSON table data call, and a runner MUST send it with `Accept: application/json` and `X-Xitekit: 1` (a runner that calls the table handler in process MUST give it the plain-JSON class); the answer is the table data and the 422 of S9. A step without `headers` on any other page URL (the `dashboard.url` of a dashboard case) is the page visit and a runner MUST send it as an Inertia visit (`X-Inertia: true`, plus `X-Inertia-Version`, D30); it is compared on the page payload. D48 is tested by steps that set `X-Inertia: true` (`case-request.schema.json` `headers`, `docs/fixtures.md`). No fixture was changed: every existing step keeps the answer it expects.

Fixtures: `access/table-query-rules` sends `filter[updatedAt][from]=2026-13-45` as a full Inertia visit and as a partial reload (`X-Inertia-Partial-Data: data`): both answer 200, the first with the whole Xitekit page, the second with `{data, errors}`; `errors` is `{"filter.updatedAt.from": "Updated: invalid value."}`, `meta.filters` keeps only the `status` default. The same bad date as a plain-JSON call stays the 422 of `access/filter-invalid-422`. `page/valid/partial-data-with-filter-errors.json` is the partial answer as a unit fixture. `check:cases` fails an Inertia `GET` of a table page answered 422 (D48).

### D43. Commands in the renderer

Owner decision. Answers VUE5, VUE6, VUE8, VUE9, VUE15 and VUE17.

1. **Fail closed.** A renderer MUST NOT show or run a command that does not validate against `command.schema.json` for its scope (`table.schema.json` `buttons.global`, `buttons.row`, `actions`): any unknown key (such as `action` or `global`), `fields`, `backgroundOnly` or `realtime` on a non-bulk command, a global `link` without `href`, a malformed `confirm`. The whole command is dropped, so a confirmation can never be skipped (VUE9, VUE17).
2. **`can` and command keys.** `table.can.<commandKey>: false` hides the command with that key (a `can.<key>: false` hides every command of that key, in every scope it appears in, D39). The key pattern of `common.schema.json#/$defs/can` is widened to the command `key` pattern (`^[a-z][A-Za-z0-9_-]*$`, a `-` allowed after the first character) so that every command key can be named, `mark-paid` included; a widening like D40's error keys (fixtures `common/defs/can/{valid,invalid}`). `can` never shows a command the server did not send, and other `can` keys are not command-related. The server SHOULD simply leave out the commands the actor may not use; visibility is a UI hint and every call is checked again (§6a.7) (VUE5).
3. **Row links.** `rows[].links[key]` wins over the command `href`. A row link that is present but not a `localHref` drops the command for that row, with no fallback to `href` (which might lead elsewhere). A row `link` command with neither is not shown for that row. A `links` key without a command is ignored (VUE6).
4. **Empty `confirm`.** `confirm: ""` is present, so the confirmation dialog IS shown (title only, `ui.confirm.title`). A server SHOULD NOT send it: no confirmation is no `confirm` (VUE8). *Amended by D87: an `action` without a form is confirmed by default; no confirmation is `confirm: false`.*
5. **`link` with `confirm`.** A renderer shows the confirmation dialog before navigating and MUST NOT expose the link as a plain anchor that bypasses it (a middle click or "open in new tab" would skip the dialog). Cancel goes nowhere. Confirmed: the same tab makes an Inertia visit of `href`; `target: "_blank"` opens the URL with `noopener,noreferrer` (VUE15).
6. **The §2.3 example** of `docs/02-schema-contract.md` showed the old command shape (`global: false`, `"action": {"method", "confirm"}`), which `command.schema.json` rejects (`command/invalid/{global-flag,inline-method}.json`). It now shows the schema shape: `scope`, `kind`, a top-level `confirm`, no `global` or `action` key (VUE17).

**Behaviour to adopt.** A renderer that showed or repaired a command that does not validate now drops it (1); one that fell back to `href` for a row link that is not a `localHref` now drops the command for that row (3); one that read `confirm: ""` as "no confirmation" now asks (4); one that rendered a `link` with `confirm` as a plain anchor now shows the dialog before navigating and exposes no anchor (5). This applies to every renderer, not only the Vue one whose questions it answers. No JSON shape changes.

**Why.** A renderer that tried to repair a command it does not understand could post an action without the confirmation the server wanted. Row links are computed per row because the generic `href` may be wrong for that row, so a broken row link must not fall back to it. An empty string is still a value; reading it as "no confirmation" would make the two spellings of "ask" and "don't ask" depend on string length.

No schema change: the descriptions of `common.schema.json#/$defs/confirm` and `#/$defs/can`, `command.schema.json` and `table-data.schema.json` row `links` say it. These are renderer rules on valid payloads; no fixture can express them beyond the existing invalid commands.

### D44. The `meta.ignored` notice and its dictionary keys

Owner decision. Answers VUE10.

A renderer SHOULD tell the user that parameters of the address were not applied: a small, dismissible notice that is not `role="alert"` (it is diagnostic, not an error), with one line per `meta.ignored` entry, showing `param`, or `param=value` when `value` is echoed; at most 20 entries, each line cut at 120 characters. `param` and `value` come from the address, so anyone can put them in a crafted link: the renderer MUST show each line as escaped plain text (a text node), never as HTML, never through an i18n call that interpolates HTML (such as `v-html` over a translated string), and never as a link; the D27 rule for error messages applies to these lines too. The texts are shared dictionary keys, in all four locales:

| Key | en |
| --- | --- |
| `ui.table.ignored.title` | Some parameters in the address were not applied |
| `ui.table.ignored.unknown` | {param}: not a column, filter or search field of this table |
| `ui.table.ignored.masked` | {param}: a masked column cannot be searched, sorted or filtered |
| `ui.table.ignored.not_allowed` | {param}: not allowed for this table |
| `ui.table.ignored.disabled` | {param}: switched off for this table |

`{param}` is the line described above. The owner's first text of `not_allowed` said "for this column"; it became "for this table" because D42 (amended) also reports a `perPage` value as `not_allowed`, which is not a column. In uk, ru and ka, "masked" is translated as masked (замаскований, замаскированный, დაფარული), never as hidden: a hidden column is absent and reported as `unknown` (Q13). The uk and ru texts are translations of the en ones; the ka texts are a best translation awaiting native review (Q21 of the 0.1.0-alpha.1 list, extended; not open question 21). With these keys the dictionaries have 149 keys, 120 of them under `ui.*`.

**Behaviour to adopt.** A renderer SHOULD show the notice; one that already showed `meta.ignored` entries as HTML, or through an i18n call that interpolates HTML, now shows them as escaped plain text. No JSON shape changes; the dictionaries gain five keys.

**Why.** A bookmark or a hand-edited URL that silently shows another list than asked for looks like a bug; a quiet notice explains it without blocking the table. The keys move from a renderer dictionary into the shared ones, so every renderer and the server-side i18n prop use the same text.

`check:i18n` checks the four locales and the `{param}` placeholder. The `ignored` description of `table-data.schema.json` points to the notice.

### D45. Values of a `select` field

Owner decision. Answers VUE11, VUE12 and VUE13.

1. **`multiple` and `nullable`.** The value of a `multiple` select is always an array, and `[]` means nothing chosen, also when the field is not `nullable`. `nullable` applies to a single select, whose cleared value is `null`; a non-nullable single select has no clear control. A non-nullable `multiple` select MAY be cleared to `[]`; the server validates any minimum (`required`, a minimum count) like any other rule (VUE11).
2. **A value outside the options.** A value that is not one of the `options` is compared by exact JSON value (`"1"` is not `1`). A server SHOULD NOT send one (for example the value of an option that was disabled and then removed). A renderer shows the placeholder, keeps a single value as it is and sends it back unchanged until the user picks something, and drops outside values from a list when the user changes the selection (VUE12).
3. **`attrs` on a `select`** has no defined effect in this version: the `attrs` allowlist was written for text inputs. A renderer MAY ignore it (VUE13). Since 0.5.0-alpha.6, D63 defines which names a renderer may bind on a select (this was open question 19).

**Behaviour to adopt.** A renderer that sent `null` for an empty `multiple` select now sends `[]`; one that cleared a single value outside the options on load now keeps it until the user picks; one that compared option values loosely (`"1"` equal to `1`) now compares exact JSON values. No JSON shape changes.

**Why.** One "nothing chosen" per shape (`[]` for a list, `null` for a single value) keeps the submitted values and the server's validation simple. Keeping an unknown single value avoids silently overwriting data the user never touched; dropping unknown list items only on change follows the user's own edit.

No schema change: `field.schema.json#/$defs/select` gains a description. No fixture: these are rules on values in `values`, which the schema does not tie to the field's options.

### D46. Two confirmations

*Since 0.6.0 back links are `localHref` (D68 (2)); item 1 below describes 0.3.0-alpha.2.*

Owner decision. Answers RS6 and RS10.

1. **Back links stay display links.** `page.back.href` of a form page and `back` of `layout.schema.json#/$defs/page` stay `common.schema.json#/$defs/href` (a display link that may leave the app, like breadcrumbs). Narrowing them to `localHref` is part of open question 13 and would be breaking (RS6).
2. **JSON answers of non-preset forms.** A form without a `preset` submitted by a JSON client answers `form.schema.json#/$defs/saveResponse` with its `status` (`created` or `updated`, as the route declares), never a bare `{redirect}`, even when the handler only redirects. `{redirect}` alone stays what the `auth.*` and `profile.*` presets answer (`auth.schema.json#/$defs/response`, D22) (RS10).

**Why.** Both confirm what the schemas and xitekit-rs already do. A `status` lets a JSON client tell a create from an update without parsing the redirect.

No schema change; the descriptions of `form.schema.json#/$defs/saveResponse` and the back links say it.

### D47. Response headers and rate limits in the case DSL

Owner decision. Answers SP14 (open question 14, resolved).

The case formats are extended additively, so D26 has conformance cases:

- **Expected response headers.** A step of `expected.<actor>.protocol.json` may carry `headers` (`case-protocol.schema.json`): an object of expected response headers. Names compare case-insensitively, values exactly; only the listed headers are compared. A value is a string, or `null` for a header that must be absent: "no `Retry-After` on the 303" (D26) is a rule about an absent header, which a list of expected values alone could not say. `Location` is not listed here (the schema rejects it); it stays the step's own `location`. `Retry-After` is whole seconds, at least 1, computed against the case's frozen `clock`.
- **Declared rate limits.** A form or command of `input.json` may carry `throttle: {maxAttempts, decaySeconds, key?}` (`case-input.schema.json#/$defs/throttle`): the endpoint accepts at most `maxAttempts` calls per actor within `decaySeconds`; every call counts, whatever its answer, and Inertia and JSON calls share the count. The next call is refused per D26. `key` is the error key of the message on the Inertia path: `email` by default (the `auth.*` presets, D27); a form without a preset names the key its backend chooses (D27 leaves it to the server, and a case must pin it), and a command uses its command key (D40). With the clock frozen, `Retry-After` is exactly `decaySeconds`.

`check:cases` checks: a listed `Retry-After` is whole seconds and only on a 429; for a declared `throttle`, calls up to `maxAttempts` are never answered 429, and each later call is answered 429 with `Retry-After` equal to `decaySeconds` (a JSON client) or 303 with `"Retry-After": null` (an Inertia visit), and for a page form the next visit carries `key` in `props.errors`. `check:gates` tests each rule both ways.

The access case `access/rate-limited-submit` (required) declares `throttle: {maxAttempts: 1, decaySeconds: 60, key: "current_password"}` on `profile.password`: the first Inertia submit fails validation (303, the error in the next visit); the second is over the limit (303 without `Retry-After`, the throttle message under `current_password` in the next visit, its text not compared through `ignore`); a JSON client posting next gets 429 with `Retry-After: 60` and exactly `{message}`. No submitted password comes back.

No previously valid case is rejected: `headers` and `throttle` are new optional keys, and the new lints only look at them.

**Behaviour to adopt.** A case runner compares the `headers` a step lists (an absent header for `null`) and builds a declared `throttle` into the form or command it serves; a backend must pass the new required case `access/rate-limited-submit`. No JSON shape of a payload changes.

**Why.** D26 fixed the answers but the cases could not pin the header that makes the 429 useful or the limit that triggers it; a rate limit that conformance never reaches is a rule nobody tests.

### D49. Proposal, not a decision: a detail page and richer stat values

Owner decision to defer. Answers INT-c (raised during this release: a single-record detail page kind, and stat values beyond number and money such as text, dates, badges and links), INT-d (a `date`/`datetime` stat for "most recent record" cards), INT-e (a lazy stat) and INT-f (a fixed sort for a lazy table widget).

**Implemented in 0.4.0-alpha.0 by D54, D55 and D56**, which answer the proposal's open choices; the text below describes the deferral in 0.3.0-alpha.2. Too large for this release: a new page kind, a new stat value model, and renderer and backend work. No schema, fixture or type is added. `docs/proposals/0001-detail-page-and-stat-values.md` is a non-normative proposal: a `kind: "detail"` page (sections of labelled read-only values in the cell shape, commands reusing `command.schema.json` and the existing requests: row commands with `rowKey`, or global commands with `{}` on an endpoint that names the record, relation tables as dashboard table widgets, `back`, `model.updatedAt`, 404 outside the scope, masked and hidden values as Q3/B1), stat variants (`date`/`datetime` first, then `text`, `badge`, `link` with `localHref`) that keep today's stats valid, and a lazy stat (`url` instead of `value`, loaded like a lazy table widget: plain JSON under `/_xk/` with `X-Xitekit: 1`, the answer exactly `{value, delta?}`, a skeleton while loading, the widget error state on failure, no polling). It also records that a fixed sort for a lazy table widget needs no spec change: `table.sort.default` with `features.sort` off already gives it (`docs/dashboard.md`, "Features"). Open questions 6, 20 and 21 (the numbered list below) track it.

### D50. Rate limits beyond submits; the throttle key; a kept email

Owner decision. Answers VR1, VR2, VR10, RR7 and RR8.

1. **Every plain-JSON call under `/_xk/`.** D26 is extended from submits to every plain-JSON call under `/_xk/` (D24): lazy widget tables, options requests, the locale switch (`POST /_xk/locale`), row and global actions (D40), bulk actions, reorder (D52), selection, reveal, and the form load, resolve and validate calls. A server that rate-limits one of them answers `429 Too Many Requests` with `Retry-After` (whole seconds, the remaining wait rounded up, at least `1`) and the body `common.schema.json#/$defs/errorBody` (`{message}`), exactly as D26 says for submits. A renderer treats the 429 as that call's failed state (the widget or options error state with its retry, an error message for an action or the locale switch), MUST show or keep the message as escaped plain text (D27), SHOULD NOT retry the call by itself before `Retry-After` has passed, and never follows a `Location` on a 429. Inertia visits keep their answers (the 303 of D26 and D40); an Inertia `GET` visit of a page that meets a generic framework throttle is out of scope (framework behaviour, not a xitekit answer).
2. **No countdown in the contract.** A countdown, or disabling the submit or the control for `Retry-After` seconds, is a renderer MAY. No dictionary keys are added: the server's `{message}` already says how long to wait (VR1).
3. **The throttle key on `profile.*` (D27).** On `auth.*` presets the key stays `email`. On `profile.*` presets it is a field path the server chooses and SHOULD be the field of the preset the user was submitting: `current_password` for `profile.password` (the key `access/rate-limited-submit` declares). A key that matches no rendered field shows in the form-level alert (D27) (VR10).
4. **A narrower key set in a library.** A backend library MAY accept only a subset of the key pattern of `validation-error.schema.json` for the throttle key of a non-preset form (for example plain field paths), as long as it accepts every key D27 and (3) name (RR8).
5. **The kept email.** After a throttled Inertia submit, keeping the submitted non-password values in the form's `values` (D20) is a SHOULD; not keeping them conforms. `page/valid/auth-login-throttled.json` illustrates the recommended answer (the email kept); D26 now says so instead of describing the kept email as part of the rule (RR7).

**Behaviour to adopt.** A backend that answered a rate-limited plain-JSON call other than a submit with another status or body (a framework's HTML page, a JSON body other than `{message}`, no `Retry-After`) now answers 429 with `Retry-After` and `{message}`; a renderer that retried such a call at once now waits for `Retry-After`. No JSON shape changes.

**Why.** A generic throttle reaches every endpoint, not only submits, and one answer for all of them lets a renderer handle a 429 in one place. The field being submitted is where the user looks, and `profile.password` has no `email` field.

No schema change: the `errorBody` description names every 429. No new fixture: `common/defs/errorBody/valid/too-many-attempts.json` is the body, and the case DSL declares `throttle` on forms and commands only (D47); a throttle on other calls has no case format (`CHANGELOG.md`, "Known gaps").

### D51. Form rules for renderers and backends

*Since 0.6.0 `check:schema` checks D28 (D68 (3)).*

Owner decision. Answers VR3, VR4, VR5, RR1, RR2 and RR11.

1. **D28 on a renderer.** A renderer MUST NOT render a form whose input names are not unique. It fails closed: an invalid-payload error in place of the form, no input and nothing that can submit; development builds SHOULD warn and name the repeated names. The names counted are every field `name` (hidden inputs and `visible: false` fields included) plus `<name>_confirmation` of a `type: "text"` field with `confirmation: true` (not of fields of other types). A backend library MAY enforce D28 and D29 both when it writes and when it reads a form: stricter than the schema is allowed, but such a check is not a spec requirement and no other implementation may depend on it (VR3, RR1).
2. **D29 details.** A field of a preset form is labelled when it has a non-blank `label` (an empty or whitespace-only `label` counts as none) or when a dictionary row labels it. The rows are the table "Field labels" in `docs/dashboard.md`, the one place implementations copy the list from: `ui.password.new` for a password input (`type: "text"`, `inputType: "password"`) with `autocomplete: "new-password"`; `ui.password.current` for the password input named `current_password` (the single canonical name; an input named `currentPassword` is not a match); `ui.password.confirm` for the `<name>_confirmation` input of a field with `confirmation: true`; `auth.field.<name>` for the names the shared dictionaries carry (`code`, `email`, `name`, `password`, `remember`).
   - A renderer SHOULD set `autocomplete="current-password"` itself on the password input named `current_password` when the field does not send `autocomplete`. The schema does not require the server to send `autocomplete`. If a `current_password` field does send `autocomplete`, it MUST be `current-password` (any other token is a server error; a renderer MAY still set `current-password` and SHOULD warn in development). Label rows in the "Field labels" table match the value on the wire, not a value the renderer fills in.
   - A row the server itself sends in `xk.i18n` for that page (`auth.field.<name>`) also labels the field, so a server may satisfy D29 with `label` or with its own dictionary row; `label` is RECOMMENDED.
   - Hidden inputs, `visible: false` fields and fields not sent to the actor need no label.
   - Humanizing the name in the fallback is not locale-aware: `_`, `.` and `-` become spaces and the first letter is upper-cased, with no locale rules. A server sends `label` for anything a user reads.
   - A renderer MAY warn in development for every form with a `preset`, `profile.*` included (VR4, RR2).
3. **D27 below a name.** A key below the name of a built-in, non-translatable field (`username.0`) MAY be shown next to the field or in the form-level alert, but MUST NOT be dropped (VR5).
4. **Named error bags.** A xitekit page never uses a named Inertia error bag. Renderers do not send `X-Inertia-Error-Bag`; a server MUST ignore the header for xitekit pages and send `errors` flat (`page.schema.json#/$defs/errors`), never nested under a bag name (RR11).

**Behaviour to adopt.** A renderer that rendered a form with repeated input names (for example the first occurrence of each) now refuses it. A server whose adapter nests the error bag under the name a client asks for now ignores that header on xitekit pages. A renderer that labelled `ui.password.current` by `autocomplete: "current-password"`, or by an input named `currentPassword`, now matches the input name `current_password` only. A server that sent an unlabelled application field named `currentPassword` on a preset form now MUST give it `label` (or an `auth.field.currentPassword` row), because that name no longer has a dictionary row. A server that sent an `autocomplete` other than `current-password` on `current_password` now sends `current-password` or omits the key. No JSON shape changes.

**Why.** Values and errors are keyed by name: a form with a clear-text field named `password_confirmation` next to `password` with `confirmation: true` would display the typed confirmation, and a renderer that guessed which input wins could submit the wrong value. The dictionary list moves to one table so a backend that checks D29 and a renderer that labels fields agree on it. A nested bag would hide every message from a renderer that reads `errors` flat.

The descriptions of `form.schema.json` `fields`, `page.schema.json#/$defs/errors` and `field.schema.json` `autocomplete` say it. No new fixture: D28 is not machine-checked (open question 15), and the other rules are renderer behaviour on valid payloads. Tightening `autocomplete` to the token `current-password` on `current_password` is documented, not machine-checked, so previously valid fields keep validating (open question 15).

### D52. Reorder request failures

*Since 0.6.0 `maxItems: 500` enforces the bound (D68 (5)).*

Owner decision. Answers RR3, RR4, RR5, RR6 and RR12. Extends D34 and S9.

1. **Order of checks.** `POST {endpoint}/reorder` is checked in this order; the first check that fails answers:
   1. `X-Xitekit: 1` missing → `400` (D24).
   2. A body that breaks `table.schema.json#/$defs/reorderRequest` (not JSON, an unknown `op`, `key` together with `keys`, an `order` with fewer than 2 keys, a key that breaks `common.schema.json#/$defs/key`), or one that breaks (2) below, or more keys than (3) allows when the server refuses them → `400` with `errorBody` `{message}`. Not 422: there is no field to put an error on. The message never quotes the input.
   3. A table without `sortableRows` → `404` with `errorBody` (no such target). `sortableRows` is the table's declared property, never derived from the actor's ability: the `403` of `access/reorder-policy` for an actor without the ability stays `403`.
   4. Every key through the actor scope; any key outside it → `404`, nothing changes.
   5. The reorder ability → `403`.
   6. Success → `204` without a body.
2. **Keys are unique by `String(key)`.** `[1, "1"]` in one `order` is a `400`: both name the same row once the key is in a URL or a database lookup, so one row would be moved twice. JSON Schema's `uniqueItems` compares JSON values and accepts it, so this is documented, not machine-checked (`docs/fixtures.md`).
3. **At most 500 keys.** A client MUST NOT send more than 500 keys in one `order`: a drag and drop reorders one page, and `table.schema.json` already bounds `perPage` and `perPageOptions` at 500. A server MAY refuse more with `400`. `maxItems: 500` on `keys` would reject requests that validated before, so it waits for a breaking release (open question 22).
4. **String keys are compared exactly as sent:** no trimming, no case folding. A server SHOULD NOT let a framework input transform (such as a middleware that trims every string) change a key; a backend that cannot avoid it documents the deviation.

**Behaviour to adopt.** A backend that answered a malformed reorder body with 422 or 404, or checked the scope or the ability before the body, now answers 400 first; a backend that accepted `[1, "1"]` now refuses it. No JSON shape changes.

**Why.** A body that is not a reorder request names no row to check, so scope and ability have nothing to say about it, and answering it first keeps the order of checks the same in every backend. A table without `sortableRows` has no reorder target, which is a 404 like any other missing target; deriving it from the ability would turn the 403 of `access/reorder-policy` into a 404.

`table.schema.json#/$defs/reorderRequest` gains a description of the order; `case-protocol` already allows 400. The access case `access/reorder-invalid` (required) sends an unknown `op`, `key` with `keys`, one key, `[1, "1"]`, a path-like key and a request without `X-Xitekit: 1`, each answered 400 for every actor (the actor without the reorder ability and the actor for whom the key is outside the scope included; every 400 for a broken body expects `{message}` with its text ignored, and `check:cases` requires that shape), and an in-scope `up` at the edge (204, or 403 without the ability); nothing changes. A body that is not JSON (request bodies are JSON values), more than 500 keys (a server MAY refuse them, so no answer is fixed) and a table without `sortableRows` (the DSL declares reorder per table) have no step.

### D53. Text corrections to earlier decisions

*Since 0.6.0 a partial reload always carries `errors` (D68 (6)); the raw-answer check stays harmless.*

Owner decision. Answers VR6, VR7, VR8, VR9, RR9, RR10 and RR13.

1. **D33, the renderer text (VR6).** D33 described the Vue renderer's identity check ("the `errors` object it already had"), which does not work: after Inertia's merge an absent `errors` keeps the old object, and a bag the server sends again unchanged is deep-equal to the old one and can be swapped for it. D33 now says: a client may not be able to tell an absent `errors` from an unchanged one after the merge, so for the table's own error area it MUST decide on the raw answer, before the merge (a visit response interceptor or an equivalent), treating an absent `errors` of a partial reload as `{}` and showing a repeated bag as new. Making `errors` required on partial reloads is open question 23, for the next breaking release.
2. **D30, an unversioned backend (VR7).** A backend without a versioned build sends and expects the version `""`. Inertia clients send `X-Inertia-Version` only when the version is truthy, so such a backend MUST treat an absent `X-Inertia-Version` as a match. A versioned backend answers `409` with `X-Inertia-Location` to a `GET` Inertia visit whose header is absent or differs.
3. **D32 with D37 and D38 (RR9, RR10, VR8).** A blank value of a boolean filter is no value (D37), not a 422; the applied state is `true`/`false` (D38): a server MUST emit the typed form, and a renderer SHOULD also read `"1"`/`"0"`. D32 now says both where it mentions S9 and open question 16.
4. **Case fixtures (VR9, RR13).** `case-protocol/invalid/too-many-requests-with-location.json` and the other case fixtures are conformance inputs for implementations that run the case DSL. A renderer or a backend library without a case reader conforms by its behaviour: it never follows a `Location` on a 429, or never sends one. `docs/fixtures.md` says so (informative).

**Behaviour to adopt.** A backend without a versioned build that answered a missing `X-Inertia-Version` with 409 now treats it as a match. A renderer that decided about the table's error area after Inertia's merge (by object identity or deep equality) now decides on the raw answer (1). A server that emitted `"1"`/`"0"` for an applied boolean filter emits `true`/`false` (3, D38). No JSON shape changes.

**Why.** Each corrected text described something the implementations found to be wrong or missing; none changes a rule a conforming implementation relied on.

No schema or fixture change; `docs/02-schema-contract.md` §5 and `docs/fixtures.md` carry the corrected texts.

### Question map (0.3.0-alpha.2)

| Question | Decision |
| --- | --- |
| U1 nullable boolean filter (any / 1 / 0) | D35 |
| U2, RS4 who validates and who applies a filter `default` | D36 |
| U3, RS7 blank `filter[x]=` versus missing | D37 |
| U4, VUE1 global `action` commands | D39 (keys unique within a scope; `buttons/{key}` disambiguated by `rowKey`) |
| U5, VUE2, VUE3 answers to an action call, canonical error shapes | D40 (`return` for the 303 `Location`; never `Referer`) |
| VUE4 where an action of a dashboard widget lands | D40 (widget actions are JSON calls) |
| RS1 an `invalid` reason instead of 422 | D41 (confirms S9 and D32: 422 only) |
| RS2 unique filter names | D41 (machine-checked since D68) |
| RS3, INT-a a `perPage` the table does not offer | D42 (amended: fallback, reported as `not_allowed`) |
| RS5, SP16 `meta.filters` of a boolean filter | D38 |
| RS6 `page.back.href`: `href` or `localHref` | D46 (stays `href`) |
| RS8 values of an `async_select` filter | D38 (strings as sent), D41 (255 characters, control characters) |
| RS9 leniency of the options request | D42 |
| RS10 JSON answer of a non-preset form that redirects | D46 |
| RS11 `filter[k]` for a visible column's sort or filter key | D41 (`not_allowed`) |
| RS12 control characters in filter values and search terms | D41 |
| VUE5 `can` and command keys | D43 |
| VUE6 row link precedence and refusal | D43 |
| VUE7 commands the renderer does not show yet | note, no decision |
| VUE8 empty `confirm` | D43 |
| VUE9 broken `confirm` | D43 (fail closed) |
| VUE10 `meta.ignored` notice and dictionary keys | D44 |
| VUE11 select `nullable` and `multiple`, `[]` | D45 |
| VUE12 select value outside the options | D45 |
| VUE13 `attrs` on a select | D45, D63 |
| VUE14 field types not registered | note, no decision |
| VUE15 `link` commands with `confirm` | D43 |
| VUE16 one action at a time across widgets | note; D40 allows parallel widget actions |
| VUE17 the §2.3 example | D43 |
| SP14 response headers and rate limits in the case DSL | D47 |
| SP15 machine check of unique input names | stays open (15); D41 adds filter names |
| INT-b invalid filter values on Inertia visits | D48 |
| INT-c detail page, richer stat values | D49 (proposal only; open questions 20, 21) |
| INT-d `date`/`datetime` stat ("most recent record") | D49 (proposal only, first-priority variant; open question 21) |
| INT-e lazy stat | D49 (proposal only; open question 6) |
| INT-f fixed sort for a lazy table widget | no spec change: `table.sort.default` with `features.sort` off (D49 records it) |
| VR1 a countdown after a 429 | D50 (renderer MAY; no dictionary keys) |
| VR2 a 429 on plain-JSON calls that are not submits | D50 (every plain-JSON call under `/_xk/`) |
| VR3 a form with repeated input names in the renderer | D51 (fail closed) |
| VR4 the D29 fallback: humanizing, which forms warn | D51 |
| VR5 a key below a built-in field's name | D51 (next to the field or in the alert, never dropped) |
| VR6 an absent and an unchanged `errors` after Inertia's merge | D53 (D33 corrected; `errors` required on partial reloads since D68) |
| VR7 an empty asset version | D53 (D30: an absent header is a match for an unversioned backend) |
| VR8, RR10 the applied state of a boolean filter | D38 (typed), cross-referenced by D53 |
| VR9, RR13 case fixtures an implementation does not read | note, D53 (informative text in `docs/fixtures.md`) |
| VR10, RR8 the throttle key on `profile.*` and non-preset forms | D50 |
| RR1 a library that enforces D28 and D29 on read and write | D51 (allowed, not required) |
| RR2 the D29 dictionary list, `ui.password.current`, a server's `xk.i18n` rows | D51 (one table in `docs/dashboard.md`; `current_password` only; renderer sets autocomplete) |
| RR3 a body that is not a reorder request | D52 (400 before scope and ability) |
| RR4 a table without `sortableRows` | D52 (404 after the header and body checks) |
| RR5 an upper bound on `keys` | D52 (500; `maxItems` since D68) |
| RR6 `1` and `"1"` in one `order` | D52 (unique by `String(key)`, 400) |
| RR7 the email kept after a throttled Inertia submit | D50 (a SHOULD) |
| RR9 an empty boolean filter value | D37 (no value), cross-referenced by D53 |
| RR11 `X-Inertia-Error-Bag` | D51 (never used; servers ignore it) |
| RR12 string keys and input trimming | D52 (compared exactly as sent) |

## Detail page and stat values (0.4.0-alpha.0)

SPEC-1 turns the proposal of D49 (`docs/proposals/0001-detail-page-and-stat-values.md`) into contract. Each open choice of the proposal is answered below. Every change is additive: no payload that validated against 0.3.0-alpha.2 is rejected, no existing fixture changes its verdict or expected output, and no behaviour of an existing call changes. A new page kind is new schema surface, so the release starts a new minor pre-release, `0.4.0-alpha.0` (`docs/versioning.md`), without a Breaking mark.

### D54. Detail page kind

*Since 0.6.0 `back` is a `localHref` (D68 (2)) and button keys are machine-checked (D68 (3)).*

Answers INT-c and open question 20. `kind: "detail"` (`schema/detail.schema.json`, `docs/detail.md`) is a page payload for one record, read-only, carried by the `Xitekit` component like every other kind (D16): props `schema`, `xk`, `errors`, no `data`. `page.schema.json#/$defs/payload` gains it as a fourth branch.

- **Shape.** `{$v, kind, id, title, description?, endpoint, model: {key, updatedAt?}, back?, breadcrumbs?, sections, buttons?, grid?, widgets?}`. `title` is required (a record page always names its record). `back` is a display link (`href`, D46).
- **Values** are `table-data.schema.json#/$defs/cell`, so one renderer component formats a value on the list and on the record. Sections `{id, title?, description?, columns?, items}` do not nest; an item is `{name, label, value, span?}`. A hidden value is absent; a section without a visible value is absent (`items` has at least one entry); a masked value is a masked cell (B1, Q3) and is revealed with `POST {endpoint}/reveal` `{key: model.key, column: name}`.
- **Commands** (the proposal's choice (b)): the page has its own `endpoint` that names the record, and its `buttons` are `scope: "global"` commands of kind `link`, `modal` or `action`. An `action` posts `globalButtonRequest` (`{}` or `{return}`) to `endpoint + "/buttons/" + key` (D25, D39) and gets D40's answers, with the detail page in the place of the table page (303 back to it, the refusal message under the command `key` in `props.errors`). Choice (a), row commands of the list table with `rowKey`, was not taken: it would tie a record page to a table endpoint and make the reveal `column` a table column. `row` and `bulk` are invalid here.
- **No inline edit.** Editing opens a form (a `link` to the form page or a `modal` command); the form's own `model.updatedAt` (or `model.version`, D67) is the lock token (Q22). The page's `model.updatedAt` is informational.
- **Widgets** are dashboard widgets with every dashboard rule (D14, D17, D55, D56): table widgets for relations, stats.
- **Access.** A record outside the actor's scope is 404, never 403 (§6a.2). Parts the actor may not see are absent.
- **Not defined:** nested sections, a modal "view" of a record, `can` on the page (a command the actor may not run is absent).
- **Machine checks** (`check:schema`, `scripts/lib.mjs` `detailProblems`): section ids unique, item names unique across the page (the name is the reveal `column`), an item `span` within its section's `columns`, and the dashboard widget rules. `check:gates` drops each rule and shows that a fixture then passes.

Fixtures: `detail/valid/{item,minimal,string-key}.json`, `detail/invalid/*.json` (28 files: missing keys, scopes, URLs, masked values that carry the raw value, the semantic rules), `page/valid/detail.json`, `page/valid/detail-command-error.json`, `page/invalid/detail-{with-data,duplicate-item-name}.json`.

### D55. Stat value types

Answers INT-d and open question 21. A dashboard stat may carry `valueType`: `text`, `date`, `datetime`, `badge` or `link` (`dashboard.schema.json#/$defs/statValueType`). Without it the stat is the number or money stat of D14 and D19, unchanged.

- **Discriminator:** a `valueType` key on the `stat` widget, not a new widget `type`, so the card's structure (`label`, `icon`, `href`, `span`) and the lazy rule of D56 are shared.
- **Encodings:** `text` is plain text, 1–120 characters; `date` is `YYYY-MM-DD`; `datetime` is a UTC instant with second precision and `Z` (Q5); `badge` is `common.schema.json#/$defs/badge` (`{text, color?}`, a color token); `link` is `{label, href}` with `href` a same-origin `localHref` (as D21 for notifications), and a `link` stat has no card `href`.
- **Formatting:** the client formats `date` and `datetime` in the display locale (and, for `datetime`, the browser's time zone), as it formats date cells; the server sends no display text. *Amended by D88: `xk.datetime.timeZone`, `hourCycle` and `dateStyle` when sent.*
- **No value yet:** with `valueType`, `value` may be `null`; the card shows `ui.dashboard.no_value`, a new dictionary key in all four locales (its uk, ru and ka wording joins Q21). Without `valueType`, `null` stays invalid.
- **No `delta`** with `valueType`: a comparison period is defined only for numbers. Open question 8 is unchanged (resolved later by D64).
- **Masking:** unchanged; a stat the actor would see only masked is absent.

Fixtures: `dashboard/valid/stat-values.json`, `dashboard/defs/stat/{valid,invalid}/` (one file per variant, offset and fractional instants, impossible dates, absolute and `javascript:` links, a link stat with a card `href`, `null` and text on a numeric stat, an unknown type), `dashboard/invalid/stat-link-absolute.json`.

### D56. Lazy stats

Answers INT-e and the lazy part of open question 6. A `stat` may carry `url` (a `widgetUrl` under `/_xk/`) instead of `value`; exactly one of the two. The label, icon, link, span and `valueType` stay eager; the value and its `delta` come from `GET {url}`.

- **Transport:** the lazy widget transport of D14 and D24: plain JSON, `Accept: application/json`, `X-Xitekit: 1`, credentials, no `X-Inertia`, no query parameters. 200 answers `dashboard.schema.json#/$defs/statWidgetResponse`, `{valueType?, value, delta?}`, under the rules of an embedded stat; its `valueType` is the widget's (present exactly when the widget has one), and a mismatch is the widget's error state. 400 without the header, 403 or 404 with an empty body or `{message}`, 429 with `Retry-After` (D50), 401/419 to session expiry, anything else (5xx, a network error, a body that does not validate) the widget's error state with a retry.
- **States:** a skeleton while loading (no `value` key exists until the answer), `ui.state.forbidden`, `ui.state.not_found` and `ui.state.error` in place of the value; one failing stat never blanks the page.
- **No hammering:** one request per lazy stat per page visit, plus one per explicit user retry after a failure (never before `Retry-After`). No timer, focus or visibility reloads; refresh stays open question 5. A client MAY cap concurrent widget requests. No batching.
- **Caching:** a server MAY send `Cache-Control: private, max-age=N`, and SHOULD send `no-store` otherwise; clients use the HTTP cache only.
- **Machine checks:** the money scale of a lazy answer's value and of its money delta (`check:schema`; `scripts/lib.mjs` `statMoneyProblems`, also applied to `dashboard/defs/stat/` fixtures), with gates.

The case DSL cannot declare a lazy stat or a detail page yet, so no access case runs them; the unit fixtures and `docs/dashboard.md` and `docs/detail.md` carry the rules (`CHANGELOG.md`, "Known gaps").

## Keys within the safe integer range (0.5.0-alpha.0)

### D57. Integer keys are safe integers

*The other number-typed keys are bounded by D68 (1) in 0.6.0.*

Answers the key part of open question 10 (SPEC-2). **Breaking.**

`common.schema.json#/$defs/key`, the key of every row, model and record (`rows[].key`, `model.key` of forms and detail pages, `rowKey`, reveal and selection `key`s, reorder `keys`, relation cell `id`, …), accepts an integer only within the IEEE 754 safe range, |n| <= 2^53−1 (`#/$defs/safeInteger`, the D19 rule). The string branch is unchanged.

- **Why.** A JSON number above 2^53−1 is rounded by every JavaScript client: `model.key: 9007199254740993` arrives as `9007199254740992`, so the update target, a row command or a reveal hits a different record. Before, the rule was a SHOULD in the key's description; a backend could still send such a key and the schema accepted it.
- **Large ids.** An id that can exceed 2^53−1 (a 64-bit snowflake, a `BIGINT UNSIGNED` near its top) is sent as a string key of its decimal digits, `"9007199254740993"`. A backend decides per resource: once one id of a resource may exceed the range, every key of that resource is a string, so a client never sees the same record under two types.
- **Round trip.** A client sends a key back with the JSON type it received: a number as a number, a string as a string, never converted. Servers already compare keys exactly as sent (D52).
- **Unchanged.** Every other number-typed key named in open question 10 (cell `v`, filter values, field `min`/`max`/`step`, `attrs`, reveal `value`, diff values, `formRef.fill`) still accepts any JSON number; they stay open. `keyExact` search (§8.14) is unchanged: a term that is not a key simply matches no key.
- **Version.** Rejects payloads that validated before (an integer key above the range), so the release is `0.5.0-alpha.0` with a `### Breaking` entry (`docs/versioning.md`). No existing fixture changes its verdict: none used such a key.

Fixtures: `common/defs/key/valid/{integer-max-safe,integer-min-safe,string-large-id}.json`, `common/defs/key/invalid/integer-{above,below}-safe.json` (`9007199254740992`, which round-trips through JSON exactly, so the fixtures stay canonical), and one negative per place a key travels: `form/invalid/model-key-above-safe.json`, `detail/invalid/model-key-above-safe.json`, `table-data/invalid/row-key-above-safe.json`, `reveal/defs/request/invalid/key-above-safe.json`, `command/defs/buttonRequest/invalid/row-key-above-safe.json`, with string-key positives `form/valid/model-string-large-id.json`, `table-data/valid/row-string-large-id.json`, `reveal/defs/request/valid/string-large-id.json`.

## Options requests of dependent fields (0.5.0-alpha.1)

### D58. Dependency values in an options request

Answers a gap found while the Vue renderer implemented dependent fields (VUE-5): `options.schema.json#/$defs/request` had a `values` object ("the values the options depend on") but no rule for how it travels in the `GET` query string. No JSON shape changes; this fixes the wire form.

An `async_select` field whose `dependsOn` names other fields sends their current values with every options request, `GET {endpoint}/options/{name}?…` (D25, D42), as bracketed query parameters after `search`, `limit` and `cursor`:

| Value of the dependency | Query parameter |
| --- | --- |
| string | `values[<name>]=<string>` (percent-encoded) |
| safe integer | `values[<name>]=<decimal>` (`values[brand_id]=3`) |
| boolean | `values[<name>]=1` or `values[<name>]=0` (the filter wire value of D32) |
| `null`, absent, `""` | `values[<name>]=` (empty) |
| list of scalars | `values[<name>][]=<item>` once per item, in order; an empty list sends nothing, which the server reads as empty |
| object (money, phone, translatable, range) | not sent; a dependency on such a field is resolved through `POST {endpoint}/resolve` (§5), which answers with a field patch |

- **Names.** The client sends exactly the names in the field's `dependsOn` and no other. `<name>` is a field name (`common.schema.json#/$defs/name`), sent with literal brackets as other bracketed parameters are (`filter[x]`).
- **The server** reads only the names the field depends on and ignores the rest; a missing name is empty. It treats each value as untrusted input: it validates and scopes it as it would the field's own submitted value (D41 applies to strings: control characters, trim), and answers an invalid value, or one outside the actor's scope, with an empty `items` list (`hasMore: false`), never a 422 (as for the other options parameters, D42). The answer is still scoped and authorized for the actor.
- **Caching in the client.** Options loaded for one set of dependency values are dropped when a dependency changes; a selected value that is not in the new options is left to the `resolve` answer, which may clear it (§5).
- **Filters.** Table filters have no `dependsOn`; a filter options request sends no `values`.

Fixture: `options/defs/request/valid/dependency-values.json` (the decoded query: a string, a boolean as `1`, an empty value and a list). `OptionsRequest.values` stays a free object in the schema: narrowing it to strings and string lists would reject request models that validated before.

## Modal commands (0.5.0-alpha.2)

### D59. Modal commands: load, save, refresh

Answers how a renderer runs a `kind: "modal"` command (on a table row or toolbar, a widget table, or a detail page), which the contract left to §5 of the draft (`GET {endpoint}?key=&fill[x]=…&parent=…`) without saying where `{endpoint}` comes from. Additive: a new optional `formRef.endpoint`, a new `form.schema.json#/$defs/loadRequest`, and rules for behaviour that had none.

1. **Load URL.** `formRef.endpoint` (`common.schema.json#/$defs/endpoint`) is the endpoint of the referenced form; servers SHOULD send it. When it is present the client loads `GET {formRef.endpoint}?…` and never builds a path from the form id. When it is absent the client loads `GET /_xk/form/` + `encodeURIComponent(formRef.form)`, the path every fixture and access case uses (`access/fill-ignores-masked`); a backend that serves forms elsewhere MUST send `endpoint`. The result is a `localHref` (D25).
2. **Load query** (`form.schema.json#/$defs/loadRequest`, as the server decodes it):
   - `key`: the record to edit. A `scope: "row"` command sends the row's `key`; a command on a detail page sends the page's `model.key`; a `global` command on a table or dashboard sends none (the form creates). Encoded as `encodeURIComponent(String(key))`.
   - `fill[<name>]=<v>` for each entry of `formRef.fill`, with the encoding of D58 (strings as is, safe integers in decimal, booleans `1`/`0`, `null` empty, lists `fill[<name>][]=`); `$q` is replaced by the current search text first.
   - `parent` of the draft is not part of the contract (nested "create related" modals are not defined yet). *Superseded by D73: a child form carries its `parent` handle in the `X-Xitekit-Parent` header, never in the query.*
   - Plain JSON, `Accept: application/json`, `X-Xitekit: 1` (D24), credentials, no `X-Inertia`.
3. **Load answer.** 200 with a bare form (`form.schema.json`), never an Inertia page: `model` present exactly when `key` was given, `values` already filtered by the fill allowlist (§6a.6: names the form lacks, read-only, hidden and masked fields ignored; `access/fill-ignores-masked`), password inputs empty (D20). The record is loaded through the actor's scope: an unknown or out-of-scope `key` is 404, a missing ability for the form 403, each with an empty body or `errorBody`; 429 with `Retry-After` (D50); 401/419 to session expiry. A renderer shows a failed load as an error message (`ui.state.not_found`, `ui.state.forbidden`, `ui.state.error`) and opens no form.
4. **Presentation.** `formRef.mode` overrides the loaded form's `modal.mode`: `modal` is a dialog, `slideover` a drawer. `page` is not a modal: a renderer shows it as `modal`, and a command that should open a form page is a `link` to that page. The form's `modal` options (`maxWidth`, `closeOnEscape`, `confirmDirtyClose`, …) apply.
5. **Save.** Exactly the JSON protocol of a modal form (§5): `POST {endpoint}` to create, `PUT {endpoint}/{key}` to update (D25), body `saveRequest` with `updatedAt` (and, when present, `version`, D67) from the loaded `model`, `X-Xitekit: 1`. Answers: 200 `saveResponse`; 422 `validation-error` (shown in the modal, which stays open); 409 `conflictResponse` (the modal stays open with `ui.state.conflict` and offers a reload of the form); 429 with `Retry-After` and `{message}` (D26). Never a 303: a modal save is never an Inertia visit.
6. **After a successful save** the renderer closes the modal, shows `message` (if any) as a success toast, and then:
   - follows `redirect` with an Inertia visit when the answer has one (a `localHref`), and does nothing else;
   - otherwise refreshes where the command was: a **page table** with a partial reload of the current page URL, `only: ["data"]` (filters, sort, page and search kept, D33 for `errors`); a **lazy widget table** by re-requesting its `url` with its current query; an **embedded widget table**, a **dashboard** or a **detail page** with a full Inertia visit of the current page URL (`router.reload()` without `only`: these pages have no `data` prop, D40 already does the same for embedded widgets).
   A cancelled modal (closed without a save) refreshes nothing.
7. **Access** is re-checked on load and on save; a command on the wire is not a grant. Selection state is unaffected by a modal save.

Fixtures: `common/defs/formRef/valid/{id-only,with-endpoint}.json`, `common/defs/formRef/invalid/{endpoint-absolute,endpoint-protocol-relative,endpoint-trailing-slash,endpoint-with-query,missing-form,unknown-mode}.json`, `form/defs/loadRequest/{valid,invalid}/`, `command/valid/row-modal.json`.

## Field values (0.5.0-alpha.3)

### D60. `tags` and `text_list` values

Answers Q18 (`tags` and `text_list` as string arrays). Additive; both field types lose their "provisional" mark.

- **Wire value.** The value of both fields, in form `values`, a save body and a resolve patch, is a JSON array of strings (`field.schema.json#/$defs/stringListValue`): never a joined string (`"a,b"`), never objects (`{value, label}`). Empty is `[]`. A server always sends `[]`, never `null` or an absent value, in `values`; it reads a `null` or absent value from a client as `[]`; a renderer reads a missing or `null` value as `[]`. `nullable` has no effect on these fields. `stringListValue` describes the cleaned value; it is not wired into `form.schema.json` `values`, which stays a free object (wiring it in would reject payloads that validated before).
- **Cleaning.** The server trims each item of Unicode White_Space (as D37), drops empty items, and, for `tags`, drops exact duplicates (compared after the trim, case-sensitively; the first occurrence wins). The order sent is kept. A control character in an item is an invalid item (as D41 for filter values).
- **`tags`** is a set of labels shown in the order given. `allowCreate: false` accepts only labels in `suggestions`, compared after the trim, exactly and case-sensitively; with `allowCreate: false` and no or empty `suggestions` every item is rejected. Without `allowCreate`, or with `true`, any label is accepted and `suggestions` are only offered. `suggestions` SHOULD be unique, not empty and at most 255 characters (documented, not machine-checked: tightening it would reject fields that validated before).
- **`text_list`** is an ordered list of short texts (aliases, lines). Duplicates are kept and the order is significant.
- **Limits and error keys.** An item is at most 255 code points, measured after the trim. A value has at most 1000 items as sent (a bound against oversized bodies) and at most `maxItems` items counted after cleaning; exceeding either is 422 under `<name>`. An item that is not a string, holds a control character, is too long, or (for `tags` with `allowCreate: false`) is not a suggestion is 422 under `<name>.<index>`, the index in the array as sent. Field `rules` add to these.
- **Renderers** send the array as edited (they MAY clean it first); a `tags` input offers `suggestions` and, unless `allowCreate` is `false`, accepts new labels. Table cells keep their own shape (`v` may already be a string array).

Fixtures: `field/defs/stringListValue/{valid,invalid}/` (valid: two labels, `[]`, duplicates, a 255-character item; invalid: a joined string, a number, an object item, a 256-character item, `null`, 1001 items), `field/valid/tags-closed.json` (`allowCreate: false`), `field/invalid/text-list-unknown-key.json`.

## Filters (0.5.0-alpha.4)

### D61. `nullable` on every filter type

Answers open question 17. D35 settled `nullable` for `boolean` filters; the same rule now holds for every type, so `nullable` means one thing everywhere.

- **No wire value, no option.** `nullable: true` declares that the underlying value can be NULL. It adds no wire value and no option on any filter type. Its only renderer effect is the boolean switch rule of D35 (a two-state switch only without `nullable` and with a `default`); a renderer never adds a "not set" choice because of it.
- **The declared comparisons never match NULL.** Under `strategy` `exact`, `prefix`, `in` and `range`, a `select` or `async_select` value (single or `multiple`), a `text` term, a `number` or `date` value, and either bound of a `number_range` or `date_range` (an open, one-bound range included) never match a row whose value is NULL. Such a row appears only when the filter is not applied: a blank parameter, or no parameter when the filter has no `default` (D36, D37). Under `strategy: "custom"` the server's named scope decides what each value matches.
- **A "not set" choice** is a value the server declares and handles with `strategy: "custom"`. It is never a blank value: a blank parameter means "not applied" (D37).
  - A `select` declares it in `options`, for example `{value: "none", label: "Not set"}`. With `multiple`, a list that combines it with other values means "NULL or one of those values", which the custom scope implements.
  - An `async_select` returns it from its options source like any other option: a string value of at most 255 characters (D38, D41).
  - A `text`, `number`, `date`, `number_range` or `date_range` filter has no "not set" value. A server that needs one adds a separate `select` (or a `boolean` with `options`, D35) filter for it.
- **Unchanged:** the boolean rule of D35, D36 defaults (a `default` may be the "not set" option value), D37 blanks, D38 `meta.filters`.

**Behaviour to adopt.** A backend that matched NULL rows for some value of a `nullable` filter under `exact`, `prefix`, `in` or `range` (a range with one bound, a special sentinel value) now matches only non-NULL values; a "not set" choice needs a declared value and `strategy: "custom"`. A renderer that added a "not set" option for `nullable` filters drops it unless the server sends the option. No JSON shape changes.

**Why.** The SQL comparisons behind the declared strategies (`=`, `LIKE 'v%'`, `IN`, `>=`, `<=`) do not match NULL, so backends agree without special cases, and one wire value per state keeps bookmarks and `meta.filters` unambiguous (as D35).

No schema change beyond descriptions. Fixtures: `filter/valid/select-nullable-not-set.json` (a nullable select with an explicit "not set" option, `strategy: "custom"` and that option as `default`), `filter/valid/multi-select-nullable.json` (`multiple`, `strategy: "in"`), `filter/valid/date-range-nullable.json` (`strategy: "range"`).

## Widget width (0.5.0-alpha.5)

### D62. Default widget `span`

Answers open question 12. A widget without `span` (on a dashboard or in the `widgets` of a detail page) covers, on wide screens:

| Widget | Default span |
| --- | --- |
| `stat` (embedded or lazy, any `valueType`) | `ceil(cols / 4)`: 3 of 12, 2 of 6 or 8, 1 of 1 to 4 |
| `table` (embedded or lazy) | `cols`, the full row |

`cols` is `grid.cols`, 12 without `grid`. The default is never wider than `cols`, so the `check:schema` span rule is unaffected. Widgets flow left to right in array order and wrap when the next one does not fit in the row; leftover columns at the end of a row stay empty (with `cols` 5, two default stats fill four columns and the fifth stays empty; with 6 or 9, three stats fill a row). The default is computed from the declared `cols`; a renderer MAY then reflow to fewer columns on narrow screens, keeping the proportions (as before). A server that wants another width sends `span`.

**Behaviour to adopt.** A renderer that picked its own width for a widget without `span` uses these defaults. No JSON shape changes and no fixture changes its verdict. Fixture: `dashboard/valid/default-span.json` (stats and a lazy table without `span`).

**Why.** Four stats in a row (on the default 12 columns) and a full-width table is the common dashboard; a fixed default makes two renderers lay out the same payload the same way.

## Select attributes (0.5.0-alpha.6)

### D63. `attrs` on `select` and `async_select`

Answers open question 19. On a `select` or `async_select` field:

1. **Target.** A renderer binds `attrs` only on the element that holds focus while the menu is closed (a native `<select>`, the combobox button, or the combobox input of a searchable or async select), never on the popup, a search box inside the popup, or the options.
2. **Names.** A renderer MAY bind these names and MUST NOT bind any other:
   - `aria-` followed by at least one character, except the names below;
   - `data-` followed by at least one character, except `data-xk-` names, which are reserved for renderers (a server SHOULD NOT send them);
   - `title`.

   Excluded `aria-*` names, at least: the state of the combobox (`aria-expanded`, `aria-controls`, `aria-activedescendant`, `aria-haspopup`, `aria-autocomplete`, `aria-invalid`, `aria-required`, `aria-disabled`, `aria-readonly`, `aria-multiselectable`, `aria-busy`, `aria-hidden`, `aria-selected`, `aria-checked`, `aria-pressed`, `aria-modal`, `aria-live`, `aria-atomic`, `aria-relevant`), the name of the control (`aria-label`, `aria-labelledby`; the field `label` names it), and every attribute that refers to element ids (`aria-describedby`, `aria-errormessage`, `aria-owns`, `aria-details`, `aria-flowto`; a server does not know the ids of the rendered form). Beyond that list, an attribute the renderer sets on the element itself always wins over `attrs`. Every other name is ignored, for example `role`, `tabindex`, `id`, `name`, `value`, `multiple`, `required`, `disabled`, `readonly`, `placeholder`, `class`, `hidden`, `autofocus` and the text-input attributes (`inputmode`, `pattern`, `spellcheck`, `autocomplete`, `accept`, `dir`, `lang`).
3. **Names and values.** Names compare case-insensitively and are bound in lowercase; a server SHOULD NOT send two names that differ only by case. On `aria-*` and `data-*` a string binds as it is and a number or boolean as its JSON text (`"true"`, `"false"`); `title` binds a string only.
4. **Masked fields.** A server MUST NOT put a masked value, or anything derived from it, in `attrs`. On a field with `masked: true` a renderer MUST NOT bind anything from `attrs`.

A renderer MAY bind fewer names or none, as D45 allowed. A server SHOULD NOT send names outside the list on these types; such a payload still validates, and the extra names are ignored.

**Behaviour to adopt.** No JSON shape changes and no fixture changes its verdict: `attrs` keeps the schema of `common.schema.json#/$defs/attrs` (no `on*`, no `style`). A renderer that bound other `attrs` names on a select (`tabindex`, `inputmode`, `aria-describedby`, ...) now ignores them; one that bound them on the menu or the options binds on the focused element only; one that ignored `attrs` MAY keep doing so. Fixtures: `field/valid/select-attrs.json`, `field/valid/select-attrs-ignored.json`, `field/valid/async-select-attrs.json`.

**Why.** A select is not a text input: `inputmode` or `pattern` mean nothing on it, the ARIA state of a combobox is the renderer's to keep consistent (a server value for `aria-expanded` would lie the moment the menu opens), and id references and accessible names belong to the rendered form, which the server does not see. A plain-text description (`aria-description`), test and analytics hooks (`data-*`) and a tooltip (`title`) are what a server legitimately needs, and none of them can change the value, the identity or the wiring of the control. `tabindex` is left out because a server cannot know the focus order of the rendered form; `dir` and `lang` because the menu, usually rendered elsewhere in the page, would not inherit them.

## Delta period (0.5.0-alpha.7)

### D64. `delta.label`

Answers open question 8. A stat `delta` (embedded, or in a lazy stat answer) MAY carry `label`: the comparison period as server-localized plain text on one line, 1 to 60 code points, not blank, without control characters (`"vs last month"`, `"vs same day last week"`).

- `label` names the period only. A server SHOULD NOT put figures in it (the previous value, a formatted amount): the client formats figures (D19), and a stat is hidden, never masked.
- A renderer MUST show `label` escaped, as visible text in the delta after the change, exposed to assistive technology once, in the order direction label (`ui.dashboard.delta_*`, D14 and `docs/dashboard.md`), change, `label`. It MUST NOT show it only in a tooltip or `title`, and wraps it rather than cutting it.
- When the period is not obvious, a server SHOULD name it in `delta.label` or in the stat `label`. Without `delta.label` the delta renders as before.

**Behaviour to adopt.** Additive in the pre-release sense: `label` is a new optional key on `dashboard.schema.json#/$defs/delta`, and every delta that validated before still validates. The object stays closed, so a renderer built against an earlier schema that validates payloads rejects a delta with `label`; a server sends it only to renderers on 0.5.0-alpha.7 or later. Fixtures: `dashboard/defs/stat/valid/{delta-label,delta-label-max}.json`, `dashboard/defs/stat/invalid/delta-label-{empty,blank,too-long,newline}.json`, `dashboard/defs/statWidgetResponse/valid/delta-label.json`, `dashboard/defs/statWidgetResponse/invalid/delta-label-empty.json`.

**Why.** "+12 %" without "vs last month" is ambiguous, and squeezing the period into the stat label ("Revenue (vs last month)") puts it on the wrong line. A structured `period` (`month`, `week`, ...) was not chosen: the server already knows the period and localizes every other text, and a structured value would need calendar rules (calendar month or 30 days, week start) and translations the client does not have. 60 code points hold the longest period phrase in the supported locales (uk "порівняно з тим самим періодом минулого року" is 44) and keep the label a caption; raising the limit later is additive, lowering it would not be.

## Layout default (0.5.0-alpha.8)

### D65. Layout without `shared.xk.layout`

Answers open question 9. The rule covers xitekit pages (component `Xitekit`, D16), not host-local Inertia pages such as an app's own `Error` component. It is decided on the `xk` of the last full visit (the merged page props): a partial reload carries no `xk` and MUST NOT change the layout.

- **No `layout`.** A form with an `auth.*` preset renders in `auth`, as D18 says (the payload is invalid). Every other page, a `profile.*` preset included, renders in `guest`. A renderer MUST NOT infer `app` from `shared.xk.user`, from `shared.xk.menu` or from the page kind; without a layout it applies the flag defaults of `guest` and shows no menu and no notifications, even when `menu` or `notifications` are sent.
- **A `layout` without `kind`, or with a `kind` the renderer does not know.** Invalid (`layout.schema.json` requires `kind` from a closed list). As renderer robustness it is treated as an absent layout: `auth` for an `auth.*` preset, otherwise `guest`, never `app`.
- **Servers.** A server MUST send `kind: "app"` on a page that needs the app shell (nothing else gets it there) and SHOULD send `layout` on every other page too.

**Behaviour to adopt.** No JSON shape changes and no fixture changes its verdict. A renderer that picked `app` for a page without a layout (for example when `user` is set) now renders it in `guest`. Fixtures: `shared-props/valid/guest.json` (no layout, `user: null`) and `shared-props/valid/user-without-layout.json` (a user, no layout: valid, rendered in `guest`).

**Why.** `guest` shows no app navigation and is the layout defined for non-auth pages. Inferring `app` from `user` would show signed-in chrome whenever a server forgot the layout on a public page that happens to know the user, and would show it without the flags (`showNotifications`, `topbar`) the app shell is configured by. A missing layout is a server omission, so the safe default is the one that hides navigation; the server fixes the page by sending `layout`. The default matches what xitekit-vue already does.

## Locked state tokens (0.5.0-alpha.9)

### D66. Who issues and rotates `state.token`

Answers Q16. `common.schema.json#/$defs/lockedState` (`{token, expiresAt?}`) appears as the `state` of a selection answer and of a run request, and as `locked` on a form and its submit. Two uses exist: **table state** (the selection of a table and the run on it, one token for both) and **locked form values**.

1. **Issuer.** A token is issued only by the backend that owns the table or form, in the answer that carries the locked state (the page, a selection answer, a form load); issuing one stays optional. It MUST be a handle, never the state: at least 128 bits from a CSPRNG, or a reference with a MAC of at least 128 bits under a server-only key that covers its bindings (compared in constant time). It MUST NOT carry selected keys, action parameters, locked values, or an actor, session or record identifier in clear. The schema floor (`minLength: 16`) is unchanged; a 128-bit token is at least 22 base64url characters.
2. **Bindings.** A token MUST be bound to the actor and the login session, to the table or form id, to its use, and for locked form values to the record (`model.key`, or create). The login session is the server's per-login secret: it survives a session-id regeneration and is replaced whenever the authenticated actor changes (sign-in, sign-out, impersonation start or stop, a password change, "log out other sessions"); a plain-JSON client without a session (D24, bearer auth) binds to its credential. A server MUST NOT resolve a token for another actor, login session, table, form, use or record; replacing the login session revokes its tokens, so a token issued to a guest session is never resolvable after sign-in. Stored form values are keyed by form id, actor and record.
3. **Client.** A client MUST treat the token as opaque, return the latest one it received for that table, or that form and record, unchanged, and send it only to that table's or form's own endpoints. It MUST NOT persist it beyond what the Inertia page object itself holds (no `localStorage`, `sessionStorage`, cookie or URL) nor put it in telemetry or error reports. After a refusal (item 8) it MUST NOT resend the request without the token or with an older one; it waits for a new token from a later answer.
4. **Rotation.** A server MAY issue a new token in any answer that carries `state` or `locked`. The previous token SHOULD stay resolvable for a grace period, so a request in flight or a second tab still resolves; a server MAY cap the live tokens per login session, target and use, and a dropped token is refused (item 8). Every live token resolves to the current stored state, not to a snapshot.
5. **Expiry.** `expiresAt`, when sent, is a hint: the instant after which the server no longer resolves the token. The server is authoritative; a client MAY warn the user or reload before that instant. Without `expiresAt` the token lives as long as the stored state.
6. **Order and standing.** The token is not a credential. Session, CSRF, ability and scope checks run first (401, 419, 403, 404; S3 per row). The token is then resolved before any validation of `fields` or `values`, before the lock comparison (Q22, D67) and before any side effect. It is not single-use and not an idempotency key: a replayed run request runs again, under the same checks. A server MUST NOT log the token or put it in a URL, `return`, `Location`, toast or error message.
7. **Absent token.** Unchanged: the server uses its stored state for the table, or for the form, actor and record (S2, Q17); `access/locked-selection` sends no `state`. Where it holds more than one candidate (two create forms of the same form id open in one login session), it refuses as in item 8 instead of picking one.
8. **A token the server cannot resolve** (unknown, malformed, expired, revoked, dropped, or bound elsewhere) is never a reason to trust the request body, and the stored state is left as it is. Every such case MUST get the same status, error key, body and headers, with no early exit on a format or MAC failure:
   - **A run** (`POST {endpoint}/actions/{key}`, a plain-JSON call whose success is `runStarted`) is refused with `422` and `validation-error.schema.json`, the message under the command key (the key convention of D40). It never runs on an empty or other selection. The next selection answer or `meta.selection` carries a new `state`.
   - **A form submit** is refused like a failed save, with the message under one key the server chooses (D27; the renderer shows it in the form-level alert when it matches no field): a page form submitted by an Inertia visit gets the 303 of D20 with the message in `props.errors`, a modal or JSON client gets `422` with `validation-error.schema.json`. Never a 409: a save's 409 is the record conflict of Q22. A modal stays open with the message and offers a reload of the form, as D59 does for a 409; the reload issues a new `locked`.
   - The message SHOULD tell the user to reload the page.

The refusal is a staleness and integrity signal, not access control: access stays with session, ability and scope, and a request without a token gets the stored state as before.

**Behaviour to adopt.** No JSON shape changes and no fixture changes its verdict. Backends that put state into the token (for example a signed blob of selected keys) move it to server storage and bind tokens to login session, use and record; backends that ran on an empty or body-supplied selection for a bad token refuse instead; clients that persisted tokens, or retried without them, stop.

**Why.** S2, S6 and S7 already say the server reads locked values from its own storage, so the token only names that storage. Making it a handle keeps selected keys and locked values out of logs and history; binding it to login session, target, use and record stops a token from being replayed in another session, on another table or on another record, and replacing the login session on every actor change closes session fixation. A bad token is refused rather than run on nothing, because a silent no-op reads as success; reusing the 422 and D20 answers keeps every client on paths it already handles.

## Optimistic lock version (0.5.0-alpha.10)

### D67. `model.version`

Answers open question 2. `updatedAt` has second precision, so two saves within the same second do not conflict. A form `model` MAY now carry `version` (`form.schema.json#/$defs/lockVersion`): an opaque concurrency token chosen by the server, 1 to 128 characters of `[A-Za-z0-9._~-]` (base64url without padding, digits, dots). It is not an HTTP `ETag` and is not sent as `If-Match`.

1. **Which lock.** When the loaded `model` carries `version`, `version` is the lock: an update whose `version` differs from the stored one is a `409`, whatever `updatedAt` says. Without `version` in the model, `updatedAt` is the lock as before (Q22). `updatedAt` stays optional and MAY be absent next to `version`. A create (`POST`, no `model`) sends neither.
2. **A missing lock.** An update of a record whose form was loaded with `version`, arriving without `version`, MUST NOT be applied as an unlocked write: the server answers `409` (it MAY instead compare `updatedAt` when the request carries it, and documents which).
3. **Server.** A server whose records can change more than once per second SHOULD send `version` to clients on 0.5.0-alpha.10 or later; for older clients the lock stays `updatedAt` (the objects are closed). A `version` derived from record content MUST be a keyed MAC under a server-only secret, never a bare or salted hash, whenever any input is hidden or masked for any actor; a per-write counter or a random value per write is RECOMMENDED. Like `updatedAt`, a change of `version` shows that the record changed, and a counter shows how many writes happened.
4. **Client.** A client MUST return the `version` of the loaded `model` unchanged in `saveRequest.version` (and `updatedAt` when the model carried it) and MUST NOT parse or compare it. After a 200 it takes the new lock from `saveResponse.model.version`, or reloads the form before a second save.
5. **Conflict.** `conflictResponse` MAY carry the current `version` next to `updatedAt`; neither carries values (Q22). A client MUST NOT use the lock of a 409 to retry the same values; it reloads the form (D59 item 5) and takes `model.version` from the load. On an Inertia page form a conflict is the 303 of D20 with the message in `props.errors`; the page after the redirect MUST carry the stored values together with the current `version`, never submitted values with a fresh `version`.
6. **Detail pages.** The detail page `model` (D54) gets no `version`: it is informational, and the form opened from the page carries its own lock.

**Behaviour to adopt.** Additive: `version` is a new optional key on `form.schema.json#/$defs/model`, `saveRequest`, `saveResponse.model` and `conflictResponse`; every payload that validated before still validates. Those objects stay closed, so a server sends `version` only to clients on 0.5.0-alpha.10 or later. Fixtures: `form/valid/{model-version,model-version-only}.json`, `form/invalid/model-version-{empty,bad-char,too-long}.json`, `form/defs/saveRequest/{valid/with-version,invalid/version-number}.json`, `form/defs/conflictResponse/{valid/with-version,invalid/version-empty}.json`, `form/defs/saveResponse/valid/updated-with-version.json`. No access case: the case DSL resource declares only an `updatedAt` column.

**Why.** Sub-second precision in `updatedAt` would change the canonical instant format of every payload (breaking); an opaque token leaves `updatedAt` as it is and lets each backend use the lock it already has. Keeping both keys makes the change additive. A keyed MAC or a counter keeps the token from becoming an oracle for values the actor cannot see.

## Breaking batch (0.6.0-alpha.0)

### D68. Numbers, display links, machine checks, partial `errors`, reorder bound

Owner decision (the batch of deferred breaking rules). Answers open questions 10 (the rest), 13, 15, 18, 22 and 23. **Breaking.**

1. **Numbers on the wire (open question 10).** Every figure the wire schemas type is a JSON integer within `common.schema.json#/$defs/safeInteger`; a value with a fractional part travels as a canonical decimal string (`#/$defs/decimal`), money as `money.schema.json` (D19 extended from dashboard stats to the whole contract):
   - `common.schema.json#/$defs/scalar`, option `value`s, `attrs` values, `formRef.fill` values;
   - `table-data.schema.json` cell `v` and its list items; `filter.schema.json` filter values, list items and range `from`/`to` (so `meta.filters` and filter `default`); `reveal.schema.json` `value`; `diff.schema.json` values;
   - `field.schema.json` text `min` and `max` (a safe integer or a decimal string) and `step` (a safe integer of at least 1 or a positive decimal string, `"0.01"`).
   The column, filter or field type gives a string its meaning: a decimal string in a `number` filter or a numeric cell is a number, compared and formatted as one; the schemas accept any string there and enforce the canonical decimal form only on field limits and (by `check:schema`) filter defaults. A client MUST NOT turn a decimal string into a binary float to compare or round it. The values of untyped maps (form `values` and the `values` of save, resolve and validate bodies, component `props`, run `fields`) follow the same rule by this decision, without a schema check: the value of a numeric field is a safe integer or a decimal string. Structural integers (counts, lengths, sizes, depths) are not figures and keep their own bounds. `case-protocol` `effects.db` cells (harness only) are unchanged.
2. **Display links (open question 13).** Links that navigate inside the app are `localHref` (same-origin): breadcrumbs (`common.schema.json#/$defs/breadcrumb`), `page.back` of a form page, the detail page `back`, `back` of `layout.schema.json#/$defs/page`, the layout brand `href` and the dashboard stat card `href`. A menu item leaves the app only with `external: true`: without it `href` is `localHref`, with it any display link (`href`, `https:`, `mailto:`, `tel:` too). Cell links, media URLs, the brand logo and avatars keep `href`: they show data that may point outside (stat `link` values were already `localHref`, D55). A `localHref` also rejects `?query`-only and `#fragment`-only links, `mailto:` and `tel:`, empty or dot segments and percent-escaped `.`, `/` or `\`: a placeholder `#` on a menu item is invalid, and a parent entry without a target of its own is a `group`. An external menu item is a plain `get` anchor (`method` other than `get` is invalid with `external: true`). A server that wants an external target in a narrowed place puts an app page in front of it, as D21 says for notifications.
3. **Machine checks for unique names (open question 15).** `check:schema` rejects a form whose input names repeat (D28: field `name`s plus `<name>_confirmation`), a table whose filter `name`s repeat (D41), and a table whose command `key`s repeat within `buttons.global`, within `buttons.row` or within `actions` (D39), wherever a table appears (page, embedded widget, lazy table answer), and command keys within a detail page's `buttons`. In the case DSL it checks form field names, filter names and command keys per `scope`; DSL filters carry no `options` or `state`, so their defaults are not checked. A renderer that receives a form whose input names repeat still fails closed (D51).
4. **Machine check of filter `default` (open question 18).** `check:schema` rejects a filter whose `default` does not fit it under D36 (a): one of the `options` (exact JSON value; a non-empty list of them for `multiple`), `true`/`false` for a boolean without `options`, a range whose bounds fit the type, otherwise a scalar or non-empty list of the filter's type: numbers as safe integers or decimal strings (item 1), dates as `YYYY-MM-DD`, text and `async_select` values not blank, without control characters, at most 255 characters (D37, D41). A present `options` array, even an empty one, is authoritative.
5. **Reorder bound (open question 22).** `reorderRequest.keys` has `maxItems: 500`; more is a 400 like any body that breaks the definition (D52).
6. **`errors` on partial reloads (open question 23).** `page.schema.json#/$defs/partialProps` requires `errors` (`{}` when there are none). A renderer no longer has to tell an absent `errors` from an unchanged one (D33, D53): a partial answer always carries the current errors. A full visit keeps the SHOULD of D33.

**Breaking.** Payloads that validated against 0.5.0-alpha.10 and are now rejected: a fractional or unsafe JSON number in any place of item 1 (send a decimal string or a safe integer); in a narrowed link of item 2 an external URL, `mailto:`, `tel:`, a `?query`- or `#fragment`-only link (`#` placeholders included) or a dot or encoded-separator segment (use a local page, a `group`, or `external: true` on a menu item); an external menu item with `method: "post"`; a form, table or filter that breaks items 3 or 4 (these were already MUST rules, now checked); a reorder with more than 500 keys; a partial reload without `errors` (`page/valid/partial-data.json` moved to `page/invalid/partial-data-without-errors.json`). Fixtures: `field/valid/text-decimal-limits.json`, `field/invalid/text-{step-fraction,step-negative,step-zero,max-unsafe,min-trailing-zero}.json`, `common/defs/attrs/invalid/{fraction-value,unsafe-integer}.json`, `reveal/{valid/decimal-string,invalid/fraction-number}.json`, `table-data/invalid/{cell-fraction-number,cell-unsafe-integer,filter-fraction-number}.json`, `table/defs/reorderRequest/{valid/order-500-keys,invalid/order-501-keys}.json`, `menu/{valid/external-href-with-flag,invalid/external-href-without-flag}.json`, `common/defs/breadcrumb/{valid/local,invalid/https}.json`, `dashboard/defs/stat/invalid/href-external.json`, `form/invalid/duplicate-input-name.json`, `table/invalid/{duplicate-filter-name,duplicate-global-key}.json`, `filter/{valid/number-default-decimal,invalid/boolean-default-string,invalid/default-outside-options,invalid/number-default-fraction}.json`.

**Why.** Each rule was already the intended behaviour, deferred only because enforcing it rejects payloads that validated before. One downstream app is pinned today, so one breaking release now costs one repin; later it would cost one per adopter. Safe integers and decimal strings remove the typed places where a JavaScript client could silently round a figure. Same-origin navigation links close the open-redirect and phishing surface of server-built chrome while keeping data links (cells, media) free.

## File uploads (0.6.0-alpha.1)

### D69. Upload answer and the value of `file` and `media_gallery`

The draft said only that `POST {endpoint}/upload/{name}` "returns a temporary token" and that the value "holds tokens and kept media ids", without shapes, so neither field could be implemented. Additive; `schema/upload.schema.json` is new, and `file` gains an optional `maxFiles`.

1. **Request.** `POST {endpoint}/upload/{name}`: the form `endpoint`, the field `name` as one segment (D25), a `localHref`. `multipart/form-data` with exactly one part, named `file`, holding one file; one request per file. It is a plain-JSON call under `/_xk/` (D24, `X-Xitekit: 1`) and carries the session's CSRF token like every other non-`GET`. A request with no part, more than one part or a part with another name is a `422` under `<name>`.
2. **Access.** The check is form-level, because the URL carries no record key: session and CSRF first (401, 419), then 404 when the form or the field does not exist for the actor (a field the actor may not see is absent, §6a), 403 when the actor may not save the form or the field is `readonly` or `disabled` for them. The save re-checks everything per record (S3), so a token is not bound to a record. Uploads on a form without an authenticated actor (guest pages) are refused (403) unless the application opts in.
3. **Content.** The server MUST NOT trust the part's `Content-Type` or file name: it detects the type from the content, checks `accept` against the detected type (a `type/subtype` entry, `*` allowed as the subtype, or a `.ext` entry compared case-insensitively with the end of the name), checks `maxSize` and its own limits, and never derives a storage path from the client's name. A refused file is a `422` with `validation-error.schema.json`, always under `<name>` (never `<name>.<index>`: the client maps it to the file it sent). A body too large for the infrastructure MAY be a bare `413`; a throttled call is the `429` of D50. A server SHOULD cap the pending (not yet saved) uploads per login session and field, answering `429` (D50) or `422` under `<name>` beyond the cap. There is no delete call: expiry reclaims abandoned uploads.
4. **Answer.** `201` with `upload.schema.json` (`UploadResponse`): `{token, name?, mime?, size?}`. `name` is a base name (`#/$defs/fileName`: no `/`, `\`, control character or leading dot, at most 255 characters), `mime` the detected type, `size` in bytes. A client treats any `2xx` with a valid body as success. The answer never carries a URL of the temporary file; a client shows a local preview if it wants one.
5. **Token.** `upload.schema.json#/$defs/token`, 22 to 256 characters of `[A-Za-z0-9._~-]`. It follows D66 items 1, 2 and 6 with "upload" as its use: a handle (at least 128 bits from a CSPRNG, or a reference with a MAC of at least 128 bits under a server-only key covering its bindings, compared in constant time; no actor, session, record id or storage path in clear), bound to the actor and the login session, the form id and the field name, not a credential (session, CSRF and ability checks run first), never logged or put in a URL, `Location`, toast or message by the server. It is single-use: consumed atomically by the save that succeeds, so two concurrent saves cannot both attach it; a failed save (`422`, `409`, the `303` of D20, `429`) consumes nothing. Unused tokens expire (the lifetime is the server's; at least as long as the form's login session is RECOMMENDED). A client follows D66 item 3: the token is opaque, sent back unchanged in the field value only, and never persisted beyond the Inertia page object or logged.
6. **Value.** `upload.schema.json#/$defs/value`. An item is `{id}` (`keptMedia`: a stored media that stays attached, one of the field's `existing` ids) or `{token}` (`newUpload`), never both and never a bare string or number. A `file` without `multiple: true` is `null` or one item; a `{token}` there replaces (detaches) the stored media. A `file` with `multiple: true` and a `media_gallery` are a list of items, `[]` when empty (`null` is a `422` under `<name>`), with no item twice and at most `maxFiles` items (kept and new together) when the field has `maxFiles`, never more than 1000. Items are unique by the key the server resolves (`{"id": 7}` and `{"id": "7"}` are the same media); the schema catches only identical JSON. The list is in the user's order: a `sortable` gallery stores it as the media order; elsewhere a server MAY keep it. `required` means a non-`null` value, or at least one item.
7. **Initial value.** Every `{id}` in `values[name]` MUST be one of `existing`, and a server that sends `values[name]` lists every media it wants kept; an explicit value wins over `existing`. When the form has no value for the field, a client starts from the ids of `existing` in its order. A single `file` has at most one `existing` entry. `existing` stays the display data (name, URL, thumbnail, size) of the ids.
8. **Save.** The save request carries the value as above (`form.schema.json` `values` stays untyped). A field absent from the sent `values` leaves its media untouched; a stored media whose id a sent value leaves out is detached (deleting the file is the server's business), and only when the actor may see and edit the field. The server refuses the save with a `422` when an item is malformed, an `{id}` is not one of the record's media of that field, or a token cannot be resolved: under `<name>.<index>` (the index of the item as sent) for a list, under `<name>` for a single file or a list-level problem (too many items, a repeated item, `null`). Every unresolvable token (unknown, malformed, expired, used, or bound elsewhere) gets the same status, key and message, with no early exit on a format or MAC failure (D66 item 8), and a `422` never echoes a token. A create form (no `model`) has no `existing`; its values hold only tokens. `POST {endpoint}/validate` and `/resolve` never consume a token; validate reports the same keys, resolve ignores file items.
9. **After a save.** The save answer is unchanged and carries no new value. After a successful save that does not redirect (a page form that stays, a reused modal), and after a save whose answer was lost, a client drops its file values and reloads the form (the page props, or `GET {endpoint}?key=` of D59) before saving again. On the `303` of D20 (a failed Inertia submit) the server MAY keep the `{token}` items in `values[name]` of the page after the redirect (they are then in the page object, which D66 item 3 allows); a client keeps the display data of its own uploads for the life of the page and shows a `{token}` item it has no data for as an uploaded file without a name.
10. **Readonly, disabled, masked.** A `readonly` or `disabled` file field offers no upload, and its sent value is ignored (§6a.6; nothing is detached). `masked` and `mask` are not defined for `file` and `media_gallery`: a server MUST NOT send them on those fields.
11. **Client checks.** A client SHOULD refuse, before uploading, a file whose type or extension matches no entry of `accept` or whose size is over `maxSize`, and SHOULD stop adding files at `maxFiles` (or after one file without `multiple`). The server checks all of this again; the client checks are a courtesy. On a `413` or a failure without a message the client shows its own error text.
12. **Scope.** Uploads exist for fields of forms with an `endpoint` (page, modal and drawer forms). The parameter `fields` of a bulk command (§3) have no upload endpoint: a server MUST NOT send a `file` or `media_gallery` field there.

**Behaviour to adopt.** Additive: a new schema file, an optional `maxFiles` on `file`, and an answer shape for an endpoint the draft already named; no payload that validated before changes its verdict. Servers answer uploads with `UploadResponse` and accept values in the D69 shape; renderers implement both fields on top of it. Fixtures: `upload/valid/{token,image}.json`; `upload/invalid/` (missing, short or slashed token, a `url`, an unknown key, a traversing or dot name, an uppercase `mime`, a negative or unsafe `size`); `upload/defs/token/` (bounds); `upload/defs/item/` (`kept`, `kept-string-id`, `new`; `both`, `bare-id`, `bare-token`, `empty`); `upload/defs/value/` (`null`, `single`, `empty-list`, `ordered`; `string`, `list-of-ids`, `media-object`, `duplicate-id`, `duplicate-token`, `null-item`); `field/valid/file-multiple.json`, `field/invalid/file-max-files-zero.json`. No access case: the case DSL has no multipart body and no media resource, so neither the upload nor a save that names media can be expressed yet.

**Why.** Objects for both kinds of item keep the value unambiguous whatever the key type (a numeric or string media id never looks like a token), and keep it open for later keys. One file per request keeps progress, failure and retry per file. Reusing D66's handle, binding and refusal rules gives upload tokens the same hygiene as locked-state tokens; binding to login session, form and field makes a copied token useless elsewhere. Treating an absent field as "untouched" and requiring every kept id to be listed means no client or server shortcut can detach media silently.

## Live validation and translatable values (0.6.0-alpha.2)

### D70. The record of a live validation

`validateRequest` was `{values, field}` only, so on an edit form the server could not tell which record the values belong to, and a record-aware rule (a `unique` rule that must ignore the record itself, a rule that compares with the stored value) reported a false error that the save would not. Additive in the schema; like D64 and D67, `validateRequest` stays a closed object, so a renderer sends `key` only to a backend pinned on 0.6.0-alpha.2 or later.

1. **Request.** `validateRequest` gains an optional `key` (`common.schema.json#/$defs/key`). A client sends the form's `model.key`, with the JSON type it received, when the form has a `model`; no `key` for a form that creates. Nothing else of the model travels (no `updatedAt`, `version` or `locked`): a validation never writes. The server resolves `12` and `"12"` exactly as `PUT {endpoint}/{key}` would.
2. **Order.** `400` without `X-Xitekit` (D24), then session and CSRF (`401`, `419`), then the throttle (`429`, D50), then the record: the server loads it through the actor's scope as the modal load (D59) and the save do, scope first (`404` outside it or for an unknown key), then the form's ability (`403`), both with an empty body or `errorBody`. A `key` that is not a valid key (an object, `..`, an unsafe integer) is the same `404` as an unknown key, never a `422` that names it. No rule runs before the record is loaded.
3. **What is validated.** The server validates `field` only when the save of that record by this actor would write it. For a field that is absent for the actor, `masked`, `readonly` or `visible: false`, it answers `{errors: {}}` and runs no rule. Values sent for fields the save would ignore (§6a.6) are replaced by the stored ones before cross-field rules run, so validation is never an oracle for a value the actor cannot see. Locked values (D66) come from the stored state for (form, actor, `key`); when that state is ambiguous, rules that depend on them are skipped, never refused.
4. **Without `key`.** The server behaves as before D70: it authorizes against the form (never the create ability alone), MAY skip record-aware rules, and MUST NOT answer `403` or `404` only because `key` is absent. A form that cannot edit a record (a create-only form, the `auth.*` and profile presets) MUST ignore `key` and load nothing. A server that runs no record-aware rule MAY skip the load; it then answers as without `key`.
5. **Answers.** Unchanged: `200` with `validateResponse`, or `422` with `validation-error.schema.json`. A renderer that gets `403` or `404` from a live validation shows no field error, keeps the form open, and stops live validation for that form; it MAY say once that the record is gone or forbidden.

**Behaviour to adopt.** Renderers send `key` with live validation on edit forms, to peers on 0.6.0-alpha.2 or later; servers that validate live resolve it with the rules above. A request without `key` keeps its meaning. Fixtures: `form/defs/validateRequest/valid/{edit-key,edit-string-key}.json`; `form/defs/validateRequest/invalid/{key-object,key-null,key-dot-dot,key-above-safe,key-empty-string}.json`. No access case: the case DSL has no record-aware validation rule to express the unique-ignores-itself answer.

**Why.** The URL of `/validate` carries no key (unlike `PUT {endpoint}/{key}`), and the body is the only place left. Reusing the scope rules of the load, and validating only what the save would write, keeps a key from being a way to probe records or hidden values. `/resolve` and options requests have the same gap; they are open question 24.

### D71. Translatable values of every field type

`field.schema.json` said a translatable value "becomes `{locale: text}`", which fits text-like fields only, while `translatable` sits on the base of every field type. Additive: no schema shape changes.

1. **Types.** `translatable` is defined for `text` (not a password, hidden or number input, no `confirmation`), `textarea`, `rich_text`, `markdown`, `tags`, `text_list`, `select`, `radio`, `checkbox` and `key_value`. Servers SHOULD NOT mark any other type translatable (`boolean`, `datetime`, `time`, `money`, `phone`, `async_select`, `file`, `media_gallery`, `component`, password, hidden and confirmation inputs).
2. **Value.** An object keyed by the field's `translatable` locales, each holding a value of the field type itself: a string for the text types (as before), a string array for `tags` and `text_list` (D60 per locale), an object for `key_value`, the option value (or values, with `multiple`) for the option types. The server sends every listed locale, with the type's empty value (`""`, `[]`, `{}`, `null`) when it has none. A `masked` translatable field carries its mask string, not an object; a renderer shows it masked as a whole, with no locale switch.
3. **Save.** The server ignores locales in a submitted value that `translatable` does not list and keeps the stored ones; a listed locale absent from the submitted object is left unchanged. A non-object value for a translatable field is a `422` under `<name>`, never stored as one locale or as the whole value. Cleaning, de-duplication and limits (D60's 1000 items, `maxItems`) apply per locale; `required` is the server's per locale, with `""`, `[]` and `{}` empty.
4. **Errors.** Under `<name>.<locale>`; for `tags` and `text_list` an item is `<name>.<locale>.<index>` (D60's `<name>.<index>` per locale). `key_value` errors stay under `<name>.<locale>`, because its keys are not error-key segments. D27 matches all of them to the field.
5. **Renderers.** A renderer edits each locale with the type's own control. A renderer that does not edit a type per locale MUST show the field read-only or unsupported and send the value back unchanged (or omit it); it MUST NOT send a non-object value. Dependent fields (`dependsOn`) depend on the whole value; resolve and validate send it whole, and an options request never sends it in `values[name]` (it is an object, D58), even when the type alone would be a list or a scalar.

**Behaviour to adopt.** Renderers MAY extend per-locale editing to the listed types and MUST keep the floor of item 5; servers store and validate per locale as above. Fixtures: `field/valid/tags-translatable.json`; `form/valid/translatable-tags.json` (`{"en": ["a"], "uk": []}`); `validation-error/valid/translatable-item.json` (`keywords.uk.2`, `title.en-US`).

**Why.** The base schema already allowed `translatable` everywhere; reading the value as "the type's own value per locale" keeps every existing text payload valid and gives the other types one meaning instead of none. The excluded types have no per-locale meaning, or a protocol (uploads, options labels) that is not per locale.

## Several tables on one page (0.6.0-alpha.3)

### D72. Widget state in the page URL

Owner requirement: a page holds several tables with filters, search, sort and pagination, and their state survives a reload, back/forward navigation and a shared link. A dashboard or detail page already holds several lazy table widgets with `features`, but D14 kept their state on the lazy `url` only ("never on the page's query string", open question 7), so it was lost on reload. D72 amends D14 for widgets that opt in. Additive on the wire.

1. **Opt-in.** `dashboard.schema.json#/$defs/tableFeatures` gains `history` (boolean, default `false`). With `history: true` a lazy table widget keeps its state in the page URL; without it nothing changes. `history` on an embedded widget is invalid (`dashboard/invalid/embedded-table-history.json`), like `pagination`, `sort`, `filters` and `search`. A widget with `history` and no other stateful flag on keeps nothing.
2. **Namespace.** The namespace of a widget is its `id` (unique within the page). A namespaced key is the literal string `{id}[`, then the first name of the bare key, then `]`, then the rest of the bare key: `filter[status]` → `orders[filter][status]`, `filter[tag][]` → `orders[filter][tag][]`, `filter[createdAt][from]` → `orders[filter][createdAt][from]`, `sort` → `orders[sort]`, `page`, `perPage`, `search`, `strict` → `orders[page]` and so on, `search[sku]` → `orders[search][sku]`. Keys are flat strings: a client matches the prefix and rewrites keys as strings on the decoded query (`application/x-www-form-urlencoded`, as `URLSearchParams` yields it) and never decodes them into nested objects, so `orders[search]` and `orders[search][sku]` coexist exactly as `search` and `search[sku]` do. Ids may contain `.` and `-`; the `[` after the id keeps `recent[` and `recent.orders[` apart. The bare keys stay the state of the page table of a table page; a table page holds exactly one table, and further tables go on a dashboard or a detail page. An application's own query parameters on such a page MUST NOT start with `{id}[` of a history widget, and a history widget's id MUST NOT be `filter`, `search`, `sort`, `page` or `strict`, whose prefix is a bare table key (backend requirements; no schema rejects them, so no previously valid payload changes its verdict).
3. **Which keys.** Only the keys of the enabled features: `pagination` → `page`, `perPage`; `sort` → `sort`; `filters` → `filter[...]`; `search` → `search`, `search[...]`, `strict`. Selection never goes into the URL (it is server state, Q17), nor does any token (D66) or locked value. A namespaced key that is malformed, names another key, or belongs to a feature that is off is dropped: never sent to any endpoint. Keys of a widget id that is not on the page (an absent widget, a widget the actor may not see, an old link) are never sent anywhere; a renderer MUST leave them in the URL untouched and MUST NOT signal that they matched nothing, so the URL never changes with what the actor may see. A renderer does not judge values or bracket shapes the oracle accepts (`orders[filter][tag][0]` goes out as `filter[tag][0]`); the widget endpoint does.
4. **Restore.** On every render of the page (a full load, a reload, an Inertia visit, back/forward) the renderer reads each history widget's keys from the Inertia page object's `url` (which equals the address bar after the render) and sends them on the widget's first `GET {url}` as bare parameters, in their order, duplicates included. A blank value is kept: it is how a cleared filter default stays cleared (D36, D37). A `403`, `404` or any other failure of that call leaves the URL untouched and shows the widget's ordinary error state, exactly as without parameters.
5. **Write.** The renderer writes a widget's keys only when an answer of that widget arrives, never at the moment of a change. An answer superseded by a newer request of the same widget is discarded, and an answer that arrives after the page was left MUST NOT write to any URL. The written state is the answer's `meta` mapped to bare pairs (D38: a boolean filter `1` / `0`, a list `filter[x][]` per item, a range `filter[x][from]` / `filter[x][to]`, `meta.search.term` → `search` or `search[field]`, `strict=1`) plus the blank forms the renderer keeps under D36 (`filter[x]=` for a cleared default, which `meta.filters` cannot show), in this order: filters in the table's `filters` order, then search, `strict`, `sort`, `page`, `perPage`. A key whose value is the table's own default is left out: `page` 1, `sort` equal to `sort.default`, `strict` off, an empty search, `perPage` equal to `pagination.perPage` or on a table without `perPageOptions`, a filter whose applied value is its `default` (the server applies it anyway when the key is absent), and every parameter reported in `meta.ignored` (D42). The renderer removes every key with the widget's prefix, keeps every other key in its order, and appends the widget's keys. It replaces the current history entry and the Inertia page object's `url` on the client, without a request to the page URL (no push: back leaves the page, and returning to it restores the state). Because the page object's `url` changes, a later "full Inertia visit of the current page URL" (D40, D59 item 6) and a detail page `return` (D54) carry the state; the server matches `return` by path, so the query passes. The page URL is a `localHref` (`maxLength` 2048): when the serialized, percent-encoded path and query after a write would exceed 2048 characters, the renderer removes that widget's keys instead and keeps its state in memory for the life of the page.
6. **Vectors.** `fixtures/widget-query/namespace/case.json` (`kind: "widgetQuery"`, `case.schema.json`) pins the mapping: `read` (page query, widget id, features → the query of the lazy request) and `write` (page query, widget id, features, the widget's state as bare pairs → the new page query). `check:vectors` recomputes them; `check:gates` makes sure a wrong vector fails.
7. **Server.** The page handler ignores namespaced parameters: it never reads them and never answers a 4xx or a `meta.ignored` entry because of them. It MUST echo the page query unchanged (the same pairs, keys and order, as received) in the page object `url` and in every `Location` it builds from `return`: re-serializing a parsed query (nested-array parsers sort keys, turn `[]` into `[0]`, let `orders[search][sku]` overwrite `orders[search]`, or rewrite `.` in a name) breaks the flat-string keys. The widget endpoint applies every rule it already has to the bare parameters (D36–D38, D41, D42, D48): to a plain-JSON client a bad value is a `422` under `filter.x` (or `filter.x.from`, `filter.x.to`). The widget shows those messages in its filter area, as a page table shows D48's `props.errors`, until the user's next change of that widget. It drops every key of each named filter (both bounds of a range) from its state and the URL, sends the blank form `filter[x]=` instead when the filter has a `default`, so the default does not come back (as in D48), and requests once more. *(D74)* On the widget's first request the renderer has no table yet and cannot know which filter has a `default`: it retries without the named parameters, and when that answer shows a named filter with a `default`, it requests once more with that filter's blank form (at most one such extra request). If that request fails too, the widget shows its error state and does not retry by itself. The rest of the page stays usable. A namespaced value is untrusted input exactly like a bare one, and a URL confers nothing: a widget the actor may not see is absent from the page whatever the URL says.

**Behaviour to adopt.** Renderers implement `history` for lazy table widgets (read, write, restore, the 422 retry) and pass the vectors. Servers send `history: true` on widgets whose state should survive a reload, and ignore namespaced parameters on the page URL. Nothing changes for widgets without the flag. `tableFeatures` is closed: a deployment sends `history` only when its renderer is pinned (`spec.lock`) on 0.6.0-alpha.3 or later; the wire carries no renderer version. Fixtures: `dashboard/valid/two-tables-history.json`, `dashboard/invalid/embedded-table-history.json`, `widget-query/namespace/case.json`.

**Why.** The widget id is already unique per page, stable and safe in a query key, so it needs no new name. Flat string keys make the mapping a pure prefix rewrite that every language does the same way, and keep the two `search` forms apart. Opt-in keeps filter values and search terms (often a phone number or an email) out of the address bar, history, shared links and access logs unless the page needs it; nothing that is not already in a page table's URL goes there. Leaving defaults out keeps shared links short and free of values the user never chose. `Referrer-Policy`, links that leave the app and the post-login intended URL are the security chapter's (XIT-153). Replacing the history entry, not pushing one, keeps back meaning "the previous page".

## Child forms and unsaved changes (0.6.0-alpha.4)

### D73. Child forms, the `parent` handle and the unsaved-changes guard

Owner requirement: from a form the user opens a related ("child") form, creates or edits the related record with values passed from the parent, returns to the parent with the record selected, and is asked before a form with changes is closed or left. §5 of the draft named a `parent` query parameter and the `{value, label}` answer; D59 left `parent` out. Additive on the wire.

1. **Where.** A child form is opened from the `create` and `edit` refs of an `async_select` field (§5, D59 item 4 for loading and saving). `select` (static options), form commands and a table's `createForm` inside a form are not child forms. A child form needs nothing of a parent that is not saved yet: a server that cannot offer the child before the parent exists sends no `create` ref (`null`). `fillFrom` and `parent` are invalid on a `formRef` anywhere else (row, toolbar, detail and widget commands, table forms, columns; `check:schema`, `childRefPlacementProblems`); a renderer ignores them there. An `edit` child loads `key` = the field's current value; a renderer offers `edit` only on a field without `multiple` that holds exactly one value; the key is client-chosen, so the server loads it through the actor's scope (`404` outside it) exactly as D59 does for a row key.
2. **Presentation and "back".** A child form opens as a modal or slideover stacked over the parent form (`formRef.mode`, D59 item 4; `page` is shown as `modal`). The parent, a page form or a modal, stays mounted with its values, errors and uploads, so closing the child returns to it unchanged. Page-to-page navigation to a child form and back is not defined: it would need the parent's unsaved values stored across visits. The stack holds the root form and at most **3** child levels: a renderer counts its own stack and MUST NOT open a child from a form at depth 3, whatever the refs say. A server that implements D73 sends a `parent` handle on every `create` / `edit` ref of a field, derives the depth from it (item 4), never from the client, and sends no `create` / `edit` ref on a form loaded at depth 3. Depth bounds the stack a user can build; it is not access control (a child form is still an ordinary form the actor may open on its own, item 5).
3. **Parameters.** `formRef.fill` as in D59, plus `formRef.fillFrom`: child field name → name of a field of the opening form. The client sends each as `fill[<child name>]` with the D58 encoding of the parent field's current value (lists `[]`, booleans `1` / `0`, `null` empty, an object not sent); on the same child name `fillFrom` wins over `fill`. The fill goes into the load query (D59 item 2) and so into access logs, so a `fillFrom` source is key-like: a `select`, `async_select`, `radio`, `checkbox`, `boolean`, `datetime`, `time` or a `text` field with `inputType: "number"`, never masked, `sensitive` or `visible: false`, and a field of the same form (`check:schema`, `childRefProblems`). Free text, personal data, passwords, hidden inputs, files and components never travel as fill. A renderer that receives another source anyway sends nothing for it, and sends nothing for a source that is currently hidden by `displayIf` or whose value is locked by D66. The values are untrusted fill: the server applies its fill allowlist (§6a.6) and its own validation, exactly as for `fill`.
4. **The `parent` handle.** `formRef.parent` (`common.schema.json#/$defs/parentHandle`, 22 to 256 characters of `[A-Za-z0-9._~-]`) is issued by the server that builds the opening form, one per `create` / `edit` ref. It follows D66 items 1, 2, 5 and 6 with "child" as its use, except the order of checks (item 5 here) and rotation (no rotation; the lifetime below), and with "form" of D66 item 2 meaning both the parent and the child form: a handle, never the context in clear; bound to the actor and the login session, the parent form id, the field name, the ref (`create` or `edit`), the child form id (the ref's `form`), the parent record (`model.key`) or, for a parent that creates, that one load of the parent form (a fresh handle per load, so two create forms open at once never share one), and the child's depth (the parent's own depth plus 1; a root form has depth 0). The server keeps that context on its side. For `edit` the handle does not bind the edited key; scope decides (item 1). A server MUST refuse (item 7) a handle presented to an endpoint of any form other than the child form it names. **Lifetime:** a handle stays resolvable as long as the login session lives and the parent record exists; it is never rotated and never evicted by a cap, because the parent's unsaved values could not survive a reload to get a new one. A server therefore makes it self-contained (a reference with a MAC over its bindings and a per-load nonce, or storage without a per-session cap) and revokes it only with the login session. A `/resolve` answer that patches a field with `create` / `edit` repeats the same handle or omits it, and the renderer keeps the handle it got with the load. A client MUST NOT persist the handle beyond what the Inertia page object or the loaded form itself holds (no `localStorage`, `sessionStorage`, cookie or URL) nor log it or put it in telemetry; a page form's handles are in the page object and so in the browser history, which the security chapter covers.
5. **Transport.** The client sends the handle in the request header `X-Xitekit-Parent` on every call to the child form's own endpoints (the load `GET`, options, resolve, validate, generate (D81), upload and the save), and never in a query, body, `return` or `Location`, on an Inertia visit, or to any other URL. The upload call is multipart, so the header is its only carrier. Servers and proxies MUST NOT log `X-Xitekit-Parent`, and both sides put it on the redaction lists of error reporters and tracing. Answers to calls that carry it MUST carry `Cache-Control: no-store`, so no cache keeps a parent-scoped answer. A child form without a handle (the ref has none) works standalone, as before. Order: `400` without `X-Xitekit` (D24), session and CSRF (`401`, `419`), the throttle (`429`, D50; a refused handle counts toward it), the child form's ability (`403`), then the handle, then the parent: the actor's ability for the parent form and, when the handle names a parent record, that record through the actor's scope, re-checked on every call (a parent the actor can no longer reach makes the handle unresolvable, item 7), then the child record by `key` through the scope (`404`), then validation and side effects; nothing is written before the handle and the parent are checked. The handle is not a credential: it narrows what the child may do and never widens it.
6. **What the handle gives the server.** Identity context only: parent form, field, ref, parent record or create instance, and depth. A server MAY use it to scope the child (fill a value from the parent record on its side, restrict options, bind the created record to the parent record) and MAY refuse a child form that is meaningful only with a parent when the header is absent (`404`). Values of the parent's unsaved state come only through `fill`, and the server treats them as untrusted.
7. **A handle the server cannot resolve** (unknown, malformed, over-long or of another alphabet, a repeated header, expired, revoked, bound elsewhere, presented to another form, a `create` handle on a load with `key` or on `PUT {endpoint}/{key}`, an `edit` handle on a load without `key` or on `POST {endpoint}`, a parent form or record the actor can no longer reach, at the depth limit) gets one uniform answer per call type, with the same body and headers whatever the cause, with no early exit on a format or MAC failure (D66 item 8): the load, options, resolve, validate, generate (D81) and upload answer `404` with an empty body or `errorBody`, the save `422` with the message under one key the server chooses (D27: the form alert), never a `409`. The renderer shows a failed load as D59 item 3 does and opens nothing; after a refused save it keeps the child open with the message and offers to close it. After a refusal the client MUST NOT repeat the call without the header (D66 item 3): a child is never silently downgraded to a standalone form.
8. **The answer back.** A successful save of a child (a save that carries `X-Xitekit-Parent`) MUST answer `saveResponse.model` with `key` and `label`. An answer without `model` (a child opened from a ref without a handle, an older server) leaves the parent field unchanged. For a `create` child the parent field takes `model.key` as its value (single) or adds it once (`multiple`; compared by `String(key)`), with `model.label` as its label; for an `edit` child it updates the label of the edited value only when `String(model.key)` equals the edited value, and ignores the answer otherwise. The label is plain text, shown escaped. Then the parent resolves its dependent fields as after a user change (`/resolve` with `changed` = the field, when the field is a `dependsOn` source). A parent field that became `disabled`, `readonly` or masked meanwhile is left unchanged. The child's `redirect` is ignored, and the child's `message` is shown as a toast. The parent's own save re-validates the value against the field's options source and the actor's scope: a key is never trusted because a child returned it. A cancelled child changes nothing; a child saved and then the parent cancelled leaves the child record stored (the child save is its own transaction).
9. **Dirty.** A form is dirty when the canonical JSON of its current values differs from the values it was loaded with (after the last successful save that kept it open, those values), over the fields the user can change (not `readonly`, `disabled`, masked, locked by D66, or a hidden input), or when an upload of D69 is pending or not yet saved. A form whose save is in flight is not asked about until the answer.
10. **Closing a modal.** With `modal.confirmDirtyClose: true` (default `false`, unchanged) closing a dirty modal form (escape, click away, the close control, cancel) asks with `ui.state.unsaved_changes` and the actions `ui.action.stay` and `ui.action.leave`. In a stack only the top form can be closed by the user; a child that is dirty asks with its own options.
11. **Leaving a page.** `form.page.confirmDirtyLeave` (default `true` for a page form, `profile.*` presets included; ignored, and never guarded, on an `auth.*` preset; `false` turns it off) guards a page form and every form stacked on it:
    - an in-app Inertia visit away from the page asks with `ui.state.unsaved_changes`, `ui.action.stay`, `ui.action.leave`, and is cancelled on "stay";
    - closing the tab, a reload or a visit outside the app gets the browser's own `beforeunload` prompt (its text cannot be set);
    - back/forward through the history is guarded where the platform allows it; a renderer MAY let it pass;
    - not guarded: the navigation of the form's own successful save (`redirect`, `redirectAfterSave`, the `303` of D20), the session-expiry handling of `401` and `419`, the asset-version reload of D30, and a reload the user chose after a `409` or a refusal (D59 item 5, D66 item 8). The renderer disarms the guard before an exempt navigation starts, since a hard load or its own visit would otherwise trigger `beforeunload` or the visit hook. Partial reloads and prefetches of the same page are not leaving it.
    - A modal stack with a dirty form on a page that is not a page form (a table, dashboard or detail page) is guarded the same way when the top form has `confirmDirtyClose: true`.

**Behaviour to adopt.** Servers issue a `parent` handle per `create` / `edit` ref, resolve it from `X-Xitekit-Parent` in the order of item 5, answer `saveResponse.model` on child saves, omit refs at depth 3, and send `fillFrom`, `parent` and `confirmDirtyLeave` only to renderers pinned (`spec.lock`) on 0.6.0-alpha.4 or later (`formRef` and the form `page` are closed objects). Every existing page form becomes guarded by default once its renderer adopts D73 (`confirmDirtyLeave` defaults to `true`), with no payload change. Renderers stack child forms, send `fillFrom` values as fill and the handle as a header, take the answer back into the parent field, cap the depth, and implement the guard. Fixtures: `common/defs/formRef/valid/child-ref.json`, `common/defs/formRef/invalid/{parent-short,parent-slash,fill-from-empty,fill-from-bad-name}.json`, `common/defs/parentHandle/` (22 and 256 characters valid, 21 invalid), `command/invalid/row-modal-parent.json`, `form/valid/{child-create-ref,child-fill-from-number,page-confirm-dirty-leave}.json`, `form/invalid/child-fill-from-{unknown,password,hidden,masked,sensitive,invisible,text,textarea,file,media,component}.json`, `form/invalid/page-confirm-dirty-leave-string.json`, `page/invalid/form-child-fill-from-unknown.json`. New dictionary keys `ui.action.leave`, `ui.action.stay`. No access case: the case DSL has no nested form.

**Why.** A modal stack keeps the parent's unsaved values without storing them anywhere, which is what makes "back" lossless; only the mapped, key-like values the server asked for travel, as fill. A server-issued handle lets the child's server bind the child to its parent context without trusting a key the client could change; a header keeps it out of URLs and logs, and D66's hygiene rules already cover tokens of this kind. Splitting identity (from the handle) from values (untrusted fill) keeps the parent's unsaved state from becoming a way around validation. A fixed depth keeps stacks usable.

## Security model (0.6.0-alpha.5)

### D74. Security model chapter, a secret shown once, serialized widget queries

Owner requirement: the UI goes to a client cabinet used by ordinary end users; protection against key leaks and access checks must be rock-solid and live in the contract, so every backend and renderer gets them by default. Additive on the wire.

1. **`docs/security.md`** is the normative security chapter: principles (the server decides, absent not hidden, deny by default, handles not state, one answer per refusal, no secret leaves the server unasked), authentication and session, the authorization checks of every endpoint (pages and partial reloads, table data, lazy widgets, selection, commands, run progress and its channel, reorder, reveal, form load, options, resolve, validate, save, upload, child forms, media and file URLs, links, palette, notifications, locale switch, menu), what the wire never carries, a secret shown once, response headers, browser history, renderer duties, and what conformance checks today. It collects §6a, §8.3 and the decisions, and adds the rules below.
2. **New rules** (servers and renderers; no schema rejects a payload that validated before):
   - `401` always means "no valid session"; a failed sign-in or preset submit is a `422` or the `303` of D20 (D22), never `401`.
   - Every authenticated page and `/_xk/` answer carries `Cache-Control: no-store` (lazy stats keep D56's `private, max-age`), `Referrer-Policy: same-origin` (at least `strict-origin-when-cross-origin`), `X-Content-Type-Options: nosniff` and a CSP baseline (`default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` or `'self'`).
   - Servers MUST set the Inertia page keys `encryptHistory: true` on every authenticated page and `clearHistory: true` on the first page after an actor change, and sign-in and sign-out end in a full page load: Inertia restores pages from `history.state` without a request, so `no-store` alone does not protect a shared browser. The envelope already allows both keys (`page/valid/encrypted-history.json`).
   - CORS: no foreign origin is allowed, with or without credentials, and `X-Xitekit`, `X-Xitekit-Parent` and `X-Inertia` are never allowed cross-origin. CSP `script-src` has neither `'unsafe-inline'` nor `'unsafe-eval'`; `frame-ancestors` is sent as a header.
   - No existence oracles: uniqueness rules count only the actor's scope (or answer alike), a key outside the scope gets the error of an unknown key, and the `auth.*` presets answer known and unknown accounts alike.
   - Uploaded files are served with `nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`; only raster images are shown inline, SVG never from the app's origin.
   - A lazy stat cached with `private, max-age` (D56) also carries `Vary: Cookie` or an actor-specific URL; sign-out sends `Clear-Site-Data: "cache"`.
   - A column or field that holds a secret is never filterable, searchable, sortable or a `fillFrom` source, masked or not; a password, masked or `sensitive` field is never a `dependsOn` source, because dependency values travel in the options query (D58). Renderers drop such values from queries even when a server declares them. A machine check would reject payloads that validated before, so it waits for the next breaking batch (open question 25).
   - Media and file URLs are served by an endpoint that checks session and scope; signed URLs are a named exception (minutes, bound to object and actor or login session, never logged, `Referrer-Policy: no-referrer`).
   - Run progress and its broadcast channel are authorized for the actor and login session that started the run (`runId` at least 128 bits); the notifications channel is private per actor and closed on every actor change.
3. **A secret shown once.** `form.schema.json#/$defs/saveResponse` gains an optional `secret` `{label, value}` (`value`: 1 to 4096 printable ASCII characters without spaces): a secret the save created (an API key, a signing secret). It travels only in the JSON answer of a modal, drawer or other plain-JSON save, with `Cache-Control: no-store`; never in Inertia props, `xk.notify`, a flash, a `redirect`, a toast, a log or an error body, and never again after this answer (the server keeps a hash when it only verifies the secret, otherwise encrypts it at rest). A page form submitted by an Inertia visit never gets one, so a form that creates such a record is a modal or drawer. The renderer shows it once in a dialog with a copy control and the new dictionary key `ui.secret.notice`, keeps it only in memory, never in storage, history, the URL or telemetry, and drops it when the dialog closes, which only an explicit control does; with a `redirect` in the same answer it follows the redirect after the dialog closes, and for a child form (D73) the dialog shows before the answer goes back. A save whose answer was lost is never resent automatically. One secret per answer, printable ASCII without spaces (open question 26 for multi-line secrets).
4. **Serialized widget queries (amends D72).** A renderer serializes the page query with the WHATWG `application/x-www-form-urlencoded` serializer (as `URLSearchParams.toString()`): every key and value is percent-encoded, so a key or value holding `&`, `=`, `#`, `%`, `+` or a space never injects or splits a parameter. The `widgetQuery` case gains the op `serialize` (pairs → query string) and vectors with such keys and values, and non-ASCII text. D72 item 7 gains the first-request rule for a `422` (no table yet, so the blank-form request comes after the retry). For the options and load queries of D58 and D59, which send bracketed names literally, a server treats literal and percent-encoded brackets as the same key.
5. **Conformance.** The chapter lists what `check:schema` and `check:cases` (`leaks`) enforce today and what is still a review item (run progress and channels, options scoping, resolve and validate oracles, upload and media access, child-form handles, palette and notifications scope, headers, the one-time secret). They are tracked as SEC-1 to SEC-3 in `docs/backlog.md`.

**Behaviour to adopt.** Servers send the headers of item 2 and the history keys, answer `401` only without a valid session, serve media through checked or signed URLs, authorize run channels, never declare secret or sensitive values as filter, search, sort, `fillFrom` or `dependsOn` sources, and send a created secret only as `saveResponse.secret`, to renderers pinned on 0.6.0-alpha.5 or later (`saveResponse` is closed). Renderers show `secret` once as item 3 says, serialize page queries as item 4 says and pass the new vectors, apply D72's first-request rule, and drop secret values from queries. Fixtures: `form/defs/saveResponse/valid/created-secret.json`, `form/defs/saveResponse/invalid/{secret-without-value,secret-with-space}.json`, `page/valid/encrypted-history.json`, three new vectors in `widget-query/namespace/case.json`.

**Why.** The rules were spread over §6a, §8.3 and twenty decisions; an implementer of a new backend or a migrating application needs one checklist, and a reviewer needs one place to point at. A created secret has to reach the user once, and every Inertia channel ends in the page HTML or the browser history, so only a plain-JSON answer qualifies. Percent-encoding every key closes the injection a renderer found when a bracketed key held `&`.

## Live menu badges (0.6.0-alpha.6)

### D75. Menu badge counts through the notifications poll

Second part of XIT-153: menu badges (new orders, pending reviews) update without a full reload. `xk.menu` carries badges computed when the page was built, and a page stays open for hours. Additive.

1. **Carrier.** The answer of `GET /_xk/notifications` (§8.9, `notifications.schema.json`) gains an optional `menuBadges`: an object whose keys are `id`s of `item` and `group` entries of the actor's current menu, at any depth (an entry is addressed by its own id, not a path; a key naming a divider, a topbar entry or nothing is ignored), and whose values are a badge (`common.schema.json#/$defs/badge`, `{text, color?}`; any short text, `12`, `99+`, `new`) or `null` (no badge), at most 200 keys. Every answer that carries `menuBadges` carries every badge the server computes live: an absent id keeps the badge the page was built with, `null` removes it. Answers of later pages (`?page=2`) MAY carry it; the renderer applies the answer of the most recent request.
2. **No new timer.** Badges ride only on the poll the renderer already runs to show notifications: `layout.kind: "app"`, notifications shown, `xk.notifications` present (D65). A renderer never starts a poll for badges alone; in `guest` and `auth` layouts it neither polls nor applies `menuBadges`. With a notifications channel, an event makes the renderer refetch page 1 of `GET /_xk/notifications` (at most one request per event), which carries `menuBadges`; nothing new travels on the socket. This keeps D56's no-hammering rule and leaves widget refresh (open question 5) open.
3. **Renderer.** It applies `menuBadges` to the menu it shows: every entry with a listed id gets the badge (menu ids are expected to be unique across the tree; the schema does not check it yet), text rendered escaped and color a token, `null` removes it, an unknown id is ignored. The next page visit's `xk.menu` replaces everything. It discards an answer whose request started before the last full visit or before a change of `xk.user`, aborts a pending poll on sign-out, and treats `401`, `403` or `419` on the poll as "clear the live badges". It announces changes to assistive technology at most once per poll.
4. **Server.** It computes each badge inside the actor's scope, like `meta.total`, and only for entries of the actor's menu; an entry the actor may not see, or no longer may see, is never named (its last shown badge then stays until the next visit, which drops the entry). Counts SHOULD be cached per actor for at least `pollMs`, since several tabs poll; an expensive count is left out and keeps its built badge. The answer carries `Cache-Control: no-store` (D74).

**Behaviour to adopt.** Servers MAY add `menuBadges` to the notifications answer, only when the deployment pins its renderer (`spec.lock`) on 0.6.0-alpha.6 or later: the answer is closed, so an older validating renderer rejects it whole. Renderers apply it as item 3 says. Fixtures: `notifications/valid/page-menu-badges{,-empty}.json`, `notifications/invalid/menu-badge-{empty-text,bad-id,number,css-color,extra-key}.json`, `notifications/invalid/menu-badges-201-keys.json`.

**Why.** Wherever notifications are shown, their poll already runs at a rate the server chose, so badges add no request; a map keyed by menu id keeps the payload small, and sending every live badge each time keeps the poll stateless.

## Two-factor authentication (0.6.0-alpha.7)

### D76. TOTP two-factor: the sign-in challenge, recovery codes and the profile settings

Owner requirement (XIT-164): two-factor authentication with an authenticator app (TOTP, RFC 6238) and recovery codes, secure by default in the core so every backend and renderer gets the same flow. `auth.twofactor` existed only as a preset name with a `code` field; this decision defines the flow around it and adds the settings page. Additive on the wire, with one deliberate tightening: `check:schema` now rejects a `code` or `recovery_code` echoed in `values` of an `auth.twofactor` form (item 2), which no conforming server sent.

1. **Boundary.** xitekit defines the wire contract, the flows, the renderer duties and the server-side primitives a backend library ships: TOTP verification (item 6), recovery-code generation, hashing and single-use consumption, the `otpauth://` URI builder, the pending-challenge and pending-setup state in the session, remember-device tokens, the throttles and the guard that confines a session that must enroll. The application owns storage and policy: where the encrypted TOTP secret, the recovery-code hashes, the last accepted time step and the remember-device token hashes live; who must use two-factor and from when (all actors, a role, a tenant setting) and how long a grace period is; whether remember-device is offered and for how long; the issuer name; audit records and notifications (enabled, disabled, recovery code used, codes regenerated, lockout); and an administrator's reset of another actor's two-factor. A backend library MUST NOT hard-code any of that policy and MUST make the safe default the easy one (no remember-device unless the app turns it on).
2. **Sign-in challenge (`auth.twofactor`).** The login step checks the password first, exactly as without two-factor (D74 enumeration rules unchanged). When the password is correct and the actor has confirmed two-factor and no valid remember-device token (item 5), the server does **not** sign the actor in: it regenerates the session id, stores a pending challenge server-side under an opaque id in the guest session (actor, the `remember` choice of the login form, issue time, failed attempts, and a version of the actor's credentials that changes when the password changes or is reset and when two-factor is enabled, disabled or reset, but not when a recovery code is consumed or a TOTP step accepted, so parallel challenges do not invalidate each other; a client-side session store MUST NOT hold the attempt counter, so a replayed cookie cannot reset it) and redirects to the application's challenge page (`auth.schema.json#/$defs/response` to a JSON client, a 303 to an Inertia visit). The challenge page and `POST /_xk/auth/two-factor` (or the form's `endpoint`) work only with a live pending challenge; without one the page redirects to the login page and a submit answers like an expired challenge (below). The challenge page shows nothing about the account (no name, email or avatar). Rules:
   - **Fields.** `code` (TOTP, `autocomplete: "one-time-code"`) and, when recovery codes exist, `recovery_code` (`autocomplete: "off"`); optionally `remember_device` (checkbox) when the app offers it (item 5). A renderer that receives both `code` and `recovery_code` shows one at a time with a toggle link (`auth.twofactor.use_recovery`, `auth.twofactor.use_code`), starting with `code`, and sends the hidden one as `""`; while the recovery input is shown it hides `remember_device` and sends it as `false`, and the server ignores it on a recovery-code submit (item 5). A submit with both or neither non-empty is a `422` under `code`. Labels come from `auth.field.code`, `auth.field.recovery_code` and `auth.field.remember_device`.
   - **Answers.** A wrong, reused or malformed code is a `422` (Inertia: the 303 of D20) under the submitted field's key with one message for every cause. The server never echoes `code` or `recovery_code` in `values` (`check:schema`, as passwords in D20). Success first re-checks the actor (still active, credentials version unchanged; otherwise the challenge is discarded and the answer is the expired one), records the accepted TOTP step (item 6), then signs the actor in: a new session id and a new login session (D66 item 2), the login form's `remember` applied only now, `clearHistory` and a full page load to the intended URL (D74, §2 and §7 of `docs/security.md`).
   - **Lifetime and attempts.** A challenge lives at most 15 minutes (5 RECOMMENDED) and allows at most 5 failed submits; the fifth failure answers like the others and discards the challenge, and the next submit or page load goes back to the login page with a message under `email`. An expired or discarded challenge answers an Inertia submit with a 303 to the login page, a JSON client with `422` under `code`.
   - **Per-actor throttle (MUST).** One server-side counter per actor counts every failed second-factor code: on the challenge, on `confirm` and on `code` re-authentication of the settings actions (item 3). At most 10 failures per 15 minutes; beyond that every second-factor check of the actor is refused until the window passes, and repeated lockouts SHOULD lengthen it. It is counted per actor, never only per address or session, so signing in again or opening parallel challenges buys no extra guesses. It answers as D26 and D50 say (the message under `email` on the challenge, shown in the form alert, D27; `429` with `Retry-After` to a JSON client). The login step behaves the same whether or not the actor is locked (a correct password still opens a challenge), so the lock never confirms a password; the lock is reported only on the challenge. The backend library offers a lockout hook so the application notifies the actor. *Clarified by D91 item 6:* a sliding count, and a check refused by the lock does not count.
   - **No bypass.** No other path signs a two-factor actor in without the second factor: a password reset ends at the login page (or in the challenge), never in a signed-in session; a remember-me cookie is issued only after the challenge passed; email verification, invitation acceptance and registration never sign in an actor who has two-factor. Signing in through an external identity provider (a `links` target, SSO) is application policy and is audited. Issuing a credential (a bearer token, an API key) against a password requires the second factor as a sign-in does. Impersonation by an administrator is application policy and is audited.
3. **Settings (`profile.twofactor`, new preset).** A page form with `preset: "profile.twofactor"`, `endpoint` under `/_xk/profile/` (for example `/_xk/profile/two-factor`), at least one re-authentication field, and the new key `twoFactor` (`form.schema.json#/$defs/twoFactorState`, required on this preset and invalid on every other form): `{status: "disabled" | "enabled", actions, recoveryCodesLeft?}`. `actions` lists what the actor may do now: `enable` when disabled; `disable` and `regenerate` when enabled. An action the policy forbids is absent (an actor who must use two-factor gets no `disable`). The renderer shows the status (`auth.profile.twofactor.enabled` / `.disabled`), `recoveryCodesLeft` (`auth.profile.twofactor.recovery_left`, a warning `auth.profile.twofactor.recovery_low` at 3 or fewer), the form's fields, and one button per listed action. There is no generic submit on this preset (`submit` is ignored); every action is a plain-JSON call with `X-Xitekit: 1` and CSRF, never an Inertia visit, because its answers carry secrets (D74 §5). This is an exception to D22 for these four endpoints: they refuse a request with `X-Inertia` or without `X-Xitekit` with `400` (D24) and never answer with a redirect or a flash. **The server enforces `actions`:** on every call it recomputes the actor's state and policy and refuses, with `403` and `common.schema.json#/$defs/errorBody` and no state change, an action that would not be listed now (`enable` while enabled, `disable` or `recovery-codes` while disabled, `disable` for an actor the policy requires to use two-factor; *clarified by D91 item 6:* `confirm` while enabled answers 403 or 409):
   - `POST {endpoint}/enable` with the form's `{values}` → `{setup: {secret, otpauthUri}}`. The server creates a pending setup bound to the actor and the login session (at most 15 minutes, at most 5 failed confirms; a new `enable` replaces it) and does not turn two-factor on. The renderer draws the QR code **locally** from `otpauthUri` (no network request, no remote QR service, no image URL), shows `secret` for manual entry (`auth.profile.twofactor.manual_key`, grouped by four characters), the hint `auth.profile.twofactor.scan`, and a `code` input it builds itself (label `auth.field.code`, `autocomplete: "one-time-code"`), and keeps the setup only in memory until the step closes. If the `secret` parameter of `otpauthUri` differs from `secret`, it shows an error and no QR code.
   - `POST {endpoint}/confirm` with `{values: {code}}` → `{recoveryCodes: [...]}`. The server checks the code against the pending secret (item 6), turns two-factor on, issues a fresh set of recovery codes (item 4), discards the pending setup. It records the accepted TOTP step (item 6), so the same code cannot be replayed at a challenge. It revokes every remember-device token of the actor and MUST end the actor's other login sessions (they never passed the second factor). A wrong code is a `422` under `code` and counts toward the per-actor throttle; a missing, expired or exhausted setup is a `409` with `errorBody`, and the renderer goes back to the first step.
   - `POST {endpoint}/recovery-codes` with the form's `{values}` → `{recoveryCodes: [...]}`: a new set replaces the old one, and every old code stops working.
   - `POST {endpoint}/disable` with the form's `{values}` → `{status: "disabled"}`: the secret, the recovery codes, the pending setup and every remember-device token of the actor are deleted.
   - **Re-authentication.** `enable`, `recovery-codes` and `disable` check the form's fields every time: `current_password` by default (`autocomplete: "current-password"`); an app whose actors have no password re-authenticates with `code` (a TOTP or recovery code) on `disable` and `recovery-codes`, and passwordless enrollment is open question 27. A `profile.twofactor` form without a current-password input or a `code` field is invalid, and so is a disabled one without a current-password input (no code exists before enrollment), and its endpoint is under `/_xk/profile/` (`check:schema`). Failures are `422` under the field; password failures are throttled per actor as `profile.password` is (D50), code failures by the per-actor throttle of item 2; a throttled call answers `429` with `Retry-After` (D26).
   - **Showing codes.** `recoveryCodes` is shown once, like `saveResponse.secret` (D74 §5): a dialog with the codes as text, `auth.profile.twofactor.recovery_notice`, a copy control and a download control that builds a plain-text file in the browser (`auth.profile.twofactor.download`; the file is the user's explicit choice and is never uploaded or stored by the renderer), closed only by an explicit control, kept in memory only, never in storage, history, the URL or telemetry. After the dialog closes, and after `{status: "disabled"}`, the renderer reloads the current page (a full Inertia visit) to show the new state. `disable` asks first (`auth.profile.twofactor.disable_confirm`). A lost answer is never resent automatically.
   - **Answers** are `auth.schema.json#/$defs/twoFactorResponse` with `Cache-Control: no-store`: exactly one of `setup`, `recoveryCodes` or `status: "disabled"`. The QR code is drawn as inline SVG or canvas and the download built from a `Blob`, so the CSP baseline of D74 needs no `data:`, `blob:` or remote source for them. After a successful `enable` confirm, `disable` or `recovery-codes` the server SHOULD notify the actor through the application's channel.
4. **Recovery codes.** 8 to 16 codes per set (10 RECOMMENDED), each from a CSPRNG with at least 50 bits of entropy: at least 10 letters or digits in hyphen-separated groups of at least 4, at most 64 characters (`k7m2q-x9p4t`), unique after normalization; `check:schema` also rejects a code without both letters and digits or made of one repeated character, but the entropy itself is review-only. The server keeps only hashes (a password hash, or HMAC-SHA-256 with a server key), compares in constant time, ignores case, spaces and hyphens on input when its alphabet allows, and consumes a code atomically (two concurrent submits of one code never both succeed). A used code never works again. A renderer never pre-fills, stores or logs one.
5. **Remember device (optional, app policy).** When the app offers it and the challenge passes with `remember_device` checked, the server sets a separate cookie holding an opaque token (at least 128 bits from a CSPRNG, stored only as a hash, bound to the actor, `Secure`, `HttpOnly`, `SameSite=Lax` or `Strict`, path `/`, lifetime chosen by the app, 30 days at most RECOMMENDED). It is never issued when the challenge passed with a recovery code (a stolen code must not buy a lasting bypass). It is evaluated only after the password is verified and gives no other answer of its own, so it is no validity oracle; a login with the right password and a valid token skips only the challenge. A `__Host-` cookie name prefix is RECOMMENDED. Tokens are revoked when two-factor is disabled or re-enabled, recovery codes are regenerated, the password changes or is reset, the actor logs out other sessions, and on an administrator reset; the app SHOULD show and let the actor revoke trusted devices. The token is never in props, URLs or logs and never readable by scripts. Without app opt-in the field is absent and nothing is remembered.
6. **TOTP verification.** RFC 6238 with HMAC-SHA1, 6 digits and a 30-second step as the default (what authenticator apps support; an app may choose SHA256 or 8 digits and state them in the URI). The secret has at least 160 bits from a CSPRNG and is stored encrypted at rest. A code is accepted for the steps `t-1`, `t` and `t+1` only; each actor's last accepted step is stored, and a code for a step at or before it is refused (no replay, also across sessions), updated atomically with the acceptance. Input is digits only after removing spaces; comparison is constant time.
7. **Enforcement (app policy, core guard).** When the policy requires two-factor and the actor has none, the signed-in session is confined: every authenticated route of the application (pages, `/_xk/` calls, the app's own JSON routes, broadcast channel authorization, the notifications poll, media and file endpoints) is refused except the `profile.twofactor` page and its endpoints, sign-out and the locale switch; pages redirect to the `profile.twofactor` page, other calls answer `403` with `errorBody`, until the confirm succeeds. A backend library ships this guard; the app decides when it applies.
8. **Secrets.** The TOTP secret and `otpauthUri` travel only in the `setup` answer, recovery codes only in the `recoveryCodes` answer, both once; nothing about them is in page props, shared props, `xk.user`, URLs, flashes, `xk.notify`, logs, telemetry or error bodies, and `twoFactorState` carries no secret (`check:schema`: closed object; no one-time input, `code`, `recovery_code` or any `one-time-code` field, carries a value in `values` of a two-factor preset form). Request bodies of the challenge endpoint and of `{endpoint}/*` of the `profile.twofactor` form are never logged (§4 of `docs/security.md`). Every answer of those endpoints and the challenge page carries `Cache-Control: no-store`.
9. **Review-only.** Not machine-checked: `autocomplete` of the challenge fields, no account data in the challenge page's `title`, the challenge lifetime, attempts, throttle, replay and no-bypass rules; they are SEC-1 cases in `docs/backlog.md`. *Amended by D91:* the lifetime, attempts, throttle, replay, no-bypass, `actions` and enrollment-guard rules are now the required access cases `access/two-factor-*`.
10. **Out of scope.** WebAuthn and passkeys, passwordless enrollment, codes by SMS, email or messenger, and push approval are not defined (open question 27); an app that adds one does it with its own fields on these presets and its own endpoints until a decision covers it.

**Behaviour to adopt.** Backend libraries ship the primitives of items 1, 4, 5 and 6, the challenge and setup state, the throttles and the guard of item 7, and send `profile.twofactor` and `twoFactor` only to renderers pinned on 0.6.0-alpha.7 or later (the preset enum and the form are closed). Renderers implement the challenge toggle, the settings flow with a local QR code, the one-time codes dialog and the reload. Applications store the secret encrypted and the codes hashed, decide the policy, audit and notify. Fixtures: `auth/valid/{twofactor-recovery-remember,profile-twofactor-disabled,profile-twofactor-enabled,profile-twofactor-required}.json`, `auth/valid/profile-twofactor-code-reauth.json`, `auth/invalid/{twofactor-code-value,twofactor-recovery-code-value,profile-twofactor-*,twofactor-state-on-other-preset}.json`, `auth/defs/twoFactorResponse/{valid,invalid}/`.

**Why.** Two-factor is the same everywhere a xitekit UI runs in front of end users, so its flow, its answers and its traps (a secret in the Inertia history, a code echoed back, a reset or remember-me path that skips the second factor, an unthrottled challenge, a replayed code) are fixed once in the core. Storage and who must use it differ per application, so they stay there. The setup and the codes are secrets created for the user, so they follow D74's shown-once rule and use plain-JSON calls; the sign-in challenge carries no secret back and stays an ordinary preset form.

## Detail blocks (0.6.0-alpha.8)

### D77. Detail pages built from typed blocks, header status and meta

Owner requirement (XIT-168): record pages are assembled from standard reusable blocks, quickly and uniformly. Proposal from the renderer side, decided here. Additive.

1. **Two layouts.** A detail page carries either `sections` (with optional `widgets`, D54, unchanged) or `blocks`, never both and never `blocks` with `widgets`; `sections` is no longer required when `blocks` is present. Old pages stay valid.
2. **Blocks.** `blocks` is an ordered list (at most 100) of blocks discriminated by `type`: `fields` (a section as a block: `columns`, `items`), `stat` and `table` (the dashboard widgets unchanged, D14, D17, D55, D56, D72), `media` (1 to 100 `common.schema.json#/$defs/media`), `activity` (1 to 100 entries `{at, text, actor?, icon?, color?}`, plain text, newest first as the server orders them, optional `href` to a full history page as a `localHref`) and `component` (a component registered in the renderer with JSON props; an unknown name renders nothing and MAY warn in development). Every block has `id` and optional `span`; `fields`, `media`, `activity` and `component` also have optional `title` and `description`, while `stat` keeps its `label` and `table` its `title` (the widgets are unchanged). `chart` is reserved for the chart widget (XIT-165) and invalid until its decision; any other unknown type is invalid.
3. **Layout.** Blocks flow in order on `grid` (12 columns without it) by `span`; on phones one block per row. Without `span` a `stat` block covers `ceil(cols / 4)` columns (D62) and every other block the full row.
4. **Header.** Optional `status` (`common.schema.json#/$defs/badge`) and `meta` (1 to 6 detail items without `span`; left out when the actor may see none) show under the title, in both layouts. A `status` the actor may not see is absent.
5. **Checks.** Block ids unique across all blocks; table ids unique; item names unique across `meta`, `sections` and `fields` blocks (the reveal `column`); every `span` at most `grid.cols`; an item `span` at most its block's `columns`; media ids unique within a media block (`check:schema`, `detailProblems`). D62 defaults and D72 id rules (reserved ids, the URL namespace of `history`) apply to `stat` and `table` blocks as to widgets.
6. **Security.** A block the actor may not see is absent, and an empty block is left out (no placeholder, no access key). Activity entries are filtered like values: an entry about something outside the actor's scope is absent, and an entry's `text` and `actor` never contain a value hidden from or masked for the actor (old or new), so such an entry is absent or names the field only; `actor` is display text, never an identifier the actor may not see. All texts are plain text rendered escaped; component props are JSON, never HTML, filtered for the actor, with nothing masked or hidden and no secret, handle or token, and a renderer without the component leaves the whole block out (heading included); media URLs are checked or signed and only raster images show inline (D74). Reveal, commands and widget endpoints keep every existing check.

**Behaviour to adopt.** Servers MAY send `blocks`, `status` and `meta` only to renderers pinned on 0.6.0-alpha.8 or later (the detail payload is closed). Renderers render the blocks, the header and the defaults of item 3; a renderer offers a block registry for `component`. New dictionary key `ui.detail.activity_all`. Fixtures: `detail/valid/{blocks,blocks-empty,sections-status-meta}.json`, `page/valid/detail-blocks.json`, `page/invalid/detail-blocks-duplicate-item-name.json`, 24 invalid fixtures `detail/invalid/{blocks-*,block-*,fields-block-*,meta-*,status-*,media-block-*,activity-block-*,component-block-*,without-sections-or-blocks}.json`.

**Why.** Sections plus a widget list below them cannot place a timeline next to a figure or files next to the fields; one ordered list of typed blocks on the dashboard grid can, and reuses the stat and table widgets unchanged. Keeping `sections` valid makes the change additive. Charts get their own decision, so the name is only reserved here.

## Chart widget (0.6.0-alpha.9)

### D78. Chart widget: ten kinds, a value-only data contract, live refresh

Owner requirement (XIT-165): charts on dashboards and detail pages that render well, fed by a standard backend data builder, with live updates. Fills the `chart` block type D77 reserved and the chart part of open question 6. Additive.

1. **Widget.** `dashboard.schema.json#/$defs/chart`: `{type: "chart", id, title, description?, span?, chart, stacked?, xType?, xUnit?, xLabel?, yLabel?, height?, legend?, valueFormat?, data | url, refreshMs?}`, a dashboard widget and a detail block (D77). `title` is required (the accessible name). Without `span` it covers the full row.
2. **Kinds.** `line`, `area`, `bar`, `bar_horizontal`, `radar` (category: `labels` + `series[].values`, `null` for a gap; `stacked` on line, area and the bars; `xType` `category`, `date` or `datetime`; radar at least 3 labels); `pie`, `donut`, `funnel` (part of whole: at most 50 labels and one series of non-negative values); `scatter` (`series[].points` `{x, y}`); `gauge` (`value` within `min` and `max`).
3. **Data.** Values only: either the series group or the gauge group, never both; every figure a safe integer or a canonical decimal string (D68), compared exactly; at most 1000 labels, 20 series and 1000 points per series; series keys and category labels unique; `values` as long as `labels`; date and instant labels valid and strictly ascending; `series: []` for no data. No formatting code, callbacks, markup or CSS travels: `valueFormat` names a style (`number` default, `percent`, `money` with `currency` in currency units, `decimals` except for money). Colors are tokens. `check:schema` checks it (`chartProblems`), gated.
4. **Time axes.** `date` labels are buckets the server cut in the application's or actor's zone, shown without conversion; `datetime` labels are UTC instants shown in the browser's time zone (D55; *amended by D88*: `xk.datetime.timeZone` when sent). `xUnit` picks the label format only. Axes are evenly spaced, one step per label; missing buckets travel as labels with `null`.
5. **Rendering.** Bars and areas start at zero; stacks count `null` as 0 and stack negatives below zero; unstacked lines break at `null`; part-of-whole tooltips show the share; no data shows `ui.chart.empty` (an embedded empty chart block is left out of a detail page). Drawn by the renderer itself (no third-party origin; D74 CSP unchanged); legend default from the received data, never on a gauge; tooltips escaped; series distinguishable without color; an accessible table view (`ui.chart.show_table`, `ui.chart.show_chart`), `ui.chart.stale` for data kept after a failed refresh formatted like the chart; a refresh is not announced.
6. **Lazy.** `url` instead of `data` loads the chart like a lazy stat (D56); the answer is exactly the data (`chartWidgetResponse`), and an answer that does not fit the widget's `chart` or `xType` is the widget's error state.
7. **Live refresh (answers open question 5 for charts).** `refreshMs` (15000 to 3600000, only with `url`): re-request while the page is visible, keep the shown data meanwhile, one request per chart in flight, pause while hidden, stop on unmount, navigation, sign-out and actor change. `403`/`404` discard the data and show the forbidden or not-found state; `401`/`419` discard it and hand over to session expiry; failures keep the data marked stale and back off (doubling, capped at `min(10 × refreshMs, 1 hour)`), never before `Retry-After`. Never in `guest` or `auth` layouts. A renderer that refreshes MUST cap the widget requests in flight across the page (at most 4, refreshes queued behind first loads). Failures (`429`, `5xx`, other `4xx`, network, invalid answer) are marked stale with `ui.chart.stale`, not by color alone. The server MUST NOT extend an idle-session window on a `GET` to a refreshed chart's `url`. Stats and tables keep D56's no-timer rule.
8. **Security.** Figures in the actor's scope (like `meta.total`); a chart derived from values the actor would see masked or not at all is absent; the lazy endpoint re-checks ability and scope on every request, refreshes included; a server SHOULD cache per actor for at least `refreshMs`.
9. **Boundary.** xitekit: the widget contract, the rendering rules and a backend data builder (labels, series, time buckets, canonical figures) that takes already scoped and authorized aggregates and never queries data itself. The application: which figures, from which data, for whom.

**Behaviour to adopt.** Servers send `chart` widgets and blocks only to renderers pinned on 0.6.0-alpha.9 or later (widgets and blocks are closed unions). Renderers implement the kinds, formats, rendering rules, lazy loading, the refresh of item 7 and the table view. Backend libraries ship a data builder that emits valid data. Fixtures: `dashboard/defs/chart/{valid,invalid}/` (each kind, lazy live, empty, exact decimals), `dashboard/defs/chartWidgetResponse/`, `dashboard/valid/charts.json`, `dashboard/invalid/chart-values-length-mismatch.json`, a chart block in `detail/valid/blocks.json`.

**Why.** A value-only contract keeps charts as safe as tables (no code or markup from the server) and lets any charting library render them the same way; ten kinds cover the usual admin and cabinet needs; a refresh bounded by visibility, a shared in-flight cap and backoff gives live figures without hammering, and dropping data on a refusal keeps lost access from leaving figures on screen.

## Renderer gaps (0.6.0-alpha.10)

XIT-178: the renderer audit after D78 found six places where the contract named a feature but not its wire or its behaviour. Each is closed below. All additive: new optional keys and schemas, descriptions, dictionary keys; no previously valid JSON is rejected.

### D79. Server search of the command palette

`GET /_xk/palette?q=&module=` (§6) named only one result (`paletteResult`); the answer, paging and `module` were undefined, so the renderer could not use it.

1. **Opt-in.** `xk.palette` (`shared-props.schema.json#/$defs/paletteSettings`, `{search, minLength?}`) is sent on `app` layout pages only; a renderer ignores it in `guest` and `auth` layouts. Without it, or with `search: false`, a renderer never calls the endpoint. `minLength` (1 to 10, default 2) is the least number of code points of the trimmed term.
2. **Request** (`paletteRequest`, as decoded): `GET /_xk/palette?q=<term>`; the next page of one module adds `&module=<id>&cursor=<cursor>` (both or neither). Values `encodeURIComponent`-encoded; `q` trimmed of Unicode White_Space, 1 to 200 code points. Plain JSON, `X-Xitekit: 1` (D24), credentials, no `X-Inertia`. A host MAY configure another same-origin path; it is then a `localHref`. `paletteRequest` describes what a renderer sends; the server answers every other request (no `q`, a `q` over 200 code points or with a control character, D41, `module` without `cursor` or the reverse, a `cursor` issued for another `q`, actor or module) with `{modules: []}`, never a 4xx.
3. **Answer** (`paletteResponse`): `200` with `Cache-Control: no-store`, `{modules: [{id, title, icon?, items, cursor?}]}`: at most 20 modules in display order, at most 50 results each, module ids unique and result ids unique within a module (`check:schema`, `paletteProblems`). `cursor` (opaque, `[A-Za-z0-9._~-]{1,512}`; absent or `null` on the last page) asks for more of that module only; that answer carries the one module or `modules: []`. A blank or too short term, an unknown module and an unusable or expired cursor answer `{modules: []}`, never a 4xx, so an expired cursor looks like the end of the list. A server omits a module without results; a renderer ignores a module whose `items` is empty. Failures: 400 without `X-Xitekit`; 401/419 to session expiry; 403 when the actor may not use the palette; 429 with `Retry-After` and `errorBody` (D26).
4. **Renderer.** It asks only while the palette is open and the term has at least `minLength` code points, after a pause of at least 200 ms since the last keystroke; at most one request in flight (a new term aborts the old one); an answer for an older term, or that started before a page visit or a change of `xk.user`, is dropped. Server modules show after the renderer's own groups (pages, commands, recent), each under its `title`, with a "load more" entry while `cursor` is set; a "load more" answer adds only the asked module's items, ignores other modules and drops ids already shown. `action.url` (a `localHref`) is an Inertia visit; `action.event` is handed to the host's event handler, and an unhandled event does nothing. A 429 pauses server search until `Retry-After` without a message (an exception to D50 item 1: the user typed but did not ask for the call); 401/419 go to session expiry; 403 hides server results until the next visit. Results are never stored: only the renderer's own recent pages are kept (and forgotten on sign-out, D74).
5. **Server.** Modules and results come only from what the actor may open: a module the actor lacks the ability for is absent; results are searched inside the actor's scope (like table data, §6a) and re-scoped on every page, so a cursor never widens the scope. A cursor is bound to the actor, the module and `q`, and holds no hidden, masked or secret value in clear (an offset, or a keyset value that is MACed or encrypted). Terms match only values the actor sees unmasked: never masked, hidden, `sensitive` or secret values, which would make the search an oracle (a hit on a masked phone confirms the number); `title` and `subtitle` carry only such values. `action.url` targets re-authorize on visit. The server SHOULD throttle per actor and SHOULD keep `q` (which may hold personal data) out of logs.

**Security.** Scoped results, no matching on masked or secret values, `no-store`, a same-origin JSON call with `X-Xitekit`, opaque cursors re-checked per page, results not persisted by the renderer.

### D80. `table.createForm`, `table.editForm` and `filter.fillOnCreate`

The draft table carried `createForm` and `editForm` (§2) before modal commands existed; D59 then defined `kind: "modal"` commands with labels, icons, `can` and per-row policy (`rows[].buttons`). Two ways to open the same form left open when a renderer shows which, and `editForm` has no per-row policy at all.

1. **Deprecated.** `createForm` and `editForm` stay valid but are deprecated: a renderer shows nothing for them (no implicit button, no row click), and a server expresses create as a `global` `modal` command and edit as a `row` `modal` command (D59), with `can.<key>` and per-row `rows[].buttons` as for every command. Backend libraries mark their builders deprecated and offer the command form. They are removed in the next breaking batch (open question 29). `can.create` and `can.update` keep no meaning of their own: only `can.<command key>` hides a command (§2, D43).
2. **`fillOnCreate` maps to `fill`.** While a filter with `fillOnCreate: true` is applied (it is in `meta.filters` of the latest data answer, defaults included, D36), every `global` `modal` command of the same table (page table or widget table) loads its form with `fill[<filter name>]` set to the applied value, in the D58 encoding of D59: a scalar as `fill[<name>]=<v>`, a list (`multiple`) as `fill[<name>][]=`, booleans `1`/`0`. A range value or `null` is not sent. The filter value replaces a `formRef.fill` entry of the same name (the current context wins, as `fillFrom` does in D73). It never applies to `row`, bulk or `link` commands, to child forms (D73) or to an applied state the renderer has not received yet (what the user typed but did not apply). The target field has the filter's name. A global modal form that must not be prefilled (an import, a settings dialog) opts out through its fill allowlist (§6a.6): it simply does not accept that name. Fixture: `table/valid/fill-on-create-modal.json`.
3. **Server.** The fill allowlist of §6a.6 applies unchanged: names the form lacks, read-only, hidden and masked fields are ignored, and the save validates everything again.

**Security.** Edit actions go through commands, which carry the per-row policy that `editForm` could not. Filled values are the actor's own applied filters, already in the page URL; the server treats them as untrusted input. A filter over a masked, `sensitive` or secret value is never `fillOnCreate` (D74), because the fill would carry the value into another request.

### D81. Server value generators (`field.generator`)

`generator` on a `text` field named "a server-side value generator" without a protocol.

1. **Control.** A renderer shows a generate button inside the input (accessible name `ui.form.generate`, an icon) when the field has `generator`, is visible, not `readonly` or `disabled`, and the form has an `endpoint`. It ignores `generator` in bulk command fields (no form endpoint), on `auth.*` presets (guests) and on hidden inputs.
2. **Request.** `POST {endpoint}/generate/{name}` (exactly `endpoint + "/generate/" + encodeURIComponent(name)`, D25) with `form.schema.json#/$defs/generateRequest`: `{values, key?}`. `values` are the current form values without these inputs: every password input (`inputType: "password"`) and its `_confirmation` twin, every masked value (`masked: true` on the field or in `values`), every `sensitive` field, every hidden input (`inputType: "hidden"`) and every value held by a D66 `locked` state. `key` is the form's `model.key` on an edit form (D70); without `key` the server authorizes against the form as D70 item 4 says (never the create ability alone), and a form that can only edit answers `404`. Plain JSON, `X-Xitekit: 1`, CSRF; in a child form (D73) also `X-Xitekit-Parent`, like the form's other calls (D73 item 5), and an unresolvable handle answers `404` like a validate call (D73 item 7).
3. **Answer.** `200` `generateResponse` `{value}` with `Cache-Control: no-store`. The renderer drops a value longer than the field's `maxLength`, sets the input (and its `_confirmation` twin), marks the form dirty, runs the usual dependents (`/resolve` when the field is in another field's `dependsOn`) and never saves. On a password input it shows the value (the reveal toggle on) so the user can copy it, and keeps it only in the form state (never storage, URL or logs). 422 `validation-error` (the generator lacks an input, such as a slug without a title; the errors are keyed by the input that is missing or wrong, as a save would key them) shows its errors like a save would; 404 (the field or generator is unknown to this actor and form), 403, 5xx and network errors change nothing and show `ui.state.error`; 429 disables the button until `Retry-After` and shows the message as D50 says for calls the user started; 401/419 go to session expiry. One request per field in flight; an answer that arrives after the user edited the field again is dropped.
4. **Server.** The call is authorized like the form's save (create, or update of `key` loaded through the actor's scope; 403/404 as a save), and generates only for a field the save would write for this actor and record (D70 item 3): a readonly, masked, hidden or not visible field, or one the actor may not update, answers `404` like an unknown generator. As in D70 item 3, values sent for fields the save would ignore are replaced by the stored ones (none on a create form), locked values (D66) come from the stored state, and an input the generator needs but cannot get is a `422` under that input's key. Generators are allowlisted per field and form; `generator` is a name, never code or a template. Generated secrets (passwords, codes) come from a CSPRNG; generated text uses only values the actor may see. A uniqueness suffix (`alpha-widget-2`) tells that `alpha-widget` exists, the same oracle as a `unique` validation error; a generator over data the actor must not learn about does not add one. Bodies and answers are never logged; the server SHOULD throttle per actor.

**Security.** Same ability and scope as the save and only for fields the save would write, secrets left out of the request, `no-store` answers, nothing persisted by the renderer, CSPRNG for secrets, documented uniqueness oracle. A generated password is a named exception to "no password in any JSON answer" (`docs/security.md` §4): the actor asked for it, it is for their own input, it travels only in this `no-store` plain-JSON answer, is never logged and lives only in the form state.

### D82. Realtime channels: run progress and notifications

`command.realtime` and `notifications.settings.channel` named private channels but no event names or payloads, so no renderer could subscribe.

1. **Transport.** A Pusher-protocol private channel (Laravel Reverb, Soketi, Pusher), authorized by the backend's broadcast auth endpoint with the session and CSRF. The realtime client is host configuration of the renderer, not part of the wire; without one the renderer only polls. Event names are used as broadcast exactly (a Laravel `broadcastAs`, a leading `.` in Echo), and `xk.` event names are reserved for these two.
2. **Run progress.** Channel `private-xk.run.{runId}` (Laravel `PrivateChannel('xk.run.' . $runId)`), event `xk.run.progress`, payload exactly `command.schema.json#/$defs/runProgress`. The server sends it when the counts change (at most about four per second per run) and once with `finished: true`. A renderer subscribes after `runStarted` only for a command with `realtime: true`; it keeps polling `GET {endpoint}/actions/runs/{runId}` but MAY slow to one poll every 5 s while subscribed; it ignores a payload that fails `runProgress` or whose `done` or `failed` goes backwards; on `finished: true` it confirms with one `GET` before showing the result (HTTP is the authority). It leaves the channel when the run finishes, on unmount, on sign-out and on a change of `xk.user`. A refused subscription falls back to polling.
3. **Notifications.** Channel `xk.notifications.channel` (`settings.channel`, which carries the `private-` prefix on the wire; an Echo client subscribes with `private()` on the name without it), event `xk.notifications.changed`, payload `notifications.schema.json#/$defs/changedEvent`, always `{}`. On an event the renderer refetches page 1 of `GET /_xk/notifications` (one request in flight, at most one queued, at most one per second), whose answer also carries `menuBadges` (D75). It keeps polling every `pollMs` as a safety net and leaves the channel on sign-out and on a change of `xk.user`.
4. **Server.** A run channel is authorized only for the actor and login session that started the run (`runId` at least 128 bits, D74); the notifications channel only for its actor and login session. Channel names carry no personal data beyond the actor's own key. The server SHOULD end the actor's socket subscriptions on sign-out where the transport allows.

**Security.** Payloads carry no content: run counts only, and an empty signal for notifications, so every notification, count and badge still passes the HTTP poll's scope checks and a subscription that outlives a sign-out learns at most that something changed. HTTP stays the authority for run results.

### D83. Dictionary keys of the chart table view

D78's table view needed headers for gauge rows and scatter axes, and the renderer used untranslated `value`, `min`, `max`, `x` and `y`.

1. **Keys.** `ui.chart.value`, `ui.chart.min`, `ui.chart.max` label the rows of a gauge's table; `ui.chart.x` and `ui.chart.y` head a scatter table's columns and name its tooltip values when `xLabel` or `yLabel` is absent (the chart's own labels win). The first column of a category table is headed by `xLabel`, else by `ui.chart.label`, so no header cell is empty.

**Security.** Plain text from the dictionaries, rendered escaped; nothing new on the wire.

### D84. `rulesClient` vocabulary

`rulesClient` and the per-field `rules` allowed any `name[:param]` string; renderers could not know which rules to apply, and one read only `required` and `max:N`.

1. **Carriers.** The vocabulary and every rule below apply to both carriers of client hints: the form's `rulesClient` map and a field's own `rules` list (`field.schema.json`). A renderer applies the union of both for an input.
2. **Vocabulary.** `required`; `min:<n>`, `max:<n>`, `between:<n>,<m>` with `n` and `m` safe integers or canonical decimals (D68) and, for `between`, `n <= m` (otherwise the rule is malformed); `email`; `url`; `integer`; `numeric`. By input: on a text input (`text` without `inputType: "number"`, `textarea`, password) `min`/`max` count code points of the value (after trimming when the field trims); on a number input (`inputType: "number"`, `money` amount) they bound the value, compared exactly; on a list value (`tags`, `text_list`, a `multiple` select or `async_select`, `media_gallery`, a multiple `file`) they bound the number of items. When `integer` or `numeric` is in the same input's rules, `min`/`max`/`between` bound the value on a text input too (as Laravel reads them). Elsewhere `min`, `max` and `between` are ignored. Grammar, tested on the whole value: `email` `^[^\s@]+@[^\s@]+$`; `url` an absolute URL whose scheme is `http` or `https` (a server that accepts other schemes does not send `url`); `integer` `^[+-]?[0-9]+$`; `numeric` `^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$` (no exponent, no grouping), after the number input's own locale parsing.
3. **Empty.** A value is empty when it is `null`, `""`, a string of only Unicode White_Space on a trimming input, or an empty list, object or file list. `required` fails on an empty value; it never fails on `0` or on `false` of any `boolean` variant (a required consent is the server's to check). Every other rule passes on an empty value.
4. **Renderer.** It applies the known rules on blur and on submit and shows the messages `form.validation.required`, `min_length`/`max_length`, `min_value`/`max_value`, `min_items`/`max_items`, `email`, `url`, `integer`, `numeric` with `{attribute}` (the field label), `{min}`, `{max}`. Only `required` MAY block the submit; every other rule only shows its message and the submit goes to the server, because servers that predate this vocabulary may send Laravel-style rules whose meaning differs (`integer` + `min:1000` on a text input bounds the value there, the length here). It ignores an unknown rule, a malformed parameter and a name that is no visible input of the form. Field attributes (`required`, `maxLength`, `min`, `max`) keep their behaviour from before D84; rules never add blocking beyond `required`, and where an attribute and a rule bound the same input the stricter one only chooses which message is shown. Rules of a field hidden by `displayIf` or `visible: false` never apply.
5. **Server.** It sends only rules its own validation enforces for that input with the meaning above, never stricter; the server validates every save anyway (§6a). `check:schema` keeps the old pattern (tightening it would reject old payloads).

**Security.** Client rules ship to the browser, so neither carrier ever holds a rule that reveals data: no allowlists of values the actor may not see (`in:`), no patterns (`regex:`, also a ReDoS and dialect risk), no existence checks (`unique`, `exists`, an enumeration oracle). Client rules are UX only; authorization and validation stay on the server.

**Behaviour to adopt (D79–D84).** Servers send `xk.palette`, palette answers, `generator` calls and channel events only to renderers pinned on 0.6.0-alpha.10 or later (`xk` is closed). Renderers implement the palette search (D79), the `fillOnCreate` fill and no `createForm`/`editForm` buttons (D80), the generate button (D81), the realtime subscriptions when the host gives a client (D82), the chart keys (D83) and the rule vocabulary (D84; only `required` blocks a submit). Backend libraries audit the rules they already emit in `rulesClient` and `rules` against D84 and add the palette endpoint and builder, deprecate `createForm`/`editForm`, add the generate endpoint and a generator registry, broadcast the two events and authorize their channels, and emit only vocabulary rules. Fixtures: `shared-props/defs/{paletteSettings,paletteRequest,paletteResponse}/`, `shared-props/valid/app-palette.json`, `form/defs/{generateRequest,generateResponse}/`, `form/valid/generator-rules-client.json`, `table/valid/fill-on-create-modal.json`, `notifications/defs/changedEvent/`.

**Why.** Each gap blocked a renderer feature or let two renderers disagree. Closing them in the core, with the scope and secret rules written next to the wire, keeps every backend and renderer secure by default instead of per application.

## Profile area, user menu, safe one-click actions, time zone (0.6.0-alpha.11)

Owner requests from the layout review: XIT-181 (D85–D87, D89) and XIT-183 (D88). All additive: new optional keys, one new value (`confirm: false`), dictionary keys.

### D85. Page tabs

Owner: Profile, Password and Two-factor are one profile area; "change password" lives inside Profile.

1. **Wire.** `xk.page.tabs` (`layout.schema.json#/$defs/page`): 2 to 12 `pageTab` `{id, title, href, icon?, badge?, active?}`. `href` is a `localHref`; ids unique; at most one `active: true` (`check:schema`, `chromeProblems`). It works on every page kind (form, table, dashboard, detail).
2. **Each tab is a page.** A tab is an Inertia visit of `href` (the leave guard of D73 applies), never a client-side panel and never a request of its own: each tab's page is built, authorized and filtered by its own handler.
3. **Renderer.** A tab bar under the page title and breadcrumbs: a `nav` named `ui.a11y.page_tabs` with links, the current one marked `aria-current="page"` (`active: true`, else the first tab in order whose `href` path equals the current URL path, both compared without the query and without one trailing `/`; else none). Horizontally scrollable on phones, the current tab scrolled into view. A tab whose `href` fails `localHref` is dropped; fewer than two left shows no bar. Only in the `app` layout; in `guest` and `auth` layouts `tabs` is valid but ignored. Like the rest of `xk`, tabs come with every full visit and stay on partial reloads.
4. **Server.** A tab the actor may not open is absent (not disabled); badges count only the actor's scope.

**Security.** Same-origin links only, absent not hidden, every tab's page re-authorizes; tabs carry no state, so a tab is never a grant.

### D86. Server-driven user menu

Owner: "Profile" moves into the user dropdown. The renderer's dropdown had only sign-out.

1. **Wire.** `xk.userMenu` (`menu.schema.json#/$defs/userMenu`): at most 20 entries, each a `userMenuItem` `{type: "item", id, title, href, icon?, badge?, active?}` or a `divider`; ids unique (`check:schema`). `href` is a `localHref`, an Inertia visit with `get`. No external links, no `post`, no children, no groups.
2. **Renderer.** Shows the entries in order in the user dropdown above its own sign-out (which stays a renderer control bound to the host's sign-out endpoint), only with a signed-in `xk.user` in the `app` layout; on phones in the drawer's user section. Not touched by `menuBadges` (D75). An entry whose `href` fails `localHref` is dropped. `active: true` marks the entry of the current page (`aria-current="page"`); without it, the D85 path rule applies. In `guest` and `auth` layouts it is valid but ignored.
3. **Server.** Entries the actor may not open are absent; badges from the actor's scope.

**Security.** Same-origin `get` links only (servers MUST NOT point an entry at a state-changing `GET` route such as a `GET` logout, which `localHref` cannot detect): a user menu entry can never post, sign out or leave the app, so a forged or misread entry cannot trigger a state change; every target page re-authorizes.

### D87. One-click actions are confirmed by default

Owner: every action started by one click in a table asks first, because a misclick is easy.

1. **Default.** An `action` command that runs without a form is confirmed by default: every `row` and `global` `action` (tables, widget tables, detail pages) and every `bulk` `action` whose `fields` is absent or empty. A bulk action with fields runs when its fields step is submitted, with no second dialog unless it has its own `confirm`. Other one-click table controls that are not commands (reorder up/down and drag, reveal, quick filters, sort, paging) are out of scope: they change nothing irreversibly or have their own rules. Without `confirm` the renderer shows the default dialog: title `ui.confirm.title`, message `ui.confirm.run` with `{command}` = the command title, for a bulk action also `ui.confirm.selected` with the count, buttons `ui.action.confirm` and `ui.action.cancel`. A string or object `confirm` keeps its meaning (D43); `""` still shows the title only.
2. **Opt-out.** `confirm: false` (new value) runs the action in one click; servers use it only for harmless, easily undone actions (star, mark read, refresh). On `link` and `modal` commands, and on a bulk action with `fields` (its fields step is the deliberate step), `false` means the same as no `confirm`: no dialog.
3. **Dialog.** Focus starts on cancel when the confirm is `danger`, on confirm otherwise; Escape and a click outside cancel; the dialog cannot be skipped by a double click (the confirm button ignores pointer and key events that began before the dialog opened, or within 300 ms of opening), and one confirmation runs the action once. The default message names the command, not the row; servers SHOULD send an explicit `confirm` for destructive actions; row-specific confirmation text is not defined yet (open question 30).

**Behaviour to adopt.** Renderers ask before every one-click action without `confirm: false`; servers that relied on "no `confirm` = no dialog" for harmless actions add `confirm: false`. This changes D43 item 4's "no confirmation is no `confirm`" to "no confirmation is `confirm: false`". An old server gets more dialogs, never fewer. A new server whose renderer is pinned before 0.6.0-alpha.11 gets no default dialog, and such a renderer drops every command carrying `confirm: false` (D43 fails closed on a value it does not know); so servers SHOULD keep an explicit `confirm` on destructive actions, the default being a safety net.

**Security.** Misclick protection by default in the core; a confirmation can be dropped only by an explicit server choice, never by a missing key or a malformed `confirm` (D43 still drops the command). The server re-checks every call anyway; the dialog is UX, not authorization.

### D88. Time zone and hour cycle for instants

Owner: date and time display must be configurable, for example 24-hour time in Europe/Kyiv.

1. **Wire.** `xk.datetime` (`shared-props.schema.json#/$defs/datetimeSettings`): `timeZone` (IANA name or `UTC`), `hourCycle` (`h23`, `h12`), `dateStyle` (`short`, `medium` default, `long`); all optional. Instants stay UTC on the wire (`instant`, D55); calendar dates (`date`) are never converted.
2. **Renderer.** Every instant it shows (`datetime` columns and cells, stat and detail values, `datetime` chart axes and tooltips, notification and activity times, `datetime` field values with `time: true`) uses `timeZone` instead of the browser's zone (D55, D78 amended); without `timeZone` the browser's zone, as before. `hourCycle` applies to every time of day it formats without a pattern: instants, `time` columns and `time` fields (wall times, never converted between zones); without it the locale's default. `dateStyle` applies to instants and to calendar `date` values formatted without a pattern; default `medium`. **A pattern always wins:** a column's `formatOptions.pattern` or a field's `format` / `timeFormat` (CLDR) fixes the layout and the hour cycle (`HH` 24-hour, `h` 12-hour); only the zone still applies to an instant. Servers that let the actor choose the hour cycle SHOULD NOT send patterns with an hour field.
3. **Inputs.** A `datetime` input with `time: true` edits wall time in `timeZone` and sends the UTC instant. An input the user did not change sends back the original instant unchanged. For an edited value, a wall time that does not exist (a spring-forward gap) moves forward by the gap, and an ambiguous one (fall-back) takes the earlier instant. With `time: true` the picker reads the field's `min` and `max` (calendar days) as days in `timeZone`. Whenever `timeZone` is sent, the input shows the short name of the zone it uses.
4. **Zone names.** The renderer resolves `timeZone` with `Intl`; when the engine rejects it, it retries the known aliases (at least `Europe/Kyiv` ↔ `Europe/Kiev`), and when that fails too it uses the browser's zone and shows that zone's name next to every `datetime` input and once in the page chrome, so no time is read or shown in a zone the user cannot see. Servers SHOULD send canonical tz database names.
5. **Server.** The application decides the value: an app default, overridden per actor (stored app-side, a profile field), sent on every page. Text the server formats itself (toasts, notifications, exports) SHOULD use the same zone and hour cycle. Date buckets of charts (D78 `xType: "date"`) and day boundaries of `date` and `date_range` filters on instant columns and of `datetime` field `min`/`max` are cut in the same zone, on the server. The server MUST validate a chosen zone against the tz database (or an allowlist) before storing it, and uses the signed-in actor's own setting (an administrator impersonating someone sees the zone the application picks for impersonation, by default the target's). The keys are re-sent on every full visit and kept on partial reloads, like the rest of `xk`.

**Security.** The zone is the actor's own setting, validated before storage, and appears only in the actor's own props; it is never taken from a request parameter. A zone the engine cannot resolve shifts shown and entered times to the browser's zone, which item 4 makes visible.

### D89. Application version next to the brand

Owner: show the app version near the logo, understated.

1. **Wire.** `layout.brand.version` (`layout.schema.json#/$defs/brand`): 1 to 32 characters `[0-9A-Za-z.+_-]`, starting with a letter or digit (`0.2.0`, `0.2.0+81a1f5a`).
2. **Renderer.** Plain text, small and muted next to the brand title or logo (and in the collapsed rail as a tooltip of the brand), never a link; it MUST NOT render it outside the `app` layout.
3. **Server.** Sends it only on `app` pages and only to actors who may know it (staff of the deployment); in a cabinet for end users it is absent. `check:schema` rejects it in `auth` and `guest` layouts.

**Security.** A version helps an attacker pick exploits, so it is never shown to guests, on `guest` and `auth` pages (sign-in, reset, two-factor) or to self-registered end users; the pattern admits no markup or spaces.

**Behaviour to adopt (D85–D89).** Servers send `tabs`, `userMenu`, `confirm: false`, `datetime` and `brand.version` only to renderers pinned on 0.6.0-alpha.11 or later (closed objects). Renderers (xitekit-vue) render the tab bar, the user menu entries, the default confirmation, the zone and hour cycle, and the brand version. Backend libraries (xitekit-rs) offer builders for tabs and the user menu, `Command::confirm_off()` (or similar) and a `datetime` setting; applications store the time zone choice. Fixtures: `layout/defs/page/{valid,invalid}/tabs*.json`, `menu/defs/userMenu/`, `shared-props/defs/datetimeSettings/`, `shared-props/valid/app-tabs-user-menu-datetime.json`, `shared-props/invalid/user-menu-duplicate-id.json`, `command/valid/{row-action-no-confirm,bulk-no-confirm}.json`, `command/invalid/confirm-true.json`, `table/valid/row-actions-confirm-default.json`, `shared-props/valid/guest-with-tabs-ignored.json`, `layout/valid/app-brand-version.json`, `layout/invalid/brand-version-{markup,long}.json`.

**Why.** The profile area, the dropdown, misclick protection and the time zone are the same in every xitekit app, so they belong to the core contract; content (which tabs, entries, zone) stays with the application.

## Table column variants and interactions (0.6.0-alpha.12)

### D90. Stack, relations, counters, badge variants, click to filter, related tables

Owner (XIT-182): stack columns, belongs-to and has-many relations, relation counters, several badge and status styles, filtering by a click on a status or relation, and a jump from a has-many cell to the related page filtered by this record. The wire had the column types (§2.2, `docs/columns.md`) but no renderer rules for these interactions. Additive: two optional column keys, one enum, one dictionary key.

1. **Badge variants.** `badge.variant` and `relation.variant` (`column.schema.json#/$defs/badgeVariant`): `soft` (default), `solid`, `outline`, `subtle`, `dot` (a status: colored dot and plain text). Color comes from `cell.color` or an item's `color` (a token), an icon from `cell.icon`; text is always shown unless `hideText` (then the text is the accessible name and tooltip), so meaning never rests on color. On a relation, `variant` draws the many-relation chips; a single relation and a counter are drawn as text, and `variant`, `display` and `limit` are ignored there.
2. **Stack.** A `stack` column draws its children's cells (`row.cells[child.name]`) top to bottom, or side by side with `asRow`, without child headers; it sorts by its own `sortable`, and a child's `sortable`, `title` and `width` are ignored. A server MUST keep child names unique among all the table's cell names (not machine-checked); the stack itself has no cell. A child's `filterable` and `searchable` stay in effect (the table's filters and search are declared separately). Children of type `text`, `badge`, `relation`, `media`, `link` and `component` are drawn; `actions`, `checkbox`, `drag_handle` and a nested `stack` are skipped, and servers SHOULD NOT send them. A child the actor may not see is absent from `columns` and its cell from the row; a stack whose every child is absent is left out by the server.
3. **Relations.** A `relation` column without `many` is a single relation (belongs-to); with `many` a many relation (has-many); `count: true` wins over `many` and makes a counter. On every `relation` cell, `cell.href` and `items[].href` are a link only when they are a `localHref`; any other value is shown as plain text. A single relation shows `cell.v` (its label), linked by `cell.href` (the related record's page). A many relation shows `cell.items` as chips (`display: "chips"`, default) or as comma-separated text (`display: "text"`), each item linked by its `href`, then "+N" for `cell.more`, linked by `cell.href`; the server cuts the list to `limit` and counts the rest in `more`, and a renderer shows at most `limit` items when a server sends more. A counter shows the number `cell.v` (a safe integer), muted when 0, linked by `cell.href`.
4. **Related table.** On a counter or many relation, `cell.href` leads to a related **page table** (not a dashboard widget) filtered by this record: `<page path>?filter[<filter name>]=<encodeURIComponent(String(key))>`, or `filter[<filter name>][]=…` when that filter takes a list (brackets percent-encoded as D74 serializes them); a range filter is never a target. The server sends it when that page declares a filter of that name for which the key is a valid value, and the actor may open the page; whether it is sent never depends on whether related rows exist (a zero counter links too). For every other filter of that page with a `default` (D36) the link adds the blank form `filter[<name>]=` (D37), so the page lists what the counter counted; the target page keeps them like any blank parameter in its URL (D36, D37). The visit is an ordinary Inertia visit; the target page parses and validates the filter like any URL (D48).
5. **Click to filter.** When a column has a `quick_filter` decoration and a cell carries `cell.filter` `{name, value}` with the same `name`, and the table declares that filter for the actor, the cell's value (badge, status, relation label, text) becomes a button named `ui.table.quick_filter`, `{value}` = the shown text as plain text (D44 interpolation; under `hideText` the hidden text). Activating it on a scalar filter sets `filter[name]=value`; on a `multiple` filter it sets the list to `filter[name][]=value` (replacing it); range and `boolean` filters are never quick filters (`cell.filter.value` is a string or an integer): a server MUST NOT send `cell.filter` for them and a renderer treats such a cell as not clickable. Many-relation chips are never quick filters (items carry no `filter`). Other filters, search and sort are kept and the page goes back to 1 (a page table by an Inertia visit, a lazy widget table through its own query, D72). In a lazy widget with `features.filters` off and in an embedded widget table, cells are not clickable. A click does nothing when the applied state of that filter is exactly that one value, compared as strings. An `async_select` filter shows the cell's shown text as the label of the applied value until its options load. When the cell is also a link (`cell.href`), the link keeps the label and the filter is a small funnel button after it. A cell without `cell.filter`, or naming a filter the table lacks, is not clickable. Not on masked columns (Q19, B1). The column's `filterable` names the filter of its header and plays no part here.

**Security.** Links are `localHref` only (anything else is text) and the target page re-authorizes. A counter, an item list and "+N" are computed inside the actor's scope of the related resource (a count over rows the actor cannot see would reveal their existence). A single relation whose related record is outside the actor's scope carries no `id`, `href` or `filter`, and its label follows the application's policy (absent, or a neutral text). `cell.href` to a related table is sent only when the actor may open it with that filter, never depending on whether rows exist. A quick filter only applies a filter the table declared for the actor, and its value travels in the URL like any filter value, so never on masked, `sensitive` or secret values. Review items until SEC-1 covers them: scoped counts, absent links and single-relation scope.

**Behaviour to adopt.** Servers send `variant` and `display` only to renderers pinned on 0.6.0-alpha.12 or later (columns are closed objects); renderers implement items 1–5 (variants, stack children, `localHref`-only relation links, related-table links, click to filter); backend libraries build `cell.href` for related tables from a declared filter and scoped counts. Fixtures: `table/valid/column-variants.json`, `table-data/valid/column-variants.json`, `column/invalid/{badge-variant-unknown,relation-display-unknown}.json`. Dictionary key `ui.table.quick_filter`.

**Why.** These are the everyday admin table patterns; fixing their rules in the core makes every app's tables behave alike and keeps counts and links inside the actor's scope by default.

## Sign-in conformance cases (0.6.0-alpha.13)

### D91. Case DSL for sign-in flows: the two-factor rules as access cases

Backlog XIT-174 (SEC-1 subset): D76 item 9 left the challenge lifetime, attempts, throttle, replay and no-bypass rules review-only, because the case DSL could only run a signed-in actor against a frozen clock. This decision extends the DSL so these rules are conformance cases that every backend must pass. Additive: the case files stay informative for packages without a case reader (D53), the seven cases join the required access cases like the others, and no existing case changes.

1. **Guest sessions and credentials.** A scenario may start signed out (`case.json` `session: "guest"`; default `actor`) with the new subject `auth`. An actor may carry a synthetic `password` (`Synthetic-…`), a `resetToken`, a confirmed `twoFactor` (`secret` in base32 with at least 160 bits, 8 to 16 `recoveryCodes` in clear, optional `lastStep`) and the policy flag `twoFactorRequired`. Storage stays the application's (D76 item 1): a runner provisions these values through the backend's test adapter, never through `seed.sql`.
2. **Time and browser sessions.** A step may run `at` seconds after the case `clock` (never earlier than the previous step); the server clock stands still in between. A step with `restart: true` first ends the browser session: the runner drops every cookie without `Expires` or `Max-Age` and keeps the persistent ones.
3. **Second-factor oracle.** A step that submits `code` or `recovery_code` declares what it is in `factor`: `{type: "totp", offset}` (the RFC 6238 code of the step `floor(time / 30) + offset`, HMAC-SHA1, 6 digits), `{type: "recovery", index}` or `{type: "wrong"}`. `check:cases` recomputes the code from the actor's secret and fails the case when the body differs, or when a `wrong` code is a code a server could accept (any TOTP within ten steps, any recovery code). Runners send the body as written and ignore `factor`.
4. **The flow declaration.** `input.json` `auth` names the login, challenge, reset and settings pages and endpoints, where a successful reset ends (`reset.endsAt`: `login` by default, or a fresh `challenge`; D76 item 2 allows both), the endpoints the enrollment guard lets through (`exempt`: sign-out, the locale switch), the intended `home`, `lifetimeSeconds` (at most 900), `maxAttempts` (at most 5) and the per-actor `throttle` (`maxFailures` at most 10, `windowSeconds` at least 900), so a case states the limits it tests and cannot declare looser ones than D76 allows. `lifetimeSeconds` and `maxAttempts` also bound a pending setup's confirms.
5. **Replay.** For `subject: "auth"`, `check:cases` replays the steps as a state machine of D76 and checks every expected answer: a correct password opens only the challenge (also while the actor is throttled); a pending challenge is not a sign-in; a TOTP code is valid for `t-1..t+1` and only after the last accepted step, across sessions; a recovery code works once; a challenge dies after its lifetime, after `maxAttempts` failures and when the password is reset (the credentials version, D76 item 2), and then answers 303 to the login page or 422 under `code`; the per-actor throttle counts failed codes across challenges and refuses even a valid code (429, or 303 with the message under `email` in the next visit); a password reset ends at the login page; a remember-me cookie is issued only after the challenge passes; settings actions are plain JSON only (400), refused with 403 when not offered now, re-authenticated (422 under `current_password`), and `confirm` without a pending setup is 409; a session that must enroll is redirected to the settings page and its other calls answer 403. Credentials, the secret, recovery codes and every submitted code are leak values of the case automatically, for `check:cases` and for runners on the actual answers.
6. **Clarifications of D76 the cases rely on.** These are normative and narrow D76. The actor is locked while at least `maxFailures` failed codes lie within the last `windowSeconds` (a sliding count); a check refused by the lock is not a failure: it neither counts nor extends the lock, so a first lock ends when enough failures age out of the window (repeated lockouts MAY still lengthen later locks, which no case reaches). `confirm` while two-factor is on answers 403 or 409. Points D76 leaves open are not pinned: a step exactly at a lifetime or window boundary, a dead challenge while the actor is locked (422 or 429), a lock that depends on failures before a successful sign-in (whether a success clears the count), and a challenge or confirm submit with both or neither code field fail `check:cases` as ambiguous; a settings action without a signed-in session is outside the model.
7. **Required cases and page steps.** `access/two-factor-challenge`, `-expiry`, `-attempt-cap`, `-throttle`, `-no-bypass`, `-settings-actions` and `-enrollment-guard` join the required access cases. A 200 page step may name only `schema: "page.schema.json"` (the backend's own page, checked against that schema) plus `has`, JSON pointers that must exist (the throttle message under `/props/errors/email`). In an `auth` case a runner accepts 302 or 303 for a `GET` step that expects 302 (a redirect answering a `POST` is always 303, D20), and a step whose schema is `auth.schema.json#/$defs/response` compares only `/redirect` (`message` is the server's). A leak entry may list `steps`, so the account stays out of the guest steps while signed-in pages carry `xk.user`. A 409 carries `errorBody`, pinned as a shape like D52.

**Security.** The cases turn D76's sign-in traps (an unthrottled or resettable challenge, a replayed code, a reset or remember-me path that skips the second factor, a settings action without re-authentication, a confined session that leaks out) into failures every backend sees before release. All values are synthetic; the secret and codes in `actor.json` are test material and are leak values, so no expected answer may contain them. Still review-only: `Cache-Control: no-store` on the two-factor answers, the remember-device cookie attributes, concurrent consumption of one recovery code, the challenge page title, `Retry-After` on the lock's 429 (its presence is not expressible and its value is not pinned, since repeated lockouts SHOULD lengthen it), an attempt counter kept in a client-side session store (a replayed cookie), and what needs the server-generated setup secret or a second session: a successful `confirm` (lifting the guard, ending other sessions), a successful `disable`, the throttled and capped `confirm`, and that a refused action changes no state.

**Behaviour to adopt.** Runners of the case DSL support `session`, `at` (a controllable clock), `restart`, leak `steps`, `has`, credential provisioning and the `auth` subject; they configure the backend from `input.json` `auth` (URLs, `lifetimeSeconds`, `maxAttempts`, `throttle`, `reset.endsAt`, `exempt`) and provision `actor.json` through the backend's test adapter. Backend libraries expose that adapter (the actor's password hash, TOTP secret, recovery-code hashes, last step, reset token, the policy flag and the flow limits). Renderers are not affected.

**Why.** The two-factor rules are exactly the kind that pass a happy-path test and fail an attacker's: they are about counters, time and the order of steps. A replayable case pins them for every backend, and the oracle keeps the fixtures honest, since nobody can type a TOTP code by hand that is right for a frozen clock.

## Reorder in widget tables (0.6.0-alpha.14)

### D92. `features.reorder`: row reordering in lazy table widgets

Backlog XIT-189, for the renderer's VUE-20 (XIT-177): a dashboard or detail page should let a user reorder rows of a table widget (a menu, a list of slides). D14 widgets are opt-in per control and `tableFeatures` did not name reordering, so a widget table with `sortableRows` showed no handle. Additive.

1. **Flag.** `tableFeatures.reorder` (boolean, default `false`). Lazy widgets only: `reorder: true` on an embedded widget is invalid, because the re-request after a move needs the lazy `url` (kept lazy-only for now). A control is shown only when the flag is on **and** the widget answer's table has `sortableRows` (the D14 rule: a flag cannot add a capability the table lacks). The controls live in the table's `drag_handle` column: without one nothing is offered, and with the flag off (or on an embedded widget) that column is not rendered at all.
2. **Server: the default order is the order column.** A server sends `reorder: true` only for a widget whose table, answered without a `sort` parameter, lists the rows by the order column ascending, then key (the order D34's `up` and `down` use), with distinct order values among those rows (a swap of equal values is a silent no-op), and whose lazy `url` and reorder endpoint cover the same rows for the actor (a detail page's widget scoped to its record uses a reorder endpoint scoped the same way). The renderer cannot verify this.
3. **Active only in the default order.** The handle column, move up and move down are enabled only while the widget's last answer has `meta.sort` equal to the table's `sort.default` (or `""` without one), `meta.filters` equal to `{}`, `meta.search.term` empty and `meta.search.fields` equal to `{}`; a `sort.default` that starts with `-` (descending) keeps them disabled, failing closed on a misconfigured server. Otherwise they stay visible but disabled, with `ui.table.reorder_default_order`. A filter `default` (D36) counts as a filter, so a server that wants reordering available on load sends no filter `default` on that table.
4. **Calls: rows on screen only.** Every move is `POST {table.endpoint}/reorder` (the `endpoint` of the table in the widget answer, D17), a plain JSON call with `X-Xitekit: 1` and CSRF, never an Inertia visit, with the D34 body `{op: "order", keys}` and the D52 answers. Move up and move down send the two adjacent on-screen keys in their new order; move up is disabled on the first row on screen and move down on the last, so no move reaches a row the user cannot see. A drag sends the keys of the rows on screen in their new order (at most 500, D68). `{op: "up" | "down"}` is not used by widgets. The renderer never names a row it did not receive.
5. **After a call.** One reorder call per widget is in flight at a time; while it or a widget request is in flight the controls are disabled and the widget's row actions wait. A failed move is rolled back first. Then:
   - success (204): the widget re-requests its `url` with its current query; an answer to a request started before the move is discarded (D72 item 5);
   - 400, 403, 404: `{message}` as escaped text, or without one `ui.state.error`, `ui.state.forbidden` or `ui.state.not_found` (D40), then the re-request;
   - 429: the message, and no re-request before `Retry-After` (D26); the rollback already shows the old order;
   - 401 and 419: the session-expiry rule of plain-JSON calls, no re-request;
   - 5xx and network failures: `ui.state.error`, then the re-request.
   A re-request that fails shows the widget's ordinary error state. Reordering changes neither the selection (keyed by table id and actor) nor the `history` keys in the page URL (D72).
6. **Server checks.** Nothing new: the reorder endpoint keeps every D52 check (header, body, `sortableRows`, scope of every key, the reorder ability), whatever the widget's flags say. The server MUST NOT read the flag as a permission.

**Security.** The flag is presentation only; the server's checks (scope of every key, ability, 404 for a table without `sortableRows`) decide every call, so a forged flag or a hand-made request gains nothing. Keys come only from rows the actor received, and every move names only rows on screen, so a move permutes only the order values of rows the actor received; rows outside the actor's scope keep their values, though their position relative to moved rows can change, as with D34. Reordering is off while filters or search hide rows. The reorder endpoint's scope equals the widget's rows (item 2), so a widget on a record page cannot move rows of another record. Keys travel only in the body, never in a URL. Not yet machine-checked: an access case posting to a widget table's own reorder endpoint (scope, ability, `sortableRows`), tracked in SEC-1.

**Behaviour to adopt.** Renderers implement items 1, 3–5 for lazy widgets (VUE-20). Servers send `reorder` only to renderers pinned on 0.6.0-alpha.14 or later (`tableFeatures` is closed), only under item 2, and keep their reorder endpoint as it is. Dictionary key `ui.table.reorder_default_order`. Fixtures: `dashboard/valid/lazy-table-reorder.json`, `dashboard/defs/tableWidgetResponse/valid/sortable-rows.json`, `detail/valid/blocks-table-reorder.json`, `dashboard/invalid/embedded-table-reorder.json`. Page tables: D93 (was open question 31).

**Why.** Reordering is the same operation on a page table and in a widget; reusing the D34/D52 call keeps one server path, `order` with on-screen keys keeps every move visible, and the default-order rule removes the ambiguity of moving rows within a filtered or re-sorted subset.

## Reorder on page tables (0.6.0-alpha.15)

### D93. Page tables reorder only in the default order, with on-screen keys

Answers open question 31 (XIT-191): page tables follow the rules D92 gave widget tables, so reordering behaves the same wherever a `sortableRows` table is shown. No JSON shape changes; renderer and server behaviour change (see the rollout below).

1. **Server.** A page table with `sortableRows` lists its rows, without a `sort` parameter, by the order column ascending, then key, with distinct order values among the rows of the actor's scope (D92 item 2). A server whose default order is something else either makes the order column the default sort or does not set `sortableRows` on that table. The renderer cannot verify this; the one misconfiguration it can detect is a descending first key of `sort.default` (item 2).
2. **Active only in the default order.** The handle column, move up and move down are enabled only while the table's current data has `meta.sort` equal to `sort.default` (or `""` without one), `meta.filters` equal to `{}`, `meta.search.term` empty and `meta.search.fields` equal to `{}`, and `sort.default` does not start with `-`. Otherwise they stay visible but disabled with `ui.table.reorder_default_order` (D92 item 3). A filter `default` (D36) counts as a filter, so a table that should be reorderable on load sends no filter `default`. The controls live in the `drag_handle` column: without one nothing is offered, and without `sortableRows` the column is not rendered.
3. **Calls.** Every move is `POST {endpoint}/reorder`, a plain JSON call with `X-Xitekit: 1` and CSRF, never an Inertia visit and never answered 303 (D24, D40), with `{op: "order", keys}` naming only rows on screen: move up and move down send the two adjacent keys in their new order and are disabled on the first and last row on screen; a drag sends the keys of the rows on screen in their new order (at most 500, D68). Renderers no longer send `{op: "up" | "down"}`; servers keep accepting them (D34, D52 unchanged). A row moves only within the page on screen; a table that needs longer moves offers a larger `perPage` (up to 500).
4. **After a call.** One reorder call at a time; while it, a table visit or the reload is in flight the controls are disabled, and sort, filter, page and action visits of the table wait for the reorder call. A failed move is rolled back first. Then the renderer reloads the rows: a partial Inertia visit of the current page `url` with its query (so the kept blank parameters of D36 survive), `only: ["data"]`, replacing the history entry, preserving state and scroll. Answers:
   - 204: the reload;
   - 400, 403, 404: `{message}`, or without one `ui.state.error`, `ui.state.forbidden` or `ui.state.not_found` (D40), as a toast (the reload's empty `errors` clears the table's error area, D33), then the reload;
   - 429: the message as a toast, and no reload before `Retry-After` (D26); the rollback already shows the old order;
   - 401 and 419: the session-expiry rule, no reload;
   - 5xx and network failures: `ui.state.error` as a toast, then the reload.
   A failed reload is handled like any failed partial visit of the table. After a 403 or 404 the controls stay disabled until the next full visit of the page (the partial reload refreshes only `data`, so a stale `sortableRows` would otherwise repeat the refusal). Reordering changes neither the selection nor the page URL.

**Security.** The default-order rule is renderer behaviour, not a control: the server's D52 checks (header, body, `sortableRows`, scope of every key, ability) decide every call, and a hand-made `up`, `down` or `order` on any in-scope rows is still accepted within them. A move from the renderer names only rows the actor received and on screen and permutes only the order values those rows hold; rows outside the actor's scope or on other pages keep their values, though their position relative to moved rows can change, as with D34. Reordering is off while filters or search hide rows. Keys travel only in the body, never in a URL, and the reload is re-authorized like any page visit.

**Behaviour to adopt.** Servers first: every `sortableRows` page table makes the order column (ascending) its default sort or drops `sortableRows`; dropping it makes the reorder endpoint 404 for every renderer (D52). Then renderers apply items 2–4 (the xitekit-vue page-table reorder). A new renderer against a server that still sorts by another column enables reordering in that order and the reload snaps the rows back while the values changed, which is why servers go first; a descending default or a filter `default` keeps reordering disabled; moves across a page boundary, which `up`/`down` allowed, are gone. The access cases `reorder-policy` and `reorder-invalid` now declare the order column `position` as their default sort (their expected answers are unchanged), and `check:cases` requires it of any case table with `reorder`. Not machine-checked: the renderer rule itself (default order only, on-screen keys).

**Why.** One rule for every reorderable table is easier to learn and to secure; a drag within a filtered or re-sorted subset reassigned order values the user could not see, and `up`/`down` across a page edge moved a row past one that was not on screen.

### D94. The record of `/resolve` and options requests

Answers open question 24. `resolveRequest` and `GET {endpoint}/options/{name}` carried no record, so on an edit form the server could not evaluate record-dependent `displayIf` / `isRequiredWhen`, keep the record itself out of its own options (a parent picker that must not offer the record or its descendants), or find locked values keyed by record (D66). D70 closed the same gap for `/validate`; this decision applies its rules to the two other form calls. Additive in the schema; `resolveRequest` stays closed, so a renderer sends `key` there only to a backend pinned on 0.6.0-alpha.16 or later; `options.schema.json#/$defs/request` is closed too, so the same pin applies to options.

1. **Request.** `resolveRequest` gains an optional `key` (`common.schema.json#/$defs/key`), sent exactly as D70 item 1 says: the form's `model.key`, with the JSON type it received, when the form has a `model`; no `key` for a form that creates. An options request of a form field (`source.options` of an `async_select`) gains the query parameter `key`, written after `search`, `limit` and `cursor` and before the D58 `values[...]` parameters, as `key=` + `encodeURIComponent(String(model.key))` (D25 encoding; the server reads `12` and `"12"` as `PUT {endpoint}/{key}` would). Options requests of filters never carry `key`, and a server ignores `key` on them: a filter has no record. In a child form (D73) `key` is the child form's own `model.key`; `X-Xitekit-Parent` travels as D73 says. Nothing else of the model travels (no `updatedAt`, `version` or `locked`).
2. **Order.** As D70 item 2: `400` without `X-Xitekit` (D24), then session and CSRF (`401`, `419`), then the throttle (`429`, D50), then the record through the actor's scope as the modal load (D59) and the save load it (`404` outside the scope or for an unknown key), then the form's ability (`403`), both with an empty body or `errorBody`, then, for options, the field (`404` for a field the actor does not have, after the ability so an actor without it cannot enumerate field names). A call that carries `X-Xitekit-Parent` follows D73 item 5 instead: the child form's ability (`403`), then the handle and the parent, then the child record by `key` (`404`). A `key` that is not a valid key (in either call `.`, `..`, an empty value, more than 191 characters, a `/` or `\`; in `resolveRequest` also `null`, an object or an unsafe integer; in an options query also a repeated `key` or a bracketed `key[...]`) is the same `404` as an unknown key, never a `422` that names it. No rule runs and no option is computed before the record is loaded. For options this is the one exception to D42's leniency: a `key` that does not resolve is a `404`, never the first page or an empty list, so a renderer can tell a gone record from an empty search.
3. **What `/resolve` computes.** The server evaluates the form for this record and actor as its load would (D59), in this order. Values of `readonly` fields are taken from the stored record, never from the request. Values of fields the actor cannot see (absent for the actor, `masked`, `sensitive`, a password) are never read from the request or from the record: a rule (`displayIf`, `isRequiredWhen`, options, a computed value) whose inputs include such a field keeps the outcome the load sent and is not re-evaluated, so the answer is never an oracle for them. Visibility (`displayIf`) is then computed from the sent values of fields the actor may edit and the stored values above; a field that is hidden by that result keeps its sent value for later calls but feeds no other rule. Locked values (D66) come from the stored state for (form, actor, `key`); when that state is ambiguous, rules that depend on them are skipped, never refused. A field in `fields` is the field as the load would send it now (masked values stay masked, a field the actor may not see is not returned), and `values` never patches a field the actor cannot see; computed `readonly` values may be patched, as without `key`. `/resolve` never consumes an upload token (D69 item 8, unchanged).
4. **What options compute.** The record MAY narrow the options by its identity (leave out the record itself or its descendants) and by stored values the actor sees unmasked on this form (a `readonly` field, or one the actor may edit). It never widens them: every option still comes from the actor's scope (Q6, D42), and an option the actor could not get without `key` is never returned with it. Options never depend on a stored value the actor cannot see (a field absent for the actor, `masked`, `sensitive`, `visible: false`, or a password), so their result set is not an oracle for it. Dependency values stay untrusted (D58, D74 item 2): a dependency on a `readonly` field uses the stored value instead of the sent one; a dependency on a field the actor cannot see is treated as empty, whatever was sent.
5. **Without `key`.** Unchanged, as D70 item 4: the server authorizes against the form (never the create ability alone), MAY skip record-aware rules and options, and MUST NOT answer `403` or `404` only because `key` is absent. A form that cannot edit a record (a create-only form, the `auth.*` and profile presets) ignores `key` and loads nothing. A server whose resolve rules and options never depend on the record MAY skip the load; it then answers as without `key`.
6. **Renderer.** On an edit form it sends `key` on every resolve and field options call to a peer on 0.6.0-alpha.16 or later. A `403` or `404` from either call is handled as D70 item 5: no field or value changes (resolve), the options error state without items (options), the form stays open, and it MAY say once that the record is gone or forbidden. It never repeats the call without `key`: that would ask about a different record set, not the same one. After a refusal of `/resolve`, or a `403` from options, it stops resolve and options calls for that form until it is loaded again (as D70 item 5 stops live validation); a `404` from options stops only that field's options calls. The save then gets its own answer.

**Security note.** The key is the record id that the edit URL and `PUT {endpoint}/{key}` already carry, so a `key` query parameter adds nothing to logs that the save URL does not; the options `GET` is a same-origin `fetch`, so its URL goes to no other origin and is not a `Referer` of anything. Every call that uses the record re-authorizes it through the actor's scope, and an unknown, out-of-scope or malformed key gets the same `404` from the same scoped query. Values the actor cannot see are read neither from the request nor from the record: rules that use them keep the outcome the load sent, and options never depend on them; the record never widens the options scope; and the renderer never falls back to a keyless call after a refusal.

**Behaviour to adopt.** Renderers send `key` on resolve and field options calls of edit forms to peers on 0.6.0-alpha.16 or later; servers that resolve or serve options with record-aware rules load the record with the rules above. A request without `key` keeps its meaning. Fixtures: `form/defs/resolveRequest/valid/{edit-key,edit-string-key}.json`, `form/defs/resolveRequest/invalid/{key-object,key-null,key-dot-dot,key-above-safe,key-empty-string,key-slash,key-too-long}.json`, `options/defs/request/valid/record-key.json`, `options/defs/request/invalid/{key-object,key-dot,key-dot-dot,key-empty-string,key-too-long,key-slash,key-backslash}.json`. No access case: the case DSL has no plain-JSON options or resolve step with an expected body yet (SEC-1).

**Why.** D70 left `/resolve` and options with the same gap as `/validate` had. One rule for the three form calls (and `generate`, D81, which already carries `key`) keeps servers and renderers simple, and reusing the load's scope and field rules keeps the key from becoming a way to probe records or hidden values.

## Still open

Two numberings are used here. `Q15`, `Q16`, `Q18`, `Q20` and `Q21` are questions of the 0.1.0-alpha.1 pull request (the `Q` list at the top of this file). The plain numbers below are cited as "open question N". They are different questions: Q21 (the native review of the translations) is not open question 21 (stat value types), and Q20 (`include=`) is not open question 20 (a detail page kind).

From the alpha.1 list: **Q15** (the DSL of `input.json` is a draft; 0.3.0-alpha.0 adds `dashboard`, request `headers` and status 400, 0.3.0-alpha.1 status 429, 0.3.0-alpha.2 filter `default`, `table.perPageOptions`, `throttle` and expected response `headers`), ~~**Q16**~~ (who issues and rotates `state.token`; resolved by D66), ~~**Q18**~~ (`tags` and `text_list` as string arrays; resolved by D60), **Q20** (`include=`), **Q21** (native review of ka and ru, and the uk apostrophe; now also the 16 keys added in 0.3.0-alpha.0, including `ui.password.new`, whose "New password" also labels the sign-up password; and the five `ui.table.ignored.*` keys of 0.3.0-alpha.2, D44, whose ka text is a best translation; and `ui.dashboard.no_value` of 0.4.0-alpha.0, D55).

New in 0.2.0-alpha.0:

1. **Non-geographic phone numbers.** Rejected for now. Should a later version accept them, and with which `country`: libphonenumber's `001`, or `null`?
2. ~~Optimistic lock precision.~~ Resolved by D67 (optional opaque `model.version`). Was: `updatedAt` has second precision, so two saves in the same second do not conflict. An opaque `version` or ETag would not have that gap.
3. ~~Reorder request shape.~~ Resolved by D34: `table.schema.json#/$defs/reorderRequest` as it is (`{op: "up"|"down", key}`, `{op: "order", keys}`, reassigning the existing order values), checked as S9 says.
4. **Mask kinds beyond phone** (email, partial, full): format and vectors.

New in 0.3.0-alpha.0:

5. **Widget refresh** (charts answered by D78 item 7; stats and tables still deferred). No polling or push for dashboard widgets yet; a page reload refreshes everything. A `refreshMs` per widget or a shared poll would need a rule against hammering lazy URLs. Lazy stats (D56) already load once per page visit and on an explicit retry only; a refresh rule would extend that.
6. **More widget types** (deferred). Lists and progress are not defined; charts are defined by D78. Lazy stats are defined by D56, and stats with text, date, instant, badge and link values by D55.
7. ~~Interaction in table widgets.~~ Resolved by `features` (D14): opt-in per widget, carried as query parameters on the lazy URL. Amended by D72: with `history: true` the state is also kept in the page URL under the widget's namespace.
8. ~~Delta comparison period.~~ Resolved by D64: optional `delta.label`, server-localized plain text.
9. ~~Layout without `shared.xk.layout` on non-auth pages.~~ Resolved by D65: `guest`, never inferred from `user`.
10. ~~Fractional and large numbers outside the dashboard.~~ Resolved by D68 (1): every wire JSON number is a safe integer, fractions are decimal strings.
11. ~~Inertia error bag values.~~ Resolved by D23: one string per key in `props.errors`, lists in the 422 body.
12. ~~Widget width without `span`.~~ Resolved by D62: a stat covers `ceil(cols / 4)` columns, a table widget the full row.
13. ~~Display links that may leave the app.~~ Resolved by D68 (2): navigation chrome is `localHref`; menu items leave the app only with `external: true`.

New in 0.3.0-alpha.1:

14. ~~Response headers and rate limits in the case DSL.~~ Resolved by D47: expected response `headers` on a protocol step (`null` for an absent header) and `throttle: {maxAttempts, decaySeconds, key?}` on forms and commands; `access/rate-limited-submit` runs the 429 with `Retry-After` and the throttled 303.
15. ~~Machine check for unique names~~ (D28, D39, D41). Resolved by D68 (3).
16. ~~Applied state of a boolean filter.~~ Resolved by D38: `meta.filters` reports the typed state (`true`/`false` for a boolean filter without `options`), the shape of a filter `default`; `table-data/valid/typed-filters.json`.

New in 0.3.0-alpha.2:

17. ~~`nullable` on filters other than `boolean`~~ (D35). Resolved by D61: informational on every type; NULL never matches an applied filter; a "not set" choice is an explicit option.
18. ~~Machine check of filter `default` validity~~ (D36). Resolved by D68 (4).
19. ~~`attrs` allowlist for `select`~~ (D45). Resolved by D63: plain `aria-*` (not the combobox state, names or id references), `data-*` (not `data-xk-*`) and `title` on the focused element, the rest ignored.
20. ~~A detail page kind~~ (D49, not Q20). Resolved by D54: `kind: "detail"`, `docs/detail.md`.
21. ~~Stat value types~~ (D49, not Q21). Resolved by D55: `valueType` `text`, `date`, `datetime`, `badge`, `link`.
22. ~~An upper bound on reorder `keys`~~ (D52). Resolved by D68 (5): `maxItems: 500`.
23. ~~`errors` required on partial reloads~~ (D33, D53). Resolved by D68 (6).

New in 0.6.0-alpha.2:

24. ~~The record of `/resolve` and options requests~~ (D70). Resolved by D94: optional `key` with D70's rules.

New in 0.6.0-alpha.5:

25. **Machine check of secret query sources** (D74 item 2). `check:schema` could reject a password, masked or `sensitive` field named in another field's `dependsOn`, and a secret column declared filterable, searchable or sortable. Both payloads validate today, so the check is breaking and waits for the next breaking batch.
26. **Multi-line created secrets** (D74 item 3). `saveResponse.secret.value` is printable ASCII without spaces, one per answer; a PEM key or several secrets per save are not covered.

New in 0.6.0-alpha.7:

27. **Other second factors** (D76 item 10). WebAuthn and passkeys, passwordless enrollment (re-authentication for `enable` without a password), codes by SMS, email or messenger, and push approval: fields, answers and the challenge choice when an actor has several factors.

New in 0.6.0-alpha.8:

28. **Paging inside an activity block** (D77). An activity block carries at most 100 entries and an optional link to a full page; a lazy `url` with a cursor, as for a lazy table, is not defined.

New in 0.6.0-alpha.10:

29. **Removing `table.createForm` and `table.editForm`** (D80). Deprecated in favour of `modal` commands; removing them rejects old payloads, so it waits for the next breaking batch.

New in 0.6.0-alpha.11:

30. **Row-specific confirmation text** (D87). `confirm` lives in the table schema, so its message cannot name the row ("Delete order A-1041?"). A per-row `confirm` in `table-data` rows, or a placeholder filled from a cell, is not defined.

New in 0.6.0-alpha.14:

31. ~~Reordering on page tables in a non-default order~~ (D92). Resolved by D93: page tables follow the D92 rule. Was: widgets enable reordering only in the default order and send only on-screen keys; page tables have no such rule, so a drag on a filtered or re-sorted page table reassigns order values within the subset. Applying the D92 rule to page tables changes renderer behaviour and waits for an owner call.
