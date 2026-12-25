import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { dockerFailure, writeImages } from "./ocr-fixtures.mts";

test("memory inputs are distinct and near the upload limit without enlarging normal fixtures", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ocr-inputs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const normal = await writeImages(directory);
  const large = await writeImages(await mkdtemp(join(directory, "large-")), true);
  const limit = 3 * 1024 * 1024;
  assert.equal(new Set(Object.values(large).map((image) => image.sha256)).size, 3);
  for (const image of Object.values(large)) {
    assert.ok(image.size >= 1360 * 765 * 3 && image.size <= limit);
    const png = await readFile(image.path);
    assert.equal(png.length, image.size);
    assert.equal(png.readUInt32BE(16), 1360);
    assert.equal(png.readUInt32BE(20), 765);
  }
  assert.ok(normal.total_assets);
  const png = await readFile(normal.total_assets.path);
  assert.equal(png.readUInt32BE(16), 1920);
  assert.equal(png.readUInt32BE(20), 1080);
});

test("Docker diagnostics distinguish bootstrap phases without carrying captured output", () => {
  const secret = "fixture-credential-must-not-appear";
  const cause = Object.assign(new Error(secret), {
    code: 125,
    signal: "SIGTERM",
    stderr: secret,
    stdout: secret,
    cmd: secret,
    cause: new Error(secret),
  });
  const failure = dockerFailure("MinIO client image", "pull", cause);
  assert.equal(
    failure.message,
    "Owned E2E Docker MinIO client image failed (phase=pull, exit=125, signal=SIGTERM).",
  );
  assert.equal(failure.cause, undefined);
  assert.doesNotMatch(String(failure.stack), new RegExp(secret, "u"));
  assert.doesNotMatch(JSON.stringify(failure), new RegExp(secret, "u"));
  assert.match(
    dockerFailure("MinIO bucket creation", "run", { code: 1 }).message,
    /phase=run, exit=1, signal=none/u,
  );
});

test("Docker diagnostics reject unexpected process metadata and retain safe launch errors", () => {
  const unknown = dockerFailure("worker", "run", {
    code: "fixture-credential-must-not-appear",
    signal: "fixture-credential-must-not-appear",
  });
  assert.match(unknown.message, /exit=unknown, signal=unknown/u);
  assert.doesNotMatch(unknown.message, /fixture-credential/u);
  assert.match(dockerFailure("worker", "run", { code: "ENOENT" }).message, /exit=ENOENT/u);
});
