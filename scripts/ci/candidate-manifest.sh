#!/usr/bin/env bash
set -euo pipefail

# Keep the archive digest supplied by GitHub and the hash of the selected
# manifest distinct. Only the latter binds the two E2E suites to the release.
tool="$(dirname "${BASH_SOURCE[0]}")/ci-tool.sh"
manifest="${RUNNER_TEMP:?}/candidate.json"
inventory="${RUNNER_TEMP}/inventory.json"
run=( "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}" "${GITHUB_SHA:?}" )

list_artifacts() {
  gh api --paginate --slurp "repos/${GITHUB_REPOSITORY:?}/actions/runs/${GITHUB_RUN_ID}/artifacts?per_page=100" |
    jq -ce '[.[].artifacts[]]' > "${inventory}"
}

case "${1:-}" in
  system | confirm)
    "${tool}" candidate-manifest "${run[@]}" <<< "${PRODUCERS:?}" > "${manifest}"
    if [[ "$1" == system ]]; then
      list_artifacts
    else
      "${tool}" file-digest-match "${manifest}" "${VERIFIED_SHA256:?}"
    fi
    read -r digest _ < <(sha256sum "${manifest}")
    printf 'sha256=%s\n' "${digest}" >> "${GITHUB_OUTPUT:?}"
    ;;
  download)
    [[ "${MANIFEST_ATTEMPT:?}" =~ ^[1-9][0-9]*$ ]]
    [ "${MANIFEST_ATTEMPT}" -le "${GITHUB_RUN_ATTEMPT}" ]
    list_artifacts
    "${tool}" verify-run-artifact "${GITHUB_RUN_ID}" "candidate-manifest-${GITHUB_RUN_ID}-${MANIFEST_ATTEMPT}" \
      "${MANIFEST_ID:?}" "${MANIFEST_DIGEST:?}" < "${inventory}"
    ;;
  *)
    echo 'Expected system, confirm, or download.' >&2
    exit 2
    ;;
esac
