# Spec versioning

The file `SPEC_VERSION` is the source of truth for the contract version. It uses [Semantic Versioning 2.0.0](https://semver.org/). This repository is not published as a language package; backends and the Vue renderer pin the spec version themselves (for example via `spec.lock`).

Do not infer the version from git tags. This repo may be tagged later; until then, `SPEC_VERSION` and `CHANGELOG.md` are the only version records.

## What counts as a change

| Kind | Examples | Semver (1.0.0 and later) | Semver (before 1.0.0) |
| --- | --- | --- | --- |
| Patch | Fixture or schema wording that does not change validation or byte-for-byte JSON; documentation-only fixes | `x.y.Z` | `0.y.Z` or a pre-release bump such as `0.1.0-alpha.N` |
| Minor | New optional keys, new optional schemas, new valid fixtures, backward-compatible `enum` additions | `x.Y.0` | `0.Y.0` |
| Breaking | Removed or renamed keys, changed types, newly required keys, tightened validation that rejects previously valid JSON, fixture expectation changes that implementations must follow | `X.0.0` | **minor bump** (`0.Y.0`) **and** a breaking mark in `CHANGELOG.md` |

A breaking schema change is always a major bump once the spec is at 1.0.0 or later. Before 1.0.0, the same change is a minor bump plus an explicit mark in `CHANGELOG.md` (a `### Breaking` section, or a `**BREAKING**` prefix on the entry). That mark is mandatory: a pre-1.0 minor bump without it is incomplete.

Pre-release labels (`-alpha.N`, `-beta.N`, `-rc.N`) stay on the same `MAJOR.MINOR.PATCH` triple until that triple is released. They do not replace the breaking/minor/patch decision above.

## Changelog

Every pull request that changes the contract (schema, fixtures, canonical JSON rules, or `SPEC_VERSION`) must update `CHANGELOG.md`. Follow [Keep a Changelog](https://keepachangelog.com/).

- Put new work under `[Unreleased]` while it is in flight.
- When `SPEC_VERSION` changes, move the matching entries under a heading `## [VERSION] - YYYY-MM-DD`.
- Breaking changes before 1.0.0 still appear under a minor version heading, with the breaking mark described above.

## Compatibility expectations

Implementations (`xitekit-rs`, `xitekit-php`, `xitekit-vue`) consume this repository as data: JSON Schema 2020-12 and fixtures. Which validator library each language uses is not part of this contract.

- A patch must not require implementation code changes.
- A minor must remain valid for consumers of the previous version of the same major line (or, before 1.0.0, the previous minor unless the changelog marks a break).
- A breaking change (major after 1.0.0; marked minor before 1.0.0) may require implementation updates and a new pin.

`docs/02-schema-contract.md` is a draft of the larger table/form protocol. It is not the versioned machine contract; `schema/` and `fixtures/` are.
