# AGENTS.md — xitekit-spec

Instructions for coding agents working in this repository. Humans: see `README.md` and `CONTRIBUTING.md`.

## What this repository is

The language-neutral contract of xitekit, a toolkit for server-driven admin and client-cabinet UIs: tables, forms, dashboards, detail pages and auth pages. A backend (xitekit-rs, later xitekit-php) builds JSON payloads, and a renderer (xitekit-vue) draws them. This repository holds only:

- JSON Schemas (`schema/`);
- fixtures that every package must accept or reject (`fixtures/`);
- shared dictionaries (`i18n/`);
- generated TypeScript types (`types/`);
- the decisions behind them (`docs/decisions.md`);
- the Node scripts that check all of the above (`scripts/`).

It has no runtime code. Packages pin a released `SPEC_VERSION` and vendor the fixtures.

Status: alpha, pre-1.0. Every change to `schema/` or `fixtures/` after a pushed version needs a new pre-release version (D118: a published `$id` never changes meaning).

## Map

| Path | What |
| --- | --- |
| `schema/*.schema.json` | the machine contract (JSON Schema 2020-12); closed objects, `$id` carries the version |
| `fixtures/<schema>/{valid,invalid}/`, `fixtures/<schema>/defs/<def>/` | unit fixtures; the path says whether they must pass |
| `fixtures/access/<case>/` | scenario cases run against a real backend per actor (`docs/fixtures.md`) |
| `fixtures/{search,money,phone,mask,widget-query,head,csp,cookies}/` | codec and rule vectors (`case.json` with `vectors`) |
| `i18n/en.json`, `i18n/uk.json` | shared dictionaries; `en` is the key set (D129: only en and uk) |
| `types/index.d.ts` | generated from `schema/` by `npm run gen:types`; never edit by hand |
| `docs/decisions.md` | numbered decisions D14+; the reason behind every rule, and the open questions |
| `docs/security.md` | the security model and what is machine-checked versus review-only |
| `docs/fixtures.md` | fixture layout and the case DSL |
| `docs/dashboard.md`, `docs/detail.md`, `docs/columns.md` | page kinds and columns in prose |
| `docs/versioning.md` | semver rules for the contract |
| `docs/backlog.md`, `docs/v1-readiness.md` | planned work and what 1.0 still needs |
| `docs/02-schema-contract.md` | historical protocol draft; the machine contract is `schema/` plus `fixtures/` |
| `docs/agents/` | agent guides: contract map, how-tos, commands, security checklist |
| `scripts/` | the checks (`docs/agents/commands.md`) |
| `CHANGELOG.md`, `SPEC_VERSION` | release notes and the current version |

## Commands

Node.js 22.13 or later. Install with `npm ci`.

- `npm run check`: schema, canonical JSON, version, cases, vectors, i18n, types and gates. The full run takes several minutes, mostly in `check:gates`. Give it a timeout of 10 minutes, or run it in the background.
- `npm run check:links`, `npm run check:agents`, `sh scripts/check-scrub.sh`: run all three before every push. They are not part of `npm run check`.
- `npm run check:all`: everything, the local mirror of CI.
- `npm run fix:canonical`: run after editing any JSON fixture or dictionary.
- `npm run gen:types`: run after any schema change.
- `npm run gen:agents`: run after editing `docs/decisions.md`, schemas or gates.

Each check is explained, with the meaning of its failures, in `docs/agents/commands.md`.

## Rules

- **Decisions first.** A new rule gets the next `D` number in `docs/decisions.md`, with these parts:
  - context;
  - numbered items;
  - **Security**;
  - "Not yet checked";
  - "Behaviour to adopt".

  One decision or open question per change. Never renumber decisions or the sections of `docs/02-schema-contract.md`: schemas, cases and other repositories cite them.
