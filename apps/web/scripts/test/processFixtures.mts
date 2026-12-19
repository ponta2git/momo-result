import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// A failed process lookup also prevents the runner from reaping detached fixtures.
// Fail before launching any long-lived test processes in that environment.
export async function requireProcessInspection() {
  assert.equal(await isRunning(process.pid), true, "test processes must be observable with ps");
}

export async function isRunning(pid: number | undefined) {
  try {
    const { stdout } = await promisify(execFile)("ps", ["-p", String(pid), "-o", "stat="]);
    return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1) return false;
    throw error;
  }
}
