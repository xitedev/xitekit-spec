# CI

`.github/workflows/ci.yml` runs only when a maintainer starts it (`workflow_dispatch`, owner 2026-12-07); it never runs on push or pull requests. `npm run check:all` (`scripts/check-all.sh`) runs the same checks locally and is the usual gate before a merge.

## Jobs

`validate` (every `check:*` with `XK_STRICT_DATA=1` on Node.js 22.23.5, licences, links, changelog guard), `license-check` (sha256 of `LICENSE`), `scrub` (`scripts/check-scrub.sh`), `gitleaks` (8.28.0, archive sha256 pinned in the workflow). The changelog guard compares the run's ref with `main`, so it means something only when the run is started on a branch; on `main` it passes trivially.

## Runner

Jobs run on the xitedev self-hosted runners: `runs-on: [self-hosted, linux, x64]`. Registering runners and changing repository or organisation settings are owner steps; workflows hold no secrets.

Rules for self-hosted runners on this public repository:

1. Ephemeral runners (one job, clean machine or container), no state between jobs.
2. Fork pull requests never run here: the workflow has no `pull_request` or `pull_request_target` trigger, and outside collaborators need approval (repository setting).
3. `permissions: contents: read`, `persist-credentials: false`, no secrets.
4. Third-party actions pinned by full commit SHA (`actions/checkout` v4.3.1, `actions/setup-node` v4.4.0); an organisation allowlist of actions is an owner setting.
5. Runner user without sudo and without the Docker socket; egress only to the hosts the jobs need: registry.npmjs.org, github.com, api.github.com, objects.githubusercontent.com and raw.githubusercontent.com (actions, Node.js manifest and gitleaks release assets), nodejs.org (Node.js fallback). Preinstalling Node.js 22.23.5 in the image removes the Node.js hosts.
6. `timeout-minutes` on every job, `concurrency` cancels a superseded run.

The runner image provides ripgrep (for `scrub`); Node.js 22.23.5 is installed by `actions/setup-node` and gitleaks by its job when missing.
