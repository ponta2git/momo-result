package cireport

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
)

type maintenanceReport struct {
	SchemaVersion  int      `json:"schemaVersion"`
	Kind           string   `json:"kind"`
	Status         string   `json:"status"`
	Action         string   `json:"action"`
	Reason         string   `json:"reason"`
	PlanDigest     string   `json:"planDigest"`
	TargetCount    *big.Int `json:"targetCount"`
	CompletedCount *big.Int `json:"completedCount"`
	FailedCount    *big.Int `json:"failedCount"`
}

var planDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func allowed(value any, values ...string) (string, bool) {
	s, ok := value.(string)
	if !ok {
		return "", false
	}
	for _, candidate := range values {
		if s == candidate {
			return s, true
		}
	}
	return "", false
}

func maintenance(value any) (maintenanceReport, error) {
	r := maintenanceReport{SchemaVersion: 1, Kind: "maintenance"}
	v, ok := value.(map[string]any)
	if !ok {
		return r, invalidInput
	}
	version, ok := count(v["schemaVersion"])
	if !ok || version.Cmp(big.NewInt(1)) != 0 {
		return r, invalidInput
	}
	r.Status, ok = allowed(v["status"], "planned", "running", "complete", "not_needed", "attention_required")
	if !ok {
		return r, invalidInput
	}
	r.Action, ok = allowed(v["action"], "none", "resume", "algorithm_update", "artifact_schema_update", "validation_contract_update", "initial_backfill")
	if !ok {
		return r, invalidInput
	}
	r.Reason, ok = allowed(v["reason"], "already_current", "existing_operation", "release_integrity_audit_failed", "applied_operation_has_a_different_current_release", "promote_before_backfill", "previous_generation_requires_explicit_recovery", "release_update_required", "reader_or_worker_incompatible", "plan_changed_run_check_again", "operation_accepted", "current_generation_operations")
	if !ok {
		return r, invalidInput
	}
	r.PlanDigest, ok = v["planDigest"].(string)
	if !ok || (r.PlanDigest != "" && !planDigest.MatchString(r.PlanDigest)) {
		return r, invalidInput
	}
	r.TargetCount, ok = count(v["targetCount"])
	if !ok {
		return r, invalidInput
	}
	r.CompletedCount, ok = count(v["completedCount"])
	if !ok {
		return r, invalidInput
	}
	r.FailedCount, ok = count(v["failedCount"])
	if !ok {
		return r, invalidInput
	}
	return r, nil
}

// A stream contains zero or more diagnostics and exactly one candidate object.
// Selection uses the same two keys as the producer-facing shell caller; a
// malformed candidate is not silently discarded in favor of a later valid one.
func maintenanceFromLog(in io.Reader) (any, error) {
	d := json.NewDecoder(in)
	d.UseNumber()
	var selected any
	candidates := 0
	for {
		var value any
		err := d.Decode(&value)
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, invalidInput
		}
		if object, ok := value.(map[string]any); ok {
			_, hasVersion := object["schemaVersion"]
			_, hasDigest := object["planDigest"]
			if hasVersion && hasDigest {
				selected = value
				candidates++
			}
		}
	}
	if candidates != 1 {
		return nil, invalidInput
	}
	return selected, nil
}

func analysisReport(args []string, errOut io.Writer) int {
	fromLog := false
	var paths []string
	for _, arg := range args {
		if arg == "--from-log" {
			if fromLog {
				return usage("analysis-report", errOut)
			}
			fromLog = true
		} else {
			paths = append(paths, arg)
		}
	}
	if len(paths) != 2 || paths[0] == "" || paths[1] == "" {
		return usage("analysis-report", errOut)
	}
	input, output := paths[0], paths[1]
	inputAbs, inputErr := filepath.Abs(input)
	outputAbs, outputErr := filepath.Abs(output)
	if inputErr != nil || outputErr != nil || inputAbs == outputAbs {
		return failure(errOut, "Analysis report paths must be distinct.")
	}
	// Remove previous publishable evidence before attempting another extraction.
	// Never follow output symlinks or overwrite the input through a hard link.
	if outputInfo, err := os.Lstat(output); err == nil {
		if !outputInfo.Mode().IsRegular() {
			return failure(errOut, "Analysis report output is unavailable.")
		}
		if inputInfo, err := os.Stat(input); err == nil && os.SameFile(inputInfo, outputInfo) {
			return failure(errOut, "Analysis report paths must be distinct.")
		}
		if err := os.Remove(output); err != nil {
			return failure(errOut, "Analysis report output is unavailable.")
		}
	} else if !os.IsNotExist(err) {
		return failure(errOut, "Analysis report output is unavailable.")
	}
	f, err := regularInput(input)
	if err != nil {
		return failure(errOut, "Analysis report input must be a regular file.")
	}
	defer f.Close()
	var value any
	if fromLog {
		value, err = maintenanceFromLog(f)
	} else {
		value, err = singleJSON(f)
	}
	if err != nil {
		return failure(errOut, "Analysis report is invalid or not unique.")
	}
	r, err := maintenance(value)
	if err != nil {
		return failure(errOut, "Analysis report is invalid or not unique.")
	}
	var data bytes.Buffer
	if err := writeJSON(&data, r); err != nil {
		return failure(errOut, "Analysis report encoding failed.")
	}
	if err := writeFile(output, data.Bytes()); err != nil {
		return failure(errOut, "Analysis report output is unavailable.")
	}
	return 0
}

