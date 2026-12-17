#!/usr/bin/env bash
# Only a complete deployment creates a receipt. Subsequent jobs use the actual
# deployment attempt, never the current retry number, to identify that release.
set -euo pipefail
fail() { echo "::error::$1" >&2; exit 1; }
: "${GITHUB_OUTPUT:?}"
mode="${1:-}"
if [[ "${mode}" == record ]]; then
  RECEIPT="$(jq -cn --arg sha "${GITHUB_SHA:?}" --arg run "${GITHUB_RUN_ID:?}" \
    --arg attempt "${GITHUB_RUN_ATTEMPT:?}" --arg manifest "${MANIFEST_SHA256:?}" \
    --arg runtime "${RUNTIME_REF:?}" --arg edge "${EDGE_VERSION:?}" --arg worker "${WORKER_REF:?}" \
    --arg generation "${WORKER_GENERATION:?}" --arg action "${WORKER_ACTION:?}" \
    '{schemaVersion:1,commit:$sha,runId:$run,attempt:$attempt,manifest:$manifest,runtime:$runtime,
      edge:$edge,worker:$worker,generation:$generation,action:$action}')"
fi
# Publication compares the full receipt to the bytes validated before maintenance.
# No artifact parsing or build tools are needed in the job with write permission.
if [[ "${mode}" != publish ]]; then
  tool="$(dirname "${BASH_SOURCE[0]}")/ci-tool.sh"
  RECEIPT="$("${tool}" release-receipt \
    "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}" "${GITHUB_SHA:?}" "${MANIFEST_SHA256:?}" \
    <<< "${RECEIPT:?}")" || fail 'Invalid or superseded deployment receipt.'
fi
digest="$(printf '%s\0' "${GITHUB_RUN_ID:?}" "${GITHUB_SHA:?}" "${MANIFEST_SHA256:?}" "${RECEIPT:?}" |
  sha256sum | cut -d ' ' -f 1)"

case "${mode}" in
  record)
    mkdir -p runtime-production-evidence
    printf '%s\n' "${RECEIPT}" > runtime-production-evidence/receipt.json
    printf 'receipt=%s\n' "${RECEIPT}" >> "${GITHUB_OUTPUT}"
    ;;
  maintain)
    jq -r '"EXPECTED_RELEASE_SHA=\(.commit)", "EXPECTED_RUNTIME_REF=\(.runtime)",
      "EXPECTED_WORKER_REF=\(.worker)", "EXPECTED_WORKER_GENERATION=\(.generation)",
      "EXPECTED_EDGE_VERSION=\(.edge)"' <<< "${RECEIPT}" >> "${GITHUB_ENV:?}"
    printf 'digest=%s\n' "${digest}" >> "${GITHUB_OUTPUT}"
    ;;
  publish)
    [[ "${CONFIRMED_RECEIPT:-}" == "${digest}" &&
      ( "${TERMINAL:-}" == complete || "${TERMINAL:-}" == not_needed ) ]] ||
      fail 'Maintenance must have completed for this exact deployment.'
    ;;
  *) exit 2 ;;
esac
