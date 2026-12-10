# xitekit-spec

Language-neutral contract for server-driven tables, forms, dashboards and record (detail) pages: JSON Schema and shared fixtures.

Status: stable, 1.x (`SPEC_VERSION` is `1.10.0`). Within 1.x no change rejects previously valid JSON; new keys and schemas, and required cases for rules already in `docs/security.md` or a decision, arrive as minor releases with `### Behaviour to adopt`; a required case that adds a new requirement is a major (`docs/versioning.md`), and a backend conforms to 1.N when it passes every required case whose `since` is at most 1.N. See `CONTRIBUTING.md` and `SECURITY.md`.

The released schemas are served at their `$id`: https://xitedev.github.io/xitekit-spec/1.0.0/ (one directory per release, `docs/ci.md` "Pages").

Reference packages on 1.x: [xitekit-rs](https://github.com/xitedev/xitekit-rs) (crates `xitekit-core`, `xitekit-laravel-rust` and the facade `xitekit` on crates.io, 1.1.0) and [xitekit-vue](https://github.com/xitedev/xitekit-vue) (`@xitedev/xitekit` on npm, 1.0.1).

This repository holds **formats, JSON Schema, and fixtures only**. Which validator or HTTP library each language uses lives in the package repositories, not here.

Related repositories:

- https://github.com/xitedev/xitekit-rs
- https://github.com/xitedev/xitekit-php (deferred: conforms to 1.x after the 1.0 release of spec, rs and vue)
- https://github.com/xitedev/xitekit-vue

## Layout

- `schema/` — JSON Schema 2020-12 (`*.schema.json`): envelope, the Xitekit page (`page`), shared props, table, dashboard, detail, columns, filters, commands, table data, selection, reveal, field, form, auth, validation errors, options, search, money, phone, menu, layout, notifications, diff, i18n, and the conformance case formats
- `fixtures/<schema>/{valid,invalid}/` — unit fixtures per schema (and `defs/<def>/` per definition); `fixtures/<schema>/consumer/` — later-minor payloads with unknown keys (D115)
- `fixtures/access/<case>/` — access scenarios per actor (admin, manager, readonly)
- `fixtures/search/`, `fixtures/money/`, `fixtures/phone/`, `fixtures/mask/`, `fixtures/widget-query/`, `fixtures/head/` — search, money, phone, mask, widget query and document title cases
- `i18n/<locale>.json` — shared dictionaries (en, uk; D129)
- `types/index.d.ts` — TypeScript types generated from `schema/`
- `docs/fixtures.md` — fixture layout and conventions for expected output
- `docs/case-dsl.md`, `docs/case-dsl-reference.md` — the case DSL: version, freeze rules, the runner profile a package must support to claim it runs the cases, and every key (generated)
- `docs/columns.md` — column primitives and the legacy presets they replace
- `docs/dashboard.md` — the Xitekit page, dashboard pages (stat, table and chart widgets, stat value types, lazy stats, tables and charts, live chart refresh, lazy widget transport) and the `auth` layout
- `docs/detail.md` — detail pages (`kind: "detail"`): one record, its sections of values, commands and related widgets, or typed blocks with a header status and key facts (D77)
- `docs/security.md` — the security model: what every backend and renderer must check, never send, and never store
- `docs/decisions.md` — resolved decisions where the schemas differ from `docs/02-schema-contract.md`, and the questions still open
- `docs/versioning.md` — semver rules for the contract
- `docs/canonical-json.md` — byte-stable JSON rules for fixtures
- `docs/backlog.md` — planned work, as self-sufficient briefs for the next tasks
- `docs/v1-readiness.md` — the record of the 1.0 gate (released 2026-12-08)
- `docs/ci.md` — the local `check:all` run and the manual CI workflow
- `docs/proposals/` — drafts that are not part of the contract
- `scripts/` — the checks below; `tests/` — inputs those checks must accept or reject
- `AGENTS.md`, `llms.txt`, `docs/agents/` — instructions, an index and how-tos for coding agents (`npm run check:agents` keeps them current)
- `SECURITY.md`, `CONTRIBUTING.md` — vulnerability reports and contribution rules
- `SPEC_VERSION` — current contract version
- `CHANGELOG.md`

`docs/02-schema-contract.md` is a protocol draft. The machine contract is `schema/` plus `fixtures/`.

## Checks

Requires Node.js 22.13 or later (`node:sqlite`).

```sh
npm ci
npm run check
```

| Script | Checks |
| --- | --- |
| `check:schema` | Ajv (draft 2020-12): every schema compiles, every fixture passes or fails as its path says, every schema has valid and invalid fixtures, fixtures pinned by name exist; rules JSON Schema cannot express (SearchSpec keys, unique dashboard widget and table ids, widget `span` within `grid.cols`, money stats and lazy stat answers at the ISO 4217 minor unit, detail section and block ids, item names and media ids unique and spans within their columns (D54, D77), chart data fitting its kind (D78), unique palette module and result ids (D79), unique page tab and user menu ids and at most one active tab (D85, D86), no value on password inputs, a form's computed update target `endpoint + "/" + encodeURIComponent(String(model.key))` is a `localHref` (D25); also inside Xitekit pages) |
| `check:canonical` | fixtures and `i18n/` are canonical JSON |
| `check:version` | `SPEC_VERSION`, `package.json`, `CHANGELOG.md` and schema `$id` agree |
| `check:cases` | scenario cases are complete, consistent and free of leaks; seeds run on SQLite; filter defaults applied when the parameter is missing and cleared by a blank one, and a blank filter never named in a 422 (D36, D37); action calls answered per client and widget actions as JSON calls (D40); an Inertia visit of a table page never answered 422 (D48); dashboard cases: widgets per actor, in-scope stats, lazy widget statuses; page forms: Inertia submits 303 to the form page with errors in the next visit, never 302, 422 or 429, JSON clients 422, a 429 carries exactly `{message}` (D20, D22, D26); declared rate limits reached with 429 + `Retry-After` or 303 without it, a command's throttle key is its command key, expected response headers (D47); a step under `/_xk/` with headers but no `X-Xitekit: 1` expects 400 (D24); a reorder 400 for a broken body carries `{message}`, its text ignored (D52); no submitted password echoed, `Location` included; a reorderable case table default-sorts by its order column (D93) |
| `check:vectors` | reference oracle for search, money, phone, mask and widget query cases; skips CLDR/libphonenumber-dependent strings with a warning when the recorded data versions differ (`XK_STRICT_DATA=1` fails instead, as `check:all` and CI set it) |
| `check:i18n` | every locale has the keys and placeholders of `en.json` |
| `check:types` | `types/` is up to date and compiles |
| `check:gates` | negative tests for the gates: breaks a temporary copy of the repo (masked cells, formatted leaks, missing access cases, wrong search ids, CLDR drift, snake_case keys, non-canonical JSON, dashboard fixtures, unsafe links and widget URLs, stat encodings, detail page rules, lazy stat money scale, auth layout and links, the Xitekit page, the dashboard access case, off-site action URLs, path-like keys, auth and notification links, partial reloads, money scale, password echo, page-form errors, rate-limited submits and the `X-Xitekit` header, filter defaults and blank values, action-call answers and widget actions, Inertia visits over a bad filter, expected response headers and declared rate limits) and expects each gate to fail; a few gates also check that an allowed variant passes |
| `check:licenses` | dependency licences in `package-lock.json` are on the allowlist |
| `check:scrub` | no private names in the tree (`scripts/check-scrub.sh`) |
| `check:links` | relative Markdown links and backticked repository paths in the top-level Markdown files and all Markdown under `docs/` exist (`scripts/check-links.mjs`) |
| `check:agents` | `docs/agents/contract-map.md` matches `npm run gen:agents`, every decision from D35 has a row, and the paths named in `AGENTS.md` and `llms.txt` exist (`scripts/gen-agents.mjs`) |
| `check:all` | everything above with `XK_STRICT_DATA=1`, plus the `LICENSE` checksum and gitleaks when installed: the local mirror of CI (`docs/ci.md`; CI runs only when started by hand) |

`npm run gen:types` regenerates `types/`; `npm run fix:canonical` rewrites fixtures into canonical form.

License: MIT.
