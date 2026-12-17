#!/usr/bin/env bash
# A failed mutation can leave an active version behind. Record uncertainty
# independently of the exit status and never infer rollback from a failure.
set -euo pipefail
state() {
  case "$1" in
    success) echo success ;;
    skipped) echo not_started ;;
    failure) if [[ "${2:-}" == mutation ]]; then echo unknown; else echo failed; fi ;;
    *) echo unknown ;;
  esac
}

runtime="$(state "${RUNTIME_RESULT:-}" mutation)"
mkdir -p runtime-production-evidence
file="runtime-production-evidence/rollout.json"
jq -n --arg attempt "${GITHUB_RUN_ATTEMPT:?}" --arg sha "${GITHUB_SHA:?}" \
  --arg admission "$(state "${ADMISSION_RESULT:-}")" --arg preflight "$(state "${PREFLIGHT_RESULT:-}")" \
  --arg runtime "${runtime}" --arg identity "$(state "${IDENTITY_RESULT:-}")" \
  --arg edge "$(state "${EDGE_RESULT:-}" mutation)" --arg provenance "$(state "${PROVENANCE_RESULT:-}")" \
  --arg smoke "$(state "${SMOKE_RESULT:-}")" --arg worker "$(state "${WORKER_RESULT:-}" mutation)" \
  --arg receipt "$(state "${RECEIPT_RESULT:-}")" \
  '{schemaVersion:1,commit:$sha,attempt:$attempt,stages:{admission:$admission,preflight:$preflight,
    runtime:$runtime,identity:$identity,edge:$edge,provenance:$provenance,smoke:$smoke,worker:$worker,receipt:$receipt}}' > "${file}"

{
  echo '### Deployment stages'
  echo '| Stage | Outcome |'
  echo '| --- | --- |'
  jq -r '.stages | to_entries[] | "| \(.key) | \(.value) |"' "${file}"
  echo
  if [[ "${RECEIPT_RESULT:-}" == success ]]; then
    echo 'Deployment verified. If maintenance or publication fails, re-run failed jobs only.'
  elif [[ "${runtime}" == not_started && "${ADMISSION_RESULT:-}" == success ]]; then
    echo 'No service was changed by this attempt. Resolve the failed preparation step and retry only for the current release.'
  else
    echo 'Check the serving versions and evidence before recovery. Avoid replaying deployment or rolling back only one component.'
  fi
} >> "${GITHUB_STEP_SUMMARY:?}"
