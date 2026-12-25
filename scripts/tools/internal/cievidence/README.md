# CI provenance and evidence

`ci-tool <command> --help` shows positional arguments. Commands validate local
inputs only; none calls Docker, Git, or a provider. Valid evidence exits `0`,
rejected evidence exits `1`, and argument errors exit `2`. Validation finishes
before success output is written. Errors contain fixed messages, not input
documents or underlying filesystem errors. Caller YAML/Shell decides whether a
nonzero exit blocks its flow.

| Command | Success output / contract |
| --- | --- |
| `candidate-manifest` | `RUN_ID MAX_ATTEMPT COMMIT < producers.json`. Canonical one-line JSON from the `runtime`, `worker` and `web` workflow outputs. Gate results are excluded from the hash. |
| `verify-candidate-manifest` | `FILE RUN_ID MAX_ATTEMPT COMMIT < inventory.json`. No output. Requires the exact canonical form, the tested commit and all five matching uploads. |
| `verify-run-artifact` | `RUN_ID NAME ID DIGEST < inventory.json`. No output. Checks one upload, including the manifest archive or the Worker image selected by verified metadata. |
| `runtime-candidate` | No output. Checks the candidate, patch, regular artifact files, actual archive/config hashes, and checkout pin. `repoRoot` supplies `fly.toml` and `.http4s-ref`. |
| `analysis-candidate` | Existing `key=value` candidate outputs after exact identity and digest checks. |
| `runtime-deployment` | Existing `key=value` deployment outputs. Requires schema v4 with the API image and Web edge from the same run/commit, preserving their separate producer attempts and the deployed edge version. Recorded patch revisions are not compared to the current checkout. |
| `edge-candidate` | No output. Checks the complete prebuilt Worker/config/assets tree against the producer run/attempt/commit and candidate hash before system E2E or deployment. |
| `release-receipt` | Canonical fleet receipt for the selected commit, run, maximum deployment attempt and tested manifest hash. A reused Worker retains its actual generation. |
| `serving-edge-version` | Version ID only, when the Edge deployment has a single version receiving all traffic. |
| `edge-deployment` | Allowlisted Worker name/version JSON from one matching Wrangler structured deploy event; rejects ambiguous or malformed output. |
| `e2e-candidate` | System E2E test artifact, not a release candidate. `controlled-worker` prints `image_ref`/`image_id` after archive sidecar and hash checks; `session-fixture` prints nothing after checking the JAR hash and its binding to the supplied, already verified Runtime image ID. Both check the producer run/attempt/commit and the artifact ID/digest format. |
| `postdeploy-evidence` | `{"schemaVersion":1,"status":"ok"}`. Requires one document within the existing size limit and every required check. Requires runtime smoke schema v2. Failure uses the existing structured error classification. |
| `worker-readiness` | JSON readiness report. Reads a provider JSON stream and requires all four events for the selected machine/workers with RFC3339 timestamps. Invalid inner application messages are ignored; malformed outer JSON rejects the input. Last occurrence uses stream order. |
| `artifact-digest` | Canonical `sha256:` digest from a lowercase bare or prefixed digest. |
| `analysis-archive` | Verified image ID. Checks archive bytes and sidecars; the caller still owns decompression, Docker loading, and pipeline failure propagation. |
| `image-id-match` | No output. Both IDs must be valid and equal. |
| `file-digest-match` | No output. The actual file hash must equal the supplied bare SHA-256. |

The manifest records Runtime, Web edge, Worker metadata, the controlled Worker
and the session fixture. Producer attempts may differ on a partial rerun. The
session fixture shares the Runtime attempt. No producer can come from a later
attempt. The inventory is the flattened array of artifacts from all pages of the
current run. Each selected ID and name must match exactly one non-expired upload
with the expected run ID and archive digest. The workflow separately checks the
hash of the manifest file verified by E2E. Each payload still requires its own
candidate validation before use.

`analysis-candidate` and `runtime-deployment` accept `--config <file>` after their
four positional arguments. The hash comparison completes before candidate or
deployment outputs are emitted. The configuration must belong to the selected
revision.

Metadata creation and validation share private parsed objects, wire guards,
archive/sidecar readers, and checkout pin rules in this package. No JSON
encode/decode round trip is used to cross an internal API.
The validators keep their distinct contracts: provenance records require exact
keys, postdeploy allows additional fields/checks, and readiness consumes a JSON
stream. They do not share an invented universal report schema.

`testdata` contains fixed synthetic baseline records for current candidate
formats, paired deployment metadata, and provider-wrapped readiness events. The archive
bytes are deliberately opaque hash fixtures, not a Docker image. Tests also
cover missing fields, wrong types, extra documents, stale producer identities,
config/archive mismatches, symlinks, and safe errors. These local contracts do
not establish live provider compatibility or successful deployment.

## Metadata creation and provider replies

