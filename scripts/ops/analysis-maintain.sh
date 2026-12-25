#!/usr/bin/env bash
# Runs only on the deployed generation; the workflow supplies the approval and lock.
set -euo pipefail
operation="${1:-auto}"
[[ "$#" -le 1 ]] || exit 2
case "${operation}" in auto|promote|backfill|check) ;; *) echo 'Use auto, promote, backfill, or check.' >&2; exit 2 ;; esac
: "${ANALYSIS_APP:=momo-result-analysis}"
: "${RUNTIME_APP:=momo-result}"
: "${RUNTIME_FLY_API_TOKEN:?The runtime machine must be attested before release inspection.}"
: "${ANALYSIS_WAIT_SECONDS:=1800}"
: "${ANALYSIS_POLL_SECONDS:=15}"
# Bash arithmetic treats leading zeroes as octal. Reject them before inspection
# or apply so an invalid timeout cannot fail only after maintenance has started.
[[ "${ANALYSIS_WAIT_SECONDS}" =~ ^(0|[1-9][0-9]*)$ && "${ANALYSIS_POLL_SECONDS}" =~ ^[1-9][0-9]*$ ]] || exit 2
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/../.." && pwd)"
cd "${repo_root}"
report_dir=analysis-production-artifact
mkdir -p "${report_dir}"
task_tmp="$(mktemp -d)"
trap 'rm -rf "${task_tmp}"' EXIT

# Keep provider responses and stderr private. Only the allowlisted report is evidence.
fail() { echo "::error::$1" >&2; exit 1; }

# Manual maintenance is independent of a release. Never let a missing or
# partially populated deployment output fall back to that mode.
automatic=false
if [[ "${GITHUB_EVENT_NAME:-}" == push ||
      -n "${EXPECTED_RELEASE_SHA+x}${EXPECTED_RUNTIME_REF+x}${EXPECTED_WORKER_REF+x}${EXPECTED_WORKER_GENERATION+x}" ]]; then
  automatic=true
  [[ "${operation}" == auto && -n "${GITHUB_OUTPUT:-}" &&
     "${EXPECTED_RELEASE_SHA:-}" =~ ^[0-9a-f]{40}$ &&
     "${EXPECTED_WORKER_GENERATION:-}" =~ ^[0-9a-f]{40}$ &&
     -n "${EXPECTED_RUNTIME_REF:-}" && -n "${EXPECTED_WORKER_REF:-}" ]] ||
    fail 'Automatic maintenance requires the complete verified deployment.'
  [[ "$(git rev-parse HEAD)" == "${EXPECTED_RELEASE_SHA}" ]] ||
    fail 'The checkout does not match the deployment.'
fi

read_master() {
  GIT_TERMINAL_PROMPT=0 git fetch --quiet --no-tags origin refs/heads/master 2> "${task_tmp}/error" ||
    fail 'Unable to verify the current release.'
  master_sha="$(git rev-parse FETCH_HEAD)"
  if [[ "${automatic}" == true && "${master_sha}" != "${EXPECTED_RELEASE_SHA}" ]]; then
    fail 'The current release has changed.'
  fi
}

read_machine() {
  flyctl machine list --app "${ANALYSIS_APP}" --json 2> "${task_tmp}/error" |
    "${script_dir}/../ci/ci-tool.sh" analysis-machine-identity
}
read_reader_machine() {
  local state image id
  state="$(FLY_API_TOKEN="${RUNTIME_FLY_API_TOKEN}" flyctl machine list --app "${RUNTIME_APP}" --json 2> "${task_tmp}/error")" || return 1
  if [[ "${automatic}" == true ]]; then
    image="${EXPECTED_RUNTIME_REF}"
  else
    image="$(jq -er 'if length == 1 then .[0].config.image else empty end' <<< "${state}")" || return 1
  fi
  id="$(scripts/ci/ci-tool.sh runtime-machine-id "${image}" <<< "${state}")" || return 1
  printf '%s\t%s\n' "${id}" "${image}"
}
read_master
reader_identity="$(read_reader_machine)" || fail 'Exactly one started immutable API reader is required.'
IFS=$'\t' read -r reader_machine _ <<< "${reader_identity}"
identity="$(read_machine)" || fail 'Worker identity is unavailable; verify the deployment before retrying.'
IFS=$'\t' read -r machine_id image_ref config_version <<< "${identity}"
release_id="${config_version#series-analysis-v1-}"
# An unchanged Worker keeps its original operation key, even on a newer release.
if [[ "${automatic}" == true ]]; then
  [[ "${image_ref}" == "${EXPECTED_WORKER_REF}" && "${release_id}" == "${EXPECTED_WORKER_GENERATION}" ]] ||
    fail 'The deployed Worker does not match the verified image and generation.'
