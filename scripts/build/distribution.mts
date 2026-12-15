import { execFileSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  rename,
  rm,
  lstat,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Refuse links and file collisions before either can redirect or replace an asset.
function copy(source: string, target: string) {
  return cp(source, target, {
    recursive: true,
    force: false,
    errorOnExist: true,
    async filter(path) {
      const entry = await lstat(path);
      if (!entry.isFile() && !entry.isDirectory())
        throw new Error(`Unsupported distribution entry: ${path}`);
      return true;
    },
  });
}

// The Edge bundle owns its settings and delivery policy. Web contributes only public files.
export async function assemble(root: string, buildInputs?: () => void | Promise<void>) {
  const web = join(root, "apps/web/dist");
  const edge = join(root, "apps/edge/dist");
  const dist = join(root, "dist");
  const output = join(dist, "web-edge");
  // A failed input build must not leave a previous release available for testing.
  await rm(output, { recursive: true, force: true });
  await buildInputs?.();
  await mkdir(dist, { recursive: true });
  await using staging = await mkdtempDisposable(join(dist, ".assemble-"));
  const bundle = join(staging.path, "web-edge");
  await copy(edge, bundle);
  if (!(await lstat(web)).isDirectory()) throw new Error("Expected a Web build directory");
  const config = JSON.parse(await readFile(join(bundle, "wrangler.json"), "utf8"));
  if (
    config.main !== "worker/index.js" ||
    config.no_bundle !== true ||
    config.assets?.directory !== "assets"
  ) {
    throw new Error("Expected a prebuilt Worker with a local assets directory");
  }
  for (const file of [
    join(bundle, config.main),
    join(bundle, "assets/_headers"),
    join(web, "index.html"),
  ]) {
    if (!(await lstat(file)).isFile()) throw new Error(`Expected a file: ${file}`);
  }
  for (const name of await readdir(web)) {
    await copy(join(web, name), join(bundle, "assets", name));
  }
  await rename(bundle, output);
}

if (import.meta.main) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const buildInputs = () => {
    for (const project of ["apps/web", "apps/edge"]) {
      execFileSync("pnpm", ["--dir", project, "build"], { cwd: root, stdio: "inherit" });
    }
  };
  await assemble(root, process.argv.includes("--build") ? buildInputs : undefined);
}
