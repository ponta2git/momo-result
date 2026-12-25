import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { bundleWorker, createInterruptionSignal } from "./process.mts";

const edgeDirectory = fileURLToPath(new URL("../", import.meta.url));
const output = join(edgeDirectory, "dist");
const signal = createInterruptionSignal("Edge build");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
try {
  await bundleWorker(edgeDirectory, join(output, "worker"), signal);
  const config = JSON.parse(await readFile(join(edgeDirectory, "wrangler.json"), "utf8"));
  await cp(join(edgeDirectory, "assets"), join(output, "assets"), { recursive: true });
  delete config.$schema;
  await writeFile(
    join(output, "wrangler.json"),
    JSON.stringify(
      {
        ...config,
        main: "worker/index.js",
        no_bundle: true,
      },
      null,
      2,
    ) + "\n",
  );
  signal.throwIfAborted();
} catch (error) {
  await rm(output, { recursive: true, force: true });
  throw error;
}
