#!/usr/bin/env bash
# This check runs under the same production lock as the manual maintenance job.
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }
[[ "${GITHUB_EVENT_NAME:?}" == push && "${GITHUB_REF:?}" == refs/heads/master &&
   "${GITHUB_SHA:?}" =~ ^[0-9a-f]{40}$ && "${GITHUB_RUN_ID:?}" =~ ^[1-9][0-9]*$ &&
   "${GITHUB_RUN_ATTEMPT:?}" =~ ^[1-9][0-9]*$ ]] || fail 'Expected a master push.'
repo="repos/${GITHUB_REPOSITORY:?}"

case "${1:-}" in
  fresh)
    # Check each past attempt, including ones omitted from the latest jobs list.
    # A timeout or cancellation after admission is NOT proof of no side effects.
    for ((i = 1; i < GITHUB_RUN_ATTEMPT; i++)); do
      gh api --paginate --slurp "${repo}/actions/runs/${GITHUB_RUN_ID}/attempts/${i}/jobs?per_page=100" |
        jq -e --arg sha "${GITHUB_SHA}" --argjson run "${GITHUB_RUN_ID}" --argjson attempt "${i}" '
          .[0].total_count as $count | [.[].jobs[]] |
          ($count > 0 and length == $count and (unique_by(.id) | length) == $count) and
          all(.[]; .run_id == $run and .run_attempt == $attempt and .head_sha == $sha and
            (.name | type == "string")) and
          all(.[] | select(.name == "deploy");
            .status == "completed" and ((.conclusion == "skipped" and .steps == []) or
            ((.conclusion == "failure" or .conclusion == "cancelled" or .conclusion == "timed_out") and
             [.steps[] | select(.name == "Apply verified Runtime") | .conclusion] == ["skipped"])))
        ' > /dev/null || fail 'Previous deployment may have started. Verify the serving state before recovery. Do not replay deployment.'
    done
    ;;
  current) ;;
  *) exit 2 ;;
esac

gh api "${repo}/git/ref/heads/master" |
  jq -es --arg sha "${GITHUB_SHA}" '
    length == 1 and .[0].ref == "refs/heads/master" and
    .[0].object.type == "commit" and .[0].object.sha == $sha
  ' > /dev/null || fail 'Cannot confirm the current master commit. Do not deploy a superseded candidate.'
