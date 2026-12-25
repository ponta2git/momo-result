#!/usr/bin/env bash
set -euo pipefail

container_name="${1:?A runtime container is required.}"
expected_limit_bytes="${2:?Expected memory limit in bytes is required.}"
# Only the list workload has a separate headroom budget.
maximum_peak_bytes="${3:-${expected_limit_bytes}}"
for value in "${expected_limit_bytes}" "${maximum_peak_bytes}"; do
  if [[ ! "${value}" =~ ^[1-9][0-9]*$ ]]; then
    echo "Runtime memory budgets must be positive integers." >&2
    exit 1
  fi
done

cgroup_version="$(
  docker exec "${container_name}" /bin/sh -ec '
    if test -r /sys/fs/cgroup/memory.max && test -r /sys/fs/cgroup/memory.peak; then
      printf "2"
    elif test -r /sys/fs/cgroup/memory/memory.limit_in_bytes &&
      test -r /sys/fs/cgroup/memory/memory.max_usage_in_bytes; then
      printf "1"
    else
      exit 1
    fi
  '
)"

if [[ "${cgroup_version}" == "2" ]]; then
  actual_limit_bytes="$(docker exec "${container_name}" cat /sys/fs/cgroup/memory.max)"
  actual_peak_bytes="$(docker exec "${container_name}" cat /sys/fs/cgroup/memory.peak)"
  limit_event_count="$(
    docker exec "${container_name}" cat /sys/fs/cgroup/memory.events |
      awk '
        $1 == "max" || $1 == "oom" || $1 == "oom_kill" {
          if (NF != 2 || $2 !~ /^[0-9]+$/ || seen[$1]++) exit 1
          total += $2
        }
        END {
          if (!seen["max"] || !seen["oom"] || !seen["oom_kill"]) exit 1
          print total + 0
        }'
  )"
elif [[ "${cgroup_version}" == "1" ]]; then
  actual_limit_bytes="$(docker exec "${container_name}" cat /sys/fs/cgroup/memory/memory.limit_in_bytes)"
  actual_peak_bytes="$(docker exec "${container_name}" cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes)"
  limit_event_count="$(docker exec "${container_name}" cat /sys/fs/cgroup/memory/memory.failcnt)"
else
  echo "Unsupported cgroup version." >&2
  exit 1
fi

for value in "${actual_limit_bytes}" "${actual_peak_bytes}" "${limit_event_count}"; do
  if [[ ! "${value}" =~ ^[0-9]+$ ]]; then
    echo "Runtime cgroup memory counters were not numeric." >&2
    exit 1
  fi
done

if (( actual_limit_bytes != expected_limit_bytes || actual_peak_bytes == 0 )); then
  echo "Runtime container did not report the expected memory limit and a positive peak." >&2
  exit 1
fi
if (( limit_event_count != 0 || actual_peak_bytes >= expected_limit_bytes )); then
  echo "Runtime container reached its cgroup memory limit." >&2
  exit 1
fi
if (( actual_peak_bytes > maximum_peak_bytes )); then
  echo "Runtime container did not retain the required memory headroom." >&2
  exit 1
fi
