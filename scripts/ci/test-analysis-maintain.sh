#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
task_tmp="$(mktemp -d)"
trap 'rm -rf "${task_tmp}"' EXIT
mkdir -p "${task_tmp}/bin" "${task_tmp}/repo/scripts/ci" "${task_tmp}/repo/scripts/ops"
cp "${repo_root}/scripts/ops/analysis-maintain.sh" "${task_tmp}/repo/scripts/ops/"
cp "${repo_root}/scripts/ci/"{classify-git-range,classify-changes,ci-tool}.sh "${task_tmp}/repo/scripts/ci/"
export TEST_STATE="${task_tmp}" PATH="${task_tmp}/bin:${PATH}"
export ANALYSIS_WAIT_SECONDS=3 ANALYSIS_POLL_SECONDS=1 RUNTIME_FLY_API_TOKEN=test-fixture
export GITHUB_EVENT_NAME=workflow_dispatch GITHUB_OUTPUT="${task_tmp}/outputs"
unset EXPECTED_RELEASE_SHA EXPECTED_RUNTIME_REF EXPECTED_WORKER_REF EXPECTED_WORKER_GENERATION
cat > "${task_tmp}/bin/git" <<'MOCK'
#!/usr/bin/env bash
case "$1" in
  rev-parse)
    sha=2
    if [[ "$2" == FETCH_HEAD && -f "${TEST_STATE}/calls" && "${DRIFT:-}" == master ]]; then sha=3; fi
    printf '%040d\n' "${sha}" ;;
  fetch) if [[ "${DRIFT:-}" == unavailable ]]; then echo 'must-not-appear' >&2; exit 1; fi ;;
  diff)
    [[ "$*" == *'apps/web/**'* && "$*" == *'apps/edge/**'* ]] || exit 1
    [[ ! -f "${TEST_STATE}/newer" ]] || printf 'apps/processing-worker/src/cli.rs\0' ;;
  merge-base|cat-file) ;;
  *) exit 1 ;;
esac
exit 0
MOCK
cat > "${task_tmp}/bin/flyctl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'machine list')
    generation=1
    reader=1
    if [[ -f "${TEST_STATE}/calls" ]]; then
      case "${DRIFT:-}" in
        generation) generation=2 ;;
        reader) reader=2 ;;
      esac
    fi
    if [[ "$*" == *'--app momo-result --json'* ]]; then
      if [[ -f "${TEST_STATE}/extra-reader" ]]; then echo '[{},{}]'; exit 0; fi
      printf '[{"id":"abc987","state":"started","config":{"image":"registry.fly.io/momo-result@sha256:%064d"}}]\n' "${reader}"
      exit 0
    fi
    machine_id=abc123
    [[ ! -f "${TEST_STATE}/changed" || ! -f "${TEST_STATE}/calls" ]] || machine_id=def456
    printf '{"id":"%s","state":"started","config":{"image":"registry.fly.io/momo-result-analysis@sha256:%064d","env":{"MOMO_ANALYSIS_CONFIG_VERSION":"series-analysis-v1-%040d","MOMO_ANALYSIS_PUBLICATION_MODE":"enabled","MOMO_OCR_V2_CONSUMER_MODE":"enabled"}}}\n' "${machine_id}" 1 "${generation}" | jq -s .
    ;;
  'ssh console')
    if [[ "$*" == *'analysis-attest' || "$*" == *'analysis-attest --active' ]]; then
      [[ ! -f "${TEST_STATE}/no-reader-proof" ]] || exit 1
      [[ "$*" != *'--active' || ! -f "${TEST_STATE}/inactive-reader" ]] || exit 1
      echo 11111111-1111-1111-1111-111111111111; exit 0
    fi
    if [[ "$*" == *'release-attest' || "$*" == *'release-attest --active' ]]; then echo worker-1@algorithm@1@contract; exit 0; fi
    printf '%s\n' "$*" >> "${TEST_STATE}/calls"
    count="$(wc -l < "${TEST_STATE}/calls" | tr -d ' ')"
    cat "${TEST_STATE}/response-${count}"
    if [[ "${DRIFT:-}" == failed-command ]]; then exit 1; fi
    ;;
  *) exit 1 ;;