The `create-*` commands write JSON to stdout; callers own destination files.
All provider commands validate before publishing allowlisted evidence.

| Command | Explicit arguments | Result |
| --- | --- | --- |
| `create-http4s-patch` | `--repository URL --scala-version VERSION --source-sha SHA --version VERSION` | Four-field patch JSON; source must match checkout `.http4s-ref` |
| `create-runtime-candidate` | `--artifact-dir DIR --run-id ID --run-attempt N --commit SHA --image-ref REF` | Runtime candidate v2; checks recorded image identity/archive checksum, hashes archive and checkout config, validates patch pin |
| `create-analysis-candidate` | Same flags plus `--artifact-id ID --artifact-digest DIGEST` | Analysis candidate v1; checks archive and image records, hashes checkout config, canonicalizes artifact digest |
| `create-e2e-candidate` | `--kind controlled-worker\|session-fixture --artifact-dir DIR --run-id ID --run-attempt N --commit SHA`, plus `--runtime-image-id ID` for `session-fixture` only | E2E candidate v1 from the measured archive or JAR; the fixture must already be bound to that Runtime image ID |
| `create-edge-candidate` | `--artifact-dir DIR --run-id ID --run-attempt N --commit SHA` | Edge candidate v1; hashes regular files by relative path and content across the complete deployable tree |
| `create-runtime-deployment` | `--candidate FILE --run-attempt N --registry-ref REF --source-artifact-id ID --source-artifact-digest DIGEST --manifest FILE --manifest-artifact-id ID --manifest-artifact-digest DIGEST --edge-candidate FILE --edge-artifact-id ID --edge-artifact-digest DIGEST --edge-deployment FILE` | Deployment v4; source attempt/commit/run/image identity come from the validated candidate; deployment attempt is explicit |

`create-runtime-deployment` validates candidate metadata against checkout config
and patch pin, rechecks the prebuilt edge tree, and requires both candidates to
refer to the same run and commit. The caller must still run the archive validator before loading an
image; deployment generation does not reopen or load its archive.

These commands interpret one JSON document on stdin, allowing additional
provider-owned fields but publishing only selected evidence:

| Command | Arguments | Result |
| --- | --- | --- |
| `resolve-pushed-image` | `IMAGE_TAG` | Unique matching immutable repository digest; duplicate identical entries are allowed |
| `resolve-deployment-run` | `OWNER/REPOSITORY` | `candidate_sha` and `run_attempt` output lines after trusted successful deploy-run checks |
| `verify-manifest-artifact` | `DEPLOYMENT_JSON RUN_ID` | No output; verifies provider artifact identity, digest, name, expiry, and workflow run |
| `runtime-machine-evidence` | `IMAGE_REF` | v1 `singleStartedExactImage` evidence |
| `runtime-machine-id` | `IMAGE_REF` | Validated ID of the single started exact-image machine |
| `runtime-machine-start-id` | `IMAGE_REF` | ID of the single stopped exact-image machine; empty output if already started |
| `analysis-machine-start-id` | `IMAGE_REF RELEASE_SHA ANALYSIS_WORKER_ID OCR_WORKER_ID` | Stopped machine ID after the enabled deployment configuration and generation checks; empty output if already started |
| `analysis-machine-identity` | None | Tab-separated ID, immutable image, config version for maintenance identity rechecks |
| `analysis-reusable-release` | `IMAGE_REF` | Prior release SHA when the enabled immutable machine/config is reusable; otherwise an empty line |
| `analysis-machine-evidence` | `IMAGE_REF RELEASE_SHA ANALYSIS_WORKER_ID OCR_WORKER_ID` | Allowlisted enabled deployment state after exact image, configuration, and worker generation checks |
| `analysis-secrets` | `ready` or `unstaged` | No output; checks required connection readiness or absence of staged secrets |
| `canonical-json` | None | Compact JSON with recursively sorted object keys and a final newline; used on both manifest hashing paths |
| `public-edge-evidence` | None | v1 status evidence only when the exact runtime edge smoke event succeeds |

The Go canonical output is the baseline for compatibility between releases
after this refactor. It is not a byte-compatibility guarantee with the former
`jq` output. Fixtures cover OCI manifest fields and escaped U+2028/U+2029;
canonicalizing the canonical result preserves its bytes. Numeric lexemes remain
exact (no float64 conversion). Runtime/deployment tests use a frozen v4 document
and the real consumer validators, including a different producer/deployer
attempt. Provider tests cover stale generations, unrelated/ambiguous digests,
invalid JSON streams, untrusted runs, missing readiness, and evidence redaction.

Network requests, archive transfer/loading, Git ancestry, polling, GitHub output
publication, and deployment sequencing remain with the caller. The fixed JSON
`manifestVerified` and unchanged-worker acknowledgements contain no provider
interpretation and can be written directly by the shell after successful checks.
