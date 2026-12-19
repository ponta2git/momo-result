#!/usr/bin/env bash
set -euo pipefail

container_name="${RUNTIME_CONTAINER_NAME:-momo-result-runtime}"
base_url="${APP_BASE_URL:-http://127.0.0.1:8080}"
canonical_host="${MOMO_CANONICAL_HOST:-momo-result.ponta.me}"
origin_lock_token="${MOMO_ORIGIN_LOCK_TOKEN:?MOMO_ORIGIN_LOCK_TOKEN is required.}"
dev_account="${DEV_ACCOUNT_ID:-account_ponta}"
request_count="${RUNTIME_MEMORY_REQUEST_COUNT:-2400}"
concurrency="${RUNTIME_MEMORY_CONCURRENCY:-12}"
expected_limit_bytes="${RUNTIME_EXPECTED_MEMORY_LIMIT_BYTES:-536870912}"
maximum_peak_bytes="${RUNTIME_MAX_MEMORY_PEAK_BYTES:-402653184}"

for value in \
  "${request_count}" \
  "${concurrency}" \
  "${expected_limit_bytes}" \
  "${maximum_peak_bytes}"; do
  if [[ ! "${value}" =~ ^[1-9][0-9]*$ ]]; then
    echo "Runtime memory smoke settings must be positive integers." >&2
    exit 1
  fi
done

seq 1 "${request_count}" | xargs -P "${concurrency}" -I __MOMO_REQUEST__ \
  curl -fsS \
    --connect-timeout 2 \
    --max-time 5 \
    -o /dev/null \
    -H "Host: ${canonical_host}" \
    -H "X-Momo-Origin-Lock: ${origin_lock_token}" \
    -H "X-Momo-Account-Id: ${dev_account}" \
    -H "X-Momo-Client-IP: 127.0.0.1" \
    -H "X-Momo-Memory-Probe: __MOMO_REQUEST__" \
    "${base_url}/api/held-events"

"$(dirname "${BASH_SOURCE[0]}")/runtime-memory-check.sh" \
  "${container_name}" "${expected_limit_bytes}" "${maximum_peak_bytes}"

echo "Runtime memory headroom smoke passed."
