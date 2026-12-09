# CI

`.github/workflows/ci.yml` runs only when a maintainer starts it (`workflow_dispatch`, owner 2026-12-07); it never runs on push or pull requests. `npm run check:all` (`scripts/check-all.sh`) runs the same checks locally and is the usual gate before a merge.

## Jobs

`validate` (every `check:*` with `XK_STRICT_DATA=1` on Node.js 22.23.5, licences, links, changelog guard), `license-check` (sha256 of `LICENSE`), `scrub` (`scripts/check-scrub.sh`), `gitleaks` (8.28.0, archive sha256 pinned in the workflow). The changelog guard compares the run's ref with `main`, so it means something only when the run is started on a branch; on `main` it passes trivially.

## Runner

Jobs run on the xitedev self-hosted runners (`runs-on: [self-hosted, linux, x64]`), each inside the same container image, the official `node:22.23.5-bookworm` pinned by digest in the workflow. No tool comes from the host: Node.js (asserted with its ICU and CLDR versions), git and curl are in the image, ripgrep and gitleaks are downloaded by their jobs with a pinned sha256, and the container is removed after the job. The workspace, the runner's temp directory (the job's `HOME`, with the npm cache) and the action cache are host bind mounts, so rule 1 (ephemeral runners) still matters. Jobs run as root in the container with most capabilities dropped and `no-new-privileges`. Registering runners and changing repository or organisation settings are owner steps; workflows hold no secrets.

Rules for self-hosted runners on this public repository:

1. Ephemeral runners (one job, clean machine or container), no state between jobs.
2. Fork pull requests never run here: the workflow has no `pull_request` or `pull_request_target` trigger, and outside collaborators need approval (repository setting).
3. `permissions: contents: read`, `persist-credentials: false`, no secrets.
4. Third-party actions pinned by full commit SHA (`actions/checkout` v4.3.1) and the container image by digest; an organisation allowlist of actions is an owner setting.
5. Docker on the runner host (`container:` jobs need it). The runner mounts the Docker socket into every job container, so a job can control the host's Docker: only maintainers start runs (rule 2), and the owner should run the runner with rootless Docker or one throwaway VM per job. The runner user has no sudo. Egress only to the hosts the jobs need: the Docker Hub registry (registry-1.docker.io, auth.docker.io, production.cloudflare.docker.com), registry.npmjs.org, github.com, api.github.com, objects.githubusercontent.com, release-assets.githubusercontent.com and codeload.github.com (actions, ripgrep and gitleaks release assets).
6. `timeout-minutes` on every job, `concurrency` cancels a superseded run.

The host needs only the runner and Docker. To move to another Node.js release, change the image tag and digest together and re-record the format vectors if ICU or CLDR changed.
