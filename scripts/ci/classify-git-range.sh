#!/usr/bin/env bash
set -euo pipefail

worker_only=false
if [[ "${1:-}" == --worker ]]; then
  [[ "$#" == 3 ]] || exit 2
  shift
  worker_only=true
fi

if [[ "$#" -lt 2 || "$#" -gt 3 ]]; then
  echo "Usage: $0 <base-commit> <head-commit> [pr-merge-commit] | --worker <deployed> <release>" >&2
  exit 2
fi

base="$1"
target="$2"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
for commit in "$@"; do
  [[ "${commit}" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid comparison revision.' >&2; exit 1; }
  git cat-file -e "${commit}^{commit}"
done

if [[ "$#" == 3 ]]; then
  # All PR jobs check out the prospective merge. The base can have advanced
  # since the branch was created. Its independent changes are not this PR's.
  if [[ "$(git rev-parse HEAD)" != "$3" || "$(git show -s --format=%P "$3")" != "$1 $2" ]]; then
    echo 'Checkout does not match the expected PR merge and parents.' >&2
    exit 1
  fi
  target="$3"
  git diff --check "${base}" "${target}" -- >&2
fi

# Never publish partial decisions when Git (or the classifier) fails.
changes=(git diff --no-renames --name-only -z "${base}" "${target}" --)
if [[ "${worker_only}" == true ]]; then
  # Web and Edge require a Worker for system tests, but neither is an input to
  # its deployment. Preserve both sides of renames and fail closed elsewhere.
  changes+=(':(top,exclude,glob)apps/web/**' ':(top,exclude,glob)apps/edge/**')
fi
selection="$("${changes[@]}" |
  "${script_dir}/classify-changes.sh")"
[[ -n "${selection}" ]]
printf '%s\n' "${selection}"
