package cipolicy

import (
	"strings"
	"testing"
)

func TestCandidateDownloads(t *testing.T) {
	action := read[struct{ Runs struct{ Steps []step } }](t, ".github/actions/load-candidates/action.yml")
	downloads := map[string]string{
		"${{ steps.manifest.outputs.runtime_name }}": "manifest.outputs.runtime_id",
		"web-edge-candidate":                         "manifest.outputs.edge_id",
		"analysis-candidate-metadata":                "manifest.outputs.worker_id",
		"analysis-candidate-image":                   "worker.outputs.image_artifact_id",
		"e2e-controlled-worker":                      "manifest.outputs.controlled_id",
		"e2e-session-fixture":                        "manifest.outputs.session_id",
	}
	var manifest, system, deploy step
	var metadata, image bool
	for _, s := range action.Runs.Steps {
		if s.Optional {
			t.Fatal("candidate validation and downloads must not be optional")
		}
		switch {
		case s.ID == "manifest":
			manifest = s
		case s.ID == "worker":
			metadata = strings.Contains(s.Run, "analysis-candidate analysis-candidate-metadata/candidate.json")
		case strings.Contains(s.Run, "verify-run-artifact"):
			image = metadata && s.If == "" && s.Env["ID"] == "${{ steps.worker.outputs.image_artifact_id }}"
		case strings.HasPrefix(s.Uses, "actions/download-artifact@"):
			path := s.With["path"]
			key, ok := downloads[path]
			if !ok || manifest.Run == "" || manifest.If != "" || (path == "analysis-candidate-image" && !image) {
				t.Fatal("unexpected or unverified download")
			}
			delete(downloads, path)
			expect(t, path, s.With["artifact-ids"], "${{ steps."+key+" }}")
			guard := ""
			if strings.HasPrefix(path, "e2e-") {
				guard = "inputs.mode == 'system'"
			}
			expect(t, path+" guard", s.If, guard)
		case s.If == "inputs.mode == 'system'":
			system = s
		case s.If == "inputs.mode == 'release'":
			deploy = s
		}
	}
	if len(downloads) != 0 || system.Run == "" || deploy.Run == "" {
		t.Fatal("missing candidate consumer")
	}

	// Exercise the actual field projection and mode boundary. Archive validation
	// and Docker loading have separate contract suites.
	run := bashSteps(t, t.TempDir(), "GITHUB_ENV=env", "GITHUB_OUTPUT=out", "GITHUB_WORKSPACE=/work",
		"GITHUB_RUN_ID=7", "GITHUB_RUN_ATTEMPT=4", "GITHUB_SHA=commit")
	run(`
		mkdir -p scripts/ci runtime analysis-candidate-image
		echo runtime-id > runtime/image-id.txt
		echo worker-id > analysis-candidate-image/image-id.txt
		echo inventory > inventory.json
		cat > candidate.json <<'EOF'
{"runtime":{"name":"runtime","imageRef":"runtime-ref","id":"11","digest":"rd","attempt":"2"},
 "worker":{"id":"12","digest":"wd","attempt":"3"},"edge":{"id":"13","digest":"ed","attempt":"1"},
 "controlled":{"id":"14","digest":"cd","attempt":"4"},"session":{"id":"15","digest":"sd","attempt":"2"}}
EOF
		cat > scripts/ci/ci-tool.sh <<'EOF'
#!/usr/bin/env bash
[[ "$*" == "verify-candidate-manifest $RUNNER_TEMP/candidate.json 7 4 commit" ]] && grep -qx inventory
EOF
		cat > scripts/ci/load-e2e-artifacts.sh <<'EOF'
#!/usr/bin/env bash
[[ "$RUNTIME_IMAGE" == runtime-id ]] || exit 1
printf 'MOMO_E2E_CONTROLLED_WORKER_IMAGE=controlled-id\nMOMO_E2E_SESSION_FIXTURE_DIR=/fixtures\n'
EOF
		chmod +x scripts/ci/*.sh
	`, true)
	run(manifest.Run, false, "MODE=unknown")
	run(manifest.Run, true, "MODE=system")
	run(`grep -qx worker_attempt=3 out
		grep -qx controlled_id=14 out
		grep -qx session_attempt=2 out`, true)
	got := run(system.Run+"\nLC_ALL=C sort env", true, "IMAGE_ARTIFACT_NAME=runtime")
	expect(t, "E2E inputs", got, `MOMO_E2E_CONTROLLED_WORKER_IMAGE=controlled-id
MOMO_E2E_EDGE_DIR=/work/web-edge-candidate/edge
MOMO_E2E_RUNTIME_IMAGE=runtime-id
MOMO_E2E_SESSION_FIXTURE_DIR=/fixtures
MOMO_E2E_WORKER_IMAGE=worker-id`)
	got = run(": > env\n"+deploy.Run+"\nLC_ALL=C sort env", true, "WORKER_REF=worker-ref")
	expect(t, "release inputs", got, `ANALYSIS_IMAGE_REF=worker-ref
EDGE_ARTIFACT_DIGEST=ed
EDGE_ARTIFACT_ID=13
IMAGE_ARTIFACT_NAME=runtime
IMAGE_REF=runtime-ref
RUNTIME_CANDIDATE_RUN_ATTEMPT=2
SOURCE_ARTIFACT_DIGEST=rd
SOURCE_ARTIFACT_ID=11`)
	run(": > out\n: > inventory.json\n"+manifest.Run, false, "MODE=release")
	run("test ! -s out", true)
}
