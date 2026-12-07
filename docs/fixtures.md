# Fixtures

Everything under `fixtures/` is synthetic and generic. All JSON is canonical (`docs/canonical-json.md`); run `npm run fix:canonical` after editing. The only non-JSON file allowed is `seed.sql`.

There are two kinds of fixtures: **unit fixtures** that pin one schema, and **cases** that pin behaviour across requests and actors.

## Unit fixtures

| Path | Validated against | Must |
| --- | --- | --- |
| `fixtures/<schema>/valid/*.json` | `schema/<schema>.schema.json` | pass |
| `fixtures/<schema>/invalid/*.json` | same | fail |
| `fixtures/<schema>/defs/<def>/{valid,invalid}/*.json` | `<schema>.schema.json#/$defs/<def>` | pass / fail |

`valid*.json` and `invalid*.json` directly under `fixtures/<schema>/` work too. Every schema needs at least one valid and one invalid fixture (`npm run check:schema` fails otherwise). Some fixtures are pinned by name because the renderer and backends test against them (`REQUIRED_FIXTURES` in `scripts/validate.mjs`: the dashboard pages, the stat value types and lazy stats (D55, D56), the detail page (D54) and its blocks layout (D77), every auth preset, `auth.login` without remember-me (D31), the auth layout); deleting or renaming one fails `check:schema`.

Rules JSON Schema cannot express are checked in `check:schema` too, and a fixture that breaks one counts as invalid: input names unique within a form (D28), filter names unique within a table (D41), command keys unique within each of `buttons.global`, `buttons.row` and `actions` and within a detail page's and a dashboard's `buttons` (D39, D100), and a filter `default` that fits its filter (D36), all since D68; SearchSpec keys must be declared (wherever a SearchSpec appears, including tables inside dashboards), a dashboard's widget ids and embedded `table.id` values are unique, a money stat and a lazy stat answer are at the canonical currency scale (D19, D56), a detail page's section and block ids and item names (sections, `fields` blocks, `meta`) are unique, media ids are unique within a media block, and its items, widgets and blocks fit their columns (D54, D77), chart data fits its kind (keys per kind, equal lengths, unique keys and labels, ascending date labels, signs, gauge bounds, exact decimal comparison; D78; not checked: even spacing of time buckets and that an embedded detail chart block with no data is left out), a chart's `yMin` below its `yMax`, compared exactly, and a positive `yMax` with `yScale: "zero"` (D108), palette module ids unique in an answer and result ids unique within a module (D79), page tab ids unique with at most one active tab and user menu ids unique (D85, D86), a password input on a form carries no value (D20), and the update target of a form with a `model`, exactly `endpoint + "/" + encodeURIComponent(String(model.key))`, matches `localHref` (D25). Invalid fixtures are exempt from the UTC datetime rule, so they can show rejected offsets; byte canonicality still applies.

Some rules are requirements on servers and renderers that no checker enforces yet, because enforcing them would reject payloads that validated before (`docs/versioning.md`):

- **Labels of application fields (D29, D51).** A field a server adds to a preset form MUST carry a non-blank `label` unless a dictionary row labels it (a `ui.password.*` input, an `auth.field.<name>` key of the shared dictionaries, or an `auth.field.<name>` row the server sends in `xk.i18n`; the complete list is "Field labels" in `docs/dashboard.md`). A renderer MUST NOT render a form whose input names repeat (D51).
- **Widget namespaces (D72).** On a page with a `history` table widget, the application's own query parameters do not start with `{id}[`, and a history widget's id is not `filter`, `search`, `sort`, `page` or `strict`. The page handler echoes the page query unchanged in the page `url` and in a `Location` built from `return`.
- **Stack children (D90).** Child column names are unique among all the table's cell names; the stack itself has no cell.
- **Default order of reorderable tables (D93).** A server's `sortableRows` table lists by its order column ascending, then key, with distinct values, when no sort is asked for; `check:cases` checks only the case DSL.
- **Reorder keys (D52).** The keys of one reorder `order` are unique by `String(key)` (`[1, "1"]` is a 400); `uniqueItems` accepts `[1, "1"]`. The bound of 500 keys is `maxItems` since D68.

## Cases

