#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
classifier="${repo_root}/scripts/ci/classify-changes.sh"
range_classifier="${repo_root}/scripts/ci/classify-git-range.sh"

assert_case() {
  local name="$1"
  local expected="$2"
  shift 2
  local actual
  actual="$(printf '%s\0' "$@" | "${classifier}")"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "Classifier case failed: ${name}" >&2
    diff -u <(printf '%s\n' "${expected}") <(printf '%s\n' "${actual}") >&2 || true
    exit 1
  fi
}

expected() {
  local key value
  for key in api web web_checks web_ui root_checks edge_checks analysis analysis_release analysis_image runtime system_e2e http4s_patch workflow actionlint go_runtime go_tools policy_scripts; do
    value=false
    case " $* " in *" ${key} "*) value=true ;; esac
    if [[ " $* " == *" system_e2e "* ]]; then
      case "${key}" in web | root_checks | runtime | analysis_image) value=true ;; esac
    fi
    printf '%s=%s\n' "${key}" "${value}"
  done
}

none="$(expected)"
api_only="$(expected api)"
web_only="$(expected web web_checks)"
web_browser="$(expected web web_checks web_ui)"
api_runtime="$(expected system_e2e api runtime)"
api_web="$(expected system_e2e api web web_checks web_ui)"
analysis_only="$(expected analysis)"
analysis_image="$(expected system_e2e analysis analysis_image)"
runtime_go="$(expected system_e2e runtime workflow go_runtime)"
go_only="$(expected workflow go_tools)"
http4s_ref="$(expected system_e2e api runtime http4s_patch)"
http4s_builder="$(expected system_e2e api runtime http4s_patch workflow policy_scripts go_tools)"
all="$(expected web_ui web_checks edge_checks system_e2e api web analysis analysis_image runtime)"
orchestrator="$(expected analysis_release web_ui web_checks edge_checks system_e2e api web analysis analysis_image runtime workflow actionlint policy_scripts go_tools)"
actionlint_policy="$(expected workflow actionlint policy_scripts)"
policy_only="$(expected workflow policy_scripts)"

test_root="$(mktemp -d)"
trap 'rm -rf -- "${test_root}"' EXIT

rename_repo="${test_root}/rename-repo"
git init --quiet "${rename_repo}"
git -C "${rename_repo}" config user.email fixture@example.invalid
git -C "${rename_repo}" config user.name Fixture
mkdir -p "${rename_repo}/apps/api/src/main/scala" "${rename_repo}/docs"
printf '%s\n' 'object RemovedFromApi' \
  > "${rename_repo}/apps/api/src/main/scala/RemovedFromApi.scala"
git -C "${rename_repo}" add .
git -C "${rename_repo}" commit --quiet -m base
rename_base="$(git -C "${rename_repo}" rev-parse HEAD)"
mv "${rename_repo}/apps/api/src/main/scala/RemovedFromApi.scala" \
  "${rename_repo}/docs/RemovedFromApi.scala"
git -C "${rename_repo}" add -A
git -C "${rename_repo}" commit --quiet -m rename
rename_head="$(git -C "${rename_repo}" rev-parse HEAD)"
rename_actual="$(
  cd "${rename_repo}"
  "${range_classifier}" "${rename_base}" "${rename_head}"
)"
if [[ "${rename_actual}" != "${api_runtime}" ]]; then
  echo "Classifier failed closed-path handling for a source-to-docs rename." >&2
  diff -u <(printf '%s\n' "${api_runtime}") \
    <(printf '%s\n' "${rename_actual}") >&2 || true
  exit 1
fi

