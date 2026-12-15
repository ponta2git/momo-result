import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const PROCESS_STOP_TIMEOUT_MS = 10_000;
const execute = promisify(execFile);

// Install once per CLI run. Keep handlers through asynchronous cleanup: a once listener
// disappears before invocation, so a later dependency's exit hook can re-send the signal.
export function createInterruptionSignal(label = "Process") {
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (controller.signal.aborted) return;
      process.exitCode = signal === "SIGINT" ? 130 : 143;
      controller.abort(new Error(`${label} interrupted by ${signal}.`));
    });
  }
  return controller.signal;
}

export async function stopProcessGroup(child: ChildProcess) {
  if (!child.pid) return;
  const target = process.platform === "win32" ? child.pid : -child.pid;
  const alive = async () => {
    if (process.platform === "win32") return child.exitCode === null && child.signalCode === null;
    // macOS can report EPERM for kill(-pgid, 0) after the last live member exits.
    // Observe only the owned group; zombies have already stopped executing.
    const { stdout } = await execute("ps", ["-e", "-o", "pgid=,stat="]);
    return stdout.split("\n").some((line) => {
      const [group, state] = line.trim().split(/\s+/u);
      return Number(group) === child.pid && state && !state.startsWith("Z");
    });
  };
  const signal = async (value: NodeJS.Signals) => {
    try {
      process.kill(target, value);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
      if (error instanceof Error && "code" in error && error.code === "EPERM" && !(await alive()))
        return;
      throw error;
    }
  };
  const waitForStop = async (timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    while (await alive()) {
      if (Date.now() >= deadline) return false;
      await delay(100);
    }
    return true;
  };
  // Reap the owned group, including descendants whose launcher has already exited.
  if (!(await alive())) return;
  await signal("SIGTERM");
  if (await waitForStop(PROCESS_STOP_TIMEOUT_MS)) return;
  await signal("SIGKILL");
  if (!(await waitForStop(2_000))) throw new Error("An owned process group did not stop.");
}

export function wrangler() {
  return fileURLToPath(new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json")));
}

export function childEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false" };
  for (const key of [
    "CI",
    "HOME",
    "LANG",
    "PATH",
    "Path",
    "PATHEXT",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "TZ",
    "USER",
    "USERPROFILE",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
  ]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export async function findFreePort() {
  await using server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to allocate a local port.");
  return address.port;
}

export async function bundleWorker(cwd: string, output: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(process.execPath, [wrangler(), "deploy", "--dry-run", "--outdir", output], {
    cwd,
    env: childEnvironment(),
    stdio: "inherit",
    detached: process.platform !== "win32",
  });
  try {
    const [code] = await once(child, "exit", { signal });
    if (code !== 0) throw new Error("Worker bundle failed.");
  } finally {
    await stopProcessGroup(child);
  }
}
