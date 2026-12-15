import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  childEnvironment,
  configureDockerHost,
  runCommand,
} from "../../apps/web/scripts/e2e/runtime.mts";

const POSTGRES_IMAGE = process.env["MOMO_E2E_POSTGRES_IMAGE"] ?? "postgres:18-alpine";
const POSTGRES_DB = "momo_result";
const POSTGRES_USER = "postgres";
const POSTGRES_PASSWORD = "postgres";

const repoRoot = resolve(import.meta.dirname, "../..");
const migrationScript = resolve(repoRoot, "scripts/ci/apply-momo-db-migrations.sh");
const migrationResolver = resolve(repoRoot, "scripts/ci/resolve-momo-db-migrations.sh");

export async function startPostgres(databaseName = POSTGRES_DB) {
  configureDockerHost();
  const { GenericContainer, Wait } = await import("testcontainers");
  return new GenericContainer(POSTGRES_IMAGE)
    .withEnvironment({
      POSTGRES_DB: databaseName,
      POSTGRES_PASSWORD,
      POSTGRES_USER,
    })
    .withExposedPorts(5432)
    .withStartupTimeout(120_000)
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/u, 2))
    .start();
}

export async function applyMigrations(
  postgres: { getId(): string },
  databaseName = POSTGRES_DB,
  signal?: AbortSignal,
) {
  const migrationsDir = await resolveMigrationsDir(signal);
  await runCommand(migrationScript, [], {
    cwd: repoRoot,
    env: childEnvironment({
      DATABASE_URL: `postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:5432/${databaseName}`,
      DOCKER_API_VERSION: process.env["DOCKER_API_VERSION"],
      DOCKER_CERT_PATH: process.env["DOCKER_CERT_PATH"],
      DOCKER_CONFIG: process.env["DOCKER_CONFIG"],
      DOCKER_CONTEXT: process.env["DOCKER_CONTEXT"],
      DOCKER_HOST: process.env["DOCKER_HOST"],
      DOCKER_TLS_VERIFY: process.env["DOCKER_TLS_VERIFY"],
      MOMO_DB_BOOTSTRAP_IS_FRESH: "true",
      MOMO_DB_BOOTSTRAP_PROFILE: "web-e2e",
      MOMO_DB_MIGRATIONS_DIR: migrationsDir,
      POSTGRES_CONTAINER: postgres.getId(),
      POSTGRES_DB: databaseName,
      POSTGRES_USER,
    }),
    label: "momo-db migrations",
    signal,
  });
}

export async function resolveMigrationsDir(signal?: AbortSignal) {
  const explicit = process.env["MOMO_DB_MIGRATIONS_DIR"];
  const { stdout } = await promisify(execFile)(migrationResolver, [], {
    cwd: repoRoot,
    env: childEnvironment({
      MOMO_DB_MIGRATIONS_DIR: explicit ? resolve(explicit) : undefined,
    }),
    signal,
  });
  return stdout.replace(/\r?\n$/u, "");
}
