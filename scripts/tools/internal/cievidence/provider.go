package cievidence

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"regexp"
	"strings"
)

var invalid = errors.New("CI provenance input failed its contract.")
var candidateTag = regexp.MustCompile(`^registry\.fly\.io/momo-result(-analysis)?:[0-9a-f]{40}-[1-9][0-9]*-[1-9][0-9]*$`)

func provider(command string, args []string, in io.Reader, out io.Writer) error {
	counts := map[string]int{"resolve-pushed-image": 1, "resolve-deployment-run": 1, "verify-manifest-artifact": 2,
		"runtime-machine-evidence": 1, "runtime-machine-id": 1, "analysis-reusable-release": 1,
		"runtime-machine-start-id": 1, "analysis-machine-start-id": 4,
		"analysis-machine-identity": 0, "analysis-machine-evidence": 4, "analysis-secrets": 1,
		"candidate-manifest": 3, "verify-candidate-manifest": 4, "verify-run-artifact": 4,
		"canonical-json": 0, "public-edge-evidence": 0, "serving-edge-version": 0, "release-receipt": 4}
	n, ok := counts[command]
	if !ok || len(args) != n {
		return flag.ErrHelp
	}
	value, err := readJSON(in)
	if err != nil {
		return err
	}
	switch command {
	case "release-receipt":
		return releaseReceipt(objectMap(value), runIdentity{args[0], args[1], args[2]}, args[3], out)
	case "serving-edge-version":
		versions, ok := field(value, "versions").([]any)
		if !ok || len(versions) != 1 || !objectMap(versions[0]).numberEquals("percentage", 100) {
			return edgeInvalid
		}
		version := str(field(versions[0], "version_id"))
		if !edgeVersionPattern.MatchString(version) {
			return edgeInvalid
		}
		_, err := fmt.Fprintln(out, version)
		return err
	case "resolve-pushed-image":
		return pushedImage(value, args[0], out)
	case "resolve-deployment-run":
		return deploymentRun(value, args[0], out)
	case "verify-manifest-artifact":
		return manifestArtifact(value, args[0], args[1])
	case "analysis-secrets":
		return secrets(value, args[0])
	case "candidate-manifest":
		line, err := candidateManifest(value, runIdentity{args[0], args[1], args[2]})
		if err != nil {
			return err
		}
		_, err = io.WriteString(out, line)
		return err
	case "verify-candidate-manifest":
		return verifyCandidateManifest(value, args[0], runIdentity{args[1], args[2], args[3]})
	case "verify-run-artifact":
		return verifyRunArtifact(value, args[0], args[1], args[2], args[3])
	case "canonical-json":
		encoder := json.NewEncoder(out)
		encoder.SetEscapeHTML(false)
		return encoder.Encode(value)
	case "public-edge-evidence":
		if field(value, "event") != "runtime_public_edge_smoke" || number(field(value, "schemaVersion")) != "1" || field(value, "status") != "ok" {
			return invalid
		}
		return encode(out, map[string]any{"schemaVersion": 1, "status": "ok"})
	default:
		return machines(command, value, args, out)
	}
}

func pushedImage(value any, tag string, out io.Writer) error {
	if !candidateTag.MatchString(tag) {
		return invalid
	}
	repository := strings.SplitN(tag, ":", 2)[0]
	values, ok := value.([]any)
	if !ok {
		return invalid
	}
	selected := map[string]bool{}
	for _, value := range values {
		s, ok := value.(string)
		if !ok {
			return invalid
		}
		if strings.HasPrefix(s, repository+"@sha256:") {
			selected[s] = true
		}
	}
	if len(selected) != 1 {
		return invalid
	}
	for ref := range selected {
		if !digestPattern.MatchString(strings.TrimPrefix(ref, repository+"@")) {
			return invalid
		}
		_, err := fmt.Fprintln(out, ref)
		return err
	}
	return invalid
}

func deploymentRun(v any, repository string, out io.Writer) error {
	attempt, commit := number(field(v, "run_attempt")), str(field(v, "head_sha"))
	event := str(field(v, "event"))
	if repository == "" || field(v, "name") != "deploy" || field(v, "path") != ".github/workflows/deploy.yml" ||
		(event != "push" && event != "workflow_dispatch") || field(v, "head_branch") != "master" ||
		field(v, "head_repository", "full_name") != repository || field(v, "conclusion") != "success" ||
		!positiveIDPattern.MatchString(attempt) || !commitPattern.MatchString(commit) {
		return invalid
	}
	_, err := fmt.Fprintf(out, "candidate_sha=%s\nrun_attempt=%s\n", commit, attempt)
	return err
}

func manifestArtifact(v any, path, runID string) error {
	m, err := readObjectFile(path)
	if err != nil {
		return err
	}
	if _, _, err = validateRuntimeDeployment(m, runIdentity{RunID: runID, RunAttempt: m.text("runAttempt"), Commit: m.text("commit")}); err != nil {
		return err
	}
	return verifyRunArtifact([]any{v}, runID, m.text("manifestArtifactName"), m.text("manifestArtifactId"), m.text("manifestArtifactDigest"))
}

func secrets(v any, mode string) error {
	if mode != "ready" && mode != "unstaged" {
		return flag.ErrHelp
	}
	list, ok := v.([]any)
	if !ok {
		return invalid
	}
	ready, staged := false, false
	for _, entry := range list {
		name, status := str(field(entry, "name")), str(field(entry, "status"))
		if name == "" || status == "" {
			return invalid
		}
		staged = staged || status == "Staged"
		ready = ready || name == "WORKER_WAKE_TOKEN" && (status == "Deployed" || status == "Staged")
	}
	if (mode == "ready" && !ready) || (mode == "unstaged" && staged) {
		return invalid
	}
	return nil
}
