#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
cd "${tmp}"
mkdir -p bin scripts/ci runtime-image-101-2
cp "${repo_root}/scripts/ci/"{deploy-runtime,start-deployed-machine,ci-tool}.sh scripts/ci/
export PATH="${tmp}/bin:${PATH}" RUNNER_TEMP="${tmp}" GITHUB_OUTPUT="${tmp}/output"
export GITHUB_RUN_ID=101 GITHUB_RUN_ATTEMPT=3 GITHUB_SHA=0123456789abcdef0123456789abcdef01234567
export IMAGE_ARTIFACT_NAME=runtime-image-101-2 IMAGE_REF="registry.fly.io/momo-result:${GITHUB_SHA}-101-2"
export FLY_API_TOKEN=fixture WRITER=abc123
printf -v expected_ref 'registry.fly.io/momo-result@sha256:%064d' 1
export expected_ref REGISTRY_REF="${expected_ref}"
printf 'sha256:%064d\n' 2 > "${IMAGE_ARTIFACT_NAME}/image-id.txt"
echo fixture > fly.toml

# The shared push helper has its own image identity and digest checks.
cat > scripts/ci/push-candidate-image.sh <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == "${IMAGE_REF}" && "$2" == "${IMAGE_ARTIFACT_NAME}/image-id.txt" &&
   "$3" == "${IMAGE_ARTIFACT_NAME}/registry-manifest.json" ]] || exit 1
touch pushed
[[ "${FAULT:-}" != push ]] || exit 1
echo '{"schemaVersion":2}' > "$3"
echo "${expected_ref}"
MOCK
cat > bin/flyctl <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
echo private-marker >&2
case "$1" in
  config|auth) echo private-marker; [[ "${FAULT:-}" != "$1" ]] ;;
  secrets) cat secrets.json ;;
  machine) [[ "$2" == list ]] || exit 1; cat machines.json ;;
  deploy)
    touch deployed
    echo private-marker
    [[ "$*" == "deploy --image ${expected_ref} --env WORKER_WAKE_WRITER_IDS=abc123 --yes" ]] || exit 1
    [[ "${FAULT:-}" != deploy ]] || exit 1
    cp started.json machines.json
    cp active.json secrets.json ;;
  *) exit 1 ;;
esac
MOCK
chmod +x scripts/ci/push-candidate-image.sh bin/flyctl
jq -nc --arg image "${expected_ref}" '[{
  id:"abc123",state:"started",private:"private-marker",
  config:{image:$image,env:{WORKER_WAKE_WRITER_IDS:"abc123"}}
}]' > started.json
echo '[{"name":"WORKER_WAKE_TOKEN","status":"Deployed"}]' > active.json

invoke() {
  : > output
  scripts/ci/deploy-runtime.sh "$@" >> log 2>&1
}
reject() {
  if invoke "$@" || [[ -s output || -s runtime-production-evidence/deployment-state.json ]]; then
    echo "Runtime $1 accepted invalid evidence." >&2
    exit 1
  fi
}

cp active.json secrets.json
cp started.json machines.json
reject apply
reject verify
for fault in config auth push; do
  FAULT="${fault}" reject prepare
done
rm -f pushed
for invalid in '[]' '. += .' '.[0].state="starting"' '.[0].id="--all"' '.[0].id+="\n"'; do
  jq "${invalid}" started.json > machines.json
  reject prepare
done
jq '.[0].state="stopped"' started.json > machines.json
echo '[]' > secrets.json
reject prepare
[[ ! -e pushed && ! -e deployed ]] || exit 1

jq '.[0].status="Staged"' active.json > secrets.json
invoke prepare
[[ "$(< output)" == "$(printf 'registry_ref=%s\nwriter=abc123' "${expected_ref}")" && ! -e deployed ]] || exit 1
rm pushed
REGISTRY_REF="${IMAGE_REF}" reject apply
REGISTRY_REF="${expected_ref%1}2" reject apply
REGISTRY_REF="${expected_ref%1}2" reject verify
jq '.[0].id="other"' started.json > machines.json
reject apply
WRITER=other reject apply
cp started.json machines.json
for file in fly.toml "${IMAGE_ARTIFACT_NAME}/image-id.txt" "${IMAGE_ARTIFACT_NAME}/registry-manifest.json"; do
  cp "${file}" saved
  echo changed >> "${file}"
  reject apply
  mv saved "${file}"
done
[[ ! -e deployed && ! -e pushed ]] || exit 1
FAULT=deploy reject apply
[[ -e deployed ]] || exit 1
rm deployed
invoke apply
[[ -e deployed && ! -e pushed ]] || exit 1

for invalid in '.[0].state="stopped"' '.[0].id="other"' '.[0].config.image+="other"' \
  '.[0].config.env.WORKER_WAKE_WRITER_IDS="other"'; do
  jq "${invalid}" started.json > machines.json
  reject verify
done
cp started.json machines.json
echo '[]' > secrets.json
reject verify
jq '.[0].status="Staged"' active.json > secrets.json
reject verify
cp active.json secrets.json
invoke verify
jq -e '.schemaVersion == 1 and .singleStartedExactImage' runtime-production-evidence/deployment-state.json >/dev/null
if grep -Rq private-marker log output runtime-production-evidence; then
  echo 'Runtime deployment exposed provider diagnostics.' >&2
  exit 1
fi
echo 'Runtime preflight, writer and deployment verification tests passed.'
