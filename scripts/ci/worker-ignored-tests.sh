#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --check ) ]]; then
  echo 'Usage: worker-ignored-tests.sh [--check]' >&2
  exit 1
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
worker="${repo_root}/apps/processing-worker"
analysis=()
ocr=()
catalog=()
while read -r suite name extra; do
  if [[ ! "${name}" =~ ^[[:alnum:]_:]+$ || -n "${extra}" ]]; then
    echo 'Expected one exact Rust test name per catalog entry.' >&2
    exit 1
  fi
  case "${suite}:${name}" in
    analysis:*::real_postgres_*) analysis+=("${name}") ;;
    ocr:*::real_postgres_*) ocr+=("${name}") ;;
    *::real_postgres_*) echo 'Unclassified PostgreSQL test.' >&2; exit 1 ;;
    e2e:* | measurement:*) ;;
    *) echo 'Unclassified ignored Worker test.' >&2; exit 1 ;;
  esac
  catalog+=("${name}")
done < "${repo_root}/scripts/ci/worker-ignored-tests.txt"

# An empty filter would execute every ignored test, including the E2E process.
if [[ ${#analysis[@]} -eq 0 || ${#ocr[@]} -eq 0 ]]; then
  echo 'Both PostgreSQL suites require named tests.' >&2
  exit 1
fi
expected="$(printf '%s: test\n' "${catalog[@]}" | LC_ALL=C sort)"
if [[ -n "$(LC_ALL=C uniq -d <<< "${expected}")" ]]; then
  echo 'Duplicate ignored Worker test in the catalog.' >&2
  exit 1
fi

# List and execute the same targets. Include sibling crates and integration tests
# so an ignored test outside the Worker library cannot silently escape review.
ignored=(cargo test --manifest-path "${worker}/Cargo.toml" --locked --workspace -- --ignored)
actual="$("${ignored[@]}" --list --format terse | LC_ALL=C sort)"
if ! diff -u <(printf '%s\n' "${expected}") <(printf '%s\n' "${actual}"); then
  echo 'Ignored Worker tests differ from the catalog.' >&2
  exit 1
fi
if [[ "${1:-}" == --check ]]; then exit 0; fi

if [[ "${ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED:-}" != true ||
      -z "${DATABASE_URL:-}" ||
      "${DATABASE_URL}" != "${ANALYSIS_CONTROL_SMOKE_DATABASE_URL:-}" ||
      "${DATABASE_URL}" != "${PROCESSING_SCHEDULER_SMOKE_DATABASE_URL:-}" ||
      "${DATABASE_URL}" != "${OCR_CONTROL_SMOKE_DATABASE_URL:-}" ]]; then
  echo 'All Worker smoke tests must use the same explicitly isolated database.' >&2
  exit 1
fi
migrations_dir="${MOMO_DB_MIGRATIONS_DIR:-${repo_root}/_deps/momo-db/drizzle}"
shared_fixture="${migrations_dir%/drizzle}/docs/examples/ocr-completed-v2.json"
if ! cmp -s "${shared_fixture}" "${worker}/testdata/ocr-submission-v2.json"; then
  echo 'OCR v2 producer fixture must match the momo-db shared wire contract.' >&2
  exit 1
fi

# Keep shared release and job-lease fixtures serial within each suite.
"${ignored[@]}" --exact --test-threads=1 "${analysis[@]}"
"${ignored[@]}" --exact --test-threads=1 "${ocr[@]}"
