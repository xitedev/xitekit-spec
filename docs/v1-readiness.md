# 1.0 readiness

What stands between `SPEC_VERSION` `0.6.0-alpha.15` and `1.0.0`, with a proposed resolution for each item and who decides it. This is a working checklist (XIT-194), not part of the contract; `docs/decisions.md` stays the record of what is decided, and an item leaves this file when a decision or a merged change closes it.

**Exit rule (owner).** The spec leaves alpha only after the whole xitekit plan is done (the task indexes in `docs/backlog.md` of this repository, xitekit-rs and xitekit-vue) **and** xitekit-php implements it. The `docs/backlog.md` index still says xitekit-php is deferred ("do not start package work"); un-deferring it is an owner call (§6). After `1.0.0` every change that rejects previously valid JSON is a major bump (`docs/versioning.md`), so every such change should land before it.

Legend for **Who**: *spec* = decided in this repository as an additive decision (decision, fixtures, gates, cross-review); *owner* = a product or contract-break call for the owner; *owner (confirm)* = the spec proposes, the owner confirms because `docs/backlog.md` (SPEC-2) names it a product choice; *packages* = work in xitekit-rs, xitekit-vue or xitekit-php.

## 1. Versioning rules that must be settled first

These decide what "1.x is compatible" means; the rest of the list depends on them.

