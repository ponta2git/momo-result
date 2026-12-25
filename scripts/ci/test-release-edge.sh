#!/usr/bin/env bash
set -euo pipefail
scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "${dir}"' EXIT
cd "${dir}"
mkdir -p scripts/ci web-edge-candidate/edge
cp "${scripts}/"{ci-tool,release-edge}.sh scripts/ci/
printf '%s\n' '{"name":"momo-result-web","main":"worker/index.js","no_bundle":true,"assets":{"directory":"assets"}}' > web-edge-candidate/edge/wrangler.json
export GITHUB_WORKSPACE="${dir}" RUNNER_TEMP="${dir}" GITHUB_OUTPUT="${dir}/outputs" PATH="${dir}:${PATH}"
export CLOUDFLARE_ACCOUNT_ID=test CLOUDFLARE_API_TOKEN=test
export EXPECTED_EDGE_VERSION=12345678-1234-1234-1234-123456789abc
cat > pnpm <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == '--dir apps/edge exec wrangler '* ]]
shift 4
echo 'private-fixture' >&2
case "$*" in
  'deploy --config '*" --keep-vars --no-bundle --dry-run")
    [[ "${WRANGLER_LOG}" == error ]]
    echo dry >> calls
    [[ "${FAIL_DRY:-}" != yes ]]
    ;;
  'deploy --config '*" --keep-vars --no-bundle")
    [[ "${WRANGLER_LOG}" == error ]]
    echo apply >> calls
    printf '{"type":"deploy","version":1,"worker_name":"momo-result-web","version_id":"%s"}\n' "${EXPECTED_EDGE_VERSION}" > "${WRANGLER_OUTPUT_FILE_PATH}"
    ;;
  'deployments status --name momo-result-web --json')
    echo status >> calls
    # Wrangler can exit successfully without emitting JSON at the error level.
    if [[ "${WRANGLER_LOG:-log}" == log ]]; then cat status; fi
    [[ "${FAIL_STATUS:-}" != yes ]]
    ;;
  *) exit 2 ;;
esac
MOCK
chmod +x pnpm
sleep() { SECONDS=$((SECONDS + 31)); }
export -f sleep
edge() {
  local result=ok
  scripts/ci/release-edge.sh "$1" > log 2>&1 || result=failed
  if [[ "${result}" != "$2" ]] || grep -q private-fixture log; then echo "Unexpected Edge result for $1." >&2; exit 1; fi
}
jq -n --arg id "${EXPECTED_EDGE_VERSION}" \
  '{annotations:{note:"private-fixture"},versions:[{version_id:$id,percentage:100}]}' > status
edge preflight ok
FAIL_DRY=yes edge preflight failed
FAIL_STATUS=yes edge preflight failed
if grep -q apply calls; then exit 1; fi
edge deploy ok
[[ "$(cat outputs)" == "version=${EXPECTED_EDGE_VERSION}" ]]
edge verify ok
EXPECTED_EDGE_VERSION=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa edge verify failed
FAIL_STATUS=yes edge verify failed
jq '.versions += .versions' status > split.json
cp split.json status
edge verify failed
: > outputs
edge deploy failed
[[ ! -s outputs ]]
echo 'Edge preflight and version checks passed.'
