#!/usr/bin/env bash
set -euo pipefail

# Only report exact hits exposed by the setup action. An absent output does
# not prove a miss. Cache restoration is never evidence for a required gate.
case "${1:-}" in
  pnpm | sbt | go | cargo) ;;
  *) exit 2 ;;
esac
case "${CACHE_HIT:-}" in
  true) result=hit ;;
  false) result='no exact hit' ;;
  *) result=unknown ;;
esac
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf -- '- %s cache: %s\n' "$1" "${result}" >> "${GITHUB_STEP_SUMMARY}"
fi
