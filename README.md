# xitekit-spec

Language-neutral contract for server-driven tables and forms: JSON Schema and shared fixtures.

Status: pre-alpha (`SPEC_VERSION` is `0.1.0-alpha.0`). The specification is not stable.

This repository holds **formats, JSON Schema, and fixtures only**. Which validator or HTTP library each language uses lives in the package repositories, not here.

Related repositories:

- https://github.com/xitedev/xitekit-rs
- https://github.com/xitedev/xitekit-php
- https://github.com/xitedev/xitekit-vue

## Layout

- `schema/` — JSON Schema 2020-12 (`*.schema.json`)
- `fixtures/<schema-id>/` — shared fixtures; `valid.json` must pass, `invalid.json` must fail
- `docs/versioning.md` — semver rules for the contract
- `docs/canonical-json.md` — byte-stable JSON rules for fixtures
- `SPEC_VERSION` — current contract version
- `CHANGELOG.md`

`docs/02-schema-contract.md` is a protocol draft. The machine contract is `schema/` plus `fixtures/`.

## Checks

```sh
npm ci
npm run check
```

`npm run check:schema` validates schemas with Ajv (draft 2020-12) and checks fixtures. `npm run check:canonical` asserts fixtures match the canonical JSON form. `npm run check:version` checks `SPEC_VERSION`, `package.json`, `CHANGELOG.md`, and schema `$id` stay in sync.

License: MIT.
