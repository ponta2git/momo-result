#!/usr/bin/env bash
set -euo pipefail
selector="$(dirname "${BASH_SOURCE[0]}")/image-cache-targets.sh"
check() {
  local expected="$1"
  shift
  [[ "$(printf '%s\0' "$@" | "${selector}")" == "${expected}" ]] || { echo 'Unexpected build cache targets.' >&2; exit 1; }
}
all='["runtime","worker","controlled"]'
[[ "$("${selector}" --all)" == "${all}" ]]
check '[]' docs/README.md apps/web/src/index.tsx apps/api/src/test/A.scala apps/runtime/cmd/x_test.go \
  apps/processing-worker/tests/cli.rs apps/api/src/e2e-fixture/Fixture.scala
check '["runtime"]' apps/runtime/go.mod .http4s-ref Dockerfile
check '["worker","controlled"]' apps/processing-worker/Cargo.lock
check '["controlled"]' apps/processing-worker/testdata/fixture.json
check '["runtime","controlled"]' docs/schemas/data.json
check "${all}" apps/api/src/main/A.scala apps/processing-worker/crates/ocr/src/lib.rs
check "${all}" .dockerignore
check "${all}" .github/workflows/image-cache.yml
