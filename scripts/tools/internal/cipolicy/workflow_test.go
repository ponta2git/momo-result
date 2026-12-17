// Package cipolicy tests the actual workflow graph, not a second copy of the classifier.
package cipolicy

import (
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

const root = "../../../.."

type step struct {
	ID, Uses, Run, If string
	Env, With         map[string]string
	Optional          bool `yaml:"continue-on-error"`
}

type job struct {
	If, Uses      string
	Needs         any
	With, Outputs map[string]string
	Steps         []step
}

type definition struct {
	On struct {
		Call struct {
			Outputs map[string]struct{ Value string }
		} `yaml:"workflow_call"`
	}
	Jobs map[string]job
}

func read[T any](t *testing.T, file string) T {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, file))
	if err != nil {
		t.Fatal(err)
	}
	var obj T
	if err := yaml.Unmarshal(b, &obj); err != nil {
		t.Fatalf("%s: %v", file, err)
	}
	return obj
}

func workflow(t *testing.T, name string) definition {
	return read[definition](t, ".github/workflows/"+name+".yml")
}

func expect(t *testing.T, field, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s: got %q, want %q", field, got, want)
	}
}

func TestPRGateWiring(t *testing.T) {
	jobs := workflow(t, "pr").Jobs
	ready := jobs["pr-ready"]
	expect(t, "pr-ready.if", ready.If, "always()")
	var env map[string]string
	for _, s := range ready.Steps {
		if s.Run == "scripts/ci/check-pr-ready.sh" && !s.Optional && s.If == "" {
			env = s.Env
		}
	}
	expect(t, "classifier", env["PR_SELECTION"], "${{ toJSON(needs.classify.outputs) }}")
	expect(t, "base", env["PR_BASE_REF"], "${{ github.event.pull_request.base.ref }}")
	// New or renamed selectors must propagate through the actual job's outputs.
	cmd := exec.Command(filepath.Join(root, "scripts/ci/classify-changes.sh"))
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(out)) {
		key, _, _ := strings.Cut(line, "=")
		expect(t, key, jobs["classify"].Outputs[key], "${{ steps.changes.outputs."+key+" }}")
	}
	flags := map[string]string{"workflow-lint": "workflow", "api": "api", "web": "web", "analysis": "analysis", "runtime": "runtime", "system-e2e": "system_e2e"}
	inputs := map[string]map[string]string{
		"api":           {"test_http4s_patch": "http4s_patch"},
		"web":           {"check_web": "web_checks", "check_edge": "edge_checks", "package_edge": "system_e2e"},
		"analysis":      {"verify_image": "analysis_image", "package_image": "system_e2e"},
		"runtime":       {"package_image": "system_e2e"},
		"workflow-lint": {"actionlint": "actionlint", "go_runtime": "go_runtime", "go_tools": "go_tools", "policy_scripts": "policy_scripts"},
	}
	for id, j := range jobs {
		if id == "pr-ready" {
			continue
		}
		if !slices.Contains(ready.Needs.([]any), any(id)) {
			t.Errorf("pr-ready missing dependency %s", id)
		}
		prefix := strings.ToUpper(strings.ReplaceAll(id, "-", "_"))
		expect(t, id, env[prefix+"_RESULT"], "${{ needs."+id+".result }}")
		if flag, ok := flags[id]; ok {
			expect(t, id+".if", j.If, "github.event.pull_request.base.ref != 'master' && needs.classify.outputs."+flag+" == 'true'")
		} else {
			expect(t, id+".if", j.If, "")
		}
		for in, flag := range inputs[id] {
			expect(t, id+"."+in, j.With[in], "${{ needs.classify.outputs."+flag+" == 'true' }}")
		}
		if j.Uses == "" {
			continue
		}
		expect(t, id, env[prefix+"_CHECKS"], "${{ needs."+id+".outputs.checks }}")
		called := read[definition](t, j.Uses)
		checks := called.On.Call.Outputs["checks"].Value
		for name, child := range called.Jobs {
			if id == "runtime" && strings.Contains(child.If, "github.event_name != 'pull_request'") {
				continue
			}
			expect(t, id+"."+name, child.Outputs["checked"], "${{ job.status }}")
			if !strings.Contains(checks, name+"=${{ jobs."+name+".outputs.checked || 'skipped' }}") {
				t.Errorf("missing %s.%s in checks", id, name)
			}
		}
	}
}

func TestRequiredTestsAreIndependentOfReporting(t *testing.T) {
	for file, name := range map[string]string{"api": "test", "web": "unit"} {
		j := workflow(t, file).Jobs[name]
		flags := map[string]bool{}
		for _, s := range j.Steps {
			if s.ID == "tests" {
				flags["tests"] = !s.Optional && s.Run != ""
			}
			if s.Uses == "./.github/actions/report-tests" {
				flags["report"] = s.Optional && s.With["tests"] == "${{ steps.tests.outcome }}"
			}
		}
		if !maps.Equal(flags, map[string]bool{"tests": true, "report": true}) {
			t.Errorf("%s: required tests and optional reporting must be independent", file)
		}
	}
}
