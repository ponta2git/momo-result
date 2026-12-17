#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
export RUNNER_TEMP="${tmp}" GITHUB_REPOSITORY=owner/repo GITHUB_RUN_ID=123 GITHUB_RUN_ATTEMPT=3
export GITHUB_SHA=0123456789abcdef0123456789abcdef01234567 GITHUB_OUTPUT="${tmp}/outputs"
export PATH="${tmp}:${PATH}"
manifest="${tmp}/candidate.json"
inventory="${tmp}/inventory.json"
cat > "${tmp}/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "api --paginate --slurp repos/owner/repo/actions/runs/123/artifacts?per_page=100" ]]
cat "${RUNNER_TEMP}/response"
[[ "${FAIL_LIST:-}" != true ]]
EOF
chmod +x "${tmp}/gh"

# Different producers can come from different attempts in a single run.
digest="$(printf 'a%.0s' {1..64})"
export PRODUCERS
PRODUCERS="$(jq -cn --arg sha "${GITHUB_SHA}" --arg d "${digest}" '{
  runtime: {checks:"ok", artifact_id:"11", artifact_digest:$d, artifact_name:"runtime-image-123-1",
    image_ref:("registry.fly.io/momo-result:"+$sha+"-123-1"), run_attempt:"1",
    session_fixture_artifact_id:"12", session_fixture_artifact_digest:$d},
  worker: {checks:"ok", metadata_artifact_id:"13", metadata_artifact_digest:$d,
    metadata_artifact_name:"analysis-candidate-metadata-123-2", producer_run_attempt:"2",
    controlled_worker_artifact_id:"14", controlled_worker_artifact_digest:$d, controlled_worker_run_attempt:"3"},
  web:{checks:"ok",edge_artifact_id:"15",edge_artifact_digest:$d,edge_run_attempt:"2"}}')"
select_manifest() { "${script_dir}/candidate-manifest.sh" "$@"; }
reject() {
  if "$@" >/dev/null 2>&1; then echo 'Invalid selection was accepted.' >&2; exit 1; fi
}

echo '[{"artifacts":[]}]' > "${tmp}/response"
select_manifest system
export VERIFIED_SHA256
VERIFIED_SHA256="$(sed -n 's/^sha256=//p' "${GITHUB_OUTPUT}")"
[[ "${VERIFIED_SHA256}" =~ ^[[:xdigit:]]{64}$ ]]
jq -e '.runtime.attempt=="1" and .session.attempt=="1" and .controlled.attempt=="3"' "${manifest}" > /dev/null
verify() {
  "${script_dir}/ci-tool.sh" verify-candidate-manifest "${manifest}" \
    "${GITHUB_RUN_ID}" "${GITHUB_RUN_ATTEMPT}" "${GITHUB_SHA}" < "${inventory}"
}
reject verify
jq --arg d "sha256:${digest}" '
  [{artifacts: [.runtime,.worker,.edge,.session,.controlled] |
    map({id:(.id|tonumber),name,digest,workflow_run:{id:123},expired:false})},
   {artifacts:[{id:16,name:"candidate-manifest-123-3",digest:$d,workflow_run:{id:123},expired:false}]}]
' "${manifest}" > "${tmp}/response"
FAIL_LIST=true reject select_manifest system
select_manifest system
verify
# The release must still identify the exact selection consumed by E2E.
GITHUB_RUN_ATTEMPT=4 select_manifest confirm
PRODUCERS="$(jq '.web.edge_artifact_id="17"' <<<"${PRODUCERS}")" reject select_manifest confirm
GITHUB_RUN_ATTEMPT=2 reject select_manifest system
select_manifest confirm
export MANIFEST_ID=16 MANIFEST_DIGEST="${digest}" MANIFEST_ATTEMPT=3
GITHUB_RUN_ATTEMPT=4 select_manifest download
MANIFEST_ID='' reject select_manifest download
MANIFEST_ATTEMPT=4 reject select_manifest download
MANIFEST_DIGEST="$(printf 'b%.0s' {1..64})" reject select_manifest download
printf '\n' >> "${manifest}"
reject verify
echo 'Candidate manifest contracts passed.'