esac
MOCK
# The observation sequence is deterministic. Exercise the poll path without waiting.
cat > "${task_tmp}/bin/sleep" <<'MOCK'
#!/usr/bin/env bash
[[ "$1" == 1 ]]
MOCK
chmod +x "${task_tmp}/bin/"*
report() {
  local status="$2" reason="${3:-existing_operation}" action=resume plan="" target="${4:-1}" done_count=0
  case "${status}" in
    not_needed) action=none; reason=already_current; target=0 ;;
    planned) reason=release_update_required ;;
    complete) done_count="${target}" ;;
  esac
  if [[ "${status}" == planned || "${reason}" == operation_accepted ]]; then
    action=algorithm_update
    plan="sha256:$(printf 'a%.0s' {1..64})"
  fi
  jq -n --arg status "${status}" --arg reason "${reason}" --arg action "${action}" \
    --arg plan "${plan}" --argjson target "${target}" --argjson completed "${done_count}" \
    '{schemaVersion:1,status:$status,action:$action,reason:$reason,
      planDigest:$plan,targetCount:$target,completedCount:$completed,failedCount:0,
      privateData:"must-not-appear"}' > "${task_tmp}/response-$1"
}
reset_case() { rm -f "${task_tmp}/calls" "${task_tmp}/changed" "${task_tmp}/newer" "${task_tmp}/extra-reader" "${task_tmp}/no-reader-proof" "${task_tmp}/inactive-reader"; }
run_case() {
  local result=0
  : > "${GITHUB_OUTPUT}"
  "${task_tmp}/repo/scripts/ops/analysis-maintain.sh" "$@" > "${task_tmp}/output" 2>&1 || result=$?
  if grep -qF must-not-appear "${task_tmp}/output"; then echo 'Raw response leaked.' >&2; exit 1; fi
  if [[ "${result}" != 0 || "${GITHUB_EVENT_NAME}" != push ]]; then
    if [[ -s "${GITHUB_OUTPUT}" ]]; then echo 'Unexpected release output.' >&2; exit 1; fi
  fi
  return "${result}"
}
expect_calls() { test "$(wc -l < "${task_tmp}/calls" | tr -d ' ')" = "$1"; }
report 1 not_needed
for timeout in 08 010; do
  reset_case
  exit_status=0
  ANALYSIS_WAIT_SECONDS="${timeout}" run_case auto || exit_status=$?
  [[ "${exit_status}" == 2 ]] || { echo 'Noncanonical timeouts must fail validation.' >&2; exit 1; }
  test ! -f "${task_tmp}/calls"
done
for rejected in extra-reader no-reader-proof; do
  reset_case
  : > "${task_tmp}/${rejected}"
  if run_case auto; then echo 'An unidentified or unreachable reader must prevent release.' >&2; exit 1; fi
  test ! -f "${task_tmp}/calls"
done
reset_case
run_case auto
expect_calls 1
grep -qF 'MOMO_RELEASE_READER_ATTESTATION=11111111-1111-1111-1111-111111111111 MOMO_RELEASE_WORKER_ATTESTATION=worker-1@algorithm@1@contract' "${task_tmp}/calls"
for operation in promote backfill; do
  reset_case
  run_case "${operation}"
  expect_calls 1
  grep -Fq -- "--operation ${operation} " "${task_tmp}/calls"
done
reset_case
: > "${task_tmp}/inactive-reader"
if run_case auto; then echo 'A non-serving candidate must prevent release completion.' >&2; exit 1; fi
expect_calls 1
reset_case
report 1 planned
run_case check
expect_calls 1
if grep -qF -- --apply "${task_tmp}/calls"; then exit 1; fi
reset_case
report 1 planned
jq '.planDigest = ""' "${task_tmp}/response-1" > "${task_tmp}/missing-plan.json"
mv "${task_tmp}/missing-plan.json" "${task_tmp}/response-1"
if run_case auto; then echo 'A planned operation without its inspected digest must fail.' >&2; exit 1; fi
expect_calls 1
if grep -qF -- --apply "${task_tmp}/calls"; then exit 1; fi
reset_case
report 1 planned
report 2 running operation_accepted
report 3 complete
run_case auto
expect_calls 3
grep -qE -- '--apply --expected-plan sha256:a{64}' "${task_tmp}/calls"
reset_case
report 1 planned
report 2 attention_required plan_changed_run_check_again
printf '%s\n' '{"timestamp":"fixture","fields":{"event":"analysis_command_failed"}}' >> "${task_tmp}/response-2"
if run_case auto; then echo 'A changed plan must fail.' >&2; exit 1; fi
expect_calls 2
grep -qF plan_changed_run_check_again "${task_tmp}/repo/analysis-production-artifact/operation-report.json"
if grep -qF analysis_command_failed "${task_tmp}/repo/analysis-production-artifact/operation-report.json"; then exit 1; fi
reset_case
report 1 running
report 2 running
if ANALYSIS_WAIT_SECONDS=0 run_case auto; then echo 'Pending work must not pass the release gate.' >&2; exit 1; fi
expect_calls 2
grep -qF 'still running' "${task_tmp}/output"
reset_case
report 1 planned
: > "${task_tmp}/changed"
if run_case auto; then echo 'A changed machine must fail before apply.' >&2; exit 1; fi
expect_calls 1
reset_case
: > "${task_tmp}/newer"
if run_case auto; then echo 'An outdated worker must not promote.' >&2; exit 1; fi
test ! -f "${task_tmp}/calls"
reset_case
report 1 not_needed
cat "${task_tmp}/response-1" >> "${task_tmp}/response-2"
cp "${task_tmp}/response-2" "${task_tmp}/response-1"
if run_case auto; then echo 'Multiple reports must not pass.' >&2; exit 1; fi
reset_case
printf 'not JSON\n' > "${task_tmp}/response-1"
if run_case auto; then echo 'Malformed reports must fail.' >&2; exit 1; fi
expect_calls 1

