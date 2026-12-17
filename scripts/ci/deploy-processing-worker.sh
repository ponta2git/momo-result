#!/usr/bin/env bash
set -euo pipefail
[[ $# -eq 1 && ( "$1" == prepare || "$1" == apply ) ]] ||
  { echo 'Usage: deploy-processing-worker.sh prepare|apply' >&2; exit 2; }

: "${ANALYSIS_APP:=momo-result-analysis}"
: "${ANALYSIS_IMAGE_REF:?required}"
: "${ANALYSIS_RELEASE_SHA:?required}"
: "${GITHUB_RUN_ID:?required}"
: "${GITHUB_RUN_ATTEMPT:?required}"
: "${GITHUB_OUTPUT:?required}"
: "${RUNNER_TEMP:?required}"
: "${WORKER_WAKE_HOSTS:?required}"
[[ "${ANALYSIS_RELEASE_SHA}" =~ ^[0-9a-f]{40}$ && "${ANALYSIS_RELEASE_SHA}" == "${GITHUB_SHA:?}" &&
   "${GITHUB_RUN_ID}" =~ ^[1-9][0-9]*$ && "${GITHUB_RUN_ATTEMPT}" =~ ^[1-9][0-9]*$ ]] || exit 2
tag_pattern="^registry[.]fly[.]io/momo-result-analysis:${ANALYSIS_RELEASE_SHA}-${GITHUB_RUN_ID}-([1-9][0-9]*)$"
[[ "${ANALYSIS_IMAGE_REF}" =~ ${tag_pattern} && "${BASH_REMATCH[1]}" -le "${GITHUB_RUN_ATTEMPT}" ]] || exit 2

fail() { echo "$1" >&2; exit 1; }
tool=scripts/ci/ci-tool.sh
report=analysis-production-artifact
manifest="${report}/registry-manifest.json"
prepared="${RUNNER_TEMP}/worker-prepared.sha256"
mkdir -p "${report}"

read_machines() {
  flyctl machine list --app "${ANALYSIS_APP}" --json 2>/dev/null | "${tool}" canonical-json
}
read_secrets() {
  secret_state="$(flyctl secrets list --app "${ANALYSIS_APP}" --json 2>/dev/null)"
  "${tool}" analysis-secrets ready <<< "${secret_state}"
  jq -e 'all(.[]; .status == "Deployed" or .status == "Staged")' <<< "${secret_state}" >/dev/null 2>&1 ||
    fail 'Worker configuration status is unknown.'
  staged=false
  "${tool}" analysis-secrets unstaged <<< "${secret_state}" 2>/dev/null || staged=true
}
writer_matches() {
  jq -e --arg hosts "${WORKER_WAKE_HOSTS}" '.[0].config.env.WORKER_WAKE_HOSTS == $hosts' >/dev/null 2>&1
}

if [[ "$1" == prepare ]]; then
  : > "${prepared}"
  flyctl config validate --strict --config fly.analysis.toml >/dev/null 2>&1 ||
    fail 'Worker configuration validation failed.'
else
  [[ -s "${prepared}" && -s "${manifest}" && -n "${ANALYSIS_REGISTRY_REF:-}" ]] ||
    fail 'Worker preparation is missing.'
fi

# An empty fleet is valid for the first deployment. Never update an ambiguous
# or transitioning fleet. A staged rotation requires a rollout even on reuse.
current_state="$(read_machines)"
jq -e 'type == "array" and (length == 0 or (length == 1 and (.[0] |
  (.state == "started" or .state == "stopped") and (.id | test("^[a-z0-9]+$")) and
  (.config.image | type == "string" and length > 0))))' <<< "${current_state}" >/dev/null 2>&1 ||
  fail 'Worker fleet cannot be safely updated.'
read_secrets

if [[ "$1" == prepare ]]; then
  flyctl auth docker >/dev/null 2>&1 || fail 'Worker registry authentication failed.'
  ANALYSIS_REGISTRY_REF="$(scripts/ci/push-candidate-image.sh "${ANALYSIS_IMAGE_REF}" \
    analysis-candidate-image/image-id.txt "${manifest}")"
fi

# Bind this job's verified inputs to the live configuration across the Runtime
# deployment. Keep only a checksum, excluding timestamps and response ordering.
files="$(sha256sum fly.analysis.toml "${manifest}" analysis-candidate-image/image-id.txt)"
machine_config="$(jq -cS 'map({id,state,image:.config.image,guest:.config.guest,env:.config.env})' <<< "${current_state}")"
secret_config="$(jq -cS 'map({name,status,digest}) | sort_by(.name)' <<< "${secret_state}")"
fingerprint="$(printf '%s\0' "${ANALYSIS_APP}" "${ANALYSIS_IMAGE_REF}" "${ANALYSIS_REGISTRY_REF}" \
  "${GITHUB_RUN_ATTEMPT}" "${WORKER_WAKE_HOSTS}" "${files}" "${machine_config}" "${secret_config}" |
  sha256sum | cut -d ' ' -f 1)"