// A report can be useful for diagnostics even when it cannot authorize the
// next transition. In particular, an accepted zero-target operation has not
// yet passed the read-only integrity audit.
func (r maintenanceReport) validState(applied bool) bool {
	if r.Status == "attention_required" {
		return true // Always stop and retain the reason for investigation.
	}
	if r.FailedCount.Sign() != 0 {
		return false
	}
	change := r.Action != "none" && r.Action != "resume"
	switch r.Status {
	case "planned":
		return !applied && change && r.Reason == "release_update_required" &&
			r.PlanDigest != "" && r.CompletedCount.Sign() == 0
	case "not_needed":
		return r.Action == "none" && r.Reason == "already_current" && r.PlanDigest == "" &&
			r.TargetCount.Sign() == 0 && r.CompletedCount.Sign() == 0
	case "running", "complete":
		progress := r.CompletedCount.Cmp(r.TargetCount)
		if (r.Status == "running" && progress >= 0) || (r.Status == "complete" && progress != 0) {
			return false
		}
		switch r.Reason {
		case "operation_accepted":
			return applied && change && r.PlanDigest != "" && r.CompletedCount.Sign() == 0
		case "existing_operation":
			return r.Action == "resume" && r.PlanDigest == ""
		case "current_generation_operations":
			return r.Action == "none" && r.PlanDigest == "" && r.TargetCount.Sign() > 0
		}
	}
	return false
}

func analysisReportState(args []string, out, errOut io.Writer) int {
	applied := len(args) == 2 && args[1] == "--applied"
	if (len(args) != 1 && !applied) || args[0] == "" {
		return usage("analysis-report-state", errOut)
	}
	f, err := regularInput(args[0])
	if err != nil {
		return failure(errOut, "Analysis report input must be a regular file.")
	}
	defer f.Close()
	value, err := singleJSON(f)
	if err != nil {
		return failure(errOut, "Analysis report is invalid or not unique.")
	}
	r, err := maintenance(value)
	if err != nil {
		return failure(errOut, "Analysis report is invalid or not unique.")
	}
	if !r.validState(applied) {
		return failure(errOut, "Analysis progress or operation state is inconsistent.")
	}
	if _, err := fmt.Fprintf(out, "%s\t%s\n", r.Status, r.PlanDigest); err != nil {
		return failure(errOut, "Analysis report output is unavailable.")
	}
	return 0
}

const followup = `### Release follow-up required

失敗したステップと保守レポートを確認してください。進行中の処理は既存の操作から再開します。互換性や監査のエラー、失敗した対象があれば先に原因を解消してください。

- 配備後の自動保守で停止した場合は、元の配備実行で **Re-run failed jobs**（失敗したジョブのみ再実行）を選びます。配備済みの候補との一致を再確認し、保守の完了後に公開へ進みます。
- 手動保守は独立した操作です。確認には ` + "`pnpm analysis:maintain check`" + `、適用・再開には ` + "`pnpm analysis:maintain`" + ` を使います。手動保守だけでリリースが公開されることはありません。
`

func analysisSummary(args []string, out, errOut io.Writer) int {
	if len(args) != 2 || args[0] == "" {
		return usage("analysis-summary", errOut)
	}
	result, ok := allowed(args[1], "success", "failure", "cancelled", "skipped")
	if !ok {
		return usage("analysis-summary", errOut)
	}
	var markdown bytes.Buffer
	status, reportInvalid := "", false
	if info, err := os.Lstat(args[0]); err == nil && info.Mode().IsRegular() {
		f, err := os.Open(args[0])
		var value any
		if err == nil {
			value, err = singleJSON(f)
			f.Close()
		}
		if err == nil {
			var r maintenanceReport
			r, err = maintenance(value)
			if err == nil {
				status = r.Status
				fmt.Fprintf(&markdown, "### Analysis maintenance\n\n| 状態 | 操作 | 対象 | 完了 | 失敗 |\n| --- | --- | ---: | ---: | ---: |\n| %s | %s | %s | %s | %s |\n\n判定理由: `%s`\n\n", r.Status, r.Action, r.TargetCount, r.CompletedCount, r.FailedCount, r.Reason)
			}
		}
		reportInvalid = err != nil
	} else if err != nil && !os.IsNotExist(err) {
		reportInvalid = true
	}
	if result == "success" {
		if status == "planned" || status == "running" {
			markdown.WriteString("確認のみで終了しました。適用・完了確認には `pnpm analysis:maintain` を実行します。\n")
		}
	} else {
		markdown.WriteString(followup)
	}
	if _, err := out.Write(markdown.Bytes()); err != nil {
		return failure(errOut, "Analysis summary output is unavailable.")
	}
	if result != "success" {
		fmt.Fprintln(errOut, "::error::Analysis maintenance requires attention. See the job summary and operation evidence.")
	}
	if reportInvalid {
		return failure(errOut, "Analysis summary report is invalid.")
	}
	return 0
}
