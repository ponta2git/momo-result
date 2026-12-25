#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 3 ]] || { echo 'Usage: push-candidate-image.sh TAG IMAGE_ID_FILE MANIFEST_FILE' >&2; exit 2; }
tag="$1" id_file="$2" manifest_file="$3"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tool="${script_dir}/ci-tool.sh"
[[ "${tag}" =~ ^registry\.fly\.io/momo-result(-analysis)?:[0-9a-f]{40}-[1-9][0-9]*-[1-9][0-9]*$ ]] || exit 2
[[ -f "${id_file}" && ! -L "${id_file}" && ! -L "${manifest_file}" ]] || exit 2

# A mutable tag must still point to the image verified on load. Only the
# immutable registry reference is handed to the deploy steps.
expected="$(< "${id_file}")"
local_id="$(docker image inspect "${tag}" --format '{{.Id}}' 2>/dev/null)"
"${tool}" image-id-match "${expected}" "${local_id}"
docker push "${tag}" >/dev/null 2>&1 || { echo 'Candidate image push failed.' >&2; exit 1; }
ref="$("${script_dir}/resolve-pushed-runtime-image.sh" "${tag}" 2>/dev/null)"
manifest="$(docker manifest inspect "${ref}" 2>/dev/null | "${tool}" canonical-json)"
jq -e --arg id "${expected}" '.config.digest == $id' <<< "${manifest}" >/dev/null 2>&1 ||
  { echo 'Registry manifest does not contain the verified image.' >&2; exit 1; }
printf '%s\n' "${manifest}" > "${manifest_file}"
printf '%s\n' "${ref}"