# Worker deployment and maintenance compare the same immutable generation.
# An assembled application must still build and test all images on every PR.
(
  cd "${rename_repo}"
  mkdir -p apps/web/src apps/edge/src apps/processing-worker/src
  echo input > apps/processing-worker/src/original.rs
  git add .
  git commit --quiet -m worker-input
  prior="$(git rev-parse HEAD)"
  echo web > apps/web/src/ui.tsx
  git add .
  git commit --quiet -m web-only
  web_input="$(git rev-parse HEAD)"
  echo edge > apps/edge/src/handler.ts
  git add .
  git commit --quiet -m edge-only
  frontend="$(git rev-parse HEAD)"
  "${range_classifier}" "${prior}" "${frontend}" | grep -Fx 'analysis_image=true' >/dev/null
  "${range_classifier}" --worker "${prior}" "${frontend}" | grep -Fx 'analysis_image=false' >/dev/null
  "${range_classifier}" --worker "${prior}" "${web_input}" | grep -Fx 'analysis_image=false' >/dev/null
  "${range_classifier}" --worker "${web_input}" "${frontend}" | grep -Fx 'analysis_image=false' >/dev/null
  echo config > fly.analysis.toml
  git add .
  git commit --quiet -m config
  "${range_classifier}" --worker "${prior}" "$(git rev-parse HEAD)" | grep -Fx 'analysis_image=true' >/dev/null
  git mv apps/processing-worker/src/original.rs apps/web/src/moved.rs
  git commit --quiet -m moved
  "${range_classifier}" --worker "$(git rev-parse HEAD^)" "$(git rev-parse HEAD)" | grep -Fx 'analysis_image=true' >/dev/null
  echo unknown > future-input
  git add .
  git commit --quiet -m unknown
  "${range_classifier}" --worker "$(git rev-parse HEAD^)" "$(git rev-parse HEAD)" | grep -Fx 'analysis_image=true' >/dev/null
)

# Match the PR checkout: a synthetic merge plus its two parents, without their
# shared ancestor. Classification compares endpoint trees, not a merge base.
git -C "${rename_repo}" checkout --quiet -b updated-base "${rename_base}"
mkdir -p "${rename_repo}/docs"
# An unrelated Worker update present only on the base must not select its gates.
mkdir -p "${rename_repo}/apps/processing-worker/tests"
printf '%s\n' base-only > "${rename_repo}/apps/processing-worker/tests/new.rs"
printf '%s\n' base-only > "${rename_repo}/docs/base-only.md"
git -C "${rename_repo}" add .
git -C "${rename_repo}" commit --quiet -m updated-base
updated_base="$(git -C "${rename_repo}" rev-parse HEAD)"
git -C "${rename_repo}" merge --quiet --no-ff "${rename_head}" -m pull-request-merge
shallow_repo="${test_root}/shallow-pr"
git clone --quiet --no-checkout --depth=2 "file://${rename_repo}" "${shallow_repo}"
[[ "$(git -C "${shallow_repo}" rev-parse --is-shallow-repository)" == true ]]
if git -C "${shallow_repo}" cat-file -e "${rename_base}^{commit}" 2>/dev/null; then
  echo "Shallow PR fixture unexpectedly includes the shared ancestor." >&2
  exit 1
fi
merge_sha="$(git -C "${shallow_repo}" rev-parse HEAD)"
shallow_actual="$(
  cd "${shallow_repo}"
  "${range_classifier}" "${updated_base}" "${rename_head}" "${merge_sha}"
)"
if [[ "${shallow_actual}" != "${api_runtime}" ]]; then
  echo "Shallow PR classification lost a renamed production input." >&2
  exit 1
fi
if (cd "${shallow_repo}" && "${range_classifier}" "${rename_base}" "${rename_head}") >/dev/null 2>&1; then
  echo "Missing comparison commits must fail closed." >&2
  exit 1
fi

reject_range() {
  local output
  if output="$(cd "${shallow_repo}" && "${range_classifier}" "$@" 2>/dev/null)" || [[ -n "${output}" ]]; then
    echo 'Expected an invalid range to fail without emitting a decision.' >&2
    exit 1
  fi
}
reject_range --worker "${updated_base}" "${rename_head}" "${merge_sha}"
reject_range "${rename_head}" "${updated_base}" "${merge_sha}"
reject_range "${updated_base}" "${rename_head}" "${rename_head}"
reject_range "${updated_base}" HEAD "${merge_sha}"
# A failing diff can emit a valid-looking list before exiting nonzero.
mkdir -p "${test_root}/bin"
export REAL_GIT
REAL_GIT="$(command -v git)"
cat > "${test_root}/bin/git" <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == diff && "$2" == --no-renames ]]; then
  printf 'docs/partial.md\0'
  exit 1
