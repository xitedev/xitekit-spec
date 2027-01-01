# Changelog

## [Unreleased]

## [1.13.0] - 2027-01-01

Minor: active sign-ins in the profile (D254, XIT-599), remembered browsers (D255, XIT-602) and confirmation of a new browser (D256, XIT-605). Additive: two presets with their state key and answer shapes; sent only to renderers pinned on this release.

- **D254:** new preset `profile.sessions`: where the actor is signed in now (browser, system, kind of device, address, times; closed `sessions` state without a session id or a user agent string), plain-JSON calls that end one sign-in or every other one, both re-authenticated, answered by `auth.schema.json#/$defs/sessionsResponse`. An ended sign-in is refused at its next request and never comes back. D253 item 5 is amended: the failed-password counter belongs to the actor and the sign-in, with a ceiling per actor; counting per actor alone still conforms. Dictionary keys `auth.profile.sessions*`.
- **D255 (XIT-602):** a remembered browser behind the field `remember`: one token per browser, stored as a hash, replaced at every return with reuse detection, a hard end, shown in the list of D254 (`rememberedUntil`, `auth.profile.sessions.remembered`) and ended there. Off by default. D254 items 2, 5 and 6, D161 item 2 and D244 are amended for it. Additive.
- **D256 (XIT-605):** confirmation of a new browser: preset `auth.browser`, a mailed one-time code for an actor without two-factor, `POST /_xk/auth/browser/resend` answered by `auth.schema.json#/$defs/browserResponse`; dictionary keys `auth.browser.*`. Off by default. Amends D76 items 5 and 10 and D215 item 4. Additive.

### Behaviour to adopt

- Backends that offer remember-me: the remembered browser of D255 in place of the framework's token.
- Backends that offer it: the confirmation of a new browser (D256).
- Backends: a registry of sign-ins (D254 items 4 and 5), the page and its calls, the password counter of item 6.
- Renderers: the page with its dialog (D254 item 7) and the line of a remembered browser (D255 item 7); the page `auth.browser` with its resend button (D256).

## [1.12.0] - 2026-12-31

Minor: password confirmation before a protected call (D253, XIT-596). Additive: an optional shared key, a preset and an endpoint; older renderers treat `423` as a failed call.

- **D253:** a plain-JSON call may answer `423` before the action runs; with `xk.passwordConfirmation` the renderer asks for the password in its own dialog, confirms it at `POST /_xk/auth/confirm-password` (`204`, `422`, `429`) and sends the call again once. The confirmation page of an Inertia visit is the preset `auth.confirm`. A `423` prompts only with `X-Xitekit-Confirm: password`; an Inertia visit gets `303` to the page, never `423`; one failed-password counter per actor; the confirmation dies with the login session. Dictionary keys `auth.confirm.title`, `auth.confirm.body`, `auth.confirm.submit`, `auth.confirm.failed`.

### Behaviour to adopt

- Backends that confirm passwords: `423` with `X-Xitekit-Confirm: password` before the action, the endpoint with the shared throttle, the binding to the login session, the `auth.confirm` page with a `303` for Inertia visits, `xk.passwordConfirmation` for renderers on this release.
- Renderers: the dialog and one retry (D253 item 7), the `auth.confirm` page texts.

## [1.11.0] - 2026-12-27

Minor: every command has an icon (D251, XIT-589) and a formatting locale with numeric dates (D252, XIT-592). Additive: the icon member stays optional on the wire; older renderers ignore `locale` and read `numeric` as `medium` (D115).

- **D251:** every command has an icon. Backend builders refuse a command without `icon`; the member stays optional on the wire (no payload becomes invalid) and a renderer shows a stand-in where the icon is the whole button.
- **D252:** `xk.datetime.locale`, the locale that formats dates and times apart from the interface language, and `dateStyle: "numeric"` (`26.12.2026` in `uk`). Additive; older renderers ignore `locale` and read `numeric` as `medium` (D115). Fixtures `shared-props/defs/datetimeSettings/valid/{uk-numeric,en-gb-numeric}.json`, `invalid/{locale-underscore,date-style-unknown}.json`, `shared-props/valid/app-datetime-locale.json`.

### Behaviour to adopt

- Backends: the application-facing builder refuses a command without `icon` (not when rebuilding a command from a spec payload or case input).
- Renderers: a stand-in icon for a command without one where the icon is the whole button.
- Renderers: format dates and times with `xk.datetime.locale` when sent and support `dateStyle: "numeric"` (D252 item 2). Backends: a builder for both.

## [1.10.0] - 2026-12-25

Minor: the change log reads an application's own events, notes, named logs and an entry reach (D250, XIT-582). The storage schema `change-log.schema.json` accepts more rows, one dictionary key; no wire schema and no required case changes.

- **D250:** `event` and `description` may be an application's own event (`$defs/ownEvent`: lower-case, digits and `_`, at most 64 characters, never a model event), written only by the backend's `record` helper with D249's write rules; its `attribute_changes` holds only non-empty sides, and `{}` without `secretChanged` is a note. `check:schema` now checks that `description` equals `event`. Own events show their declared title (else the stored name) and are options of the `event` filter; one with changes or a changed secret is hidden like an update and its entry page sends a `changes` block with `event` `updated` (both `old` and `new`, `null` for a side not stored); a note shows to everyone who reaches the record, with no `changes` block. The registry may name the logs it reads (with two or more, a `log` filter after `type`) and narrow every surface by columns of the activity table itself; both run in the query and fail closed. Fixtures `fixtures/change-log/valid/{own-event,own-event-one-side,own-event-secret-only,note}.json` and invalid ones. `check:cases` refuses a `changeLog` case seed with an own event until the DSL models them. Dictionary key `ui.changes.filter.log`.

### Behaviour to adopt

- Backends: read own events and notes by D250 items 2 to 5 (xitekit-rs before 1.8.2 showed them as `updated`), offer named logs and an entry reach on request (in the query, failing closed), write own events only through `record` and refuse event and log names outside `ownEvent` (xitekit-rs 1.8.2 does not refuse them yet).
- Renderers: the dictionary key `ui.changes.filter.log`.

## [1.9.0] - 2026-12-20

Minor: a change log of records with a built-in page (D249). A new storage schema `change-log.schema.json`, a new detail block `changes`, dictionary keys `ui.changes.*`, a vector kind `changeLogSecret`, a DSL subject `changeLog` and a required case `access/change-log` (`since: "1.9.0"`).

- **D249:** opted-in models write one entry per create, update and delete in the write's transaction, in the spatie laravel-activitylog v5 `activity_log` layout (morph names only), with `properties.xitekit {v, origin, secretChanged?, scope?}`; secret attributes (declared, hidden, encrypted, or secret by name per `changeLogSecret`, vectors `fixtures/change-log-secret/names`) are never stored and a stored secret-named value is never read; `origin` (`ui`, `api`, `mcp`, `console`, `queue`, `system`) is set by the server only. Reading goes through a subject registry (ability, scope, fields, optional scope snapshot) and is filtered in the query; the built-in list (`change-log` table), entry page (`change-log.show` with a `fields` and a `changes` block) and the record history block show only entries, fields and causers the actor may see, masked items without values, and one bare `404` for a hidden or unknown entry.

### Behaviour to adopt

- Backends: the opt-in, write rules, registry, list, entry page and history helper of D249; pass `access/change-log` and the secret-name vectors; send a `changes` block only to renderers pinned on 1.9.0 or later.
- Renderers: draw the `changes` block (field, before, after; masked items; the event badge) and the new dictionary keys.

## [1.8.0] - 2026-12-20

Minor: the development MCP server for coding agents (D248). A new schema `dev-mcp.schema.json`, two pinned fixtures (`dev-mcp/valid/xitekit.json`, the tool list; `dev-mcp/defs/redaction/valid/keys.json`, the redaction allowlist) and three vector kinds. No existing wire shape changes.

- **D248:** a stdio-only server with two runtime locks (`XITEKIT_DEV_MCP=true` and the environment `local` or `testing`), with six read-only tools: `search-docs` and `read-doc` over the docs of the installed versions (`docsIndex`, `devDocsPage`, `devSearch`), `list-pages`, `describe-page` (each declared element with its ability and whether the user receives it), `page-schema` (the payload a user receives, run through the GET handler in a rolled-back transaction with fakes, values redacted by an allowlist over the wire schemas, answered only when the payload validates) and `doctor` (stable finding codes, setting names but never values). New vector kinds `devSchema` (`fixtures/dev-schema/redact`), `devDocsPage` (`fixtures/dev-docs/page`) and `devDocsSearch` (`fixtures/dev-docs/search`); `check:vectors` also checks that the allowlist classifies every wire-schema property and that no access case's expected page payload keeps a seed literal or a leak value after redaction.

### Behaviour to adopt

