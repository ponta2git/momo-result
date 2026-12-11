import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

import { dockerFailure } from "../../apps/web/scripts/e2e/ocr-fixtures.mts";
import {
  applyMigrations,
  configureDockerHost,
  createInterruptionSignal,
  startPostgres,
} from "../../apps/web/scripts/e2e/runtime.mts";
import { cleanupResources } from "./system-environment.mts";

// This producer fixture changes global member names, so it owns a separate database.
const execute = promisify(execFile);
const signal = createInterruptionSignal("Notification contract");
configureDockerHost();
const image = process.env["MOMO_E2E_CONTROLLED_WORKER_IMAGE"];
if (!image) throw new Error("MOMO_E2E_CONTROLLED_WORKER_IMAGE is required.");
const imageId = (
  await execute("docker", ["image", "inspect", "--format", "{{.Id}}", image])
).stdout.trim();
if (!/^sha256:[0-9a-f]{64}$/u.test(imageId))
  throw new Error("Expected immutable Worker image identity.");
const directory = await mkdtemp(join(tmpdir(), "momo-notification-contract-"));
const name = basename(directory).toLowerCase();
const resources: Parameters<typeof cleanupResources>[0] = [
  {
    label: "contract temporary files",
    close: () => rm(directory, { recursive: true, force: true }),
  },
];
try {
  const postgres = await startPostgres("mom24_e2e");
  resources.push({ label: "contract database", close: () => postgres.stop() });
  signal.throwIfAborted();
  await applyMigrations(postgres, "mom24_e2e", signal);
  const environment = join(directory, "worker.env");
  await writeFile(
    environment,
    [
      `ANALYSIS_CONTROL_SMOKE_DATABASE_URL=postgres://postgres:postgres@host.docker.internal:${postgres.getMappedPort(5432)}/mom24_e2e`,
      "ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED=true",
      "",
    ].join("\n"),
    { mode: 0o600, flag: "wx" },
  );
  resources.push({
    label: "contract Worker",
    close: async () => {
      const ids = (
        await execute("docker", ["ps", "-aq", "--filter", `name=^/${name}$`], {
          timeout: 20_000,
        })
      ).stdout.trim();
      if (ids) await execute("docker", ["rm", "--force", name], { timeout: 20_000 });
    },
  });
  signal.throwIfAborted();
  const result = await execute(
    "docker",
    [
      "run",
      "--rm",
      "--name",
      name,
      "--memory",
      "768m",
      "--cpus",
      "2",
      "--add-host",
      "host.docker.internal:host-gateway",
      "--env-file",
      environment,
      "--entrypoint",
      "/usr/local/bin/mom24-worker-test",
      imageId,
      "series_analysis::control::integration_tests::notifications::policy::limits::real_postgres_maximum_standard_notification_passes_discord_rendering",
      "--ignored",
      "--exact",
    ],
    { signal, timeout: 120_000 },
  ).catch((error: unknown) => {
    throw dockerFailure("Notification contract", "run", error);
  });
  // libtest also succeeds for an unmatched filter; the named contract must actually run.
  if (!/test result: ok\. 1 passed; 0 failed;/u.test(result.stdout)) {
    throw new Error("Expected the Worker image to pass the notification contract test.");
  }
} catch (error) {
  if (!signal.aborted) {
    console.error(error instanceof Error ? error.message : "Notification contract failed.");
    process.exitCode = 1;
  }
} finally {
  await cleanupResources(resources);
}
