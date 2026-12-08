#!/bin/sh
# Local mirror of .github/workflows/ci.yml: every check, in CI order, without GitHub.
set -eu
cd "$(dirname "$0")/.."
XK_STRICT_DATA=1 npm run check
npm run check:licenses
node scripts/check-links.mjs
node scripts/gen-agents.mjs --check
sh scripts/check-scrub.sh
echo "81f528047727be46bf2654ffeb8f4cd732dd9df05375b5e145d8bedb7279bcca  LICENSE" | sha256sum -c
if git rev-parse --verify -q origin/main >/dev/null; then
  changed=$(git diff --name-only origin/main...HEAD)
  if printf '%s\n' "${changed}" | grep -Eq '^(schema/|fixtures/|i18n/|types/|SPEC_VERSION)' && ! printf '%s\n' "${changed}" | grep -qx 'CHANGELOG.md'; then
    echo "check-all: schema/, fixtures/, i18n/, types/ or SPEC_VERSION changed without CHANGELOG.md (committed changes against origin/main)" >&2
    exit 1
  fi
else
  echo "check-all: no origin/main, changelog guard skipped" >&2
fi
if command -v gitleaks >/dev/null 2>&1; then gitleaks detect --source . --redact --exit-code 1; else echo "check-all: gitleaks not installed, skipped" >&2; fi
