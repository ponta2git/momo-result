#!/usr/bin/env bash
set -euo pipefail

image_ref="${1:?processing worker image reference is required}"
primary_binary="/usr/local/bin/momo-processing-worker"
compatibility_binary="/usr/local/bin/momo-analysis"
runtime_memory_limit="256m"
child_memory_limit_bytes="134217728"
probe_allocation_bytes="268435456"

docker run --rm --entrypoint "${primary_binary}" "${image_ref}" --version
docker run --rm --entrypoint "${compatibility_binary}" "${image_ref}" --version

configured_user="$(docker inspect --format '{{.Config.User}}' "${image_ref}")"
if [[ "${configured_user}" != "0:0" ]]; then
  echo "processing worker image must enter through the fixed root cgroup bootstrap" >&2
  exit 1
fi

configured_command="$(docker inspect --format '{{json .Config.Cmd}}' "${image_ref}")"
expected_command='["/usr/local/bin/momo-processing-worker","bootstrap","--","worker"]'
if [[ "${configured_command}" != "${expected_command}" ]]; then
  echo "processing worker image must drop privileges through the fixed worker bootstrap" >&2
  exit 1
fi

configured_working_directory="$(docker inspect --format '{{.Config.WorkingDir}}' "${image_ref}")"
if [[ "${configured_working_directory}" != "/var/lib/momo-analysis" ]]; then
  echo "processing worker image must start in its private state directory" >&2
  exit 1
fi

exposed_ports="$(docker inspect --format '{{json .Config.ExposedPorts}}' "${image_ref}")"
if [[ "${exposed_ports}" != "null" ]]; then
  echo "processing worker image must not expose a network service" >&2
  exit 1
fi

docker run --rm --user 10001:10001 --entrypoint sh "${image_ref}" -c '
  set -eu

  fail() {
    echo "processing worker runtime probe failed: $1" >&2
    exit 1
  }

  test "$(pwd)" = /var/lib/momo-analysis || fail "unexpected working directory"
  test -r /etc/ssl/certs/ca-certificates.crt || fail "CA bundle is unreadable"
  for lang in eng jpn; do
    model="${TESSDATA_PREFIX}/${lang}.traineddata"
    if [ ! -s "${model}" ] || [ ! -r "${model}" ]; then
      fail "missing or unreadable ${lang} OCR model"
    fi
  done
  test -w /var/lib/momo-analysis || fail "state directory is not writable"
  state_directory_mode="$(stat -c %a /var/lib/momo-analysis)"
  test "${state_directory_mode}" = 700 \
    || fail "state directory permissions are ${state_directory_mode}; expected 0700"

  for excluded in \
    apt apt-get apk dpkg psql redis-cli strace tcpdump gdb \
    ash bash busybox chmod chown cp curl install ln mkdir mknod mount mv rm rmdir tar wget \
    python python3 pip pip3 uv
  do
    if command -v "${excluded}" >/dev/null 2>&1; then
      echo "unexpected runtime tool: ${excluded}" >&2
      exit 1
    fi
  done

  shell_checksum="$(sha256sum /momo-toolbox/sh | awk "{print \$1}")"
  toolbox_checksum="$(sha256sum /momo-toolbox/.momo-tool | awk "{print \$1}")"
  test "${shell_checksum}" != "${toolbox_checksum}" \
    || fail "runtime shell must be distinct from the BusyBox toolbox"
  if /momo-toolbox/.momo-tool dpkg >/dev/null 2>&1; then
    hidden_applet_status=0
  else
    hidden_applet_status=$?
  fi
  if test "${hidden_applet_status}" != 127; then
    echo "hidden toolbox executable dispatched an unsupported applet" >&2
    exit 1
  fi
  if sh -c "exec -a busybox /momo-toolbox/.momo-tool dpkg" >/dev/null 2>&1; then
    argv_override_status=0
  else
    argv_override_status=$?
  fi
  if test "${argv_override_status}" != 127; then
    echo "runtime shell can bypass the supported toolbox inventory" >&2
    exit 1
  fi
'

# Bilingual recognition can succeed with only one model. Use the synthetic frame
# to exercise the English-only digit engine that reads incident counts.
fixture="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/apps/web/e2e/fixtures/ocr/total-assets.png"
docker run --rm --network none --read-only --user 10001:10001 \
  --mount "type=bind,src=${fixture},dst=/sample.png,readonly" \
  --entrypoint "${primary_binary}" "${image_ref}" ocr-pilot \
  --image /sample.png --screen-type incident_log --layout-family momotetsu_2 |
  jq -es 'length == 1 and .[0].detectedScreenType == "incident_log"' >/dev/null
echo "Verified both OCR models and completed the incident log OCR probe."

docker run --rm --user 10002:10002 --entrypoint sh "${image_ref}" -c '
  set -eu
  test ! -r /var/lib/momo-analysis
  test ! -w /var/lib/momo-analysis
  test ! -x /var/lib/momo-analysis
'

if ! special_mode_files="$(docker run --rm --user 0:0 --entrypoint sh "${image_ref}" -c '
  find / -xdev -type f -perm /6000 -print 2>/dev/null
