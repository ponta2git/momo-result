#!/usr/bin/env bash
set -euo pipefail

publisher="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/publish-runtime-release.sh"
tmp="$(mktemp -d)"
trap 'rm -rf -- "${tmp}"' EXIT
cd "${tmp}"
export PATH="${tmp}:${PATH}" GITHUB_REPOSITORY=owner/repo GH_TOKEN=fixture
export RELEASE_SHA=0123456789abcdef0123456789abcdef01234567
export GITHUB_SHA="${RELEASE_SHA}" GITHUB_REF=refs/heads/master GITHUB_EVENT_NAME=push GITHUB_RUN_ID=52 GITHUB_RUN_ATTEMPT=2
export RELEASE_TAG=runtime-20260830-0123456789ab RELEASE_TITLE='Runtime 20260830 (0123456789ab)'
echo 'Fixture notes' > runtime-release-notes.md

cat > gh <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == "api repos/owner/repo/git/ref/heads/master" ]]; then
  sha="${GITHUB_SHA}"
  if [[ "${scenario}" == superseded || ( "${scenario}" == new-head && -f tag ) ]]; then sha=other; fi
  printf '{"ref":"refs/heads/master","object":{"type":"commit","sha":"%s"}}\n' "${sha}"
  exit 0
fi
echo 'private-fixture' >&2
case "$*" in
  "api --paginate --slurp repos/owner/repo/releases?per_page=100")
    case "${scenario}" in
      list-error) echo '[[]]'; exit 1 ;;
      list-malformed) echo '[{}]'; exit 0 ;;
    esac
    cat releases
    ;;
  "api --include repos/owner/repo/git/ref/tags/${RELEASE_TAG}")
    case "${scenario}" in
      network) echo 'HTTP 404' >&2; exit 1 ;;
      forbidden) printf 'HTTP/2.0 403 Forbidden\n\nHTTP/2.0 404 Not Found\n'; exit 1 ;;
      malformed) printf 'HTTP/2.0 200 OK\n\nprivate-fixture\n'; exit 0 ;;
    esac
    if [[ ! -f tag ]]; then
      printf 'HTTP/2.0 404 Not Found\n\nprivate-fixture\n'
      exit 1
    fi
    printf 'HTTP/1.1 200 OK\r\nTest: private-fixture\r\n\r\n'
    cat tag
    ;;
  "api --method POST repos/owner/repo/git/refs -f ref=refs/tags/${RELEASE_TAG} -f sha=${RELEASE_SHA}")
    printf T >> writes
    cp expected-tag tag
    case "${scenario}" in
      tag-conflict) exit 1 ;;
      wrong-new-tag) echo '{}' > tag ;;
    esac
    ;;
  "api --method POST repos/owner/repo/releases -f tag_name=${RELEASE_TAG} -f target_commitish=${RELEASE_SHA} -f name=${RELEASE_TITLE} -F body=@runtime-release-notes.md")
    printf R >> writes
    [[ -f tag ]]
    cp published releases
    case "${scenario}" in
      lost-response) echo '{"id":1}'; exit 1 ;;
      malformed-id) echo '{"id":null}'; exit 0 ;;
      moved-tag) echo '{}' > tag ;;
      invisible) echo '[[]]' > releases ;;
      changed-id) echo '{"id":2}'; exit 0 ;;
      draft-after) sed 's/"draft":false/"draft":true/' published > releases ;;
    esac
    echo '{"id":1}'
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x gh
[[ "$(command -v gh)" == "${tmp}/gh" ]]

printf '{"ref":"refs/tags/%s","object":{"type":"commit","sha":"%s"}}\n' \
  "${RELEASE_TAG}" "${RELEASE_SHA}" > expected-tag
printf '[[{"tag_name":"other"}],[{"tag_name":"%s","id":1,"draft":false,"prerelease":false,"published_at":"2026-08-30T00:00:00Z"}]]\n' \
  "${RELEASE_TAG}" > published

check() {
  local result=ok
  : > writes
  scenario="$1" "${publisher}" > output 2>&1 || result=fail
  if [[ "${result}" != "$2" || "$(cat writes)" != "${3:-}" ]] || grep -q 'private-fixture' output; then
    echo "Unexpected publication result, writes or output in $1." >&2
    exit 1
  fi
}

echo '[[]]' > releases
RELEASE_TAG=runtime-20260830-0123456789ac check wrong-commit fail
for error in list-error list-malformed network forbidden malformed; do
  check "${error}" fail
done
cp published releases
check missing-tag fail
cp expected-tag tag
check already-published ok
for property in draft prerelease; do
  sed "s/\"${property}\":false/\"${property}\":true/" published > releases
  check "${property}" fail
done
jq '.[1] += .[1]' published > releases
check duplicate fail
cp published releases
sed 's/"commit"/"tag"/' expected-tag > tag
check indirect-tag fail
sed 's/runtime-/other-/' expected-tag > tag
check mismatched-ref fail
sed 's/"sha":"0/"sha":"1/' expected-tag > tag
check wrong-tag fail

echo '[[]]' > releases
rm tag
check superseded fail
check new-head fail T
rm tag
check wrong-new-tag fail T
rm tag
check tag-conflict fail T
check recovered-tag ok R
check rerun ok
for error in moved-tag invisible changed-id draft-after malformed-id lost-response; do
  echo '[[]]' > releases
  cp expected-tag tag
  check "${error}" fail R
done
check recovered-release ok
echo '[[]]' > releases
rm tag
check fresh ok TR
check idempotent ok
echo 'Runtime release publication checks passed.'
