# xitekit-spec

The contract of [xitekit](docs/overview.md), a toolkit for server-driven admin and client-cabinet interfaces: JSON Schemas, conformance fixtures and access cases for tables, forms, dashboards, detail and auth pages. No runtime code.

Stable, 1.x (`SPEC_VERSION` is `1.11.0`): within 1.x a minor only adds, so JSON valid under 1.N stays valid ([`docs/versioning.md`](docs/versioning.md)). The released schemas are served at their `$id`, one directory per release: https://xitedev.github.io/xitekit-spec/1.0.0/.

## The parts of xitekit

- **xitekit-spec** (this repository): what may travel between server and browser, and what a backend must check.
- **[xitekit-rs](https://github.com/xitedev/xitekit-rs)**: builds pages on the server (Laravel for Rust). [xitekit-php](https://github.com/xitedev/xitekit-php) is deferred.
- **[xitekit-vue](https://github.com/xitedev/xitekit-vue)**: draws them (Vue 3, Inertia, Nuxt UI).

Which package version speaks which spec version is in each package's own docs. Start with [How xitekit works](docs/overview.md).

## What is here

- `schema/`: JSON Schema 2020-12, the machine contract
- `fixtures/`: payloads every package must accept or reject, access cases per actor, and codec vectors
- `i18n/`: shared dictionaries (`en`, `uk`)
- `types/index.d.ts`: TypeScript types generated from the schemas
- `docs/`: decisions, the security model and the page kinds in prose ([index](docs/README.md))

## Check it

Node.js 22.13 or later:

```sh
npm ci
npm run check
```

What each check verifies: [`docs/checks.md`](docs/checks.md).

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) has the rules for changes, fixtures and commits; coding agents start at [`AGENTS.md`](AGENTS.md). Report vulnerabilities privately ([`SECURITY.md`](SECURITY.md)).

License: MIT.