')"; then
  echo "processing worker special-mode file scan failed" >&2
  exit 1
fi
if [[ -n "${special_mode_files}" ]]; then
  echo "processing worker image contains setuid or setgid executables" >&2
  exit 1
fi

# Exercise publication validation directly: the default bootstrap also rejects missing cgroup
# settings, before the worker can validate its own bounded execution configuration.
publication_status=0
publication_report="$(docker run --rm --user 10001:10001 --entrypoint "${primary_binary}" \
  --env MOMO_ANALYSIS_PUBLICATION_MODE=enabled \
  --env MOMO_LOG_FORMAT=json \
  --env RUST_LOG=error \
  "${image_ref}" worker 2>&1)" || publication_status=$?
if [[ "${publication_status}" != "1" ]] || ! jq -es '
  length == 1 and (.[0].fields |
    .event == "analysis_command_failed" and
    .error == "MOMO_ANALYSIS_RUNTIME_MEMORY_LIMIT_BYTES must be set when analysis publication is enabled")
' <<<"${publication_report}" >/dev/null 2>&1; then
  echo "publication must fail closed when bounded runtime settings are incomplete" >&2
  exit 1
fi

resource_report="$(docker run --rm --privileged --cgroupns private --cpus 0.5 \
  --memory "${runtime_memory_limit}" --memory-swap "${runtime_memory_limit}" \
  --env "MOMO_ANALYSIS_CHILD_MEMORY_LIMIT_BYTES=${child_memory_limit_bytes}" \
  --env MOMO_PROCESSING_CPU_LIMIT_MILLIS=500 \
  --env MOMO_HEAVY_CGROUP_V2_VALIDATED=true \
  "${image_ref}" \
  "${primary_binary}" bootstrap -- probe-cgroup-limit \
  --allocation-bytes "${probe_allocation_bytes}" \
  --timeout-ms 10000)"
if ! jq -e --argjson memory "${child_memory_limit_bytes}" '
  .outcome == "resource_limit_enforced" and .parentSurvived == true and
  .cgroupLimitBytes == $memory and .cgroupCpuLimitMillis == 500
' <<<"${resource_report}" >/dev/null; then
  echo "processing worker resource limits did not match their controller readback" >&2
  exit 1
fi

cpu_status=0
cpu_report="$(docker run --rm --privileged --cgroupns private --cpus 0.5 \
  --memory "${runtime_memory_limit}" --memory-swap "${runtime_memory_limit}" \
  --env "MOMO_ANALYSIS_CHILD_MEMORY_LIMIT_BYTES=${child_memory_limit_bytes}" \
  --env MOMO_PROCESSING_CPU_LIMIT_MILLIS=1000 \
  --env MOMO_HEAVY_CGROUP_V2_VALIDATED=true \
  --env MOMO_LOG_FORMAT=json --env RUST_LOG=error \
  "${image_ref}" \
  "${primary_binary}" bootstrap -- probe-cgroup-limit \
  --allocation-bytes "${probe_allocation_bytes}" --timeout-ms 10000 2>&1)" || cpu_status=$?
if [[ "${cpu_status}" != "1" ]] ||
  [[ "${cpu_report}" != "processing worker bootstrap isolation failed" ]]; then
  echo "processing worker admitted more CPU than the runtime quota" >&2
  exit 1
fi

docker run --rm --privileged --cgroupns private --cpus 1 \
  --memory "${runtime_memory_limit}" --memory-swap "${runtime_memory_limit}" \
  --env "MOMO_ANALYSIS_CHILD_MEMORY_LIMIT_BYTES=${child_memory_limit_bytes}" \
  --env MOMO_HEAVY_CGROUP_V2_VALIDATED=true \
  "${image_ref}" \
  "${primary_binary}" bootstrap -- probe-ocr-child-lifecycle \
  --timeout-ms 10000 \
  --stop-grace-ms 1000

docker run --rm --user 10001:10001 --entrypoint sh "${image_ref}" -c '
  set -eu
  child_file=/tmp/analysis-child-pid
  /usr/local/bin/momo-processing-worker probe-parent-death >"${child_file}" &
  parent_pid=$!
  attempts=0
  while [ ! -s "${child_file}" ] && [ "${attempts}" -lt 100 ]; do
    attempts=$((attempts + 1))
    sleep 0.05
  done
  child_pid="$(sed -n "1p" "${child_file}")"
  test -n "${child_pid}"
  kill -KILL "${parent_pid}"
  wait "${parent_pid}" 2>/dev/null || true
  attempts=0
  while [ "${attempts}" -lt 100 ]; do
    if [ ! -e "/proc/${child_pid}/stat" ]; then
      exit 0
    fi
    child_state="$(awk "{print \$3}" "/proc/${child_pid}/stat")"
    if [ "${child_state}" = Z ]; then
      exit 0
    fi
    attempts=$((attempts + 1))
    sleep 0.05
  done
  echo "analysis child remained alive after its parent was killed" >&2
  exit 1
'
