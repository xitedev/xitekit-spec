# Changelog

## [Unreleased]

## [0.3.0-alpha.0] - 2026-12-04

Additive release for the pilot path login → app layout → dashboard → table. Breaking: none. Every existing valid fixture stays valid and every existing invalid fixture stays invalid. The decisions are D14 and D15 in `docs/decisions.md`; the dashboard contract is in `docs/dashboard.md`.

### Added

- Page kind `dashboard` (`schema/dashboard.schema.json`): `{$v, kind, id, title?, description?, grid?: {cols}, widgets}`. Widgets are discriminated by `type`:
  - `stat`: `id`, `label`, `value` (JSON number, plain decimal string, or money `{amount, currency}`), optional `delta` `{value, direction, tone?, unit?}`, `icon`, `href`, `span`. The client formats values; there is no `formatted`. Stats the actor may not see are absent; stats are never masked.
  - `table`: `id`, `title?`, `span?`, and either `table` + `data` (embedded table schema and first page) or `url` (lazy, `GET` under `/_xk/` answering `$defs/tableWidgetResponse` `{table, data}`).
  - `$defs/tone` (`success`, `danger`, `warning`, `neutral`, `info`).
- `check:schema` rejects a dashboard with duplicate widget ids or duplicate embedded `table.id` values, and applies the SearchSpec rules to embedded tables.
- `check:schema` fails when a fixture consumers pin by name is missing (`REQUIRED_FIXTURES` in `scripts/validate.mjs`: dashboard, every auth preset, the auth layout).
- Fixtures: `dashboard/{valid,invalid,defs}`, `auth/valid/{register,forgot,reset,verify,profile-edit}.json`, `auth/invalid/{register-email-without-autocomplete,profile-edit-with-model}.json`, `layout/valid/auth.json`, `layout/invalid/auth-with-topbar-item-without-action.json`, `shared-props/valid/auth-page.json`.
- Dictionary keys in en, uk, ru and ka: `auth.<preset>.submit` for register, forgot, reset, verify and twofactor; `auth.profile.save`, `auth.profile.update_password`; `auth.field.name`, `auth.field.code`; `auth.login.forgot_link`, `auth.login.register_link`; `ui.dashboard.title`, `ui.dashboard.delta_up`, `ui.dashboard.delta_down`, `ui.dashboard.delta_flat`.
- `check:gates` tests for the dashboard fixtures, the required fixtures and the layout negatives.
- `docs/dashboard.md`; decisions D14 (dashboard) and D15 (auth layout and preset labels).

### Changed

- `layout.kind` accepts `auth` (`app | guest | auth`). An `auth.*` preset form renders in the `auth` layout when `shared.xk.layout` is absent; when it is present its `kind` wins. Servers should send `auth` for `auth.*` presets and `app` for `profile.*` presets. Consumers with an exhaustive switch over `layout.kind` need a branch for `auth`.
- A preset form without `title` or `submit.label` takes them from the dictionary keys listed in D15 (previously renderer-defined).
- Expected `*.schema.json` files in conformance cases may be `kind: "dashboard"`.
- `check:gates` `restore()` removes paths a test created that do not exist in the repository.
- Regenerated `types/index.d.ts` (new `Dashboard`, `DashboardWidget`, `StatWidget`, `StatValue`, `StatDelta`, `Tone`, `TableWidget`, `EmbeddedTableWidget`, `LazyTableWidget`, `WidgetUrl`, `TableWidgetResponse`, `DashboardGrid`). Some numbered aliases (`PlainText1`, `Identifier1`, …) are renumbered by the generator; import the titled types instead.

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
