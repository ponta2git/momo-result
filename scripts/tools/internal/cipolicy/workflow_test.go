// Package cipolicy checks the workflow graph and shared setup actions.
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
	ID, Name, Uses, Run, If string
	Env, With               map[string]string
	Optional                bool `yaml:"continue-on-error"`
}

type lock struct {
	Queue  string
	Group  string
	Cancel bool `yaml:"cancel-in-progress"`
}

type job struct {
	Name          string
	Concurrency   lock
	Environment   struct{ Name string }
	Permissions   map[string]string
	If, Uses      string
	Needs         any
	With, Outputs map[string]string
	Steps         []step
}

type definition struct {
	Concurrency lock
	On          struct {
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

// Execute the action's Bash in a disposable workspace. Pass only the fixture's
// own environment, never credentials or local build and repository settings.
func bashSteps(t *testing.T, dir string, defaults ...string) func(string, bool, ...string) string {
	t.Helper()
	base := append([]string{"PATH=" + os.Getenv("PATH"), "HOME=" + dir, "RUNNER_TEMP=" + dir}, defaults...)
	return func(script string, success bool, env ...string) string {
		t.Helper()
		cmd := exec.Command("bash", "-eo", "pipefail", "-c", script)
		cmd.Dir = dir
		cmd.Env = append(base, env...)
		out, err := cmd.CombinedOutput()
		if (err == nil) != success {
			t.Fatalf("expected success=%t, got %v: %s", success, err, out)
		}
		return strings.TrimSpace(string(out))
	}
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
	needs, ok := ready.Needs.([]any)
	if !ok {
		t.Fatal("pr-ready must depend directly on every PR gate")
	}
	var env map[string]string
	for _, s := range ready.Steps {
		if s.Run == "scripts/ci/check-workflow-gates.sh pr" && !s.Optional && s.If == "" {
			env = s.Env
		}
	}
	expect(t, "classifier", env["PR_SELECTION"], "${{ toJSON(needs.classify.outputs) }}")
	expect(t, "base", env["PR_BASE_REF"], "${{ github.event.pull_request.base.ref }}")
	// New or renamed selectors must propagate through the actual job's outputs.
	var changes step
	for _, s := range jobs["classify"].Steps {
		if s.ID == "changes" && !s.Optional {
			changes = s
		}
	}
	expect(t, "merge base", changes.Env["BASE_SHA"], "${{ github.event.pull_request.base.sha }}")
	expect(t, "PR head", changes.Env["HEAD_SHA"], "${{ github.event.pull_request.head.sha }}")
	if !strings.Contains(changes.Run, `classify-git-range.sh "${BASE_SHA}" "${HEAD_SHA}" "${GITHUB_SHA}"`) {
		t.Error("classification and whitespace checks must use the tested merge")
	}
	cmd := exec.Command(filepath.Join(root, "scripts/ci/classify-changes.sh"))
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(out)) {
		key, _, _ := strings.Cut(line, "=")
		expect(t, key, jobs["classify"].Outputs[key], "${{ steps.changes.outputs."+key+" }}")
	}
	flags := map[string]string{"workflow-lint": "workflow", "api": "api", "web": "web", "worker-quality": "analysis", "worker": "analysis_image", "runtime": "runtime", "system-e2e": "system_e2e"}
	inputs := map[string]map[string]string{
		"api":            {"test_http4s_patch": "http4s_patch"},
		"web":            {"check_web": "web_checks", "check_scripts": "root_checks", "check_ui": "web_ui", "check_edge": "edge_checks", "package_edge": "system_e2e"},
		"worker-quality": {"test_release": "analysis_release"},
		"worker":         {"package_image": "system_e2e"},
		"runtime":        {"package_image": "system_e2e"},
		"workflow-lint":  {"actionlint": "actionlint", "go_runtime": "go_runtime", "go_tools": "go_tools", "policy_scripts": "policy_scripts"},
	}
	for id, j := range jobs {
		if id == "pr-ready" {
			continue
		}
		if !slices.Contains(needs, any(id)) {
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
			if id == "worker-quality" && name == "properties" {
				expect(t, "exploration is opt-in", child.If, "github.event_name == 'workflow_dispatch'")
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

func TestIndependentQualityAndImageGates(t *testing.T) {
	// The system suite can start as soon as all producers finish. The gates
	// still wait for the independent host suites before any merge or deployment.
	pr, deploy := workflow(t, "pr").Jobs, workflow(t, "deploy").Jobs
	for _, pair := range []struct {
		job    job
		wanted bool
	}{
		{pr["system-e2e"], false}, {pr["pr-ready"], true},
		{deploy["system-e2e"], false}, {deploy["release-ready"], true},
	} {
		needs, ok := pair.job.Needs.([]any)
		if !ok || slices.Contains(needs, any("worker-quality")) != pair.wanted {
			t.Error("unexpected Worker quality dependency")
		}
	}
	quality := workflow(t, "worker-quality").Jobs
	release := quality["release"]
	expect(t, "release profile", release.If, "github.event_name != 'workflow_dispatch' && inputs.test_release")
	if release.Needs != nil || quality["analysis-worker"].Needs != nil {
		t.Error("release tests and the normal Worker suite must run independently")
	}
	verified := false
	for _, s := range release.Steps {
		if s.Run == "cargo test --locked --release --workspace --lib" && !s.Optional && s.If == "" {
			verified = true
		}
	}
	if !verified {
		t.Error("release profile must exercise all Worker libraries")
	}
	for _, c := range []struct{ workflow, job, id, condition, command string }{
		{"web", "web", "ui", "inputs.check_ui", "playwright test"},
		{"web", "edge", "check", "inputs.check_edge", "apps/edge check"},
	} {
		j := workflow(t, c.workflow).Jobs[c.job]
		var target step
		for _, s := range j.Steps {
			if s.ID == c.id {
				target = s
			}
		}
		if target.Optional || !strings.Contains(target.Run, c.command) {
			t.Errorf("%s: missing required command", c.id)
		}
		expect(t, c.id, target.If, c.condition)
		expect(t, c.id+" result", j.Outputs[c.id], "${{ steps."+c.id+".outcome }}")
	}
}

func TestReleaseUsesTheTestedManifest(t *testing.T) {
	pr := workflow(t, "pr").Jobs
	release := workflow(t, "deploy").Jobs
	system := workflow(t, "system-e2e").Jobs["system"]
	for _, jobs := range []map[string]job{pr, release} {
		expect(t, "runtime", jobs["runtime"].Uses, "./.github/workflows/runtime.yml")
		if len(jobs["system-e2e"].With) != 1 {
			t.Fatal("system E2E requires the single set of producer outputs")
		}
	}
	producers := pr["system-e2e"].With["producers"]
	expect(t, "producers", release["system-e2e"].With["producers"], producers)
	for _, name := range []string{"runtime", "web", "worker"} {
		if !strings.Contains(producers, "toJSON(needs."+name+".outputs)") {
			t.Errorf("missing producer %s", name)
		}
	}
	var accept, confirm, gate step
	for _, s := range system.Steps {
		if s.ID == "accept" {
			accept = s
		}
	}
	expect(t, "manual boundary", accept.If, "github.event_name != 'workflow_dispatch'")
	expect(t, "system suite", accept.Env["JOURNEYS"], "${{ steps.journeys.outcome }}")
	expect(t, "recovery suite", accept.Env["RECOVERY"], "${{ steps.recovery.outcome }}")
	expect(t, "memory suite", accept.Env["MEMORY"], "${{ steps.memory.outcome }}")
	expect(t, "tested hash", system.Outputs["verified_sha256"], "${{ steps.accept.outputs.sha256 }}")
	for _, s := range release["release-ready"].Steps {
		if s.ID == "confirm" {
			confirm = s
		}
		if s.Run == "scripts/ci/check-workflow-gates.sh release" && !s.Optional && s.If == "" {
			gate = s
		}
	}
	expect(t, "selected again", confirm.Env["PRODUCERS"], producers)
	expect(t, "verified", confirm.Env["VERIFIED_SHA256"], "${{ needs.system-e2e.outputs.verified_sha256 }}")
	for _, need := range release["release-ready"].Needs.([]any) {
		name := need.(string)
		prefix := strings.ToUpper(strings.ReplaceAll(name, "-", "_"))
		expect(t, name, gate.Env[prefix+"_RESULT"], "${{ needs."+name+".result }}")
		expect(t, name, gate.Env[prefix+"_CHECKS"], "${{ needs."+name+".outputs.checks }}")
	}
	if release["deploy"].Needs != "release-ready" {
		t.Fatal("production must take its candidates solely from release-ready")
	}
}
