#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
task_tmp="$(mktemp -d)"
trap 'rm -rf "${task_tmp}"' EXIT
mkdir -p "${task_tmp}/bin" "${task_tmp}/scripts/ci" "${task_tmp}/analysis-candidate-image"
cp "${repo_root}/scripts/ci/"{deploy-processing-worker,push-candidate-image,resolve-pushed-runtime-image,start-deployed-machine,classify-git-range,classify-changes,ci-tool}.sh "${task_tmp}/scripts/ci/"
export PATH="${task_tmp}/bin:${PATH}" RUNNER_TEMP="${task_tmp}" GITHUB_OUTPUT="${task_tmp}/outputs"
cd "${task_tmp}"
export WORKER_WAKE_HOSTS=fixture.internal ANALYSIS_APP=fixture-worker-app
export GITHUB_RUN_ID=101 GITHUB_RUN_ATTEMPT=3
export GITHUB_SHA=0123456789abcdef0123456789abcdef01234567
export ANALYSIS_RELEASE_SHA="${GITHUB_SHA}"
# The producer may belong to an earlier attempt.
export ANALYSIS_IMAGE_REF="registry.fly.io/momo-result-analysis:${ANALYSIS_RELEASE_SHA}-101-2"
printf -v prior '%040d' 1
printf -v config_id 'sha256:%064d' 2
jq -n --arg id "${config_id}" '{
  schemaVersion:2,mediaType:"application/vnd.oci.image.manifest.v1+json",
  config:{mediaType:"application/vnd.oci.image.config.v1+json",digest:$id,size:123},layers:[]
}' > registry.json
digest="sha256:$(sha256sum registry.json | cut -d ' ' -f 1)"
# The containerd store reports the manifest ID, not the config ID.
image_id="${digest}"
export image_id digest config_id
export ANALYSIS_REGISTRY_REF="${ANALYSIS_IMAGE_REF%:*}@${digest}"
echo "${image_id}" > analysis-candidate-image/image-id.txt
echo fixture > fly.analysis.toml

cat > bin/docker <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
echo private-marker >&2
case "$1 $2" in
  'image inspect')
    if [[ "$5" == '{{.Id}}' ]]; then
      if [[ "${FAULT:-}" == local-id ]]; then echo "${config_id}"; else echo "${image_id}"; fi
    else
      [[ "${FAULT:-}" != resolve ]] || exit 1
      printf '["%s@%s"]\n' "${3%:*}" "${digest}"
    fi ;;
  'buildx imagetools')
    [[ "$3 $4" == 'inspect --raw' && "$5" == *"@${digest}" ]]
    cat registry.json
    # Even a change that preserves the parsed JSON must invalidate the digest.
    if [[ "${FAULT:-}" == remote-id ]]; then echo; fi ;;
  'push '*)
    echo private-marker
    echo push >> pushes
    [[ "${FAULT:-}" != push ]] ;;
  *) exit 1 ;;
esac
MOCK
cat > bin/git <<'MOCK'
#!/usr/bin/env bash
if [[ "$1" == diff ]]; then
  [[ "$*" == *'apps/web/**'* && "$*" == *'apps/edge/**'* ]] || exit 1
fi
if [[ "$1" == diff && "${FAULT:-}" == changed ]]; then printf 'fly.analysis.toml\0'; fi
MOCK
cat > bin/flyctl <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
echo private-marker >&2
case "$1" in
  config|auth) echo private-marker; [[ "${FAULT:-}" != "$1" ]] ;;
  secrets) cat secrets.json ;;
  machine) [[ "$2" == list ]]; cat machines.json ;;
  deploy)
    echo private-marker
    [[ " $* " == *" --app fixture-worker-app "* && " $* " == *" --image ${ANALYSIS_REGISTRY_REF} "* ]]
    touch deployed
    [[ "${FAULT:-}" != deploy ]] || exit 42
    cp next.json machines.json
    [[ "${FAULT:-}" == still-staged ]] || cp active.json secrets.json
    ;;
  logs)
    if [[ "${FAULT:-}" == missing-readiness ]]; then echo '{}'; else cat ready.jsonl; fi ;;
  *) exit 1 ;;