fi
exec "${REAL_GIT}" "$@"
EOF
chmod +x "${test_root}/bin/git"
PATH="${test_root}/bin:${PATH}" reject_range --worker "${updated_base}" "${rename_head}"
PATH="${test_root}/bin:${PATH}" reject_range "${updated_base}" "${rename_head}" "${merge_sha}"

# A docs-only PR still has a mandatory whitespace check.
git -C "${rename_repo}" checkout --quiet -b whitespace "${updated_base}"
printf 'bad whitespace   \n' > "${rename_repo}/docs/new.md"
git -C "${rename_repo}" add docs
git -C "${rename_repo}" commit --quiet -m whitespace
bad_sha="$(git -C "${rename_repo}" rev-parse HEAD)"
git -C "${rename_repo}" checkout --quiet -b whitespace-merge "${updated_base}"
git -C "${rename_repo}" merge --quiet --no-ff "${bad_sha}" -m whitespace-merge
shallow_repo="${rename_repo}" reject_range "${updated_base}" "${bad_sha}" "$(git -C "${rename_repo}" rev-parse HEAD)"

assert_case docs-only "${none}" docs/README.md
assert_case actionlint-only "${actionlint_policy}" scripts/ci/actionlint.sh
assert_case dev-launcher "${web_only}" apps/web/scripts/dev-local.mts
assert_case shared-process "$(expected web_checks web runtime system_e2e)" apps/web/scripts/process.mts
assert_case shared-runner-setup "$(expected web_checks system_e2e)" apps/web/scripts/e2e/settle.mts
assert_case browser-runner "$(expected web system_e2e)" scripts/e2e/run-system.mts
assert_case worker-e2e "$(expected web analysis_image system_e2e)" scripts/e2e/series-analysis-control-plane-smoke.mts
assert_case runtime-e2e "$(expected web runtime system_e2e)" scripts/e2e/runtime-smoke.mts
assert_case ops-dispatcher "${policy_only}" scripts/ops/analysis.sh
assert_case ops-orchestration "${policy_only}" scripts/ops/analysis-maintain.sh
assert_case policy-runner "${policy_only}" scripts/ci/check-policy.sh
assert_case package-scripts \
  "$(expected web_checks web_ui edge_checks web runtime workflow policy_scripts system_e2e)" package.json
assert_case unknown-ops-script \
  "$(expected web_ui web_checks edge_checks api web analysis analysis_release analysis_image runtime workflow actionlint go_runtime go_tools policy_scripts system_e2e)" \
  scripts/ops/new-operation.sh
assert_case policy-fixture "${policy_only}" scripts/ci/test-validate-runtime-deployment.sh
assert_case job-diagnostics "${policy_only}" scripts/ci/summarize-pr-jobs.sh
assert_case required-gate "$(expected workflow go_tools policy_scripts)" scripts/ci/check-workflow-gates.sh
assert_case test-report "$(expected api web web_checks workflow actionlint policy_scripts go_tools)" .github/actions/report-tests/action.yml
assert_case release-policy "${policy_only}" scripts/ci/check-pr-branch-policy.sh
assert_case release-notes-extractor "${policy_only}" scripts/ci/extract-release-notes.sh
assert_case range-classifier "${policy_only}" scripts/ci/classify-git-range.sh
assert_case migration-source \
  "$(expected api web analysis analysis_image runtime workflow policy_scripts system_e2e)" \
  scripts/ci/resolve-momo-db-migrations.sh
assert_case workflow-linter-config "$(expected workflow actionlint policy_scripts go_tools)" .github/actionlint.yaml
assert_case production-setup "$(expected workflow actionlint policy_scripts go_tools)" .github/actions/setup-production/action.yml
for script in deploy-runtime deploy-processing-worker push-candidate-image release-edge; do
  assert_case "release-${script}" "$(expected system_e2e workflow policy_scripts go_tools)" "scripts/ci/${script}.sh"
done
for script in require-current-release release-receipt deployment-summary publish-runtime-release; do
  assert_case "release-${script}" "$(expected workflow policy_scripts go_tools)" "scripts/ci/${script}.sh"
done
assert_case release-notes-renderer "${policy_only}" scripts/ci/runtime-release-notes.sh
assert_case image-validator \
  "$(expected runtime workflow policy_scripts)" \
  scripts/ci/validate-runtime-image.sh
