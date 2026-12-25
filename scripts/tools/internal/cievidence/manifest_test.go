package cievidence

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func producerOutputs() object {
	return object{
		"runtime": object{
			"checks": "private-input-marker", "run_attempt": "2",
			"artifact_id": "101", "artifact_digest": fixtureSHA, "artifact_name": "runtime-image-123-2",
			"image_ref":                   runtimeRepository + ":" + fixtureCommit + "-123-2",
			"session_fixture_artifact_id": "102", "session_fixture_artifact_digest": strings.Repeat("b", 64),
		},
		"worker": object{
			"checks": "private-input-marker", "producer_run_attempt": "1",
			"metadata_artifact_id": "103", "metadata_artifact_digest": "sha256:" + strings.Repeat("c", 64),
			"metadata_artifact_name":        "analysis-candidate-metadata-123-1",
			"controlled_worker_artifact_id": "104", "controlled_worker_artifact_digest": strings.Repeat("d", 64),
			"controlled_worker_run_attempt": "9",
		},
		"web": object{
			"checks": "private-input-marker", "edge_run_attempt": "10",
			"edge_artifact_id": "105", "edge_artifact_digest": strings.Repeat("e", 64),
		},
	}
}

func artifactInventory() []object {
	var inventory []object
	for index, name := range []string{
		"runtime-image-123-2", "e2e-session-fixture-123-2", "analysis-candidate-metadata-123-1",
		"e2e-controlled-worker-123-9", "web-edge-123-10", "analysis-worker-image-123-1",
	} {
		inventory = append(inventory, object{
			"id": 101 + index, "name": name, "expired": false,
			"digest":       "sha256:" + strings.Repeat(string("abcdef"[index]), 64),
			"workflow_run": object{"id": 123}, "other": "private-input-marker",
		})
	}
	return inventory
}

func manifestCommand(t *testing.T, command string, args []string, value any, success bool) string {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	code, out, diagnostics := call(t, command, args, string(data), "")
	if (code == 0) != success || (code != 0 && code != 1) ||
		(!success || command != "candidate-manifest") && out != "" ||
		strings.Contains(out+diagnostics, "private-input-marker") {
		t.Fatalf("%s: expected success=%t, got code=%d or unsafe output", command, success, code)
	}
	return out
}

func TestCandidateManifestRoundTripAcrossAttempts(t *testing.T) {
	args := []string{"123", "10", fixtureCommit}
	manifest := manifestCommand(t, "candidate-manifest", args, producerOutputs(), true)
	if !strings.HasSuffix(manifest, "\n") || strings.Count(manifest, "\n") != 1 {
		t.Fatal("expected a single JSON line")
	}
	// Neither a later consumer attempt nor gate diagnostics change the selection.
	args[1] = "11"
	producers := producerOutputs()
	objectMap(producers["web"])["checks"] = "new-check=success"
	if manifestCommand(t, "candidate-manifest", args, producers, true) != manifest {
		t.Fatal("a retry changed the manifest")
	}
	path := filepath.Join(t.TempDir(), "manifest.json")
	put(t, path, manifest)
	verify := append([]string{path}, args...)
	inventory := artifactInventory()
	manifestCommand(t, "verify-candidate-manifest", verify, inventory, true)
	for i := range 5 {
		missing := append([]object{}, inventory[:i]...)
		manifestCommand(t, "verify-candidate-manifest", verify, append(missing, inventory[i+1:]...), false)
	}
	for _, bad := range [][]string{{path, "124", "11", fixtureCommit}, {path, "123", "9", fixtureCommit}, {path, "123", "11", fixturePin}} {
		manifestCommand(t, "verify-candidate-manifest", bad, inventory, false)
	}
	for _, bad := range []string{
		strings.Replace(manifest, "e2e-session-fixture-123-2", "e2e-session-fixture-123-1", 1),
		strings.Replace(manifest, "sha256:", "", 1),
		strings.Replace(manifest, "runtime-image-", "web-edge-", 1),
		strings.Replace(manifest, "101", "999", 1),
		strings.Replace(manifest, fixtureCommit, fixturePin, 1),
		strings.Replace(manifest, "{", "{\"schemaVersion\":1,", 1),
		strings.Replace(manifest, "{", "{\"private-input-marker\":1,", 1),
		manifest + "{}",
	} {
		put(t, path, bad)
		manifestCommand(t, "verify-candidate-manifest", verify, inventory, false)
	}
	// Even a real fixture from another attempt cannot replace the one that
	// was built by the Runtime producer.
	inventory[1]["name"] = "e2e-session-fixture-123-1"
	other := mutated(t, []byte(manifest), func(m object) {
		session := objectMap(m["session"])
		session["attempt"], session["name"] = "1", inventory[1]["name"]
	})
	put(t, path, string(other)+"\n")
	manifestCommand(t, "verify-candidate-manifest", verify, inventory, false)
}

