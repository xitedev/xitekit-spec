# Changelog

## [Unreleased]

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