fi
git merge-base --is-ancestor "${release_id}" "${master_sha}" || fail 'Worker generation is outside current master history.'
scope="$(scripts/ci/classify-git-range.sh --worker "${release_id}" "${master_sha}")"
[[ "$(sed -n 's/^analysis_image=//p' <<< "${scope}")" == false ]] || fail 'A newer worker release must be deployed before maintenance.'

requested_operation="${operation}"
[[ "${operation}" != check ]] || requested_operation=auto
attest_fleet() {
  local observed_worker observed_reader mode="${1:-}"
  observed_worker="$(read_machine)" || fail 'Worker identity could not be rechecked.'
  observed_reader="$(read_reader_machine)" || fail 'API reader identity could not be rechecked.'
  [[ "${observed_worker}" == "${identity}" && "${observed_reader}" == "${reader_identity}" ]] || fail 'The serving fleet changed during maintenance.'
  reader_proof="$(FLY_API_TOKEN="${RUNTIME_FLY_API_TOKEN}" flyctl ssh console --app "${RUNTIME_APP}" --machine "${reader_machine}" --pty=false --quiet \
    --command "/opt/momo-result/bin/momo-runtime-tool analysis-attest${mode:+ ${mode}}" 2> "${task_tmp}/error")" || fail 'The resident API failed to attest.'
  worker_proof="$(flyctl ssh console --app "${ANALYSIS_APP}" --machine "${machine_id}" --pty=false --quiet \
    --command "/usr/local/bin/momo-analysis release-attest${mode:+ ${mode}}" 2> "${task_tmp}/error")" || fail 'The resident worker failed to attest.'
  [[ "${reader_proof}" =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ && "${worker_proof}" =~ ^[a-zA-Z0-9@._-]{1,255}$ ]] || fail 'Invalid fleet attestation.'
}
invoke() {
  local exit_status=0 command report_state inspected_plan="${plan:-}"
  local state_args=(analysis-report-state "${report_dir}/operation-report.json")
  if [[ -n "$1" ]]; then
    if [[ "${automatic}" == true ]]; then read_master; fi
    state_args+=(--applied)
  fi
  attest_fleet
  command="env MOMO_LOG_FORMAT=json MOMO_RELEASE_READER_ATTESTATION=${reader_proof} MOMO_RELEASE_WORKER_ATTESTATION=${worker_proof} /usr/local/bin/momo-analysis bootstrap -- release-reconcile --operation ${requested_operation} --release-id ${release_id}"
  flyctl ssh console --app "${ANALYSIS_APP}" --machine "${machine_id}" --pty=false --quiet \
    --command "${command}$1" > "${task_tmp}/raw.json" 2> "${task_tmp}/error" || exit_status=$?
  "${script_dir}/../ci/ci-tool.sh" analysis-report --from-log "${task_tmp}/raw.json" \
    "${report_dir}/operation-report.json" || fail 'Analysis inspection failed; no valid maintenance report was returned.'
  report_state="$("${script_dir}/../ci/ci-tool.sh" "${state_args[@]}")"
  IFS=$'\t' read -r status plan <<< "${report_state}"
  [[ "${exit_status}" == 0 || "${status}" == attention_required ]] || fail 'Analysis command failed; inspect deployment health before retrying.'
  if [[ -n "$1" && "${status}" != attention_required && -n "${plan}" && "${plan}" != "${inspected_plan}" ]]; then
    fail 'The accepted operation does not match the inspected plan.'
  fi
  cat "${report_dir}/operation-report.json"
}
invoke ''
if [[ "${operation}" == check ]]; then
  [[ "${status}" != attention_required ]] || exit 1
  exit 0
fi
if [[ "${status}" == planned || "${status}" == running ]]; then
  invoke " --apply${plan:+ --expected-plan ${plan}}"
  # Zero-target acceptance can return complete before the integrity audit.
  # Only a subsequent read-only observation can establish a terminal result.
  if [[ "${status}" == complete || "${status}" == not_needed ]]; then invoke ''; fi
fi
# Wake newly admitted processing before waiting for campaign targets.
if [[ "${status}" == running ]]; then attest_fleet --active; fi
deadline=$((SECONDS + ANALYSIS_WAIT_SECONDS))
while [[ "${status}" == running ]]; do
  if (( SECONDS >= deadline )); then
    fail 'Analysis is still running. Resume checking the existing operation after it advances.'
  fi
  sleep "${ANALYSIS_POLL_SECONDS}"
  invoke ''
done
case "${status}" in
  not_needed|complete)
    attest_fleet --active
    if [[ "${automatic}" == true ]]; then
      read_master
      printf 'terminal=%s\n' "${status}" >> "${GITHUB_OUTPUT}"
    fi
    ;;
  attention_required) fail 'Analysis needs attention. Resolve the issue in operation-report.json before retrying.' ;;
  *) fail 'Analysis returned an unexpected state.' ;;
esac
