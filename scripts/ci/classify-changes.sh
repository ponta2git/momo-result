#!/usr/bin/env bash
set -euo pipefail

api=false
web=false
web_checks=false
web_ui=false
root_checks=false
edge_checks=false
analysis=false
analysis_release=false
analysis_image=false
runtime=false
# Assembled system inputs are independent of each application quality gate.
system_e2e=false
http4s_patch=false
actionlint=false
go_runtime=false
go_tools=false
policy_scripts=false
workflow=false

select_all() {
  api=true
  web_checks=true
  web_ui=true
  edge_checks=true
  analysis=true
  system_e2e=true
}

while IFS= read -r -d '' path; do
  [[ "${path}" == scripts/ci/* || "${path}" == scripts/ops/* ]] && policy_scripts=true
  if [[ "${path}" == .github/workflows/* || "${path}" == .github/actions/* || "${path}" == .github/actionlint.yaml ]]; then
    actionlint=true
    policy_scripts=true
    go_tools=true
  fi
  [[ "${path}" == apps/runtime/* ]] && go_runtime=true
  [[ "${path}" == scripts/tools/* ]] && go_tools=true

  # Run the toolchain parity contracts when any of their inputs changes.
  case "${path}" in
    Dockerfile | apps/processing-worker/Dockerfile | rust-toolchain.toml | \
      apps/runtime/go.mod | scripts/ci/build-http4s-patch.sh | \
      apps/api/build.sbt | apps/api/project/build.properties | \
      apps/api/src/test/scala/momo/api/integration/IntegrationDb.scala | \
      scripts/ci/apply-momo-db-migrations.sh | scripts/e2e/postgres.mts | \
      scripts/e2e/worker-smoke-support.mts | pnpm-lock.yaml | apps/web/pnpm-lock.yaml | \
      apps/edge/pnpm-lock.yaml)
      go_tools=true
      ;;
  esac

  case "${path}" in
    apps/edge/*.test.* | apps/edge/fixtures/*)
      edge_checks=true
      ;;
    apps/edge/*)
      edge_checks=true
      system_e2e=true
      ;;
    apps/api/openapi.yaml)
      web_ui=true
      system_e2e=true
      api=true
      web_checks=true
      ;;
    apps/api/redocly.yaml)
      web_checks=true
      ;;
    apps/api/src/test/*)
      api=true
      ;;
    apps/api/*)
      system_e2e=true
      api=true
      ;;
    apps/web/scripts/e2e/*.test.*)
      web_checks=true
      ;;
    apps/web/scripts/e2e/*.mts | apps/web/scripts/process.mts)
      web_checks=true
      system_e2e=true
      ;;
    apps/web/scripts/check-built-theme.mts | apps/web/e2e/ui/* | apps/web/playwright.ui.config.ts | apps/web/src/test/*)
      # UI contracts share the factories, MSW fixtures and deferred responses.
      web_checks=true
      web_ui=true
      ;;
    apps/web/src/*.test.* | apps/web/src/*.spec.* | \
      apps/web/scripts/* | apps/web/oxlint.config.ts | apps/web/vitest.config.*)
      web_checks=true
      ;;
    apps/web/*)
      web_checks=true
      web_ui=true
      system_e2e=true
      ;;
    apps/processing-worker/tests/*)
      analysis=true
      ;;
    apps/processing-worker/Cargo.toml | apps/processing-worker/*/Cargo.toml | \
      apps/processing-worker/Cargo.lock | apps/processing-worker/.cargo/* | \
      apps/processing-worker/Dockerfile | rust-toolchain.toml)
      analysis=true
      analysis_release=true
      system_e2e=true
      ;;
    apps/processing-worker/* | fly.analysis.toml)
      # The assembled worker imports fixtures from src/**/tests.rs too.
      analysis=true
      system_e2e=true
      ;;
    Dockerfile | deploy/* | fly.toml)
      system_e2e=true
      ;;
    contracts/runtime-db-contract.json)
      system_e2e=true
      go_runtime=true
      ;;
    apps/runtime/*_test.go)
      # Go module tests run in workflow-lint. The runtime binary excludes _test.go.
      ;;
    apps/runtime/*)
      system_e2e=true
      ;;
    .dockerignore)
      system_e2e=true
      ;;
    .momo-db-ref | scripts/ci/apply-momo-db-migrations.sh | scripts/ci/resolve-momo-db-migrations.sh)
      analysis=true
      system_e2e=true
      api=true
      ;;
    .http4s-ref | scripts/ci/build-http4s-patch.sh)
      system_e2e=true
      api=true
      http4s_patch=true
      ;;
    docs/schemas/*)
      select_all
      ;;
    scripts/build/*.test.mts | scripts/e2e/*.test.mts | tsconfig.json)
      # Root script tests need neither application builds nor container images.
      root_checks=true
      ;;
    scripts/build/* | scripts/e2e/* | pnpm-lock.yaml | pnpm-workspace.yaml)
      system_e2e=true
      ;;
    package.json)
      web_checks=true
      web_ui=true
      edge_checks=true
      system_e2e=true
      policy_scripts=true
      ;;
    mise.toml)
      analysis_release=true
      go_runtime=true
      go_tools=true
      select_all
      ;;
    scripts/ci/deploy-processing-worker.sh)
      # A change to the arguments used to start a Worker must prevent reuse.
      analysis_image=true
      go_tools=true
      ;;
    scripts/ci/deploy-runtime.sh | scripts/ci/push-candidate-image.sh | scripts/ci/release-edge.sh)
      system_e2e=true
      go_tools=true
      ;;
    scripts/ci/require-current-release.sh | scripts/ci/release-receipt.sh | \
      scripts/ci/deployment-summary.sh | scripts/ci/publish-runtime-release.sh)
      go_tools=true
      ;;
    scripts/ci/cache-summary.sh | scripts/ci/image-cache-targets.sh)
      ;;
    scripts/ci/worker-ignored-tests.sh | scripts/ci/worker-ignored-tests.txt)
      # These are the host-side PostgreSQL suites in the Worker quality job.
      analysis=true
      ;;
    scripts/ci/analysis-* | scripts/ci/ocr-rust-* | scripts/ci/processing-worker-* | \
      scripts/ci/series-analysis-*)
      analysis=true
      analysis_image=true
      ;;
    scripts/ci/load-e2e-artifacts.sh | scripts/ci/candidate-manifest.sh | .github/actions/load-candidates/*)
      # Verifies and loads the System E2E test artifacts before the runner starts.
      system_e2e=true
      ;;
    scripts/ci/check-workflow-gates.sh | scripts/ci/classify-changes.sh)
      go_tools=true
      ;;
    scripts/ci/check-pr-branch-policy.sh | scripts/ci/summarize-pr-jobs.sh | \
      scripts/ci/classify-git-range.sh | \
      scripts/ci/extract-release-notes.sh | scripts/ci/runtime-release-notes.sh)
      ;;
    scripts/ci/runtime-* | scripts/ci/start-runtime-container.sh | \
      scripts/ci/validate-runtime-image.sh | scripts/ci/dockerfile-lint.sh)
      runtime=true
      ;;
    scripts/ci/ci-tool.sh | scripts/ci/build-ci-tool.sh | \
      scripts/ci/test-* | scripts/ci/check-policy.sh | \
      scripts/ci/load-analysis-candidate.sh | scripts/ci/load-runtime-image-artifact.sh | \
      scripts/ci/resolve-pushed-runtime-image.sh)
      ;;
    scripts/ci/actionlint.sh | scripts/ci/install-actionlint.sh | \
      scripts/ci/public-repo-safety-check.sh)
      [[ "${path}" == scripts/ci/public-repo-safety-check.sh ]] || actionlint=true
      ;;
    scripts/ci/*)
      actionlint=true
      analysis_release=true
      go_runtime=true
      go_tools=true
      select_all
      ;;
    scripts/ops/analysis.sh | scripts/ops/analysis-maintain.sh)
      ;;
    .github/actions/report-tests/*)
      api=true
      web_checks=true
      ;;
    .github/actions/checkout-momo-db/*)
      analysis=true
      api=true
      system_e2e=true
      ;;
    .github/actions/setup-api/*)
      http4s_patch=true
      api=true
      ;;
    .github/workflows/api.yml)
      api=true
      ;;
    .github/workflows/web.yml | .github/actions/setup-node-project/*)
      web_ui=true
      web_checks=true
      edge_checks=true
      system_e2e=true
      ;;
    .github/workflows/system-e2e.yml)
      system_e2e=true
      ;;
    .github/workflows/worker-quality.yml | .github/actions/setup-worker/*)
      analysis=true
      analysis_release=true
      ;;
    .github/workflows/processing-worker.yml)
      # Also produces the controlled E2E worker.
      system_e2e=true
      ;;
    .github/workflows/analysis-production.yml | .github/actions/setup-production/* | .github/actionlint.yaml)
      ;;
    .github/workflows/runtime.yml | .github/workflows/deploy.yml)
      # Exercise the release candidates without running the production workflow.
      system_e2e=true
      ;;
    .github/workflows/runtime-release.yml)
      ;;
    .github/workflows/pr.yml)
      analysis_release=true
      select_all
      ;;
    .github/workflows/workflow-lint.yml)
      go_runtime=true
      ;;
    .github/actions/setup-go-module/* | .github/actions/setup-ci-tool/*)
      if [[ "${path}" == .github/actions/setup-go-module/* ]]; then go_runtime=true; fi
      # Both test reporters and all candidate producers use this action.
      api=true
      web_checks=true
      system_e2e=true
      ;;
    .github/workflows/public-safety.yml | .github/workflows/image-cache.yml)
      ;;
    scripts/tools/internal/cievidence/e2e.go | scripts/tools/internal/cievidence/manifest.go)
      system_e2e=true
      policy_scripts=true
      ;;
    scripts/tools/cmd/ci-tool/* | scripts/tools/internal/ci*/* | scripts/tools/go.mod | scripts/tools/go.sum)
      policy_scripts=true
      ;;
    scripts/tools/*)
      ;;

    .github/dependabot.yml | docs/* | *.md)
      ;;
    *)
      # Unknown paths fail closed by exercising every release-relevant gate.
      analysis_release=true
      policy_scripts=true
      actionlint=true
      go_runtime=true
      go_tools=true
      select_all
      ;;
  esac
done

# The assembled suite requires all producers, not every app's host tests.
if [[ "${system_e2e}" == true ]]; then
  runtime=true
  analysis_image=true
  root_checks=true
fi
if [[ "${web_checks}" == true || "${edge_checks}" == true || "${root_checks}" == true ]]; then
  web=true
fi

if [[ "${actionlint}" == true || "${go_runtime}" == true || "${go_tools}" == true || "${policy_scripts}" == true ]]; then
  workflow=true
fi

printf 'api=%s\n' "${api}"
printf 'web=%s\n' "${web}"
printf 'web_checks=%s\n' "${web_checks}"
printf 'web_ui=%s\n' "${web_ui}"
printf 'root_checks=%s\n' "${root_checks}"
printf 'edge_checks=%s\n' "${edge_checks}"
printf 'analysis=%s\n' "${analysis}"
printf 'analysis_release=%s\n' "${analysis_release}"
printf 'analysis_image=%s\n' "${analysis_image}"
printf 'runtime=%s\n' "${runtime}"
printf 'system_e2e=%s\n' "${system_e2e}"
printf 'http4s_patch=%s\n' "${http4s_patch}"
printf 'workflow=%s\n' "${workflow}"
printf 'actionlint=%s\n' "${actionlint}"
printf 'go_runtime=%s\n' "${go_runtime}"
printf 'go_tools=%s\n' "${go_tools}"
printf 'policy_scripts=%s\n' "${policy_scripts}"
