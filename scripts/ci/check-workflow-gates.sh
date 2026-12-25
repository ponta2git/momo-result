#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "Workflow gate check failed: $1" >&2
  exit 1
}

keys='api web web_checks web_ui root_checks edge_checks analysis analysis_release analysis_image runtime system_e2e http4s_patch workflow actionlint go_runtime go_tools policy_scripts'
enabled() {
  [[ " ${selected} " == *" $1 "* ]]
}

case "${1:-}" in
  release)
    # Never inherit the lighter PR decision at the final release boundary.
    selected="${keys}"
    run_selected=true
    ;;
  pr)
    [[ ${CLASSIFY_RESULT:-} == success && ${BRANCH_POLICY_RESULT:-} == success ]] ||
      fail 'classification and branch policy must both succeed'
    case "${PR_BASE_REF:?}" in
      develop) run_selected=true ;;
      master) run_selected=false ;;
      *) fail 'unsupported base' ;;
    esac

    # Check the complete decision before using it, including on lightweight release PRs.
    selected="$(jq -er --arg keys "${keys}" '
      if (keys == ($keys | split(" ") | sort)) and all(.[]; . == "true" or . == "false")
      then [to_entries[] | select(.value == "true") | .key] | join(" ")
      else error("missing, unknown, or invalid classifier output") end
    ' <<<"${PR_SELECTION:?}")" || fail 'invalid classification'

    for tool in actionlint go_runtime go_tools policy_scripts; do
      if enabled "${tool}"; then enabled workflow || fail 'missing workflow checks'; fi
    done
    if enabled http4s_patch; then enabled api || fail 'missing patch consumer'; fi
    if enabled web_ui; then enabled web_checks || fail 'missing Web UI consumer'; fi
    if enabled web_checks || enabled edge_checks || enabled root_checks; then enabled web || fail 'missing frontend checks'; fi
    if enabled analysis_release; then enabled analysis || fail 'missing Worker checks'; fi
    if enabled system_e2e; then
      if ! enabled root_checks || ! enabled runtime || ! enabled analysis_image; then fail 'missing E2E producer'; fi
    fi
    ;;
  *) fail 'expected pr or release' ;;
esac

# A successful reusable workflow can still contain skipped jobs. Compare the
# named job results with the original decision, independent of the caller's inputs.
gate() {
  local job="$1" flag="$2" expected=skipped var actual group child selector state
  shift 2
  if [[ "${flag}" == always ]] || { [[ "${run_selected}" == true ]] && enabled "${flag}"; }; then
    expected=success
  fi
  var="${job}_RESULT"
  [[ "${!var:-}" == "${expected}" ]] || fail "${job} expected ${expected}"
  if [[ "${expected}" == success ]]; then
    group=""
    for child in "$@"; do
      state=success
      if [[ "${child}" == *:* ]]; then
        state=skipped
        for selector in ${child#*:}; do
          if enabled "${selector}"; then state=success; fi
        done
      fi
      group+="${group:+ }${child%%:*}=${state}"
    done
    var="${job}_CHECKS"
    actual="${!var:-}"
    [[ "${actual}" == "${group}" ]] || fail "${job} expected ${group}"
  fi
  printf '%s %s\n' "${job}" "${expected}"
}

gate PUBLIC_SAFETY always public-safety
gate WORKFLOW_LINT workflow actionlint:actionlint go-runtime:go_runtime go-tools:go_tools policy-scripts:policy_scripts
gate API api http4s-patch quality test external-services
gate WEB web scripts:root_checks unit:web_checks 'web:web_checks system_e2e' ui:web_ui \
  'edge:edge_checks system_e2e' edge-check:edge_checks distribution:system_e2e
gate WORKER_QUALITY analysis analysis-worker release:analysis_release
gate WORKER analysis_image runtime-image controlled-worker:system_e2e
gate RUNTIME runtime dockerfile-lint runtime-image
gate SYSTEM_E2E system_e2e system
echo 'All required workflow gates passed.'

if [[ "$1" == pr && -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    printf '### PR selection\n\n'
    if [[ "${PR_BASE_REF}" == master ]]; then
      echo 'Release PR. Application gates run on the final master commit.'
    else
      printf 'Selected by changed paths: %s. Unselected suites must be skipped.\n' "${selected:-none}"
    fi
  } >>"${GITHUB_STEP_SUMMARY}" || echo '::warning::PR selection summary unavailable'
fi