assert_case unknown-validator \
  "$(expected web_ui web_checks edge_checks api web analysis analysis_release analysis_image runtime workflow actionlint go_runtime go_tools policy_scripts system_e2e)" \
  scripts/ci/validate-new-boundary.sh
assert_case api-source "${api_runtime}" apps/api/src/main/scala/momo/api/Main.scala
assert_case http4s-ref "${http4s_ref}" .http4s-ref
assert_case http4s-builder "${http4s_builder}" scripts/ci/build-http4s-patch.sh
assert_case api-test "${api_only}" apps/api/src/test/scala/momo/api/http/HttpAppSpec.scala
assert_case openapi "${api_web}" apps/api/openapi.yaml
assert_case openapi-policy "${web_only}" apps/api/redocly.yaml
assert_case web-test "${web_only}" apps/web/src/features/events/foo.test.tsx
assert_case web-test-support "${web_browser}" apps/web/src/test/render.tsx
assert_case browser-shared-factory "${web_browser}" \
  apps/web/src/test/factories/matchDetail.ts
assert_case browser-shared-masters "${web_browser}" \
  apps/web/src/test/msw/fixtures.ts
assert_case browser-shared-analysis "${web_browser}" \
  apps/web/src/test/msw/seriesAnalysisFixtures.ts
assert_case browser-shared-async-control "${web_browser}" \
  apps/web/src/test/deferred.ts
assert_case web-build-checker "${web_browser}" apps/web/scripts/check-built-theme.mts
assert_case web-quality-script "${web_only}" apps/web/scripts/generate-api.mts
assert_case web-lint-config "${web_only}" apps/web/oxlint.config.ts
assert_case analysis-test "${analysis_only}" apps/processing-worker/tests/parent_liveness.rs
assert_case worker-profile "$(expected system_e2e analysis analysis_release)" apps/processing-worker/Cargo.toml
assert_case worker-release-config "$(expected system_e2e analysis analysis_release)" apps/processing-worker/.cargo/config.toml
assert_case worker-quality "$(expected analysis analysis_release workflow go_tools actionlint policy_scripts)" .github/workflows/worker-quality.yml
assert_case worker-setup "$(expected analysis analysis_release workflow go_tools actionlint policy_scripts)" .github/actions/setup-worker/action.yml
assert_case worker-with-web-test "$(expected system_e2e analysis web_checks)" apps/processing-worker/src/lib.rs apps/web/src/ui.test.ts
assert_case analysis-source "${analysis_image}" apps/processing-worker/src/main.rs
assert_case analysis-production-workflow \
  "$(expected workflow actionlint policy_scripts go_tools)" \
  .github/workflows/analysis-production.yml
assert_case processing-worker-workflow \
  "$(expected system_e2e analysis_image workflow actionlint policy_scripts go_tools)" \
  .github/workflows/processing-worker.yml
assert_case processing-worker-script \
  "$(expected analysis analysis_image workflow policy_scripts)" \
  scripts/ci/processing-worker-image-smoke.sh
assert_case worker-db-tests "$(expected analysis workflow policy_scripts)" \
  scripts/ci/worker-ignored-tests.sh scripts/ci/worker-ignored-tests.txt
assert_case series-analysis-script \
  "$(expected web analysis_image system_e2e)" \
  scripts/e2e/series-analysis-control-plane-smoke.mts
assert_case web-edge "$(expected edge_checks web system_e2e)" apps/edge/src/index.ts
assert_case web-edge-test "$(expected web edge_checks)" apps/edge/scripts/edge.test.mts
assert_case web-edge-producer "$(expected web_ui web_checks edge_checks system_e2e workflow actionlint policy_scripts go_tools)" .github/workflows/web.yml
assert_case runtime-tool "${runtime_go}" apps/runtime/cmd/momo-runtime-tool/main.go
assert_case runtime-tool-go-mod "$(expected system_e2e runtime workflow go_runtime go_tools)" apps/runtime/go.mod
assert_case runtime-tool-go-sum "${runtime_go}" apps/runtime/go.sum
assert_case runtime-unit "$(expected workflow go_runtime)" apps/runtime/cmd/momo-runtime-tool/main_test.go
assert_case development-go-mod "$(expected workflow go_tools policy_scripts)" scripts/tools/go.mod
assert_case development-go-sum "$(expected workflow go_tools policy_scripts)" scripts/tools/go.sum
assert_case development-tool "${go_only}" scripts/tools/cmd/ocr-evaluation-audit/main.go
assert_case runtime-db-contract "${runtime_go}" contracts/runtime-db-contract.json
assert_case runtime-memory-smoke \
  "$(expected runtime workflow policy_scripts)" \
  scripts/ci/runtime-memory-smoke.sh