- Backends: the server and its two locks, the run in a rolled-back transaction with faked side effects, the six tools with the tool list word for word, the docs index at build time (vendor the spec's `docs/`), the redaction table, the conformance of D248 item 6 in the case runner, and a coding-agents guide.
- Renderers: ship `docs.json` (a `docsIndex`, `source: "renderer"`) and the spec version in the package. No rendering change.

## [1.7.0] - 2026-12-19

Minor: table export to CSV and XLSX (D245), personal saved table views (D246), and one order and search rule on every database with opt-in Latin accent folding (D247). Additive keys, endpoints, shapes, dictionary keys, vector kinds and two required cases (`since: "1.7.0"`, so a conformance claim for 1.6 stays valid).

- **D245:** `table.export` (`formats` csv/xlsx, `maxRows` 1 to 100000, `delimiter`, `filename`), sent only to an actor with the server's export ability (never implied by `see`). `GET {endpoint}/export?format=` streams every row the data call would list with the same filters, search, sort and selection (`page`/`perPage` ignored), only visible columns, masked cells as their mask, `sensitive` columns masked in the file for every actor, `422 export` over `maxRows`; CSV is UTF-8 with BOM, CRLF, RFC 4180, with a `'` guard on cells and titles that start with tab, CR or LF or whose first non-White_Space character is `=`, `+`, `-`, `@` or a fullwidth form (a plain number in a number column excepted); XLSX writes values only (no formula, no `t="str"`, no defined name or external link, `_xHHHH_` escapes). `Content-Disposition` `attachment` with an ASCII `filename` and RFC 8187 `filename*`, `no-store` on every answer. New vector kinds `exportCell` and `exportFilename` (`fixtures/export/*`), case protocol step `export`, required case `access/table-export`, dictionary keys `ui.table.export.*`.
- **D246:** `table.views` (`max`, per-actor `defaultState`); `GET`/`POST {endpoint}/views`, `GET`/`PUT`/`DELETE {endpoint}/views/{id}` with `view`, `viewList`, `viewSaveRequest`, `viewUpdateRequest`, `viewSaveResponse`. Views are personal (actor, tenant, table): a foreign, unknown or deleted id is one bare `404`; a save keeps only the pairs valid for the actor and lists the dropped ones in `meta.ignored` (`page` is always dropped, as `not_allowed`), every answer shows the state reduced to what the actor may use now, `no-store` on every answer. Required case `access/table-views`, dictionary keys `ui.table.views.*`; case protocol step key `reissue` (a captured view id that later answers carry again is no leak value).
- **D247:** NULLs sort last in both directions (`sortNulls: "first"` on the server opts out) and the resource key ascending is always the last sort key; `SearchSpec.foldAccents` folds Latin accents only (NFD, drop Mn after a Latin base, NFC) and never `й`, `ї`, `ё`, `ў`. New vector kind `sort` (`fixtures/sort/nulls`) and `fixtures/search/fold/*`.

### Behaviour to adopt

- Backends: the export endpoint with the guard, file names and `maxRows` of D245; the view store, endpoints and reduction of D246; NULLS last, the key tie-breaker and `foldAccents` of D247 on every table data call, widget table and export; pass `access/table-export`, `access/table-views` and the new vectors; send `export` and `views` only to renderers pinned on 1.7.0 or later.
- Renderers: an export control that downloads with `fetch` and `X-Xitekit: 1` (the current query without `page` and `perPage`, the name from `Content-Disposition`, `422`/`429`/`403` in a toast); a views menu (apply by URL, save, rename, delete, default) with the default view's one `replace`. No renderer change for D247.

## [1.6.0] - 2026-12-13

Minor: an idle-session warning (D244, an additive shared key, a response shape, a protocol endpoint and dictionary keys) and a server rule that the notifications poll never extends an idle session.

- **D244:** `xk.session` (`sessionSettings`: `idleSeconds` 900 to 86400, `warnSeconds` 30 to 600) on `app` pages of a session the server ends when idle; `GET /_xk/session` answers `sessionStatus` `{remaining}` without extending the session, `POST /_xk/session` (CSRF, only on the user's click) extends it; the renderer warns `warnSeconds` before the end in a modal with "stay" and "sign out", checks the status first so tabs of one session agree, and hands `401`/`419` to session expiry. Amends D75 and D161: the notifications poll, the status call and channel authorization never extend an idle session. New dictionary keys `ui.session.*`. Fixtures `shared-props/defs/sessionSettings/*`, `shared-props/defs/sessionStatus/*`, `shared-props/valid/app-session.json`.

### Behaviour to adopt

- Backends: send `xk.session` with the enforced lifetime only to renderers pinned on 1.6.0 or later, serve `GET` and `POST /_xk/session`, and stop counting the notifications poll as activity.
- Renderers: the warning dialog and status checks of D244 item 4.

## [1.5.0] - 2026-12-13

Minor: an MCP server layer with OAuth 2.1 for AI agents (D241 to D243, additive keys and two new presets).

- **D241:** new preset `auth.consent`, the page where a signed-in actor approves an AI agent's connection to the application's MCP server: closed `consent` state (an opaque stored request id, client name, host and verified mark, redirect host, loopback warning, levels, re-authentication levels, lifetimes; no OAuth parameter), a plain-JSON decision answered by `auth.schema.json#/$defs/consentResponse` (`{redirect}`, the agent's redirect URI, `https` or loopback `http` only, opened with a full navigation).
- **D242:** new preset `profile.mcp`: personal MCP tokens and connected agents at levels `read`, `write`, `full` (closed `mcp` state without secrets, a prefix of at most 14 characters), plain-JSON create, level and revoke calls answered by `auth.schema.json#/$defs/mcpResponse`; a secret only in the answer that created or rotated it.
- **D243:** the MCP server security profile (levels, effective reach, tokens, discovery and client metadata documents, PKCE, re-authentication, impersonation, revocation, tool rules, throttles, transport), restated as `docs/security.md` §10; a §9 row "MCP server" (Case + DSL, 1.x). New dictionary keys `auth.consent.*` and `auth.profile.mcp*`.

### Behaviour to adopt

- **Hidden stack children (XIT-515):** a gated child of a `stack`, and every child of a hidden stack, takes its query keys with it like a hidden column: its name, sort key and filter name leave `sort.allowed`, `filters` and `search`, and a query naming them is ignored as `unknown`; dotted paths under a hidden `relation` column (`brand.title` under `brand`) go too. New required access case `access/column-hidden-stack-child`; the case DSL gains `columns` on a `stack` column (`case-input.schema.json`), and `check:cases` reads a stack's children as columns. Case runners build a stack's children like columns.
- **Form value checks reach every place (XIT-516):** `check:schema` refuses a stray non-geographic phone value (D114) inside a group or repeater, not only at the top level, and a `nonGeographic` phone child of a group on an `auth.*` or `profile.*` form. The value a form or resolve patch sends for a `file` or `media_gallery` field (D69 items 6, 7, 9) is `null`, one item for a single file, or a list for a `multiple` file or a gallery (at most `maxFiles` and 1000 items), each item exactly `{id}` naming one of `existing` or `{token}` of the token shape (kept on the `303` of a failed submit), none twice. A masked field has no `confirmation` (D113, `field.schema.json`). New fixtures `form/invalid/{nested,repeater}-phone-non-geographic-value`, `form/invalid/upload-value-*` (bare id, extra member, list on a single file, one item on a list field, malformed token, outside `existing`, duplicate, nested list, over `maxFiles`), `form/defs/resolveResponse/invalid/upload-value-outside-existing`, `auth/invalid/profile-edit-phone-non-geographic-nested`, `field/invalid/masked-confirmation`, valid `form/valid/{repeater-phone-non-geographic-value,upload-values,upload-value-kept-tokens}`, and gates. Servers: check child values and upload values before sending; never pair `masked` with `confirmation`. Resolve patches too: new fixtures `form/defs/resolveResponse/invalid/{group,repeater}-phone-non-geographic-value` and valid `form/defs/resolveResponse/valid/{group,repeater}-phone-non-geographic-value` (a resolve answer clears a stray child phone value to `null`, as a form does).
- Backends (xitekit-rs): the MCP and OAuth crates follow D243; the consent and profile handlers and builders; send `auth.consent` and `profile.mcp` only to renderers pinned on this release (D241, D242).
- Renderers: the consent page and the MCP access page with its one-time secret dialog (D241, D242).

### Docs

- The README is a short entry point; the file layout moved out (the map stays in `AGENTS.md`), the check table into `docs/checks.md`, and the stale package versions are gone. New `docs/overview.md` (how xitekit works) and `docs/README.md` (index of every doc). `check:agents` keeps `README.md` within 60 lines. No schema, fixture or dictionary change.

## [1.4.0] - 2026-12-13

The 1.1 rows of `docs/security.md` §9 passed since 1.3.0 (XIT-380 to XIT-506), released together. Minor: sign-in through an external identity provider (D215, additive keys and a new preset), required cases grown for rules already in D77, D106, D120, D141, D158, D160 and §6, `case-input` admits a `sensitive` header status column, a `belongs_to` include and six more formats in a detail fields block (D198), `case-request` gains `headAs`, `case-input` gains `child.editAbility` (D202) and `child.scope` (D205), one new required case for the owner's answer to an open point of D76 (D191), a `flow` detail block and a `waterfall` chart kind (D228), a new rule for Inertia submits of a secret form (D197), and a new rule for the child's edit ability (D202).

- **D185:** a detail header `status` over a column the actor sees masked is absent (never the raw text, a mask or `null`); `access/detail-blocks` masks its status column for actors without a status unmask ability and requires that outcome.
- **D186:** `access/include-scope` adds a parent with 135 related rows (keys 71 to 205), the first 30 outside the manager's scope, and requires the include cap of 100 to count only rows in the relation's scope (the first 100 the actor may see, by key).
- **D187:** `access/sign-up-link` pins a reset with a wrong token for a pending email (an unfinished sign-up) answered exactly like one for an unknown email, as a `sameAs` pair; a reset pair may name such a pending email as its known twin.
- **D188:** `access/include-scope` adds an Inertia partial reload of the table data with `include=items` and requires the plain table's rows and meta, no `included` and no `include` entry in `meta.ignored` (D120 item 2).
- **D189:** `access/include-scope` adds a full Inertia visit with `include=items,audited_items,secrets` and requires the whole table page: the actor's table schema, the plain table's rows and meta, no other props, and no `included` anywhere in the page object; include steps are compared in full.
- **D190:** `access/include-scope` adds a document request with `include=items,audited_items` and a leak of every item name on the Inertia and document steps; every related row a read would embed must be covered by a leak of the document step.
- **D191 (owner):** a successful second-factor check (challenge sign-in or confirm) clears the actor's failure count; the new required case `access/two-factor-shared-lock` pins it after a sign-in and after a confirm.
- **D192:** `access/include-scope` adds a load whose `include` names carry a tab, a line feed, U+00A0, U+0085 and a leading U+FEFF; names are trimmed of Unicode White_Space (N3), so U+FEFF stays and that name is `unknown` without `value`. The oracle no longer uses a JavaScript trim.
- **D193:** `access/include-scope` offers `perPage` 2 and adds a load of page 2 with `include=items,audited_items`; `included` holds related rows only for the two parents of that page.
- **D194:** `case-input` `table.includes` may name a `belongs_to` relation on the related `id`; `access/include-scope` adds the to-one include `flagship` and requires a related row, `null` for a record outside the scope, and `null` for none.
- **D195:** `access/created-secret` declares a table over the API keys and adds a plain-JSON load and a full Inertia visit of it after the creates; both list the created rows and are scanned for every captured secret.
- **D196:** `case-request` gains `headAs`: in an `auth` case an Inertia visit of the two-factor challenge page names an earlier visit of the login page, and the runner compares their `props.xk.head` without `title`; `access/two-factor-challenge` pins it.
- **D197 (new rule):** an Inertia submit (`X-Inertia: true`) of a form that creates a secret answers `400` to every actor before the ability check and creates nothing, with or without `X-Xitekit: 1`; `access/created-secret` adds both after the creates. A backend that saved on such a submit now fails the case.
- **D198:** `cell.v` is defined for `percent` (percent units), `time` (`HH:MM[:SS]`), `boolean`, `email`, `uuid` (lowercase) and `id` (a safe integer); `case-input` allows them in a detail `fields` block and `access/detail-blocks` adds a block with each. `enum` stays undefined.
- **D199:** `case-protocol` `statusIn` admits `[200, 302, 303]` on a signed-in Inertia visit of a sign-in page in an `auth` case (show the page or send the actor home, the app's choice) with the robots rule; `access/two-factor-challenge` adds one.
- **D200:** `access/created-secret` declares a detail page of the API keys and adds visits of the writer's latest created row and of the peer's row after the creates; a row's page is pinned whole, built from the stored row and scanned for every captured secret, and a key with no row is a bare `404`.
- **D201:** `access/child-handle` sends the child's edit save (`PUT {endpoint}/{key}`) with the live `create` handle and with a forged one; both answer the save's `422` and write nothing. A live `edit` handle there stays unmodelled until the edit ability is decided.
- **D202 (new rule):** a child form's `edit` ref and its handle need the child's edit ability (`case-input` `child.editAbility`) beside the child's own ability; without it no `edit` ref is sent and an issued `edit` handle is refused (`404`, the save's `422`). With it the edit save `PUT {endpoint}/{key}` answers `200 updated`. `access/child-handle` adds `teams.update`, a served edit save and its revocation. A backend that offered the edit ref on the create ability alone, or that serves no child edit save, now fails the case.
- **D203:** `access/child-handle` presents another actor's (`rival`) and an earlier login session's `edit` handle on the child's edit save; both answer the save's `422` and write nothing; every refused edit save, D201's too, now names row 20, which no served save renames, so a refused write shows in `effects.db` (D73 item 7, D151). A backend that bound the `edit` handle to its actor and session only on loads and calls now fails the case.
- **D204:** `access/child-handle`, whose child declares no parent scoping (D73 item 6), pins the whole bodies of the child calls (options page, generated slug, resolve, validate, upload but its token), computed by the oracle, and a request served with a later live handle of another session answers the same body. A backend whose child calls widen or change with the handle now fails the case.
- **D205:** `case-input` gains `child.scope`, the child resource's own scope; `access/child-handle` gives teams an `org_id` (row 30 outside every actor's child scope) and sends keyed edit loads and edit saves of row 30 with live `edit` handles, also from item 6, whose parent value points at row 30: all answer the bare `404` with `no-store`, nothing written. A backend that loads or saves any child row an `edit` handle names now fails the case.
- **D206:** `enum` cells are defined: `cell.v` the stored value, `cell.text` its label. `case-input` `labels` also declares an enum column's labels; `access/detail-blocks` adds a string, an integer, a masked and an empty enum item; an enum column in a fields block needs distinct labels and, when sensitive, a full mask. A backend that sends an enum item without its label, or a masked one with it, now fails the case.
- **D207:** enum cells in table rows are checked: `{v, text}` (the stored value and its label; the column carries the format), the mask alone when masked, `{v: null}` when empty. Only table enum columns that declare `labels` are checked; a third-party case with such labels on an enum column whose cells lack `text` now fails (labels were ignored before D206). `access/masked-sort-blocked` adds a string enum (`status`) and a masked integer enum (`tier`, unmasked by the new `items.tier.unmask`).
- **D208:** sorting, filtering and column searches on a column the actor gets masked are checked on every table step (§6a.3, Q13): listed in `meta.ignored`, never applied, defaults included, and fully ignored steps list the same rows and total. `access/masked-sort-blocked` makes `tier` sortable and filterable, adds the step `tier`, and sorts `phone` ascending. A third-party case with a default sort or filter over a masked column now fails.
- **D209:** a row listed for a global `search=` term must match every token through search fields the actor sees unmasked, and `meta.total` must not count more (hybrid database search over root fields, before any write); `access/masked-sort-blocked` adds the step `search` (`380501`, hidden digits of row 1's masked phone). A third-party case that lists a row only a masked or hidden column matches now fails, as §6a.3 already required.
- **D210 (new required case):** `access/signed-media-cells`: with `media.signed` a table's media column carries signed URLs (each row's own files, only with both abilities, rows `no-store`), served under every D134 rule. `case-input` `media.field` may name a media column of a table case. Its `since` is `1.4.0`.
- **D211 (new required case):** `access/signed-media-blocks`: with `media.signed` a detail page's media block carries signed URLs (the record's own files, only with both the block's `see` and `media.see`, the page `no-store`), served under every D134 rule. `case-input` `media.field` may name the media block of a detail case. Its `since` is `1.4.0`.
- **D212 (new required case):** `access/detail-sections`: the header `status` and `meta` and the values of a detail page in the sections layout carry only what the actor may see. `case-input` `detail.sections` (additive) declares the layout. Its `since` is `1.4.0`. Now fails in every detail case: a blocks page that also carries `sections`.
- **D213:** `access/created-secret` adds keyed loads of the secret form (`?key=` of the writer's latest row, the peer's row and a key with no row) after the creates; each answers the unkeyed form, the row's edit load or a bare `404`, never the secret, and is scanned for every captured secret. Now fails in a case whose form declares `secret`: a plain-JSON keyed load (exactly one positive integer `key`) answered with any other status or shape (another row's values, extra keys, no `form.schema.json`), loosely matched, or, without `save`, with anything but a bare `403`. Other queries and Inertia or header-less loads stay unmodelled.
- **D214:** a served `Range` on the media endpoint: `case-protocol` `statusIn` admits `[200, 206]` with `file.range {start, end}` (additive): `200` the whole file, `206` the part with `Content-Range`; `access/media-access` adds a range of an inline and of an attachment file and of a file outside the manager's scope, and every refused `Range` pins `Content-Range` absent; per actor a `Range` refused for the scope and across its actors one refused for `see` are required. Now fails: a refusal of a `Range` with `Content-Range`, a `206` without `file.range`.
- **D216:** a `Range` past the end of a media file: `case-protocol` `statusIn` admits `[200, 416]` with a `file.range` starting at or past the file's size (additive); `access/media-access` adds `bytes=1000-1009` on a served file, on a file outside the manager's scope and on an unknown id: served, the whole file or `416` with `Content-Range: bytes */<size>`; refused, the bare `404` without `Content-Range` (never a `416` telling the size). Required per actor: served past the end with `see`, refused for the scope without the bypass, refused for an unknown id; across the actors, refused for `see`. Now fails: a `416` or a `Content-Range` on a refused id, a part of the file for a range past its end.
- **D217:** a served `Range` on a signed media URL: `access/signed-media` adds `bytes=0-9` of the PNG and the SVG and `bytes=1000-1009` of the PNG on live, unaltered URLs, answered like the media endpoint (D214, D216) with `Referrer-Policy: no-referrer`; `access/signed-media-redirect` adds `bytes=0-9` of the PNG, answered by the same `302` with `Content-Range` absent. Both cases add ranged refusals (past the end on a truncated URL, another login session, expired, moved out of the scope, lost `see`): a bare `404` with `Content-Range` pinned absent, counted apart from the plain refusals. No protocol change.
- **D218:** a reversed `Range` and one running past the end of a media file: `case-protocol` `file.range` admits `start` after `end` (with `statusIn [200, 416]`) and an `end` past the file (with `[200, 206]`, the part ending at the last byte) (additive); `access/media-access` adds `bytes=60-1000` and `bytes=9-0` on a served file and on a file outside the manager's scope (a bare `404` without `Content-Range`).
- **D219:** the D218 shapes on a signed media URL: `access/signed-media` adds `bytes=60-1000` (served `[200, 206]`, the part ending at the last byte) and `bytes=9-0` (served `[200, 416]`) on a live URL, and both on a truncated URL (a bare `404` with `Content-Range` pinned absent, counted per shape).
- **D220:** suffix (`bytes=-10`), open-ended (`bytes=60-`) and multi-range (`bytes=0-1,5-6`) requests and `If-Range` on the media endpoint: `access/media-access` pins the first two as one range (`file.range` the asked bytes, `[200, 206]`), the last two as the whole file (`200`, `Content-Range` pinned absent; `ETag` and `Last-Modified` too under `If-Range`), and all four refused as the bare `404`, each counted for its own shape.
- **D221:** the D220 forms on a signed media URL: `access/signed-media` adds a suffix, an open-ended range, a multi-range and a `Range` with `If-Range` on a live URL (served as on the media endpoint, with `Referrer-Policy: no-referrer`) and on a truncated URL (a bare `404` with `Content-Range` pinned absent, counted per shape; other causes count for no outcome, redirect mode counts each form apart from `range-302`). A media step's `Range` must be one of the modelled forms and `If-Range` a quoted entity tag with one range.
- **D222:** an Inertia sign-up in the mail case: `access/sign-up-link` adds an accepted Inertia sign-up (`303` to the done page, signed out, the same sign-up mail, the pending account refused, its link finished once, the sign-up's password inactive) and a refused one (`303` to the sign-up page, no mail).
- **D223:** a child's resolve and validate with `key` and a live `edit` handle read the key through the child scope: `access/child-handle` adds keyed calls for a row inside the scope (served), outside it, of no row, pointed at by the parent and with a `create` handle (each the bare `404`).
- **D224:** the same for a child's `generate` with `key` (D81 item 4): `access/child-handle` adds keyed generate calls inside the scope (served), outside it, of no row, pointed at by the parent and with a `create` handle (each the bare `404`).
- **D225:** CSRF enforced in the access cases: a new step option `csrf` (`absent` or `wrong`; the runner sends the step with the session's cookies, `Sec-Fetch-Site: cross-site` and no valid token) and the status `419` on such steps; `access/security-headers` refuses its signed-in plain-JSON `POST` and `access/two-factor-challenge` its login submit with each value, before the same request with its token.
- **D226:** CSRF on the other guest submits: `access/two-factor-challenge` refuses a forged challenge submit and `access/sign-up-link` a forged sign-up (its first request, without any cookie) and a forged reset, each with `csrf` `absent` and `wrong`, for the actor's own email or number, before the same requests with their tokens; on the phone case the sender records no code for a refused step.
- **D227:** CSRF on the forgot and code request submits: `access/account-enumeration` refuses a forged forgot submit and `access/phone-enumeration` a forged code request and forgot submit, each with `csrf` `absent` and `wrong`, before the same requests with their tokens.
- **D215:** sign-in through an external identity provider (owner's strict v1): `auth.login` gains optional `providers` (`{id, label, href, icon?}`, `href` a `localHref` start endpoint, built-in marks for `google` and `telegram`), new preset `profile.social` with `social` state and `link`/`unlink` plain-JSON actions answered by `auth.schema.json#/$defs/socialResponse`; the server flow (flow record, one refusal, no path past the two-factor challenge, only existing accounts, links only from the re-authenticated profile) is normative and review-only until the case DSL models a provider. New dictionary keys `auth.login.or`, `auth.login.provider`, `auth.login.provider_failed`, `auth.profile.social*`. Amends D76 items 2 and 5.
- **D228:** a generic detail block `flow` (a graph of steps: lanes, nodes with icon, badges, text values, a diff `state`, a same-origin `href` or a text `drawer`, and labelled directed edges; laid out by the renderer, text only, filtered for the actor) and a chart kind `waterfall` (one series of changes with optional `totals`, the running sums checked exactly). New dictionary keys `ui.chart.total`, `ui.flow.*`. Additive.
- **D229:** CSRF on a form save `PUT`: `access/form-readonly` refuses a save without a token and with a wrong one (`419` for every actor) before the same save with its token, which the readonly actor's ability still refuses (`403`), so the token is checked first. `CSRF_CASES` names per case its methods, whether it signs out, and whether controls may be refused by the ability (then at least one `200` and one `403`).
- **D230:** CSRF on the sign-out: `access/security-headers` refuses the sign-out without a token and with a wrong one (`419` for every actor, no `Clear-Site-Data`) while signed in; a later call of the same login session is still served (refused after the real sign-out), and the real sign-out still answers `303`.
- **D231:** CSRF on the phone code submit: `access/phone-enumeration` refuses the code submit without a token and with a wrong one (`419`) before the same submit with its token, refused for its wrong code (`422`); right after the actor's own code request. The `422` shows the token was accepted, not that the pending code was kept.
- **D232:** CSRF on the code reset submit: `access/phone-enumeration` refuses the code reset without a token and with a wrong one (`419`) right after the actor's own forgot submit, before the same submit with its token, refused for its wrong code (`422`). The `422` shows the token was accepted, not that the pending reset was kept or uncounted; the forgot before it is an actual send (D231's code request too).
- **D233:** A code page visited before any request: `access/phone-enumeration` visits the code page and the code reset page before any request for a code, and the code reset page again after a code login; each answers `303` to the page that asks for the number, with the robots rule (D109 item 2). Backends that served code pages unrequested now fail the case.
- **D234:** A wrong code after a phone sign-up: `access/phone-enumeration` submits a wrong code with a new password right after each JSON sign-up pair; the actor's number and a new one both answer `422` under `code` alone (D109, D111 item 4). A closing sign-in with the password the pair tried fails. The oracle no longer refuses a code pair after a sign-up pair.
- **D235:** A repeated sign-up to one new number: `access/phone-enumeration` sends its JSON sign-up pair again with the same new number while its sign-up is pending; both answer as before and the resend interval holds the repeat back (D109 item 4, D111 item 4). The oracle lets a sign-up pair reuse the new number of an earlier one.
- **D236:** A password change is an actor change: optional `auth.password {url, endpoint}` in case inputs, and the new required case `access/password-change` (since 1.4.0): a served change answers `303` back, keeps the actor signed in, and the next page pins `clearHistory` and `encryptHistory`; afterwards only the new password signs in. Backends that kept the history after a password change now fail the case.
- **D237:** Range on the signed URLs of cells and blocks: `access/signed-media-cells` and `access/signed-media-blocks` send `bytes=0-9` on a served URL (`statusIn [200, 206]` with `file.range`) and on an altered, session-less and old-session URL (bare `404`, `Content-Range` absent), as D217 requires for every signed URL.
- **D238:** Range on spliced, peer and expired signed URLs of cells and blocks: `range-spliced`, `range-peer` and `range-expired` in `access/signed-media-cells` and `access/signed-media-blocks`, each a bare `404` with `Content-Range` absent.
- **D239:** the shaped ranges of D219 and D221 (tail, reversed, suffix, open-ended, multi-range, `If-Range`) on a signed URL of another login session and past its lifetime: twelve steps in `access/signed-media`, each a bare `404` with `Content-Range` absent, now required outcomes (`range-<shape>-404-session`, `range-<shape>-404-expired`).
- **D240:** ranges on a signed URL after a sign-out and after an access change: `access/signed-media` adds `range-signed-out`, the six shaped forms and a range past the end after `signed-out` (with the signed-out session's cookies), after `range-moved`, and in a `range-stripped` group now sent before the plain `signed-stripped`; a range past the end also joins the D239 steps. Each is a bare `404` with `Content-Range` absent, required per shape and cause.

### Behaviour to adopt

- Backends (xitekit-rs): leave the header status out when the actor sees its column masked (D185).
- Backends (xitekit-rs): apply the relation's scope before the include cap of 100 (D186).
- Backends (xitekit-rs): answer a refused reset token the same for a pending, a known and an unknown email (D187).
- Backends (xitekit-rs): read `include` only on plain-JSON calls, never on an Inertia visit, partial or full, or a document request (D188, D189, D190); trim `include` names of Unicode White_Space, not U+FEFF (D192); build `included` only for the parents of the answered page (D193); answer `null` for a to-one record outside the related scope (D194); list created rows and build their detail pages without their secret (D195, D200); refuse a `create` handle on a child's edit save (D201); send a child's `edit` ref and resolve its handle only with the child's edit ability, and serve the edit save with it (D202); bind the `edit` handle to its actor and login session on the edit save (D203); answer a child call from the child form alone unless it scopes the child by its parent on purpose, never widened by the handle (D204); load and save the child record of an `edit` handle through the child resource's own scope (D205); send an enum cell's label in `text` beside its stored value (D206); refuse an Inertia submit of a secret form with `400` before any key is made (D197); build percent, time, boolean, email, uuid and id detail items with `v` as D198 defines; send the challenge page the sign-in pages' head but its title (D196).
- Backends (xitekit-rs): clear the per-actor second-factor failure count on every successful check (D191).
- Runners: compare the `props.xk.head` of a `headAs` pair without `title` (D196); accept `statusIn [200, 302, 303]` on a signed-in visit of a sign-in page, comparing status and headers only (D199); otherwise run the grown cases and the new `access/two-factor-shared-lock`.
- Renderers: `providers` buttons on `auth.login` (built-in marks, full document load) and the `profile.social` page (D215).
- Backends (xitekit-rs): the provider sign-in flow record, error normalisation, claim checks, a Telegram client and the `profile.social` handlers; send `providers` and `profile.social` only to renderers pinned on this release (D215).
- Runners: accept `statusIn [200, 206]` with `file.range`: `200` with the whole file and no `Content-Range`, or `206` with the part and `Content-Range: bytes <start>-<end>/<size>` (D214).
- Backends (xitekit-rs): check access before any range handling, answer a refused `Range` without `Content-Range`, and a served one with the whole file's headers (D214).
- Backends (xitekit-rs): serve a `Range` on a live signed URL as the media endpoint does, with `Referrer-Policy: no-referrer`, and redirect it unchanged in redirect mode (D217).
- Runners: accept a reversed `file.range` with `statusIn [200, 416]` and an `end` past the file with `[200, 206]`, the `206` ending at the last byte (D218).
- Backends (xitekit-rs): serve a range whose end runs past the file as the part up to its last byte (D218).
- Backends (xitekit-rs): serve every range shape on a live signed URL as on the media endpoint, after every check of the URL (D219).
- Backends (xitekit-rs): answer a multi-range and a `Range` with `If-Range` on media with the whole file; a suffix or open-ended range as one range or the whole file (D220); the same on a live signed URL, after every check of the URL (D221).
- Backends (xitekit-rs): run one sign-up path for JSON and Inertia submits and send the link from it (D222).
- Backends (xitekit-rs): read a child resolve's or validate's `key` through the child scope after the handle check (D223), and a child generate's too (D224).
- Servers send `flow` blocks and `waterfall` charts only to renderers pinned on this release or later (blocks and chart kinds are closed unions); renderers lay out and draw them without a third-party origin, worker or inline script and offer the list and table views (D228).
- Runners: send `csrf` steps with the session's cookies, `Sec-Fetch-Site: cross-site` and no token or the wrong one, take the answer's cookies as on any step, and accept `419` on them (D225).
- Backends (xitekit-rs): verify the CSRF token on every state-changing request, with or without a session cookie, guest submits included, answer `419`, and keep the login session (D225); the sign-up, reset and two-factor challenge submits refuse before any work (D226), and so do the forgot submit and the phone code request, before sending anything (D227); runners compare the sender fake across each phone `csrf` step (D227).
- Runners: accept `statusIn [200, 416]` with a `file.range` past the end: `200` with the whole file, or `416` with no body, `Cache-Control: no-store` and `Content-Range: bytes */<size>` (D216).

## [1.3.0] - 2026-12-11

The 1.1 rows of `docs/security.md` §9 passed so far (XIT-356 to XIT-378), released together. Minor: required cases grown for rules already in `docs/security.md` or a decision, optional DSL keys (`auth.loginThrottle`, `detail.status`, `detail.meta`, a wider `jarFrom` and `pageTitle`) and one optional case (`access/login-throttle`); no wire or payload schema change. Development snapshots 1.3.0 to 1.13.0 in `main` before this release were never tagged; this entry replaces them.

- **D173:** `two-factor-attempt-cap` replays an old client-side session (`jarFrom` on a challenge submit) after the cap, and the challenge stays dead; every JSON `429` of the two-factor lock pins `Retry-After` (whole seconds, `headersLike`); `two-factor-challenge` pins the challenge page's full document load with exactly `Cache-Control: no-store`; `two-factor-setup` confirms with a code one step ahead and `two-factor-enrollment-guard` with one step back; `two-factor-enrollment-guard` caps a setup with another live setup's codes and lifts the guard by a confirm. One lock shared by confirm and challenge codes stays a 1.1 row (D76 leaves open whether success clears the count).
- **D174:** every sign-in page visit answered `200` in an `auth` case pins `X-Robots-Tag` (`headersLike`, the `access/security-headers` rule); D106 pair visits also compare `props.xk.head`; every `sameAs` pair (D106, D156, D172) compares the cookie names of its `Set-Cookie` lines, with whether each line clears its cookie (`twinCookieNames`, vectors `fixtures/cookies/twin-names`, case kind `cookieTwinNames`). `account-enumeration` and `phone-enumeration` start with a signed-out document load of the login page, and each required case pins robots on at least one document load.
- **D175:** after a `becomes` that takes a block's `see` away, the block refuses the cursor it issued with the bare `404` of an unseen block; an unknown block call may name that call with `sameAs` and the runner compares them like D156 twins (status, headers as D159, `twinCookieNames`, body bytes). `access/detail-activity` gains the profile `noteless` and three steps.
- **D176:** every refusal of the media endpoint in a `subject: "media"` case pins exactly `Cache-Control: no-store` (unknown id, outside the scope, without `see`, without a session; `GET`, `HEAD` and `Range`), as a signed URL's refusals do (D134); `access/media-access` adds a cookieless `Range` on a file the actor is served. A served range and a signed-in `Range` on a stored id stay a 1.1 row.
- **D177:** an expected schema-only `200` page step may pin `pageTitle`, the page's own title: every non-empty source of it (`head.title`, the last title of the shared, the payload's and a form page's breadcrumbs, the payload title), cleaned as D125 item 2, must equal it; a page without one conforms. Every Inertia visit of the two-factor challenge page in an `auth` case pins the preset title `auth.twofactor.title` of the actor's locale, and every redirect of a sign-in page `GET` pins `X-Robots-Tag` like a `200` does; `two-factor-expiry` adds a full page load of the expired challenge page. The challenge page's application name, template and description, the title of a first load's HTML and a signed-in visit of a sign-in page stay a 1.1 row.
- **D178:** `auth.loginThrottle {maxAttempts, decaySeconds}` declares a backend's per-email login limit (D26); `check:cases` counts failed logins per email and requires every login of a locked email to be refused in any session, the correct password included (`429` with `Retry-After` to JSON, `303` to the login page with the message under `email` to Inertia), refused attempts neither to count nor to extend the lock, and a sign-in to clear the count. New case `access/login-throttle`, not required: D26 leaves the limit and its key to the backend, so requiring it would be breaking. The palette throttle and the limit for an unknown email stay a 1.1 row.
- **D179:** `access/child-handle` sends every child call (options, resolve, validate, generate, upload) with another actor's handle, an earlier login session's handle, after the parent field's abilities are taken away and after the parent record leaves the scope (each the bare `404` with `no-store`), without `X-Xitekit` (`400`) and, for the actor without the child's ability, the bare `403`; the edit handle with the key of no child row loads the bare `404`. A key outside a scoped child resource, the call bodies, the edit save and the edit ref's ability stay a 1.1 row.
- **D180:** `access/created-secret` replays the writer's first create (a new row with the next key and a new secret, distinct from every earlier one) and loads the form in a new login session after the last create, with no secret in any later answer. A table or detail page of the created rows, a keyed load, storage and logs and an Inertia submit stay a 1.1 row.
- **D181:** a detail `fields` block lists money columns as `{format: "money", formatted, v: {amount, currency}}` and phone columns as `{format: "phone", formatted, v: {country, number}}`, a masked one as the mask only; `access/detail-blocks` adds both. Other formats, signed URLs in blocks and the header `status` and `meta` stay a 1.1 row.
- **D182:** a detail `fields` block lists date, datetime and number columns as `{format, v}` with the stored `YYYY-MM-DD`, UTC instant, or safe integer or decimal string, an optional `formatted`, a masked one as the mask only and an empty one as `{v: null}`; `access/detail-blocks` adds a "Timeline" block with all three and a masked date. The other formats, signed URLs in blocks and the header `status` and `meta` stay a 1.1 row.
- **D183:** `access/detail-blocks` declares the detail header: a `status` badge from one column with its color, only for an actor holding its `see` and the column's (the case requires the former; a gate pins the latter), and `meta` items built like a fields block, absent when none is left. The `sections` layout header, a masked status column, the formats fields blocks still refuse and signed URLs in blocks stay a 1.1 row.
- **D184:** `access/include-scope` sends `include[]` and `include[name]` alone and requires the table answered as without `include` (no `included`, nothing about them in `meta.ignored`), and pins a masked related cell whose value is empty as `{v: null}`.

### Behaviour to adopt

Backends (xitekit-rs):

- D173: none beyond D76; keep the attempt count and lock on the server, send `Retry-After` on the lock's `429` (challenge and confirm), answer the challenge document with `no-store`, accept confirm codes one step either side, and count another live setup's codes against the pending one.
- D174: send `X-Robots-Tag: noindex, nofollow` on sign-in pages, document loads included, and the same head and the same cookie names (set or cleared) whatever the account or notification; renew the session and CSRF cookies on every refused login whatever the session's state, and never clear a remember-device cookie on a refused password.
- D175: check the block's `see` on every activity call whatever its cursor, and answer an unseen and an unknown block alike.
- D176: answer every media refusal with `Cache-Control: no-store` and check the session before any range handling.
- D177: give the challenge page no title of its own (or the preset title) and send `X-Robots-Tag` on redirects from sign-in pages.
- D178 (optional case): Backends with a per-email login limit (xitekit-rs) run `access/login-throttle` and let the test adapter set the limit.
- D179: resolve the handle and re-check the parent on every child call, as on the load, and load the edited child through the scope.
- D180: generate every secret afresh on each create, whatever the body, and never answer it again in any login session.
- D181: build a detail item's value as the table cell of its column, masked first, and an empty one as `{v: null}` without `format`.
- D182: build date, datetime and number items as the table cell of their column, with `format` and the canonical value in `v`.
- D183: build the header status from the reached record behind its ability and the column's, and `meta` items with the fields block's cell builder, `meta` left out when empty.
- D184: read only the plain `include` parameter, and build an empty masked related cell as `{v: null}`.

Runners:

- D173: send a challenge submit's `jarFrom` with the cookies from just before the named submit, discarding the answer's `Set-Cookie`.
- D174: compare `props.xk.head` in pair visits and `twinCookieNames` in every pair, and run the `cookieTwinNames` vectors.
- D175: run `becomes` in `access/detail-activity` and compare `sameAs` twins in detail cases like notifications twins.
- D177: compare `pageTitle` against every source of the page's own title, cleaned as D125 item 2.
- D178: pass `auth.loginThrottle` to the backend.

## [1.2.0] - 2026-12-10

The 1.1 rows of `docs/security.md` §9 on the remember-device cookie (XIT-354). Minor: a required case grown for D76 item 5, which already asks for all of it (D116), and additive case DSL (`case-request` `deviceOf`, `account`; `sameAs` widened to a device pair); no payload schema change.

- **D172:** `access/two-factor-remember-device` pins that a wrong password answers alike with and without a token, valid or revoked (`sameAs` device pairs), that another actor's token with the member's correct password opens the challenge even while the member's own token is valid (`deviceOf`), and that a password change and "log out other sessions" (`account`, made through the test adapter) each revoke a token that skipped the challenge twice just before. A device pair lifts the D26 submit limits for the whole case, as every `auth` `sameAs` does. An administrator's reset becomes an Accepted row: its revocation cannot be told apart from the re-enrolling `confirm`'s.

### Behaviour to adopt

- Backends (xitekit-rs): none beyond D76 item 5; bind the token to its actor, answer a wrong password the same with or without it, and revoke every token on a password change and on "log out other sessions".
- Test adapters change an actor's password and end its other login sessions by the application's own paths; runners earn the other actor's token for `deviceOf` in a separate jar and show it skipping that actor's challenge before presenting it, add an `account` password to the automatic leak values, and compare a device pair's status, `Location` and body.

## [1.1.0] - 2026-12-09

The 1.1 set of `docs/security.md` §9, first batch (XIT-330). Minor: required cases grown for rules already written (D116), additive case DSL (`case-input` `notifications.page`, `media.signed.ttlMinutes` up to 1440; `case-request` `anonymous` on one step of `access/security-headers`); no payload schema change.

- **D168:** an Inertia visit and a full page load with the signed-out session's cookies answer a bare `302` to the sign-in page, with the security headers (`access/security-headers`).
- **D169:** a credentialed `/_xk/` `POST` with `Origin: null` answers like a foreign one (`200` or `403`, no grant); a cookieless plain-JSON `POST` that requires a signed-in actor answers a bare `401` (session before CSRF there; guest endpoints keep CSRF).
- **D170:** `notifications.page`: an Inertia visit names the actor's own channel in `props.xk.notifications.channel` (`access/notifications-scope`).
- **D171:** a signed media URL is served at most 15 minutes whatever the signer is configured for; `access/signed-media` configures 20.

### Behaviour to adopt

- Backends (xitekit-rs): redirect page requests of an ended login session to the sign-in page with the D163 headers; check the session before CSRF on `/_xk/` calls that require a signed-in actor (guest endpoints keep CSRF) and never grant the `null` origin; send the signed-in actor's channel as `props.xk.notifications.channel`, built from the template the channel authorization checks; clamp a configured signed-URL lifetime to 15 minutes in the signer (D134 item 1).
- Test adapters declare `notifications.page` and a signer lifetime of 20 minutes for `access/signed-media`; runners send the cookieless `anonymous` step of `access/security-headers` without a cookie and without a CSRF token. `docs/versioning.md`: conformance to 1.N is judged against the fixtures of 1.N.

## [1.0.0] - 2026-12-08

The first stable release (D118: the first version without a suffix). The content is `0.8.0-alpha.24`: no schema change and no validation or expected-output change, only the version in `SPEC_VERSION`, `package.json` and every schema `$id`, and one corrected case description (`access/dashboard-widgets` now says `no-store`, as D167 requires). From here on `docs/versioning.md` holds for 1.x: a change that rejects previously valid JSON, or a required case that adds a new requirement, is a major; new keys, schemas and required cases for existing rules are minors with `### Behaviour to adopt`.

The 1.0 gate (`docs/v1-readiness.md`): every required access case is consistent here (`check:cases`) and passes against the reference backend xitekit-rs (7fe6da0), and the renderer tests pass in xitekit-vue (110c9f0), both at `0.8.0-alpha.24`, whose cases and schemas 1.0.0 carries unchanged, so those runs stand for 1.0.0. xitekit-php conforms to 1.x later by running the same cases.

## [0.8.0-alpha.24] - 2026-12-08

The frozen 1.0 set of `docs/security.md` §9 (XIT-312, SEC-4 parts 14 to 19). Minor, additive (case DSL: `case-input` `signOut`, `detail.blocks`, `formField.child` `options`/`generate`/`upload`/`edit`/`sibling`/`nested`, `media` in table and detail cases; `case-request` method `HEAD`, `jarFrom` and `anonymous` widened; `case-protocol` `statusIn` on one step kind; `check:cases` rules; required cases grown and four new ones).

- **D162:** sign-out in the access cases: `signOut {endpoint, redirect}`, a `303` with `Clear-Site-Data` naming `"cache"`, the signed-out session's cookies refused for a signed media URL and the notifications channel, and the next page with `clearHistory`.
- **D163:** the §6 headers on every answer kind of `access/security-headers`: the sign-out redirect, an unknown endpoint's `404`, the signed-out session's `401`, a credentialed `POST` from a foreign `Origin` (`200` or `403`, no grant), a second full page load with a fresh CSP nonce, and the page after sign-out. `Vary: Origin` is Accepted.
- **D164:** media `HEAD` (same checks and headers, no body), `Range` never skipping a check, the media endpoint without cookies answering the bare `404`, and the field's `see` apart from `media.see` in the signed media cases.
- **D165:** detail blocks other than activity (fields, media, component; absent blocks; filtered props) and media cells; new required cases `access/detail-blocks` and `access/media-cells`.
- **D166:** the parent handle on the child's options, resolve, validate, generate and upload calls, an `edit` handle with its own refusals, a sibling child form refusing the handle, and the depth limit; new required case `access/child-depth`.
- **D167:** a lazy widget reading a column the actor may not see or gets masked is absent and answers `403`; refreshing figures carry `no-store` (per-actor figures at a shared URL; narrows D110 item 3).
- **D160 amended:** the runner checks containment of a captured secret only for values of 4 characters or more; equality always (a long secret may contain a short key).

### Behaviour to adopt

- Backends (xitekit-rs): the server duties of D162 to D167 (each decision's "Behaviour to adopt"); the test adapter declares `signOut`, serves the new cases' forms, media rows, detail blocks, child forms (`teams.create` with `region`, `slug` and `logo`, `regions.create`, the nested `categories.create`) and widgets.
- Runners (xitekit-rs): send `HEAD`, `jarFrom` and `anonymous` steps as the schemas say, and compare the two document nonces of `access/security-headers` (D163 item 3). Apply the D160 item 3 containment rule (from 4 characters) and drop the local divergence.

## [0.8.0-alpha.23] - 2026-12-08

Cursor and idle-session lifetimes (XIT-313, SEC-5 part 5). Minor, additive (case-input `detail.cursorMinutes`, `palette.cursorMinutes`, `idleSession`; `at` in those cases; a `401` body rule; `check:cases` rules; a new required case and two grown ones).

- **D161:** activity and palette cursors expire after the configured lifetime (at most 24 hours) and are then answered like forged ones; `access/detail-activity` and `access/palette-scope` declare 30 minutes and present a cursor 29 and 31 minutes after issue. A login session ends after its idle lifetime on the server; loads of refreshing lazy stats and charts never extend it; an ended session's visit redirects to the sign-in page and its JSON call answers `401`. New required case `access/idle-session`. A bodiless `401` step accepts exactly `{message}`. Closes the cursor and idle row of `docs/security.md` §9 (list and progress widgets stay a Case row; the cursor ceiling and other handle lifetimes are Accepted).
- `docs/security.md` §9 under the 1.0 scope freeze (owner, 2026-12-08): the cursor and idle row is replaced by two narrower **1.1** rows (list and progress widgets; altered issue times, ended full-page visits and other background requests) and an Accepted row (the 24-hour ceiling, other handle lifetimes); the remember-device binding and revocation rows and the uniqueness-scope row name a compensating xitekit-rs package test.
- `docs/case-dsl.md` Limits: a case with `effects.mail` lifts the D26 login and reset submit limits (per-address mail limits stay), as `sameAs` cases do (`access/sign-up-link` fails one password six times within a minute).

### Behaviour to adopt

- Runners (xitekit-rs): accept a `401` body of exactly `{message}`, run `at` and `restart` in these cases.
- Backends (xitekit-rs): put the issue time under the cursor MAC, refuse expired activity and palette cursors like forged ones, end idle sessions on the server, never extend them on `GET`s of refreshing widget URLs, redirect an ended session's visit to the sign-in page and answer `401` to its JSON calls; the test adapter configures `cursorMinutes` and `idleSession`; pass `access/idle-session`, `access/detail-activity` and `access/palette-scope`.

## [0.8.0-alpha.22] - 2026-12-08

A created secret (XIT-312, SEC-4 part 13). Minor, additive (case-input `form.secret`, `check:cases` rules, a new required case).

- **D160:** a case form with `secret {label}` creates a secret with every create save; the valid create answers it once with `no-store`, captured, so the runner scans every later answer for it; refusals, `422`s and loads carry none. New required case `access/created-secret`. Removes the created-secret **Case** row of `docs/security.md` §9.

### Behaviour to adopt

- Backends (xitekit-rs): answer a created secret only in the JSON create answer with `no-store`, never again; the test adapter serves the `api-keys.create` form of `access/created-secret` over `api_keys` behind `keys.create`.

## [0.8.0-alpha.21] - 2026-12-08

Fresh headers in twin comparisons (XIT-312, SEC-4 follow-up of D156). Minor, additive (runner rule; a `case-request` description).

- **D159:** in a notifications twin comparison the runner accepts different `X-Request-Id` and `X-Trace-Id` values only when both are fresh and of one shape (same length and skeleton, `[A-Za-z0-9._:-]`, at most 128), reads CSP and CSP Report-Only nonces of the same length as `'nonce'`, compares every other header line by line, and names the per-request headers that keep failing a pair.

### Behaviour to adopt

- Runners (xitekit-rs): compare notifications twins as D159 items 1 to 3 (with their own tests for the listed cases) and drop the local divergence; the test adapter turns off the per-request headers of item 4.

## [0.8.0-alpha.20] - 2026-12-08

Recorded mail and the sign-up link (XIT-313, SEC-5 part 4). Minor, additive (case-protocol `effects.mail`, case-input `auth.register.linkMinutes`, `check:cases` rules, a new required case).

- **D158:** the test adapter records mail; `effects.mail` lists each mail with its step, address and purpose (`sign-up`, `reset`) and captures its link for later steps. The D107 sign-up link opens the `auth.reset` page, whose submit finishes the sign-up with the password set there and ends at the login page, signed out; its token is refused once used, replaced, expired or sent for another email. The link page answers `no-store` and `Referrer-Policy: no-referrer`. In a case with `linkMinutes`, sign-ups need no enumeration pair. New required case `access/sign-up-link`. Narrows the sign-up mail row of `docs/security.md` §9 to the notice mail, `auth.verify`, Inertia sign-ups and reset-link lifetime, and makes the mail text review-only (Accepted).

### Behaviour to adopt

- Runners (xitekit-rs): read the mail fake after every step, compare it with the `effects.mail` entries of that step, capture links as `localHref`s, fail a link off the application's origin (also under a forged `X-Forwarded-Host`), compare the whole body of sign-up and reset-request answers in a mail case and any answer body or `Location` that carries a captured link.
- Backends (xitekit-rs): build mail links from the configured application URL, send the sign-up link that opens the `auth.reset` page (token and email in its values, `no-store`, `Referrer-Policy: no-referrer`), finish a sign-up only there with the password entered, never sign in on it, keep only the latest link per pending email, expire it after the configured minutes, send no reset link for a pending email; the test adapter records mail and configures `linkMinutes`; pass `access/sign-up-link`.

## [0.8.0-alpha.19] - 2026-12-08

Activity block re-checks (XIT-312, SEC-4 part 11). Minor, additive (case-input `detail.ability`, activity `see` and `detail.activities`, `check:cases` rules, a grown required case).

- **D157:** without the page ability the detail page and every activity call answer a bare `403` before the record; a block the actor may not see is left out of the page and its calls, like an unknown block's, answer a bare `404` after the record; a cursor of another block ends the list. Refusals carry no body and no header but `Cache-Control: no-store`. `access/detail-activity` gains a `notes` block and an `outsider` actor. Replaces the D99 **Case** row of `docs/security.md` §9 by a narrower D157 rest row.

### Behaviour to adopt

- Backends (xitekit-rs): page ability (`403`) before the record and the block's `see` (`404`, the same as an unknown block) after it on every activity call; cursor bound to its block; the test adapter serves the `notes` block of `access/detail-activity` (`item_notes`, page size 2, `items.notes.view`) and gates the page on `items.view`.

## [0.8.0-alpha.18] - 2026-12-08

Notifications pages (XIT-312, SEC-4 part 10). Minor, additive (case-input `notifications.perPage`, `sameAs` in notifications cases, `check:cases` rules, a grown required case).

- **D156:** `?page=N` is a decimal from 1 without leading zeros; page `N` holds the actor's rows of that page with `hasMore`, a page past the end is empty, anything else a bare `400`. A read of an unknown id may be the `sameAs` twin of a read of another actor's id, and the runner compares both answers (status, headers, body bytes). `access/notifications-scope` pages by 2. Removes the notifications **Case** row of `docs/security.md` §9.

### Behaviour to adopt

- Backends (xitekit-rs): page the inbox as above with a configurable page size and answer every refused read with the same bytes; the test adapter configures `perPage: 2` for `access/notifications-scope`; the runner compares `sameAs` twins of notifications cases (status, headers except `Date` and `Set-Cookie`, body bytes).

## [0.8.0-alpha.17] - 2026-12-08

Two-factor setup with the server-generated secret (XIT-313, SEC-5 part 3). Minor, additive (request `factor.uri`, `check:cases` rules, a new required case).

- **D155:** a `totp` factor may name `uri`, a captured `/setup/otpauthUri`; the step writes the code as `TOTP` and the runner computes it from that secret. `check:cases` models the pending and confirmed setups: confirm `200` with recovery codes, `409` without a live setup (none, expired, from before the latest sign-in) or after its cap, `429` under the per-actor lock, codes of other setups wrong, the confirm's time step refused at the challenge, refused `enable` and `disable` changing nothing, a remembered device refused after `disable` and re-enabling. New required case `access/two-factor-setup`. Narrows the two-factor setup rows of `docs/security.md` §9 to what stays unchecked.

### Behaviour to adopt

- Runners (xitekit-rs): replace the `TOTP` marker of a `factor` with `uri` by the RFC 6238 code of the captured URI's secret (algorithm, digits, 30-second steps) at the step time; fail the step when the name was never captured, the URI's secret differs from `/setup/secret` or is not base32, or the URI names a period other than 30 or an unknown algorithm.
- Backends (xitekit-rs): count wrong confirm codes toward the per-actor throttle and the setup's own cap, end a pending setup at the next sign-in and after its lifetime, accept only the live pending setup's codes on `confirm` and only the confirmed secret's at the challenge, store the confirm's time step as the last accepted one, change nothing on a refused `enable` or `disable`, revoke remembered devices on `confirm` and `disable`; pass `access/two-factor-setup`.


## [0.8.0-alpha.16] - 2026-12-08

Upload caps and list values (XIT-312, SEC-4 part 9). Minor, additive (case-input file field keys and form `twin`, `check:cases` rules, a grown required case).

- **D154:** case `file` fields declare `maxSize`, `multiple`, `maxFiles`, `maxPending` and `stored`, a form `twin`; `access/upload-token` pins the size cap, the pending cap and its release on attach, a token of another form, a hidden file field, and list values refused under `<name>` or `<name>.<index>`. Removes the upload **Case** row of `docs/security.md` §9.

### Behaviour to adopt

- Backends (xitekit-rs): cap pending uploads per actor, login session, form and field, count only accepted uploads and free places only on attach; refuse list values per list or per item index; the test adapter configures `maxPending` of `access/upload-token`, seeds its `media` rows and grants the peer `items.contract.view`.

## [0.8.0-alpha.15] - 2026-12-08

A change of the running actor's access in the access cases (XIT-313, SEC-5 part 2). Minor, additive (case-request step key `becomes`, `check:cases` rules, grown required cases).

- **D153:** a request step `becomes` gives the running actor another profile's roles, abilities and attributes before the step, keeping its id and login session. `check:cases` models the rest of the run with the new access: lazy widgets answer the new scope's figures or `403`; a signed media URL and a child-form handle that worked are served again to a profile that keeps the access and answer the `404` (the child save `422`) once the media's `see`, the parent form's abilities or the record's scope is gone, each alone; an engine search no longer finds a row that left the scope, nor a row the current scope excludes behind a stale document. `access/dashboard-widgets`, `access/signed-media`, `access/signed-media-redirect`, `access/child-handle` and `access/search-engine-scope` gain such steps. Narrows the re-check **Case + DSL** row of `docs/security.md` §9 to a value masked while indexed; remember-device binding and revocations get rows of their own.

### Behaviour to adopt

- Runners (xitekit-rs): apply `becomes` before the step through the test adapter by the application's own path for a change of roles, abilities or attributes, writing the user store only (never sessions, signed-URL or handle stores or figure caches); keep the running actor's id, login session, cookies and CSRF token, proved by the runner's own test; for the rest of the run, afresh for each running actor; `becomes` validated as a closed key.
- Backends (xitekit-rs): re-check ability and scope on every lazy widget load, signed media request (after the signature), child-form call (the parent record reached again) and engine search; never cache an authorization decision in the session, a URL, a handle or a figure cache that survives an access change; pass the grown cases.


## [0.8.0-alpha.14] - 2026-12-08

Engine-backed options (XIT-312, SEC-4 part 8). Minor, additive (case-input `source.engine`, `check:cases` rules, a grown required case).

- **D152:** `source.engine` runs a picker's `search` through the case engine; `check:cases` applies the D140 rules (word prefix over stale documents, document scope pre-filter, current-row re-check, current labels). `access/search-engine-scope` gains an engine-backed picker and six options searches. Removes the last options **Case** row of `docs/security.md` §9.

### Behaviour to adopt

- Backends (xitekit-rs): engine-backed options re-check every candidate against the current row inside the scope and label it from the database; the test adapter builds `related_id` of `access/search-engine-scope` with the engine.

## [0.8.0-alpha.13] - 2026-12-08

Values obtained by another actor in the access cases (XIT-313, SEC-5 part 1). Minor, additive (case-request step key `as`, `check:cases` rules, grown required cases).

- **D151:** a request step `as` is sent by another actor of `actor.json` in a separate login session; its captures feed the running actor's placeholders (never replaced by the `vars` fallback). `check:cases` models it with that actor's abilities and requires the running actor's use of the value, where its own would be accepted, to be refused as for a value never issued; the other actor then uses it successfully. `access/upload-token`, `access/child-handle`, `access/action-per-row-policy`, `access/signed-media`, `access/signed-media-redirect`, `access/detail-activity` and `access/palette-scope` gain a peer on the same team. Removes the cross-actor **Case + DSL** row of the `docs/security.md` §9 table.

### Behaviour to adopt

- Runners (xitekit-rs): a separate signed-in session per running actor for `as` steps (never restarted, at the current case time), one placeholder store shared with the running actor (proved by the runner's own test), never the `vars` fallback for a name an `as` step captured, its answer skipped in the running actor's leak scan, `effects` after all steps; `as` validated as a closed key.
- Backends (xitekit-rs): upload tokens, child-form handles, run ids, signed media URLs, activity and palette cursors bound to the actor (and login session) that obtained them, as D82, D99, D128, D131, D134 and D148 require; pass the grown cases.

## [0.8.0-alpha.12] - 2026-12-08

Options dependency values (XIT-312, SEC-4 part 7). Minor, additive (case-input `source.filter`, `check:cases` rules, a grown required case).

- **D150:** `source.filter` maps `dependsOn` fields to columns; `check:cases` narrows options to rows whose column equals each `values[<field>]=`, gives no options for empty, missing, invalid or unseen dependencies, reads a readonly dependency from the record when `key` is sent, and ignores other names. `access/options-scope` gains a status select, an internal code field and two pickers. Narrows the options **Case** row of `docs/security.md` §9 to engine-backed options.

### Behaviour to adopt

- Backends (xitekit-rs): dependency values validated as the field's own value (an invalid one gives empty options, never `422`), readonly dependencies read from the record when a key is sent, unseen dependencies empty whatever was sent, other names ignored; the test adapter builds `same_status_id` (filter status) and `same_code_id` (filter internal_code).

## [0.8.0-alpha.11] - 2026-12-08

Options search and record key (XIT-312, SEC-4 part 6). Minor, additive (case-input `source.excludeSelf`, `check:cases` rules, a grown required case).

- **D149:** options steps may send `search` and `key`; `check:cases` loads the key's record through the scope first (bare `404` for unknown, out-of-scope, malformed, repeated or bracketed keys, before the `403` of an actor without the form ability), cleans `search` as D41 says and matches it inside the scope, and leaves the record out with `excludeSelf`. `access/options-scope` gains a viewer without `items.update`, a second picker and twenty steps. Narrows the options **Case** row of `docs/security.md` §9 to dependency values and engine-backed options.

### Behaviour to adopt

- Backends (xitekit-rs): options `key` loaded through the scope before the ability and the field; one bare `404` for every unusable key (no `422`, no first page); `search` cleaned per D41 and matched only inside the scope; the test adapter builds `related_id` with `excludeSelf` and `replacement_id` without it.

## [0.8.0-alpha.10] - 2026-12-08

Real palette cursors (XIT-312, SEC-4 part 5). Minor, additive (case-input `palette.pageSize`, `check:cases` rules, a grown required case).

- **D148:** case-input `palette.pageSize`; `check:cases` pages each palette module by `pageSize` with an ignored, capturable cursor, answers a captured cursor for the same module and `q` with the next page, re-scoped and masked again, and `{modules: []}` for another `q`, another or hidden module, tampered and never-issued cursors, first-page and later cursors alike. `access/palette-scope` pins it with `pageSize: 2` and thirteen new rows. Removes the "Palette cursors (D105)" **Case** row of `docs/security.md` §9; another actor's cursor joins the cross-actor **Case + DSL** row.

### Behaviour to adopt

- Backends (xitekit-rs): palette cursors bound to actor, module and `q` (opaque; MACed or encrypted keyset or offset, never a hidden value in clear), every page re-scoped and masked again, has-more computed inside the scope; a cursor for another `q` or module, or a module the actor may not see, answers `{modules: []}`; the test adapter configures the declared `pageSize`.

## [0.8.0-alpha.9] - 2026-12-08

Owner re-check on every call of an owner-scoped form (XIT-312, SEC-4 part 4). Minor, additive (case-input `owner.store`, `check:cases` rules, required case).

- **D147:** for a dashboard button with `owner`, `check:cases` requires options, resolve, validate, generate, upload and the save under `<base>/<owner>` to answer `400` first, a bare `404` for an owner outside the scope or unknown, then `403` without the ability; canonical owner ids only; calls inside the scope answered; with `owner.store` saves pinned in `effects.db` with the owner from the path only. New required case `access/owner-form-calls`. Removes the D95 **Case** row of the `docs/security.md` §9 table.

### Behaviour to adopt

- Backends (xitekit-rs): every endpoint of an owner-scoped form re-checks the owner in its path like the load (`404` before `403`); only a canonical decimal id names an owner, and the owner never comes from values or the query; the test adapter declares the button form's fields (async select, generator, file), stores saves per `owner.store` and passes `access/owner-form-calls`.

## [0.8.0-alpha.8] - 2026-12-08

Generator `422` and uniqueness suffix (XIT-312, SEC-4 part 3). Minor, additive (case-input key, `check:cases` rules, a grown required case).

- **D146:** case-input `generator.unique`; `check:cases` requires a `422` with the catalogued required message under a missing sent input, and a uniqueness suffix counted over rows inside the actor's scope only. `access/generate-scope` pins both. Removes the D81 **Case** row of the `docs/security.md` §9 table (the child-form handle moves to the child-form endpoints row).

### Behaviour to adopt

- Backends (xitekit-rs): a generator answers `422` under the missing input; a uniqueness suffix skips only values of rows inside the actor's scope (never the record itself); the test adapter maps `generator.unique` and passes `access/generate-scope`.

## [0.8.0-alpha.7] - 2026-12-08

Relation lists and single relations in the access cases (XIT-312, SEC-4 part 2). Minor, additive (case-input keys, `check:cases` rules, a grown required case).

- **D145:** case-input relation columns `many`, `limit`, `item`, link `list` and `blank`, relation `label`; `check:cases` requires many-relation items and "+N" inside the related scope, the list and blank-defaulted link forms, and single relations that carry no label, id or link outside the actor's scope. `access/relation-counts` gains a many relation and a single relation with declared leaks. Removes the D90 **Case** row of the `docs/security.md` §9 table.

### Behaviour to adopt

- Backends (xitekit-rs): relation lists, "+N" and single relations are computed inside the related resource's scope; a single relation outside it sends no id, link or label; related-table links use the list form for list filters and add blank defaulted filters; the test adapter maps `many`, `limit`, `item` and `link.list`/`link.blank` and passes `access/relation-counts`.

## [0.8.0-alpha.6] - 2026-12-08

Detail page table widget reorder (XIT-312, SEC-4 part 1). Minor, additive (case-input keys, `check:cases` rules, required case).

- **D144:** case-input `detail.widgets` (a lazy table widget of rows whose `foreignKey` is the page's record; `detail.activity` now optional); `check:cases` replays `POST {endpoint}/reorder` with the record through the scope first, then only that record's rows, and `up`, `down` and edge moves among them. New required case `access/detail-widget-reorder`. Removes the first **Case** row of the `docs/security.md` §9 table.

### Behaviour to adopt

- Backends (xitekit-rs): a detail page's widget reorder endpoint checks the record's scope first (`404`), then every named row inside that record and scope (`404` for the whole call), then `see` and the reorder ability (`403`); the test adapter declares the widget from `detail.widgets` and passes `access/detail-widget-reorder`.

## [0.8.0-alpha.5] - 2026-12-08

Signed media URLs combined with a media library (XIT-311, owner). Minor, additive (case-input key, expected step key, `check:cases` rules, required case).

- **D143:** the app always issues the D134 session-bound URL; after the checks the server streams the file through its media library (default) or answers `302` to the library's temporary storage URL for that file (at most 60 seconds and never past the signed URL's expiry, `no-store`, `Referrer-Policy: no-referrer`, attachment override signed in for non-raster types, a private store on another site). The storage URL never appears in a payload; refusals stay one bare `404`. `input.json` `media.signed.redirect {origin, expiresParam, dispositionParam, maxSeconds}`, expected step `temporaryLocation` (origin, path, expiry, disposition, no forwarded grant). New required case `access/signed-media-redirect`.

### Behaviour to adopt

- Backends (xitekit-rs, through the media library port): serve D134 URLs by stream or by redirect as D143 item 3 says; the test adapter backs the redirect case with a fake storage issuing temporary URLs through the production code path; the runner checks `temporaryLocation` (D143).

## [0.8.0-alpha.4] - 2026-12-08

Nested form fields access case (XIT-302). Minor, additive (case-input keys, `check:cases` oracle, required case).

- **D142:** case-input form fields `fields` (children of a `group` or `repeater`) and `max`; `check:cases` requires `404` outside the scope, recomputes the nested template, readonly flags and values per actor, replays saves (ignored children, stored values before the rules, unknown row keys dropped, dotted `422` keys) and requires `effects.db` with every form column; repeater columns in `effects.db` compare as JSON. New required case `access/form-nested-scope`.

### Behaviour to adopt

- Backends (xitekit-rs): the test adapter maps a group child to `<group>_<child>` and a repeater to JSON text in its own column, the runner compares repeater columns as JSON values, and the form passes `access/form-nested-scope` (D142).

## [0.8.0-alpha.3] - 2026-12-08

`include=` access case (XIT-301) and the `uk` review recorded. Minor, additive (case-input key, `check:cases` oracle, required case).

- **D141:** `input.json` `table.includes` (relations with `see` and related columns); `check:cases` recomputes `included` and the `include` entries of `meta.ignored` per actor (D120 items 2 to 5). New required case `access/include-scope`.
- **Q21** closed: the owner reviewed the `uk` catalog and accepted all 14 questions (XIT-277).
- **D140 fixture fix** (reported by xitekit-rs): in `access/search-engine-scope` an unmasked phone cell has the phone shape of every other case (`{format: "phone", formatted, v: {country, number}}`), not a bare string; the `include-scope` oracle builds related phone cells the same way.

### Behaviour to adopt

- Backends that offer `includes` (xitekit-rs): pass `access/include-scope` (D141).

## [0.8.0-alpha.2] - 2026-12-08

Search engine access case (XIT-300, roadmap P4.4). Minor, additive (case-input key, `check:cases` oracle, required case).

- **D140:** `input.json` `engine.stale` (rows a stale engine index still holds) for a table with `search.driver: "engine"`; `check:cases` recomputes every engine search answer: only fields without `see` or `sensitive` are indexed, a term is a word prefix far from other indexed words, candidates are filtered by the indexed scope, then re-read through SQL with the actor's scope, with cells from the database. New required case `access/search-engine-scope` (a match, another team, rows that left and entered the team, a renamed row, a deleted row, terms only in a `see` or a sensitive column).

### Behaviour to adopt

- Backends with an engine driver (xitekit-rs): the test adapter indexes the seed and `engine.stale` rows through the real indexer, and the two-phase query passes `access/search-engine-scope` (D140).

## [0.8.0-alpha.1] - 2026-12-08

Case DSL freeze (XIT-308, P6.2, open question 15). Minor, additive (schema descriptions, new valid and invalid fixtures, checks, docs).

- **D139:** the case DSL is frozen at `$v: 1`: closed objects, and runners fail unknown keys and unsupported cases instead of skipping them. New keys are Minor; changing or removing one is Breaking (DSL `$v: 2`). New `docs/case-dsl.md` (freeze rules and the runner profile a package must support to claim it runs the cases) and `docs/case-dsl-reference.md` (every key, generated by `npm run gen:agents`). `check:agents` also fails when a DSL key is used by no valid fixture. New valid fixtures `fixtures/case-input/valid/` and `fixtures/case-actors/valid/`, and one unknown-key invalid fixture per case file.

### Behaviour to adopt

- Case runners (xitekit-rs): fail a case file with an unknown key and a case they cannot run, never skip it; state the spec version they run (D139).

## [0.8.0-alpha.0] - 2026-12-08

Open question 33 (XIT-296), closed before 1.0 on the owner's word. **BREAKING**: the item below rejects JSON that validated before. Every implementation repins to 0.8.0-alpha.0.

### Breaking

- **D137 amendment (open question 33):** `notifications.schema.json#/$defs/settings` `channel` matches `^private-(?!encrypted-|xk\.run\.)[a-z0-9_.-]+$`, so a notifications channel in the run namespace of D132 (`private-xk.run.…`) or an encrypted one (`private-encrypted-…`) is invalid; `input.json` `realtime.notifications` follows. New invalid fixtures `fixtures/notifications/defs/settings/invalid/run-namespace-channel.json` and `encrypted-channel.json`. Migration: name the notifications channel as a plain private channel outside `xk.run.` (for example `private-xk.notifications.{id}`). Renderers already refuse such a channel; servers that send one must rename it.

## [0.7.0-alpha.35] - 2026-12-08

SEC-1 deferred item (XIT-306, two-factor remember-device). Minor, additive (case-input field, expected step key, case kind, vectors, required case).

- **D138:** `input.json` `auth.rememberDevice {cookie, maxDays}` and expected step `rememberDevice: "issued" | "none"` on every challenge submit (checked by `rememberDeviceProblems`, vectors `fixtures/cookies/remember-device`, case kind `cookieRememberDevice`). `check:cases` models D76 item 5: the cookie only after a valid TOTP code with `remember_device`, never after a refused submit or a recovery code; a valid token skips only the challenge; the server refuses it after a password reset, `disable`, `recovery-codes` or `maxDays`. Runner rule: the jar keeps the issued device cookie until the case ends (a stolen copy). `setCookies: "strict"` no longer counts the device cookie as the session cookie (`setCookiesStrictProblems` takes its name). New required case `access/two-factor-remember-device`.

## [0.7.0-alpha.34] - 2026-12-08

SEC-1 deferred item (XIT-306, notifications channel). Minor, additive (case-input field, fixture steps).

- **D137:** `input.json` `realtime.notifications` names an actor's notifications channel with `{id}` for the actor's `id`. `check:cases` requires `200 {auth}` with `no-store` for the actor's own channel and a bare `403` for another actor's channel and any other name; the required case `access/notifications-scope` now subscribes to both actors' channels and ten refused names (other ids and id forms, `presence-`, public and upper-case forms, a suffix). Subscription steps of `access/action-per-row-policy` must post to `realtime.auth` exactly.

## [0.7.0-alpha.33] - 2026-12-08

SEC-1 deferred item (XIT-306, widget reorder). Minor, additive (required case, fixture steps).

- **D136:** new required case `access/widget-reorder`: a table widget's own reorder endpoint answers `400` without `X-Xitekit`, one bare `404` for a key outside the scope or unknown, `400` for a malformed or duplicate-key body, `403` without the ability or the widget's `see`, else `204` with the order values reassigned (`effects.db` replayed by `check:cases`; every refused call names rows it would move). `access/dashboard-widgets` now expects `404` from its widget table's reorder endpoint (no `sortableRows`).

## [0.7.0-alpha.32] - 2026-12-08

Fixture fix (D135 follow-up, reported by xitekit-rs). Fixtures and a `check:cases` lint; no schema change.

- **D135:** in `access/account-enumeration` and `access/phone-enumeration` the leak of the account name now lists every step except `home-after-login`, the signed-in page D135 added, which may show the actor's own name (D91 item 7); a conforming backend failed it. `check:cases` now fails a leak of the actor's name or email that covers a signed-in page after a sign-in, and still requires the enumeration name leak on every other step.

## [0.7.0-alpha.31] - 2026-12-08

Ukrainian catalog review (XIT-277). Patch, data update; no schema or payload change.

- **`i18n/uk.json`** (owner-approved review): «Вибрати/Виберіть» instead of «Обрати/Оберіть», «Стовпці» instead of «Колонки», `auth.failed` «Неправильний email або пароль.», «Електронна пошта» in the `auth.*` field label and verification title, `ui.action.leave` «Залишити сторінку» (no longer the same word as sign-out; `ui.state.unsaved_changes` follows), `ui.dashboard.list_empty` «Тут поки нічого немає», download «Звантажити» (upload stays «Завантажити»). The ASCII apostrophe stays.

## [0.7.0-alpha.30] - 2026-12-08

SEC-3 cases, part 3 (XIT-253). Minor (case schemas, vectors, fixture pins and steps; host-only `Path=/` session cookies are a new server rule).

- **D135:** expected step `setCookies: "strict"` (per `Set-Cookie` line: `Secure`, `SameSite=Lax|Strict`, `Path=/`, no `Domain`, `HttpOnly` except `XSRF-TOKEN`, and one live session cookie; vectors `fixtures/cookies/strict`, case kind `cookieStrict`) and request step `jarFrom` (the cookies from before a sign-in must be signed out). The `auth` cases pin both at sign-in, visit a page after every sign-in and pin `clearHistory` and `encryptHistory` there; `check:cases` requires `no-store` on a save answer that carries a created secret. New rules: the session cookie is host-only with `Path=/`.

## [0.7.0-alpha.29] - 2026-12-07

SEC-3 cases, part 2 (XIT-253). Minor, additive (case schemas, required case).

- **D134 (owner):** signed media URLs live at most 15 minutes, carry an HMAC over the whole URL and the login session, are re-checked like the media endpoint and served with the D130 headers plus `Referrer-Policy: no-referrer`, appear only in `no-store` answers, are never logged, and every refusal is one bare `404` with `no-store`; an edge host conforms only same-site and session-bound. Case input `media.field` and `media.signed {ttlMinutes}`, request steps `tamper` (`values`, `truncate`, `append`, `repeat`), `queryFrom`, `anonymous` and `at` (signed-media cases), new required case `access/signed-media`.

## [0.7.0-alpha.28] - 2026-12-07

SEC-3 cases, part 1 (XIT-253). Minor, additive (case schemas, required case).

- **D133:** expected steps gain `headersLike` (regular expression per header), `bodyValues` (exact values on a schema-only page answer) and, on `OPTIONS` steps, `statusIn`. New required case `access/security-headers`: `no-store`, `Referrer-Policy`, `nosniff`, `X-Robots-Tag` on an Inertia visit, a full page load, a `/_xk/` answer and its `400`, a strict CSP on both pages; `encryptHistory: true`; no `Access-Control-Allow-*` grant, and empty foreign and `null`-origin preflights. Expected steps also gain `csp: "strict"` (vectors `fixtures/csp/strict`, case kind `cspStrict`) and `document: true` (a full page load).

## [0.7.0-alpha.27] - 2026-12-07

Fixture fix (XIT-264 follow-up). Fixtures and a `check:cases` lint; no schema change.

- **D67:** `hidden-not-saved` and `upload-token` updates now send the `updatedAt` they loaded (the saves of `upload-token` were rearranged so every lock matches for every actor); `check:cases` fails an update without `updatedAt` or `version` that answers `200`.

## [0.7.0-alpha.26] - 2026-12-07

SEC-2 cases, part 5 (XIT-252). Minor, additive (case schema, required case steps).

- **D132:** case input `realtime {auth}` (the broadcast auth endpoint). `access/action-per-row-policy` now captures the run id and pins the run poll (`runProgress`, else one bare `404` for an unknown or earlier-session run) and the `private-xk.run.{runId}` subscription (`200 {auth}`, else `403`), both only for the actor and login session that started the run.

## [0.7.0-alpha.25] - 2026-12-07

SEC-2 cases, part 4 (XIT-252). Minor, additive (case schema, required case).

- **D131:** case input form field `child {form, endpoint, ability, table, label}`; new required case `access/child-handle`: the create ref and its parent handle only for actors who may write the field and open the child, the child load and save with the handle (`no-store`, created record named), and one bare `404` with `no-store` for a forged, malformed, keyed, foreign-form or earlier-session handle; a save with a forged handle is a `422` that writes nothing; `400` first, `403` before the handle.

## [0.7.0-alpha.24] - 2026-12-07

SEC-2 cases, part 3 (XIT-252). Minor, additive (case schemas, required case).

- **D130:** stored files are served only for a record inside the actor's scope and with the ability, with one bare `404` for an unknown id, another scope or a missing ability; a served file carries its stored type, `nosniff`, `no-store`, a sandbox CSP and `Cross-Origin-Resource-Policy: same-origin`, and anything but a raster image is an attachment with a safely quoted name. Case input `media` (subject `media`), expected step `file {kind}`, new required case `access/media-access`.

## [0.7.0-alpha.23] - 2026-12-07

Catalog locales (XIT-273). Data update; no schema or payload change.

- **D129 (owner):** the shared dictionaries ship in `en` and `uk` only; the `ru` and `ka` catalogs are removed and `check:i18n` checks the two. Other locales come later as application catalogs. Q21 narrowed to the `uk` review.

## [0.7.0-alpha.22] - 2026-12-07

SEC-2 cases, part 2 (XIT-252). Minor, additive (catalog key, case schema, required case).

- **D128:** every upload token a save cannot use gets `422` with the new catalog key `form.validation.upload_invalid` (en, uk, ru, ka), the same body whatever the cause; the upload answer carries `no-store` and a conforming server fills `name`, `mime` and `size`. Case input form field `accept`. New required case `access/upload-token`: upload access order (`400`, `404`, `403`), type detected from content, one attach per token, reused, forged, malformed and other-session tokens refused alike, a readonly file field ignored on save.

## [0.7.0-alpha.21] - 2026-12-07

SEC-2 cases, part 1 (XIT-252). Fixtures only; no schema change.

- **XIT-252:** `action-per-row-policy`, `hidden-not-saved` and `locked-selection` declare `leaks`: other teams' rows for actors scoped to team 10, values and names of columns or fields the case does not declare, the scope column and team names, and a value submitted for a hidden field (never echoed).

## [0.7.0-alpha.20] - 2026-12-07

SEC-1 remainder cases, part 8 (XIT-251). Fixtures and a `check:cases` lint; no schema change.

- **XIT-251 h:** the `two-factor-*` required cases now expect `Cache-Control: no-store` on every answer of the challenge endpoint, the challenge page and the two-factor settings endpoints (D76 item 8; `400` guards and `401`/`419` aside), and `check:cases` requires it. The remember-device cookie attributes, a confirm with the server-generated secret and concurrent recovery-code use stay review-only.

## [0.7.0-alpha.19] - 2026-12-07

Error page props (XIT-266). Minor, additive.

- **D127:** `page.schema.json#/$defs/errorPage` (Inertia component `XitekitError`) and `#/$defs/errorProps`: `status` (400 to 599) and plain-text `message` required, optional `retryAfter` (1 to 86400 s, only on `429`/`503`, mirrors `Retry-After`) and `reference` (opaque support id, never exception or trace text), plus `xk` and `errors`. A `5xx` message is generic; `419` means the session expired.

## [0.7.0-alpha.18] - 2026-12-07

SEC-1 remainder cases, part 7 (XIT-251). Minor, additive (case schemas only).

- **XIT-251 g:** case input form field `generator {kind: "slug", from}`. New required case `access/generate-scope`: `POST {endpoint}/generate/{field}` answers `400` first, `404` for a record outside the scope before the `403` of an actor who may not save, `404` for an unknown key, for a field the save would not write (hidden, readonly, masked), an unknown field or one without a generator, and otherwise `{value}` with `no-store`, built from the sent input only when the actor may write it and from the stored record otherwise (D81). D82 channel authorization waits for cross-actor capture (XIT-252).

## [0.7.0-alpha.17] - 2026-12-07

SEC-1 remainder cases, part 6 (XIT-251). Minor, additive (case schemas only).

- **XIT-251 b:** case input lazy stat `url` / `refreshMs` and `chart` widget (one count series grouped by a column). `access/dashboard-widgets` pins that lazy stats and charts carry no figures on the page, and every JSON load (a repeated load standing for a refresh) answers figures inside the actor's scope, a bare `403` without the widget's ability and `400` without `X-Xitekit` (D56, D78, D110).

## [0.7.0-alpha.16] - 2026-12-07

SEC-1 remainder cases, part 5 (XIT-251). Minor, additive (case schemas only).

- **XIT-251 a:** case subject `detail` and case input `detail` (page with one activity block). New required case `access/detail-activity`: activity entries about a field the actor does not get or gets masked are absent on the page and on older pages (D77 item 6); the page cursor continues only on its own record, a forged or another record's cursor ends the list, a record outside the scope is `404`, and `400` without `X-Xitekit` comes first (D99). `expected.<actor>.schema.json` may now hold a `kind: "detail"` payload.

## [0.7.0-alpha.15] - 2026-12-07

SEC-1 remainder cases, part 4 (XIT-251). Minor, additive (case schemas only).

- **XIT-251 c:** case input relation `scope` and column `count`, `relation`, `link`. New required case `access/relation-counts`: a counter counts only related rows inside the actor's scope of the related resource, and its related-table link (`/items?filter%5Bteam%5D=<key>`) is sent on every row, zero counts included (D90).

## [0.7.0-alpha.14] - 2026-12-07

SEC-1 remainder cases, part 3 (XIT-251). Minor, additive (case schemas only).

- **XIT-251 e:** case input `dashboard.buttons[].owner` and command `rowConfirm`. `access/dashboard-widgets` pins that an owner-scoped create form (D95) answers `400` without `X-Xitekit` first, then `404` to a load naming a team outside the actor's scope (the manager may invite, but only for team 10) or an unknown team, before the `403`, and the form with the loaded endpoint inside it; the ownerless URL is `404`. `access/masked-sort-blocked` pins a row confirmation (D96) built only from unmasked cells, never from the masked phone.

## [0.7.0-alpha.13] - 2026-12-07

SEC-1 remainder cases, part 2 (XIT-251). Fixtures and a `check:cases` lint; no schema change.

- **XIT-251 d:** `access/scoping` pins that a table without `sortableRows` answers `404` to `POST {endpoint}/reorder` for every actor (D52 (3), D93).

## [0.7.0-alpha.12] - 2026-12-07

SEC-1 remainder cases, part 1 (XIT-251). Minor, additive (case schemas only).

- **XIT-251 f:** `access/dashboard-widgets` also pins dashboard page commands (D100): a command is absent for an actor without its ability, and the load of its modal form answers `403`; case input `dashboard.buttons`.

## [0.7.0-alpha.11] - 2026-12-07

Case DSL for the security cases (D126, XIT-250). Minor, additive (case schemas only).

- **D126:** `vars`, `{{name}}` placeholders and `capture` for server-generated values; `multipart` steps with synthetic files; `OPTIONS` preflight steps; `restart` starts a new login session outside `auth` cases; statuses `401`, `405`, `413`, `415`.

## [0.7.0-alpha.10] - 2026-12-07

External search engines (D124, XIT-255). Minor, additive.

- **D124:** `search.driver` `engine` (hybrid over `fields` and `relations` only); the engine proposes keys, the server re-reads them through SQL with scope and filters; masked, sensitive and secret values are never indexed.

## [0.7.0-alpha.9] - 2026-12-07

Nested forms (D121–D123, XIT-254). Minor, additive.

- **D121:** field `group` (object value, dotted error paths, depth at most 3, nested fields are plain inputs).
- **D122:** field `repeater` (rows from a template, `min`/`max` up to 100, `sortable`, whole-set save, readonly when the actor cannot edit every child); not in bulk command fields.
- **D123:** form `steps` (wizard, client-side state, one submit); keys `ui.form.step_back`, `ui.form.step_next`, `ui.form.step_progress`.

## [0.7.0-alpha.8] - 2026-12-07

Relation loading and `include=` (D120, XIT-220). Minor, additive.

- **D120:** servers eager-load what declared columns need without client help; `table.includes` (up to 10 names) lets plain-JSON clients ask for related records with `include=`, answered in `table-data.included` (`relatedRow`, to-many capped at 100, related scope and masks apply); refused names in `meta.ignored`; tables without `includes` leave `include` to the application.

## [0.7.0-alpha.7] - 2026-12-07

List and progress widgets (D119, XIT-219). Minor, additive.

- **D119:** `dashboard.schema.json` gains `list` (up to 50 flat rows with stat values) and `progress` (`value` of `max`, exact `max > 0`, `value <= max` in `check:schema`), embedded or lazy with `listWidgetResponse` / `progressWidgetResponse`, live with `refreshMs` like lazy stats (D110). Key `ui.dashboard.list_empty`.

## [0.7.0-alpha.6] - 2026-12-07

Data update rule (D117, XIT-244) and release path (D118, XIT-245). Documentation and gates; no schema change.

### Changed

- **D117:** `docs/versioning.md`: a CLDR, ICU, libphonenumber or ISO 4217 update that changes display strings only, or widens validity (with a `### Data` changelog section), is a minor; one that narrows or changes validity is a major unless the owner accepts it as a standard's own correction. Verdicts are never skipped on a data mismatch; gates pin this for phone vectors.
- Tooling (XIT-246): CI runs only by hand (`workflow_dispatch`) on the xitedev self-hosted runners with SHA-pinned actions (`docs/ci.md`); new `check:licenses`, `check:scrub`, `check:all` (local mirror of CI).
- Repository hygiene (XIT-247): `SECURITY.md`, `CONTRIBUTING.md`, README status "alpha, pre-1.0", new `check:links` (relative links and repository paths in Markdown).
- **D118:** no 0.x, beta or rc release; the first version without a suffix is `1.0.0`; schemas are published at their `$id` and never changed; packages keep their own semver.

## [0.7.0-alpha.5] - 2026-12-07

"Behaviour to adopt" after 1.0 (D116, XIT-243). Additive.

### Added

- **D116:** optional `since` on the case head (`case.schema.json`); the 30 required access cases carry `since: "1.0.0"`. From 1.0.0 `check:cases` requires it on required cases and refuses one later than `SPEC_VERSION`; before 1.0 a missing `since` is a warning. `docs/versioning.md`: after 1.0 a behaviour change or required case for an existing rule is a minor with `### Behaviour to adopt`, a new requirement is a major.

### Behaviour to adopt

- **D116:** case runners read `since` and report conformance per spec minor.

## [0.7.0-alpha.4] - 2026-12-07

Compatibility rule for 1.x (D115, XIT-242). Additive.

### Added

- **D115:** consumer fixtures `fixtures/<schema>/consumer/*.json` (`{unknown, payload}`, seven of them): a later minor's payload that strict validation refuses and that is valid with the unknown keys ignored; `check:schema` runs them. `docs/versioning.md` states the rule.

### Behaviour to adopt

- **D115:** renderers ignore unknown keys at any depth, except on commands and row `confirms`, which stay drop-on-unknown-key (D43, D96); an unknown column, widget, chart, block or stat value type shows an "unsupported" placeholder, a form with an unknown field type or an unknown `inputType`, field `mode` or `submit.method` fails closed, an unknown menu `method` drops the item, unknown presentational enum values count as absent; new key `ui.state.unsupported`; producers stay strict and send behaviour-changing additions only to renderers pinned on a version that knows them. No version header in 1.0.

## [0.7.0-alpha.3] - 2026-12-07

Document head metadata (D125, XIT-227). Additive.

### Added

- **D125:** `shared.xk.head` (`shared-props.schema.json#/$defs/head`): `title`, `appName`, `titleTemplate` (default `{title} · {app}`), `description`, `themeColor` (one colour or `{light, dark}`), `robots` (`noindex` always on `app` and `auth`; `index` only on `guest` pages, `check:schema`). Case kind `documentTitle` with vectors `fixtures/head/title/case.json`.

### Behaviour to adopt

- **D125:** without `head` a renderer manages nothing, and an absent `robots` on a `guest` page leaves robots unmanaged, so adoption never de-indexes an existing public page. Servers render the head into the initial HTML with `data-xk-head` and `<title data-xk-default>`, compute the title chain of the `head/title` vectors, and send `X-Robots-Tag: noindex, nofollow` on `app`, `auth`, `noindex` guest pages and `/_xk/` answers; renderers update the title and managed tags after every full visit (partial reloads change nothing), always `noindex` and no Open Graph on `app` and `auth` pages, Open Graph only on indexed public `guest` pages. Numbered D125: the 1.0 roadmap reserves D115–D124.

## [0.7.0-alpha.2] - 2026-12-07

Non-geographic phone numbers (D114, XIT-218, open question 1). Minor: no previously valid JSON is rejected; requires adoption by typed consumers (`Phone` is a union) and by renderers before they receive such a value.

### Added

- **D114:** `phone.schema.json` accepts a non-geographic number (+800, +808, +870, +878, +881, +882, +883, +888, +979) as `{number, country: null}` (`Phone` is now a union in the generated types); `field.schema.json#/$defs/phone` `nonGeographic` (default false) opts a field in; `check:schema` refuses it on `auth.*` and `profile.*` forms. Phone parse vectors gain `input.nonGeographic`.

### Behaviour to adopt

- **D114:** renderers handle `country: null` (international format, no flag); a server sets the option or sends such values only once every renderer it serves is on 0.7.0-alpha.2 or later; backend libraries accept them only on opted-in fields and never as account identifiers or code destinations.

## [0.7.0-alpha.1] - 2026-12-07

Mask kinds `full` and `partial` (D113, XIT-217, open question 4). Additive on the schema.

### Added

- **D113:** `common.schema.json#/$defs/mask` `kind` `full` (always `••••••••`, no `keep`) and `partial` (`keep` 1 to 4: the value trimmed of White_Space; with at least `2 × keep + 4` code points and its last `keep` code points all in `[0-9A-Za-z]`, `•••• ` plus those code points, else the full mask). Case kind `mask` with vectors `fixtures/mask/apply/case.json` (`check:vectors`); `check:cases` checks masked values against their mask's shape. `Mask` in the generated types is now a union by `kind`.

### Behaviour to adopt

- **D113:** backend libraries offer `full` and `partial` and pass the vectors; send them only to renderers pinned on 0.7.0-alpha.1 or later.
- **D113 item 4 narrows N8:** the `phone` mask is `•••• ••`, followed by a space and the last `keep` digits only when `keep` ≥ 1 and the number is E.164 with at least `keep + 7` digits.

## [0.7.0-alpha.0] - 2026-12-07

The breaking batch before 1.0 (D112, XIT-216). **BREAKING**: every item below rejects JSON that validated before. Every implementation repins to 0.7.0-alpha.0.

### Breaking

- **D112 item 1:** `check:schema` rejects a password, one-time, masked or `sensitive` field named in another field's `dependsOn`, in a form or a command's `fields` (open question 25). Migration: drop the secret from `dependsOn`; resolve on a non-secret field.
- **D112 item 2:** `table.createForm` and `table.editForm` are removed (open question 29, D80). Migration: a `global` `modal` command for create, a `row` `modal` command for edit (D59); renderers drop their `createForm`/`editForm` code.
- **D112 item 3:** on Xitekit pages, every shown field of a preset form has a non-blank `label` or a dictionary row (D29, D51). Migration: send `label`, or an `auth.field.<name>` row in `xk.i18n`.
- **D112 items 4, 5:** `current_password` sends `autocomplete: "current-password"`; on `auth.twofactor`, `code` sends `one-time-code` and `recovery_code` sends `off`. Migration: send the tokens.
- **D112 item 6:** an `order` reorder request names each row once by `String(key)`. Migration: renderers deduplicate keys before sending.
- **D112 item 8:** a lazy table widget with `history: true` has no id among `filter`, `search`, `sort`, `page`, `strict`. Migration: rename the widget.
- **D112 item 9:** table cell names (columns and stack children) are unique. Migration: rename the duplicate column or child.
- **D112 item 10:** `tags.suggestions` are unique, non-empty, at most 255 characters. Migration: deduplicate and trim the list on the server.

- **D112 fixtures:** `table/valid/full.json` no longer carries `createForm` / `editForm`; `table/invalid/create-form-keyless.json` is replaced by `table/invalid/{create,edit}-form-removed.json`. Packages that vendor fixtures re-vendor them.

### Decided

- **D112 items 7, 11:** reorder `up`/`down` stays valid in 1.x; both detail layouts (`sections` + `widgets`, and `blocks`) stay valid in 1.x.

## [0.6.0-alpha.32] - 2026-12-07

Phone accounts as a required access case (D111, XIT-210 part 2). Additive DSL keys; a new required case.

### Added

- **D111:** `case-input.schema.json` `auth.identifier` (`email`, `phone`), `auth.codeLogin`, `auth.code`, `auth.codes` (`resendSeconds`, `dailyCap`, `failureBudget`); `case-actors.schema.json` `phone`; `case-protocol.schema.json` `effects.sms` (`{number, purpose}`, the sender fake's record). `check:cases` (`lintPhoneEnumeration`, gated) pins phone pairs, requests held back by the per-number interval and daily cap, and predicts the codes sent. Required access case `access/phone-enumeration`.

### Behaviour to adopt

- **D111:** backend libraries pass `access/phone-enumeration` with a test adapter that provides the sender fake, issues no all-zero code and lifts per-session and per-client caps.
- **D111 amends D109 item 4:** the per-number daily cap counts the sends of the last 24 hours (rolling window). The case runs within minutes, so the window shape stays review-only.

## [0.6.0-alpha.31] - 2026-12-07

Live refresh of lazy stats (D110, open question 5). Additive.

### Added

- **D110:** `dashboard.schema.json#/$defs/stat` `refreshMs` (15000 to 3600000, only with `url`), refreshing like a live chart (D78 item 7); catalog key `ui.dashboard.stale` (en, uk, ru, ka). Open question 5 resolved; table widgets keep no timer.

### Behaviour to adopt

- **D110:** renderers refresh lazy stats with `refreshMs`; backend builders offer `refreshMs` on lazy stats; servers send it only to renderers on 0.6.0-alpha.31 or later, with an HTTP `max-age` below `refreshMs`, re-checking ability and scope on every refresh and never extending an idle-session window.

## [0.6.0-alpha.30] - 2026-12-07

Phone as the account identifier (D109, XIT-210 part 1). Additive: a new preset, catalog keys and `check:schema` rules; email-only applications change nothing.

### Added

- **D109:** preset `auth.otp` (the one-time-code page); catalog keys `auth.field.phone`, `auth.otp.title`, `auth.otp.submit`, `auth.otp.sent`, `auth.otp.invalid` (en, uk, ru, ka).
- **D109:** `auth.login`, `auth.register` and `auth.forgot` may carry a `phone` field in place of `email`; a phone `auth.reset` carries `code` in place of the token. The flows are password sign-in by phone, sign-in by code (its own endpoint), phone sign-up (no stored pending account; never signs in before the code, which sets the password; an existing number gets no code) and reset by code (ends at the login page).
- **D109:** `check:schema` (`authIdentifierProblems`, gated): `auth.login`, `auth.forgot` and a phone sign-up never carry both `email` and `phone` (an email sign-up may keep a contact phone); `phone` is a phone field; a phone sign-up has no password input and number forms no one-time-code input; code pages (`auth.otp`, a code-carrying `auth.reset`) have a `one-time-code` `code` input and no identifier; `one-time-code` inputs on `auth.*` and `profile.*` forms (and `code` on `auth.otp`) are never echoed.

### Behaviour to adopt

- **D109:** renderers know `auth.otp` and the `phone` label. Backends that offer phone accounts follow the code rules (CSPRNG, at least 6 digits, 10 minutes, single-use, bound to number, purpose and session, 3 tries per code and per-number, per-prefix and global failure budgets, HMAC, never logged), indistinguishable pending requests, the silent per-number sending limits, re-authentication for a number change, and a pluggable sender with a test fake.

## [0.6.0-alpha.29] - 2026-12-07

Chart value axis: a fitted baseline for lines and scatter, and tick precision (D108). Existing unstacked line and scatter charts are drawn on a fitted axis once the renderer moves to this version; on the wire only optional keys are added.

### Added

- **D108:** `dashboard.schema.json#/$defs/chart` `yScale` (`auto`, `zero`), `yMin`, `yMax`, only on unstacked `line` and `scatter`; `yScale: "zero"` takes a positive `yMax` but not `yMin`; `yMin` below `yMax` (`check:schema`, `chartAxisProblems`, gated). Fixtures under `dashboard/defs/chart/`.

### Changed

- **D108:** the value axis of an unstacked line or a scatter is fitted to the data by default (never extended to zero for its own sake, a margin of up to 10 % of the span then rounded outward, ending exactly at a sent bound); bounds widen and never clip. Axis tick labels never repeat: the tick step follows `decimals`, else the fewest fraction digits that keep labels distinct, else fewer ticks (at least two distinct labels); compact notation only while ticks stay distinct. Amends D78 item 5.

### Behaviour to adopt

- **D108:** renderers fit line and scatter axes and pick tick precision; backend data builders offer `yScale`, `yMin`, `yMax`; servers wanting the old zero-based line send `yScale: "zero"`.

## [0.6.0-alpha.28] - 2026-12-07

Enumeration-safe registration (D107, owner decision on open question 32). No wire shapes change; behaviour change for sign-up.

### Added

- **D107:** `case-input.schema.json` `auth.register` (`url`, `endpoint`, `done`); catalog key `auth.register.sent` (en, uk, ru, ka); register pairs in `access/account-enumeration` (accepted and refused sign-ups, the home page redirected after them, the new account unable to sign in before its link), gated.

### Changed

- **D107:** a sign-up never signs in. An existing email answers exactly like a new one (`200 {redirect: done, message: auth.register.sent}` / `303` to the done page with a toast); the account is finished through the emailed link. Open question 32 resolved.

### Behaviour to adopt

- **D107:** backends that offer `auth.register` stop signing in on sign-up and never answer "email already taken".

## [0.6.0-alpha.27] - 2026-12-07

No account enumeration on login, reset-link and reset as a required access case (D106, XIT-199); palette trim corrected. No shapes change; the catalog gains two messages.

### Added

- **D106:** `case-input.schema.json` `auth.forgot`; request step `sameAs` (the unknown-account twin of an earlier submit or visit; the runner also compares the two actual answers); catalog keys `auth.forgot.sent` and `auth.reset.invalid` (en, uk, ru, ka). `check:cases` pins every pair to one answer per preset: login `422 auth.failed` / `303` to the login page, forgot `200 {redirect, message: auth.forgot.sent}` / `303` with a toast, reset `422 auth.reset.invalid` / `303`; afterwards the attempted password fails and the own one signs in. Required access case `access/account-enumeration` (gated).
- Open question 32: enumeration-safe registration (needs an owner call).

### Changed

- **D106 item 6:** the palette term is trimmed of Unicode White_Space (D79), not ASCII white space as D105 said; `access/palette-scope` gains `unicode-padded`.

### Behaviour to adopt

- **D106:** backends pass `access/account-enumeration`: identical answers for a known and an unknown email on login, forgot and reset, with the catalog messages; a palette trim of Unicode White_Space.

## [0.6.0-alpha.26] - 2026-12-07

Palette search as a required access case (D105, XIT-199). Additive to the case DSL; nothing on the wire changes.

### Added

- **D105:** case subject `palette` and `case-input.schema.json` `palette` (ability, `minLength`, modules over the case resource with `see`, `search` columns and `unmask`); `check:cases` computes every `GET /_xk/palette` answer: `403` without the ability, `{modules: []}` for paging requests and short or long terms, otherwise only visible modules with rows inside the scope matched on columns the actor may see unmasked, `no-store`; unreachable matches must be declared leaks; required access case `access/palette-scope` (gated).

### Behaviour to adopt

- **D105:** backends pass `access/palette-scope`.

## [0.6.0-alpha.25] - 2026-12-07

Notifications and menu badges as a required access case (D104, XIT-199). Additive to the case DSL; nothing on the wire changes.

### Added

- **D104:** case subject `notifications` and `case-input.schema.json` `notifications` (table, owner column, columns, optional `badges` counted over the case resource inside the scope); `check:cases` replays `GET /_xk/notifications`, `POST /_xk/notifications/{id}/read` and `read-all` against the seed: only the actor's own rows, newest first, `404` for any other id, read-all only the actor's own, `menuBadges` only for entries the actor may see; `effects` hold every row's read state; required access case `access/notifications-scope` (gated).

### Behaviour to adopt

- **D104:** backends pass `access/notifications-scope`.

## [0.6.0-alpha.24] - 2026-12-07

Resolve as a required access case (D103, XIT-199). No shape changes; answers D94 left open are pinned.

### Added

- **D103:** `check:cases` checks every `POST {form.endpoint}/resolve` step (D94): key and ability as D102; `{fields: [], values: {}}` when the changed field is one the actor cannot write (absent, masked, readonly, unknown), whatever was sent; for a writable one, only dependents the actor sees whose other inputs it sees unmasked (patched only when unmasked, `displayIf` dependents only to `null`), and every `displayIf` dependent of it listed with its current visibility. Required access case `access/resolve-scope` (gated).

### Behaviour to adopt

- **D103:** servers answer `{fields: [], values: {}}` to a change of a field the actor cannot write never move a dependent with an input the actor cannot see, and list every `displayIf` dependent of a writable change with its current visibility; backends pass `access/resolve-scope`.

## [0.6.0-alpha.23] - 2026-12-07

Live validation as a required access case (D102, XIT-199). No shape changes; a server now always resolves a sent `key` through the scope on a form that can edit a record (the MAY skip of D70 item 4 and D94 item 5 is withdrawn).

### Added

- **D102:** `check:cases` checks every `POST {form.endpoint}/validate` step (D70): with `key`, the record through the actor's scope first (`404` for an outside, unknown or malformed key), then the form's `save` ability (`403`); `{errors: {}}` for a field the actor's save would not write (absent, masked, readonly, unknown), whatever was sent; for a writable field, `422` with the catalog's message under exactly that field when the DSL rules refuse the value, `{errors: {}}` otherwise. Required access case `access/validate-scope` (gated).

### Behaviour to adopt

- **D102:** backends resolve a sent `key` through the scope on `/validate`, `/resolve` and field options of a form that can edit a record, even without record-aware rules (only `/validate` is checked by a case; `/resolve` and options `key` stay SEC-1), and pass `access/validate-scope`.

## [0.6.0-alpha.22] - 2026-12-07

Options scoping as a required access case (D101, XIT-199). Additive to the case DSL.

### Added

- **D101:** `case-input.schema.json` form field `source: {label}` (options from the case resource inside the actor's scope, ordered by key); `check:cases` recomputes every options step from `seed.sql` and requires `404` for a field the actor may not see or an unknown one; required access case `access/options-scope` (gated).

### Behaviour to adopt

- **D101:** backends pass `access/options-scope`; case runners compare options bodies.

## [0.6.0-alpha.21] - 2026-12-07

Page commands on dashboards (D100, XIT-203). Additive.

### Added

- **D100:** `dashboard.schema.json` `buttons` (at most 50 global `link` or `modal` commands, unique keys checked by `check:schema`, gated), shown in the page header like a detail page's `buttons`; no `action`; a modal reloads the dashboard after a save (D59). Fixtures `dashboard/valid/page-buttons.json`, `dashboard/invalid/buttons-{action,row-scope,duplicate-key,too-many}.json`.

### Behaviour to adopt

- **D100:** servers send `buttons` only to renderers pinned on 0.6.0-alpha.21 or later; renderers draw them in the dashboard header.

## [0.6.0-alpha.20] - 2026-12-07

Loading older entries of an activity block (D99, XIT-198). Additive.

### Added

- **D99** (answers open question 28): `activityBlock` `url` and `cursor` (together), `detail.schema.json#/$defs/activityPage` `{items, cursor}` for `GET {url}?cursor=`; `url` under `/_xk/`; the record is re-authorized on every call, entries filtered as embedded ones, the block's visibility re-checked, the cursor (`[A-Za-z0-9._~-]{1,512}`) MACed or encrypted and bound to actor, login session, record and block, a missing or bad cursor ends the list (`{items: [], cursor: null}`), entries filtered before the page is cut, `no-store`; renderers show "load more" (`ui.detail.activity_more`), discard the block's entries on 401/403/404/419, keep at most 1000. Fixtures `detail/valid/blocks-activity-more.json`, `detail/invalid/activity-url-*.json`, `detail/defs/activityPage/`.

### Behaviour to adopt

- **D99:** servers send `url`/`cursor` only to renderers pinned on 0.6.0-alpha.20 or later and serve `activityPage`; renderers implement "load more".

### Known gaps

- No access case for activity pages yet (scope, filtering, a cursor bound elsewhere): the case DSL has no plain-JSON step with an expected body (SEC-1).

### Changed

- Documents (XIT-197): `docs/02-schema-contract.md` marked as a non-normative overview; `docs/backlog.md` current-state and open-question sections replaced by pointers and its checklist updated; the question map in `docs/decisions.md` notes D63 and D68; `docs/versioning.md`, `docs/fixtures.md`, `docs/canonical-json.md` and `README.md` say how to run their CI checks locally while CI is disabled; `docs/v1-readiness.md` updated. No contract change.

## [0.6.0-alpha.19] - 2026-12-07

What `$v` means (D98) and created secrets (D97). No JSON changes validity.

### Changed

- **D98** (XIT-197, 1.0 readiness): the `schemaVersion` description and `docs/02-schema-contract.md` §1.4: `$v` is `1` through every 0.x version and all of 1.x; `$v: 2` is reserved for a major from 2.0.0 on that changes the shape of payloads carrying `$v`. Fixture `form/invalid/version-2.json`.
- **D97** (answers open question 26, XIT-197): created secrets stay one printable value per save answer in 1.0; multi-line material (PEM keys) is not covered and stays on the application's own page under `docs/security.md` §5. No schema change, no new behaviour.

## [0.6.0-alpha.18] - 2026-12-07

Row-specific confirmation text (D96, XIT-195). Additive.

### Added

- **D96** (answers open question 30): `table-data` `rows[].confirms` (command key → `common.schema.json#/$defs/rowConfirm`, a message or object without blank text, no `false`, at most 50): rewords, for that row, a confirmation the command already shows (`danger` and labels inherited, never weakened); ignored where the command shows none; server-built plain text naming only the row key and values sent unmasked in the row; malformed shapes drop the command(s) for that row. Fixtures `table-data/valid/row-confirms{,-string}.json`, `table-data/invalid/row-confirm-*.json`, `table-data/invalid/row-confirms-{array,too-many}.json`.

### Behaviour to adopt

- **D96:** renderers reword a confirmation with a row's `confirms` entry, inherit `danger` and labels, and fail closed on malformed entries; servers send `confirms` only to renderers pinned on 0.6.0-alpha.18 or later.

## [0.6.0-alpha.17] - 2026-12-07

Create forms opened from a detail page (D95, XIT-196). Additive.

### Added

- **D95:** `formRef.keyless` (boolean) on the `modal` ref of a global command: the form loads with no `key`, so an owner-scoped create form (owner in its create-only `endpoint`) opens from the owner's detail page as well as from a toolbar. `check:schema` rejects `keyless: true` on row and bulk commands, column refs, `createForm` / `editForm` and form field refs (gated). Fixtures `common/defs/formRef/{valid/keyless,invalid/keyless-string}.json`, `command/valid/{global-modal-keyless,row-modal-keyless-false}.json`, `command/invalid/{row,bulk}-modal-keyless.json`, `column/invalid/modal-keyless.json`, `detail/valid/modal-create-keyless.json`, `table/invalid/create-form-keyless.json`, `form/invalid/child-{create,edit}-ref-keyless.json`.

### Behaviour to adopt

- **D95:** renderers load `keyless` refs without `key`; servers send `keyless` only to renderers pinned on 0.6.0-alpha.17 or later, serve those forms preferably from create-only endpoints, and authorize every keyless call as a create under the owner in the endpoint.

## [0.6.0-alpha.16] - 2026-12-07

The record of `/resolve` and options requests (D94, XIT-195). Additive.

### Added

- **D94** (answers open question 24): optional `key` on `form.schema.json#/$defs/resolveRequest` and on `options.schema.json#/$defs/request` (field options only, never filters), with D70's rules: the record through the actor's scope (`404` for an unknown, out-of-scope or malformed key, also on options), then the form's ability (`403`); `/resolve` takes `readonly` values from the record and never re-evaluates rules over values the actor cannot see; the record may narrow options, never widen them. Fixtures `form/defs/resolveRequest/{valid,invalid}/*key*.json`, `options/defs/request/valid/record-key.json`, `options/defs/request/invalid/{key-object,key-dot,key-dot-dot,key-empty-string,key-too-long,key-slash,key-backslash}.json`.

### Behaviour to adopt

- **D94:** renderers send `key` on resolve and field options calls of edit forms to peers on 0.6.0-alpha.16 or later and never repeat a refused call without it; servers with record-aware resolve rules or options load the record as D94 says.

## [0.6.0-alpha.15] - 2026-12-06

Reorder on page tables (D93, XIT-191). No JSON shape changes; renderer and server behaviour changes.

### Changed

- Descriptions of `sortableRows` and `reorderRequest`; the access cases `reorder-policy` and `reorder-invalid` default-sort by their order column `position`; `check:cases` requires a case table with `reorder` to default-sort by its order column (gated).

### Behaviour to adopt

- **D93** (answers open question 31): page tables follow D92. Servers first: make the order column (ascending, distinct values) the default sort of every `sortableRows` page table, or drop `sortableRows` (the endpoint then answers 404 to every renderer). Then renderers enable page-table reordering only in the default order (from `meta`, no filters or search, not descending; `ui.table.reorder_default_order` otherwise), send every move as `{op: "order", keys}` naming only rows on screen (no more moves across a page boundary), reload `data` after every answer except 401/419, and keep the controls disabled after a 403 or 404 until the next full visit. Servers keep accepting `up`/`down`.

## [0.6.0-alpha.14] - 2026-12-06

Row reordering in lazy table widgets (D92, XIT-189). Additive.

### Added

- **D92:** `tableFeatures.reorder` (lazy widgets only; `false` on embedded widgets): the drag handle and move up/down of a `sortableRows` widget table, active only in the default order (read from `meta`), every move an `order` call naming only rows on screen, `POST {table.endpoint}/reorder` as plain JSON (D34, D52), re-request after every answer except 401/419; servers send it only when the default order is the order column. Open question 31 (the same rule for page tables). Dictionary key `ui.table.reorder_default_order`. Fixtures `dashboard/valid/lazy-table-reorder.json`, `dashboard/defs/tableWidgetResponse/valid/sortable-rows.json`, `detail/valid/blocks-table-reorder.json`, `dashboard/invalid/embedded-table-reorder.json`.

### Behaviour to adopt

- **D92:** renderers implement widget reordering (VUE-20); servers send `reorder` only to renderers pinned on 0.6.0-alpha.14 or later and keep every D52 check on the reorder endpoint.

## [0.6.0-alpha.13] - 2026-12-06

Two-factor sign-in conformance cases (D91, XIT-174). Additive to the wire; D91 item 6 clarifies D76 normatively (sliding per-actor count, checks refused by the lock do not count, `confirm` while enabled is 403 or 409).

### Added

- **D91:** case DSL for sign-in flows: `case.json` `session` (`actor`, `guest`) and subject `auth`; `actor.json` `password`, `resetToken`, `twoFactor` (`secret`, `recoveryCodes`, `lastStep`) and `twoFactorRequired`; request steps `at` (seconds after `clock`), `restart` (end the browser session) and `factor` (`totp`/`recovery`/`wrong`); `input.json` `auth` (login, challenge, reset (`endsAt`) and settings pages, `exempt`, `home`, `lifetimeSeconds` ≤ 900, `maxAttempts` ≤ 5, per-actor `throttle`). `check:cases` recomputes every TOTP code (RFC 6238) and replays the steps against D76; credentials and codes are automatic leak values. A 200 page step may name only `page.schema.json` plus `has` pointers (`case-protocol`); in `auth` cases a GET redirect may be 302 or 303 and an auth response compares only `redirect`; leak entries may list `steps`.
- Required access cases `access/two-factor-{challenge,expiry,attempt-cap,throttle,no-bypass,settings-actions,enrollment-guard}` (window and replay, recovery codes once, lifetime, attempt cap, per-actor throttle across challenges, no bypass through a password reset or a remember-me cookie, settings actions plain-JSON, re-authenticated and refused when not offered, the enrollment guard), with gates.

### Behaviour to adopt

- **D91:** case runners support guest sessions, a step clock, `restart`, leak `steps` and `has`, configure the flow limits from `input.json` `auth` and provision credentials through a backend test adapter; backend libraries expose that adapter and pass the seven cases. D76 item 9 amended: those rules are no longer review-only.

## [0.6.0-alpha.12] - 2026-12-06

Table column variants and interactions (D90, XIT-182). Additive.

### Added

- **D90:** `column.schema.json#/$defs/badgeVariant` (`soft`, `solid`, `outline`, `subtle`, `dot`) as `badge.variant` and `relation.variant`; `relation.display` (`chips`, `text`); renderer rules for stack children, single and many relations, counters, related-table links (`cell.href` with `filter[<name>]=<key>`, only when the page declares the filter and the actor may open it) and click to filter (`quick_filter` + `cell.filter`); dictionary key `ui.table.quick_filter`. Fixtures `table/valid/column-variants.json`, `table-data/valid/column-variants.json`, `column/invalid/{badge-variant-unknown,relation-display-unknown}.json`.

### Behaviour to adopt

- **D90:** servers send `variant` and `display` only to renderers pinned on 0.6.0-alpha.12 or later; counts, items and related-table links computed inside the actor's scope, links independent of row existence. Renderers draw the variants and stack children, link relations only through `localHref`, follow related-table links, and apply click to filter (scalar or `multiple` filters, replace, page 1).

## [0.6.0-alpha.11] - 2026-12-06

Profile area, user menu, safe one-click actions, time zone, brand version (D85–D89, XIT-181, XIT-183). Additive.

### Added

- **D85:** `xk.page.tabs` (`layout.schema.json#/$defs/pageTab`: `id`, `title`, `href` as `localHref`, `icon?`, `badge?`, `active?`; 2–12 tabs), each tab its own page; `check:schema` unique ids and at most one active (gated, with a rule-dropped gate); dictionary key `ui.a11y.page_tabs`.
- **D86:** `xk.userMenu` (`menu.schema.json#/$defs/userMenu`, `userMenuItem`): same-origin `get` links and dividers above the renderer's sign-out, at most 20, unique ids (gated).
- **D87:** `confirm: false`; an `action` command without a form is confirmed by default; dictionary keys `ui.confirm.run`, `ui.confirm.selected`.
- **D88:** `xk.datetime` (`datetimeSettings`: `timeZone` IANA, `hourCycle` `h23`/`h12`, `dateStyle`), used for every instant the renderer shows and for `datetime` inputs.
- **D89:** `layout.brand.version` (≤ 32 characters, no markup), shown muted next to the brand in the `app` layout; never sent to guests, end users or on `guest`/`auth` pages (`check:schema` rejects it there); open question 30 (row-specific confirmation text).
- Fixtures: `layout/defs/page/{valid,invalid}/tabs*.json`, `layout/valid/app-brand-version.json`, `layout/invalid/{brand-version-markup,brand-version-long,auth-with-brand-version,guest-with-brand-version}.json`, `command/valid/bulk-no-confirm.json`, `table/valid/row-actions-confirm-default.json`, `shared-props/valid/guest-with-tabs-ignored.json`, `menu/defs/userMenu/`, `shared-props/defs/datetimeSettings/`, `shared-props/valid/app-tabs-user-menu-datetime.json`, `shared-props/invalid/user-menu-duplicate-id.json`, `command/valid/row-action-no-confirm.json`, `command/invalid/confirm-true.json`.

### Behaviour to adopt

- **D87:** renderers confirm every one-click `action` (row, global, bulk without `fields`) unless `confirm: false`; servers add `confirm: false` to harmless actions (amends D43 item 4).
- **D88:** renderers show instants in `xk.datetime.timeZone` (amends the browser-zone rule of D55 and D78) and read `datetime` inputs as wall time in it.
- **D85–D89:** servers send the new keys only to renderers pinned on 0.6.0-alpha.11 or later.

## [0.6.0-alpha.10] - 2026-12-06

Renderer gaps (D79–D84, XIT-178). Additive.

### Added

- **D79:** command palette server search. `xk.palette` (`shared-props.schema.json#/$defs/paletteSettings`: `search`, `minLength` 1–10, default 2) turns it on; `GET /_xk/palette?q=` with `module` + `cursor` for the next page of one module (`paletteRequest`); answer `paletteResponse` `{modules: [{id, title, icon?, items (≤ 50 paletteResult), cursor?}]}` (≤ 20 modules, `no-store`); blank or short terms, unknown modules and unusable cursors answer `{modules: []}`. `check:schema` `paletteProblems` (unique module ids, result ids unique per module; gated). Renderer duties (debounce, one request in flight, stale answers dropped, nothing stored) and server duties (scope, no matching on masked or secret values, cursor re-scoped).
- **D81:** `POST {endpoint}/generate/{name}` for a field with `generator`: `form.schema.json#/$defs/generateRequest` `{values, key?}` (secrets left out) and `generateResponse` `{value}`; authorized like the save and only for fields the save would write (404 otherwise); the omitted inputs listed (passwords and twins, masked, `sensitive`, hidden, locked); carries `X-Xitekit-Parent` in a child form (D73 item 5 and 7 amended); a generated password is a named exception in `docs/security.md` §4; dictionary key `ui.form.generate`.
- **D82:** realtime events: `xk.run.progress` on `private-xk.run.{runId}` with a `runProgress` payload; `xk.notifications.changed` on `settings.channel` with payload `notifications.schema.json#/$defs/changedEvent` (always `{}`), which makes the renderer refetch page 1. Polling stays the authority.
- **D83:** dictionary keys `ui.chart.label`, `ui.chart.value`, `ui.chart.min`, `ui.chart.max`, `ui.chart.x`, `ui.chart.y` for the chart table view.
- **D84:** `rulesClient` and field `rules` vocabulary (`required`, `min`, `max`, `between`, `email`, `url`, `integer`, `numeric`) with per-input meaning, grammar and a definition of an empty value; unknown rules ignored; only `required` may block a submit; dictionary keys `form.validation.{min_length,max_length,min_value,max_value,min_items,max_items,email,url,integer,numeric}`.
- Fixtures: `shared-props/defs/{paletteSettings,paletteRequest,paletteResponse}/`, `shared-props/valid/app-palette.json`, `form/defs/{generateRequest,generateResponse}/`, `form/valid/generator-rules-client.json`, `table/valid/fill-on-create-modal.json`, `notifications/defs/changedEvent/`. Open question 29.

### Deprecated

- **D80:** `table.createForm` and `table.editForm`: renderers show nothing for them; create and edit are `modal` commands (D59). Still valid; removal waits for the next breaking batch (open question 29).

### Changed

- **D80:** `filter.fillOnCreate` now has a defined effect: an applied filter value fills `fill[<name>]` of every `global` `modal` command of the same table (D58 encoding; ranges and `null` not sent; replaces a `formRef.fill` entry of the same name).

### Behaviour to adopt

- **D79–D84:** servers send `xk.palette`, palette answers, generator calls and channel events only to renderers pinned on 0.6.0-alpha.10 or later. Renderers (xitekit-vue): palette search, `fillOnCreate`, no `createForm`/`editForm` buttons, the generate button, realtime subscriptions when the host gives a client, chart keys, the rule vocabulary. Backend libraries (xitekit-rs): palette endpoint and builder, deprecate `createForm`/`editForm`, generate endpoint with a generator registry, the two broadcast events and channel authorization, vocabulary-only `rulesClient`.

## [0.6.0-alpha.9] - 2026-12-06

Chart widget (D78). Additive.

### Added

- **D78:** dashboard widget and detail block `chart` (required `title`) with ten kinds (`line`, `area`, `bar`, `bar_horizontal`, `radar`, `pie`, `donut`, `funnel`, `scatter`, `gauge`), `stacked`, `xType` (`category`, `date`, `datetime`), `xUnit`, `xLabel`/`yLabel`, `height`, `legend`, `valueFormat` (`number`, `percent`, `money` + `currency`, `decimals`); value-only data (series group: `labels`, `series[].values` or `points`; or gauge group: `value`/`min`/`max`; safe integers or canonical decimals compared exactly; limits 1000 labels, 20 series, 1000 points; unique keys and labels; ascending valid date labels); rendering rules (zero baseline, stacking with nulls and negatives, empty state, legend, accessible table view); lazy `url` answered by `chartWidgetResponse` (renderer checks the kind); live `refreshMs` (15 s to 1 h, visible page only, shared in-flight cap, data dropped on 401/403/404/419, stale on failure with backoff capped at 1 h, `Retry-After`). `check:schema` `chartProblems` (gated). Dictionary keys `ui.chart.empty`, `ui.chart.show_table`, `ui.chart.show_chart`, `ui.chart.stale`. Servers never extend an idle-session window on a refreshed chart URL; renderers that refresh cap requests in flight (at most 4). Open question 5 answered for charts; open question 6 now only lists and progress.

### Behaviour to adopt

- **D78:** servers send charts only to renderers pinned on 0.6.0-alpha.9 or later; renderers draw the ten kinds themselves with a table view and the refresh rules; backend libraries ship a data builder.

## [0.6.0-alpha.8] - 2026-12-06

Detail blocks (D77). Additive.

### Added

- **D77:** optional `blocks` on a detail page, an alternative to `sections` + `widgets` (never together): typed blocks `fields`, `stat`, `table`, `media`, `activity`, `component`, each with `id` and `span?` (`title?` and `description?` on the detail blocks; `stat` keeps `label`, `table` `title`), on the grid in order (stat default `ceil(cols / 4)`, others full row; one per row on phones); `chart` reserved for XIT-165. Optional header `status` (badge) and `meta` (1 to 6 items without `span`) in both layouts. Activity text and component props never carry hidden or masked values or secrets; a renderer without a component leaves the whole block out. `check:schema`: unique block ids (stat and table included), unique item names across meta, sections and fields blocks, unique media ids within a media block, spans within `grid.cols` and block `columns`. Page fixtures `page/{valid/detail-blocks,invalid/detail-blocks-duplicate-item-name}.json`. Dictionary key `ui.detail.activity_all`. Fixtures in `detail/valid/` and `detail/invalid/`. Open question 28 (activity paging).

### Behaviour to adopt

- **D77:** servers send `blocks`, `status` and `meta` only to renderers pinned on 0.6.0-alpha.8 or later; renderers render the blocks, header and span defaults and offer a block component registry.

## [0.6.0-alpha.7] - 2026-12-06

Two-factor authentication (D76). Additive, plus one check tightening (below).

### Added

- **D76:** TOTP two-factor with recovery codes. The `auth.twofactor` challenge is defined: only after a correct password, a pending challenge in the guest session (new session id, at most 15 minutes, at most 5 failed codes, per-actor throttle as a MUST: at most 10 failed codes per 15 minutes, one counter shared by challenge, confirm and code re-authentication; server-side state; credentials version re-checked at success), fields `code`, `recovery_code` (toggle) and optional `remember_device`, one `422` for every wrong code, sign-in with a new session and `clearHistory` on success, no path that skips the second factor. New preset `profile.twofactor` with the required form key `twoFactor` (`form.schema.json#/$defs/twoFactorState`: `status`, `actions`, `recoveryCodesLeft?`) and plain-JSON actions `POST {endpoint}/enable|confirm|recovery-codes|disable`, answered by `auth.schema.json#/$defs/twoFactorResponse` (`setup {secret, otpauthUri}`, `recoveryCodes`, or `status: "disabled"`), `no-store`, shown once, QR drawn locally; plain-JSON only (`400` with `X-Inertia`, a D22 exception); the server enforces `actions` (`403`); an expired setup on confirm is `409`; endpoint under `/_xk/profile/` and a current-password or `code` re-authentication field required. Recovery codes hashed and single-use; TOTP SHA1/6/30 s by default, one step either side, no replay; remember-device as an app opt-in `HttpOnly` token. Storage and policy (who must use two-factor) belong to the application; the confinement guard to the core. `check:schema` (gated) checks setup consistency (whole unpadded base32 secret; URI parameters percent-decoded, only `secret`, `issuer`, `algorithm`, `digits`, `period`, each once, `secret` equal to `setup.secret`, allowed `algorithm`/`digits`/`period`) and recovery codes (8 to 16, at least 10 letters or digits with both kinds, not one repeated character, unique after normalization); a disabled `profile.twofactor` form needs a current-password input. Dictionary keys `auth.field.recovery_code`, `auth.field.remember_device`, `auth.twofactor.use_recovery`, `auth.twofactor.use_code`, `auth.profile.twofactor` and 13 `auth.profile.twofactor.*` keys. Fixtures under `auth/valid/`, `auth/invalid/` and `auth/defs/twoFactorResponse/`. Open question 27 (other second factors).

### Changed

- **D76 (tightening):** `check:schema` rejects a `code`, `recovery_code` or `one-time-code` input echoed in `values` of an `auth.twofactor` or `profile.twofactor` form, as D20 does for passwords. No conforming server sent one.

### Behaviour to adopt

- **D76:** backend libraries ship the TOTP, recovery-code, remember-device, challenge and setup primitives, the throttles and the enrollment guard, and send `profile.twofactor` only to renderers pinned on 0.6.0-alpha.7 or later; renderers implement the challenge toggle, the settings flow, the one-time codes dialog and the reload; applications store and decide.

## [0.6.0-alpha.6] - 2026-12-06

Live menu badges (D75). Additive.

### Added

- **D75:** optional `menuBadges` on the `GET /_xk/notifications` answer: `{menu entry id: badge | null}`, at most 200 keys, counted in the actor's scope, never naming an entry the actor's menu lacks; carried only by the poll the renderer runs to show notifications (a channel event refetches page 1; no new timer); absent id keeps the built badge, `null` removes it; stale answers dropped across visits and actor changes. Fixtures `notifications/valid/page-menu-badges{,-empty}.json`, `notifications/invalid/menu-badge-{empty-text,bad-id,number,css-color,extra-key}.json`, `menu-badges-201-keys.json`.

### Behaviour to adopt

- **D75:** servers MAY send `menuBadges` when the renderer is pinned (`spec.lock`) on 0.6.0-alpha.6 or later; renderers apply it to the shown menu until the next page visit and ignore unknown ids.

## [0.6.0-alpha.5] - 2026-12-06

Security model (D74). Additive.

### Added

- **D74:** `docs/security.md`, the normative security chapter (principles, session, per-endpoint authorization, what the wire never carries, a secret shown once, response headers, browser history, renderer duties, conformance status). Optional `saveResponse.secret` `{label, value}` for a secret created by a JSON save and shown once (new key `ui.secret.notice`). `widgetQuery` op `serialize` with vectors for `&`, `=`, `#`, `%`, `+`, spaces and non-ASCII. Fixtures `form/defs/saveResponse/{valid/created-secret,invalid/secret-without-value,invalid/secret-with-space}.json`, `page/valid/encrypted-history.json`. Open questions 25 (machine check of secret query sources, breaking) and 26 (multi-line secrets). Backlog SEC-1 to SEC-3 for the checks that are still review items.

### Behaviour to adopt

- **D74:** servers: `401` only without a valid session; `no-store`, `Referrer-Policy`, `nosniff`, a CSP baseline without inline script, no CORS for foreign origins; `encryptHistory` / `clearHistory` required on authenticated pages and actor changes; sandboxed user files, raster images only inline; media through checked URLs (signed URLs as a named exception); authorized run and notification channels; no existence oracles (uniqueness in scope, account enumeration); no secret, password, masked or `sensitive` value as a filter, search, sort, `fillFrom` or `dependsOn` source; created secrets only as `saveResponse.secret` to renderers pinned on 0.6.0-alpha.5 or later. Renderers: show `secret` once, memory only; serialize page queries with the WHATWG urlencoded serializer; D72's first-request 422 rule.

## [0.6.0-alpha.4] - 2026-12-06

Child forms and the unsaved-changes guard (D73). Additive.

### Added

- **D73:** child forms from `async_select` `create` / `edit`, stacked over the parent (page or modal), at most 3 child levels (server derives depth from the handle and omits refs at depth 3). `formRef.fillFrom` (child field → parent field; parent's current values sent as `fill`, only key-like sources: `select`, `async_select`, `radio`, `checkbox`, `boolean`, `datetime`, `time`, number `text`, never masked, `sensitive` or `visible: false` — `check:schema` `childRefProblems`; `fillFrom` / `parent` only on `async_select` `create` / `edit` refs — `childRefPlacementProblems`; both gated). `formRef.parent` (`common.schema.json#/$defs/parentHandle`): a D66-style handle bound to actor, login session, parent form, field, ref, child form, parent record or parent load and depth, never rotated, alive as long as the login session and the parent record, parent ability and scope re-checked on every call, sent only in the `X-Xitekit-Parent` header on the child's calls (never logged, answers `no-store`); uniform refusal (404 on load/options/resolve/validate/upload, 422 on save), no retry without the header. A child save answers `saveResponse.model`; its `key` goes into the parent field, then dependent fields resolve; the parent's save re-validates. `form.page.confirmDirtyLeave` (default `true`, `profile.*` included; ignored on `auth.*`) guards in-app visits and unload; "dirty" defined; exemptions listed. Dictionary keys `ui.action.leave`, `ui.action.stay`. Fixtures under `common/defs/formRef/`, `common/defs/parentHandle/`, `form/`.

### Behaviour to adopt

- **D73:** servers issue and resolve `parent` handles, answer `model` on child saves, omit refs at depth 3, and send `fillFrom` / `parent` / `confirmDirtyLeave` only to renderers pinned on 0.6.0-alpha.4 or later; renderers stack child forms, send the handle as a header, take the answer back, cap the depth and implement the guard.
- **D73:** every existing page form (not `auth.*`) becomes guarded against leaving with unsaved changes once its renderer adopts D73 (`confirmDirtyLeave` defaults to `true`), with no payload change.

## [0.6.0-alpha.3] - 2026-12-06

Several interactive tables on one page (D72). Additive on the wire; amends D14.

### Added

- **D72:** `tableFeatures.history` (lazy table widgets only; invalid on an embedded widget): the widget keeps its state in the page URL under the flat prefix `{id}[` (`orders[filter][status]`, `orders[page]`, `orders[search][sku]`), only for enabled features; selection, tokens and locked values never go there. The renderer sends the namespaced keys as bare parameters on the lazy request, rewrites them from `meta` (plus kept blank forms, defaults left out, fixed order) when a current answer arrives, and replaces the history entry and the Inertia page `url` without a request, within the 2048 characters of a `localHref`; the page handler ignores them and echoes the query unchanged; history widget ids are never a bare table key; the widget endpoint checks them as always (a 422 is shown in the widget, the filter dropped or blanked, one retry). New case kind `widgetQuery` with vectors in `fixtures/widget-query/namespace/` (`check:vectors`, gated). Fixtures `dashboard/valid/two-tables-history.json`, `dashboard/invalid/embedded-table-history.json`.

### Behaviour to adopt

- **D72:** renderers implement `history` (read, write, restore, the 422 retry) and pass the `widgetQuery` vectors; servers send `history: true` where a widget's state should survive a reload, only to renderers on 0.6.0-alpha.3 or later, and ignore namespaced parameters on page URLs.

## [0.6.0-alpha.2] - 2026-12-05

Live validation of a stored record (D70) and translatable values of every field type (D71). Additive.

### Added

- **D70:** optional `key` in `form.schema.json#/$defs/validateRequest`: the form's `model.key` on an edit form, absent on a create form. The server checks in D70's order (400, 401/419, 429, scope 404, ability 403), validates only what that record's save would write (no oracle for masked or read-only values), and keeps the old meaning without `key`. `validateRequest` stays closed: send `key` only to peers on 0.6.0-alpha.2 or later. Open question 24 records the same gap for `/resolve` and options. Fixtures under `form/defs/validateRequest/`.
- **D71:** a translatable value is `{locale: value}` with a value of the field type itself per locale, for `text`, `textarea`, `rich_text`, `markdown`, `tags`, `text_list`, `select`, `radio`, `checkbox` and `key_value` (other types SHOULD NOT be translatable); the server sends every listed locale, ignores unlisted ones on save, refuses a non-object value (422); D60 rules per locale; errors `<name>.<locale>` (`.<index>` for list items); renderers that do not edit a type per locale MUST NOT send a non-object value. Fixtures in `field/`, `form/` and `validation-error/`.

### Behaviour to adopt

- **D70:** renderers send `key` with live validation on edit forms; servers that validate live resolve it through the actor's scope.
- **D71:** renderers MAY edit the listed types per locale and MUST keep D71 item 5's floor; servers store and validate per locale.

## [0.6.0-alpha.1] - 2026-12-05

File uploads (D69). Additive.

### Added

- **D69:** `schema/upload.schema.json`: the `201` answer of `POST {endpoint}/upload/{name}` (`{token, name?, mime?, size?}`, one multipart part `file` per request, `name` a base name, `mime` detected), the opaque single-use `token` (22 to 256 characters of `[A-Za-z0-9._~-]`, a D66 handle bound to actor, login session, form and field, consumed atomically by the successful save), and the field value: items `{id}` (kept `existing` media) or `{token}` (new upload); a single `file` is `null` or one item, a `multiple` file and a `media_gallery` a list (at most 1000, `maxFiles`) in the user's order (stored as the order when `sortable`). An absent field leaves media untouched; uniform refusal of unresolvable tokens; save errors under `<name>.<index>` or `<name>`; after a save that does not redirect the client reloads the form. Optional `maxFiles` on `file`. Fixtures under `fixtures/upload/` and `field/`.

### Behaviour to adopt

- **D69:** servers answer uploads with `UploadResponse` and accept file values in the D69 shape; renderers implement `file` and `media_gallery` on it (xitekit-vue next, xitekit-rs helpers to follow).

## [0.6.0-alpha.0] - 2026-12-05

The batch of deferred breaking rules (D68, owner decision), answering open questions 10 (the rest), 13, 15, 18, 22 and 23.

### Breaking

- **D68 (1) numbers:** every JSON number in the wire schemas is a safe integer (`common.schema.json#/$defs/safeInteger`); fractions travel as canonical decimal strings, money as `money.schema.json`. Applies to `scalar`, option `value`, `attrs` and `formRef.fill` values, cell `v`, filter values and range bounds (so `meta.filters` and filter `default`), reveal `value`, diff values, and text field `min`/`max` (safe integer or decimal) and `step` (integer at least 1 or positive decimal).
- **D68 (2) links:** breadcrumbs, form/detail/layout `back`, the layout brand `href` and the stat card `href` are `localHref` (no external URL, `mailto:`, `tel:`, `?query`- or `#fragment`-only link, `#` placeholder, dot or encoded-separator segment); a menu item `href` is `localHref` unless the item has `external: true`, and an external item's `method` is `get`.
- **D68 (3) unique names**, machine-checked by `check:schema`: form input names (D28, also resolve patches and case-DSL forms), table filter names (D41), command keys within `buttons.global`, `buttons.row`, `actions`, detail `buttons` and per DSL `scope` (D39).
- **D68 (4) filter defaults**, machine-checked by `check:schema` against type, `options` and `state` (D36): numbers safe integer or decimal string, dates `YYYY-MM-DD`, text not blank, no control characters, at most 255 characters; a present `options` array is authoritative.
- **D68 (5)** `reorderRequest.keys` has `maxItems: 500`.
- **D68 (6)** `page.schema.json#/$defs/partialProps` requires `errors`. `page/valid/partial-data.json` moved to `page/invalid/partial-data-without-errors.json`.

### Added

- Valid and invalid fixtures for each rule (listed under D68 in `docs/decisions.md`); `check:schema` semantic checks `inputNameProblems`, `tableProblems`, `filterDefaultProblems`, `caseInputProblems` and detail button keys; eight new gates.

### Changed

- Forward notes on D19, D21, D28, D33, D36, D38, D39, D41, D46, D52 and D53; schema descriptions that said "not machine-checked" or named these open questions; `docs/fixtures.md`, `docs/dashboard.md`, `docs/detail.md`, `docs/02-schema-contract.md` §8.25, `docs/backlog.md`; the generated `types/index.d.ts`.

## [0.5.0-alpha.10] - 2026-12-05

Optimistic lock version (D67, answers open question 2). Additive.

### Added

- **D67:** `form.schema.json#/$defs/lockVersion` and an optional `version` on `model`, `saveRequest`, `saveResponse.model` and `conflictResponse`: an opaque concurrency token (1 to 128 characters of `[A-Za-z0-9._~-]`). When the loaded model has it, it is the lock instead of `updatedAt`; an update without it is not applied unlocked (409). The client returns it unchanged and reloads after a 409. Content-derived tokens MUST be a keyed MAC when any input is hidden or masked. The objects stay closed: send it only to clients on 0.5.0-alpha.10 or later.
- Fixtures `form/valid/{model-version,model-version-only}.json`, `form/invalid/model-version-{empty,bad-char,too-long}.json`, `form/defs/saveRequest/{valid/with-version,invalid/version-number}.json`, `form/defs/conflictResponse/{valid/with-version,invalid/version-empty}.json`, `form/defs/saveResponse/valid/updated-with-version.json`.

### Changed

- The `model.updatedAt` and `conflictResponse` descriptions, the detail `model` description (and the generated `types/index.d.ts`), Q22, D54, D59 and D66 notes, `docs/detail.md`, `docs/02-schema-contract.md` §5 and §8.24; open question 2 is resolved (also in `docs/backlog.md`).

### Known gaps

- No access case for `version`: the case DSL resource declares only an `updatedAt` column.

## [0.5.0-alpha.9] - 2026-12-05

Locked state tokens (D66, answers Q16). No JSON shape changes and no fixture changes its verdict.

### Behaviour to adopt

- **D66:** only the backend that owns a table or form issues a `lockedState` token: a handle (at least 128 CSPRNG bits or a server-MACed reference, nothing readable in clear), never the state, bound to actor, login session, target, use and, for locked form values, the record. Every change of the authenticated actor revokes the login session's tokens; rotation keeps the old token for a grace period; `expiresAt` is a hint. A client returns the latest token unchanged, never persists it outside the Inertia page object and never retries a refused request without it. The token is not a credential: session, CSRF, ability and scope come first, the token is resolved before value validation, the `updatedAt` comparison and side effects. Without a token the stored state is used as before; a token the server cannot resolve gets one indistinguishable refusal: a run `422` under the command key, a form submit like a failed save (303 of D20 or 422), never a 409.

### Changed

- The `lockedState` description in `common.schema.json`, the `runRequest`, `selection` and `saveRequest` descriptions (and the generated `types/index.d.ts`), `docs/02-schema-contract.md` §5 and §8.3, the Q list intro of `docs/decisions.md`; Q16 is resolved (also in `docs/backlog.md`).

### Known gaps

- No access case covers an unresolvable, cross-actor, cross-table or cross-record token, or a refused form submit (not 409), yet: the case DSL cannot issue or capture a token between steps.

## [0.5.0-alpha.8] - 2026-12-05

Layout default (D65, answers open question 9). No JSON shape changes and no fixture changes its verdict.

### Behaviour to adopt

- **D65:** a xitekit page without `shared.xk.layout` (decided on the last full visit; partial reloads do not change it) renders in `guest`, an `auth.*` preset form in `auth` (D18). A layout without a known `kind` counts as absent. A renderer MUST NOT infer `app` from `user`, `menu` or the page kind. A server MUST send `kind: "app"` where the app shell is needed and SHOULD send `layout` on every page.

### Added

- Fixture `shared-props/valid/user-without-layout.json`.

### Changed

- The `layout`, `page` and `shared-props` schema descriptions (and the generated `types/index.d.ts`), D15 and D18 in `docs/decisions.md`, `docs/dashboard.md` (layout table, rule 4), `docs/02-schema-contract.md` §8.5; open question 9 is resolved (also in `docs/backlog.md`).

## [0.5.0-alpha.7] - 2026-12-05

Delta comparison period (D64, answers open question 8). Additive.

### Added

- **D64:** optional `label` on `dashboard.schema.json#/$defs/delta` (embedded stats and lazy stat answers): the comparison period as server-localized plain text on one line, 1 to 60 code points, no figures. A renderer MUST show it escaped as visible text after the change, read once (direction, change, `label`). The object stays closed: send `label` only to renderers on 0.5.0-alpha.7 or later.
- Fixtures `dashboard/defs/stat/valid/{delta-label,delta-label-max}.json`, `dashboard/defs/stat/invalid/delta-label-{empty,blank,too-long,newline}.json`, `dashboard/defs/statWidgetResponse/{valid,invalid}/delta-label*.json`.

### Changed

- The `delta` description in `dashboard.schema.json`, `docs/dashboard.md` (Delta, the `delta` row, the example), D14 and D55 forward notes, `docs/02-schema-contract.md` §8.23, `tests/types/smoke.ts`, the generated `types/index.d.ts`; open question 8 is resolved (also in `docs/backlog.md`).

## [0.5.0-alpha.6] - 2026-12-05

Attributes on select fields (D63, answers open question 19). No JSON shape changes and no fixture changes its verdict.

### Behaviour to adopt

- **D63:** on `select` and `async_select` a renderer MAY bind from `attrs`, on the focused element only, plain `aria-*` names (not the combobox state, the accessible name or id references), `data-*` names other than the reserved `data-xk-*`, and `title`; it MUST NOT bind anything else, nor anything on a field with `masked: true`. A server MUST NOT put a masked value in `attrs`.

### Changed

- The `select` and `async_select` descriptions in `field.schema.json` (and the generated `types/index.d.ts`), D45 item 3, `docs/02-schema-contract.md` §8.22; open question 19 is resolved (also in `docs/backlog.md`).

### Added

- Fixtures `field/valid/select-attrs.json`, `field/valid/select-attrs-ignored.json` and `field/valid/async-select-attrs.json`.

## [0.5.0-alpha.5] - 2026-12-05

Default widget width (D62, answers open question 12). No JSON shape changes and no fixture changes its verdict.

### Behaviour to adopt

- **D62:** a widget without `span` covers `ceil(cols / 4)` columns when it is a `stat` and the full row (`cols`) when it is a `table`, on dashboards and in detail page `widgets`.

### Changed

- The `span` descriptions in `dashboard.schema.json`, `detail.schema.json`, `docs/dashboard.md` and `docs/detail.md`; open question 12 is resolved (also in `docs/backlog.md`).

### Added

- Fixture `dashboard/valid/default-span.json`.

## [0.5.0-alpha.4] - 2026-12-05

`nullable` on every filter type (D61, answers open question 17). No JSON shape changes and no fixture changes its verdict.

### Behaviour to adopt

- **D61:** `nullable` adds no wire value and no option on any filter type; under `exact`, `prefix`, `in` and `range` NULL never matches an applied value (select values, text terms, number and date values, either range bound); under `custom` the server scope decides. A "not set" choice is a declared value with `strategy: "custom"` (an option of a `select` or `async_select`; a separate filter for text, number, date and ranges).

### Added

- Fixtures `filter/valid/{select-nullable-not-set,multi-select-nullable,date-range-nullable}.json`.

### Changed

- The `nullable` description in `filter.schema.json`; open question 17 is resolved.

## [0.5.0-alpha.3] - 2026-12-05

Values of `tags` and `text_list` fields (D60, answers Q18). Additive: no payload that validated before is rejected, no fixture changes its verdict.

### Behaviour to adopt

- **D60:** `tags` and `text_list` values are string arrays (`[]` when empty, `null` read as `[]`); the server trims items, drops empty ones (and, for `tags`, exact duplicates), enforces `maxItems` after cleaning (422 under `<name>`) and, for `tags` with `allowCreate: false`, membership in `suggestions` (422 under `<name>.<index>`, the index as sent). Items are at most 255 code points after the trim, at most 1000 per value; servers send `[]`, never `null`.

### Added

- `field.schema.json#/$defs/stringListValue` (`StringListValue`) and its fixtures; `field/valid/tags-closed.json`, `field/invalid/text-list-unknown-key.json`.

### Changed

- `tags` and `text_list` are no longer provisional; their descriptions state D60. Q18 is resolved.

## [0.5.0-alpha.2] - 2026-12-05

Modal commands (D59): where a `kind: "modal"` command loads its form, the load query and answer, the save answers and how the page refreshes after a save. Additive: no payload that validated before is rejected and no fixture changes its verdict.

### Behaviour to adopt

- **D59:** a renderer loads a modal form from `formRef.endpoint`, or from `/_xk/form/{form}` without it, with `key` (row key, or a detail page's `model.key`) and `fill[<name>]` (D58 encoding) as plain JSON; saves with the JSON form protocol (never a 303); after a save closes the modal, toasts `message`, follows `redirect` or refreshes the origin (page table: partial reload `only: ["data"]`; lazy widget: its `url`; embedded widget, dashboard, detail page: full reload). A backend that serves forms elsewhere than `/_xk/form/{id}` sends `formRef.endpoint`, and answers the load with a bare form, 404 for a key outside the scope.

### Added

- `common.schema.json#/$defs/formRef` `endpoint` (optional). Type: `FormRef.endpoint`.
- `form.schema.json#/$defs/loadRequest` (`FormLoadRequest`): `{key?, fill?}`.
- Fixtures: `common/defs/formRef/{valid,invalid}/`, `form/defs/loadRequest/{valid,invalid}/`, `command/valid/row-modal.json`.

### Changed

- `formRef` describes `mode: "page"` as shown like `modal` (a form page is a `link`), and `fill` as filtered by the server's allowlist.

## [0.5.0-alpha.1] - 2026-12-05

The query-string form of dependency values in an options request (D58), a gap found while the Vue renderer implemented dependent fields. No JSON shape changes and no fixture changes its verdict.

### Behaviour to adopt

- **D58:** an `async_select` with `dependsOn` sends the current values of those fields with every options request as `values[<name>]=…` (lists as `values[<name>][]=…`, booleans `1`/`0`, `null` and empty as an empty value, objects not sent). A backend reads only the field's dependencies, treats a missing one as empty, scopes each value, and answers an invalid one with empty `items`, never 422.

### Added

- Fixture `options/defs/request/valid/dependency-values.json`.

### Changed

- Descriptions of `OptionsRequest.values` and field `dependsOn` state the rule.

## [0.5.0-alpha.0] - 2026-12-05

Integer keys within the safe integer range (SPEC-2, the key part of open question 10), written down as D57 in `docs/decisions.md`.

### Breaking

- **D57:** `common.schema.json#/$defs/key` accepts an integer only within |n| <= 2^53−1 (`#/$defs/safeInteger`). It is the key of rows, models, detail records, `rowKey`, reveal, selection and reorder requests and relation cell ids. A backend whose ids can exceed the range sends them as string keys of their decimal digits (`"9007199254740993"`), for every key of that resource, and a client sends a key back with the JSON type it received. A payload with an integer key outside the range, which validated before, is now invalid. No existing fixture changes its verdict.

### Added

- Fixtures: `common/defs/key/valid/{integer-max-safe,integer-min-safe,string-large-id}.json`, `common/defs/key/invalid/integer-{above,below}-safe.json`, `{form,detail}/invalid/model-key-above-safe.json`, `table-data/invalid/row-key-above-safe.json`, `reveal/defs/request/invalid/key-above-safe.json`, `command/defs/buttonRequest/invalid/row-key-above-safe.json`, and string-key positives for forms, table rows and reveal.

### Changed

- Open question 10 no longer lists keys; the other number-typed keys stay open.

## [0.4.0-alpha.0] - 2026-12-05

A detail page for one record, stat values beyond number and money, and lazy stats (SPEC-1), written down as decisions D54–D56 in `docs/decisions.md`. They implement the proposal of D49 (`docs/proposals/0001-detail-page-and-stat-values.md`) and answer its open choices. Every change is additive: no payload that validated against 0.3.0-alpha.2 is rejected, every existing fixture keeps its verdict and expected output, and no behaviour of an existing call changes. A new page kind is new schema surface, so this is a new minor pre-release, not Breaking (`docs/versioning.md`). Consumers re-pin to use the new kinds; a renderer that does not know them yet keeps working for every page it already renders.

### Added

- **D54, detail page:** `schema/detail.schema.json` and `docs/detail.md`. `kind: "detail"` with `endpoint`, `model: {key, updatedAt?}`, `back`, `breadcrumbs`, `sections` of labelled values in the table cell shape (hidden values absent, masked values as masked cells, reveal with `{key: model.key, column: name}`), `buttons` of `scope: "global"` commands posted to the record's `endpoint` with `globalButtonRequest` and answered as D40 with the detail page in place of the table page, and dashboard `widgets` for relations. `page.schema.json#/$defs/payload` accepts it (props `schema`, `xk`, `errors`, no `data`). `check:schema` checks unique section ids and item names, item spans within section columns, and the dashboard widget rules (`scripts/lib.mjs` `detailProblems`). Types: `Detail`, `DetailModel`, `DetailSection`, `DetailItem`.
- **D55, stat value types:** `stat.valueType` `text | date | datetime | badge | link` (`dashboard.schema.json#/$defs/statValueType`, `statText`, `statLink`, `anyStatValue`, `statValueRules`). Without `valueType` a stat is unchanged. With it: no `delta`, `value` may be `null` (shown as `ui.dashboard.no_value`), and a `link` stat has no card `href`. New dictionary key `ui.dashboard.no_value` in all four locales.
- **D56, lazy stats:** `stat.url` (a `widgetUrl`) instead of `value`, loaded with the lazy widget transport and answered with `dashboard.schema.json#/$defs/statWidgetResponse` (`{valueType?, value, delta?}`). Loading, 400/403/404/429/401/419 and error states, a no-hammering rule (one load per page visit, retries only on a user action) and caching are in `docs/dashboard.md`. `check:schema` checks the money scale of a lazy answer and of `dashboard/defs/stat` fixtures (`statMoneyProblems`).
- Fixtures: `detail/{valid,invalid}/`, `dashboard/valid/{stat-values,lazy-stat}.json`, `dashboard/defs/stat/{valid,invalid}/` (new variants), `dashboard/defs/statWidgetResponse/{valid,invalid}/`, `dashboard/invalid/stat-{value-and-url,link-absolute,text-money-scale}.json`, `page/valid/detail{,-command-error}.json`, `page/invalid/detail-{with-data,duplicate-item-name}.json`. The detail page, the stat values page, the lazy stat page and a lazy stat answer are pinned in `REQUIRED_FIXTURES`.
- Gates: dropping each detail rule, the page-level detail rule, and the money rule for lazy stat answers and stat defs fails `check:schema`; a text stat without its `valueType` fails; deleting the pinned detail fixture fails.

### Changed

- Open questions 20 and 21 are resolved (D54, D55); open questions 5 and 6 now point to D56 and D55. D49 is marked implemented, and so is the proposal document. `docs/dashboard.md`, `docs/02-schema-contract.md` (§8.18), `docs/fixtures.md` and the README describe the new kinds.

### Known gaps

- The case DSL cannot declare a detail page or a lazy stat yet, so no access case runs them (scope, 404 outside the scope, masked values and reveal on a detail page; the statuses of a lazy stat URL). The unit fixtures and the documents carry the rules.

## [0.3.0-alpha.2] - 2026-12-05

Answers to the owner's questions U1–U5, the open questions of the xitekit-rs R2c and xitekit-vue R1.4a rounds, open questions 14 and 16, the questions INT-a–INT-f raised during the release, and the questions of the xitekit-vue R3.0 and xitekit-rs R3.0 rounds that repinned the renderer and the backend onto 0.3.0-alpha.1 (VR1–VR10, RR1–RR13), written down as decisions D35–D53 in `docs/decisions.md` (with a question map). Every change to the schemas is additive or a widening: no payload that validated against 0.3.0-alpha.1 is rejected, every fixture of 0.3.0-alpha.1 keeps its verdict and its expected output, and no existing fixture was edited. Rules that JSON Schema cannot express without rejecting payloads that validated before (D36 default validity, D39 unique command keys, D41 unique filter names, D52 reorder keys unique by `String(key)` and at most 500) are documented, not machine-checked (open questions 15, 18 and 22).

### Behaviour to adopt

No JSON shape changes, but implementations that did the following change behaviour (not Breaking: no previously valid JSON becomes invalid and no existing fixture changes its expectation; the category is defined for pre-releases in `docs/versioning.md`). The list is complete for this release (D46 confirms what the schemas already say and D49 is a proposal, so neither is listed):

- **D35, boolean filters:** a backend that matched NULL rows for `filter[x]=0` on a `nullable` boolean filter now matches false only (a "not set" choice needs `options`); a renderer SHOULD offer the three states (a two-state switch only when the filter is not `nullable` and has a `default`).
- **D36, filter defaults:** a backend that ignored a filter `default` (xitekit-rs R2c serializes and checks it but does not apply it) now applies it when the request has no `filter[x]` parameter of any shape and reports it in `meta.filters`; a blank `filter[x]=` clears it. A renderer sends the blank form that matches the filter's `state` when the user clears a filter that has a `default` (on a page table, or a widget table with `features.filters` on), and keeps sending it on later requests while the filter is absent from `meta.filters`.
- **D37, blank filter values:** a backend that answered a blank value, or a blank parameter of a shape the filter does not take, with a 422 or listed it in `meta.ignored`, now treats it as no value. The blank test runs on the value as sent, before the trim and the control-character test (a tab-only text value is blank). Text values are trimmed of Unicode White_Space: a backend whose trim removed only ASCII whitespace now also removes U+00A0, U+3000 and the rest of the N3 set.
- **D38, typed `meta.filters`:** a backend that reported the raw query strings (`"1"` for a boolean, `"3"` for an integer option) now reports the typed state; `async_select` values stay the strings as sent.
- **D39, global actions and command keys:** a backend routes `POST {endpoint}/buttons/{key}` without `rowKey` to a global `action` command, and a renderer posts it there (before, such a command had no target), optionally with `return` (D40). Command keys are unique within each scope, not across the table; the body (`rowKey` present or not) and the path (`actions/{key}` for bulk) disambiguate. A backend that rejected the same `key` in two scopes, or that ran the wrong command when both existed, changes.
- **D40, action answers:** a backend that answered an Inertia visit of a row or global action with a plain 422, 409 or 429 now answers `303` to the table page with the message in `props.errors` under the command key; 403 and 404 stay plain JSON `errorBody`, never an error page. Actions of dashboard widget tables are plain JSON calls answered with `buttonResponse` (a renderer that sent them as Inertia visits, and a backend that redirected them to the table's own page, change). **The `Location` of the 303:** the optional body field `return` when it is a `localHref` of the table page (path plus its query), otherwise the bare page path; a backend that built `Location` from a `Referer` or a session previous-URL, or that always redirected to the bare path, changes. The field is additive. A renderer that did not send `return` on an Inertia visit of a page table now SHOULD send the current page `url`.
- **D41, control characters:** a backend that answered a control character in a `text`, text range or `async_select` filter value with a 500, or applied it, now answers 422 with the filter's key; a backend that refused one in a search term now replaces it with a space. A backend that answered `filter[k]` for a sort or filter key of a visible, unmasked column without a filter `k` with `unknown` now answers `not_allowed`.
- **D42, `perPage`:** a backend that fell back silently for a `perPage` the table does not offer (xitekit-rs R2c) now lists it in `meta.ignored` as `{param: "perPage", value, reason: "not_allowed"}`. On a page table without `perPageOptions` every `perPage`, the table's own size included, is `disabled` (before, `disabled` for `perPage` was defined only for a widget with pagination off); a renderer does not send `perPage` there. **D42, options request:** a backend that answered 422 to an options request parameter now applies the lenient defaults (`limit` not an integer or below 1 → 20, above 100 → 100; a bad `cursor` → the first page).
- **D43, commands in every renderer:** a renderer that showed or repaired a command that does not validate now drops it; one that fell back to `href` for a bad row link drops the command for that row; `confirm: ""` asks; a `link` with `confirm` shows the dialog first and is never exposed as a plain anchor.
- **D44, the `meta.ignored` notice:** a renderer SHOULD show it; one that showed the entries as HTML, or through an i18n call that interpolates HTML, now shows escaped plain text.
- **D45, `select` values:** a renderer sends `[]` (not `null`) for an empty `multiple` select, keeps a single value outside the options until the user picks, and compares option values as exact JSON values.
- **D47, case runners:** a runner compares the response `headers` a step lists (`null`: absent) and builds a declared `throttle` into the form or command it serves; backends must pass the new required case `access/rate-limited-submit`.
- **D48, invalid filters on Inertia visits:** a backend that answered an Inertia visit (full or partial) or a document request of a table page with the 422 of S9 now renders the page (200) with the invalid filter dropped and its message in `props.errors`; plain-JSON clients keep the 422.
- **D50, rate limits on every plain-JSON call:** a backend that answered a rate-limited plain-JSON call under `/_xk/` other than a submit (lazy widget, options, action, reorder, selection, reveal, the locale switch) with another status or body now answers 429 with `Retry-After` and `{message}`; a renderer shows the message as escaped text in that call's error state and does not retry before `Retry-After`.
- **D51, forms:** a renderer that rendered a form with repeated input names now fails closed (no input, nothing that can submit). A server whose adapter nests `errors` under a requested `X-Inertia-Error-Bag` name now ignores that header on xitekit pages. A renderer that labelled `ui.password.current` by `autocomplete: "current-password"`, or by an input named `currentPassword`, now matches the input name `current_password` only. A server that sent an unlabelled application field named `currentPassword` on a preset form now MUST give it `label` (or an `auth.field.currentPassword` row). A server that sent an `autocomplete` other than `current-password` on `current_password` now sends `current-password` or omits the key.
- **D52, reorder failures:** a backend that answered a malformed reorder body with 422 or 404, or checked the scope or the ability first, now answers 400 with `{message}` before them; `[1, "1"]` in one `order` is a 400; a table without `sortableRows` is a 404 after the header and body checks.
- **D53, asset version:** a backend without a versioned build that answered a missing `X-Inertia-Version` with 409 now treats it as a match (Inertia clients omit the header when the version is `""`). A renderer decides about the table's error area on the raw answer, before Inertia's merge. A server emits `true`/`false`, never `"1"`/`"0"`, for an applied boolean filter (D38).

### Added

- `docs/backlog.md`: planned work as self-sufficient briefs (introduced on `main` before this release; this version records the D35–D53 answers and keeps the detail page, richer stats and a lazy stat widget as the next contract slice, SPEC-1 / D49).
- D35, boolean filter states: *any* (a blank parameter, or no parameter when the filter has no `default`), *yes* (`1`), *no* (`0`); `nullable` adds no wire value and `0` never matches NULL; a "not set" choice needs `options` and `strategy: "custom"`. Described on `filter.schema.json` (`nullable` gains a description). Fixtures `filter/valid/{boolean-nullable,boolean-default}.json`.
- D36, filter `default`: MUST be a valid value for its filter, checked by the server when it builds the schema (never a 422, never dropped silently); applied by the server when the parameter is missing, on page tables and widget tables with `features.filters`. A renderer keeps sending the blank form of a filter the user cleared (its control is shown) that has a `default` while the filter is absent from `meta.filters`. Described on `filter.schema.json` `default`.
- D37, blank filter values (empty or whitespace: the value, both range bounds, every list item) mean no value: nothing applied, nothing ignored, no 422; text values are trimmed of Unicode White_Space (the set of N3, not an ASCII-only trim), others read as sent; a range with one bound is half-open; the blank test runs on the value as sent, then text is trimmed, then the control-character test runs; a blank parameter of any shape is blank; with widget `features.filters` off every `filter[...]` is `disabled`.
- D38, `meta.filters` reports the typed state (booleans, option values with their type, integers within `safeInteger` for number filters with fractional or larger values left to open question 10, strings; `async_select` strings as sent). Described on `table-data.schema.json` `meta.filters`. Fixture `table-data/valid/typed-filters.json`.
- D39, global `action` commands: `POST {endpoint}/buttons/{key}` without `rowKey`. New `command.schema.json#/$defs/globalButtonRequest` (title `GlobalCommandRequest`); `buttonRequest` and `globalButtonRequest` accept an optional `return` (D40). Command keys are unique within each of `buttons.global`, `buttons.row` and `actions` separately (documented, not machine-checked; open question 15; described on `table.schema.json` `buttons` and `actions`). Fixtures `command/valid/global-action.json`, `command/defs/globalButtonRequest/valid/{empty,with-return}.json`, `command/defs/globalButtonRequest/invalid/{row-key,fields,return-https-absolute}.json`.
- D40, answers to row and global action calls per client (table in `docs/decisions.md`, §3 of `docs/02-schema-contract.md`, `docs/dashboard.md`); a JSON success with nothing to say may be 204. The `Location` of the 303 to an Inertia action visit is the optional body field `return` when it is a `localHref` whose path is the table page's path, otherwise the bare page path; the server MUST NOT build it from `Referer` or a session previous-URL; the renderer takes its control state from `meta`. `return` is added to `buttonRequest` and `globalButtonRequest`. Descriptions of `buttonRequest`, `buttonResponse`, `page.schema.json#/$defs/errors` and `validation-error.schema.json`. Fixtures `page/valid/table-command-error.json`, `validation-error/valid/{command-key,row-key}.json`, `validation-error/invalid/{key-leading-dash,dash-below-first-segment}.json`, `command/defs/buttonRequest/valid/row-with-return.json`, `command/defs/buttonRequest/invalid/return-{https-absolute,protocol-relative}.json`.
- D41, filter query rules: invalid values stay 422 (no `invalid` reason); filter names are unique (documented); `filter[k]` for a sort or filter field of a visible, unmasked column without a filter `k` is `not_allowed` (`unknown` and `masked` are tried first, Q13); control characters (U+0000–U+001F, U+007F–U+009F) in a text, text range or `async_select` value are a 422, an `async_select` value over 255 characters too; search terms replace them with spaces and are never a 422. Descriptions of `filter`, `table` `filters`, `table-data` `ignored` and `search`.
- D42, `perPage` and the options request: a `perPage` the table does not offer falls back to `perPage` and is reported as `not_allowed` with its value (Q13's `not_allowed` extended to "a value the table does not offer"; no new enum value); without `perPageOptions` any `perPage` is `disabled`. The options request is lenient and bounded and never a 422 for its own parameters. Descriptions of `table.schema.json` `perPageOptions`, `table-data` `ignored`, `options.schema.json#/$defs/request`.
- D43, commands in the renderer: fail closed on any command that does not validate; `can.<commandKey>: false` hides it; row links win over `href`, a bad row link drops the command; `confirm: ""` still asks; a `link` with `confirm` is never a plain anchor. Descriptions of `common.schema.json#/$defs/{confirm,can}`, `command.schema.json` and `href`, `table-data` row `links`.
- D44, the `meta.ignored` notice (each line, which echoes the address, MUST be rendered as escaped plain text, never as HTML) and five dictionary keys in en, uk, ru and ka: `ui.table.ignored.{title,unknown,masked,not_allowed,disabled}` (149 keys, 120 under `ui.*`; the ka texts await native review: Q21 of the 0.1.0-alpha.1 list, not open question 21). The `not_allowed` text reads "not allowed for this table", because D42 also reports `perPage` values with it; "masked" is translated as masked, not hidden, in uk, ru and ka.
- D45, `select` values: `multiple` is always an array, `[]` for nothing; `nullable` clears a single select to `null`; values outside the options are kept or dropped as described; `attrs` on a select has no defined effect. Description of `field.schema.json#/$defs/select`.
- D46: `page.back.href` and layout `back` stay `href`; a non-preset form answers a JSON client with `saveResponse` including `status`. Descriptions of `form.schema.json` `saveResponse` and `back`, `layout.schema.json` `back`.
- D47, the case DSL: a protocol step may list expected response `headers` (`null` for a header that must be absent; `Location` stays `location`); forms and commands of `input.json` may declare `throttle: {maxAttempts, decaySeconds, key?}` (`case-input.schema.json#/$defs/throttle`). Fixtures `case-protocol/invalid/{header-location,header-number-value,headers-empty}.json`, `case-input/invalid/{throttle-zero-attempts,command-throttle-without-decay}.json`.
- D48, client classes: a request is an Inertia visit (`X-Inertia: true`), else a plain-JSON client (`X-Xitekit: 1`), else a document request; "a JSON client" in D20, D22, D26 and D40 is the plain-JSON class. Invalid filter values on Inertia visits and document requests: the page is rendered with `props.errors`, the invalid filter dropped, no redirect, errors for that response only; the general rule that an Inertia request never gets a non-Inertia 4xx JSON body for a problem the user can correct. Fixture `page/valid/partial-data-with-filter-errors.json`.
- D50, rate limits beyond submits: every rate-limited plain-JSON call under `/_xk/` answers 429 with `Retry-After` and `{message}`; renderer rules (escaped message, no retry before `Retry-After`, a countdown is a MAY, no dictionary keys); the `profile.*` throttle key SHOULD be the field being submitted (`current_password` for `profile.password`); a library MAY accept a subset of the key pattern; keeping the email after a throttled Inertia submit is a SHOULD. Descriptions of `common.schema.json#/$defs/errorBody` and `auth.schema.json#/$defs/response`.
- D51, form rules: a renderer fails closed on repeated input names (the counted names stated); a library MAY enforce D28 and D29 on read and write; D29 details (a blank `label` is none, a server's own `auth.field.<name>` row in `xk.i18n` counts, hidden, `visible: false` and gated fields need none, humanizing is not locale-aware, the "Field labels" table of `docs/dashboard.md` is the complete list; `ui.password.current` matches only the name `current_password`, not an input named `currentPassword`); a renderer SHOULD set `autocomplete="current-password"` itself on that input when the field omits it, and if the field sends `autocomplete` it MUST be `current-password`; a key below a built-in field's name is never dropped; no named error bags. Descriptions of `form.schema.json` `fields`, `page.schema.json#/$defs/errors` and `field.schema.json` `autocomplete`.
- D52, reorder failures: the order of checks (400 without `X-Xitekit`, 400 with `{message}` for a broken body, 404 without `sortableRows`, 404 scope, 403 ability, 204); keys unique by `String(key)`; at most 500 keys (documented; `maxItems` is open question 22); string keys compared exactly as sent. Descriptions of `table.schema.json#/$defs/reorderRequest` and `sortableRows`. Access case `access/reorder-invalid` (required; its 400s for a broken body pin the `{message}` shape, not the text).
- D53, text corrections: D33 (decide on the raw answer before Inertia's merge; `errors` required on partial reloads is open question 23), D30 (an unversioned backend treats an absent `X-Inertia-Version` as a match), D32 (a blank boolean value is no value, D37; servers emit the typed state, D38), and an informative note in `docs/fixtures.md` on case fixtures and implementations without a case reader. Description of `case-request.schema.json` `headers`.
- D49, a proposal only: `docs/proposals/0001-detail-page-and-stat-values.md` (a detail page kind, richer stat values with `date`/`datetime` first, a lazy stat loaded like a lazy table widget, and the note that a fixed sort for a lazy table widget needs no spec change; no schema, fixture or type). Open question 6 (lazy stats) points at it.
- Case DSL: `table.filters[].default` and `table.perPageOptions` (`case-input.schema.json`); fixtures `case-input/invalid/{filter-default-empty-list,per-page-options-zero}.json`.
- Access case `access/table-query-rules` (required): a filter default applied without the parameter and cleared by a blank one, a blank range, `not_allowed` and `unknown` filter keys, a trimmed text filter reported typed, a control character answered 422, the order of the blank test, the trim and the control-character test (a tab-only value is blank, a tab inside a value is 422, U+00A0 and U+3000 are trimmed), an offered and a not offered `perPage`, and a bad date sent as a full and a partial Inertia visit answered with the page and `props.errors` (D36, D37, D38, D41, D42, D48).
- Access case `access/rate-limited-submit` (required): `profile.password` with `throttle`; the throttled Inertia submit answers 303 without `Retry-After` and the next visit carries the message under the declared key; the JSON client gets 429 with `Retry-After: 60` (D26, D47).
- `check:cases`: filter defaults applied and cleared (D36, D37); action calls answered per client, widget actions never Inertia visits or 303 and their `buttons/` answers checked like any JSON client's (D40); an Inertia visit of a table page never 422 (D48); `Retry-After` whole seconds, only on a 429 and never pinned absent on one, and declared throttles reached with the D26 answers, a command's throttle key being its command key (D47); a 422 of a table step never names a filter whose parameter is blank (D37); `reorder-invalid` is a required access case, and a reorder 400 for a broken body carries `{message}` with its text ignored (D52). `check:gates` tests each rule both ways (281 gate tests).
- Open questions 17–23 (the numbered list of `docs/decisions.md`; not Q17–Q21): `nullable` on non-boolean filters, a machine check of filter `default` validity, an `attrs` allowlist for `select`, a detail page kind, stat value types, `maxItems: 500` on reorder `keys` (D52), `errors` required on partial reloads (D53).

### Changed

- `docs/backlog.md`: the open-questions table now says which decision answers each row (D35–D53) and that the detail page, richer stat values and the lazy stat widget are a proposal (D49) for SPEC-1. The current-state section stays true after this version lands: if `SPEC_VERSION` is `0.3.0-alpha.2`, XIT-077 has merged and SPEC-1 can start after vue and rs are re-pinned.
- The key pattern of `validation-error.schema.json` error bags and `page.schema.json#/$defs/errors` allows `-` in the first segment, so a command key such as `mark-paid` can carry a message (D40). A widening: every key that matched before still matches.
- The key pattern of `common.schema.json#/$defs/can` allows `-` after the first character, like a command `key`, so `can.<commandKey>` can hide every command, `mark-paid` included (D43). A widening. Fixtures `common/defs/can/valid/command-key-with-dash.json`, `common/defs/can/invalid/{leading-dash,non-boolean,uppercase-first}.json`.
- §2.3 of `docs/02-schema-contract.md` shows the schema shape of commands (`scope`, `kind`, top-level `confirm`; no `global` flag, no nested `action`) and the renderer rules (D43); §3, §8.1, §8.3 and §8.14 carry D36–D42 and D48; the options rows of §3 and §5 show the request of `options.schema.json` (`search`, `limit`, `cursor`, `values`) instead of the old `q=` and `page=`.
- S9's first bullet and the D20 table row read "for plain-JSON clients (D48)".
- `case-protocol.schema.json` compares the listed response headers instead of none but `Location`; `case-request.schema.json` and `docs/fixtures.md` make the runner rule for page URLs a MUST: a step without `headers` that `GET`s the case's `table.url` is sent as the plain-JSON table data call (`Accept: application/json`, `X-Xitekit: 1`), one on any other page URL (`dashboard.url`) as an Inertia visit; a page URL is never requested bare (D48). Every existing step keeps the answer it expects.
- Open questions 14 (resolved by D47) and 16 (resolved by D38); 15 now also covers filter names (D41) and command keys (D39); 13 notes D46.
- Corrected texts of 0.3.0-alpha.1 decisions (D53, D50, D51, D52): D26 (rate limits on other calls follow D50; `page/valid/auth-login-throttled.json` illustrates the kept email, a SHOULD), D27 (the `profile.*` key; keys below a name), D28 (renderer fails closed), D29 (details in D51), D30 (an absent header), D32 (blank values, the typed state, the D48 qualifier on its 422), D33 (the renderer decides on the raw answer; the description of the Vue renderer's old identity check is removed), D34 and S9 (the D52 order of checks). `docs/dashboard.md`, `docs/fixtures.md` and §3, §5, §8.3 and §8.6 of `docs/02-schema-contract.md` follow.
- `scripts/gen-types.mjs` emits a closed object without properties as `Record<string, never>` instead of an empty interface; `tests/types/smoke.ts` pins `GlobalCommandRequest` (now `{ return?: LocalHref }`, D39 / D40).
- Regenerated `types/index.d.ts` (`GlobalCommandRequest`, `CaseThrottle`, case-protocol `headers`, case-input `default`, `perPageOptions` and `throttle`, descriptions).
- README: the `check:cases` row lists the new rules.
- The `case-protocol.schema.json` description calls a 429 any rate-limited plain-JSON call (D26, D50), not only a submit, and names the text of an error `{message}` among the values `ignore` may skip (D52).
- The S3 rule of `docs/decisions.md` for protocol steps without a body names 303 (empty) and 400 (empty or exactly `{message}`), as `case-protocol.schema.json` and `docs/fixtures.md` already did; D52 relies on it for the reorder 400.
- `docs/versioning.md` defines the pre-release category "Behaviour to adopt".

### Known gaps

- No access case runs an action call as an Inertia visit (D40): the case formats cannot describe the toasts or the table page a successful visit lands on; `check:cases` lints the statuses of such steps, unit fixtures pin the bodies.
- D36 default validity and D41 unique filter names are not machine-checked (open questions 18 and 15).
- The options request (D42) has no case format.
- A rate limit on a plain-JSON call other than a form submit or a command (D50) has no case format: `throttle` is declared on forms and commands only.
- `access/reorder-invalid` (D52) has no step for a body that is not JSON (request bodies are JSON values), for more than 500 keys (a server MAY refuse them, so no answer is fixed) or for a table without `sortableRows` (the DSL declares reorder per table).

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
