#!/usr/bin/env bash
set -euo pipefail

# Diagnostics only. Do not read job logs or copy arbitrary workflow labels or
# commands (unnamed step names can contain expanded shell commands) to Markdown.
[[ -n "${GITHUB_STEP_SUMMARY:-}" ]] || exit 0

summarize() {
  [[ "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]] || return 1
  timeout 20 gh api --paginate \
    "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?filter=all&per_page=100" |
    jq -ers --argjson attempt "${GITHUB_RUN_ATTEMPT}" '
      def job:
        .name | split(" / ") | last |
        if IN("Classify changes","Pull request branch policy","public-safety","actionlint",
              "Go (scripts/tools)","Go (apps/runtime)","Policy scripts","Build pinned http4s patch",
              "Format, lint, and OpenAPI","Test and coverage","PostgreSQL","Distribution and E2E scripts",
              "Web unit, component, and runner tests","Web assets and browser","Edge Worker",
              "Assemble and verify Web edge","analysis-worker","Worker release tests","Build, scan, and package processing image",
              "Build and package controlled E2E worker","Lint Dockerfiles",
              "Build, scan, smoke, and package runtime image","system","Web","API","Runtime smoke",
              "Worker quality","Worker images","Explore additional property cases","System E2E","Workflow lint") then . else "Other" end;
      def result:
        .conclusion | if IN("success","failure","cancelled","timed_out","skipped","neutral","action_required")
                      then . else "unknown" end;
      def seconds($start; $end):
        try (($end | fromdateiso8601) - ($start | fromdateiso8601) | if . >= 0 then . else null end)
        catch null;
      def activity:
        (.name // "") | ascii_downcase |
        (match("checkout|setup|set up|cache|install|build|scan|upload|download|coverage|lint|quality|test|smoke|journeys|recovery").string // "step");
      def steps:
        [.steps[]? | select(.conclusion != "skipped" and (.number | type == "number")) |
          .duration = seconds(.started_at; .completed_at)] |
        sort_by(.conclusion == "failure", .duration) | reverse | .[:2] |
        map("\(activity) #\(.number) \(.duration // "—")" + if .conclusion == "failure" then " (failed)" else "" end) |
        join(", ");

      [.[].jobs[] | select((.id | type == "number") and (.run_attempt | type == "number"))] as $all |
      [$all[] | select(.run_attempt == $attempt and .name != "pr-ready") |
       if result == "skipped" then .wait = null | .duration = null
       else .wait = seconds(.created_at; .started_at) | .duration = seconds(.started_at; .completed_at) end] as $jobs |
      if $jobs == [] then error("missing jobs") else . end |
      ($jobs | map(.created_at | strings) | min) as $start |
      ($jobs | map(select(result != "skipped"))) as $ran |
      "### PR jobs · attempt \($attempt)",
      "",
      ($jobs | group_by(result) | map("\(first | result) \(length)") | join(" · ")),
      "",
      (if ($ran | length > 0 and all(.wait != null and .duration != null)) then
         "Elapsed \(seconds($start; ($ran | map(.completed_at) | max)))s · Sum of job durations \($ran | map(.duration) | add)s"
       else "Aggregate timing unavailable." end),
      "",
      "Current attempt only, excluding pr-ready. Times in seconds. Created is relative to the first job. Wait is creation to start. Steps show failures first, then the longest.",
      "",
      "| Job | Result | Created | Wait | Run | Steps | Previous failed job |",
      "| --- | --- | ---: | ---: | ---: | --- | --- |",
      ($jobs | sort_by(.created_at)[] | . as $job |
        ([$all[] | select(.name == $job.name and .run_attempt < $attempt and .conclusion == "failure")] |
          max_by(.run_attempt)) as $failed |
        ["\(job) #\(.id)", (if $failed and result == "success" then "success (retry-pass)" else result end), seconds($start; .created_at),
          .wait, .duration, steps, (if $failed then "attempt \($failed.run_attempt) #\($failed.id)" else "" end)] |
        "| " + (map(. // "—") | join(" | ")) + " |")
    '
}

if ! report="$(summarize 2>/dev/null)"; then
  report="PR job diagnostics unavailable."
fi
printf '%s\n' "${report}" 2>/dev/null >> "${GITHUB_STEP_SUMMARY}" || true
