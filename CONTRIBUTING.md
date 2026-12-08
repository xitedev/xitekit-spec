# Contributing

## Checks

Run `npm ci`, then `npm run check:all` before every push. It needs ripgrep and `sha256sum`. It runs `npm run check` with `XK_STRICT_DATA=1`, the license, forbidden-term and link checks, the `LICENSE` checksum, the changelog guard, and gitleaks when installed. See `docs/ci.md` for the pinned Node.js version and the manual workflow.

After a schema change run `npm run fix:canonical` and `npm run gen:types`; after a change to `docs/decisions.md`, a schema or the gates run `npm run gen:agents`. Coding agents start at `AGENTS.md`.

## Changes

- One open question or decision per pull request. A decision gets the next `D` number in `docs/decisions.md`.
- A change under `schema/`, `fixtures/`, `i18n/`, `types/` or `SPEC_VERSION` needs a `CHANGELOG.md` entry; follow `docs/versioning.md` for the version bump.
- Fixtures are synthetic: use example domains (`example.com`, `example.net`, `example.test`), the phone numbers already used in `fixtures/`, and the placeholder company "Acme". No real people, companies or products.
- Every new security rule gets a required access case (`docs/fixtures.md`, "Cases") or an explicit review-only entry in `docs/security.md` §9 (Conformance), and every new contract checker gets a negative gate in `scripts/check-gates.mjs`.

## Commits

Conventional Commits in English (`feat:`, `fix:`, `docs:`, `ci:` …). No `Co-Authored-By`, `Generated-with` or similar trailers. Maintainers add an internal `XIT-NNN` id and follow the task process in `docs/backlog.md`; outside contributors need neither.

## License

Contributions are accepted under the repository's MIT license.
