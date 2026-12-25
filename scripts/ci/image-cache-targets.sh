#!/usr/bin/env bash
set -euo pipefail

# These are optimization hints only. The gate classifier and BuildKit's input
# hashes still determine which checks and layers actually need to run.
runtime=false
worker=false
controlled=false
if [[ "$#" == 1 && "$1" == --all ]]; then
  runtime=true
  worker=true
  controlled=true
elif [[ "$#" == 0 ]]; then
  while IFS= read -r -d '' path; do
    case "${path}" in
      .dockerignore | .github/workflows/image-cache.yml | scripts/ci/image-cache-targets.sh)
        runtime=true; worker=true; controlled=true ;;
      apps/processing-worker/testdata/*)
        controlled=true ;;
      apps/processing-worker/tests/* | apps/api/src/test/* | apps/runtime/*_test.go | apps/api/src/e2e-fixture/*)
        ;;
      apps/processing-worker/*)
        worker=true; controlled=true ;;
      docs/schemas/*)
        runtime=true; controlled=true ;;
      Dockerfile | .http4s-ref | scripts/ci/build-http4s-patch.sh | apps/api/* | apps/runtime/* | contracts/runtime-db-contract.json)
        runtime=true ;;
    esac
  done
else
  exit 2
fi
jq -cn --argjson runtime "${runtime}" --argjson worker "${worker}" --argjson controlled "${controlled}" \
  '[("runtime" | select($runtime)), ("worker" | select($worker)), ("controlled" | select($controlled))]'
