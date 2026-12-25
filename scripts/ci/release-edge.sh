#!/usr/bin/env bash
set -euo pipefail
: "${CLOUDFLARE_ACCOUNT_ID:?missing Edge account}"
: "${CLOUDFLARE_API_TOKEN:?missing Edge credential}"
export WRANGLER_SEND_METRICS=false WRANGLER_WRITE_LOGS=false WRANGLER_LOG=error WRANGLER_LOG_SANITIZE=true
wrangler=(pnpm --dir apps/edge exec wrangler)
name=momo-result-web
config="${GITHUB_WORKSPACE:?}/web-edge-candidate/edge/wrangler.json"
result="${RUNNER_TEMP:?}/edge-deployment.json"
fail() { echo "::error::$1" >&2; exit 1; }

# Do not print the raw account data, deployment history or version metadata.
current_version() {
  # Wrangler writes the status JSON at log level. Pipe it only to the verifier.
  WRANGLER_LOG=log "${wrangler[@]}" deployments status --name "${name}" --json 2>/dev/null |
    scripts/ci/ci-tool.sh serving-edge-version 2>/dev/null
}

case "${1:-}" in
  preflight)
    jq -e --arg name "${name}" '.name == $name and .no_bundle == true and .main == "worker/index.js" and
      .assets.directory == "assets"' "${config}" >/dev/null
    "${wrangler[@]}" deploy --config "${config}" --keep-vars --no-bundle --dry-run >/dev/null 2>&1 ||
      fail 'The prebuilt Edge candidate could not be validated.'
    current_version >/dev/null || fail 'Cannot confirm the existing Edge deployment.'
    ;;
  deploy)
    # Use the same verified bundle and provider-managed settings as in preflight.
    output="${RUNNER_TEMP}/edge-deploy.jsonl"
    WRANGLER_OUTPUT_FILE_PATH="${output}" "${wrangler[@]}" deploy --config "${config}" --keep-vars --no-bundle >/dev/null 2>&1 ||
      fail 'Edge deployment state is uncertain. Check the serving version before recovery.'
    scripts/ci/ci-tool.sh edge-deployment "${output}" "${name}" > "${result}"
    expected="$(jq -er '.versionId' "${result}")"
    deadline=$((SECONDS + 30))
    until observed="$(current_version)" && [[ "${observed}" == "${expected}" ]]; do
      (( SECONDS < deadline )) || fail 'Could not confirm the deployed Edge version.'
      sleep 2
    done
    printf 'version=%s\n' "${expected}" >> "${GITHUB_OUTPUT:?}"
    ;;
  verify)
    observed="$(current_version)" || fail 'Cannot verify the active Edge version.'
    [[ "${observed}" == "${EXPECTED_EDGE_VERSION:?}" ]] || fail 'The serving Edge version has changed.'
    ;;
  *) exit 2 ;;
esac
