#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(mktemp -d)"
trap 'rm -rf "${root}"' EXIT
export PATH="${root}:${PATH}" GITHUB_STEP_SUMMARY="${root}/summary"
export GITHUB_REPOSITORY=example/repo GITHUB_RUN_ID=123 GITHUB_RUN_ATTEMPT=2
cat > "${root}/gh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == 'api --paginate repos/example/repo/actions/runs/123/jobs?filter=all&per_page=100' ]]
case "${SCENARIO:-}" in
  first)
    cat <<'JSON'
{"jobs":[
  {"id":1,"run_attempt":1,"name":"API","conclusion":"success",
   "created_at":"2026-06-02T00:00:00Z","started_at":"2026-06-02T00:00:05Z","completed_at":"2026-06-02T00:00:30Z"},
  {"id":2,"run_attempt":1,"name":"Web","conclusion":"success",
   "created_at":"2026-06-02T00:00:10Z","started_at":"2026-06-02T00:00:15Z","completed_at":"2026-06-02T00:00:45Z"},
  {"id":3,"run_attempt":1,"name":"System E2E","conclusion":"skipped"},
  {"id":4,"run_attempt":1,"name":"Worker quality / Explore additional property cases","conclusion":"skipped"},
  {"id":5,"run_attempt":1,"name":"Worker images","conclusion":"skipped"},
  {"id":6,"run_attempt":1,"name":"Worker quality","conclusion":"skipped"},
  {"id":7,"run_attempt":1,"name":"Worker quality / Worker release tests","conclusion":"skipped"}
]}
JSON
    exit 0 ;;
  denied) echo 'untrusted API error' >&2; exit 1 ;;
  malformed) echo 'untrusted invalid JSON'; exit 0 ;;
  empty) echo '{"jobs":[]}'; exit 0 ;;
esac
cat <<'JSON'
{"jobs":[
  {"id":1,"run_attempt":1,"name":"API / PostgreSQL","conclusion":"failure"},
  {"id":2,"run_attempt":1,"name":"Web","conclusion":"success"}
]}
{"jobs":[
  {"id":3,"run_attempt":2,"name":"API / PostgreSQL","conclusion":"success",
   "created_at":"2026-06-01T23:59:55Z","started_at":"2026-06-02T00:00:03Z","completed_at":"2026-06-02T00:01:13Z",
   "steps":[{"number":1,"name":"Run untrusted command","started_at":"2026-06-02T00:00:03Z","completed_at":"2026-06-02T00:00:13Z"},
            {"number":2,"name":"External-service quality gates","started_at":"2026-06-02T00:00:13Z","completed_at":"2026-06-02T00:01:13Z"}]},
  {"id":4,"run_attempt":2,"name":"untrusted | *","conclusion":"failure",
   "created_at":"2026-06-02T00:01:13Z","started_at":"2026-06-02T00:01:13Z","completed_at":"2026-06-02T00:01:12Z",
   "steps":[{"number":1,"name":"Build untrusted","conclusion":"failure","started_at":null,"completed_at":null}]},
  {"id":5,"run_attempt":2,"name":"Web","conclusion":"skipped","wait":"untrusted","duration":"untrusted"},
  {"id":6,"run_attempt":2,"name":"pr-ready","conclusion":null},
  {"id":7,"run_attempt":2,"name":"API","conclusion":"untrusted"}
]}
JSON
SH
chmod +x "${root}/gh"

run() {
  printf 'existing summary\n' > "${GITHUB_STEP_SUMMARY}"
  SCENARIO="$1" "${script_dir}/summarize-pr-jobs.sh" > "${root}/log" 2>&1
  [[ ! -s "${root}/log" ]]
  grep -Fxq 'existing summary' "${GITHUB_STEP_SUMMARY}"
  if grep -Fq 'untrusted' "${GITHUB_STEP_SUMMARY}"; then exit 1; fi
}
expect() { grep -Fq "$1" "${GITHUB_STEP_SUMMARY}" || { echo "Missing $1" >&2; exit 1; }; }
GITHUB_RUN_ATTEMPT=1 run first
expect 'Elapsed 45s · Sum of job durations 55s'
expect 'Explore additional property cases #4 | skipped'
expect 'Worker images #5 | skipped'
expect 'Worker quality #6 | skipped'
expect 'Worker release tests #7 | skipped'
run normal
expect 'PR jobs · attempt 2'
expect 'Aggregate timing unavailable.'
expect 'failure 1 · skipped 1 · success 1 · unknown 1'
expect 'PostgreSQL #3 | success (retry-pass) | 0 | 8 | 70 | quality #2 60, step #1 10 | attempt 1 #1'
expect 'Other #4 | failure | 78 | 0 | — | build #1 — (failed)'
expect 'Web #5 | skipped | — | — | —'
for scenario in denied malformed empty; do
  run "${scenario}"
  expect 'PR job diagnostics unavailable.'
done
echo 'PR job diagnostics contracts passed.'