func TestCandidateManifestRejectsIncompleteOrMixedProducers(t *testing.T) {
	args := []string{"123", "10", fixtureCommit}
	for project, fields := range producerOutputs() {
		for key := range objectMap(fields) {
			t.Run(project+"/"+key, func(t *testing.T) {
				p := producerOutputs()
				delete(objectMap(p[project]), key)
				manifestCommand(t, "candidate-manifest", args, p, false)
				if key != "checks" {
					objectMap(p[project])[key] = "private-input-marker"
					manifestCommand(t, "candidate-manifest", args, p, false)
				}
			})
		}
	}
	for _, tc := range []struct {
		producer, key string
		value         any
	}{
		{"runtime", "artifact_id", ""}, {"runtime", "artifact_id", "101,102"},
		{"runtime", "run_attempt", "10"}, {"runtime", "artifact_name", "runtime-image-123-1"},
		{"runtime", "session_fixture_artifact_digest", "sha256:bad"},
		{"worker", "metadata_artifact_id", "101"}, {"worker", "metadata_artifact_name", "analysis-candidate-metadata-999-1"},
		{"worker", "controlled_worker_artifact_id", "0"}, {"worker", "controlled_worker_artifact_id", "101,102"},
		{"worker", "controlled_worker_artifact_digest", ""}, {"worker", "controlled_worker_artifact_digest", "sha512:" + fixtureSHA},
		{"worker", "controlled_worker_run_attempt", ""}, {"worker", "controlled_worker_run_attempt", "0"},
		{"worker", "controlled_worker_run_attempt", "11"}, {"worker", "producer_run_attempt", "0"},
		{"web", "edge_run_attempt", "100"}, {"web", "edge_artifact_id", 105}, {"web", "extra", "private-input-marker"},
	} {
		producers := producerOutputs()
		objectMap(producers[tc.producer])[tc.key] = tc.value
		manifestCommand(t, "candidate-manifest", args, producers, false)
	}
	for _, bad := range [][]string{{"0", "10", fixtureCommit}, {"123", "01", fixtureCommit}, {"123", "10", fixtureCommit[:7]}} {
		manifestCommand(t, "candidate-manifest", bad, producerOutputs(), false)
	}
}

func TestRunArtifactUsesUnambiguousGitHubInventory(t *testing.T) {
	args := []string{"123", "analysis-worker-image-123-1", "106", strings.Repeat("f", 64)}
	manifestCommand(t, "verify-run-artifact", args, artifactInventory(), true)
	args[3] = "sha256:" + args[3]
	manifestCommand(t, "verify-run-artifact", args, artifactInventory(), true)
	for _, patch := range []object{
		{"id": 107}, {"name": "analysis-worker-image-123-2"}, {"digest": testDigest}, {"expired": true},
		{"expired": nil}, {"workflow_run": object{"id": 124}}, {"workflow_run": nil}, {"id": "106"},
	} {
		inventory := artifactInventory()
		for k, v := range patch {
			inventory[5][k] = v
		}
		manifestCommand(t, "verify-run-artifact", args, inventory, false)
	}
	for _, duplicate := range []object{
		artifactInventory()[5], {"id": 106, "name": "another"}, {"id": 107, "name": args[1]},
	} {
		manifestCommand(t, "verify-run-artifact", args, append(artifactInventory(), duplicate), false)
	}
	manifestCommand(t, "verify-run-artifact", args, []object{}, false)
}
