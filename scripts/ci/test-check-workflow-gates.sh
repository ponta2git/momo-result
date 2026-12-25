#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export PR_BASE_REF=develop CLASSIFY_RESULT=success BRANCH_POLICY_RESULT=success
export PUBLIC_SAFETY_RESULT=success PUBLIC_SAFETY_CHECKS='public-safety=success'
export WORKFLOW_LINT_RESULT=skipped API_RESULT=skipped WEB_RESULT=skipped
export WORKER_QUALITY_RESULT=skipped WORKER_RESULT=skipped RUNTIME_RESULT=skipped SYSTEM_E2E_RESULT=skipped
export PR_SELECTION GITHUB_STEP_SUMMARY=''
select_paths() {
  PR_SELECTION="$(printf '%s\0' "$@" | scripts/ci/classify-changes.sh |
    jq -Rn '[inputs | split("=") | {key: .[0], value: .[1]}] | from_entries')"
}

pass() {
  env "$@" scripts/ci/check-workflow-gates.sh pr >/dev/null
}

reject() {
  if pass "$@" 2>/dev/null; then
    echo "Invalid PR gate accepted: $1" >&2
    exit 1
  fi
}

select_paths docs/README.md
pass
reject WEB_RESULT=success
reject PR_BASE_REF=other
reject CLASSIFY_RESULT=failure
reject PUBLIC_SAFETY_CHECKS=''
select_paths .github/workflows/pr.yml apps/runtime/go.mod
pass PR_BASE_REF=master
reject PR_BASE_REF=master RUNTIME_RESULT=success
for gate in BRANCH_POLICY_RESULT CLASSIFY_RESULT PUBLIC_SAFETY_RESULT; do
  reject PR_BASE_REF=master "${gate}=failure"
done
for change in 'del(.web_checks)' '.web_checks = "invalid"' '.analysis_image = "false"' '.unused = "false"'; do
  reject PR_BASE_REF=master PR_SELECTION="$(jq -c "${change}" <<<"${PR_SELECTION}")"
done

select_paths apps/web/src/login.test.ts
pass WEB_RESULT=success WEB_CHECKS='scripts=skipped unit=success web=success ui=skipped edge=skipped edge-check=skipped distribution=skipped'
reject WEB_RESULT=success WEB_CHECKS='scripts=skipped unit=skipped web=success ui=skipped edge=skipped edge-check=skipped distribution=skipped'
reject WEB_RESULT=success WEB_CHECKS='scripts=skipped unit=success web=success ui=skipped edge=success edge-check=skipped distribution=skipped'
select_paths apps/processing-worker/tests/cli.rs
pass WORKER_QUALITY_RESULT=success WORKER_QUALITY_CHECKS='analysis-worker=success release=skipped'
select_paths apps/edge/src/index.ts
edge=(
  WEB_RESULT=success
  WEB_CHECKS='scripts=success unit=skipped web=success ui=skipped edge=success edge-check=success distribution=success'
  WORKER_RESULT=success WORKER_CHECKS='runtime-image=success controlled-worker=success'
  RUNTIME_RESULT=success RUNTIME_CHECKS='dockerfile-lint=success runtime-image=success'
  SYSTEM_E2E_RESULT=success SYSTEM_E2E_CHECKS=system=success
)
pass "${edge[@]}"
reject "${edge[@]}" WORKER_RESULT=skipped
reject "${edge[@]}" WEB_CHECKS='scripts=success unit=skipped web=success ui=skipped edge=success edge-check=skipped distribution=success'
select_paths scripts/ci/check-pr-branch-policy.sh
pass WORKFLOW_LINT_RESULT=success WORKFLOW_LINT_CHECKS='actionlint=skipped go-runtime=skipped go-tools=skipped policy-scripts=success'

# Exercise all optional jobs, including each child's missing and non-success states.
select_paths .github/workflows/pr.yml apps/runtime/go.mod
export WORKFLOW_LINT_RESULT=success API_RESULT=success WEB_RESULT=success
export WORKER_QUALITY_RESULT=success WORKER_RESULT=success RUNTIME_RESULT=success SYSTEM_E2E_RESULT=success
export WORKFLOW_LINT_CHECKS='actionlint=success go-runtime=success go-tools=success policy-scripts=success'
export API_CHECKS='http4s-patch=success quality=success test=success external-services=success'
export WEB_CHECKS='scripts=success unit=success web=success ui=success edge=success edge-check=success distribution=success'
export WORKER_QUALITY_CHECKS='analysis-worker=success release=success'
export WORKER_CHECKS='runtime-image=success controlled-worker=success'
export RUNTIME_CHECKS='dockerfile-lint=success runtime-image=success'
export SYSTEM_E2E_CHECKS='system=success'
pass
# The full master decision must ignore PR inputs, including a lightweight PR base.
PR_SELECTION='' PR_BASE_REF=master scripts/ci/check-workflow-gates.sh release >/dev/null
for gate in PUBLIC_SAFETY WORKFLOW_LINT API WEB WORKER_QUALITY WORKER RUNTIME SYSTEM_E2E; do
  var="${gate}_CHECKS"
  reject "${var}="
  if env "${var}=" scripts/ci/check-workflow-gates.sh release >/dev/null 2>&1; then
    echo "Release accepted missing ${gate} jobs." >&2
    exit 1
  fi
  for invalid in skipped cancelled failure unknown ''; do
    reject "${gate}_RESULT=${invalid}"
    for child in ${!var}; do
      reject "${var}=${!var/${child}/${child%=*}=${invalid}}"
    done
  done
done
echo 'PR and release gate tests passed.'