esac
MOCK
# Never wait on a failed readiness probe in an isolated test.
cat > bin/sleep <<'MOCK'
#!/usr/bin/env bash
[[ "$1" == 10 ]]
MOCK
chmod +x bin/*

jq -nc --arg image "${ANALYSIS_REGISTRY_REF}" --arg sha "${prior}" '[{
  id:"abc123",state:"started",private:"private-marker",
  config:{image:$image,guest:{cpu_kind:"shared",cpus:1,memory_mb:256},env:{
    WORKER_WAKE_HOSTS:"fixture.internal",MOMO_ANALYSIS_CONFIG_VERSION:("series-analysis-v1-"+$sha),
    MOMO_ANALYSIS_PUBLICATION_MODE:"enabled",MOMO_OCR_V2_CONSUMER_MODE:"enabled",
    MOMO_ANALYSIS_WORKER_ID:"worker-100-1",MOMO_OCR_V2_WORKER_ID:"ocr-100-1"
  }}
}]' > baseline.json
jq --arg sha "${GITHUB_SHA}" '.[0].config.env |= . + {
  MOMO_ANALYSIS_CONFIG_VERSION:("series-analysis-v1-"+$sha),
  MOMO_ANALYSIS_WORKER_ID:"worker-101-3",MOMO_OCR_V2_WORKER_ID:"ocr-101-3"
}' baseline.json > next.json
printf '%s\n' '[{"name":"WORKER_WAKE_TOKEN","status":"Deployed","digest":"fixture"},{"name":"other","status":"Deployed"}]' > active.json
jq -nc '
  def ready($event; $id): {
    instance:"abc123",timestamp:"2026-08-24T12:00:00Z",meta:{Event:{Provider:"app"}},
    message:({fields:{event:$event,worker_id:$id}} | tojson)
  };
  ready("analysis_worker_ready";"worker-101-3"),
  ready("ocr_rust_v2_worker_ready";"ocr-101-3"),
  ready("processing_worker_wake_connected";"worker-101-3"),
  ready("processing_scheduler_ready";"worker-101-3")
' > ready.jsonl

invoke() {
  : > outputs
  scripts/ci/deploy-processing-worker.sh "$@" >> log 2>&1
}
reject() {
  if invoke "$@" || [[ -s outputs ]]; then
    echo "Unexpected success in Worker ${1:-usage}." >&2
    exit 1
  fi
}
prepare() {
  rm -f deployed pushes
  invoke prepare
  [[ ! -e deployed && "$(< pushes)" == push && "$(< outputs)" == "registry_ref=${ANALYSIS_REGISTRY_REF}" ]]
}
expect_rollout() {
  prepare
  invoke apply
  [[ -f deployed && "$(< pushes)" == push ]]
  [[ "$(< outputs)" == "$(printf 'worker_generation=%s\nworker_action=deployed' "${GITHUB_SHA}")" ]]
  test -s analysis-production-artifact/worker-readiness.json
  test -s analysis-production-artifact/enabled-deployment-state.json
}

# Both consumers use the helper. Its only output is the selected immutable reference.
runtime_tag="registry.fly.io/momo-result:${GITHUB_SHA}-101-2"
runtime_ref="$(scripts/ci/push-candidate-image.sh "${runtime_tag}" analysis-candidate-image/image-id.txt runtime.json 2>> log)"
[[ "${runtime_ref}" == "${runtime_tag%:*}@${digest}" ]]
[[ "$(< runtime.json)" == "$(jq -cS . registry.json)" ]]

reject_image() {
  echo "${image_id}" > rejected-id.txt
  if scripts/ci/push-candidate-image.sh "${runtime_tag}" rejected-id.txt rejected.json > rejected-ref 2>> log ||
    [[ -s rejected-ref || -e rejected.json ]]; then
    echo 'Unverified registry image was accepted.' >&2
    exit 1
  fi
}
printf -v unrelated 'sha256:%064d' 4
image_id="${unrelated}" reject_image
(
  mv registry.json saved.json
  # Classic Docker stores identify the image by its config, but deployment
  # must still use the immutable manifest reference.
  jq '.mediaType="application/vnd.docker.distribution.manifest.v2+json" |
      .config.mediaType="application/vnd.docker.container.image.v1+json"' saved.json > registry.json
  digest="sha256:$(sha256sum registry.json | cut -d ' ' -f 1)"
  echo "${config_id}" > classic-id.txt
  classic_ref="$(image_id="${config_id}" scripts/ci/push-candidate-image.sh "${runtime_tag}" classic-id.txt classic.json 2>> log)"
  [[ "${classic_ref}" == "${runtime_tag%:*}@${digest}" ]]
  [[ "$(< classic.json)" == "$(jq -cS . registry.json)" ]]

  for invalid in 'del(.config)' '.config.digest="invalid"' \
    '{schemaVersion:2,mediaType:"application/vnd.oci.image.index.v1+json",manifests:[]}'; do
    jq "${invalid}" saved.json > registry.json
    digest="sha256:$(sha256sum registry.json | cut -d ' ' -f 1)"
    image_id="${digest}" reject_image
  done
  mv saved.json registry.json
)

cp active.json secrets.json
cp baseline.json machines.json
reject
reject apply
prepare
# Unrelated provider metadata and list order must not invalidate preparation.
jq 'reverse | .[0].updated_at="later"' active.json > secrets.json
jq '.[0].updated_at="later"' baseline.json > machines.json
invoke apply
[[ ! -e deployed && "$(< pushes)" == push ]]
[[ "$(< outputs)" == "$(printf 'worker_generation=%s\nworker_action=reused' "${prior}")" ]]
jq -e '.status == "not_needed"' analysis-production-artifact/worker-deployment.json >/dev/null

# Never trust a different apply input, another attempt, or drift after preparation.
ANALYSIS_REGISTRY_REF="${runtime_ref}" reject apply
GITHUB_RUN_ATTEMPT=4 reject apply
WORKER_WAKE_HOSTS=other.internal reject apply
jq '.[0].digest="changed"' active.json > secrets.json
reject apply
cp active.json secrets.json
jq '.[0].config.env.WORKER_WAKE_HOSTS="changed"' baseline.json > machines.json
reject apply
cp baseline.json machines.json
echo changed >> analysis-production-artifact/registry-manifest.json
reject apply
[[ ! -e deployed && "$(< pushes)" == push ]]

for fault in config auth local-id push resolve remote-id; do
  FAULT="${fault}" reject prepare
  reject apply
done
rm -f pushes
for invalid in 'null' '. += .' '.[0].state="starting"' '.[0].id="--all"'; do
  jq "${invalid}" baseline.json > machines.json
  reject prepare
done
cp baseline.json machines.json
echo '[]' > secrets.json
reject prepare
[[ ! -e pushes && ! -e deployed ]]

# A fresh fleet, a pending rotation, or any non-equivalent prior machine needs a rollout.
echo '[]' > machines.json
jq '.[0].status="Staged"' active.json > secrets.json
expect_rollout
cp baseline.json machines.json
jq '.[1].status="Staged"' active.json > secrets.json
expect_rollout
cp baseline.json machines.json
FAULT=changed expect_rollout
for drift in '.[0].config.image+="other"' '.[0].state="stopped"' \
  '.[0].config.env.WORKER_WAKE_HOSTS="old.internal"' 'del(.[0].config.env.MOMO_ANALYSIS_CONFIG_VERSION)' \
  '.[0].config.env.MOMO_ANALYSIS_CONFIG_VERSION=42' '.[0].config.env.MOMO_ANALYSIS_CONFIG_VERSION |= ltrimstr("series-analysis-v1-")' \
  '.[0].config.env.MOMO_OCR_V2_WORKER_ID="ocr-100-9"'; do
  jq "${drift}" baseline.json > machines.json
  expect_rollout
done

for fault in deploy missing-readiness still-staged; do
  cp baseline.json machines.json
  jq '.[0].status="Staged"' active.json > secrets.json
  prepare
  FAULT="${fault}" reject apply
  [[ -f deployed && "$(< pushes)" == push ]]
done
if grep -Rq 'private-marker' analysis-production-artifact log outputs; then
  echo 'Worker deployment leaked provider diagnostics.' >&2
  exit 1
fi
echo 'Worker preparation, reuse and immutable rollout tests passed.'
