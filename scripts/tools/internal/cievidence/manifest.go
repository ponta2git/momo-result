package cievidence

// The immutable selection binds each producer attempt to the run and tested
// commit. The Worker metadata selects its image separately, after validation.
var manifestRoles = map[string]string{
	"runtime": "runtime-image", "worker": "analysis-candidate-metadata",
	"edge": "web-edge", "session": "e2e-session-fixture", "controlled": "e2e-controlled-worker",
}

type artifactSelection struct{ id, digest, attempt string }

// Only artifact identity crosses the workflow boundary. Job checks are judged
// by the PR/release gate and are not part of the reproducible manifest hash.
func candidateManifest(value any, current runIdentity) (string, error) {
	p := objectMap(value)
	r, w, web := objectMap(p["runtime"]), objectMap(p["worker"]), objectMap(p["web"])
	if !p.keys("runtime", "worker", "web") ||
		!r.keys("checks", "artifact_id", "artifact_digest", "artifact_name", "image_ref", "run_attempt", "session_fixture_artifact_id", "session_fixture_artifact_digest") ||
		!w.keys("checks", "metadata_artifact_id", "metadata_artifact_digest", "metadata_artifact_name", "producer_run_attempt", "controlled_worker_artifact_id", "controlled_worker_artifact_digest", "controlled_worker_run_attempt") ||
		!web.keys("checks", "edge_artifact_id", "edge_artifact_digest", "edge_run_attempt") {
		return "", invalid
	}
	selection := map[string]artifactSelection{
		"runtime":    {r.text("artifact_id"), r.text("artifact_digest"), r.text("run_attempt")},
		"session":    {r.text("session_fixture_artifact_id"), r.text("session_fixture_artifact_digest"), r.text("run_attempt")},
		"worker":     {w.text("metadata_artifact_id"), w.text("metadata_artifact_digest"), w.text("producer_run_attempt")},
		"controlled": {w.text("controlled_worker_artifact_id"), w.text("controlled_worker_artifact_digest"), w.text("controlled_worker_run_attempt")},
		"edge":       {web.text("edge_artifact_id"), web.text("edge_artifact_digest"), web.text("edge_run_attempt")},
	}
	m, err := assembleManifest(current, selection)
	if err != nil || !r.equals("artifact_name", str(field(m, "runtime", "name"))) ||
		!r.equals("image_ref", str(field(m, "runtime", "imageRef"))) ||
		!w.equals("metadata_artifact_name", str(field(m, "worker", "name"))) {
		return "", invalid
	}
	return encodeLine(m)
}

func assembleManifest(current runIdentity, selection map[string]artifactSelection) (object, error) {
	if !current.valid() || selection["session"].attempt != selection["runtime"].attempt {
		return nil, invalid
	}
	m := object{"schemaVersion": 1, "runId": current.RunID, "commit": current.Commit}
	ids := map[string]bool{}
	for role, prefix := range manifestRoles {
		ref := selection[role]
		source := runIdentity{current.RunID, ref.attempt, current.Commit}
		digest, err := normalizeArtifactDigest(ref.digest)
		if err != nil || !source.valid() || !positiveIDPattern.MatchString(ref.id) || ids[ref.id] {
			return nil, invalid
		}
		// Both attempts are positive decimal strings with no leading zero.
		// A partial rerun can reuse older artifacts, never a future attempt.
		max := current.RunAttempt
		if len(ref.attempt) > len(max) || (len(ref.attempt) == len(max) && ref.attempt > max) {
			return nil, invalid
		}
		ids[ref.id] = true
		entry := object{"attempt": ref.attempt, "id": ref.id, "name": source.artifact(prefix), "digest": digest}
		if role == "runtime" {
			entry["imageRef"] = source.imageRef(runtimeRepository)
		}
		m[role] = entry
	}
	return m, nil
}

func verifyCandidateManifest(inventory any, path string, current runIdentity) error {
	data, err := readRegular(path)
	if err != nil {
		return err
	}
	m, err := decodeObject(data)
	if err != nil {
		return err
	}
	selection := map[string]artifactSelection{}
	for role := range manifestRoles {
		entry := objectMap(m[role])
		selection[role] = artifactSelection{entry.text("id"), entry.text("digest"), entry.text("attempt")}
	}
	expected, err := assembleManifest(current, selection)
	if err != nil {
		return err
	}
	// This file is hashed and reused verbatim. Requiring the producer's exact
	// representation also rejects duplicate keys and noncanonical digests.
	line, err := encodeLine(expected)
	if err != nil || string(data) != line {
		return invalid
	}
	for role, ref := range selection {
		if err := verifyRunArtifact(inventory, current.RunID, str(field(expected, role, "name")), ref.id, ref.digest); err != nil {
			return err
		}
	}
	return nil
}

// Match both keys independently to reject collisions, including a second
// artifact with the same name and a different ID. Other jobs' artifacts and
// earlier attempts in this run may be present.
func verifyRunArtifact(inventory any, runID, name, id, digest string) error {
	list, ok := inventory.([]any)
	expected, err := normalizeArtifactDigest(digest)
	if !ok || err != nil || name == "" || !positiveIDPattern.MatchString(runID) || !positiveIDPattern.MatchString(id) {
		return invalid
	}
	found := false
	for _, item := range list {
		sameID, sameName := number(field(item, "id")) == id, field(item, "name") == name
		if !sameID && !sameName {
			continue
		}
		if found || !sameID || !sameName || field(item, "digest") != expected ||
			field(item, "expired") != false || number(field(item, "workflow_run", "id")) != runID {
			return invalid
		}
		found = true
	}
	if !found {
		return invalid
	}
	return nil
}
