#!/usr/bin/env bash
set -euo pipefail
: "${FLY_API_TOKEN:?missing Runtime credential}"
tool=scripts/ci/ci-tool.sh
prepared="${RUNNER_TEMP:?}/runtime-prepared.sha256"

fingerprint() {
  local files
  files="$(sha256sum fly.toml "${IMAGE_ARTIFACT_NAME:?}/image-id.txt" "${IMAGE_ARTIFACT_NAME}/registry-manifest.json")" || return 1
  printf '%s\0' "$1" "$2" "${files}" | sha256sum | cut -d ' ' -f 1
}

fail() { echo "::error::$1" >&2; exit 1; }
writer() {
  flyctl machine list --app momo-result --json 2>/dev/null |
    jq -ers 'select(length == 1) | .[0] | select(type == "array" and length == 1) |
      .[0] | select(.state == "started" or .state == "stopped") |
      .id | select(test("^[a-z0-9]+\\z"))' 2>/dev/null
}

case "${1:-}" in
  prepare)
    : > "${prepared}"
    flyctl config validate --strict --config fly.toml >/dev/null 2>&1 || fail 'Runtime configuration did not validate.'
    flyctl secrets list --app momo-result --json 2>/dev/null | "${tool}" analysis-secrets ready
    id="$(writer)" || fail 'Could not identify the single Runtime writer.'
    flyctl auth docker >/dev/null 2>&1 || fail 'Runtime registry authentication failed.'
    ref="$(scripts/ci/push-candidate-image.sh "${IMAGE_REF:?}" "${IMAGE_ARTIFACT_NAME:?}/image-id.txt" \
      "${IMAGE_ARTIFACT_NAME}/registry-manifest.json")"
    fingerprint "${ref}" "${id}" > "${prepared}"
    printf 'registry_ref=%s\nwriter=%s\n' "${ref}" "${id}" >> "${GITHUB_OUTPUT:?}"
    ;;
  apply|verify)
    [[ "${REGISTRY_REF:?}" =~ ^registry[.]fly[.]io/momo-result@sha256:[a-f0-9]{64}$ &&
       "${WRITER:?}" =~ ^[a-z0-9]+$ ]] || exit 2
    actual="$(fingerprint "${REGISTRY_REF}" "${WRITER}")"
    [[ -s "${prepared}" && "${actual}" == "$(<"${prepared}")" ]] || fail 'Runtime inputs changed after preparation.'
    if [[ "$1" == apply ]]; then
      id="$(writer)"
      [[ "${id}" == "${WRITER}" ]] || fail 'Writer changed since preflight.'
      flyctl deploy --image "${REGISTRY_REF}" --env WORKER_WAKE_WRITER_IDS="${WRITER}" --yes >/dev/null 2>&1 ||
        fail 'Runtime deployment state is uncertain.'
      scripts/ci/start-deployed-machine.sh runtime momo-result "${REGISTRY_REF}" >/dev/null 2>&1 ||
        fail 'Cannot verify Runtime startup.'
    else
      mkdir -p runtime-production-evidence
      state="$(flyctl machine list --app momo-result --json 2>/dev/null)"
      [[ "$("${tool}" runtime-machine-id "${REGISTRY_REF}" <<< "${state}")" == "${WRITER}" ]] ||
        fail 'The runtime writer no longer matches the deployment.'
      jq -e --arg id "${WRITER}" '.[0].config.env.WORKER_WAKE_WRITER_IDS == $id' <<< "${state}" >/dev/null 2>&1 ||
        fail 'Writer configuration did not take effect.'
      applied="$(flyctl secrets list --app momo-result --json 2>/dev/null)"
      "${tool}" analysis-secrets ready <<< "${applied}"
      "${tool}" analysis-secrets unstaged <<< "${applied}"
      "${tool}" runtime-machine-evidence "${REGISTRY_REF}" <<< "${state}" > runtime-production-evidence/deployment-state.json
    fi
    ;;
  *) exit 2 ;;
esac
