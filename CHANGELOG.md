# Changelog

## [Unreleased]

## [0.1.0-alpha.0] - 2026-12-04

### Added

- Contract skeleton: JSON Schema 2020-12 under `schema/`, shared fixtures under `fixtures/`.
- Minimal Inertia page envelope schema (`component`, `props`, `url`, `version`) with one valid and one invalid fixture.
- Semver rules for the contract in `docs/versioning.md`.
- Canonical JSON rules and `scripts/check-canonical.mjs`.
- CI jobs for Ajv validation, canonical JSON, version records, gitleaks, and a forbidden-term scrub.
- Canonical JSON serializer keeps lexicographic key order for integer-like keys; datetime strings must be valid UTC RFC 3339 instants.
- `docs/02-schema-contract.md` §8.17 now points at `docs/versioning.md` for the 0.x breaking-change rule.