| Item | Problem | Proposed resolution | Who |
| --- | --- | --- | --- |
| Closed objects and minor releases | `docs/versioning.md` promises that a minor stays valid for consumers of the previous version, but payloads are closed objects: every additive decision so far (D64, D67, D75–D90) says servers send the new keys only to renderers pinned on that version, and no wire mechanism tells a server which version a renderer is pinned on. | Pick one for 1.x: (a) renderers ignore unknown keys in payloads (validation with `additionalProperties` relaxed for consumers, kept strict for producers' fixtures), or (b) a version header (`X-Xitekit-Version`) the renderer sends and the server honours. (a) is simpler and safer for rolling deploys. | **owner** |
| "Behaviour to adopt" after 1.0 | `docs/versioning.md` defines this category for pre-releases only; new required access cases (SEC-1, SEC-2) and renderer behaviour changes (D87, D93) are in it. | Either every SEC case lands before 1.0, or a 1.x rule: new required cases and behaviour changes are minor releases with a changelog section, never patches. | **owner** |
| `$v` against `SPEC_VERSION` | `common.schema.json#/$defs/schemaVersion` says breaking wire changes move to `$v: 2`; D57 and D68 broke without it. | Keep `$v: 1` through 1.x and reserve `$v: 2` for 2.0; reword the `schemaVersion` description in the breaking batch. | spec |
| Data versions | `docs/fixtures.md` pins CLDR, ICU, libphonenumber and ISO 4217; `docs/versioning.md` counts a fixture expectation change as breaking and a patch may not change validation. | Amend the compatibility table: a data refresh of display strings is a minor with the existing skip-and-warn for mismatched versions; a change of validity (a currency's minor units, a phone range) stays breaking. | **owner** |
| Release path | `docs/versioning.md` still describes a released 0.x line; schema `$id`s embed the version on `xitedev.github.io`. | Proposal: no 0.x, beta or rc release (today `docs/versioning.md` says dropping the suffix, `0.1.0`, is its own release); the next release without a suffix is `1.0.0`; publish the schemas at their `$id` URLs and never change a published file. | **owner** |

## 2. Open questions

From "Still open" in `docs/decisions.md` (resolved ones are not listed). Q15 is the case DSL (`input.json`), Q20 is `include=`, Q21 the native review of the dictionaries.

| Item | Topic | Proposed resolution | Kind | Who |
| --- | --- | --- | --- | --- |
| Q15 | The case DSL is a draft | Freeze it after the SEC work below has added what it needs (plain-JSON steps with bodies, multipart, `X-Xitekit-Parent`, `subject: "detail"`, chart answers, a server-generated factor). Then document every key and the subset a runner must support to claim it runs the cases; D53 stays (a package without a case reader conforms by behaviour). | Additive | spec |
| Q20 | `include=` (embed relations in table data on request) | Not in 1.0: relations are columns the server declares (`relation`, D90). `include` stays undefined by xitekit and is treated like any application query parameter (D72); no new server behaviour. | Decide "no" | owner (confirm) |
| Q21 | Native review of `ka` and `ru`, the `uk` apostrophe, and the keys added since | A human review by native speakers before 1.0; `check:i18n` already enforces key and placeholder parity. | Review | **owner** (reviewers) |
| 1 | Non-geographic phone numbers | Stay rejected in 1.0; a later version may accept them with `country: null` (not `001`). | Decide "not in 1.0" | owner (confirm) |
| 4 | Mask kinds beyond phone | `mask.kind` `full` (a constant mask, no length) and `partial` (constant prefix plus the last `keep` characters, as the phone mask); `email` (first character and domain kept) only if the owner accepts that disclosure. Vectors as for phone. | Additive | owner (confirm) |
| 5 | Refresh of lazy stats and table widgets | Extend D78 item 7 to lazy stats (amends D56, "load once per visit"); table widgets keep no timer in 1.0 (a refresh would fight paging and selection). | Additive | owner (confirm) |
| 6 | More widget types (lists, progress) | Not in 1.0: `component` blocks (D77) and charts (D78) cover the known cases; new types stay additive. | Decide "not in 1.0" | owner (confirm) |
| 24 | The record on `/resolve` and options requests | Optional `key` on `resolveRequest` and `GET {endpoint}/options/{name}` with D70's rules (re-authorized, never trusted); sent only by clients and servers pinned on the new version, as D70 did. | Additive | spec |
| 25 | Machine check of secret query sources (D74 item 2) | Reject a password, masked or `sensitive` field in another field's `dependsOn`, and a secret column declared filterable, searchable or sortable. | **Breaking** | owner (batch, §3) |
| 26 | Multi-line created secrets | Not in 1.0: one printable secret per answer covers API keys and tokens; a `secret.format: "pem"` or a list can come later. | Decide "not in 1.0" | spec |
| 27 | Other second factors (WebAuthn and passkeys, passwordless enrollment, SMS / email / messenger, push) | Product scope. Proposal: passkeys in 1.x, no SMS; 1.0 ships TOTP and recovery codes. Note that passkeys relax D76 (a `profile.twofactor` form without a password or `code` field is invalid today, `twoFactorResponse` is "exactly one of", the challenge refuses "both or neither"), so they are additive only for renderers pinned on that version. | Scope | **owner** |
| 28 | Paging inside an activity block | Optional lazy `url` with a cursor on `activity` blocks, answered like a lazy table page. | Additive | spec |
| 29 | Removing `table.createForm` / `table.editForm` (D80) | Remove `createForm` / `editForm` before 1.0, or keep both for all of 1.x. `can.create` / `can.update` stay valid (D80 item 1: they are ordinary `can.<command key>` entries). | **Breaking** | owner (batch, §3) |
| 30 | Row-specific confirmation text (D87) | Optional per-row `confirm` text in `table-data` rows for row commands: plain text, server-localized, never a masked or hidden value, D43's fail-closed rule for a malformed `confirm` unchanged; a placeholder filled from a cell is rejected (masked cells). | Additive | spec |
| — | Sign-in through external identity providers (OAuth, "Socialite"-style) | No key carries an external sign-in today: `links` (D21) has only `forgot` and `register`, and D76 only says an IdP sign-in "is application policy and is audited". Proposal: optional `providers` `[{id, label, icon, href}]` on `auth.login`, `href` a `localHref` (the application's own redirect endpoint, which sets `state` and PKCE; never the IdP's authorize URL) rendered as a plain link (D21), `icon` from the built-in set only (no remote image, CSP), sent only to pinned renderers; state, PKCE, account linking and audit stay the application's. The owner decides which providers, account linking, admin vs. client panel, and whether an IdP sign-in may skip the xitekit two-factor challenge. Additive, so it does not block 1.0 on the wire. | Scope | **owner** |

## 3. The breaking batch (before 1.0)

Each item rejects JSON that validates today. The proposal is one marked breaking release (`0.7.0-alpha.0`) with a migration note per item; the project rules make that an owner call.

| Item | Change |
| --- | --- |
| Open question 25 | Secret query sources rejected by `check:schema`. |
| Open question 29 | `table.createForm` / `table.editForm` removed (their descriptions say "Deprecated (D80)"). `can` stays a free map, so `can.create` / `can.update` remain valid command keys. |
| D29, D51 | A field a server adds to a preset form without a dictionary row and without `label`: checkable only at page level (the form plus `xk.i18n`), so the check runs on Xitekit pages, not on bare forms. Otherwise it stays review-only (§4). |
| D51 | `autocomplete: "current-password"` required on `current_password`. |
| D76 item 9 | `autocomplete: "one-time-code"` on the challenge `code` field and `"off"` on `recovery_code` of `auth.twofactor` forms. |
| D52 | Reorder `keys` unique by `String(key)` (`[1, "1"]` invalid). |
| D92, D93 | Keep or remove `{op: "up" \| "down"}`: renderers no longer send them; servers accept them. Proposal: keep (harmless, used by scripts). |
| D72 | A `history` widget id of `filter`, `search`, `sort`, `page` or `strict` invalid (the page-query half stays review-only). |
| D90 | Stack child names unique among the table's cell names, checked where `table` and `table-data` travel together (`tableWidgetResponse`, Xitekit table pages, cases). |
| `tags.suggestions` | Unique, non-empty, at most 255 (the field description says it is not machine-checked to avoid rejecting older fields). |
| D77 | Record the decision to keep both detail layouts (`sections` + `widgets`, and `blocks`) in 1.x, or retire `sections`. |
| `schemaVersion` | The description of `$v` (§1). |

## 4. Rules that hold only through review

MUSTs and SHOULDs no checker or case enforces today (`docs/security.md` §9, `docs/fixtures.md`, decisions). Each gets a case, a checker, or an explicit "stays review-only".

| Rule | Plan |
| --- | --- |
| SEC-1 two-factor (D76) | **Done**: D91, seven `two-factor-*` required cases. |
| Options, resolve and validate oracles; palette scope (D79); notifications and `menuBadges` scope (D75) | Case: one DSL extension for plain-JSON steps with expected bodies and `leaks`, then one case per endpoint group (SEC-1). |
| Account enumeration (`docs/security.md` §2: login, forgot, register, reset) | Case: answer pairs for a known and an unknown email on each; timing stays review-only. |
| Detail blocks (D77), charts (D78, including figure scope and refresh), relation counters and related-table links (D90) | Case: needs `subject: "detail"` and chart answers in the DSL (SEC-1). |
| Run progress and channel authorization (D82), the generate endpoint (D81) | Case: plain-JSON steps with `leaks` (SEC-1). |
| Widget and page reorder (D92, D93): a widget table's own endpoint, a page table without `sortableRows` (404) | Case (SEC-1). |
| D93 default order of `sortableRows` tables on real servers; the renderer's default-order and on-screen-keys rule | Server half: a case with a table `GET` without `sort`; renderer half: review-only (accepted). |
| `leaks` for `action-per-row-policy`, `hidden-not-saved`, `locked-selection`; upload and media access; child-form handles | SEC-2: fixtures, multipart steps, `X-Xitekit-Parent` steps. |
| D91 remainder: `no-store` on two-factor answers, remember-device cookie attributes, concurrent recovery-code use, a successful confirm or disable, the challenge page title | Header pinning (D47) and a "server-generated value" factor in the DSL; concurrency and the title stay review-only (accepted). |
| D76 item 4 recovery-code entropy; item 9 `autocomplete` of challenge fields | Entropy: review-only (accepted); `autocomplete`: checker on `auth.twofactor` forms (breaking batch, §3). |
| D72 page handler echoes the query unchanged; app parameters never start with `{id}[` | Review-only (accepted); a case could pin the echo. |
| D17 widget table ids distinct from page tables across pages | Review-only (accepted): it spans pages. |
| D78 time buckets evenly spaced; an embedded chart block with no data left out | Checker for the second (detail payload); the first stays review-only. |
| Search on PostgreSQL and MySQL collations (vectors run on SQLite only) | Package conformance in xitekit-rs and xitekit-php. |
| Two-factor one-time setup values and codes never logged or kept (`docs/security.md` §9) | Review-only (accepted). |
| `docs/security.md` §8 renderer duties (no persistence of handles, escaping, fail closed) | Renderer tests in xitekit-vue; review-only here (accepted). |
| D51 renderer MUST NOT render a form whose input names repeat (`docs/fixtures.md`) | Renderer test in xitekit-vue; review-only here (accepted). |
| SEC-3: response headers, history keys, CORS, the one-time secret dialog, signed media URLs | Package work; the spec side is a header case once runners compare headers. |

## 5. Conformance, tooling and documents

| Item | Why it matters for 1.0 | Proposed resolution | Who |
| --- | --- | --- | --- |
| A case runner against real backends | The required access cases are checked for consistency here; a backend proves conformance only by running them. | xitekit-rs test adapter (D91: credentials, limits) and a runner that passes every required case; the same for xitekit-php. | packages |
| xitekit-php | Owner exit rule; the backlog row still says deferred. | Un-defer, implement against the frozen contract; its gaps feed the breaking batch while it is open. | **owner** / packages |
| CI | Checks run locally while GitHub Actions are off (owner decision of 2026-12-05, recorded in the project rules, not in this repository); `.github/workflows/ci.yml` still triggers on push and PR, and `docs/versioning.md` and `docs/fixtures.md` (`XK_STRICT_DATA=1`) describe CI as live. | Turn at least `npm run check` and gitleaks back on for `main` before the 1.0 tag; until then, note local runs in those two documents. | **owner** |
| `docs/02-schema-contract.md` | A Ukrainian draft that predates most decisions; schema descriptions, `case.json` `contract` and decisions cite its § numbers. Normative today: schemas, fixtures, decisions, `security.md`, `dashboard.md`, `detail.md`, `fixtures.md`. | Keep the § anchors, mark the file as an overview that defers to the normative documents, and fix the sections that contradict decisions. | spec |
| `docs/backlog.md` | "Current state" pins describe 0.3.0-alpha.x; the "Security and contract checklist" still says "D16–D34 today" and asks authors to update `02-schema-contract.md` for every rule; "Open questions and their status" describes 0.3.0-alpha.1; the PHP row says deferred. | Rewrite those sections; keep the task index. | spec |
| `docs/proposals/0001-detail-page-and-stat-values.md` | Superseded by D54–D56. | Mark superseded. | spec |
| README | "pre-alpha" status. | Update at the release. | spec |

## 6. Owner calls

1. Forward compatibility in 1.x: renderers ignore unknown keys, or a version header (§1).
2. Versioning of new required cases and behaviour changes after 1.0 (§1).
3. Release path and the data-version rule: straight to `1.0.0`, published and frozen schema URLs (§1).
4. The breaking batch of §3, as one `0.7.0-alpha.0` release.
5. Open question 27 (further second factors) and external identity providers, including whether an IdP sign-in may skip the two-factor challenge.
6. Confirm the proposals for Q20 and open questions 1, 4 (in particular the `email` mask), 5 and 6.
7. Q21: who reviews `uk`, `ru` and `ka`.
8. Un-defer xitekit-php; CI before the tag.

## 7. Proposed order of work

This checklist is XIT-194; the coordinator issued XIT-195 to XIT-199 for the groups below. SPEC-2 says one question per PR, so each numbered group lands as one PR per open question or rule (several PRs under one number).

| Number | Group | Items |
| --- | --- | --- |
| XIT-195 | Additive form and table protocol | Open questions 24 (record `key`) and 30 (row confirm text) |
| XIT-196 | Decisions without new wire, and documents | Open question 26 ("not in 1.0"); the `$v` and data-version rules of §1; §5 document clean-up |
| XIT-197 | Additive widgets and blocks | Open question 28 (activity paging) |
| XIT-198 | Security cases, first group | SEC-1 plain-JSON oracles (options, resolve, validate, palette, notifications, `menuBadges`) and account enumeration |
| XIT-199 | Security cases, second group | Widget and page reorder cases, the D93 server default order |
| later numbers | Security cases, rest | SEC-1 detail blocks, charts, D90 counters, D81/D82; SEC-2; the D91 remainder; SEC-3 header cases |
| after owner confirmation | Owner-confirmed additive items | Q20, open questions 1, 4, 5, 6 |
| after owner word | Breaking batch, scoped features | §3; open question 27; external identity providers |
| last | Q15 freeze | After the SEC DSL work |
