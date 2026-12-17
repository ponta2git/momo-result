#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "$1" >&2
  exit 1
}

: "${GH_TOKEN:?}" "${GITHUB_REPOSITORY:?}" "${RELEASE_TITLE:?}"
[[ "${RELEASE_SHA:?}" =~ ^[0-9a-f]{40}$ && "${RELEASE_SHA}" == "${GITHUB_SHA:?}" &&
   "${RELEASE_TAG:?}" =~ ^runtime-[0-9]{8}-${RELEASE_SHA:0:12}$ &&
   -s runtime-release-notes.md ]] || fail 'Invalid runtime release inputs.'
repo="repos/${GITHUB_REPOSITORY}"
ref="refs/tags/${RELEASE_TAG}"

# Only a real HTTP 404 means that a ref can be created. Never log API bodies.
read_tag() {
  local response
  if response="$(gh api --include "${repo}/git/ref/tags/${RELEASE_TAG}" 2>/dev/null)"; then
    [[ "${response}" =~ ^HTTP/[0-9.]+[[:space:]]200[[:space:]] ]] || fail 'Could not inspect the runtime tag.'
    printf '%s\n' "${response}" | tr -d '\r' | sed '1,/^$/d' |
      jq -es --arg ref "${ref}" --arg sha "${RELEASE_SHA}" '
        length == 1 and (.[0] | .ref == $ref and .object.type == "commit" and .object.sha == $sha)
      ' >/dev/null 2>&1 || fail 'Expected a direct runtime tag for the deployed commit.'
    echo present
  elif [[ "${response}" =~ ^HTTP/[0-9.]+[[:space:]]404[[:space:]] ]]; then
    echo missing
  else
    fail 'Could not inspect the runtime tag.'
  fi
}

# A lookup by tag can hide drafts. With contents:write, the list includes them.
# GitHub ignores target_commitish when a tag exists. Its ref resolves the commit.
published_id() {
  gh api --paginate --slurp "${repo}/releases?per_page=100" 2>/dev/null |
    jq -ers --arg tag "${RELEASE_TAG}" '
      select(length == 1) | .[0] |
      select(type == "array" and length > 0 and all(.[]; type == "array")
        and all(.[][]; .tag_name | type == "string" and length > 0)) |
      [.[][] | select(.tag_name == $tag)] |
      if length == 0 then "missing"
      elif length == 1 and (.[0] | .draft == false and .prerelease == false and
        (.published_at | type == "string" and length > 0) and (.id | type == "number" and . > 0))
      then .[0].id else "conflict" end
    ' 2>/dev/null || fail 'Could not inspect the runtime release inventory.'
}

existing="$(published_id)"
[[ "${existing}" != conflict ]] || fail 'Expected a single, published runtime release for this tag.'
tag="$(read_tag)"
if [[ "${existing}" != missing ]]; then
  [[ "${tag}" == present ]] || fail 'Release exists without its expected tag.'
  echo 'Runtime release already published for the deployed commit.'
  exit 0
fi

# Never move a tag or edit a release. After a conflict or lost response, a
# rerun checks the resulting state before attempting any further write.
guard="$(dirname "${BASH_SOURCE[0]}")/require-current-release.sh"
if [[ "${tag}" == missing ]]; then
  "${guard}" current
  gh api --method POST "${repo}/git/refs" -f "ref=${ref}" -f "sha=${RELEASE_SHA}" \
    >/dev/null 2>&1 || fail 'Runtime tag creation was not confirmed.'
  [[ "$(read_tag)" == present ]] || fail 'Runtime tag was not found after creation.'
fi
"${guard}" current
created="$(gh api --method POST "${repo}/releases" \
  -f "tag_name=${RELEASE_TAG}" -f "target_commitish=${RELEASE_SHA}" \
  -f "name=${RELEASE_TITLE}" -F body=@runtime-release-notes.md 2>/dev/null |
  jq -ers 'select(length == 1) | .[0].id | select(type == "number" and . > 0)' 2>/dev/null)" ||
  fail 'Runtime release creation was not confirmed.'
[[ "$(published_id)" == "${created}" && "$(read_tag)" == present ]] ||
  fail 'Could not confirm the published runtime release and tag.'
echo 'Runtime release published for the deployed commit.'