A case is a directory with a `case.json` manifest (`schema/case.schema.json`). Its `id` is the directory path under `fixtures/`. `contract` lists the sections of `docs/02-schema-contract.md` it pins.

### Scenario cases (`kind: "scenario"`)

`fixtures/access/<case>/` holds the access rules of §6a and §8.3. Each case uses the same files:

| File | Schema | Content |
| --- | --- | --- |
| `case.json` | `case` | subject (`table`, `form`, `dashboard`, `auth`, `notifications` or `palette`), actors, frozen `clock`, `session` (`actor` or `guest`), `leaks` |
| `input.json` | `case-input` | language-neutral DSL: resource, scope, table, form, dashboard, sign-in flow (`auth`), notifications inbox (`notifications`) or palette search (`palette`) declaration |
| `seed.sql` | SQLite | dataset; must run on `node:sqlite` |
| `actor.json` | `case-actors` | actors by name with roles, abilities and attributes; in `auth` cases also `password`, `resetToken`, `twoFactor`, `twoFactorRequired` |
| `request.json` | `case-request` | ordered steps: method, URL, optional headers, body; in `auth` cases also `at`, `restart`, `factor` and `sameAs` (D106) |
| `expected.<actor>.protocol.json` | `case-protocol` | per step: status, body or body file (or, on a 200 page, only the schema plus `has`), schema of the body; side effects |
| `expected.<actor>.schema.json` | `table` / `form` / `dashboard` (by `kind`; auth and profile pages are `kind: "form"` with a `preset`) | the schema this actor receives |
| `expected.<actor>[.<step>].rows.json` | `table-data` | `rows` + `meta` for a table step |

A runner builds the table, form or dashboard from `input.json` against `seed.sql`, sends every step of `request.json` as each actor listed in `case.json`, and compares each response with the step in `expected.<actor>.protocol.json`. Bodies are compared as canonical JSON, byte for byte, after removing the JSON pointers listed in the step's `ignore` (used for generated values such as `runId`, and for the text of an error `{message}` whose shape a step pins, D52).

A step without `body` and `bodyFile` expects no body. For 204, 302 and 303 the body is empty; a 303 names its target in `location` (a `localHref`, compared exactly), and a 302 may. For 400, 403 and 404 the body is either empty or exactly the error shape `{message}` (`common.schema.json#/$defs/errorBody`); the message text is not compared, but nothing else may be in the body. A 429 (D26) always has that body, so a 429 step without `body` expects exactly `{message}`; a 429 step with a body names `schema: "common.schema.json#/$defs/errorBody"` or none, never a body file. A step may list expected response `headers` (D47): names compare case-insensitively, values exactly, `null` means the header must be absent, and only the listed headers are compared; `Location` stays `location`. `Retry-After` is whole seconds against the frozen `clock`. A 403 that answers `{"value": …}` fails the step.

Runners must apply the case `leaks` to the **actual** responses of every step, error bodies included, not only to the expected files. `check:cases` can only scan the expected files.

The case fixtures, `case-protocol/invalid/too-many-requests-with-location.json` among them, are conformance inputs for implementations that run the case DSL (informative, D53). A renderer or a backend library without a case reader conforms by its behaviour: it never follows a `Location` on a 429, or never sends one; it need not read these files.

`effects.db` lists rows (matched by `id`, only the listed columns) as they must be after the last step; `effects.audit` lists the audit entries the steps must have written, in order.

#### DSL (`input.json`)

The DSL is a draft. It only describes what the access cases need:

- `resource`: table, key, label column, optimistic-lock column, relations.
- `scope`: an ability that bypasses the scope, otherwise `column = actor.attributes[...]` conditions.
- Columns and fields: `see` (ability needed to receive the column or field at all), `update` (ability needed to change a field; without it the field is `readonly`), `sensitive` (`mask`, `unmask` ability for raw values, `reveal` ability for `POST …/reveal`), `visibleWhen`.
- Commands: `ability` plus per-row conditions (`rows`), and the `effect` used by the runner.
- Filters: `name`, `type`, `strategy`, the database `column`, an optional `title`, and an optional `default` (D36), sent in the table schema and applied when a step's URL has no parameter for the filter.
- `table.perPageOptions`: the page sizes the table offers (D42).
- `table.reorder`: the integer order `column` and the `ability` checked on every reorder call. The order column need not be a declared column; when the table has a `sort.default`, its first key is the order column, ascending (D93, `check:cases`).
- `form.url`: the page URL that shows a `mode: "page"` form; required for page forms (D20).
- `throttle: {maxAttempts, decaySeconds, key?}` on the form or a command (D47): at most `maxAttempts` calls per actor within `decaySeconds`, every call counts (Inertia and JSON alike); the next call is refused per D26, with the Inertia message under `key` (a form: default `email`; a command: always its command key, D40, and any other `key` fails).
- `dashboard`: page `id`, `title`, page `url`, optional `grid`, and `widgets` in order. Every widget may have `see`. A `stat` has a `value` aggregate over the resource rows inside the actor scope: `{fn: "count", where?}` (a JSON integer) or `{fn: "sum", column, currency, where?}` (money, exact decimal sum at the canonical scale of `currency`); `where` reuses the row conditions of commands. A `table` widget is lazy: its `url` serves the case `table` under the widget's own `tableId` and `endpoint` (D17) and its optional `features`.

Request steps may carry `headers` (name → value; names compare case-insensitively). A runner MUST send `Accept: application/json` and `X-Xitekit: 1` on every step whose `url` is under `/_xk/` and that has no `headers`: every plain-JSON call carries the header (D24), so existing steps need no change. A step that sets `headers` gets exactly those plus the session cookie (and, on an Inertia `GET`, `X-Inertia-Version`, D30): Inertia visits set `X-Inertia: true` and get no `X-Xitekit`, and a step under `/_xk/` that sets headers without `X-Xitekit: 1` tests the rejection and expects 400. Steps outside `/_xk/` (page URLs) without `headers` are classified by the case, never sent bare (a bare request is a document request, D48): a runner MUST send a `GET` of the case's `table.url` as the plain-JSON table data call, with `Accept: application/json` and `X-Xitekit: 1` (an in-process runner gives it the plain-JSON class), and a `GET` of any other page URL (`dashboard.url`) as an Inertia visit, with `X-Inertia: true` and `X-Inertia-Version` (D30). A server tells the clients apart by `X-Inertia: true` first, then `X-Xitekit: 1`, and treats anything else as a document request (D48).

Page visits (the page of a page form, and its submits) send `X-Inertia: true`; an Inertia `GET` also sends `X-Inertia-Version` with the backend's current asset version (D30; the expected pages pin `version: ""`, so the cases run against a backend without a versioned build, whose version is `""`; such a backend treats an absent header as a match, so a runner may send it empty or leave it out, D53); the answer is the whole Xitekit page, written inline as `body` with `schema: "page.schema.json"` and compared as canonical JSON (an unversioned page has `version: ""`). Bodies of steps that name a schema are also checked against the rules JSON Schema cannot express (SearchSpec keys, dashboard ids, password inputs without a value).

For a dashboard case, the step that requests the page URL (`dashboard.url`) is compared on the page payload, `props.schema` of the Xitekit page (D16), against `expected.<actor>.schema.json`. Lazy widget answers (`tableWidgetResponse`) are written inline in the protocol step as `body`, with `schema: "dashboard.schema.json#/$defs/tableWidgetResponse"`.

#### Conventions for expected output

These keep expected files byte-stable across backends:

- Optional keys are emitted only when they carry information. Tables always emit `filters`, `buttons.global`, `buttons.row`, `actions` and `selectable`; `search` only when declared; `can` is not emitted by the access cases.
- `meta` always has `search: {term, fields, strict}` and `ignored`. `meta.selection` is present exactly when the table is selectable.
- Rows carry `buttons` exactly when the actor sees row commands, and `selectable` exactly when the table is selectable.
- Cells by column: `id` and `plain` → `{v}`; `badge` → `{v, text, color}`; `money` → `{v, format, formatted}`; `phone` → `{v: {number, country}, format, formatted}` with the international format; `null` values → `{v: null}` plus `format` when unmasked. `actions`, `checkbox` and `drag_handle` columns have no cell.
- A masked value is `•••• •• ` followed by the last `keep` digits. The prefix is constant so the mask does not leak the length. Masked cells are `{v: mask, masked: true}`.
- `meta.ignored` lists rejected query parameters in query-string order. `filter[k]` where `k` is a sort or filter field of a visible, unmasked column without a filter `k` is `not_allowed` (`unknown` and `masked` are tried first); a `perPage` outside `perPageOptions` falls back to `perPage` and is `not_allowed` with its value; without `perPageOptions` any `perPage`, the table's own size included, is `disabled` (D41, D42). A parameter on a hidden column is reported as `unknown`, the same as a column that does not exist; masked columns are reported as `masked`. `value` is only echoed for unbracketed parameters (`sort`, `strict`, `search`, the legacy `filter=a:1;b:2` string, `perPage` on any table (`not_allowed` when the table does not offer it, `disabled` without `perPageOptions`, D42), and `page` on a lazy dashboard widget with pagination off, reason `disabled`).
- Order of checks for row-level calls: scope (404) → column or command applies to the row (404 or 403) → ability (403); a reorder call checks its header and body first (400, D52). A call that names several rows (reorder `order`) is 404 as a whole when any of them is outside the scope, and changes nothing.
- Invalid filter values are 422 with `validation-error.schema.json` and the `table.filter.invalid` message (`{filter}` is the filter title) for a plain-JSON table data step; an Inertia visit of the table page (`X-Inertia: true`, full or partial) is answered 200 with the Xitekit page, the invalid filter dropped and its message in `props.errors` (D48). A table step on the page URL without `headers` is sent as the plain-JSON call (`X-Xitekit: 1`, see the runner rule above). A `text`, text range or `async_select` value with a control character is invalid (D41), tested after the blank test and the trim (D37): `filter[name]=%09` is blank, `filter[name]=Al%09pha` is invalid; an invalid value never appears in `meta.ignored`. A `boolean` filter without `options` accepts exactly `filter[x]=1` and `filter[x]=0`; any other value is invalid (D32). A blank parameter, or no parameter for a filter without `default`, is *any*; `0` matches false only, never NULL, also on a `nullable` boolean filter (D35). Keys are dotted: `filter.status`, `filter.updatedAt.from` for one bound, `filter.updatedAt` for the range as a whole (`from` after `to`).
- `meta.filters` carries the typed state (D38): `true`/`false` for a boolean filter without `options`, the declared option value with its type, safe integers, or decimal strings for fractional values, for number filters (D68), strings for dates, text (trimmed) and `async_select` values (as sent).
- A filter `default` (D36) is applied when the request has no parameter for the filter and reported in `meta.filters`; a blank parameter (`filter[x]=`, every value empty or whitespace, D37) applies nothing, reports nothing and is not a 422. Text values are trimmed of Unicode White_Space (the blank-test set, N3; `%C2%A0Alpha` is `Alpha`); other values are read as sent. A range with one bound is half-open. A blank parameter of a shape the filter does not take (`filter[flag][]=` on a scalar filter) is blank too; on a lazy widget with `features.filters` off every `filter[...]` is `disabled`.
- The legacy `filter=a:1;b:2` string is not parsed and not an error: it is ignored like any unknown parameter (`{param: "filter", value: "a:1;b:2", reason: "unknown"}`) and the page is the unfiltered list inside the scope.
- Reorder (`POST {endpoint}/reorder`, `table.schema.json#/$defs/reorderRequest`, confirmed by D34; renderers send only `order` with on-screen keys since D92/D93, servers still accept `up`/`down`): `up`/`down` swap with the neighbour among the rows the actor can see; `order` reassigns the order values the named rows already hold. Success is 204. Checks run in the order of D52: no `X-Xitekit: 1` (400), a body that breaks `reorderRequest` or names a row twice by `String(key)` (400 with `{message}`: the step's `body` is `{message}` with `"/message"` in `ignore`, so the shape is compared and the text is not; `check:cases` requires that on every reorder 400 sent with `X-Xitekit: 1`, while the 400 without the header may be empty, D24), a table without `sortableRows` (404), the scope (404), the ability (403) (`access/reorder-invalid`).
- Field `visible` is emitted only when `false`.
- Validation messages come from `i18n/en.json` (`form.validation.required` is `{attribute} is required.`).

`check:cases` enforces the file set, step alignment with `request.json`, the conventions above that can be linted, and the `leaks` list: none of those strings may appear in what the listed actors receive (`meta.ignored` is excluded because it echoes client input). A leak value is matched as a substring and, when it has at least 7 digits (more than any mask `keep` in the case), also on digits only: any 7 consecutive digits of the leak inside the digits of a received string count. That catches formatted forms of a phone number (`+380 50 123 4567`, `050 123 4567`) without matching the mask `•••• •• 4567` itself.

Options cases (D101): a form field of `input.json` with `source: {label}` takes its options from the case resource inside the actor's scope, ordered by key. For every `GET {form.endpoint}/options/{name}` step (no query), `check:cases` recomputes the whole answer from `seed.sql` (`200`, `options.schema.json`, exactly `{hasMore: false, items: [{label, value}]}`, `cursor` absent or `null`) for an actor who may see the field, and requires `404` for a hidden or unknown field, and `403` first for an actor without the form's `save` ability (D94). No `ignore` pointers and no `429`; a `400` is accepted only on a step that omits `X-Xitekit`. `source` is only for `async_select`; `source.label` is `resource.label` or the field declares `see`, never a sensitive or password field, and has no `NULL` in scope. Label values of out-of-scope rows and of hidden fields must be declared in `leaks` for that actor.

Live validation cases (D102): for every `POST {form.endpoint}/validate` step, `check:cases` requires, with `key`, the record through the actor's scope first (`404` for a key outside the scope, unknown or malformed, before the ability), then `403` without the form's `save` ability, both as steps without `body`, `bodyFile` or `schema`; `200` with exactly `{errors: {}}` for a field the actor's save would not write (absent, masked, readonly, unknown), whatever value was sent; and for a writable field `422` with exactly the catalog's message under that field when the DSL rules refuse the value (`required`, `options`, a clearly short phone), `200 {errors: {}}` when they accept it. No `ignore` pointers; steps the oracle cannot judge (whitespace-only text, `inputType`, `confirmation`, `dependsOn`, `source`, `visibleWhen`, other types) are refused; only the canonical decimal string names an integer key; a `400` is accepted only without `X-Xitekit`, and throttled or page forms are refused (no `429`).

Resolve cases (D103): for every `POST {form.endpoint}/resolve` step (body exactly `{changed, values[, key]}` with `changed` among `values`, no query), `check:cases` applies D102's key and ability rules, then requires exactly `{fields: [], values: {}}` when `changed` is a field the actor cannot write (absent, masked, readonly, unknown), whatever was sent; for a writable one, `fields` names only dependents (`dependsOn`, `visibleWhen`) the actor sees whose other inputs it sees unmasked and `values` only those it sees unmasked (a `visibleWhen` dependent only to `null`), and every `visibleWhen` dependent of `changed` is listed with the visibility the sent value gives it. A `400` only without `X-Xitekit`; no query, fragment or `ignore`; inline body; a key needs a case resource; throttled and page forms and a change of a field with its own `visibleWhen` are refused. Required form cases declare the names of fields absent for an actor inside the scope as `leaks`.

Notifications cases (D104, subject `notifications`): `input.json` `notifications` maps the inbox table (owner column = actor `id`) and optional `badges` counted over the case resource inside the scope. `check:cases` replays the steps against the seed: `GET /_xk/notifications` (no query) is exactly the actor's own rows newest first with `unreadCount`, `hasMore: false` and `menuBadges` for the badges the actor may see (`0` is `null`); `POST /_xk/notifications/{id}/read` is `204` for the actor's own row and `404` for any other id; `read-all` is `204` and marks only the actor's rows. Other actors' titles, messages and URLs, and hidden badge ids, must be declared `leaks` that hold for every step, and `effects.db` lists every row's read state after the last step.

Palette cases (D105, subject `palette`): `input.json` `palette` declares the ability and modules over the case resource (`see`, `search` columns with optional `unmask`, title and subtitle columns, URL). `check:cases` computes every `GET /_xk/palette` answer: `403` without the ability; `{modules: []}` for `module`/`cursor` requests and missing, short, long or control-character terms; otherwise visible modules with rows inside the scope matched on columns the actor may match, by key (`{key}` URL-encoded), with `no-store`. Titles of matching rows the actor cannot reach and hidden module ids must be declared leaks.

Enumeration pairs (D106, `subject: "auth"`): a step with `sameAs` repeats an earlier submit (or the visit after it) for an email no account has. `check:cases` requires both expected answers to be equal and to match the preset's answer (login `422` `auth.failed`, forgot `200` with `auth.forgot.sent`, register `200` with `auth.register.sent` to the done page and never signed in (D107), reset `422` `auth.reset.invalid`, or the Inertia `303` with twin visits). A runner keeps one guest session, has the adapter lift the D26 submit limits (a `429` is inconclusive), and also compares the two actual answers with each other after replacing the unknown email by the known one (on visits: `component`, `url`, `props.errors`, `props.xk.notify` without toast ids, form `values`).

`check:cases` also fails when one of the required access cases is missing (`account-enumeration` (D106, D107), `action-per-row-policy`, `column-hidden`, `dashboard-widgets`, `fill-ignores-masked`, `filter-invalid-422`, `form-readonly`, `hidden-not-saved`, `locked-selection`, `masked-sort-blocked`, `notifications-scope` (D104), `options-scope` (D101), `page-form-errors`, `palette-scope` (D105), `rate-limited-submit`, `reorder-invalid`, `reorder-policy`, `resolve-scope` (D103), `reveal-audit`, `scoping`, `table-query-rules`, `validate-scope` (D102), and the two-factor cases `two-factor-attempt-cap`, `two-factor-challenge`, `two-factor-enrollment-guard`, `two-factor-expiry`, `two-factor-no-bypass`, `two-factor-settings-actions`, `two-factor-throttle`; the list is `REQUIRED_ACCESS_CASES` in `scripts/check-cases.mjs`) and when a directory under `fixtures/access/` has no `case.json`.

For `subject: "dashboard"` it also checks, per actor: the received widgets are exactly the declared widgets whose `see` ability the actor holds, in declared order; `count` and `sum` stats equal the values recomputed from `seed.sql` inside the actor scope; a lazy widget step answers 400 when the runner sends no `X-Xitekit: 1`, 403 without `see`, and otherwise 200 with `{table, data}` whose `table.id` and `endpoint` are the widget's and whose table passes the same lint as table cases; and a widget `tableId` differs from the full-page table id.

For `subject: "form"` with a page form (D20, D22) it checks, per actor and per submit (`POST {endpoint}`, `PUT {endpoint}/{key}`):

- an Inertia submit (`X-Inertia: true`) is never answered 302 or 422. A 303 whose `location` equals `form.url` (query included) is a failed submit: the next step must be the Inertia visit `GET` of exactly that `location`, answered 200 with a non-empty `props.errors`. A 303 elsewhere is a successful save and is not checked further, except that it never points at the endpoint.
- a JSON client (no `X-Inertia`) is answered 422 with `schema: "validation-error.schema.json"` for a failed submit, never 302 or 303.
- a rate-limited submit (D26) follows the same split: an Inertia submit is never answered 429 (it gets the 303 above), a JSON client may get 429 with `{message}`.
- with a declared `throttle` (D47): calls up to `maxAttempts` are never 429; each later call is 429 with `Retry-After` equal to `decaySeconds` (a JSON client) or 303 with `"Retry-After": null` whose next visit carries `key` in `props.errors` (an Inertia visit). A listed `Retry-After` is whole seconds and only on a 429, and a 429 never pins it absent with `null` (every case). The same count applies to a command with `throttle`, whose message key is always the command key (a different `key` fails).

For every form case, no non-empty password value submitted in a step (`inputType: "password"` fields of `input.json`, and `<name>_confirmation` for a field with `confirmation: true`) occurs in anything the actor receives, `location` included; the `leaks` scan covers `location` too.

For a table case whose `input.json` declares a filter `default` (D36, D37) it checks, per actor the filter is visible to, that the expected table schema sends the default, that every `GET` step answered with rows reports exactly the default in `meta.filters` when its URL has no parameter for the filter, and that a parameter whose every value is blank leaves the filter out of `meta.filters` (`access/table-query-rules`).

For a table case it also checks the answers to action calls (D39, D40): a `POST {endpoint}/buttons/{key}` step sent as an Inertia visit is answered 303 (never to the endpoint), 403 or 404; a JSON step is never redirected, its 200 names `command.schema.json#/$defs/buttonResponse` (a 204 without a body is allowed) and its 422 `validation-error.schema.json`; a step to the `buttons/` or `actions/` path of a dashboard widget table is never an Inertia visit and never answered 303, and its `buttons/` answers are checked like any JSON client's (a 200 names `buttonResponse`, a 422 `validation-error.schema.json`). An Inertia `GET` of the table page (`table.url`) is never answered 422, and its 200 is a Xitekit page (D48). A 422 of a table step never names (`filter.x`, `filter.x.from`, `filter.x.to`) a filter whose parameters are all blank (D37).

For `subject: "auth"` (D91) a case runs one actor whose `actor.json` entry carries the credentials a runner provisions through the backend's test adapter (`password`, `resetToken`, `twoFactor` with the TOTP `secret`, `recoveryCodes` and `lastStep`, the policy flag `twoFactorRequired`); `case.json` `session: "guest"` starts signed out. `input.json` `auth` declares the login, challenge, reset (with `endsAt`) and settings pages and endpoints, the guard's `exempt` endpoints, the intended `home`, the challenge `lifetimeSeconds` and `maxAttempts`, and the per-actor `throttle`. Request steps may carry `at` (seconds after `clock`, never going back), `restart: true` (the runner drops non-persistent cookies first) and `factor` (`totp` with `offset`, `recovery` with `index`, or `wrong`), which declares the code the body submits. `check:cases`:

- recomputes every declared code (RFC 6238, HMAC-SHA1, 6 digits, 30 s) from the actor's secret and the step time, and fails a `wrong` code that a server could accept;
- replays the steps against D76 and checks each expected answer: login (challenge redirect, also while throttled), challenge page and submits (window `t-1..t+1`, last accepted step, recovery codes once, lifetime, `maxAttempts`, per-actor throttle across challenges, invalidation by a password reset), the password reset (ends at the login page), visits of `home` and other pages (signed in, signed out, or confined to the settings page while the actor must enroll), and the settings actions (400 for Inertia or a missing `X-Xitekit`, 403 when not offered, 422 under `current_password`, 409 for `confirm` without a pending setup);
- treats the password, reset token, secret, recovery codes and every submitted `totp` or `recovery` code as leak values; runners apply the same values to the actual answers, and configure the backend from `auth`;
- fails steps on boundaries D76 leaves open (exactly at a lifetime or window edge, a challenge exhausted by the failure that locks the actor), a challenge or confirm submit with both or neither code field, a lock that depends on failures before a successful sign-in, a settings action while signed out, and `at`, `restart` or `factor` in a case of another subject.

A 200 page step may name only `schema: "page.schema.json"` without `body`: it is checked against the schema plus the pointers listed in `has`, and its content is the backend's own. In an `auth` case a runner accepts 302 or 303 for a `GET` step that expects 302 (a redirect that answers a `POST` is always 303), and a step with `schema: "auth.schema.json#/$defs/response"` compares only `/redirect`. A leak entry may list `steps`: it then covers only those answers (the account stays out of the guest steps while signed-in pages carry `xk.user`).

For every case, a step under `/_xk/` that sets `headers` without `X-Xitekit: 1` and without `X-Inertia` must expect 400 (D24).

### Search cases (`kind: "search"`)

`fixtures/search/<case>/case.json` shares `seed.sql`, `input.json` and `actor.json` from `fixtures/search/`. Each case gives a `SearchSpec`, a page URL and the expected matching keys as a set (`expected_ids`, ascending), plus `expected_ignored`. Search runs in the same `SELECT` as scope and filters.

Rules the search cases pin (see `schema/search.schema.json`):

- Tokens split on Unicode White_Space (U+00A0 yes, U+FEFF no); `minLength` counts code points. PHP needs `preg_split('/\p{White_Space}+/u', …)` and `mb_strlen`; Rust `split_whitespace` and `chars().count()` already agree.
- Case folding is Unicode default case mapping, independent of locale, on both sides of the comparison (`docs/decisions.md`, Q9):
  - SQLite: `lower()` folds ASCII only; register a Unicode lowercase function (PDO `sqliteCreateFunction`, rusqlite `create_scalar_function`).
  - PostgreSQL: use an ICU or `C.UTF-8` collation, or an explicit `COLLATE`; under `C`, `lower()` leaves Cyrillic unchanged.
  - MySQL / MariaDB: use an explicit accent-sensitive collation; `_ai_ci` collations (the MySQL 8 default) also make LIKE ignore diacritics, so `é` matches `e`.
- Every LIKE is `LIKE ? ESCAPE '\'`, in every mode and on every database. SQLite has no default escape character, so without the clause `spare\_part` matches nothing there (`strict-escape`).
- `search[key]=` runs the global pipeline on one key: LIKE for a field or relation field, `=` for an `exact` key (`field-exact-*`).
- Strict mode searches root fields only; `search[relation.field]=` is ignored with reason `disabled` (`strict-relation-key`).
- `enabled: false` ignores `search=`, `search[key]=` and `strict=` with reason `disabled` (`search-disabled`).
- A column the actor cannot see (`see` in `input.json`) drops out of `fields`, `exact` and `allowlist`; `search[hidden]=` is `unknown` (`hidden-column-key`).
- `keyExact` reads a digits-only fragment as an integer without loss: `007` is key 7, a value above 2^63−1 matches no key.
- `allowlist`, `normalize` and `strategy` keys must be declared in `fields`, `exact` or a relation; `check:schema` rejects a SearchSpec that breaks this, wherever it appears.

### Widget query cases (`kind: "widgetQuery"`)

`fixtures/widget-query/namespace/case.json` holds D72 vectors: `read` maps the decoded page query (ordered `[key, value]` pairs), a widget `id` and its `features` to the query of the widget's lazy request; `write` maps the page query, the widget and its state (bare pairs) to the new page query. `serialize` (D74) maps pairs to the query string the WHATWG urlencoded serializer writes, so keys and values holding `&`, `=`, `#`, `%` or `+` never inject a parameter. `check:vectors` recomputes both with a reference oracle, and renderers run the same vectors against their own encoder.

### Codec cases (`kind: "money"`, `kind: "phone"`)

`fixtures/money/{canonicalize,divide,convert,format}/` and `fixtures/phone/parse/` hold input → output vectors. Money arithmetic is exact decimal: HALF_EVEN for division and conversion, HALF_UP for display.

- **Canonical scale = ISO 4217 minor unit**, from ISO 4217 List One (edition in `data.iso4217`). It is not the CLDR currency digits: CLDR displays HUF, IQD, IDR, COP and others with 0 digits, but `12.5 HUF` is `12.50` and `1.5 IQD` is `1.500` on the wire. Codes whose ISO minor unit is "N.A." (XAU, XDR, XTS, XXX, ...) are not money.
- **Display scale = CLDR currency digits** unless the vector gives `scale`. PHP `NumberFormatter` rounds HALF_EVEN by default; set `NumberFormatter::ROUNDING_MODE` to `ROUND_HALFUP` to match the vectors.

#### Data versions (`data` in the manifest)

Display strings depend on external data. The manifest records the versions the expected strings were produced with: `data.cldr` and `data.icu` for money `formatted`, `data.libphonenumber` for phone display strings and validity, `data.iso4217` for minor units. Scenario cases that contain money or phone display strings record them too.

A runner compares values (`v`, amounts, E.164 numbers, ids, errors) always, byte for byte. It compares data-dependent strings (`formatted`, `international`, `national`, `uri`) byte for byte only when its own versions match the recorded ones; otherwise it skips them and prints a visible warning naming both versions. `check:vectors` behaves the same way; with `XK_STRICT_DATA=1` (set in CI, which pins Node.js 22.23.5 with ICU 78.3 and CLDR 48.0; while CI is disabled, set it locally on that Node.js version before every merge that touches vectors or data-dependent fixtures, and before a release) a mismatch fails instead.

## Reference oracle

`npm run check:vectors` recomputes every search, money and phone expectation:

- Search runs on `node:sqlite` with user functions for Unicode lowercase and the normalizers, because SQLite's own `lower()` folds ASCII only.
- Money uses BigInt arithmetic, an ISO 4217 minor-unit table for the canonical scale, and `Intl.NumberFormat` with string input for display only, so no value goes through a float.
- Phone uses `libphonenumber-js` (max metadata).

The oracle documents semantics. It is not a backend and does not run the scenario cases.
