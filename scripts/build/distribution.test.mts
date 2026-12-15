import assert from "node:assert/strict";
import {
  mkdir,
  mkdtempDisposable,
  readFile,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { assemble } from "./distribution.mts";

test("the three install roots use the same pnpm release as mise", async () => {
  const root = new URL("../../", import.meta.url);
  const mise = await readFile(new URL("mise.toml", root), "utf8");
  const version = mise.match(/^pnpm = "([^"]+)"/mu)?.[1];
  assert.ok(version);
  for (const dir of ["", "apps/web/", "apps/edge/"]) {
    const file = new URL(dir + "package.json", root);
    assert.equal(JSON.parse(await readFile(file, "utf8")).packageManager, "pnpm@" + version, dir);
  }
});

test("an input build failure invalidates the previous distribution", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "distribution-"));
  const output = join(root.path, "dist/web-edge");
  await mkdir(output, { recursive: true });
  const failure = new Error("input build failed");
  await assert.rejects(
    assemble(root.path, () => {
      throw failure;
    }),
    failure,
  );
  await assert.rejects(stat(output), { code: "ENOENT" });
});

test("assembly combines the Worker and public files without accepting invalid inputs", async (t) => {
  await using root = await mkdtempDisposable(join(tmpdir(), "distribution-"));
  const web = join(root.path, "apps/web/dist");
  const edge = join(root.path, "apps/edge/dist");
  const output = join(root.path, "dist/web-edge");
  for (const dir of [web, join(edge, "assets"), join(edge, "worker")])
    await mkdir(dir, { recursive: true });
  const config = join(edge, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({ main: "worker/index.js", no_bundle: true, assets: { directory: "assets" } }),
  );
  await writeFile(join(edge, "worker/index.js"), "worker");
  await writeFile(join(edge, "assets/_headers"), "policy");
  await assert.rejects(assemble(root.path), { code: "ENOENT" });
  await writeFile(join(web, "index.html"), "shell");
  await assemble(root.path);
  assert.equal(await readFile(join(output, "assets/index.html"), "utf8"), "shell");
  assert.equal(await readFile(join(output, "assets/_headers"), "utf8"), "policy");
  assert.equal(await readFile(join(output, "worker/index.js"), "utf8"), "worker");
  await t.test("refuse symlinks in public files", async () => {
    const link = join(web, "linked");
    await symlink(join(edge, "wrangler.json"), link);
    await assert.rejects(assemble(root.path), /Unsupported distribution entry/u);
    await assert.rejects(stat(output), { code: "ENOENT" });
    await unlink(link);
  });
  await writeFile(join(web, "_headers"), "conflict");
  await assert.rejects(assemble(root.path), { code: "ERR_FS_CP_EEXIST" });
  await assert.rejects(stat(output), { code: "ENOENT" });
  await writeFile(config, "{}");
  await assert.rejects(assemble(root.path), /prebuilt Worker/u);
});
