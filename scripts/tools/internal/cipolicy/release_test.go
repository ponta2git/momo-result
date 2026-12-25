package cipolicy

import (
	"maps"
	"reflect"
	"strings"
	"testing"
)

// Check the real workflow order, including all mutations. An optional step or
// a conditional skip must not turn a failed preflight into an applied release.
func ordered(t *testing.T, j job, commands ...string) map[string]step {
	t.Helper()
	steps := map[string]step{}
	next := 0
	for _, s := range j.Steps {
		if s.ID != "" {
			steps[s.ID] = s
		}
		for _, command := range commands {
			if s.Uses != command && !strings.Contains(s.Run, command) {
				continue
			}
			if next == len(commands) || commands[next] != command || s.If != "" || s.Optional {
				t.Fatalf("unexpected order or conditional gate at %s", command)
			}
			next++
			break
		}
	}
	if next != len(commands) {
		t.Fatalf("missing required step %s", commands[next])
	}
	return steps
}

func TestProductionBoundaries(t *testing.T) {
	type triggers struct{ On map[string]any }
	for name, event := range map[string]string{
		"deploy": "push", "analysis-production": "workflow_dispatch", "runtime-release": "workflow_call",
	} {
		events := read[triggers](t, ".github/workflows/"+name+".yml").On
		if _, ok := events[event]; !ok || len(events) != 1 {
			t.Errorf("%s should only allow %s", name, event)
		}
		if event == "push" && !reflect.DeepEqual(events[event], map[string]any{"branches": []any{"master"}}) {
			t.Fatal("unexpected release trigger")
		}
	}
	d := workflow(t, "deploy")
	manual := workflow(t, "analysis-production").Jobs
	if len(manual) != 1 || d.Concurrency.Group == "" || d.Concurrency.Queue != "max" || d.Concurrency.Cancel || d.Concurrency != manual["operate"].Concurrency {
		t.Fatal("release and manual maintenance require a shared, non-cancelling lock")
	}
	for _, j := range []job{d.Jobs["deploy"], d.Jobs["maintain"], manual["operate"]} {
		expect(t, "protected environment", j.Environment.Name, "production")
	}
	for name, j := range d.Jobs {
		if j.Permissions["contents"] == "write" && name != "publish" {
			t.Errorf("%s should not have release write access", name)
		}
	}
	if !reflect.DeepEqual(d.Jobs["maintain"].Needs, []any{"release-ready", "deploy"}) ||
		!reflect.DeepEqual(d.Jobs["publish"].Needs, []any{"release-ready", "deploy", "maintain"}) {
		t.Fatal("publication must wait for deployment and maintenance of the selected manifest")
	}
	for _, name := range []string{"release-ready", "deploy", "maintain", "publish"} {
		expect(t, "unconditional downstream success gate", d.Jobs[name].If, "")
	}
}

func TestReleaseSequenceAndEvidence(t *testing.T) {
	d := workflow(t, "deploy").Jobs
	deploy := ordered(t, d["deploy"],
		"require-current-release.sh fresh", "./.github/actions/setup-production", "./.github/actions/setup-node-project",
		"candidate-manifest.sh download", "file-digest-match", "./.github/actions/load-candidates",
		"release-edge.sh preflight", "deploy-runtime.sh prepare", "deploy-processing-worker.sh prepare",
		"require-current-release.sh current", "deploy-runtime.sh apply", "deploy-runtime.sh verify",
		"release-edge.sh deploy", "create-runtime-deployment", "runtime-postdeploy-smoke.sh",
		"deploy-processing-worker.sh apply", "release-receipt.sh record")
	// The archived manifest and immutable provenance are release requirements.
	// Losing a diagnostic copy after a successful rollout cannot justify replay.
	for _, id := range []string{"manifest-upload", "provenance"} {
		if s := deploy[id]; s.Optional || s.If != "" || !strings.HasPrefix(s.Uses, "actions/upload-artifact@") {
			t.Errorf("missing required provenance upload %s", id)
		}
	}
	for _, name := range []string{"deploy", "maintain"} {
		for _, s := range d[name].Steps {
			if s.If == "always()" && !s.Optional {
				t.Errorf("diagnostic step %s must not turn a verified change into a failed deployment", s.Name)
			}
		}
	}
	expect(t, "attempt history job", d["deploy"].Name, "")
	expect(t, "attempt history step", deploy["runtime"].Name, "Apply verified Runtime")
	for _, id := range []string{"runtime", "identity"} {
		expect(t, id, deploy[id].Env["REGISTRY_REF"], "${{ steps.registry.outputs.registry_ref }}")
		expect(t, id, deploy[id].Env["WRITER"], "${{ steps.registry.outputs.writer }}")
	}
	expect(t, "Worker digest", deploy["worker"].Env["ANALYSIS_REGISTRY_REF"], "${{ steps.worker-image.outputs.registry_ref }}")
	for key, source := range map[string]string{
		"MANIFEST_SHA256": "needs.release-ready.outputs.manifest_sha256", "RUNTIME_REF": "steps.registry.outputs.registry_ref",
		"EDGE_VERSION": "steps.edge.outputs.version", "WORKER_REF": "steps.worker-image.outputs.registry_ref",
		"WORKER_GENERATION": "steps.worker.outputs.worker_generation", "WORKER_ACTION": "steps.worker.outputs.worker_action",
	} {
		expect(t, key, deploy["record"].Env[key], "${{ "+source+" }}")
	}
	expect(t, "receipt", d["deploy"].Outputs["receipt"], "${{ steps.record.outputs.receipt }}")
	maintain := ordered(t, d["maintain"], "release-receipt.sh maintain", "release-edge.sh verify",
		"analysis-maintain.sh auto", "release-edge.sh verify")
	expect(t, "deployed receipt", maintain["receipt"].Env["RECEIPT"], "${{ needs.deploy.outputs.receipt }}")
	expect(t, "terminal", d["maintain"].Outputs["terminal"], "${{ steps.analysis.outputs.terminal }}")
	expect(t, "confirmed receipt", d["maintain"].Outputs["confirmed_receipt"], "${{ steps.receipt.outputs.digest }}")
	publish := d["publish"]
	expect(t, "publication", publish.Uses, "./.github/workflows/runtime-release.yml")
	if !maps.Equal(publish.With, map[string]string{
		"manifest_sha256": "${{ needs.release-ready.outputs.manifest_sha256 }}", "receipt": "${{ needs.deploy.outputs.receipt }}",
		"confirmed_receipt": "${{ needs.maintain.outputs.confirmed_receipt }}", "terminal": "${{ needs.maintain.outputs.terminal }}",
	}) {
		t.Fatal("publish must verify the deployment that passed maintenance")
	}
	ordered(t, workflow(t, "runtime-release").Jobs["publish"],
		"release-receipt.sh publish", "runtime-release-notes.sh", "publish-runtime-release.sh")
}
