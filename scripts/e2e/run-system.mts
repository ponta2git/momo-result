import { fileURLToPath } from "node:url";

import {
  childEnvironment,
  createInterruptionSignal,
  runPlaywrightCommand,
} from "../../apps/web/scripts/e2e/runtime.mts";
import { withSystemEnvironment } from "./system-environment.mts";

const contracts = process.argv.includes("--contracts");
const controlled = contracts || process.argv.includes("--controlled");
const hold = process.argv.includes("--hold");
const memory = process.argv.includes("--memory");
if (memory && process.argv.length !== 3)
  throw new Error("Run the complete isolated memory suite with pnpm e2e --memory.");
const args = process.argv
  .slice(2)
  .filter((arg) => !["--controlled", "--hold", "--contracts", "--memory"].includes(arg));
const signal = createInterruptionSignal("System E2E");
try {
  await withSystemEnvironment({ controlled, memory, signal }, async (metadata, metadataFile) => {
    console.log(`System E2E ready: ${metadataFile}`);
    if (hold) {
      await new Promise<void>((resolveStop) => {
        signal.addEventListener("abort", () => resolveStop(), { once: true });
        if (signal.aborted) resolveStop();
      });
      return;
    }
    const config = contracts
      ? "playwright.contracts.config.ts"
      : controlled
        ? "playwright.recovery.config.ts"
        : "playwright.system.config.ts";
    await runPlaywrightCommand(["--config", config, ...args], {
      cwd: fileURLToPath(new URL("../../apps/web/", import.meta.url)),
      env: childEnvironment({
        DOCKER_HOST: process.env["DOCKER_HOST"],
        DOCKER_CONTEXT: process.env["DOCKER_CONTEXT"],
        DOCKER_CERT_PATH: process.env["DOCKER_CERT_PATH"],
        DOCKER_CONFIG: process.env["DOCKER_CONFIG"],
        DOCKER_TLS_VERIFY: process.env["DOCKER_TLS_VERIFY"],
        DOCKER_API_VERSION: process.env["DOCKER_API_VERSION"],
        MOMO_E2E_METADATA: metadataFile,
        MOMO_E2E_MEMORY: memory ? "1" : undefined,
        PLAYWRIGHT_BASE_URL: metadata.webOrigin,
      }),
      label: controlled ? "Recovery and integration contracts" : "System E2E",
      signal,
    });
  });
} catch (error) {
  // The environment handles interruption; a remaining error can be a cleanup failure.
  console.error(error instanceof Error ? error.message : "System E2E failed.");
  if (!signal.aborted) process.exitCode = 1;
}