assert_case runtime-memory-check "$(expected system_e2e workflow policy_scripts)" scripts/ci/runtime-memory-check.sh
assert_case runtime-release-workflow \
  "$(expected workflow actionlint policy_scripts go_tools)" \
  .github/workflows/runtime-release.yml
assert_case runtime-build "$(expected system_e2e workflow actionlint policy_scripts go_tools)" .github/workflows/runtime.yml
assert_case candidate-loader "$(expected system_e2e workflow actionlint policy_scripts go_tools)" .github/actions/load-candidates/action.yml
assert_case candidate-manifest "$(expected system_e2e workflow policy_scripts)" scripts/ci/candidate-manifest.sh
assert_case manifest-validator "$(expected system_e2e workflow go_tools policy_scripts)" scripts/tools/internal/cievidence/manifest.go
assert_case deploy-workflow \
  "$(expected system_e2e runtime workflow actionlint policy_scripts go_tools)" \
  .github/workflows/deploy.yml
assert_case shared-schema "${all}" docs/schemas/series-analysis-v1.json
assert_case orchestrator "${orchestrator}" .github/workflows/pr.yml
assert_case unknown-path "$(expected web_ui web_checks edge_checks api web analysis analysis_release analysis_image runtime system_e2e workflow actionlint policy_scripts go_runtime go_tools)" config/unknown-release-input.toml

assert_case 'System workflow selects both candidate producers' \
  "$(expected web workflow actionlint policy_scripts go_tools system_e2e)" \
  '.github/workflows/system-e2e.yml'

assert_case web-production "$(expected web_checks web_ui web runtime system_e2e)" apps/web/src/features/ocr/Upload.tsx
assert_case worker-assembled-fixture "${analysis_image}" apps/processing-worker/src/ocr/control/tests.rs
assert_case worker-testdata "${analysis_image}" apps/processing-worker/testdata/ocr-submission-v2.json
assert_case browser-runner-unit "${web_only}" apps/web/scripts/e2e/ocr-fixtures.test.mts
assert_case runner-units "$(expected web root_checks)" scripts/e2e/runtime-smoke.test.mts scripts/e2e/worker-smoke-support.test.mts
assert_case docker-runtime "$(expected runtime system_e2e workflow go_tools)" Dockerfile
assert_case deployment-config "$(expected runtime system_e2e)" deploy/entrypoint.sh
assert_case runtime-config "$(expected runtime system_e2e)" fly.toml
assert_case browser-config "$(expected web_checks web_ui web runtime system_e2e)" apps/web/playwright.system.config.ts
assert_case mixed-test-and-source "$(expected web_checks web_ui api web runtime system_e2e)" apps/api/src/test/Unit.scala apps/web/src/main.tsx
assert_case mixed-units "$(expected web_checks api web analysis)" apps/api/src/test/Unit.scala apps/web/src/features/Foo.test.tsx apps/processing-worker/tests/parent_liveness.rs

assert_case shared-toolchain "$(expected web_ui web_checks edge_checks api web analysis analysis_release analysis_image runtime system_e2e workflow go_runtime go_tools)" mise.toml
assert_case unknown-go-workspace "$(expected web_ui web_checks edge_checks api web analysis analysis_release analysis_image runtime system_e2e workflow actionlint policy_scripts go_runtime go_tools)" go.work
assert_case both-go-modules "$(expected runtime system_e2e workflow go_runtime go_tools policy_scripts)" \
  apps/runtime/go.mod scripts/tools/go.mod
assert_case both-go-test-modules "$(expected workflow go_runtime go_tools)" \
  apps/runtime/cmd/momo-runtime-tool/main_test.go scripts/tools/cmd/linux-memory-snapshot/main_test.go
