#!/usr/bin/env bash
set -euo pipefail
scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "${dir}"' EXIT
cd "${dir}"
export GITHUB_OUTPUT="${dir}/outputs" GITHUB_ENV="${dir}/env" GITHUB_STEP_SUMMARY="${dir}/summary"
export GITHUB_RUN_ID=345 GITHUB_RUN_ATTEMPT=2 GITHUB_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export MANIFEST_SHA256=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
export EDGE_VERSION=12345678-1234-1234-1234-123456789abc WORKER_ACTION=reused
export RUNTIME_REF="registry.fly.io/momo-result@sha256:${MANIFEST_SHA256}"
export WORKER_REF="registry.fly.io/momo-result-analysis@sha256:${MANIFEST_SHA256}"
export WORKER_GENERATION=cccccccccccccccccccccccccccccccccccccccc
receipt() { "${scripts}/release-receipt.sh" "$1"; }
reject() {
  if receipt "$1" > /dev/null 2>&1; then echo "Invalid $1 accepted." >&2; exit 1; fi
}
WORKER_ACTION=deployed reject record
WORKER_GENERATION="${GITHUB_SHA}" WORKER_ACTION=deployed receipt record
: > outputs
receipt record
export RECEIPT CONFIRMED_RECEIPT
[[ "$(wc -l < outputs)" -eq 1 ]] || exit 1
RECEIPT="$(sed -n 's/^receipt=//p' outputs)"
[[ "${RECEIPT}" == "$(cat runtime-production-evidence/receipt.json)" ]]
export GITHUB_RUN_ATTEMPT=3
GITHUB_RUN_ID=999 reject maintain
GITHUB_RUN_ATTEMPT=1 reject maintain
GITHUB_SHA="${WORKER_GENERATION}" reject maintain
MANIFEST_SHA256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc reject maintain
RECEIPT="$(jq -c '.edge="unknown"' <<< "${RECEIPT}")" reject maintain
RECEIPT="$(jq -c '.extra="unexpected"' <<< "${RECEIPT}")" reject maintain
RECEIPT="$(jq -c '.attempt="999999999999999999999999"' <<< "${RECEIPT}")" reject maintain
RECEIPT="$(jq -c 'del(.worker)' <<< "${RECEIPT}")" reject maintain
[[ ! -s env ]]
receipt maintain
grep -qFx "EXPECTED_WORKER_GENERATION=${WORKER_GENERATION}" env
grep -qFx "EXPECTED_RUNTIME_REF=${RUNTIME_REF}" env
grep -qFx "EXPECTED_WORKER_REF=${WORKER_REF}" env
grep -qFx "EXPECTED_EDGE_VERSION=${EDGE_VERSION}" env
grep -qFx "EXPECTED_RELEASE_SHA=${GITHUB_SHA}" env
CONFIRMED_RECEIPT="$(sed -n 's/^digest=//p' outputs)"
export GITHUB_RUN_ATTEMPT=4 TERMINAL=complete
receipt publish
TERMINAL=not_needed receipt publish
for status in '' planned running attention_required; do TERMINAL="${status}" reject publish; done
RECEIPT="$(jq -c '.attempt="3"' <<< "${RECEIPT}")" reject publish
GITHUB_RUN_ID=112 reject publish
GITHUB_SHA="${WORKER_GENERATION}" reject publish
MANIFEST_SHA256=other reject publish
CONFIRMED_RECEIPT='' reject publish

export ADMISSION_RESULT=success PREFLIGHT_RESULT=failure RUNTIME_RESULT=skipped WORKER_RESULT=skipped
summary="${scripts}/deployment-summary.sh"
file="runtime-production-evidence/rollout.json"
"${summary}"
jq -e '.stages.preflight=="failed" and .stages.runtime=="not_started"' "${file}" >/dev/null
grep -q 'No service was changed by this attempt' summary
export PREFLIGHT_RESULT=success RUNTIME_RESULT=success IDENTITY_RESULT=success
EDGE_RESULT=failure "${summary}"
jq -e '.stages.identity=="success" and .stages.edge=="unknown" and .stages.worker=="not_started"' "${file}" >/dev/null
EDGE_RESULT=success SMOKE_RESULT=failure "${summary}"
jq -e '.stages.smoke=="failed" and .stages.worker=="not_started"' "${file}" >/dev/null
WORKER_RESULT=cancelled "${summary}"
jq -e '.stages.worker=="unknown"' "${file}" >/dev/null
grep -q 'Check the serving versions' summary
echo 'Deployment receipt, recovery and release gates passed.'
