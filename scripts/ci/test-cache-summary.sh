#!/usr/bin/env bash
set -euo pipefail
script="$(dirname "${BASH_SOURCE[0]}")/cache-summary.sh"
report="$(mktemp)"
trap 'rm -f "${report}"' EXIT
export GITHUB_STEP_SUMMARY="${report}"
CACHE_HIT=true "${script}" sbt
CACHE_HIT=false "${script}" pnpm
CACHE_HIT='' "${script}" go
CACHE_HIT=untrusted "${script}" cargo
if "${script}" invalid; then exit 1; fi
diff -u - "${report}" <<'EOF'
- sbt cache: hit
- pnpm cache: no exact hit
- go cache: unknown
- cargo cache: unknown
EOF