# Production resumes the verified generation from the same release. The
# Worker may have been reused from an earlier commit in master history.
export GITHUB_EVENT_NAME=push
reset_case
report 1 not_needed
if run_case auto; then echo 'A push without deployment outputs must fail.' >&2; exit 1; fi
export EXPECTED_RELEASE_SHA EXPECTED_WORKER_GENERATION EXPECTED_RUNTIME_REF EXPECTED_WORKER_REF
printf -v EXPECTED_RELEASE_SHA '%040d' 2
printf -v EXPECTED_WORKER_GENERATION '%040d' 1
printf -v EXPECTED_RUNTIME_REF 'registry.fly.io/momo-result@sha256:%064d' 1
printf -v EXPECTED_WORKER_REF 'registry.fly.io/momo-result-analysis@sha256:%064d' 1
if EXPECTED_WORKER_GENERATION="" run_case auto ||
  EXPECTED_RELEASE_SHA="${EXPECTED_WORKER_GENERATION}" run_case auto ||
  EXPECTED_WORKER_GENERATION="${EXPECTED_RELEASE_SHA}" run_case auto ||
  EXPECTED_RUNTIME_REF="${EXPECTED_RUNTIME_REF%?}2" run_case auto ||
  EXPECTED_WORKER_REF="${EXPECTED_WORKER_REF%?}2" run_case auto ||
  DRIFT=unavailable run_case auto || run_case check; then
  echo 'Unverified or incomplete inputs must fail before inspection.' >&2; exit 1
fi
test ! -f "${task_tmp}/calls"
run_case auto
expect_calls 1
grep -Fq -- "--release-id ${EXPECTED_WORKER_GENERATION}" "${task_tmp}/calls"
[[ "$(cat "${GITHUB_OUTPUT}")" == terminal=not_needed ]]

for drift in reader generation master failed-command; do
  reset_case
  if DRIFT="${drift}" run_case auto; then echo "Unexpected success after ${drift}." >&2; exit 1; fi
  expect_calls 1
done
reset_case
report 1 planned
if DRIFT=master run_case auto; then echo 'A new release must prevent apply.' >&2; exit 1; fi
expect_calls 1

# Applying an empty plan acknowledges acceptance. Re-read under the same
# operation key to audit the committed state before emitting any result.
reset_case
report 1 planned release_update_required 0
report 2 complete operation_accepted 0
report 3 complete existing_operation 0
run_case auto
expect_calls 3
[[ "$(grep -c -- --apply "${task_tmp}/calls")" == 1 ]]
[[ "$(tail -n 1 "${task_tmp}/calls")" != *--apply* ]]
[[ "$(cat "${GITHUB_OUTPUT}")" == terminal=complete ]]
reset_case
report 3 attention_required release_integrity_audit_failed 0
if run_case auto; then echo 'Failed post-apply audit passed.' >&2; exit 1; fi
expect_calls 3
reset_case
report 3 complete operation_accepted 0
if run_case auto; then echo 'An acceptance was mistaken for an audit.' >&2; exit 1; fi
expect_calls 3
reset_case
jq '.planDigest = ("sha256:" + ("b" * 64))' "${task_tmp}/response-2" > "${task_tmp}/wrong-plan"
mv "${task_tmp}/wrong-plan" "${task_tmp}/response-2"
if run_case auto; then echo 'Accepted a different plan.' >&2; exit 1; fi
expect_calls 2

reset_case
report 1 running
report 2 running
report 3 complete
run_case auto
expect_calls 3
if grep -qF -- --expected-plan "${task_tmp}/calls"; then exit 1; fi
[[ "$(cat "${GITHUB_OUTPUT}")" == terminal=complete ]]
printf 'Analysis maintenance orchestration tests passed.\n'
