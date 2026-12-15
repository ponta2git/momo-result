import {
  cp,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The Edge bundle owns its settings and delivery policy. Web contributes only public files.
export async function assemble(root: string) {
  const web = join(root, "apps/web/dist");
  const edge = join(root, "apps/edge/dist");
  const dist = join(root, "dist");
  const output = join(dist, "web-edge");
  await mkdir(dist, { recursive: true });
  await rm(output, { recursive: true, force: true });
  await using staging = await mkdtempDisposable(join(dist, ".assemble-"));
  const bundle = join(staging.path, "web-edge");
  const config = JSON.parse(await readFile(join(edge, "wrangler.json"), "utf8"));
  if (
    config.main !== "worker/index.js" ||
    config.no_bundle !== true ||
    config.assets?.directory !== "assets"
  ) {
    throw new Error("Expected a prebuilt Worker with a local assets directory");
  }
  for (const file of [
    join(edge, config.main),
    join(edge, "assets/_headers"),
    join(web, "index.html"),
  ]) {
    if (!(await stat(file)).isFile()) throw new Error(`Expected a file: ${file}`);
  }
  await cp(edge, bundle, { recursive: true });
  for (const name of await readdir(web)) {
    await cp(join(web, name), join(bundle, "assets", name), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }
  await rename(bundle, output);
}

if (import.meta.main) {
  await assemble(fileURLToPath(new URL("../../", import.meta.url)));
}