assert_case workflow-lint-selects-both-modules "$(expected workflow actionlint go_runtime go_tools policy_scripts)" \
  .github/workflows/workflow-lint.yml

assert_case ci-data-command "$(expected workflow go_tools policy_scripts)" scripts/tools/cmd/ci-tool/main.go
assert_case ci-data-validator "$(expected workflow go_tools policy_scripts)" scripts/tools/internal/cievidence/provenance.go
assert_case ci-tool-setup "$(expected api web_checks system_e2e workflow actionlint go_tools policy_scripts)" .github/actions/setup-ci-tool/action.yml
assert_case ci-tool-build "${policy_only}" scripts/ci/build-ci-tool.sh

assert_case ui-browser-test "${web_browser}" apps/web/e2e/ui/design-system.spec.ts
assert_case ui-browser-config "${web_browser}" apps/web/playwright.ui.config.ts
assert_case system-browser-test "$(expected web_checks web_ui web system_e2e)" apps/web/e2e/system/records.spec.ts
assert_case recovery-browser-test "$(expected web_checks web_ui web system_e2e)" apps/web/e2e/recovery/ocr.spec.ts
assert_case system-session-fixture "${api_runtime}" apps/api/src/e2e-fixture/scala/momo/api/e2e/SessionFixture.scala
assert_case e2e-artifact-loader "$(expected system_e2e workflow policy_scripts)" scripts/ci/load-e2e-artifacts.sh
assert_case e2e-artifact-loader-test "${policy_only}" scripts/ci/test-load-e2e-artifacts.sh
assert_case e2e-artifact-validator "$(expected system_e2e workflow go_tools policy_scripts)" \
  scripts/tools/internal/cievidence/e2e.go
assert_case e2e-artifact-validator-test "$(expected workflow go_tools policy_scripts)" \
  scripts/tools/internal/cievidence/e2e_test.go
assert_case e2e-local-preparation "$(expected web analysis_image system_e2e)" scripts/e2e/prepare.mts

assert_case go-setup "$(expected api web_checks system_e2e workflow actionlint policy_scripts go_tools go_runtime)" .github/actions/setup-go-module/action.yml
assert_case cache-only "$(expected workflow actionlint policy_scripts go_tools)" .github/workflows/image-cache.yml
assert_case cache-targets "${policy_only}" scripts/ci/image-cache-targets.sh
assert_case cache-diagnostic "${policy_only}" scripts/ci/cache-summary.sh
assert_case db-setup "$(expected api analysis system_e2e workflow actionlint policy_scripts go_tools)" .github/actions/checkout-momo-db/action.yml
assert_case api-setup "$(expected api http4s_patch workflow actionlint policy_scripts go_tools)" .github/actions/setup-api/action.yml
assert_case unknown-action "$(expected api web_checks web_ui analysis analysis_release edge_checks system_e2e workflow actionlint go_runtime go_tools policy_scripts)" .github/actions/new/action.yml
assert_case integration-db-version "$(expected api workflow go_tools)" apps/api/src/test/scala/momo/api/integration/IntegrationDb.scala
assert_case shared-worker-toolchain "$(expected analysis analysis_release system_e2e workflow go_tools)" rust-toolchain.toml
assert_case node-setup "$(expected web_ui web_checks edge_checks system_e2e workflow actionlint policy_scripts go_tools)" .github/actions/setup-node-project/action.yml
assert_case edge-fixture "$(expected web edge_checks)" apps/edge/fixtures/assets/app.js
assert_case edge-lock "$(expected workflow go_tools system_e2e edge_checks)" apps/edge/pnpm-lock.yaml
assert_case web-lock "$(expected workflow go_tools system_e2e web_checks web_ui)" apps/web/pnpm-lock.yaml
assert_case mixed-locks "$(expected workflow go_tools system_e2e web_checks web_ui edge_checks)" apps/web/pnpm-lock.yaml apps/edge/pnpm-lock.yaml
assert_case distribution "$(expected system_e2e)" scripts/build/distribution.mts
assert_case assembly-unit "$(expected web root_checks)" scripts/build/distribution.test.mts

echo "Change classifier tests passed."
