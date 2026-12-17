#!/usr/bin/env bash
set -euo pipefail
guard="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/require-current-release.sh"
dir="$(mktemp -d)"
trap 'rm -rf "${dir}"' EXIT
cd "${dir}"
export PATH="${dir}:${PATH}" GITHUB_REPOSITORY=owner/repo GITHUB_RUN_ID=54 GITHUB_RUN_ATTEMPT=1
export GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/master GITHUB_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
cat > gh <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  'api repos/owner/repo/git/ref/heads/master') cat head.json ;;
  'api --paginate --slurp repos/owner/repo/actions/runs/54/attempts/1/jobs?per_page=100') cat jobs1 ;;
  'api --paginate --slurp repos/owner/repo/actions/runs/54/attempts/2/jobs?per_page=100') cat jobs2 ;;
  *) exit 1 ;;
esac
[[ "${FAIL_FETCH:-}" != yes ]]
MOCK
chmod +x gh
reject() {
  if "${guard}" "$1" > /dev/null 2>&1; then echo 'Unsafe release accepted.' >&2; exit 1; fi
}
jq -n --arg sha "${GITHUB_SHA}" '{ref:"refs/heads/master",object:{type:"commit",sha:$sha}}' > head.json
"${guard}" fresh
GITHUB_EVENT_NAME=workflow_dispatch reject fresh
GITHUB_REF=refs/heads/develop reject current
GITHUB_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb reject current
FAIL_FETCH=yes reject current
jq -n --arg sha "${GITHUB_SHA}" '
  {run_id:54,run_attempt:1,head_sha:$sha,status:"completed"} as $job |
  [{total_count:2,jobs:[($job+{id:51,name:"release-ready",conclusion:"success"})]},
   {total_count:2,jobs:[($job+{id:52,name:"deploy",conclusion:"failure",
    steps:[{name:"Apply verified Runtime",conclusion:"skipped"}]})]}]' > original
cp original jobs1
jq '.[].jobs[].run_attempt = 2 | .[1].jobs[0] += {conclusion:"skipped",steps:[]}' original > jobs2
export GITHUB_RUN_ATTEMPT=3
"${guard}" fresh
for change in '.[0].total_count=3' '.[1].jobs[0].run_attempt=2' '.[1].jobs[0].head_sha="other"' \
    '.[1].jobs[0].conclusion="success"' '.[1].jobs[0].steps=[]' \
    '.[1].jobs[0].steps[0].conclusion="success"' '.[1].jobs[0].steps[0].conclusion="cancelled"' \
    '.[1].jobs[0].steps[0].conclusion="failure"'; do
  jq "${change}" original > jobs1
  reject fresh
done
# A maintenance-only or publication-only rerun does not replay deployment.
"${guard}" current
echo 'Production admission checks passed.'