- **Version and changelog.** A change under `schema/`, `fixtures/`, `i18n/`, `types/` or `SPEC_VERSION` needs a `CHANGELOG.md` entry and a new pre-release version (see "Version bump").
- **Security.**
  - Every new security rule gets a required access case or an explicit review-only entry in `docs/security.md`.
  - Every new checker gets a negative gate in `scripts/check-gates.mjs` (see `docs/agents/security-checklist.md`).
- **Closed objects.** Schemas use `additionalProperties: false` or `unevaluatedProperties: false`. A new key must be added to the schema, the fixtures and `types/`.
- **Links.** URLs on the wire are local hrefs (`common.schema.json#/$defs/localHref`), except where a decision allows otherwise.
- **Safe-integer keys.** Record keys are strings or safe integers (D57).
- **Unique names.** Field, column, filter and command names are unique within their scope (D28).
- **Canonical JSON.** Fixtures and dictionaries are canonical JSON (`docs/canonical-json.md`). Run `npm run fix:canonical`; never format them by hand.
- **Synthetic data.**
  - Use example domains (`example.com`, `example.net`, `example.test`) and the company "Acme".
  - No real people, companies, products or private project names.
  - `scripts/check-scrub.sh` must pass.
- **Commits.**
  - Conventional Commits, in English.
  - No `Co-Authored-By`, `Generated-with` or AI trailers.
  - Name the reviews you ran in the commit body.

## Version bump

Do the bump after the schema and fixture edits and before generating files, because it rewrites every schema `$id`:

```sh
old=$(cat SPEC_VERSION); new="${old%.*}.$(( ${old##*.} + 1 ))"
sed -i "s/$(printf '%s' "$old" | sed 's/\./\\./g')/$new/g" SPEC_VERSION package.json package-lock.json schema/*.json README.md docs/versioning.md
npm run gen:types && npm run fix:canonical && npm run gen:agents
```

Then add `## [<new>] - <YYYY-MM-DD>` at the top of `CHANGELOG.md`, with these parts:

- one line on the kind of change: Patch, Minor or breaking;
- one bullet per decision, starting with `**D<n>:**`.

`check:version` requires the heading.

The sed also rewrites any "<old> or later" text that should stay as it was. Check for it with `git diff`.

## Traps

- **Gate string replacements.** `scripts/check-gates.mjs` edits a temporary copy of the repository and expects a check to fail. Some gates replace exact lines of `scripts/validate.mjs` and `scripts/lib.mjs`:
  - keep those lines unchanged;
  - never put their text earlier in the file.
- **Unique gate constants.** `check-gates.mjs` is one module, so its `const` names must stay unique.
- **Step lists.**
  - In an access case, `request.json` and every `expected.<actor>.protocol.json` list the same step ids in the same order.
  - Adding or dropping a step means editing all of them.
- **Case files.** `request.json` and the expected files have no `$v`. `case.json` and `input.json` have `$v: 1`; `actor.json` has none.
- **Step time.** A request step's `at` is at most 7 days (604800 s).
- **`types/` drift.**
  - `npm run check:types` fails when `types/` is stale.
  - An `allOf` on a `$def` can break the generated closure. Prefer a check in `scripts/lib.mjs`.
- **Unchecked paths.** `check:links` checks backticked repository paths in the Markdown files. A removed file that the docs still name fails it.

## Never

- Commit secrets, tokens or real personal data (fixtures carry synthetic test material only).
- Edit `types/index.d.ts` or `docs/agents/contract-map.md` by hand.
- Change the meaning of a released `$id`, or reuse a decision number.
- Write migration guides (none before 1.0).
- Publish packages, push tags or create releases.

## Where to start

- To add a field type, filter type or widget: `docs/agents/howto-add-field.md`, `docs/agents/howto-add-filter.md`, `docs/agents/howto-add-widget.md`.
- To find which schema and fixtures carry a decision: `docs/agents/contract-map.md`.
- For any security-relevant change: `docs/agents/security-checklist.md`.