if [[ "$1" == prepare ]]; then
  printf '%s\n' "${fingerprint}" > "${prepared}"
  printf 'registry_ref=%s\n' "${ANALYSIS_REGISTRY_REF}" >> "${GITHUB_OUTPUT}"
  exit 0
fi
[[ "${fingerprint}" == "$(< "${prepared}")" ]] || fail 'Worker inputs changed after preparation.'

# Only a running, enabled machine with matching image, writer, worker IDs and
# unchanged sources can retain its existing (possibly older) generation.
previous_sha="$("${tool}" analysis-reusable-release "${ANALYSIS_REGISTRY_REF}" <<< "${current_state}")"
if [[ -n "${previous_sha}" && "${staged}" == false ]] &&
  writer_matches <<< "${current_state}" &&
  previous_id="$(jq -er '.[0].config.env.MOMO_ANALYSIS_WORKER_ID' <<< "${current_state}" 2>/dev/null)" &&
  "${tool}" analysis-machine-evidence "${ANALYSIS_REGISTRY_REF}" "${previous_sha}" \
    "${previous_id}" "ocr-${previous_id#worker-}" <<< "${current_state}" >/dev/null 2>&1 &&
  git merge-base --is-ancestor "${previous_sha}" "${ANALYSIS_RELEASE_SHA}" 2>/dev/null; then
  scope="$(scripts/ci/classify-git-range.sh --worker "${previous_sha}" "${ANALYSIS_RELEASE_SHA}")"
  if [[ "$(sed -n 's/^analysis_image=//p' <<< "${scope}")" == false ]]; then
    printf '%s\n' '{"schemaVersion":1,"status":"not_needed","reason":"verified_worker_unchanged"}' \
      > "${report}/worker-deployment.json"
    printf 'worker_generation=%s\nworker_action=reused\n' "${previous_sha}" >> "${GITHUB_OUTPUT}"
    exit 0
  fi
fi

ANALYSIS_WORKER_ID="worker-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
OCR_WORKER_ID="ocr-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
flyctl deploy --app "${ANALYSIS_APP}" --config fly.analysis.toml --image "${ANALYSIS_REGISTRY_REF}" \
  --env WORKER_WAKE_HOSTS="${WORKER_WAKE_HOSTS}" \
  --env MOMO_ANALYSIS_PUBLICATION_MODE=enabled \
  --env MOMO_ANALYSIS_CONFIG_VERSION="series-analysis-v1-${ANALYSIS_RELEASE_SHA}" \
  --env MOMO_ANALYSIS_WORKER_ID="${ANALYSIS_WORKER_ID}" \
  --env MOMO_OCR_V2_CONSUMER_MODE=enabled \
  --env MOMO_OCR_V2_WORKER_ID="${OCR_WORKER_ID}" --ha=false --yes >/dev/null 2>&1 ||
  fail 'Worker deployment did not report success.'

scripts/ci/start-deployed-machine.sh analysis "${ANALYSIS_APP}" \
  "${ANALYSIS_REGISTRY_REF}" "${ANALYSIS_RELEASE_SHA}" "${ANALYSIS_WORKER_ID}" "${OCR_WORKER_ID}" \
  >/dev/null 2>&1 || fail 'Worker start could not be verified.'

deployment_state="${RUNNER_TEMP}/analysis-machine-state.json"
readiness_log="$(mktemp "${RUNNER_TEMP}/worker-readiness.XXXXXX")"
trap 'rm -f "${readiness_log}"' EXIT

verify_machine_state() {
  local machine_state identity
  machine_state="$(read_machines)"
  writer_matches <<< "${machine_state}" || fail 'Worker writer does not match the release.'
  "${tool}" analysis-machine-evidence \
    "${ANALYSIS_REGISTRY_REF}" "${ANALYSIS_RELEASE_SHA}" "${ANALYSIS_WORKER_ID}" "${OCR_WORKER_ID}" \
    <<< "${machine_state}" > "${deployment_state}"
  identity="$("${tool}" analysis-machine-identity <<< "${machine_state}")"
  [[ -z "${machine_id:-}" || "${machine_id}" == "${identity%%$'\t'*}" ]] ||
    fail 'Worker changed during verification.'
  machine_id="${identity%%$'\t'*}"
}

verify_machine_state
deadline=$((SECONDS + 120))
until flyctl logs --app "${ANALYSIS_APP}" --machine "${machine_id}" --no-tail --json > "${readiness_log}" 2>/dev/null &&
  "${tool}" worker-readiness "${readiness_log}" "${machine_id}" "${ANALYSIS_WORKER_ID}" "${OCR_WORKER_ID}" \
    > "${report}/worker-readiness.json"; do
  if (( SECONDS >= deadline )); then
    fail 'Combined analysis worker did not establish fresh dependency connections.'
  fi
  sleep 5
done

sleep 10
verify_machine_state
read_secrets
[[ "${staged}" == false ]] || fail 'Worker configuration is still pending after deployment.'
mv "${deployment_state}" "${report}/enabled-deployment-state.json"
printf 'worker_generation=%s\nworker_action=deployed\n' "${ANALYSIS_RELEASE_SHA}" >> "${GITHUB_OUTPUT}"
