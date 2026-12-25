#!/usr/bin/env bash
set -euo pipefail

test_root="$(mktemp -d)"
trap 'rm -rf "${test_root}"' EXIT
runner="${test_root}/scripts/ci/worker-ignored-tests.sh"
catalog="${test_root}/scripts/ci/worker-ignored-tests.txt"
mkdir -p "${test_root}"/{scripts/ci,apps/processing-worker/testdata,_deps/momo-db/docs/examples}
cp "$(dirname "${BASH_SOURCE[0]}")/worker-ignored-tests.sh" "${runner}"
cd "${test_root}"
printf '{}\n' > apps/processing-worker/testdata/ocr-submission-v2.json
cp apps/processing-worker/testdata/ocr-submission-v2.json _deps/momo-db/docs/examples/ocr-completed-v2.json
unset MOMO_DB_MIGRATIONS_DIR
export DATABASE_URL=fixture ANALYSIS_CONTROL_SMOKE_DATABASE_URL=fixture
export PROCESSING_SCHEDULER_SMOKE_DATABASE_URL=fixture OCR_CONTROL_SMOKE_DATABASE_URL=fixture
export ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED=true

cat > cargo <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2" == 'test --manifest-path' && "$4 $5 $6 $7" == '--locked --workspace -- --ignored' ]]
shift 7
printf '%s\n' "$*" >> calls
if [[ "$*" == '--list --format terse' ]]; then
  cat discovered
  [[ "${FAIL_LIST:-}" != true ]]
else
  [[ "${FAIL_TEST:-}" != true ]]
fi
EOF
chmod +x cargo
export PATH="${test_root}:${PATH}"
cat > registered <<'EOF'
analysis a::real_postgres_1
analysis a::real_postgres_2
ocr o::real_postgres_1
measurement core::measure
e2e o::control
EOF
cat > listed <<'EOF'
core::measure: test
o::control: test
o::real_postgres_1: test
a::real_postgres_2: test
a::real_postgres_1: test
EOF
reset_fixture() {
  cp registered "${catalog}"
  cp listed discovered
  : > calls
}
reject() {
  if "${runner}" >/dev/null 2>&1 || grep -q -- '--exact' calls; then
    echo "Unsafe ignored test selection: $1" >&2
    exit 1
  fi
  reset_fixture
}

reset_fixture
"${runner}"
diff -u - calls <<'EOF'
--list --format terse
--exact --test-threads=1 a::real_postgres_1 a::real_postgres_2
--exact --test-threads=1 o::real_postgres_1
EOF
reset_fixture
"${runner}" --check
[[ "$(<calls)" == '--list --format terse' ]]
sed '1d' listed > discovered
reject 'missing measurement'
echo 'extra::test: test' >> discovered
reject 'unregistered test'
sed 's/real_postgres_2/real_postgres_renamed/' listed > discovered
reject 'renamed test'
head -1 listed >> discovered
reject 'duplicate in workspace'
echo 'ocr a::real_postgres_1' >> "${catalog}"
reject 'duplicate across suites'
sed 's/^e2e /unknown /' registered > "${catalog}"
reject 'unknown category'
sed '1s/^analysis /measurement /' registered > "${catalog}"
reject 'skipped PostgreSQL case'
sed '/^ocr /d' registered > "${catalog}"
sed '/^o::real_postgres/d' listed > discovered
reject 'empty OCR suite'
FAIL_LIST=true reject 'failed discovery with apparently valid output'
ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED=false reject 'isolation not confirmed'
OCR_CONTROL_SMOKE_DATABASE_URL=other reject 'mismatched smoke database'
if FAIL_TEST=true "${runner}" || grep -q -- '--exact .*o::real_postgres' calls; then
  echo 'Worker smoke continued after test failure.' >&2
  exit 1
fi
reset_fixture
echo 'changed' >> _deps/momo-db/docs/examples/ocr-completed-v2.json
reject 'mismatched OCR contract'
